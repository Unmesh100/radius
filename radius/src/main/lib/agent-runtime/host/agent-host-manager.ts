import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import path from 'node:path'

import type { AgentEvent } from '@inspector/chat-core'
import type {
  RadiusAgentHostClientMessage,
  RadiusAgentHostBrowserHarnessContext,
  RadiusAgentHostImage,
  RadiusAgentHostPiConfig,
  RadiusAgentHostRuntimeSettings,
  RadiusAgentHostServerMessage,
} from '@shared/agent-runtime/agent-host-contracts'
import type { BrowserShellChatEndPayload } from '@shared/chat/contracts'
import type { ParsedPiRuntimeModel } from '@shared/pi/codex-models'

import {
  ensurePiInspectorRuntimeExtension,
  getBundledPiCliPath,
  getPiNodeRuntimeCommand,
  getPiRuntimeEnv,
  getPiSessionsRoot,
} from '@main/lib/pi/pi-cli'
import { ensureBrowserHarnessRpcStarted } from '@main/features/browser-harness/rpc/browser-harness-runtime'
import { captureProcessHealthDiagnostic } from '@main/lib/observability/process-health-sentry-adapter'
import { loadEnabledSkillPaths, onSkillsChanged } from '@main/lib/skills/skills-service'
import { writeJsonLineToWritable } from '@main/lib/encoding/safe-utf8'

type PiTurnCallbacks = {
  onEvent(event: AgentEvent, modelId: string): void
  onAuthFallback(message: string, conversationId: string): void
}

export type StartHostedPiTurnOptions = {
  requestId: string
  chatId: string
  conversationId: string
  cwd: string
  environment?: Record<string, string>
  runId: string
  modelId: string
  selectedModel: ParsedPiRuntimeModel
  runtimeSettings: RadiusAgentHostRuntimeSettings
  browserHarness: RadiusAgentHostBrowserHarnessContext
  prompt: string
  images: RadiusAgentHostImage[]
}

export type GenerateHostedPiTitleOptions = {
  requestId: string
  chatId: string
  cwd: string
  selectedModel: ParsedPiRuntimeModel
  runtimeSettings: RadiusAgentHostRuntimeSettings
  prompt: string
}

type PendingPiTurn = PiTurnCallbacks & {
  resolve: (payload: BrowserShellChatEndPayload) => void
  reject: (error: Error) => void
}

type PendingPiTitle = {
  resolve: (title: string | null) => void
  reject: (error: Error) => void
}

type PendingPiSteer = {
  requestId: string
  resolve: () => void
  reject: (error: Error) => void
  timeout: NodeJS.Timeout
}

const HOST_READY_TIMEOUT_MS = 5_000
const PI_STEER_ACK_TIMEOUT_MS = 5_000

class RadiusAgentHostManager {
  private child: ChildProcessWithoutNullStreams | null = null
  private stdoutBuffer = ''
  private readyPromise: Promise<void> | null = null
  private resolveReady: (() => void) | null = null
  private rejectReady: ((error: Error) => void) | null = null
  private readyTimeout: NodeJS.Timeout | null = null
  private piConfigPromise: Promise<RadiusAgentHostPiConfig> | null = null
  private readonly pendingPiTurns = new Map<string, PendingPiTurn>()
  private readonly pendingPiTitles = new Map<string, PendingPiTitle>()
  private readonly pendingPiSteers = new Map<string, PendingPiSteer>()

  constructor() {
    onSkillsChanged(() => {
      this.piConfigPromise = null
      this.resetIdlePiSessions()
    })
  }

  async startPiTurn(
    options: StartHostedPiTurnOptions,
    callbacks: PiTurnCallbacks,
  ): Promise<BrowserShellChatEndPayload> {
    await this.ensureStarted()
    const pi = await this.buildPiConfig()
    const message: RadiusAgentHostClientMessage = {
      type: 'start_pi_turn',
      ...options,
      pi,
    }

    return new Promise<BrowserShellChatEndPayload>((resolve, reject) => {
      this.pendingPiTurns.set(options.requestId, {
        ...callbacks,
        resolve,
        reject,
      })
      try {
        this.send(message)
      } catch (error) {
        this.pendingPiTurns.delete(options.requestId)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  async generatePiTitle(options: GenerateHostedPiTitleOptions): Promise<string | null> {
    await this.ensureStarted()
    const pi = await this.buildPiConfig()
    const message: RadiusAgentHostClientMessage = {
      type: 'generate_pi_title',
      ...options,
      pi,
    }

    return new Promise<string | null>((resolve, reject) => {
      this.pendingPiTitles.set(options.requestId, { resolve, reject })
      try {
        this.send(message)
      } catch (error) {
        this.pendingPiTitles.delete(options.requestId)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  abortPiTurn(requestId: string): void {
    this.sendIfStarted({
      type: 'abort_pi_turn',
      requestId,
    })
  }

  async steerPiTurn(requestId: string, message: string, images?: RadiusAgentHostImage[]): Promise<void> {
    const steerId = randomUUID()
    return await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pendingPiSteers.delete(steerId)
        reject(new Error('Timed out waiting for inference provider steer acceptance.'))
      }, PI_STEER_ACK_TIMEOUT_MS)
      timeout.unref?.()
      this.pendingPiSteers.set(steerId, { requestId, resolve, reject, timeout })
      try {
        this.send({
          type: 'steer_pi_turn',
          requestId,
          steerId,
          message,
          ...(images?.length ? { images } : {}),
        })
      } catch (error) {
        clearTimeout(timeout)
        this.pendingPiSteers.delete(steerId)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  resetIdlePiSessions(): void {
    this.piConfigPromise = null
    this.sendIfStarted({ type: 'reset_idle_pi_sessions' })
  }

  private async buildPiConfig(): Promise<RadiusAgentHostPiConfig> {
    this.piConfigPromise ??= this.createPiConfig().catch((error) => {
      this.piConfigPromise = null
      throw error
    })
    return this.piConfigPromise
  }

  private async createPiConfig(): Promise<RadiusAgentHostPiConfig> {
    const cliPath = getBundledPiCliPath()
    if (!cliPath) {
      throw new Error(
        'Bundled inference provider agent is not installed in this build. Install dependencies so @earendil-works/pi-coding-agent is available.',
      )
    }

    const browserHarnessRpc = await ensureBrowserHarnessRpcStarted()
    const skillPaths = await loadEnabledSkillPaths().catch((error) => {
      console.warn('[radius-agent-host] failed to load Pi skill paths:', error)
      return [] as string[]
    })
    const runtime = getPiNodeRuntimeCommand()

    return {
      cliPath,
      nodeRuntimeCommand: runtime.command,
      extensionPath: await ensurePiInspectorRuntimeExtension(),
      sessionsRoot: getPiSessionsRoot(),
      skillPaths,
      env: getPiRuntimeEnv({
        INSPECTOR_BROWSER_HARNESS_RPC_URL: browserHarnessRpc.url,
        INSPECTOR_BROWSER_HARNESS_RPC_TOKEN: browserHarnessRpc.token,
      }),
      browserHarnessRpc,
    }
  }

  private ensureStarted(): Promise<void> {
    if (this.child && !this.child.killed && this.readyPromise === null) {
      return Promise.resolve()
    }
    if (this.readyPromise) return this.readyPromise

    const runtime = getPiNodeRuntimeCommand()
    const child = spawn(runtime.command, [this.getHostEntryPath()], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        ...runtime.env,
        FORCE_COLOR: '0',
        NO_COLOR: '1',
      },
      stdio: 'pipe',
      windowsHide: true,
    })

    this.child = child
    this.stdoutBuffer = ''
    this.readyPromise = new Promise<void>((resolve, reject) => {
      this.resolveReady = resolve
      this.rejectReady = reject
      this.readyTimeout = setTimeout(() => {
        this.rejectHostReady(new Error('Timed out waiting for Radius agent host to start.'))
      }, HOST_READY_TIMEOUT_MS)
    })

    child.stdout.on('data', (chunk) => {
      this.handleStdout(chunk.toString('utf8'))
    })
    child.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8').trim()
      if (text) console.warn('[radius-agent-host] stderr:', text)
    })
    child.once('error', (error) => {
      this.handleHostTerminated(error instanceof Error ? error : new Error(String(error)))
    })
    child.once('exit', (code, signal) => {
      const exitDescription = signal ? `signal ${signal}` : `code ${code ?? 'unknown'}`
      if (signal !== null || (code !== null && code !== 0)) {
        captureProcessHealthDiagnostic({
          kind: 'agent-host-exited-abnormally',
          processName: 'agent-host',
          message: `Radius agent host exited abnormally with ${exitDescription}.`,
          extra: { code, signal },
        })
      }
      this.handleHostTerminated(new Error(`Radius agent host exited with ${exitDescription}`))
    })

    return this.readyPromise
  }

  private getHostEntryPath(): string {
    // The host entry is emitted next to the main bundle (`out/main`). When this
    // module is code-split, `__dirname` is `out/main/chunks`, so probe the
    // parent directory too — otherwise the Pi host crash-loops on
    // MODULE_NOT_FOUND.
    const candidates = [
      path.join(__dirname, 'agent-host.js'),
      path.join(__dirname, '..', 'agent-host.js'),
    ]
    for (const candidate of candidates) {
      if (existsSync(candidate)) return candidate
    }
    return candidates[0]
  }

  private send(message: RadiusAgentHostClientMessage): void {
    if (!this.child || this.child.killed) {
      throw new Error('Radius agent host is not running.')
    }
    writeJsonLineToWritable(this.child.stdin, message)
  }

  private sendIfStarted(message: RadiusAgentHostClientMessage): void {
    if (!this.child || this.child.killed) return
    try {
      this.send(message)
    } catch {
      // Abort/reset commands are best-effort if the host is already gone.
    }
  }

  private handleStdout(text: string): void {
    this.stdoutBuffer += text
    let newlineIndex = this.stdoutBuffer.indexOf('\n')
    while (newlineIndex >= 0) {
      const line = this.stdoutBuffer.slice(0, newlineIndex).trim()
      this.stdoutBuffer = this.stdoutBuffer.slice(newlineIndex + 1)
      if (line) this.handleLine(line)
      newlineIndex = this.stdoutBuffer.indexOf('\n')
    }
  }

  private handleLine(line: string): void {
    let message: RadiusAgentHostServerMessage
    try {
      message = JSON.parse(line) as RadiusAgentHostServerMessage
    } catch {
      console.warn('[radius-agent-host] stdout:', line)
      return
    }

    switch (message.type) {
      case 'ready':
        this.resolveHostReady()
        return
      case 'pong':
        return
      case 'host_diagnostic':
        captureProcessHealthDiagnostic({
          kind: message.kind,
          processName: message.processName,
          level: message.kind === 'fatal-signal-listener-blocked' ? 'warning' : 'error',
          message: message.message,
          extra: message.extra,
        })
        return
      case 'pi_event': {
        const pending = this.pendingPiTurns.get(message.requestId)
        pending?.onEvent(message.event, message.modelId)
        return
      }
      case 'pi_auth_fallback': {
        const pending = this.pendingPiTurns.get(message.requestId)
        pending?.onAuthFallback(message.message, message.conversationId)
        return
      }
      case 'pi_turn_end': {
        const pending = this.pendingPiTurns.get(message.requestId)
        if (!pending) return
        this.pendingPiTurns.delete(message.requestId)
        pending.resolve(message.payload)
        return
      }
      case 'pi_turn_steered': {
        const pending = this.pendingPiSteers.get(message.steerId)
        if (!pending || pending.requestId !== message.requestId) return
        clearTimeout(pending.timeout)
        this.pendingPiSteers.delete(message.steerId)
        pending.resolve()
        return
      }
      case 'pi_turn_steer_failed': {
        const pending = this.pendingPiSteers.get(message.steerId)
        if (!pending || pending.requestId !== message.requestId) return
        clearTimeout(pending.timeout)
        this.pendingPiSteers.delete(message.steerId)
        pending.reject(new Error(message.message))
        return
      }
      case 'pi_title_generated': {
        const pending = this.pendingPiTitles.get(message.requestId)
        if (!pending) return
        this.pendingPiTitles.delete(message.requestId)
        if (message.error) {
          pending.reject(new Error(message.error))
        } else {
          pending.resolve(message.title)
        }
        return
      }
      case 'error': {
        if (!message.requestId) {
          console.warn('[radius-agent-host] error:', message.message)
          return
        }
        const pending = this.pendingPiTurns.get(message.requestId)
        if (pending) {
          this.pendingPiTurns.delete(message.requestId)
          pending.reject(new Error(message.message))
          return
        }
        const pendingTitle = this.pendingPiTitles.get(message.requestId)
        if (!pendingTitle) return
        this.pendingPiTitles.delete(message.requestId)
        pendingTitle.reject(new Error(message.message))
        return
      }
    }
  }

  private resolveHostReady(): void {
    if (this.readyTimeout) {
      clearTimeout(this.readyTimeout)
      this.readyTimeout = null
    }
    this.resolveReady?.()
    this.readyPromise = null
    this.resolveReady = null
    this.rejectReady = null
  }

  private rejectHostReady(error: Error): void {
    if (this.readyTimeout) {
      clearTimeout(this.readyTimeout)
      this.readyTimeout = null
    }
    this.rejectReady?.(error)
    this.readyPromise = null
    this.resolveReady = null
    this.rejectReady = null
  }

  private handleHostTerminated(error: Error): void {
    this.rejectHostReady(error)
    this.child = null
    for (const [requestId, pending] of this.pendingPiTurns) {
      this.pendingPiTurns.delete(requestId)
      pending.reject(error)
    }
    for (const [requestId, pending] of this.pendingPiTitles) {
      this.pendingPiTitles.delete(requestId)
      pending.reject(error)
    }
    for (const [steerId, pending] of this.pendingPiSteers) {
      clearTimeout(pending.timeout)
      this.pendingPiSteers.delete(steerId)
      pending.reject(error)
    }
  }
}

export const radiusAgentHostManager = new RadiusAgentHostManager()
