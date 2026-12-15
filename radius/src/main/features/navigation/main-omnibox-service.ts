import { siteDestination } from '@shared/navigation/site-search'
import type { SiteSearchStore } from './site-search-store'
import { randomUUID } from 'node:crypto'
import { OmniboxChromiumSessionService, type OmniboxContentSource } from '@shared/navigation/omnibox/chromium-session-service'
import { OmniboxSessionController, type OmniboxSessionPorts } from '@shared/navigation/omnibox/session-controller'
import { OmniboxQueryStateService } from '@shared/navigation/omnibox/query-state-service'
import { OmniboxPresentationService, buildOmniboxLaunchPlan } from '@shared/navigation/omnibox/presentation-service'
import { OmniboxResultMapper, type OmniboxResultMapperHost } from '@shared/navigation/omnibox/result-mapper'
import { OmniboxActionService } from '@shared/navigation/omnibox/action-service'
import { OmniboxLocalScopeService } from '@shared/navigation/omnibox/local-scope-service'
import { OmniboxSubmissionService } from '@shared/navigation/omnibox/submission-service'
import type { OmnibarOverlayInputEvent, OmnibarOverlayShowRequest, OmnibarOverlayShowResponse, OmnibarOverlayUpdateRequest } from '@shared/omnibar-overlay/contracts'
import { ACTIONS_SCOPE } from '@shared/actions/contracts'
import type { BrowserShortcutId } from '@shared/shortcuts/contracts'

export type MainOmniboxCommand = 'new-tab' | 'focus-address' | 'focus-split' | 'actions' | 'search-tabs' | 'files'

export interface MainOmniboxTarget {
  /** Captures profile/auth generation and native tab ownership, not UI state. */
  isCurrent(): boolean
  ports: Omit<OmniboxSessionPorts, 'isPromptCurrent'>
  siteSearch?: SiteSearchStore
  displayTitle?: string
  displaySubtitle?: string
  targetCellId?: string | null
  sourceNativeLayoutRevision: number
  observeInvalidation?(invalidate: () => void): () => void
  observeActions?(changed: () => void): () => void
  actionsTabEnabled?: boolean
  initialSubaction?: OmnibarOverlayShowRequest['initialSubaction']
  afterResponse?(response: OmnibarOverlayShowResponse, navigated: boolean): void
  /** Retire a provisional destination on dismissal, replacement or failure.
   * A native mutation may invalidate the prompt while submission is in flight. */
  onFinished?(accepted: boolean): void | Promise<void>
}

export interface MainOmniboxHost {
  resolve(command: MainOmniboxCommand, argument: unknown, promptId: string, serviceAlive: () => boolean): MainOmniboxTarget
  show(request: OmnibarOverlayShowRequest, input: (event: OmnibarOverlayInputEvent) => void): Promise<OmnibarOverlayShowResponse>
  update(request: OmnibarOverlayUpdateRequest): Promise<boolean>
  hide(promptId: string): void
  siteIconDirectory?: string
  favicons: OmniboxResultMapperHost
  report(error: unknown): void
}

type Prompt = { id: string; target: MainOmniboxTarget; off: () => void;
  submitting: boolean; accepted: boolean; finished: boolean; retired: Promise<void>; retire(): void }

function guardOperation<P extends unknown[], T>(check: () => void, operation: ((...args: P) => T) | undefined) {
  return operation && ((...args: P): T => { check(); return operation(...args) })
}

/** Window-owned coordinator. UI subscriptions never own its lifetime or queries. */
export class MainOmniboxService {
  private active: Prompt | null = null
  private disposed = false
  private launchGeneration = 0
  private pendingRetirement: Promise<void> | null = null
  private timerId = 0
  private readonly timers = new Map<number, ReturnType<typeof setTimeout>>()
  private readonly controller: OmniboxSessionController

  constructor(private readonly host: MainOmniboxHost) {
    const diagnostics = {
      now: () => performance.now(),
      recordDuration: () => {},
      recordEvent: () => {},
      reportError: (message: string, detail: unknown) => host.report({ message, detail }),
    }
    const actions = new OmniboxActionService({ warn: (message, detail) => host.report({ message, detail }) })
    const localScope = new OmniboxLocalScopeService(host.favicons.getCachedFavicon)
    const chromium = new OmniboxChromiumSessionService(diagnostics)
    const presentation = new OmniboxPresentationService({ ...diagnostics, updateOverlay: request =>
      this.current(request.promptId) ? host.update(request) : Promise.resolve(false) })
    const queryState = new OmniboxQueryStateService({
      setTimeout: (callback, delay) => {
        const id = ++this.timerId
        this.timers.set(id, setTimeout(() => { this.timers.delete(id); callback() }, delay))
        return id
      },
      clearTimeout: id => { clearTimeout(this.timers.get(id)); this.timers.delete(id) },
    }, localScope)
    this.controller = new OmniboxSessionController({
      actions, chromium, presentation, queryState,
      resultMapper: new OmniboxResultMapper(host.favicons),
      submission: new OmniboxSubmissionService(localScope, actions, {
        warn: (message, detail) => host.report({ message, detail }),
      }),
    }, { ...diagnostics, logKeywordDebug: () => {}, logSearchDebug: () => {},
      // Main receives AppKit input directly; drain already-posted input before
      // reading submission text, without involving a renderer event loop.
      drainQueuedInputEvents: () => new Promise(resolve => setImmediate(resolve)),
    })
  }

  async execute(command: string, argument?: unknown): Promise<{ promptId: string }> {
    if (this.disposed) throw Error('The window omnibox is disposed')
    if (!['new-tab', 'focus-address', 'focus-split', 'actions', 'search-tabs', 'files'].includes(command)) throw Error('Unknown omnibox command')
    const generation = ++this.launchGeneration
    const promptId = randomUUID()
    let target = this.host.resolve(command as MainOmniboxCommand, argument, promptId, () => !this.disposed)
    if (!target.isCurrent()) throw Error('The omnibox target is no longer available')
    this.cancel()
    const retirement = this.pendingRetirement
    if (retirement) {
      // Cmd+T/replacement must resolve against the surviving tab, not capture
      // the provisional pane just before its asynchronous native close.
      target.ports.subactions?.dispose?.()
      await retirement
      if (this.disposed || generation !== this.launchGeneration) throw Error('The omnibox launch was superseded')
      target = this.host.resolve(command as MainOmniboxCommand, argument, promptId, () => !this.disposed)
      if (!target.isCurrent()) throw Error('The omnibox target is no longer available')
    }
    const source = target.ports.webContents
    if (!source?.omnibox || !this.controller.isStreamingAvailable(source)) {
      throw Error('The Electron fork must provide a main-owned Chromium omnibox')
    }
    let retire!: () => void
    const retired = new Promise<void>(resolve => { retire = resolve })
    const prompt: Prompt = { id: promptId, target, off: () => {}, submitting: false, accepted: false, finished: false, retired, retire }
    this.active = prompt
    const current = () => this.current(prompt.id)
    const requireCurrent = () => { if (!current()) throw Error('The omnibox target is no longer available') }
    const ports = target.ports
    const subactions = ports.subactions
    // Check again immediately before effects, including after submission's
    // asynchronous input drain. Never retarget to a newly active tab/profile.
    const guardedSource = this.guardSelectionSource(source, requireCurrent)
    const launch = buildOmniboxLaunchPlan({
      promptId: prompt.id, addressBarDisplayValue: '', displayTitle: target.displayTitle,
      displaySubtitle: target.displaySubtitle, searchDescription: `${ports.searchProvider.name} Search`,
      streamingAvailable: true, url: ports.opensNewTab ? '' : ports.currentUrl,
      defaultActions: ports.defaultActions,
    })
    if (ports.initialActionsMode) {
      launch.initialValue = ''
      launch.selectInitialText = false
      launch.isShowingFriendlyUrlValue = false
      launch.suggestions = [...(ports.defaultActions ?? [])]
    }
    this.controller.setSearchDescription(`${ports.searchProvider.name} Search`)
    this.controller.begin({ ...ports, ...launch, promptId: prompt.id,
      webContents: guardedSource, isPromptCurrent: current,
      navigate: url => { requireCurrent(); return ports.navigate(url) },
      reload: ports.reload && (() => { requireCurrent(); ports.reload?.() }),
      switchToTab: ports.switchToTab && (id => { requireCurrent(); return ports.switchToTab?.(id) }),
      openPageSearch: query => { requireCurrent(); ports.openPageSearch(query) },
      focusChat: () => { requireCurrent(); ports.focusChat() },
      share: guardOperation(requireCurrent, ports.share),
      performDefaultAction: guardOperation(requireCurrent, ports.performDefaultAction),
      performAction: guardOperation(requireCurrent, ports.performAction),
      subactions: subactions && {
        read: async (request, onUpdate) => {
          requireCurrent()
          const rows = await subactions.read(request, rows => { if (current()) onUpdate?.(rows) })
          return current() ? rows : []
        },
        perform: row => { requireCurrent(); return subactions.perform(row) },
        dispose: () => subactions.dispose?.(),
      },
    })
    const off = target.observeInvalidation?.(() => { if (!target.isCurrent() && this.active === prompt) this.cancel() }) ?? (() => {})
    if (this.active === prompt) prompt.off = off
    else off()
    if (!current()) { this.cancel(); throw Error('The omnibox target was invalidated during launch') }
    const refreshActions = () => {
      if (current() && this.controller.isActionsRoot && ports.readActions) {
        void this.host.update({ promptId, suggestions: [], actions: [...ports.readActions()] }).catch(this.host.report)
      }
    }
    const request: OmnibarOverlayShowRequest = {
      promptId: prompt.id, initialValue: launch.initialValue,
      selectInitialText: launch.selectInitialText, placeholder: launch.placeholder,
      actions: ports.readActions ? [...ports.readActions()] : undefined,
      actionsTabEnabled: target.actionsTabEnabled ?? Boolean(ports.readActions), initialActionsMode: ports.initialActionsMode,
      siteSearch: target.siteSearch?.catalog(this.host.siteIconDirectory, this.host.favicons.getCachedFavicon),
      initialSubaction: target.initialSubaction,
      scope: this.controller.scope,
      suggestions: launch.suggestions, defaultActions: ports.defaultActions ? [...ports.defaultActions] : undefined,
      ...(ports.activeTabId === null ? {} : { targetTabId: ports.activeTabId }),
      targetCellId: target.targetCellId, sourceNativeLayoutRevision: target.sourceNativeLayoutRevision,
    }
    try {
      const response = this.host.show(request, event => {
        if (current()) {
          if (event.scope?.keyword?.startsWith('site:')) return
          this.controller.handleInput(event)
          if (event.scope?.keyword === ACTIONS_SCOPE.keyword) refreshActions()
        }
        else if (this.active === prompt) this.cancel()
      })
      void this.complete(prompt, response)
      const releaseActions = target.observeActions?.(refreshActions) ?? (() => {})
      if (this.active === prompt) prompt.off = () => { try { off() } finally { releaseActions() } }
      else releaseActions()
      if (current()) this.controller.startInitialWork(prompt.id)
    } catch (error) { this.cancel(); throw error }
    return { promptId: prompt.id }
  }

  /** Keyboard/UI intent executes the same policy without opening a palette. */
  async performAction(argument: unknown): Promise<void> {
    if (this.disposed) throw Error('The window omnibox is disposed')
    if (!argument || typeof argument !== 'object' || Array.isArray(argument)) throw Error('Invalid action request')
    const value = argument as { actionId?: unknown; tabId?: unknown }
    if (typeof value.actionId !== 'string' || Object.keys(value).some(key => !['actionId', 'tabId'].includes(key))
      || (value.tabId !== undefined && value.tabId !== null && (!Number.isSafeInteger(value.tabId) || Number(value.tabId) <= 0))) throw Error('Invalid action request')
    const target = this.host.resolve('actions', typeof value.tabId === 'number' ? { tabId: value.tabId } : undefined,
      randomUUID(), () => !this.disposed)
    try {
      if (!target.isCurrent() || value.tabId !== undefined && value.tabId !== target.ports.activeTabId) throw Error('The Actions target changed')
      if (!target.ports.performAction) throw Error('Actions are unavailable in this window')
      await target.ports.performAction(value.actionId as BrowserShortcutId)
    } finally { target.ports.subactions?.dispose?.() }
  }

  dispose(): void {
    this.disposed = true
    this.cancel()
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
  }

  private current(id: string): boolean {
    return !this.disposed && this.active?.id === id && this.active.target.isCurrent()
  }

  private cancel(): void {
    const previous = this.active
    if (!previous) return
    this.active = null
    if (previous.target.onFinished) {
      this.pendingRetirement = previous.retired
      void previous.retired.then(() => {
        if (this.pendingRetirement === previous.retired) this.pendingRetirement = null
      })
    }
    // A faulty adapter must not keep Chromium listeners or timers alive.
    for (const cleanup of [
      previous.off,
      () => this.controller.finish(previous.id),
      () => this.host.hide(previous.id),
    ]) {
      try { cleanup() } catch (error) { this.host.report(error) }
    }
    this.finish(previous)
  }

  private finish(prompt: Prompt): void {
    if (prompt.finished || prompt.submitting) return
    prompt.finished = true
    try { void Promise.resolve(prompt.target.onFinished?.(prompt.accepted)).catch(this.host.report).finally(prompt.retire) }
    catch (error) { try { this.host.report(error) } finally { prompt.retire() } }
  }

  private async complete(prompt: Prompt, response: Promise<OmnibarOverlayShowResponse>): Promise<void> {
    try {
      const result = await response
      if (!this.current(prompt.id)) return
      if (result.action === 'fallback') throw Error('The native omnibox presenter rejected the launch')
      prompt.submitting = true
      let navigated: boolean
      if (result.action === 'submit' && result.siteId) {
        const store = prompt.target.siteSearch
        const site = store?.sites.find(site => site.enabled && site.id === result.siteId)
        if (!site || !store) throw Error('This search site is unavailable.')
        const query = result.value?.trim() ?? ''
        await prompt.target.ports.navigate(siteDestination(site, query))
        prompt.accepted = true
        store.remember(site.id, query)
        navigated = true
      } else {
        navigated = await this.controller.handleResponse(prompt.id, result)
      }
      prompt.accepted = navigated
      if (this.current(prompt.id)) prompt.target.afterResponse?.(result, navigated)
    } catch (error) {
      if (this.current(prompt.id)) this.host.report(error)
    } finally {
      prompt.submitting = false
      if (this.active === prompt) this.cancel()
      else this.finish(prompt)
    }
  }

  private guardSelectionSource(source: OmniboxContentSource, requireCurrent: () => void): OmniboxContentSource {
    const api = source.omnibox
    if (!api) throw Error('Chromium omnibox is unavailable')
    return { ...source, id: source.id, omnibox: { ...api,
      openSelection: guardOperation(requireCurrent, api.openSelection?.bind(api)),
      recordSelection: guardOperation(requireCurrent, api.recordSelection?.bind(api)),
      executeAction: guardOperation(requireCurrent, api.executeAction?.bind(api)),
      deleteSuggestion: guardOperation(requireCurrent, api.deleteSuggestion?.bind(api)),
    } }
  }
}
