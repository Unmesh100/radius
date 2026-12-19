import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { Readable, Writable } from 'node:stream'
import {
  ClientSideConnection,
  PROTOCOL_VERSION,
  ndJsonStream,
  type AvailableCommand,
  type InitializeResponse,
  type LoadSessionResponse,
  type PromptCapabilities,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionNotification,
} from '@agentclientprotocol/sdk'
import { acpRequestError } from '@main/lib/agent-runtime/acp-login.ts'
import type { RuntimeAgentTurnStartInput } from '@main/lib/agent-runtime/extensions/types.ts'
import type { AcpBrowserMcp } from './browser-mcp.ts'

export type AcpSpawn = (cwd: string, environment?: NodeJS.ProcessEnv) =>
  Promise<ChildProcessWithoutNullStreams> | ChildProcessWithoutNullStreams

export interface AcpSessionOptions {
  provider: string
  label: string
  browserMcp?: AcpBrowserMcp
  environmentKey: string
  supportsSteering?: (initialized: InitializeResponse) => boolean
  supportsHttpMcp?: (initialized: InitializeResponse) => boolean
  allowUnadvertisedLoadSession?: boolean
  recoverStaleSession?: boolean
  onClose: () => void
}

function readSteeringSupported(initialized: InitializeResponse): boolean {
  const meta = initialized._meta as { steering?: { supported?: unknown } } | undefined
  return meta?.steering?.supported === true
}

function readStartupBanner(meta: unknown): string | undefined {
  if (!meta || typeof meta !== 'object') return undefined
  const record = meta as Record<string, unknown>
  if (typeof record.startupInfo === 'string' && record.startupInfo.length > 0) {
    return record.startupInfo
  }
  for (const value of Object.values(record)) {
    if (!value || typeof value !== 'object') continue
    const nested = (value as { startupInfo?: unknown }).startupInfo
    if (typeof nested === 'string' && nested.length > 0) return nested
  }
  return undefined
}

function isStaleSessionError(error: unknown): boolean {
  const rpcError = acpRequestError(error)
  if (rpcError?.code === -32602) return true
  const text = rpcError?.message ?? (error instanceof Error ? error.message : String(error))
  return /unknown session|session[\s_-]*id.*not found|session not found|no such session|invalid session/i.test(text)
}

export class AcpSession {
  readonly acp: ClientSideConnection
  readonly terminated: Promise<never>
  readonly provider: string
  readonly label: string
  readonly environmentKey: string
  private browserMcp?: AcpBrowserMcp
  private idleTimer?: NodeJS.Timeout
  private closed = false
  private pendingStartupBanner?: string
  private pendingSessionId?: string
  private pendingConfigOptions?: LoadSessionResponse['configOptions']
  private pendingModeId?: string
  sessionId?: string
  usedExistingSession = false
  initialized?: InitializeResponse
  configuration: LoadSessionResponse = {}
  availableCommands?: AvailableCommand[]
  supportsSteering = false
  httpMcpSupported = false
  sessionUpdate?: (update: SessionNotification) => void | Promise<void>
  requestPermission?: (request: RequestPermissionRequest) => Promise<RequestPermissionResponse>

  constructor(
    readonly child: ChildProcessWithoutNullStreams,
    private readonly options: AcpSessionOptions,
  ) {
    this.provider = options.provider
    this.label = options.label
    this.browserMcp = options.browserMcp
    this.environmentKey = options.environmentKey
    child.stderr.resume()
    this.terminated = new Promise<never>((_, reject) => {
      child.once('error', reject)
      child.once('close', (code, signal) => {
        reject(new Error(`${this.label} exited (${code ?? signal ?? 'unknown'}).`))
      })
    })
    void this.terminated.catch(() => { void this.close().catch(() => {}) })
    this.acp = new ClientSideConnection(() => ({
      sessionUpdate: async notification => {
        const { sessionId, update } = notification
        const targetId = this.sessionId ?? this.pendingSessionId
        if (!targetId || targetId === sessionId) {
          if (update.sessionUpdate === 'config_option_update') {
            if (this.sessionId) this.configuration.configOptions = update.configOptions
            else this.pendingConfigOptions = update.configOptions
          }
          if (update.sessionUpdate === 'current_mode_update') {
            if (this.sessionId) {
              if (this.configuration.modes) this.configuration.modes.currentModeId = update.currentModeId
            } else {
              this.pendingModeId = update.currentModeId
            }
          }
          if (update.sessionUpdate === 'available_commands_update') {
            this.availableCommands = update.availableCommands
          }
        }
        if (
          this.pendingStartupBanner
          && update.sessionUpdate === 'agent_message_chunk'
          && update.content?.type === 'text'
          && update.content.text === this.pendingStartupBanner
        ) {
          this.pendingStartupBanner = undefined
          return
        }
        await this.sessionUpdate?.(notification)
      },
      requestPermission: async request => this.requestPermission?.(request) ?? { outcome: { outcome: 'cancelled' } },
    }), ndJsonStream(
      Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
      Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
    ))
    void this.acp.closed.catch(() => {})
  }

  get promptCapabilities(): PromptCapabilities | undefined {
    return this.initialized?.agentCapabilities?.promptCapabilities
  }

  call<T>(response: Promise<T>): Promise<T> {
    return Promise.race([response, this.terminated])
  }

  private applyInitialConfiguration(response: LoadSessionResponse): LoadSessionResponse {
    const configOptions = this.pendingConfigOptions ?? response.configOptions
    const modes = response.modes && this.pendingModeId
      ? { ...response.modes, currentModeId: this.pendingModeId }
      : response.modes
    this.pendingConfigOptions = undefined
    this.pendingModeId = undefined
    return {
      ...response,
      ...(configOptions !== undefined ? { configOptions } : {}),
      ...(modes !== undefined ? { modes } : {}),
    }
  }

  private async startFreshSession(params: { cwd: string; mcpServers: AcpBrowserMcp['server'][] }): Promise<void> {
    this.pendingSessionId = undefined
    this.pendingConfigOptions = undefined
    this.pendingModeId = undefined
    const session = await this.call(this.acp.newSession(params))
    this.pendingStartupBanner = readStartupBanner(session._meta)
    this.configuration = this.applyInitialConfiguration(session)
    this.sessionId = session.sessionId
    this.usedExistingSession = false
  }

  async initialize(cwd: string, resumeId?: string): Promise<void> {
    const initialized = await this.call(this.acp.initialize({
      protocolVersion: PROTOCOL_VERSION,
      clientInfo: { name: 'radius', title: 'Radius', version: '1' },
      clientCapabilities: {},
    }))
    if (initialized.protocolVersion !== PROTOCOL_VERSION) {
      throw new Error(`Unsupported ${this.label} protocol version.`)
    }
    this.initialized = initialized
    this.supportsSteering = this.options.supportsSteering
      ? this.options.supportsSteering(initialized)
      : readSteeringSupported(initialized)
    this.httpMcpSupported = this.browserMcp
      ? (this.options.supportsHttpMcp
        ? this.options.supportsHttpMcp(initialized)
        : initialized.agentCapabilities?.mcpCapabilities?.http === true)
      : false
    if (!this.httpMcpSupported && this.browserMcp) {
      const unusedMcp = this.browserMcp
      this.browserMcp = undefined
      await unusedMcp.close().catch(() => {})
    }
    const mcpServers = this.httpMcpSupported && this.browserMcp ? [this.browserMcp.server] : []
    const params = { cwd, mcpServers }
    const canResume = Boolean(initialized.agentCapabilities?.sessionCapabilities?.resume)
    const canLoad = initialized.agentCapabilities?.loadSession === true
      || this.options.allowUnadvertisedLoadSession === true
    if (resumeId && (canResume || canLoad)) {
      this.pendingSessionId = resumeId
      this.pendingConfigOptions = undefined
      this.pendingModeId = undefined
      const request = { ...params, sessionId: resumeId }
      try {
        const loaded = await this.call(canResume
          ? this.acp.unstable_resumeSession(request)
          : this.acp.loadSession(request))
        this.configuration = this.applyInitialConfiguration(loaded)
        this.pendingSessionId = undefined
        this.sessionId = resumeId
        this.usedExistingSession = true
      } catch (error) {
        this.pendingSessionId = undefined
        this.pendingConfigOptions = undefined
        this.pendingModeId = undefined
        if (this.options.recoverStaleSession !== false && isStaleSessionError(error)) {
          await this.startFreshSession(params)
        } else {
          throw error
        }
      }
    } else {
      await this.startFreshSession(params)
    }
    if (!this.sessionId) throw new Error(`${this.label} did not return a session ID.`)
  }

  attach(input: RuntimeAgentTurnStartInput): void {
    clearTimeout(this.idleTimer)
    this.sessionUpdate = undefined
    this.requestPermission = undefined
    this.usedExistingSession = true
    this.browserMcp?.attach(input)
  }

  idle(): void {
    if (this.closed) return
    this.browserMcp?.detach()
    this.requestPermission = undefined
    this.sessionUpdate = undefined
    this.idleTimer = setTimeout(() => { void this.close().catch(() => {}) }, 30 * 60_000).unref()
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    this.sessionUpdate = undefined
    this.requestPermission = undefined
    clearTimeout(this.idleTimer)
    this.options.onClose()
    this.child.stdin.end()
    const drained = this.child.exitCode === null && this.child.signalCode === null
      ? new Promise<void>(resolve => {
        const timer = setTimeout(() => this.child.kill('SIGKILL'), 1000).unref()
        this.child.once('close', () => {
          clearTimeout(timer)
          resolve()
        })
      })
      : Promise.resolve()
    await Promise.all([drained, this.browserMcp?.close()])
  }
}
