import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'

import type { AgentEvent } from '@inspector/chat-core'
import type {
  RadiusAgentHostBrowserHarnessContext,
  RadiusAgentHostClientMessage,
  RadiusAgentHostPiConfig,
  RadiusAgentHostServerMessage,
  RadiusAgentHostRuntimeSettings,
} from '@shared/agent-runtime/agent-host-contracts'
import type { BrowserShellChatEndPayload } from '@shared/chat/contracts'
import {
  clampPiCodexIntelligenceLevelForRuntimeModel,
  clampPiCodexSpeedForRuntimeModel,
  supportsPiPrioritySpeedForRuntimeModel,
  type ParsedPiRuntimeModel,
} from '@shared/pi/codex-models'

import {
  installFatalSignalGuard,
  setFatalSignalGuardReporter,
} from '@main/lib/observability/fatal-signal-guard'
import {
  buildPiFatalSignalGuardSource,
  PI_FATAL_SIGNAL_GUARD_FILENAME,
  PI_FATAL_SIGNAL_GUARD_STDERR_MARKER,
} from '@main/lib/pi/pi-fatal-signal-guard-source'
import {
  ensurePiProviderModelsConfig,
  PI_AZURE_OPENAI_PROVIDER_ID,
  refreshPiOAuthProviderAuth,
} from '@main/lib/pi/pi-auth'
import { isPiAuthError, normalizePiEvent, type PiRawEvent } from '@main/lib/pi/pi-event-normalizer'
import {
  parsePiProviderRateLimitError,
  type PiProviderRateLimitError,
} from '@main/lib/pi/pi-provider-errors'
import { writeJsonLineToWritable, writeUtf8File } from '@main/lib/encoding/safe-utf8'
import {
  trackPiWriteDiffForEvent,
  type PiWriteStartSnapshot,
} from './pi-write-diff-tracker'
import {
  formatProviderRetryNotice,
  PiProviderRetryCoordinator,
  providerRetryKey,
  type PiProviderRetryPlan,
  type PiProviderRetryState,
} from './pi-provider-retry'

// A JS listener for a synchronous fatal signal (signal-exit grabs SIGTRAP via
// proper-lockfile) turns a native trap into an infinite livelock instead of a
// crash — this froze the whole app on June 11 2026. Install before anything
// else runs in this process; blocked registrations are forwarded to the main
// process (and Sentry) once the stdout channel is up.
installFatalSignalGuard()
setFatalSignalGuardReporter(({ signal, registrarStack }) => {
  send({
    type: 'host_diagnostic',
    kind: 'fatal-signal-listener-blocked',
    processName: 'agent-host',
    message: `Blocked a JS listener registration for fatal signal ${signal} in the agent host.`,
    extra: { signal, registrarStack },
  })
})

const PI_RPC_COMMAND_TIMEOUT_MS = 30_000
const PI_TITLE_GENERATION_TIMEOUT_MS = 20_000
const PI_ABORT_KILL_GRACE_MS = 5_000
// Slightly longer than the abort kill grace so a hung abort resolves (via process
// exit) before we give up waiting and reset the session ourselves.
const PI_RUN_SETTLE_TIMEOUT_MS = 6_000
// Pi performs post-turn work (auto-compaction, retry/queued-message continuations)
// after emitting agent_end, and its prompt RPC response acks at preflight rather
// than completion — so there is no end-of-post-run signal to wait on. Hold the
// turn open briefly after agent_end; a compaction_start or agent_start arriving
// inside the window keeps streaming into the same turn instead of being dropped.
const PI_AGENT_END_FINALIZE_GRACE_MS = 250
// Once pi has signalled more work (compaction in flight, agent_end willRetry),
// wait much longer — but still finalize with the stored outcome rather than
// hanging the turn if the continuation never materializes.
const PI_CONTINUATION_FALLBACK_MS = 180_000
// After a compaction completes, pi may continue the agent even when the event's
// willRetry is false — `_runAutoCompaction` returns `hasQueuedMessages()`, so a
// queued/steering message resumes the turn. That continuation's agent_start
// reopens the turn (clearing finalization), but it can take longer than the
// post-agent_end grace to arrive; wait a beat longer so the resume is not
// finalized out from under, while still bounding the idle case to ~1.5s.
const PI_POST_COMPACTION_FINALIZE_GRACE_MS = 1_500
const providerRetryCoordinator = new PiProviderRetryCoordinator()

type PiRpcResponse = {
  id?: string
  type: 'response'
  command: string
  success: boolean
  data?: unknown
  error?: string
}

type PendingPiResponse = {
  command: string
  timeout: NodeJS.Timeout
  resolve: (response: PiRpcResponse) => void
  reject: (error: Error) => void
}

type PiRunPendingFinalization = {
  timer: NodeJS.Timeout
  terminalEvents: AgentEvent[]
  errorMessage?: string
}

type PiRun = {
  commandId: string
  requestId: string
  conversationId: string
  runId: string
  modelId: string
  chatMode: RadiusAgentHostRuntimeSettings['chatMode']
  assistantTextByKey: Map<string, string>
  aborted: boolean
  emittedEventCount: number
  providerRetryNoticeCount: number
  providerRetry?: PiProviderRateLimitError
  providerRetryState: PiProviderRetryState
  fileWriteStartsByCallId: Map<string, PiWriteStartSnapshot>
  completionReason?: BrowserShellChatEndPayload['reason']
  completionMessage?: string
  pendingFinalization?: PiRunPendingFinalization
  resolve: () => void
  reject: (error: Error) => void
}

type PiSession = {
  key: string
  cwd: string
  child: ChildProcessWithoutNullStreams
  runtimeOptionsPath: string
  skillPathsKey: string
  stdoutBuffer: string
  stderrBuffer: string
  // Rolling tail of recent stderr output, kept for the abnormal-exit
  // diagnostic so a crash report carries the provider's last words.
  recentStderr: string
  nextCommand: number
  pendingResponses: Map<string, PendingPiResponse>
  currentRun?: PiRun
}

const piSessions = new Map<string, PiSession>()
const piSessionCreations = new Map<string, Promise<PiSession>>()
const activeRuns = new Map<string, { session: PiSession; run: PiRun }>()

function send(message: RadiusAgentHostServerMessage): void {
  writeJsonLineToWritable(process.stdout, message)
}

function sendToPiSession(session: PiSession, payload: unknown): void {
  writeJsonLineToWritable(session.child.stdin, payload)
}

function sendError(message: string, requestId?: string): void {
  send({ type: 'error', requestId, message })
}

function safeJsonParse(line: string): unknown | null {
  try {
    return JSON.parse(line)
  } catch {
    return null
  }
}

function sessionDirFor(root: string, scope: string): string {
  const digest = createHash('sha256').update(scope).digest('hex').slice(0, 24)
  return path.join(root, digest)
}

function getSessionKey(cwd: string, chatId?: string): string {
  return `${cwd}::${chatId || 'default'}`
}

function getSkillPathsKey(pi: RadiusAgentHostPiConfig): string {
  return (pi.skillPaths ?? []).join('\0')
}

function getEnvironmentKey(environment?: Record<string, string | undefined>): string {
  const serialized = JSON.stringify(
    Object.entries(environment ?? {}).sort(([left], [right]) => left.localeCompare(right)),
  )
  return createHash('sha256').update(serialized).digest('hex')
}

type PiSessionMode = 'persistent' | 'ephemeral'

// Written once per agent-host lifetime; every Pi child --requires it so a
// native trap in the provider crashes (and reports) instead of livelocking.
let piFatalSignalGuardPath: Promise<string | null> | null = null

function ensurePiFatalSignalGuard(sessionsRoot: string): Promise<string | null> {
  if (!piFatalSignalGuardPath) {
    piFatalSignalGuardPath = (async () => {
      try {
        const guardPath = path.join(sessionsRoot, PI_FATAL_SIGNAL_GUARD_FILENAME)
        await mkdir(sessionsRoot, { recursive: true })
        await writeFile(guardPath, buildPiFatalSignalGuardSource(), 'utf8')
        return guardPath
      } catch {
        // The guard is protective instrumentation — never block a chat turn
        // on being able to write it.
        return null
      }
    })()
  }
  return piFatalSignalGuardPath
}

function getPiCliArgs(
  pi: RadiusAgentHostPiConfig,
  sessionDir: string,
  sessionMode: PiSessionMode,
  guardPath: string | null,
): string[] {
  const args = [
    // `--require` runs before the CLI entry, in the same node process the
    // Electron binary boots in node mode.
    ...(guardPath ? ['--require', guardPath] : []),
    pi.cliPath,
    '--mode',
    'rpc',
    '--session-dir',
    sessionDir,
    // Persistent chats resume the most recent session in the per-chat dir so a
    // respawned process (after abort, crash, or idle reset) keeps the conversation
    // instead of starting blank. Ephemeral runs (title generation) skip persistence
    // entirely so they never leave session files behind.
    sessionMode === 'persistent' ? '--continue' : '--no-session',
    '--extension',
    pi.extensionPath,
  ]
  for (const skillPath of pi.skillPaths ?? []) {
    if (!skillPath.trim()) continue
    args.push('--skill', skillPath)
  }
  return args
}

function commandErrorMessage(response: PiRpcResponse): string {
  return response.error || `Inference provider ${response.command} command failed.`
}

function rejectPendingResponses(session: PiSession, error: Error): void {
  for (const [id, pending] of session.pendingResponses) {
    clearTimeout(pending.timeout)
    session.pendingResponses.delete(id)
    pending.reject(error)
  }
}

function resetPiSession(session: PiSession): void {
  piSessions.delete(session.key)
  rejectPendingResponses(session, new Error('Inference provider session reset.'))
  if (session.currentRun) clearPiRunFinalization(session.currentRun)
  session.currentRun = undefined
  try {
    if (!session.child.killed) {
      session.child.kill('SIGTERM')
    }
  } catch {
    // Reset is best-effort; a later turn will create a fresh provider process.
  }
}

function isTrackedActiveRun(session: PiSession, run: PiRun): boolean {
  const active = activeRuns.get(run.requestId)
  return active?.session === session && active.run === run
}

function waitForPiRunToSettle(session: PiSession, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const startedAt = Date.now()
    const tick = () => {
      if (!session.currentRun) {
        resolve(true)
        return
      }
      if (Date.now() - startedAt >= timeoutMs) {
        resolve(false)
        return
      }
      setTimeout(tick, 50).unref()
    }
    tick()
  })
}

function sendPiRpcCommand(
  session: PiSession,
  command: Record<string, unknown> & { type: string },
): Promise<PiRpcResponse> {
  const id = typeof command.id === 'string' ? command.id : `${command.type}-${++session.nextCommand}`
  const payload = { ...command, id }

  return new Promise<PiRpcResponse>((resolve, reject) => {
    const timeout = setTimeout(() => {
      session.pendingResponses.delete(id)
      reject(new Error(`Timed out waiting for inference provider ${command.type} response.`))
    }, PI_RPC_COMMAND_TIMEOUT_MS)

    session.pendingResponses.set(id, {
      command: command.type,
      timeout,
      resolve,
      reject,
    })

    try {
      sendToPiSession(session, payload)
    } catch (error) {
      clearTimeout(timeout)
      session.pendingResponses.delete(id)
      reject(error instanceof Error ? error : new Error(String(error)))
    }
  })
}

function emitEvent(run: PiRun, event: AgentEvent): void {
  run.emittedEventCount += 1
  send({
    type: 'pi_event',
    requestId: run.requestId,
    modelId: run.modelId,
    event,
  })
}

function sendPiAuthFallback(run: Pick<PiRun, 'requestId' | 'conversationId'>, message: string): void {
  send({
    type: 'pi_auth_fallback',
    requestId: run.requestId,
    conversationId: run.conversationId,
    message,
  })
}

function providerErrorTextFromMessage(message: unknown): string | null {
  if (!message || typeof message !== 'object') return null
  const candidate = message as {
    stopReason?: unknown
    errorMessage?: unknown
    diagnostics?: Array<{ error?: { message?: unknown } }>
  }
  if (candidate.stopReason !== 'error') return null
  if (typeof candidate.errorMessage === 'string' && candidate.errorMessage.trim()) {
    return candidate.errorMessage.trim()
  }
  const diagnostics = Array.isArray(candidate.diagnostics) ? candidate.diagnostics : []
  const diagnosticMessage = diagnostics
    ?.find((item) => typeof item?.error?.message === 'string')
    ?.error?.message
  return typeof diagnosticMessage === 'string' && diagnosticMessage.trim()
    ? diagnosticMessage.trim()
    : null
}

function rateLimitFromPiEvent(event: PiRawEvent): PiProviderRateLimitError | null {
  const direct = parsePiProviderRateLimitError(providerErrorTextFromMessage(event.message))
  if (direct) return direct
  const messages = Array.isArray(event.messages) ? event.messages : []
  for (const message of messages) {
    const parsed = parsePiProviderRateLimitError(providerErrorTextFromMessage(message))
    if (parsed) return parsed
  }
  return null
}

function clearPiRunFinalization(run: PiRun): void {
  const pending = run.pendingFinalization
  if (!pending) return
  clearTimeout(pending.timer)
  run.pendingFinalization = undefined
}

function finalizePiRun(session: PiSession, run: PiRun): void {
  const pending = run.pendingFinalization
  if (!pending) return
  run.pendingFinalization = undefined
  clearTimeout(pending.timer)
  // The run may have been torn down (abort kill, child exit, session reset)
  // while the finalization timer was pending.
  if (session.currentRun !== run) return

  for (const event of pending.terminalEvents) {
    emitEvent(run, event)
  }
  if (pending.errorMessage && !run.aborted) {
    if (isPiAuthError(pending.errorMessage)) {
      sendPiAuthFallback(run, pending.errorMessage)
    }
    run.completionReason = 'error'
    run.completionMessage = pending.errorMessage
  } else {
    run.completionReason = run.aborted ? 'aborted' : 'completed'
  }
  run.resolve()
}

function schedulePiRunFinalization(
  session: PiSession,
  run: PiRun,
  terminalEvents: AgentEvent[],
  errorMessage: string | undefined,
  delayMs: number,
): void {
  clearPiRunFinalization(run)
  const timer = setTimeout(() => finalizePiRun(session, run), delayMs)
  timer.unref()
  run.pendingFinalization = { timer, terminalEvents, errorMessage }
}

function deferPiRunFinalization(session: PiSession, run: PiRun, delayMs: number): void {
  const pending = run.pendingFinalization
  if (!pending) return
  clearTimeout(pending.timer)
  pending.timer = setTimeout(() => finalizePiRun(session, run), delayMs)
  pending.timer.unref()
}

function markProviderRetry(run: PiRun, error: PiProviderRateLimitError): void {
  clearPiRunFinalization(run)
  run.providerRetry = error
  run.completionReason = undefined
  run.completionMessage = undefined
  run.resolve()
}

async function ensurePiSelectedModel(
  session: PiSession,
  selectedModel: ParsedPiRuntimeModel,
): Promise<void> {
  try {
    if (selectedModel.provider === PI_AZURE_OPENAI_PROVIDER_ID) {
      await ensurePiProviderModelsConfig(PI_AZURE_OPENAI_PROVIDER_ID)
    }
    await sendPiRpcCommand(session, {
      type: 'set_model',
      provider: selectedModel.provider,
      modelId: selectedModel.modelId,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`Inference provider could not select ${selectedModel.runtimeModelId}: ${message}`)
  }
}

async function ensurePiThinkingLevel(
  session: PiSession,
  intelligenceLevel: RadiusAgentHostRuntimeSettings['intelligenceLevel'],
): Promise<void> {
  try {
    await sendPiRpcCommand(session, {
      type: 'set_thinking_level',
      level: intelligenceLevel,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`Inference provider could not set intelligence to ${intelligenceLevel}: ${message}`)
  }
}

function clampRuntimeSettingsForSelectedModel(
  settings: RadiusAgentHostRuntimeSettings,
  selectedModel: ParsedPiRuntimeModel,
): RadiusAgentHostRuntimeSettings {
  return {
    ...settings,
    intelligenceLevel: clampPiCodexIntelligenceLevelForRuntimeModel(
      selectedModel.runtimeModelId,
      settings.intelligenceLevel,
    ),
    speed: clampPiCodexSpeedForRuntimeModel(selectedModel.runtimeModelId, settings.speed),
  }
}

async function writePiRuntimeOptions(
  session: PiSession,
  settings: RadiusAgentHostRuntimeSettings,
  selectedModel: ParsedPiRuntimeModel,
  browserHarness?: RadiusAgentHostBrowserHarnessContext,
): Promise<void> {
  const runtimeOptions = {
    ...settings,
    selectedModel: {
      ...selectedModel,
      supportsPrioritySpeed: supportsPiPrioritySpeedForRuntimeModel(selectedModel.runtimeModelId),
    },
    ...(browserHarness ? { browserHarness } : {}),
  }
  await writeUtf8File(
    session.runtimeOptionsPath,
    JSON.stringify(runtimeOptions, null, 2),
  )
}

function handlePiLine(session: PiSession, line: string): void {
  const parsed = safeJsonParse(line)
  if (!parsed || typeof parsed !== 'object') {
    if (line.trim()) console.warn('[radius-agent-host:pi] stdout:', line)
    return
  }

  const event = parsed as PiRawEvent | PiRpcResponse
  if (event.type === 'response') {
    const response = event as PiRpcResponse
    const responseId = response.id
    const pending = responseId ? session.pendingResponses.get(responseId) : undefined
    if (responseId && pending && response.command === pending.command) {
      clearTimeout(pending.timeout)
      session.pendingResponses.delete(responseId)
      if (response.success) pending.resolve(response)
      else pending.reject(new Error(commandErrorMessage(response)))
      return
    }

    const run = session.currentRun
    if (!run) return
    if (response.id === run.commandId && response.command === 'prompt' && !response.success) {
      const message = response.error || 'Inference provider rejected the prompt because no credentials are stored.'
      const rateLimit = parsePiProviderRateLimitError(message)
      if (rateLimit && !run.aborted) {
        markProviderRetry(run, rateLimit)
        return
      }
      if (isPiAuthError(message)) {
        sendPiAuthFallback(run, message)
      }
      emitEvent(run, {
        type: 'error',
        runId: run.runId,
        timestampMs: Date.now(),
        message,
        raw: { ...response, __adapter: 'pi' },
        __adapter: 'pi',
      })
      emitEvent(run, {
        type: 'result',
        runId: run.runId,
        timestampMs: Date.now(),
        exitCode: 1,
        raw: { ...response, __adapter: 'pi' },
        __adapter: 'pi',
      })
      run.completionReason = 'error'
      run.completionMessage = message
      clearPiRunFinalization(run)
      run.resolve()
    }
    return
  }

  const run = session.currentRun
  if (!run) return

  const rateLimit = rateLimitFromPiEvent(event as PiRawEvent)
  if (rateLimit && !run.aborted) {
    if (event.type === 'agent_end') {
      markProviderRetry(run, rateLimit)
    }
    return
  }

  if (event.type === 'extension_ui_request') {
    const uiEvent = event as PiRawEvent & { method?: string; message?: string }
    const message = uiEvent.method === 'notify' && typeof uiEvent.message === 'string'
      ? uiEvent.message
      : 'Inference provider requested interactive input. Open Settings and connect an inference provider.'
    emitEvent(run, {
      type: uiEvent.method === 'notify' ? 'system' : 'error',
      runId: run.runId,
      timestampMs: Date.now(),
      ...(uiEvent.method === 'notify'
        ? { level: 'info', message }
        : { message }),
      raw: { ...event, __adapter: 'pi' },
      __adapter: 'pi',
    } as AgentEvent)
    return
  }

  // Pi keeps working after agent_end when it auto-compacts or continues the
  // agent (overflow recovery, auto-retry, queued messages). While a
  // finalization is pending, those signals keep the turn open so the extra
  // events stream into the same chat turn instead of being dropped.
  if (run.pendingFinalization) {
    if (event.type === 'agent_start') {
      // The agent resumed; the previous agent_end outcome (including any
      // overflow error pi is recovering from) is stale. A later agent_end
      // produces the real outcome.
      clearPiRunFinalization(run)
    } else if (event.type === 'compaction_start') {
      deferPiRunFinalization(session, run, PI_CONTINUATION_FALLBACK_MS)
    }
  }

  const piEvent = trackPiWriteDiffForEvent(
    event as PiRawEvent,
    session.cwd,
    run.fileWriteStartsByCallId,
  )

  const normalizedEvents = normalizePiEvent(piEvent, run)

  if (event.type === 'agent_end') {
    const terminalEvents: AgentEvent[] = normalizedEvents.filter(
      (normalized) => normalized.type === 'error' || normalized.type === 'result',
    )
    for (const normalized of normalizedEvents) {
      if (!terminalEvents.includes(normalized)) emitEvent(run, normalized)
    }
    const terminalError = terminalEvents.find(
      (normalized): normalized is Extract<AgentEvent, { type: 'error' }> => normalized.type === 'error',
    )
    const willRetry = (event as PiRawEvent & { willRetry?: unknown }).willRetry === true
    schedulePiRunFinalization(
      session,
      run,
      terminalEvents,
      terminalError && !run.aborted ? terminalError.message : undefined,
      willRetry ? PI_CONTINUATION_FALLBACK_MS : PI_AGENT_END_FINALIZE_GRACE_MS,
    )
    return
  }

  for (const normalized of normalizedEvents) {
    emitEvent(run, normalized)
  }

  if (event.type === 'compaction_end' && run.pendingFinalization) {
    // After compaction, pi may continue the agent: explicitly when willRetry is
    // set (overflow recovery / retry), or implicitly when it had queued messages
    // to deliver. willRetry only flags the former, so even when it is false a
    // resume can still arrive — wait long enough for that continuation's
    // agent_start (which reopens the turn) instead of the 250ms agent_end grace.
    const willRetry = (event as PiRawEvent & { willRetry?: unknown }).willRetry === true
    deferPiRunFinalization(
      session,
      run,
      willRetry ? PI_CONTINUATION_FALLBACK_MS : PI_POST_COMPACTION_FINALIZE_GRACE_MS,
    )
  }
}

// The injected pi-fatal-signal-guard.cjs reports blocked registrations on
// stderr as `<marker> {"signal":...,"registrarStack":...}`; relay them to the
// main process so they reach Sentry.
function forwardPiGuardReport(line: string): void {
  let signal = 'unknown'
  let registrarStack = line
  const payload = safeJsonParse(line.slice(PI_FATAL_SIGNAL_GUARD_STDERR_MARKER.length).trim())
  if (payload && typeof payload === 'object') {
    const parsed = payload as { signal?: unknown; registrarStack?: unknown }
    if (typeof parsed.signal === 'string') signal = parsed.signal
    if (typeof parsed.registrarStack === 'string') registrarStack = parsed.registrarStack
  }
  send({
    type: 'host_diagnostic',
    kind: 'fatal-signal-listener-blocked',
    processName: 'pi',
    message: `Blocked a JS listener registration for fatal signal ${signal} in the inference provider.`,
    extra: { signal, registrarStack },
  })
}

function reportAbnormalPiExit(
  session: PiSession,
  code: number | null,
  signal: NodeJS.Signals | null,
): void {
  // `killed` flips synchronously when we terminate the child ourselves
  // (abort grace kill, session reset, idle reset) — those are expected.
  if (session.child.killed) return
  if (signal === null && (code === null || code === 0)) return
  send({
    type: 'host_diagnostic',
    kind: 'pi-exited-abnormally',
    processName: 'pi',
    message: `Inference provider exited abnormally with ${signal ? `signal ${signal}` : `code ${code}`}.`,
    extra: {
      code,
      signal,
      hadActiveRun: session.currentRun !== undefined,
      runAborted: session.currentRun?.aborted ?? false,
      stderrTail: session.recentStderr.slice(-1500) || null,
    },
  })
}

function attachPiProcessHandlers(session: PiSession): void {
  session.child.stdout.on('data', (chunk) => {
    session.stdoutBuffer += chunk.toString('utf8')
    let newlineIndex = session.stdoutBuffer.indexOf('\n')
    while (newlineIndex >= 0) {
      const line = session.stdoutBuffer.slice(0, newlineIndex).trim()
      session.stdoutBuffer = session.stdoutBuffer.slice(newlineIndex + 1)
      if (line) handlePiLine(session, line)
      newlineIndex = session.stdoutBuffer.indexOf('\n')
    }
  })

  session.child.stderr.on('data', (chunk) => {
    const text = chunk.toString('utf8')
    session.recentStderr = (session.recentStderr + text).slice(-2000)
    session.stderrBuffer += text
    let newlineIndex = session.stderrBuffer.indexOf('\n')
    while (newlineIndex >= 0) {
      const line = session.stderrBuffer.slice(0, newlineIndex).trim()
      session.stderrBuffer = session.stderrBuffer.slice(newlineIndex + 1)
      if (line.startsWith(PI_FATAL_SIGNAL_GUARD_STDERR_MARKER)) {
        forwardPiGuardReport(line)
      } else if (line) {
        console.warn('[radius-agent-host:pi] stderr:', line)
      }
      newlineIndex = session.stderrBuffer.indexOf('\n')
    }
  })

  session.child.once('error', (error) => {
    piSessions.delete(session.key)
    rejectPendingResponses(session, error)
    if (session.currentRun) {
      clearPiRunFinalization(session.currentRun)
      session.currentRun.reject(error)
    }
  })

  session.child.once('exit', (code, signal) => {
    piSessions.delete(session.key)
    reportAbnormalPiExit(session, code, signal)
    const exitDescription = signal ? `signal ${signal}` : `code ${code ?? 'unknown'}`
    rejectPendingResponses(session, new Error(`Inference provider exited with ${exitDescription}`))
    if (!session.currentRun) return
    const run = session.currentRun
    clearPiRunFinalization(run)
    run.completionReason = run.aborted ? 'aborted' : 'error'
    run.completionMessage = run.aborted ? undefined : `Inference provider exited with ${exitDescription}`
    emitEvent(run, {
      type: 'result',
      runId: run.runId,
      timestampMs: Date.now(),
      exitCode: run.aborted ? 130 : code ?? 1,
      raw: { __adapter: 'pi', code },
      __adapter: 'pi',
    })
    if (run.aborted) run.resolve()
    else run.reject(new Error(run.completionMessage))
  })
}

async function createPiSession(
  cwd: string,
  key: string,
  skillPathsKey: string,
  pi: RadiusAgentHostPiConfig,
  sessionMode: PiSessionMode,
  environment?: Record<string, string | undefined>,
): Promise<PiSession> {
  const sessionDir = sessionDirFor(pi.sessionsRoot, key)
  await mkdir(sessionDir, { recursive: true })
  const runtimeOptionsPath = path.join(sessionDir, 'inspector-runtime-options.json')
  const guardPath = await ensurePiFatalSignalGuard(pi.sessionsRoot)
  const child = spawn(pi.nodeRuntimeCommand, getPiCliArgs(pi, sessionDir, sessionMode, guardPath), {
    cwd,
    env: {
      ...pi.env,
      ...environment,
      INSPECTOR_PI_RUNTIME_OPTIONS_FILE: runtimeOptionsPath,
    },
    stdio: 'pipe',
    windowsHide: true,
  })

  const session: PiSession = {
    key,
    cwd,
    child,
    runtimeOptionsPath,
    skillPathsKey,
    stdoutBuffer: '',
    stderrBuffer: '',
    recentStderr: '',
    nextCommand: 0,
    pendingResponses: new Map(),
  }
  piSessions.set(key, session)
  attachPiProcessHandlers(session)
  return session
}

async function getOrCreatePiSession(
  cwd: string,
  chatId: string,
  pi: RadiusAgentHostPiConfig,
  sessionMode: PiSessionMode = 'persistent',
  environment?: Record<string, string | undefined>,
): Promise<PiSession> {
  const key = getSessionKey(cwd, chatId)
  const skillPathsKey = `${getSkillPathsKey(pi)}\0${getEnvironmentKey(environment)}`
  // Serialize creation per key: concurrent callers (turn, prewarm, title) used to
  // each spawn a child, leaking processes and splitting one chat across multiple
  // session files.
  while (true) {
    const pending = piSessionCreations.get(key)
    if (pending) {
      await pending.catch(() => undefined)
      continue
    }
    const existing = piSessions.get(key)
    if (existing && !existing.child.killed) {
      if (existing.skillPathsKey === skillPathsKey) return existing
      resetPiSession(existing)
    }
    const creation = createPiSession(cwd, key, skillPathsKey, pi, sessionMode, environment)
    piSessionCreations.set(key, creation)
    try {
      return await creation
    } finally {
      piSessionCreations.delete(key)
    }
  }
}

function continuationPromptAfterProviderRetry(originalPrompt: string): string {
  return [
    'The previous provider request was interrupted by provider rate limiting before the task completed.',
    'Continue the current task from the current browser state. Do not repeat browser actions that already succeeded.',
    'Use the current page state and call the done tool when the task is complete or safely blocked.',
    '',
    'Original task context:',
    originalPrompt,
  ].join('\n')
}

function providerRetrySleep(delayMs: number, run: PiRun): Promise<void> {
  return new Promise((resolve) => {
    const started = Date.now()
    const tick = () => {
      if (run.aborted) {
        resolve()
        return
      }
      const remaining = delayMs - (Date.now() - started)
      if (remaining <= 0) {
        resolve()
        return
      }
      setTimeout(tick, Math.min(remaining, 250)).unref()
    }
    tick()
  })
}

function emitProviderRetryNotice(
  run: PiRun,
  key: string,
  plan: PiProviderRetryPlan,
): void {
  run.providerRetryNoticeCount += 1
  const maxRetries = providerRetryCoordinator.policy.maxRetries
  emitEvent(run, {
    type: 'system',
    level: 'info',
    runId: run.runId,
    timestampMs: Date.now(),
    display: 'status',
    presentation: 'provider-backoff',
    message: formatProviderRetryNotice({
      key,
      attempt: plan.attempt,
      maxRetries,
      delayMs: plan.delayMs,
      pausedMs: plan.pausedMsAfterDelay,
    }),
    details: {
      reason: 'rate_limit',
      key,
      attempt: plan.attempt,
      maxRetries,
      delayMs: plan.delayMs,
      retryAfterMs: plan.retryAfterMs,
      pausedMs: plan.pausedMsAfterDelay,
    },
    raw: {
      __adapter: 'pi',
      providerRateLimitBackoff: {
        key,
        attempt: plan.attempt,
        maxRetries,
        delayMs: plan.delayMs,
        retryAfterMs: plan.retryAfterMs,
        pausedMs: plan.pausedMsAfterDelay,
      },
    },
    __adapter: 'pi',
  })
}

async function startPiTurn(
  message: Extract<RadiusAgentHostClientMessage, { type: 'start_pi_turn' }>,
  options: { refreshedAuth?: boolean } = {},
): Promise<void> {
  let session: PiSession | undefined
  let run: PiRun | undefined

  try {
    session = await getOrCreatePiSession(
      message.cwd,
      message.chatId,
      message.pi,
      'persistent',
      message.environment,
    )
    let activeSession = session
    if (
      activeSession.currentRun &&
      isTrackedActiveRun(activeSession, activeSession.currentRun) &&
      !activeSession.currentRun.aborted
    ) {
      throw new Error('The inference provider is already working on this chat. Stop the current run before sending another message.')
    }
    if (activeSession.currentRun) {
      // An aborted run is usually still settling here. Wait for it so the live
      // process — and its in-memory conversation, including the partial aborted
      // turn — can be reused; kill the process only if it never settles.
      const settled = await waitForPiRunToSettle(activeSession, PI_RUN_SETTLE_TIMEOUT_MS)
      if (!settled && activeSession.currentRun) {
        activeRuns.delete(activeSession.currentRun.requestId)
        resetPiSession(activeSession)
      }
      session = await getOrCreatePiSession(
        message.cwd,
        message.chatId,
        message.pi,
        'persistent',
        message.environment,
      )
      activeSession = session
    }

    const runtimeSettings = clampRuntimeSettingsForSelectedModel(message.runtimeSettings, message.selectedModel)
    await writePiRuntimeOptions(activeSession, runtimeSettings, message.selectedModel, message.browserHarness)
    await ensurePiSelectedModel(activeSession, message.selectedModel)
    await ensurePiThinkingLevel(activeSession, runtimeSettings.intelligenceLevel)

    run = {
      commandId: '',
      requestId: message.requestId,
      conversationId: message.conversationId,
      runId: message.runId,
      modelId: message.modelId,
      chatMode: runtimeSettings.chatMode,
      assistantTextByKey: new Map(),
      aborted: false,
      emittedEventCount: 0,
      providerRetryNoticeCount: 0,
      providerRetryState: {
        attempts: 0,
        pausedMs: 0,
      },
      fileWriteStartsByCallId: new Map(),
      resolve: () => undefined,
      reject: () => undefined,
    }
    activeRuns.set(message.requestId, { session: activeSession, run })
    const retryKey = providerRetryKey(message.selectedModel.provider, message.selectedModel.modelId)
    let promptText = message.prompt
    const activeRun = run
    while (true) {
      activeRun.providerRetry = undefined
      activeRun.completionReason = undefined
      activeRun.completionMessage = undefined
      await new Promise<void>((resolve, reject) => {
        const commandId = `prompt-${++activeSession.nextCommand}`
        activeRun.commandId = commandId
        activeRun.resolve = resolve
        activeRun.reject = reject
        activeSession.currentRun = activeRun
        sendToPiSession(activeSession, {
          id: commandId,
          type: 'prompt',
          message: promptText,
          images: message.images,
        })
      })

      const providerRetry = activeRun.providerRetry as PiProviderRateLimitError | undefined
      if (!providerRetry || activeRun.aborted) break

      const hadPriorActivity = activeRun.emittedEventCount > activeRun.providerRetryNoticeCount
      const plan = providerRetryCoordinator.planRetry(retryKey, activeRun.providerRetryState, providerRetry)
      if (plan.exhausted) {
        activeRun.completionReason = 'error'
        activeRun.completionMessage = `${providerRetry.message} ${plan.reason}`
        emitEvent(activeRun, {
          type: 'error',
          runId: message.runId,
          timestampMs: Date.now(),
          message: activeRun.completionMessage,
          raw: { __adapter: 'pi', providerRateLimit: providerRetry, retryExhausted: plan.reason },
          __adapter: 'pi',
        })
        emitEvent(activeRun, {
          type: 'result',
          runId: message.runId,
          timestampMs: Date.now(),
          exitCode: 1,
          raw: { __adapter: 'pi', providerRateLimit: providerRetry, retryExhausted: plan.reason },
          __adapter: 'pi',
        })
        break
      }

      activeRun.providerRetryState.attempts = plan.attempt
      activeRun.providerRetryState.pausedMs = plan.pausedMsAfterDelay
      emitProviderRetryNotice(activeRun, retryKey, plan)
      await providerRetrySleep(plan.delayMs, activeRun)
      if (activeRun.aborted) {
        activeRun.completionReason = 'aborted'
        break
      }
      promptText = hadPriorActivity
        ? continuationPromptAfterProviderRetry(message.prompt)
        : message.prompt
    }

    const reason = activeRun.completionReason ?? 'completed'
    send({
      type: 'pi_turn_end',
      requestId: message.requestId,
      payload: {
        ok: reason === 'completed',
        reason,
        message: activeRun.completionMessage,
      },
    })
  } catch (error) {
    const isAbort = run?.aborted === true
    const errorMessage = error instanceof Error ? error.message : String(error)
    if (isPiAuthError(errorMessage) && !isAbort && !options.refreshedAuth) {
      const refreshed = await refreshPiOAuthProviderAuth(message.selectedModel.provider).catch((refreshError) => {
        const message = refreshError instanceof Error ? refreshError.message : String(refreshError)
        console.warn('[radius-agent-host:pi] auth refresh failed:', message)
        return false
      })
      if (refreshed) {
        if (session) resetPiSession(session)
        activeRuns.delete(message.requestId)
        await startPiTurn(message, { refreshedAuth: true })
        return
      }
    }

    if (isPiAuthError(errorMessage)) {
      sendPiAuthFallback({
        requestId: message.requestId,
        conversationId: message.conversationId,
      }, errorMessage)
    }
    if (run && !isAbort) {
      emitEvent(run, {
        type: 'error',
        runId: message.runId,
        timestampMs: Date.now(),
        message: errorMessage,
        raw: { __adapter: 'pi', error: errorMessage },
        __adapter: 'pi',
      })
      emitEvent(run, {
        type: 'result',
        runId: message.runId,
        timestampMs: Date.now(),
        exitCode: 1,
        raw: { __adapter: 'pi', error: errorMessage },
        __adapter: 'pi',
      })
    }
    send({
      type: 'pi_turn_end',
      requestId: message.requestId,
      payload: {
        ok: false,
        reason: isAbort ? 'aborted' : 'error',
        message: isAbort ? undefined : errorMessage,
      },
    })
  } finally {
    if (session && session.currentRun === run) {
      session.currentRun = undefined
    }
    activeRuns.delete(message.requestId)
  }
}

async function generatePiTitle(
  message: Extract<RadiusAgentHostClientMessage, { type: 'generate_pi_title' }>,
): Promise<void> {
  let session: PiSession | undefined
  let run: PiRun | undefined

  try {
    session = await getOrCreatePiSession(message.cwd, message.chatId, message.pi, 'ephemeral')
    const activeSession = session
    if (activeSession.currentRun) {
      throw new Error('The inference provider is already working on this title request.')
    }

    await writePiRuntimeOptions(activeSession, {
      ...message.runtimeSettings,
      purpose: 'title-generation',
    }, message.selectedModel)
    await ensurePiSelectedModel(activeSession, message.selectedModel)
    await ensurePiThinkingLevel(activeSession, message.runtimeSettings.intelligenceLevel)

    run = {
      commandId: '',
      requestId: message.requestId,
      conversationId: message.chatId,
      runId: `pi-title-${message.requestId}`,
      modelId: message.selectedModel.runtimeModelId,
      chatMode: message.runtimeSettings.chatMode,
      assistantTextByKey: new Map(),
      aborted: false,
      emittedEventCount: 0,
      providerRetryNoticeCount: 0,
      providerRetryState: {
        attempts: 0,
        pausedMs: 0,
      },
      resolve: () => undefined,
      reject: () => undefined,
    }

    await new Promise<void>((resolve, reject) => {
      const commandId = `title-${++activeSession.nextCommand}`
      const activeRun = run
      if (!activeRun) {
        reject(new Error('Title generation run was not initialized.'))
        return
      }
      const timeout = setTimeout(() => {
        activeRun.aborted = true
        reject(new Error('Timed out generating chat title.'))
      }, PI_TITLE_GENERATION_TIMEOUT_MS)
      const settle = (callback: () => void) => {
        clearTimeout(timeout)
        callback()
      }
      activeRun.commandId = commandId
      activeRun.resolve = () => settle(resolve)
      activeRun.reject = (error) => settle(() => reject(error))
      activeSession.currentRun = activeRun
      sendToPiSession(activeSession, {
        id: commandId,
        type: 'prompt',
        message: message.prompt,
      })
    })

    if (run.providerRetry) {
      throw new Error(run.providerRetry.message)
    }
    if (run.completionReason && run.completionReason !== 'completed') {
      throw new Error(run.completionMessage || `Title generation ${run.completionReason}.`)
    }

    const response = await sendPiRpcCommand(activeSession, {
      type: 'get_last_assistant_text',
    })
    const data = response.data as { text?: unknown } | undefined
    const title = typeof data?.text === 'string' ? data.text : ''
    send({
      type: 'pi_title_generated',
      requestId: message.requestId,
      title: title.trim() || null,
    })
  } catch (error) {
    send({
      type: 'pi_title_generated',
      requestId: message.requestId,
      title: null,
      error: error instanceof Error ? error.message : String(error),
    })
  } finally {
    if (session && session.currentRun === run) {
      session.currentRun = undefined
    }
    if (session) resetPiSession(session)
  }
}

function abortPiTurn(requestId: string): void {
  const active = activeRuns.get(requestId)
  if (!active) return
  const { session, run } = active
  run.aborted = true
  try {
    sendToPiSession(session, { id: `${run.commandId}-abort`, type: 'abort' })
  } catch {
    // If stdin is gone, terminate below.
  }
  setTimeout(() => {
    if (session.currentRun === run && !session.child.killed) {
      session.child.kill('SIGTERM')
    }
  }, PI_ABORT_KILL_GRACE_MS).unref()
}

function steerPiTurn(
  message: Extract<RadiusAgentHostClientMessage, { type: 'steer_pi_turn' }>,
): void {
  const active = activeRuns.get(message.requestId)
  if (!active) {
    send({
      type: 'pi_turn_steer_failed',
      requestId: message.requestId,
      steerId: message.steerId,
      message: 'No active inference provider turn to steer.',
    })
    return
  }
  const { session, run } = active
  const commandId = `${run.commandId}-steer-${++session.nextCommand}`
  void sendPiRpcCommand(session, {
    id: commandId,
    type: 'steer',
    message: message.message,
    images: message.images,
  }).then(() => {
    send({
      type: 'pi_turn_steered',
      requestId: message.requestId,
      steerId: message.steerId,
    })
  }).catch((error) => {
    send({
      type: 'pi_turn_steer_failed',
      requestId: message.requestId,
      steerId: message.steerId,
      message: error instanceof Error ? error.message : String(error),
    })
  })
  if (run.pendingFinalization) {
    deferPiRunFinalization(session, run, PI_CONTINUATION_FALLBACK_MS)
  }
}

function resetIdlePiSessions(): void {
  for (const [key, session] of piSessions) {
    if (session.currentRun) continue
    piSessions.delete(key)
    try {
      if (!session.child.killed) {
        session.child.kill('SIGTERM')
      }
    } catch {
      // A session reset is best-effort; the next chat creates a fresh process.
    }
  }
}

function handleClientMessage(message: RadiusAgentHostClientMessage): void {
  switch (message.type) {
    case 'start_pi_turn':
      void startPiTurn(message)
      return
    case 'generate_pi_title':
      void generatePiTitle(message)
      return
    case 'abort_pi_turn':
      abortPiTurn(message.requestId)
      return
    case 'steer_pi_turn':
      steerPiTurn(message)
      return
    case 'reset_idle_pi_sessions':
      resetIdlePiSessions()
      return
    case 'ping':
      send({ type: 'pong', requestId: message.requestId })
      return
  }
}

let stdinBuffer = ''
process.stdin.on('data', (chunk) => {
  stdinBuffer += chunk.toString('utf8')
  let newlineIndex = stdinBuffer.indexOf('\n')
  while (newlineIndex >= 0) {
    const line = stdinBuffer.slice(0, newlineIndex).trim()
    stdinBuffer = stdinBuffer.slice(newlineIndex + 1)
    if (line) {
      const parsed = safeJsonParse(line)
      if (parsed && typeof parsed === 'object') {
        handleClientMessage(parsed as RadiusAgentHostClientMessage)
      } else {
        sendError('Received invalid agent host message.')
      }
    }
    newlineIndex = stdinBuffer.indexOf('\n')
  }
})

process.once('SIGTERM', () => {
  resetIdlePiSessions()
  process.exit(0)
})

send({ type: 'ready' })
