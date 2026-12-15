import type { WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import type { EventEmitter } from 'node:events'
import { parseTerminalPopoutPageUrl } from '@shared/internal-pages/urls'
import { nativeTerminalChannel, NATIVE_TERMINAL_CHANNEL_PREFIX } from '@shared/terminal/native-terminal-bridge'
import {
  RADIUS_CORE_API_READY_REQUEST_CHANNEL, RADIUS_CORE_API_READY_CHANNEL,
  RADIUS_CORE_API_REQUEST_CHANNEL, RADIUS_CORE_API_RESPONSE_CHANNEL,
  RADIUS_CORE_API_SUBSCRIBE_CHANNEL, RADIUS_CORE_API_UNSUBSCRIBE_CHANNEL, RADIUS_CORE_API_EVENT_CHANNEL,
} from '@shared/radius-core-surfaces/api-bridge'
import {
  TERMINAL_START_CHANNEL, TERMINAL_WRITE_CHANNEL, TERMINAL_RESIZE_CHANNEL, TERMINAL_OUTPUT_PAUSED_CHANNEL,
  TERMINAL_STOP_CHANNEL, TERMINAL_STOP_SESSION_CHANNEL, TERMINAL_LIST_CHANNEL, TERMINAL_RUN_PROJECT_SCRIPT_CHANNEL,
  terminalDataChannel, terminalStateChannel,
} from '@shared/terminal/contracts'
import { nativeTerminalRuntime } from '../lib/terminal/lazy-terminal-ipc'

type Tab = { id: number; url?: string; webContents?: WebContents | null; webContentsHandleId?: number }
type Message = { webContentsHandleId: number; url: string; message: {
  kind?: string; channel?: string; args?: unknown; documentId?: string; documentNavigationId?: number
} }
export interface TerminalSurfaceWindow {
  isDestroyed(): boolean
  getBrowserTabs(): Tab[]
  getBrowserTab(id: number): Tab | null
  setBrowserSurfaceMessagesEnabled(id: number, enabled: boolean): boolean
  postBrowserSurfaceMessage(id: number, documentId: string, channel: string, payload: unknown): Promise<void>
  on(event: string, callback: (...args: never[]) => void): unknown
  removeListener(event: string, callback: (...args: never[]) => void): unknown
}
const commands = new Map([
  ['terminal.start', TERMINAL_START_CHANNEL], ['terminal.write', TERMINAL_WRITE_CHANNEL],
  ['terminal.resize', TERMINAL_RESIZE_CHANNEL], ['terminal.setOutputPaused', TERMINAL_OUTPUT_PAUSED_CHANNEL],
  ['terminal.stop', TERMINAL_STOP_CHANNEL], ['terminal.stopSession', TERMINAL_STOP_SESSION_CHANNEL],
  ['terminal.list', TERMINAL_LIST_CHANNEL], ['terminal.runProjectScript', TERMINAL_RUN_PROJECT_SCRIPT_CHANNEL],
])
type Binding = {
  owner: WindowTerminalBridge; wc: WebContents; tabId: number; handleId: number; url: string; document: string
  generation: string; readyOwner: WindowTerminalBridge | null; live: boolean; terminalIds: Set<string>
  replayCursors: Map<string, { cursor: number; ownerId?: string; sequence: number }>
  requestSequence: number; requests: Map<string, { work: Promise<unknown>; settled: boolean }>
  subscriptions: Map<string, { release(): void }>
  retire(): void
}
// A transfer changes window ownership, not the guest document or its PTY lease.
const documents = new WeakMap<WebContents, Binding>()
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : {}

/** Lightweight native transport; the PTY implementation loads only on demand. */
export class WindowTerminalBridge {
  private disposed = false
  private readonly bindings = new Set<Binding>()
  private readonly enabled = new WeakSet<WebContents>()
  constructor(private readonly window: TerminalSurfaceWindow, private readonly authorized: () => boolean,
    private readonly runtime = nativeTerminalRuntime, private readonly report: (error: unknown) => void = console.error,
    private readonly read: () => readonly Tab[] = () => window.getBrowserTabs(),
    private readonly captureAuthorization: () => (() => boolean) = () => authorized) {
    window.on('browser-tab-model-changed', this.refresh)
    window.on('browser-surface-message', this.receive)
    this.refresh()
  }

  readonly refresh = (): void => {
    if (this.disposed || this.window.isDestroyed()) return
    for (const tab of this.read()) {
      if (!parseTerminalPopoutPageUrl(tab.url)) continue
      const native = this.window.getBrowserTab(tab.id)
      const wc = native?.webContents
      if (!wc || wc.isDestroyed()) continue
      const binding = documents.get(wc)
      if (binding) {
        if (binding.owner !== this) { binding.generation = randomUUID(); binding.readyOwner = null }
        binding.owner.bindings.delete(binding)
        binding.owner = this
        binding.tabId = tab.id
        binding.handleId = native?.webContentsHandleId ?? tab.id
        this.bindings.add(binding)
        if (this.authorized() && binding.readyOwner !== this) {
          binding.readyOwner = this
          this.post(binding, RADIUS_CORE_API_READY_CHANNEL, { ready: true, hostGeneration: binding.generation })
        }
      }
      if (!this.enabled.has(wc) && this.window.setBrowserSurfaceMessagesEnabled(native?.webContentsHandleId ?? tab.id, true)) {
        this.enabled.add(wc)
      }
    }
  }

  private current(binding: Binding): boolean {
    if (!binding.live || this.disposed || this.window.isDestroyed() || !this.authorized() || binding.wc.isDestroyed()) return false
    return this.window.getBrowserTab(binding.tabId)?.webContents === binding.wc && binding.wc.getURL() === binding.url
  }
  private post(binding: Binding, channel: string, payload: unknown): void {
    const owner = binding.owner
    if (!owner.current(binding)) return
    void owner.window.postBrowserSurfaceMessage(binding.handleId, binding.document, nativeTerminalChannel(channel), payload).catch(this.report)
  }

  private readonly receive = (_event: unknown, incoming: Message): void => {
    const message = incoming?.message
    if (this.disposed || !this.authorized() || message?.kind !== 'message'
      || typeof message.channel !== 'string' || !message.channel.startsWith(NATIVE_TERMINAL_CHANNEL_PREFIX)
      || typeof message.documentId !== 'string' || !message.documentId
      || !Number.isSafeInteger(message.documentNavigationId)) return
    const tab = this.window.getBrowserTab(incoming.webContentsHandleId)
    const wc = tab?.webContents
    const scope = parseTerminalPopoutPageUrl(incoming.url)
    if (!tab || !wc || wc.isDestroyed() || !scope || wc.getURL() !== incoming.url) return
    const document = message.documentId + ':' + message.documentNavigationId
    let binding = documents.get(wc)
    if (binding && (binding.document !== document || binding.url !== incoming.url)) binding.retire()
    binding = documents.get(wc)
    if (!binding) {
      const events: EventEmitter = wc
      const created: Binding = {
        owner: this, wc, tabId: tab.id, handleId: incoming.webContentsHandleId, url: incoming.url, document,
        generation: randomUUID(), readyOwner: null, live: true, terminalIds: new Set(), replayCursors: new Map(), requestSequence: 0, requests: new Map(), subscriptions: new Map(),
        retire: () => {
          if (!created.live) return
          created.live = false
          for (const subscription of created.subscriptions.values()) subscription.release()
          created.subscriptions.clear(); created.requests.clear(); created.terminalIds.clear(); created.replayCursors.clear()
          created.owner.bindings.delete(created)
          if (documents.get(wc) === created) documents.delete(wc)
          for (const event of ['did-navigate', 'render-process-gone', 'destroyed']) events.removeListener(event, created.retire)
        },
      }
      for (const event of ['did-navigate', 'render-process-gone', 'destroyed']) events.once(event, created.retire)
      documents.set(wc, created)
      binding = created
    }
    binding.owner.bindings.delete(binding)
    if (binding.owner !== this) { binding.generation = randomUUID(); binding.readyOwner = null }
    binding.owner = this; this.bindings.add(binding)
    const state = binding, channel = message.channel.slice(NATIVE_TERMINAL_CHANNEL_PREFIX.length)
    const payload = record(Array.isArray(message.args) && message.args.length === 1 ? message.args[0] : message.args)
    const authorized = this.captureAuthorization()
    const current = () => (state.owner !== this || authorized()) && state.owner.current(state)
    if (channel === RADIUS_CORE_API_READY_REQUEST_CHANNEL) {
      state.readyOwner = this
      this.post(state, RADIUS_CORE_API_READY_CHANNEL, { ready: true, hostGeneration: state.generation })
      return
    }
    if (channel === RADIUS_CORE_API_REQUEST_CHANNEL) {
      const requestId = payload.requestId
      if (typeof requestId !== 'string' || requestId.length > 200) return
      let receipt = state.requests.get(requestId)
      if (!receipt) {
        // Ordered page commands have a high-water mark. Bounded receipt eviction
        // cannot turn a delayed retry into a second PTY write/start/script.
        if (!Number.isSafeInteger(payload.sequence) || (payload.sequence as number) <= state.requestSequence
          || state.requests.size >= 256) {
          this.post(state, RADIUS_CORE_API_RESPONSE_CHANNEL, { requestId, success: false, error: 'Stale or overloaded terminal request' })
          return
        }
        const requestSequence = payload.sequence as number
        state.requestSequence = requestSequence
        const work = (async () => {
          const path = typeof payload.path === 'string' ? payload.path : ''
          const command = commands.get(path)
          if (!command || !Array.isArray(payload.args)) throw Error('Unsupported terminal capability')
          const input = record(payload.args[0])
          if (!['terminal.list', 'terminal.runProjectScript'].includes(path)
            && (typeof input.ownerId !== 'string' || !input.ownerId)) throw Error('Terminal view owner is required')
          if (path === 'terminal.start' || path === 'terminal.stopSession' || path === 'terminal.list') {
            if ((input.scopeId !== undefined && input.scopeId !== scope.scopeId)
              || (input.conversationId !== undefined && input.conversationId !== scope.conversationId)
              || (input.projectPath != null && input.projectPath !== scope.projectPath)) throw Error('Terminal scope mismatch')
          } else if (typeof input.terminalId !== 'string' || !state.terminalIds.has(input.terminalId)) {
            throw Error('Terminal is not owned by this document')
          }
          const ownerId = typeof input.ownerId === 'string' ? input.ownerId : undefined
          if (path === 'terminal.stop' && typeof input.terminalId === 'string') {
            const pending = state.replayCursors.get(input.terminalId)
            if (pending && pending.sequence <= requestSequence && (ownerId === undefined || pending.ownerId === ownerId)) {
              state.replayCursors.delete(input.terminalId)
            }
          }
          const request = { ...input, ...(['terminal.start', 'terminal.stopSession', 'terminal.list'].includes(path)
            ? { scopeId: scope.scopeId, conversationId: scope.conversationId, projectPath: scope.projectPath } : {}) }
          const result = await this.runtime.invoke(wc, command, request, current)
          if (path === 'terminal.start' && record(result).success === true) {
            const id = record(record(result).snapshot).id
            if (typeof id === 'string' && state.live) {
              state.terminalIds.add(id)
              const cursor = record(result).replayCursor
              const existing = state.replayCursors.get(id)
              if (typeof cursor === 'number' && Number.isSafeInteger(cursor) && cursor >= 0 && (!existing || existing.sequence <= requestSequence)) {
                state.replayCursors.set(id, { cursor, ownerId, sequence: requestSequence })
              }
            }
          } else if ((path === 'terminal.stop' || path === 'terminal.stopSession') && record(result).success === true) {
            const targetId = path === 'terminal.stop'
              ? (typeof input.terminalId === 'string' ? input.terminalId : null)
              : (typeof record(record(result).snapshot).id === 'string' ? record(record(result).snapshot).id as string : null)
            if (targetId) {
              const pending = state.replayCursors.get(targetId)
              if (pending && pending.sequence <= requestSequence && (ownerId === undefined || pending.ownerId === ownerId)) {
                state.replayCursors.delete(targetId)
              }
            }
          }
          return path === 'terminal.list' && Array.isArray(result)
            ? result.filter(snapshot => state.terminalIds.has(record(snapshot).id as string)) : result
        })()
        receipt = { work, settled: false }
        state.requests.set(requestId, receipt)
        const completed = () => {
          const entry = state.requests.get(requestId)
          if (entry) entry.settled = true
          for (const [id, value] of state.requests) {
            if (state.requests.size <= 128) break
            if (value.settled) state.requests.delete(id)
          }
        }
        void work.then(completed, completed)
      }
      void receipt.work.then(result => this.post(state, RADIUS_CORE_API_RESPONSE_CHANNEL, { requestId, success: true, result }),
        error => this.post(state, RADIUS_CORE_API_RESPONSE_CHANNEL, { requestId, success: false,
          error: error instanceof Error ? error.message : String(error) }))
      return
    }
    const id = payload.subscriptionId
    if (typeof id !== 'string' || id.length > 200) return
    if (channel === RADIUS_CORE_API_UNSUBSCRIBE_CHANNEL) {
      state.subscriptions.get(id)?.release(); state.subscriptions.delete(id); return
    }
    if (channel !== RADIUS_CORE_API_SUBSCRIBE_CHANNEL || !Array.isArray(payload.args)) return
    const terminalId = payload.args[0], path = payload.path
    if (typeof terminalId !== 'string' || !state.terminalIds.has(terminalId)
      || (path !== 'terminal.onData' && path !== 'terminal.onState')) return
    state.subscriptions.get(id)?.release()
    if (state.subscriptions.size >= 256 && !state.subscriptions.has(id)) return
    const subscription = { release: () => {} }
    state.subscriptions.set(id, subscription)
    const cursor = path === 'terminal.onData' ? state.replayCursors.get(terminalId)?.cursor : undefined
    if (path === 'terminal.onData') state.replayCursors.delete(terminalId)
    void this.runtime.observe(wc, path === 'terminal.onData' ? terminalDataChannel(terminalId) : terminalStateChannel(terminalId),
      value => this.post(state, RADIUS_CORE_API_EVENT_CHANNEL, { subscriptionId: id, payload: value }),
      () => current() && state.subscriptions.get(id) === subscription, cursor).then(release => {
      if (!current() || state.subscriptions.get(id) !== subscription) release()
      else subscription.release = release
    }).catch(error => { if (current() && state.subscriptions.get(id) === subscription) this.report(error) })
  }

  readonly dispose = (): void => {
    if (this.disposed) return
    this.disposed = true
    this.window.removeListener('browser-tab-model-changed', this.refresh)
    this.window.removeListener('browser-surface-message', this.receive)
    // A transferred document belongs to its destination. Retire only closed guests.
    for (const binding of this.bindings) if (binding.wc.isDestroyed()) binding.retire()
    this.bindings.clear()
  }
}
