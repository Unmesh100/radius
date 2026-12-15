import type { BrowserWindow } from 'electron'
import { NATIVE_BROWSER_SHELL_INTENT_EVENT } from '@shared/native-shell/contracts'
import type { WindowPresentation } from '@shared/browser-runtime/appkit-projection'
import { getMainNativeShellPort } from '../features/native-shell/native-browser-shell'
import { BrowserWindowSession } from './window-session'
import { electronWindowDriver, resolveCloseCommand, type NativeSessionWindow, type WindowSessionPolicy } from './electron-window-driver'
import { MainAppKitAdapter } from './main-appkit-adapter'
import type { BrowserWindowCommand, BrowserWindowCloseBatchResult } from '@shared/browser-runtime/window-session'
import { onWindowClosed } from './window-lifetime'
import type { CapabilityRegistration } from '@inspector/browser-runtime'
import { WindowFaviconService } from './window-favicons'
import { WindowTerminalBridge, type TerminalSurfaceWindow } from './window-terminal'
import { observeCloseSelectionFocus } from './close-selection-focus'

export interface RadiusWindowPolicy extends WindowSessionPolicy {
  authorize(): Promise<boolean>
  authorizationChanged?(authorized: boolean): void
  presentation(): WindowPresentation
  nativeChrome: boolean
  /** Radius policy for a fresh browser window, not generic runtime behavior. */
  initializeEmptyWindow?: boolean
  /** An incoming URL is the initial tab, not a second tab after a new-tab page. */
  initialUrl?: string
  /** Applied after an accepted native close, never after a rejected prompt.
   * Normal browser windows keep an empty workspace; replacement is opt-in. */
  lastTabDisposition?: 'none' | 'replace' | 'close-window'
  capabilities?: readonly CapabilityRegistration[]
  /** Core input services which must be ready before the window accepts keys. */
  readyCapabilities?: readonly string[]
  closeTab?(tabId: number, authorize: () => boolean, recordRecentlyClosed?: boolean): Promise<{ closed: boolean }>
  /** Wait for removal/rebinding of the closed viewport before native focus. */
  requestCloseFocus?(tabId: number, removedHandleId: number): void
  closeTabs?(tabIds: readonly number[], authorize: () => boolean, expectedRevision?: number, expectedModelRevision?: string, expectedLayoutRevision?: string, expectedGroupMetadata?: Record<string, string>, closeGroupId?: number): Promise<BrowserWindowCloseBatchResult>
  ready(): void
}

/** Product policy is injected here; the session and adapters have no auth dependency. */
export class RadiusWindowRuntime {
  readonly session: BrowserWindowSession
  readonly adapter: MainAppKitAdapter | null
  private authorized = false
  private generation = 0
  private disposed = false
  private initialized = false
  private authorizationPending: Promise<void> = Promise.resolve()
  private readonly authorizationListeners = new Set<() => void>()
  private rejectClosed: (error: Error) => void = () => {}
  private readonly closed = new Promise<never>((_resolve, reject) => { this.rejectClosed = reject })
  private readonly host: BrowserWindow['webContents']
  private offClosed = () => {}
  private readonly favicons: WindowFaviconService
  private readonly terminal: WindowTerminalBridge

  constructor(private readonly window: BrowserWindow, private readonly policy: RadiusWindowPolicy,
    private readonly report: (error: unknown) => void = console.error) {
    void this.closed.catch(() => {})
    // BrowserWindow.webContents throws after native window destruction. Keep
    // the EventEmitter reference for closed-event cleanup, never reacquire it.
    const host = this.host = window.webContents
    const driver = electronWindowDriver(window as BrowserWindow & NativeSessionWindow, {
      ...policy,
      confirmBeforeUnload: async (tabId, isReload) => {
        const generation = this.generation
        if (!this.authorized) return false
        const accepted = await policy.confirmBeforeUnload(tabId, isReload)
        return accepted && !this.disposed && this.authorized && this.generation === generation
      },
    })
    this.session = new BrowserWindowSession({ ...driver,
      capabilities: policy.capabilities,
      authorize: () => this.authorized && !this.disposed,
      captureAuthorization: () => this.captureAuthorization(),
      execute: async intent => {
        // Capture the native target before policy can await loading undo or a
        // beforeunload prompt. Never retarget to a later active renderer tab.
        const command = resolveCloseCommand(window as BrowserWindow & NativeSessionWindow, intent)
        if (!command) return { closed: false }
        const generation = this.generation
        const singleClose = command.type === 'close' || command.type === 'close-page'
        const closingIds = singleClose ? [command.tabId] : command.type === 'close-tabs' ? command.tabIds : []
        const releaseFocus = closingIds.length && policy.requestCloseFocus
          ? observeCloseSelectionFocus(this.session, window, closingIds, this.captureAuthorization(),
            (id, removedHandleId) => policy.requestCloseFocus?.(id, removedHandleId)) : () => {}
        let result: unknown
        try {
          result = singleClose && policy.closeTab
          ? await policy.closeTab(command.tabId, this.captureAuthorization(), command.type !== 'close-page')
          : command.type === 'close-tabs' && policy.closeTabs
          ? await policy.closeTabs(command.tabIds, this.captureAuthorization(), command.expectedRevision, command.expectedModelRevision, command.expectedLayoutRevision, command.expectedGroupMetadata, command.closeGroupId)
          : await driver.execute(command)
        } catch (error) { releaseFocus(); throw error }
        const acceptedClose = singleClose ? (result as { closed: boolean }).closed === true
          : command.type === 'close-tabs' && (result as BrowserWindowCloseBatchResult).closedTabIds.length > 0
        releaseFocus(singleClose && acceptedClose ? [command.tabId]
          : command.type === 'close-tabs' ? (result as BrowserWindowCloseBatchResult).closedTabIds : [])
        if (!acceptedClose
          || !policy.lastTabDisposition || policy.lastTabDisposition === 'none' || this.disposed || !this.authorized
          || this.generation !== generation || window.isDestroyed()) return result
        // Beforeunload is asynchronous. Re-read Chromium after acceptance: a
        // concurrent open/close may have changed whether this was the last tab.
        // Never create a replacement from the pre-command renderer projection.
        if (driver.read().ids.length !== 0) return result
        if (policy.lastTabDisposition === 'close-window') window.close()
        else await driver.execute({ type: 'open' })
        return result
      },
    }, report, `browser-window:${window.id}`)
    this.session.start()
    this.terminal = new WindowTerminalBridge(window as BrowserWindow & TerminalSurfaceWindow, () => this.isAuthorized(),
      undefined, report, () => this.session.getSnapshot().model.states, () => this.captureAuthorization())
    const imageWindow = window as BrowserWindow & {
      getBrowserTabFavicon(tabId: number, size: number): Promise<{ pageUrl: string; dataUrl: string }>
    }
    if (policy.nativeChrome && typeof imageWindow.getBrowserTabFavicon !== 'function') {
      throw Error('The Electron fork must provide BrowserWindow.getBrowserTabFavicon()')
    }
    this.favicons = new WindowFaviconService({
      read: () => this.session.getSnapshot().model,
      observe: changed => this.session.subscribe(changed),
      observeImage: changed => {
        const listener = (_event: unknown, tabId: number) => changed(tabId)
        host.on('browser-tab-favicon-updated' as never, listener)
        return () => host.removeListener('browser-tab-favicon-updated' as never, listener)
      },
      image: tabId => imageWindow.getBrowserTabFavicon(tabId, 32),
      changed: () => this.adapter?.refresh(),
    })
    if (policy.nativeChrome) {
      const port = getMainNativeShellPort()
      this.adapter = new MainAppKitAdapter(this.session, {
        show: (state, intent) => port.show(host, state, intent),
        update: state => port.update(host, state),
        hide: shellId => port.hide(host, shellId),
        acknowledge: result => port.acknowledge(result),
        showTabMenu: request => port.showContextMenu(host, policy.presentation().shellId, request),
        forward: intent => { if (!host.isDestroyed()) host.send(NATIVE_BROWSER_SHELL_INTENT_EVENT, intent) },
      }, () => ({ ...policy.presentation(), favicons: this.favicons.images }), report)
    } else this.adapter = null
    if (policy.nativeChrome) this.favicons.start()
    host.on('did-start-navigation', this.navigation)
    host.on('render-process-gone', this.detached)
    host.on('browser-tab-close-requested' as never, this.pageClose)
    this.offClosed = onWindowClosed(window, this.dispose)
    void this.refreshAuthorization()
  }

  private readonly navigation = (_event: unknown, _url: string, inPlace: boolean, main: boolean) => {
    if (main && !inPlace) this.detached()
  }
  private readonly detached = () => { this.adapter?.detach() }

  private readonly pageClose = (event: { preventDefault(): void }, tabId: number): void => {
    // Claim synchronously, including while authorization is revoked. Letting
    // the renderer retry would bypass this window session's policy boundary.
    event.preventDefault()
    if (!Number.isSafeInteger(tabId) || tabId <= 0 || tabId > 0x7fff_ffff) {
      this.report(new Error('Invalid native page-close identity'))
      return
    }
    void this.session.execute({ type: 'close-page', tabId }).catch(this.report)
  }

  refreshAuthorization(): Promise<void> {
    const pending = this.applyAuthorization()
    this.authorizationPending = pending
    return pending
  }

  isAuthorized(): boolean { return this.authorized && !this.disposed }

  captureAuthorization(): () => boolean {
    const generation = this.generation
    return () => this.isAuthorized() && generation === this.generation
  }

  /** Invalidate asynchronous presentation work at the start of every auth refresh. */
  subscribeAuthorization(changed: () => void): () => void {
    if (this.disposed) { changed(); return () => {} }
    this.authorizationListeners.add(changed)
    return () => { this.authorizationListeners.delete(changed) }
  }

  /** Main intents may arrive before initial auth settles, with no UI mounted. */
  async executeWhenReady(command: BrowserWindowCommand): Promise<unknown> {
    if (this.isAuthorized()) return this.session.execute(command)
    const authorized = await this.whenAuthorized()
    if (!authorized()) throw new Error('Browser window authorization changed')
    return this.session.execute(command)
  }

  async whenAuthorized(): Promise<() => boolean> {
    while (!this.disposed) {
      const pending = this.authorizationPending
      await Promise.race([pending, this.closed])
      if (pending !== this.authorizationPending) continue
      const authorized = this.captureAuthorization()
      if (!authorized()) throw new Error('Browser window is not authorized')
      return authorized
    }
    throw new Error('Browser window is closed')
  }

  private async applyAuthorization(): Promise<void> {
    if (this.disposed) return
    const generation = ++this.generation
    // Revoke immediately; a slow earlier authentication read cannot reopen chrome.
    this.authorized = false
    this.notifyAuthorization()
    this.adapter?.dispose()
    try {
      const allowed = await this.policy.authorize()
      if (this.disposed || generation !== this.generation || this.window.isDestroyed()) return
      this.authorized = allowed
      this.notifyAuthorization()
      if (allowed) {
        if (!this.initialized) {
          this.initialized = true
          try {
            if (this.policy.initializeEmptyWindow && this.session.getSnapshot().model.ids.length === 0) {
              await this.session.execute({ type: 'open', url: this.policy.initialUrl })
            }
          } catch (error) { this.initialized = false; throw error }
        }
        await Promise.all((this.policy.readyCapabilities ?? []).map(id => this.session.capabilities.prepare(id)))
        if (this.disposed || generation !== this.generation || !this.authorized) return
        this.adapter?.start()
        this.policy.ready()
      }
    } catch (error) {
      if (!this.disposed && generation === this.generation) { this.authorized = false; this.notifyAuthorization(); this.report(error) }
    }
  }

  refreshPresentation(): void { this.adapter?.refresh(true) }
  private notifyAuthorization(): void {
    for (const changed of [...this.authorizationListeners]) {
      try { changed() } catch (error) { this.report(error) }
    }
    this.terminal?.refresh()
    try { this.policy.authorizationChanged?.(this.isAuthorized()) }
    catch (error) { this.report(error) }
  }

  readonly dispose = (): void => {
    if (this.disposed) return
    this.disposed = true
    this.rejectClosed(new Error('Browser window is closed'))
    this.generation++
    this.authorized = false
    this.notifyAuthorization()
    this.authorizationListeners.clear()
    this.host.removeListener('did-start-navigation', this.navigation)
    this.host.removeListener('render-process-gone', this.detached)
    this.host.removeListener('browser-tab-close-requested' as never, this.pageClose)
    this.offClosed()
    this.favicons.dispose()
    this.terminal.dispose()
    this.adapter?.dispose()
    this.session.dispose()
  }
}
