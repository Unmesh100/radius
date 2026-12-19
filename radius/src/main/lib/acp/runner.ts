import { createHash } from 'node:crypto'
import {
  RequestError,
  type ContentBlock,
  type InitializeResponse,
  type PromptResponse,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionNotification,
  type SessionUpdate,
} from '@agentclientprotocol/sdk'

import { acpRequestError } from '@main/lib/agent-runtime/acp-login.ts'
import type { RuntimeAgentTurnStartInput, RuntimeAgentTurnSteerInput } from '@main/lib/agent-runtime/extensions/types.ts'
import { redactHarnessLogText } from '@main/lib/agent-runtime/harness-debug-log.ts'
import {
  defaultAgentChatDbPath,
  ensureAgentChatSchema,
  openAgentChatDatabase,
  type AgentChatDatabase,
} from '@main/lib/chat/chat-sqlite.ts'
import type { BrowserShellChatEndPayload, BrowserShellPermissionReplyPayload } from '@shared/chat/contracts'
import { startAcpBrowserMcp, type AcpBrowserMcp } from './browser-mcp.ts'
import { acpPrompt, hasAcpPromptInput } from './input.ts'
import { requestAcpPermission, type PermissionReply } from './permissions.ts'
import { AcpSession, type AcpSpawn } from './session.ts'
import { applyAcpApprovalMode, applyAcpModel } from './session-config.ts'
import { AcpTranscript } from './transcript.ts'

type StartAgentTurn = typeof import('@main/lib/chat/chat-turn-service.ts').chatTurnService.startAgentInitiatedTurn

export interface AcpBackgroundWork {
  update(update: SessionUpdate): void
  wait(): Promise<void> | undefined
  interrupt(): void
}

export type AcpSessionTable = 'acp_sessions' | 'antigravity_sessions'

export interface AcpTurnOptions {
  provider: string
  label: string
  spawnAcp: AcpSpawn
  sessionTable?: AcpSessionTable
  authRequiredMessage?: string
  onAuthRequired?: () => Promise<void>
  startAgentTurn?: StartAgentTurn
  supportsSteering?: (initialized: InitializeResponse) => boolean
  supportsHttpMcp?: (initialized: InitializeResponse) => boolean
  createBackgroundWork?: () => AcpBackgroundWork
  /**
   * Allow parked idle sessions to wake and start agent-initiated turns when
   * post-turn updates arrive (terminated by `usage_update`). Opt-in because
   * `usage_update` as a background-turn delimiter is Antigravity-specific.
   */
  allowBackgroundTurns?: boolean
  needsBrowserMcp?: boolean
  prefixErrorWithLabel?: boolean
  allowLegacyModelVariants?: boolean
  allowUnadvertisedLoadSession?: boolean
  recoverStaleSession?: boolean
}

interface ActiveRun {
  abort(): void
  steer(input: RuntimeAgentTurnSteerInput): Promise<void>
  permissions: Map<string, PermissionReply>
}

interface StoredAcpSessionRow {
  session_id: string
  last_message_id: string | null
}

const activeRuns = new Map<string, ActiveRun>()
const sessionDatabases = new Map<string, AgentChatDatabase>()
const sessions = new Map<string, AcpSession>()
const checkedOutSessions = new Map<string, Promise<void>>()

function holdSession(key: string): () => void {
  let release!: () => void
  checkedOutSessions.set(key, new Promise(resolve => { release = resolve }))
  return () => {
    checkedOutSessions.delete(key)
    release()
  }
}

function getSessionDatabase(): AgentChatDatabase {
  const dbPath = defaultAgentChatDbPath()
  const existing = sessionDatabases.get(dbPath)
  if (existing) return existing
  const db = openAgentChatDatabase({ dbPath })
  ensureAgentChatSchema(db)
  sessionDatabases.set(dbPath, db)
  return db
}

function readStoredAcpSession(
  db: AgentChatDatabase,
  table: AcpSessionTable,
  provider: string,
  conversationId: string,
  cwd: string,
): StoredAcpSessionRow | undefined {
  if (table === 'antigravity_sessions') {
    return db.prepare(`
      SELECT session_id, last_message_id FROM antigravity_sessions WHERE conversation_id = ? AND cwd = ?
    `).get(conversationId, cwd) as StoredAcpSessionRow | undefined
  }
  return db.prepare(`
    SELECT session_id, last_message_id FROM acp_sessions WHERE provider = ? AND conversation_id = ? AND cwd = ?
  `).get(provider, conversationId, cwd) as StoredAcpSessionRow | undefined
}

function saveStoredAcpSession(
  db: AgentChatDatabase,
  table: AcpSessionTable,
  provider: string,
  conversationId: string,
  cwd: string,
  sessionId: string,
  lastMessageId: string | null,
): void {
  if (table === 'antigravity_sessions') {
    db.prepare(`
      INSERT INTO antigravity_sessions (conversation_id, cwd, session_id, last_message_id)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(conversation_id, cwd) DO UPDATE SET
        session_id = excluded.session_id, last_message_id = excluded.last_message_id
    `).run(conversationId, cwd, sessionId, lastMessageId)
    return
  }
  db.prepare(`
    INSERT INTO acp_sessions (provider, conversation_id, cwd, session_id, last_message_id)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(provider, conversation_id, cwd) DO UPDATE SET
      session_id = excluded.session_id, last_message_id = excluded.last_message_id
  `).run(provider, conversationId, cwd, sessionId, lastMessageId)
}

function formatAcpErrorMessage(label: string, reason: string, prefixWithLabel: boolean): string {
  if (!prefixWithLabel || reason.startsWith(`[${label}]`)) return reason
  return `[${label}] ${reason}`
}

export function replyToAcpPermission(input: BrowserShellPermissionReplyPayload): boolean {
  const reply = activeRuns.get(input.requestId)?.permissions.get(input.permissionId)
  if (!reply) return false
  reply(input)
  return true
}

export function abortAcpTurn(requestId: string): void {
  activeRuns.get(requestId)?.abort()
}

export async function steerAcpTurn(input: RuntimeAgentTurnSteerInput, fallbackLabel = 'ACP'): Promise<void> {
  const run = activeRuns.get(input.requestId)
  if (!run) throw new Error(`The ${fallbackLabel} turn has ended.`)
  await run.steer(input)
}

export async function closeAllAcpSessions(provider?: string): Promise<void> {
  const targets = [...sessions.values()].filter(session => !provider || session.provider === provider)
  await Promise.allSettled(targets.map(session => session.close()))
}

function parkAcpSession(
  key: string,
  peer: AcpSession,
  base: Pick<RuntimeAgentTurnStartInput, 'chatId' | 'cwd' | 'request'>,
  options: Pick<AcpTurnOptions, 'provider' | 'label' | 'startAgentTurn'>,
): void {
  peer.idle()
  if (!peer.sessionId) return
  const sessionId: string = peer.sessionId
  const { provider, label, startAgentTurn } = options
  type BackgroundTurn = {
    update(notification: SessionNotification): void
    permission(params: RequestPermissionRequest): Promise<RequestPermissionResponse>
  }
  let starting: Promise<BackgroundTurn | undefined> | undefined
  function wake(): Promise<BackgroundTurn | undefined> {
    return starting ??= start().catch(() => undefined)
  }
  async function start(): Promise<BackgroundTurn | undefined> {
    const service = startAgentTurn ? undefined : (await import('@main/lib/chat/chat-turn-service.ts')).chatTurnService
    if (sessions.get(key) !== peer || checkedOutSessions.has(key) || peer.sessionUpdate !== receive) return undefined
    const args: Parameters<StartAgentTurn>[0] = {
      conversationId: base.request.conversationId,
      source: provider,
      modelId: base.request.context.runtime.model,
      baseRequest: base.request,
      reason: 'task-notification',
    }
    const handle = startAgentTurn ? startAgentTurn(args) : service?.startAgentInitiatedTurn(args)
    if (!handle) return undefined
    const release = holdSession(key)
    const input: RuntimeAgentTurnStartInput = {
      ...base,
      requestId: handle.requestId,
      request: { ...base.request, requestId: handle.requestId },
      browserHarnessControlLease: handle.controlLease,
      sink: handle.sink,
    }
    const transcript = new AcpTranscript(input, handle.runId, { provider, label })
    const permissions = new Map<string, PermissionReply>()
    let ended = false
    let steerPending = false
    let replyEnded = false
    const timer = setTimeout(() => finish({ ok: false, reason: 'error', message: `${label} stopped reporting progress.` }),
      15 * 60_000).unref()
    const processClosed = () => finish({ ok: false, reason: 'error', message: `${label} exited.` })
    const finish = (result: BrowserShellChatEndPayload) => {
      if (ended) return
      ended = true
      clearTimeout(timer)
      peer.child.off('close', processClosed)
      for (const reply of permissions.values()) reply()
      transcript.finish()
      activeRuns.delete(handle.requestId)
      release()
      if (result.ok && sessions.get(key) === peer) parkAcpSession(key, peer, base, options)
      else void peer.close().catch(() => {})
      handle.sink.end(result)
    }
    try {
      peer.attach(input)
    } catch {
      finish({ ok: false, reason: 'error', message: `Could not attach to ${label} background work.` })
      return undefined
    }
    peer.child.once('close', processClosed)
    const updateSession: BackgroundTurn['update'] = ({ update, sessionId: id }) => {
      if (id !== sessionId || ended) return
      timer.refresh()
      transcript.update(update)
      if (update.sessionUpdate === 'usage_update') {
        replyEnded = true
        if (!steerPending) finish({ ok: true, reason: 'completed' })
      }
    }
    const permission: BackgroundTurn['permission'] = params => params.sessionId === sessionId && !ended
      ? requestAcpPermission(params, input, transcript, permissions, () => !ended, { provider })
      : Promise.resolve({ outcome: { outcome: 'cancelled' } })
    // attach() clears the parked handlers. Keep every packet behind the same
    // startup promise so a usage_update cannot overtake the chunk that woke us.
    bindHandlers()
    activeRuns.set(handle.requestId, {
      permissions,
      abort() {
        void peer.acp.cancel({ sessionId }).catch(() => {})
        finish({ ok: false, reason: 'aborted' })
      },
      async steer({ message, images }) {
        if (!peer.supportsSteering || ended || steerPending || permissions.size) {
          throw new Error(`${label} is waiting for a response.`)
        }
        steerPending = true
        const allowImages = peer.promptCapabilities === undefined || peer.promptCapabilities.image === true
        const steerImages = allowImages ? (images ?? []) : []
        try {
          const result = await peer.call(peer.acp.prompt({
            sessionId, prompt: [{ type: 'text', text: message }, ...steerImages],
          }))
          setImmediate(() => finish(result.stopReason === 'end_turn'
            ? { ok: true, reason: 'completed' }
            : { ok: false, reason: 'error', message: `${label} stopped: ${result.stopReason}.` }))
        } catch (error) {
          if (replyEnded) setImmediate(() => finish({ ok: true, reason: 'completed' }))
          throw error
        } finally {
          steerPending = false
        }
      },
    })
    if (peer.supportsSteering) handle.sink.readyForSteer?.()
    return { update: updateSession, permission }
  }
  async function receive(notification: SessionNotification) {
    if (notification.sessionId !== sessionId) return
    const kind = notification.update.sessionUpdate
    const canWake = kind === 'agent_message_chunk' || kind === 'agent_thought_chunk'
      || kind === 'tool_call' || kind === 'tool_call_update'
    const turn = await (canWake ? wake() : starting)
    turn?.update(notification)
  }
  function bindHandlers() {
    peer.sessionUpdate = receive
    peer.requestPermission = async params => {
      const turn = params.sessionId === sessionId ? await wake() : undefined
      return turn?.permission(params) ?? { outcome: { outcome: 'cancelled' } }
    }
  }
  bindHandlers()
}

export async function runAcpTurn(input: RuntimeAgentTurnStartInput, options: AcpTurnOptions): Promise<void> {
  const { requestId, request, cwd, sink } = input
  const { provider, label, sessionTable = 'acp_sessions' } = options
  const runId = input.runId ?? requestId
  const transcript = new AcpTranscript(input, runId, { provider, label })
  const permissions = new Map<string, PermissionReply>()
  const background = options.createBackgroundWork?.()
  const key = JSON.stringify([provider, defaultAgentChatDbPath(), request.conversationId, cwd])
  const environmentKey = createHash('sha256')
    .update(JSON.stringify(Object.entries(input.environment ?? {}).sort(([a], [b]) => a.localeCompare(b))))
    .digest('hex')
  let releaseCheckout: (() => void) | undefined
  let sessionId: string | undefined
  let streaming = false
  let aborted = false
  let cancellationTimer: NodeJS.Timeout | undefined
  let peer: AcpSession | undefined
  let reusable = false
  let latestPrompt: Promise<PromptResponse> | undefined
  let prompt: ((content: ContentBlock[]) => Promise<PromptResponse>) | undefined
  let supportsSteering = false
  let steering = false

  activeRuns.set(requestId, {
    permissions,
    async steer({ message, images }) {
      if (!supportsSteering || !streaming || !prompt || !latestPrompt || aborted) {
        throw new Error(`${label} has no active prompt that accepts steering.`)
      }
      if (permissions.size || steering) throw new Error(`${label} is waiting for a response.`)
      const allowImages = peer?.promptCapabilities === undefined || peer.promptCapabilities.image === true
      const steerImages = allowImages ? (images ?? []) : []
      const previous = latestPrompt
      const replacement = prompt([{ type: 'text', text: message }, ...steerImages])
      // Give the chat service a chance to record the accepted steer before
      // this response finishes the turn. The old prompt can finish on its own.
      const candidate: Promise<PromptResponse> = replacement.then(
        result => new Promise(resolve => setImmediate(() => resolve(result))),
        error => {
          if (latestPrompt === candidate) latestPrompt = previous
          throw error
        },
      )
      // A refusal can arrive while the turn is still awaiting the old prompt.
      void candidate.catch(() => {})
      latestPrompt = candidate
      background?.interrupt()
      steering = true
      try {
        await replacement
      } finally {
        steering = false
      }
    },
    abort() {
      if (aborted) return
      aborted = true
      background?.interrupt()
      if (streaming && sessionId && peer) {
        void peer.acp.cancel({ sessionId }).catch(() => peer?.child.kill())
        cancellationTimer = setTimeout(() => peer?.child.kill('SIGKILL'), 5000)
      } else {
        peer?.child.kill()
      }
      for (const reply of permissions.values()) reply()
    },
  })

  try {
    const db = getSessionDatabase()
    const existing = readStoredAcpSession(db, sessionTable, provider, request.conversationId, cwd)
    const userMessageId = (request.request.historyMessages ?? request.request.messages)
      .findLast((message) => message.role === 'user')?.id ?? null
    const replacingLast = Boolean(request.request.restartPolicy === 'replace-active' || request.request.replacesMessageId
      || (userMessageId && existing?.last_message_id === userMessageId))
    const previousSession = replacingLast ? undefined : existing?.session_id
    let checkout = checkedOutSessions.get(key)
    while (checkout) {
      if (!replacingLast) throw new Error(`This ${label} session already has an active turn.`)
      await checkout
      if (aborted) throw new Error(`${label} turn cancelled.`)
      checkout = checkedOutSessions.get(key)
    }
    releaseCheckout = holdSession(key)
    if (!hasAcpPromptInput(request, !previousSession)) {
      throw new Error(`Enter a message or attach a file to send to ${label}.`)
    }
    if (aborted) throw new Error(`${label} turn cancelled.`)
    const existingPeer = sessions.get(key)
    if (existingPeer && previousSession && existingPeer.sessionId === previousSession
        && existingPeer.environmentKey === environmentKey) {
      peer = existingPeer
      peer.attach(input)
    } else {
      await existingPeer?.close()
      let browserMcp: AcpBrowserMcp | undefined
      if (options.needsBrowserMcp !== false) {
        browserMcp = await startAcpBrowserMcp(input)
      }
      try {
        if (aborted) throw new Error(`${label} turn cancelled.`)
        const spawned = options.spawnAcp(cwd, input.environment)
        const child = spawned instanceof Promise ? await spawned : spawned
        const created = new AcpSession(child, {
          provider,
          label,
          browserMcp,
          environmentKey,
          supportsSteering: options.supportsSteering,
          supportsHttpMcp: options.supportsHttpMcp,
          allowUnadvertisedLoadSession: options.allowUnadvertisedLoadSession,
          recoverStaleSession: options.recoverStaleSession,
          onClose: () => {
            if (sessions.get(key) === created) sessions.delete(key)
          },
        })
        sessions.set(key, created)
        peer = created
      } catch (error) {
        await browserMcp?.close()
        throw error
      }
      if (aborted) throw new Error(`${label} turn cancelled.`)
      await peer.initialize(cwd, previousSession)
    }
    sessionId = peer.sessionId
    if (!sessionId) throw new Error(`${label} did not return a session ID.`)
    const currentPeer = peer
    const repeatContext = !currentPeer.usedExistingSession
    const content = await acpPrompt(request, repeatContext, currentPeer.promptCapabilities)
    if (content.length === 0) throw new Error(`Enter a message or attach a file to send to ${label}.`)
    const { acp } = currentPeer
    supportsSteering = currentPeer.supportsSteering
    currentPeer.sessionUpdate = update => {
      if (update.sessionId !== sessionId || !streaming) return
      transcript.update(update.update)
      background?.update(update.update)
    }
    currentPeer.requestPermission = async (params): Promise<RequestPermissionResponse> => {
      if (!streaming || aborted || params.sessionId !== sessionId) {
        return { outcome: { outcome: 'cancelled' } }
      }
      return requestAcpPermission(params, input, transcript, permissions, () => streaming && !aborted, { provider })
    }
    currentPeer.configuration = await currentPeer.call(applyAcpApprovalMode(
      acp,
      sessionId,
      currentPeer.configuration,
      request.context.runtime.permissionMode,
      request.context.runtime.chatMode,
    ))
    currentPeer.configuration = await currentPeer.call(applyAcpModel(acp, sessionId, currentPeer.configuration,
      request.context.runtime.model?.trim() || request.request.model?.trim(),
      request.context.runtime.intelligenceLevel,
      { provider, label, allowLegacyVariants: options.allowLegacyModelVariants }))
    if (aborted) throw new Error(`${label} turn cancelled.`)
    streaming = true
    const activeSessionId = sessionId
    prompt = blocks => currentPeer.call(acp.prompt({ sessionId: activeSessionId, prompt: blocks }))
    latestPrompt = prompt(content)
    if (supportsSteering) sink.readyForSteer?.()
    let result: PromptResponse
    for (;;) {
      const current = latestPrompt
      try {
        result = await current
      } catch (error) {
        if (latestPrompt === current) throw error
        continue
      }
      if (latestPrompt !== current) continue
      if (!aborted && result.stopReason === 'end_turn') {
        const pending = background?.wait()
        if (pending) await currentPeer.call(pending)
      }
      if (latestPrompt === current) break
    }
    streaming = false
    transcript.finish()
    saveStoredAcpSession(db, sessionTable, provider, request.conversationId, cwd, sessionId, userMessageId)
    reusable = !aborted && result.stopReason !== 'cancelled'
    if (aborted || result.stopReason === 'cancelled') {
      sink.end({ ok: false, reason: 'aborted' })
    } else if (result.stopReason === 'max_tokens' || result.stopReason === 'max_turn_requests') {
      sink.end({ ok: false, reason: 'error', message: `${label} reached its turn limit.` })
    } else if (result.stopReason === 'refusal') {
      sink.end({ ok: false, reason: 'error', message: `${label} stopped without completing the request.` })
    } else {
      sink.end({ ok: true, reason: 'completed' })
    }
  } catch (error) {
    transcript.finish()
    if (aborted) {
      sink.end({ ok: false, reason: 'aborted' })
    } else {
      const detail = error instanceof RequestError
        ? (error.data as { error?: { message?: unknown } } | undefined)?.error?.message
        : undefined
      const reason = redactHarnessLogText(typeof detail === 'string'
        ? detail : acpRequestError(error)?.message ?? (error instanceof Error ? error.message : String(error)))
      let message = formatAcpErrorMessage(label, reason, options.prefixErrorWithLabel !== false)
      if (/authentication required|not authenticated|no credentials/i.test(reason)) {
        await options.onAuthRequired?.().catch(() => {})
        message = options.authRequiredMessage
          ?? `[${label}] Authentication required. Sign in or configure ${label} in Settings → Agents and try again.`
      }
      sink.end({ ok: false, reason: 'error', message })
    }
  } finally {
    if (cancellationTimer) clearTimeout(cancellationTimer)
    for (const reply of permissions.values()) reply()
    activeRuns.delete(requestId)
    background?.interrupt()
    if (reusable && peer) {
      if (options.allowBackgroundTurns) {
        parkAcpSession(key, peer, { chatId: input.chatId, request, cwd }, {
          provider,
          label,
          startAgentTurn: options.startAgentTurn,
        })
      } else {
        peer.idle()
      }
    } else {
      await peer?.close().catch(() => {})
    }
    releaseCheckout?.()
  }
}
