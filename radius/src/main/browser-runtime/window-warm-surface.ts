import type { WebContents } from 'electron'
import { WarmNewtabSurfaceKeeper, type WarmNewtabSurfaceHandle } from '@shared/browser-runtime/warm-newtab-surface'
import type { NewtabPresentationSeed } from '@shared/internal-pages/newtab-presentation-seed'
import { stripNewtabPresentationSeedFromUrl, withNewtabPresentationSeed } from '@shared/internal-pages/newtab-presentation-seed'
import { stripChatCreationSeed } from '@shared/chat/chat-creation-seed'
import { stripInitialChatComposerFocus } from '@shared/chat/chat-url'
import { metadataWithRadiusCoreSurfaceInstanceForInternalPageUrl } from '@shared/internal-pages/urls'

type NativeMessage = { webContentsHandleId: number; url: string; message: {
  kind?: string; channel?: string; args?: unknown; documentId?: string; documentNavigationId?: number
} }
export interface NativeWarmSurfaceWindow {
  isDestroyed(): boolean
  createDetachedBrowserSurface(options: Record<string, unknown>): { webContentsHandleId: number; webContents: WebContents } | null
  destroyDetachedBrowserSurface(id: number): boolean
  setBrowserSurfaceMessagesEnabled(id: number, enabled: boolean): boolean
  postBrowserSurfaceMessage(id: number, documentId: string, channel: string, payload: unknown): Promise<void>
  promoteDetachedWebContents(id: number, options: Record<string, unknown>): { promoted: boolean; reason?: string }
  on(event: 'browser-surface-message', listener: (event: unknown, payload: NativeMessage) => void): unknown
  removeListener(event: 'browser-surface-message', listener: (event: unknown, payload: NativeMessage) => void): unknown
}
function hasNativeSurfaceApi(value: unknown): value is NativeWarmSurfaceWindow {
  return value !== null && typeof value === 'object' && [
    'isDestroyed', 'createDetachedBrowserSurface', 'destroyDetachedBrowserSurface',
    'setBrowserSurfaceMessagesEnabled', 'postBrowserSurfaceMessage', 'promoteDetachedWebContents',
    'on', 'removeListener',
  ].every(name => typeof Reflect.get(value, name) === 'function')
}
export function requireNativeWarmSurfaceWindow(value: unknown): NativeWarmSurfaceWindow {
  if (!hasNativeSurfaceApi(value)) throw Error('This Electron build lacks native detached-surface ownership')
  return value
}
export interface WindowWarmSurfacePort {
  window: NativeWarmSurfaceWindow
  enabled(): boolean
  authorized(): boolean
  target(): string
  options(url: string): Record<string, unknown>
  seed(): NewtabPresentationSeed
  schedule?(callback: () => void, initial: boolean): () => void
  /** Observes the existing native frame fence; must not replace its waiter. */
  observePresentation?(presented: () => void): () => void
}
type Handle = WarmNewtabSurfaceHandle & { metadata: unknown; release(): void; receive(message: NativeMessage): void }

// Boot removes one-shot presentation parameters with replaceState. Accept
// only those exact removals, never a changed seed, route, scope or fragment.
function bootUrls(url: string): Set<string> {
  const urls = new Set([url])
  for (const strip of [stripNewtabPresentationSeedFromUrl, stripChatCreationSeed, stripInitialChatComposerFocus]) {
    for (const candidate of [...urls]) urls.add(strip(candidate))
  }
  return urls
}

/** Optional prewarm belongs to the native window, not the host document.
 * There is one surface, one generation and one synchronous native promotion.
 * Failed readiness/promotion leaves the caller's ordinary cold path intact. */
export class WindowWarmSurface {
  private keeper: WarmNewtabSurfaceKeeper<Handle> | undefined
  private generation: string | undefined
  private availableId: number | null = null
  private disposed = false
  private awaitingPresentation = false
  private refillPresented = false
  private readonly stopPresentation: () => void
  private readonly handles = new Map<number, Handle>()
  private readonly holds = new Set<string>()
  private readonly receive = (_event: unknown, payload: NativeMessage) => {
    this.handles.get(payload?.webContentsHandleId)?.receive(payload)
  }
  constructor(private readonly port: WindowWarmSurfacePort) {
    port.window.on('browser-surface-message', this.receive)
    this.stopPresentation = port.observePresentation?.(() => {
      if (this.disposed || !this.awaitingPresentation) return
      this.awaitingPresentation = false
      this.refillPresented = true
      this.keeper?.releaseRefill('native-presentation')
    }) ?? (() => {})
  }
  refresh(): void {
    if (this.disposed || this.port.window.isDestroyed() || !this.port.authorized() || !this.port.enabled()) {
      this.keeper?.dispose(); this.keeper = undefined; this.generation = undefined
      return
    }
    const seed = this.port.seed()
    const url = withNewtabPresentationSeed(this.port.target(), seed)
    const generation = JSON.stringify([url, seed.generation])
    if (generation === this.generation) return
    this.keeper?.dispose()
    this.awaitingPresentation = false
    this.refillPresented = false
    this.generation = generation
    const schedule = (callback: () => void, initial: boolean) => {
      if (this.port.schedule) return this.port.schedule(callback, initial)
      // A consumed surface replenishes shortly after native presentation, once
      // the main thread has finished the sidebar update and AppKit commit for
      // the new tab, instead of right inside that busy window (or after a full
      // two-second quiet window). Failures still use the bounded recovery backoff.
      if (!initial && this.refillPresented) {
        const timer = setTimeout(() => {
          this.refillPresented = false
          callback()
        }, 50)
        timer.unref()
        return () => clearTimeout(timer)
      }
      const timer = setTimeout(callback, initial ? 250 : 2000)
      timer.unref()
      return () => clearTimeout(timer)
    }
    this.keeper = new WarmNewtabSurfaceKeeper<Handle>({
      createSurface: () => this.create(url), presentationGeneration: seed.generation,
      adoptSurface: () => { throw Error('Use the native promotion entry point') },
      scheduleInitialIdle: callback => schedule(callback, true),
      scheduleIdle: callback => schedule(callback, false),
      onAvailabilityChanged: (ready, id) => { this.availableId = ready ? id : null },
    })
    for (const id of this.holds) this.keeper.holdRefill(id)
    this.keeper.ensureWarmSurface()
  }
  hold(id: string): void { this.holds.add(id); this.keeper?.holdRefill(id) }
  release(id: string): void { this.holds.delete(id); this.keeper?.releaseRefill(id) }
  promote(options: Record<string, unknown>): boolean {
    return this.promoteTab(options) !== null
  }
  promoteTab(options: Record<string, unknown>): number | null {
    return this.promoteTabWith(id => this.port.window.promoteDetachedWebContents(id, options).promoted === true)
  }
  /**
   * Promote the prepared page through a caller-built native commit, such as
   * one transaction that also places it in a folder. `commit` returns whether
   * native accepted it; a refused commit retires the page like a refused
   * promotion, and the caller falls back to its ordinary path.
   */
  promoteTabWith(commit: (id: number, metadata: unknown) => boolean): number | null {
    this.refresh()
    const id = this.availableId, keeper = this.keeper
    if (!id || !keeper || !this.port.authorized()) return null
    const handle = keeper.preparedSurfaceHandle(id)
    if (!handle) return null
    let promoted = false
    try { promoted = commit(id, handle.metadata) }
    catch (error) { console.warn('[warm-newtab] native promotion failed', error) }
    if (!promoted) { keeper.rejectPromotedSurface(id); return null }
    if (this.port.observePresentation) {
      this.awaitingPresentation = true
      keeper.holdRefill('native-presentation')
    }
    // Native acceptance is final even if post-commit page delivery fails.
    // Never create a second cold tab after a committed promotion.
    try { keeper.claimPromotedSurface(id)?.commit() }
    catch (error) { console.warn('[warm-newtab] committed surface notification failed', error) }
    finally { handle.release() }
    return id
  }
  dispose(): void {
    this.disposed = true
    this.stopPresentation()
    this.keeper?.dispose(); this.keeper = undefined
    for (const handle of this.handles.values()) handle.release()
    this.holds.clear()
    this.port.window.removeListener('browser-surface-message', this.receive)
  }
  private create(requestedUrl: string): Handle {
    if (this.disposed || !this.port.authorized() || this.port.window.isDestroyed()) throw Error('Warm window retired')
    const options = this.port.options(requestedUrl)
    const url = typeof options.url === 'string' ? options.url : requestedUrl
    const acceptedUrls = bootUrls(url)
    const metadata = metadataWithRadiusCoreSurfaceInstanceForInternalPageUrl(options.metadata, url)
    const created = this.port.window.createDetachedBrowserSurface({ ...options, url, metadata })
    if (!created || !Number.isSafeInteger(created.webContentsHandleId) || created.webContentsHandleId <= 0
      || !created.webContents || created.webContents.isDestroyed()) throw Error('Native detached surface unavailable')
    const id = created.webContentsHandleId, wc = created.webContents
    let documentId = '', released = false
    const messages = new Map<string, Set<(payload: unknown) => void>>()
    const gone = new Set<() => void>()
    const retired = () => {
      for (const listener of [...gone]) listener()
      handle.release()
    }
    const navigation = (_event: unknown, nextUrl: string, inPlace: boolean, mainFrame: boolean) => {
      if (mainFrame && (!acceptedUrls.has(nextUrl) || (documentId && !inPlace))) retired()
    }
    const handle: Handle = {
      id, url, metadata, get isDestroyed() { return wc.isDestroyed() },
      destroy: () => { handle.release(); if (!this.port.window.isDestroyed()) this.port.window.destroyDetachedBrowserSurface(id) },
      addEventListener: (event, callback) => { if (event === 'render-process-gone') gone.add(callback) },
      removeEventListener: (event, callback) => { if (event === 'render-process-gone') gone.delete(callback) },
      internalPages: {
        onMessage: (channel, listener) => {
          const bucket = messages.get(channel) ?? new Set()
          bucket.add(listener); messages.set(channel, bucket)
          return () => { bucket.delete(listener) }
        },
        postMessage: (channel, payload) => {
          if (!documentId || wc.isDestroyed()) return
          void this.port.window.postBrowserSurfaceMessage(id, documentId, channel, payload)
            .catch(error => console.warn('[warm-newtab] fenced page delivery failed', error))
        },
      },
      receive: payload => {
        const envelope = payload.message
        if (released || !acceptedUrls.has(payload.url) || envelope?.kind !== 'message'
          || typeof envelope.documentId !== 'string' || !envelope.documentId
          || !Number.isSafeInteger(envelope.documentNavigationId) || typeof envelope.channel !== 'string') return
        const next = envelope.documentId + ':' + envelope.documentNavigationId
        if (documentId && next !== documentId) { retired(); return }
        documentId = next
        for (const listener of [...(messages.get(envelope.channel) ?? [])]) listener(envelope.args)
      },
      release: () => {
        if (released) return
        released = true; this.handles.delete(id)
        if (!this.port.window.isDestroyed()) this.port.window.setBrowserSurfaceMessagesEnabled(id, false)
        wc.removeListener('render-process-gone', retired); wc.removeListener('destroyed', retired)
        wc.removeListener('did-start-navigation', navigation)
        messages.clear(); gone.clear()
      },
    }
    this.handles.set(id, handle)
    wc.on('render-process-gone', retired); wc.once('destroyed', retired)
    wc.on('did-start-navigation', navigation)
    return handle
  }
}
