import { ensureSavedPageFaviconDataUri } from '@renderer/shared/lib/favicon-cache'
import type { BrowserTab } from '@renderer/features/tabs/runtime/browser-tab-model'
import { readActionsConfiguration, readOpenFilePickerWorkspaces, readRendererActionCatalog, performRendererAction, startRendererActions, subscribeRendererActionCatalog } from './renderer-actions-service'
import { getMainWindowClient, isMainOwnedWindow } from '@renderer/browser-runtime/window-session'
import { ACTIONS_SCOPE } from '@shared/actions/contracts'
import {
  recordBenchmarkDuration,
  recordBenchmarkEvent,
} from '@renderer/features/tabs/lib/benchmark-diagnostics'
import type { SearchProvider } from '@shared/navigation/intent'
import type {
  OmnibarOverlayInputEvent,
  OmnibarOverlayShowRequest,
  OmnibarOverlayShowResponse,
} from '@shared/omnibar-overlay/contracts'
import type { OmniboxCapableWebContents } from './renderer-omnibox-chromium-session-service'
import {
  rendererOmniboxFocusedSessionService,
  type RendererOmniboxFocusedSessionActivationLease,
  type RendererOmniboxFocusedSessionHost,
  type RendererOmniboxFocusedSessionService,
} from './renderer-omnibox-focused-session-service'
import {
  rendererOmniboxInteractionService,
  type RendererOmniboxInteractionService,
} from './renderer-omnibox-interaction-service'
import { buildRendererOmniboxLaunchPlan } from './renderer-omnibox-presentation-service'
import {
  getWindowRendererOmniboxSessionController,
  type RendererOmniboxSessionController,
} from './renderer-omnibox-session-controller'
import {
  rendererWindowSearchProviderService,
  type RendererWindowSearchProviderService,
} from './renderer-window-search-provider-service'
import type { RendererOmniboxSessionContentView } from './renderer-omnibox-session-lifecycle'
import { rendererProfilesStore } from '@renderer/features/profiles/state/renderer-profiles-store'
import { resolveProfileSearchProvider } from '@shared/navigation/intent'
import { rendererNativeBrowserShellTabsBridgeStore } from '@renderer/features/native-shell/native-browser-shell-tabs-bridge'
import { FIND_COMMAND_EVENT } from '@renderer/features/shell/lib/find-in-page-result'
import { rendererTabContentRuntimeService } from '@renderer/features/tabs/runtime/renderer-tab-content-runtime-service'
import {
  buildOmnibarDefaultActions, omnibarDefaultActionContext, performOmnibarDefaultAction,
  type OmnibarDefaultActionContext,
} from './renderer-omnibox-default-actions'
import type { OmnibarDefaultAction } from '@shared/omnibar-overlay/contracts'
import type { BrowserFocusIntent } from '@shared/tabs/browser-focus-intent'
import { getBrowserFocusIntent, isCurrentBrowserFocusIntent } from '../lib/browser-focus-intent'
import { rendererChatConversationService } from '@renderer/features/chat/host/renderer-chat-conversation-service'
import { rendererChatShellService } from '@renderer/features/chat/host/renderer-chat-shell-service'
import { rendererChatTabRoutingService } from '@renderer/features/tabs/runtime/renderer-chat-tab-routing-service'
import { rendererProjectTabBindingService } from '@renderer/features/tabs/runtime/project-tab-binding-service'
import { createFilePickerSubactions } from './renderer-omnibox-subactions'
import { combineOmniboxSubactions, createTabSearchSubactions } from './renderer-omnibox-tab-search'
import { loadTabSearchRecentlyClosedEntries, prefetchTabSearchFavicons } from '@renderer/features/tabs/lib/tab-search-menu'
import { createRendererOmniboxAutocompleteSource } from './renderer-omnibox-autocomplete-source'
import type { NativeBrowserShellTabsSourceSnapshot } from '@renderer/features/native-shell/native-browser-shell-tabs-source'

export interface RendererOmniboxLegacyFallbackPresentation {
  accentColor?: string
  anchorRect: NonNullable<OmnibarOverlayShowRequest['anchorRect']>
}

export interface RendererOmniboxSurfaceBinding {
  /** Explicit window-owned picker; no tab or guest exists yet. */
  emptyWindow?: boolean
  createTabInGroup?: NativeBrowserShellTabsSourceSnapshot['addTabToGroupRight']
  acceptsFocusRequests: boolean
  activeTabId: number | null
  blurAddressInput: () => void
  currentUrl: string
  displaySubtitle?: string | null
  displayTitle?: string | null
  enabled: boolean
  focusFallback: () => boolean
  measureLegacyFallbackPresentation?: () => RendererOmniboxLegacyFallbackPresentation | null
  nativeTargetCellId?: string | null
  sourceNativeLayoutRevision?: number
  webContents: OmniboxCapableWebContents | null
}

export interface RendererOmniboxWindowControllerHost {
  readDefaultActionContext: (tabId: number | null) => OmnibarDefaultActionContext
  performDefaultAction: (
    action: OmnibarDefaultAction, context: OmnibarDefaultActionContext, commandHeld: boolean,
    createTabInGroup?: RendererOmniboxSurfaceBinding['createTabInGroup'],
  ) => Promise<void>
  createAutocompleteSource: () => OmniboxCapableWebContents
  captureSearch: () => void
  focusChat: (tabId: number | null) => void
  focusAcceptedNavigation: (intent: BrowserFocusIntent) => void
  getFallbackSearchProvider: () => SearchProvider
  getContentViewElement: (tabId: number | null) => RendererOmniboxSessionContentView | null
  isOverlayAvailable: () => boolean | Promise<boolean>
  notifyPageFocusChanged: (
    webContents: OmniboxCapableWebContents | null,
    promptId: string,
    active: boolean,
  ) => void
  now: () => number
  openPageSearch: (query: string) => void
  navigate: (tabId: number | null, target: string) => void
  readTabs: () => readonly BrowserTab[]
  recordDuration: (name: string, startedAtMs: number, data?: Record<string, unknown>) => void
  recordEvent: (name: string, data?: Record<string, unknown>) => void
  reload: (tabId: number | null) => void
  showOverlay: (request: OmnibarOverlayShowRequest) => Promise<OmnibarOverlayShowResponse>
  share: (tabId: number | null) => Promise<void> | void
  subscribeInput: (listener: (event: OmnibarOverlayInputEvent) => void) => () => void
  switchToTab: (tabId: number) => Promise<void> | void
}

type SurfaceEntry = {
  activationSequence: number
  splitPicker?: SplitPicker
  pendingDestination?: (url: string) => void
  newTabSession?: boolean
  initialActionsMode?: boolean
  initialSubaction?: OmnibarOverlayShowRequest['initialSubaction']
  activate: (lease: RendererOmniboxFocusedSessionActivationLease) => Promise<boolean>
  binding: RendererOmniboxSurfaceBinding
  focusedSession: RendererOmniboxFocusedSessionHost
  owner: object
}

type SplitPicker = {
  tabId: number
  cancel: () => Promise<void>
  submitting: boolean
  settled: boolean
  accepted: boolean
  cleanup?: Promise<void>
}

type FocusedSessionFactory = Pick<RendererOmniboxFocusedSessionService, 'createHost'>

function friendlyAddressBarValue(
  displayTitle: string | null | undefined,
  displaySubtitle: string | null | undefined,
): string {
  const title = displayTitle?.trim()
  if (!title) return ''
  const subtitle = displaySubtitle?.trim()
  return subtitle ? `${title} / ${subtitle}` : title
}

/**
 * Window-scoped coordinator for native omnibox surfaces.
 *
 * It owns focused-session hosts and all activation orchestration. UI
 * frameworks publish only a replaceable surface adapter containing current
 * semantic values and browser-effect ports. A DOM surface may additionally
 * publish compatibility geometry for the Objective-C++ fallback, but the
 * integrated Swift presenter does not depend on it.
 */
export class RendererOmniboxWindowController {
  private readonly entries = new Map<object, SurfaceEntry>()

  constructor(
    private readonly focusedSessions: FocusedSessionFactory,
    private readonly session: RendererOmniboxSessionController,
    private readonly interaction: Pick<RendererOmniboxInteractionService, 'run'>,
    private readonly searchProviders: Pick<
      RendererWindowSearchProviderService,
      'getProvider' | 'release' | 'update'
    >,
    private readonly host: RendererOmniboxWindowControllerHost,
  ) {}

  update(owner: object, binding: RendererOmniboxSurfaceBinding): void {
    let entry = this.entries.get(owner)
    if (!entry) {
      const focusedSession = this.focusedSessions.createHost()
      const newEntry: SurfaceEntry = {
        activationSequence: 0,
        activate: (lease) => isMainOwnedWindow() && !newEntry.splitPicker
          ? this.activateSurface(owner) : this.activate(newEntry, lease),
        binding,
        focusedSession,
        owner,
      }
      entry = newEntry
      this.entries.set(owner, entry)
    } else {
      entry.binding = binding
    }
    if (entry.splitPicker && (
      !binding.enabled || binding.activeTabId !== entry.splitPicker.tabId
    )) this.finishSplitPicker(entry, entry.splitPicker, false)

    this.searchProviders.update(owner, {
      fallbackProvider: this.host.getFallbackSearchProvider(),
      webContents: binding.webContents,
    })

    entry.focusedSession.update({
      acceptsFocusRequests: binding.acceptsFocusRequests,
      ...(binding.emptyWindow ? { allowsEmptyTarget: true } : {}),
      activate: entry.activate,
      enabled: binding.enabled,
      targetTabId: binding.activeTabId,
      webContentsId: binding.webContents?.id ?? null,
    })
  }

  activateSurface(owner: object): Promise<boolean> {
    const entry = this.entries.get(owner)
    if (isMainOwnedWindow()) {
      if (!entry?.binding.enabled) return Promise.resolve(false)
      return getMainWindowClient().execute({ type: 'capability', capability: 'omnibox',
        command: entry.binding.activeTabId === null ? 'new-tab' : 'focus-address',
        ...(entry.binding.activeTabId === null ? {} : { argument: { tabId: entry.binding.activeTabId } }) }).then(() => true)
    }
    return this.entries.get(owner)?.focusedSession.activateCurrent() ?? Promise.resolve(false)
  }

  async activateActions(initialSubaction?: OmnibarOverlayShowRequest['initialSubaction']): Promise<boolean> {
    if (isMainOwnedWindow()) {
      await getMainWindowClient().execute({ type: 'capability', capability: 'omnibox',
        command: initialSubaction?.id === 'tabs' ? 'search-tabs' : initialSubaction ? 'files' : 'actions' })
      return true
    }
    const entry = [...this.entries.values()].filter(entry => entry.binding.enabled && entry.binding.acceptsFocusRequests)
      .sort((a, b) => b.activationSequence - a.activationSequence)[0]
    if (!entry) return false
    entry.initialActionsMode = true
    entry.initialSubaction = initialSubaction
    return this.activateForNewTab(entry.owner, target => {
      const tabs = rendererNativeBrowserShellTabsBridgeStore.getSnapshot()?.source.getSnapshot()
      void tabs?.addTab(target)
    })
  }

  /** An empty destination picker. No new tab is committed until submission. */
  async activateForNewTab(owner: object, navigate: (url: string) => void): Promise<boolean> {
    const entry = this.entries.get(owner)
    if (!entry?.binding.enabled) return false
    if (isMainOwnedWindow() && !entry.splitPicker) {
      await getMainWindowClient().execute({ type: 'capability', capability: 'omnibox', command: 'new-tab' })
      return true
    }
    const splitPicker = entry.splitPicker
    entry.focusedSession.invalidateForCancellation()
    entry.focusedSession.releaseSession('new-tab-search')
    if (splitPicker) {
      this.finishSplitPicker(entry, splitPicker, false)
      await splitPicker.cleanup
      if (this.entries.get(owner) !== entry) return false
    }
    entry.pendingDestination = navigate
    return entry.focusedSession.activateCurrent()
  }

  /** A split has already created a native blank pane. Its picker owns that
   * exact provisional pane until a destination is accepted or it is dismissed. */
  async activateForSplit(
    owner: object, tabId: number, cancel: () => Promise<void>,
  ): Promise<boolean> {
    const entry = this.entries.get(owner)
    if (!entry?.binding.enabled || entry.binding.activeTabId !== tabId) {
      await cancel()
      return false
    }
    entry.focusedSession.invalidateForCancellation()
    entry.focusedSession.releaseSession('split-picker')
    if (entry.splitPicker) this.finishSplitPicker(entry, entry.splitPicker, false)
    entry.pendingDestination = undefined
    entry.newTabSession = false
    const picker: SplitPicker = {
      tabId, cancel, submitting: false, settled: false, accepted: false,
    }
    entry.splitPicker = picker
    try {
      return await entry.focusedSession.activateCurrent()
    } finally {
      this.finishSplitPicker(entry, picker, false)
      await picker.cleanup
    }
  }

  private finishSplitPicker(entry: SurfaceEntry, picker: SplitPicker, accepted: boolean): void {
    // Native navigation can synchronously replace the surface while acceptance
    // is still in flight. Let that submission settle before cancelling.
    if (picker.settled || picker.submitting) return
    picker.settled = true
    picker.accepted = accepted
    if (entry.splitPicker === picker) entry.splitPicker = undefined
    if (!accepted) {
      picker.cleanup = picker.cancel().catch((error) => {
        console.error('[omnibox] split placeholder cancellation failed', error)
      })
    }
  }

  release(owner: object, reason = 'surface-released'): boolean {
    const entry = this.entries.get(owner)
    if (!entry) return false
    this.entries.delete(owner)
    this.searchProviders.release(owner)
    entry.focusedSession.dispose(reason)
    if (entry.splitPicker) this.finishSplitPicker(entry, entry.splitPicker, false)
    return true
  }

  private async activate(
    entry: SurfaceEntry,
    lease: RendererOmniboxFocusedSessionActivationLease,
  ): Promise<boolean> {
    const sequence = ++entry.activationSequence
    const openedNativeOmnibar = await this.openNative(entry, lease)
    if (sequence !== entry.activationSequence) return false
    if (openedNativeOmnibar) return true
    if (!lease.isCurrent()) return false
    const binding = this.currentBinding(entry, lease)
    if (!binding) return false
    const focused = binding.focusFallback()
    this.host.recordEvent('addressBar.htmlFallback.focused', {
      activeTabId: binding.activeTabId,
      focused,
      webContentsId: binding.webContents?.id ?? null,
    })
    return focused
  }

  private async openNative(
    entry: SurfaceEntry,
    lease: RendererOmniboxFocusedSessionActivationLease,
  ): Promise<boolean> {
    const startedAtMs = this.host.now()
    const initialBinding = this.currentBinding(entry, lease)
    if (!initialBinding) return false
    const splitPicker = entry.splitPicker?.tabId === initialBinding.activeTabId
      ? entry.splitPicker : undefined
    const destination = entry.pendingDestination
    const initialActionsMode = entry.initialActionsMode === true
    const initialSubaction = entry.initialSubaction
    entry.initialSubaction = undefined
    entry.initialActionsMode = false
    entry.pendingDestination = undefined
    if (!destination && entry.newTabSession) {
      entry.focusedSession.releaseSession('edit-current-address')
    }
    entry.newTabSession = Boolean(destination)
    const prepared = lease.prepareSession()
    if (prepared.status === 'stale') return false
    if (prepared.status === 'existing' || prepared.replacedExisting) {
      this.host.recordDuration('addressBar.nativeOmnibar.retargetExisting', startedAtMs, {
        activeTabId: initialBinding.activeTabId,
        reason: prepared.status === 'existing'
          ? 'already-open-same-owner'
          : 'owner-changed',
      })
      if (prepared.status === 'existing') {
        this.session.retargetEmpty(prepared.promptId, 'focus-existing')
        return true
      }
    }

    const availabilityStartedAtMs = this.host.now()
    const availability = this.host.isOverlayAvailable()
    const available = typeof availability === 'boolean'
      ? availability
      : await availability
    this.host.recordDuration('addressBar.nativeOmnibar.availability', availabilityStartedAtMs, {
      available,
      synchronous: typeof availability === 'boolean',
    })
    // A Cmd+L/address request can supersede a Cmd+T launch while native
    // availability is pending without changing the host tab identity.
    if (!available || !lease.isCurrent() || entry.newTabSession !== Boolean(destination)) return false

    const binding = this.currentBinding(entry, lease)
    if (!binding) {
      this.host.recordDuration('addressBar.nativeOmnibar.skipped', startedAtMs, {
        reason: 'missing-surface',
      })
      return false
    }
    const legacyFallbackPresentation =
      binding.measureLegacyFallbackPresentation?.() ?? null
    // The autocomplete source is not a page/focus target and never joins the
    // tab strip. Keep its profile observation separate from surface updates.
    let autocompleteSource: OmniboxCapableWebContents | null = null
    const autocompleteOwner = {}
    let submitting = false
    let cleanupRequested = false
    const releaseAutocomplete = () => {
      cleanupRequested = true
      if (submitting || !autocompleteSource) return
      this.searchProviders.release(autocompleteOwner)
      const source = autocompleteSource
      autocompleteSource = null
      if (!source.isDestroyed) source.destroy()
    }

    let promptIdForCleanup: string | null = null
    const lifecycle = lease.beginSession({
      blurAddressInput: binding.blurAddressInput,
      focusPage: (webContentsId) => {
        const target = binding.webContents
        return Boolean(
          target &&
          !target.isDestroyed &&
          target.id === webContentsId &&
          target.focusContentViewGuest?.() === true,
        )
      },
      getContentViewElement: () => this.host.getContentViewElement(binding.activeTabId),
      notifyFocusChanged: (promptId, active) => {
        this.host.notifyPageFocusChanged(binding.webContents, promptId, active)
      },
      onCleanup: () => {
        if (promptIdForCleanup) this.session.finish(promptIdForCleanup)
        releaseAutocomplete()
        if (splitPicker) this.finishSplitPicker(entry, splitPicker, false)
      },
      onPageFocusRestored: (webContentsId) => {
        this.host.recordEvent('addressBar.nativeOmnibar.pageFocusRestored', {
          webContentsId,
        })
      },
      onPageFocusSuspended: (webContentsId) => {
        this.host.recordEvent('addressBar.nativeOmnibar.pageFocusSuspended', {
          webContentsId,
        })
      },
    })
    if (lifecycle.status === 'stale') return false
    if (lifecycle.status === 'existing') {
      this.session.retargetEmpty(lifecycle.promptId, 'focus-existing')
      return true
    }

    const promptId = lifecycle.promptId
    promptIdForCleanup = promptId
    try {
      if (binding.emptyWindow && !binding.webContents) {
        autocompleteSource = this.host.createAutocompleteSource()
      }
      const suggestionSource = binding.webContents ?? autocompleteSource
      const searchProvider = this.searchProviders.update(autocompleteSource ? autocompleteOwner : entry.owner, {
        fallbackProvider: this.host.getFallbackSearchProvider(),
        webContents: suggestionSource,
      })
      const searchDescription = `${searchProvider.name} Search`
      this.session.setSearchDescription(searchDescription)
      const actionContext = {
        ...this.host.readDefaultActionContext(binding.activeTabId),
        opensNewTab: Boolean(destination),
        ...(!destination && binding.currentUrl === 'about:blank'
          ? { replaceBlankTab: true } : {}),
      }
      const defaultActions = buildOmnibarDefaultActions(promptId, actionContext)
      const launchPlan = buildRendererOmniboxLaunchPlan({
        addressBarDisplayValue: destination ? '' : friendlyAddressBarValue(
          binding.displayTitle,
          binding.displaySubtitle,
        ),
        displaySubtitle: binding.displaySubtitle ?? undefined,
        displayTitle: binding.displayTitle ?? undefined,
        promptId,
        searchDescription,
        selectInitialText: true,
        streamingAvailable: this.session.isStreamingAvailable(suggestionSource),
        url: destination ? '' : binding.currentUrl,
        defaultActions,
      })
      if (initialActionsMode) {
        launchPlan.initialValue = ''
        launchPlan.selectInitialText = false
        launchPlan.isShowingFriendlyUrlValue = false
        launchPlan.suggestions = defaultActions
      }
      const readActions = () => readRendererActionCatalog(promptId)
      this.host.recordEvent('addressBar.nativeOmnibar.start', {
        activeTabId: binding.activeTabId,
        initialValueLength: launchPlan.initialValue.length,
        opensAsEmptyChatInput: launchPlan.opensAsEmptyChatInput,
        opensAsEmptyInput: launchPlan.opensAsEmptyInput,
        promptId,
        selectInitialText: launchPlan.selectInitialText,
        url: binding.currentUrl,
        webContentsId: binding.webContents?.id ?? null,
      })
      this.session.begin({
        readActions,
        subactions: combineOmniboxSubactions(createFilePickerSubactions(promptId, {
          profileKey: () => rendererProfilesStore.getSnapshot().currentProfile?.id ?? '',
          readWorkspaces: readOpenFilePickerWorkspaces,
          listFiles: request => window.browserShell.listWorkspaceFiles(request),
          readTabs: () => {
            const state = rendererNativeBrowserShellTabsBridgeStore.getSnapshot()?.source.getSnapshot()
            if (!state) throw new Error('The browser window is no longer available.')
            return state
          },
        }), createTabSearchSubactions(promptId, {
          profileKey: () => rendererProfilesStore.getSnapshot().currentProfile?.id ?? '',
          loadRecentlyClosed: loadTabSearchRecentlyClosedEntries,
          loadPageFavicon: url => ensureSavedPageFaviconDataUri(url, suggestionSource),
          prepareFavicons: () => prefetchTabSearchFavicons(
            rendererNativeBrowserShellTabsBridgeStore.getSnapshot()?.source.getSnapshot().tabs ?? []),
          readTabs: () => {
            const state = rendererNativeBrowserShellTabsBridgeStore.getSnapshot()?.source.getSnapshot()
            if (!state) throw new Error('The browser window is no longer available.')
            return state
          },
        })),
        performAction: id => performRendererAction(id, binding.activeTabId),
        initialActionsMode,
        activeTabId: binding.activeTabId,
        canUseStreamingSession: launchPlan.canUseStreamingSession,
        captureSearch: this.host.captureSearch,
        currentUrl: binding.currentUrl,
        opensNewTab: Boolean(destination),
        defaultActions,
        performDefaultAction: (action, commandHeld) => (
          this.host.performDefaultAction(action, actionContext, commandHeld, binding.createTabInGroup)
        ),
        focusChat: () => this.host.focusChat(binding.activeTabId),
        initialValue: launchPlan.initialValue,
        isPromptCurrent: (candidatePromptId) =>
          entry.focusedSession.isCurrentPrompt(candidatePromptId),
        isShowingFriendlyUrlValue: launchPlan.isShowingFriendlyUrlValue,
        navigate: destination ?? ((target) => this.host.navigate(binding.activeTabId, target)),
        openPageSearch: this.host.openPageSearch,
        promptId,
        readTabs: this.host.readTabs,
        reload: () => this.host.reload(binding.activeTabId),
        searchProvider,
        share: () => this.host.share(binding.activeTabId),
        suggestions: launchPlan.suggestions,
        switchToTab: this.host.switchToTab,
        webContents: suggestionSource,
      })
      this.host.recordDuration('addressBar.nativeOmnibar.prepare', startedAtMs, {
        canUseStreamingOmniboxSession: launchPlan.canUseStreamingSession,
        initialSuggestionsCount: launchPlan.suggestions.length,
        initialValueLength: launchPlan.initialValue.length,
        promptId,
        webContentsId: binding.webContents?.id ?? null,
      })
      if (!entry.focusedSession.isCurrentPrompt(promptId)) {
        this.session.finish(promptId)
        return true
      }

      const refreshActions = (actions = readActions()) => {
        // The native update protocol requires suggestions. Only send this in
        // Actions mode, where native filtering owns rows; never clear a live URL
        // query's Chromium results while a background capability changes.
        if (entry.focusedSession.isCurrentPrompt(promptId) && this.session.scope?.keyword === ACTIONS_SCOPE.keyword) void window.browserShell.updateOmnibarOverlay({
          promptId, suggestions: [], actions,
        }).catch(error => console.error('[actions] refresh failed', error))
      }
      const unsubscribeActions = subscribeRendererActionCatalog(promptId, refreshActions)
      const actionsTabEnabled = !splitPicker && readActionsConfiguration().tab_to_activate !== false
      return await this.interaction.run({
        startedAtMs,
        promptId,
        webContentsId: binding.webContents?.id ?? null,
        canUseStreamingSession: launchPlan.canUseStreamingSession,
        showRequest: {
          actions: readActions(),
          actionsTabEnabled,
          initialActionsMode,
          ...(initialSubaction ? { initialSubaction } : {}),
          promptId,
          ...(binding.activeTabId !== null
            ? { targetTabId: binding.activeTabId }
            : {}),
          ...(binding.nativeTargetCellId !== undefined
            ? { targetCellId: binding.nativeTargetCellId }
            : {}),
          ...(binding.sourceNativeLayoutRevision !== undefined
            ? { sourceNativeLayoutRevision: binding.sourceNativeLayoutRevision }
            : {}),
          initialValue: launchPlan.initialValue,
          selectInitialText: launchPlan.selectInitialText,
          placeholder: actionsTabEnabled ? 'Search or enter URL. Tab for actions' : 'Search or enter URL',
          ...(legacyFallbackPresentation
            ? {
                anchorRect: legacyFallbackPresentation.anchorRect,
                accentColor: legacyFallbackPresentation.accentColor,
              }
            : {}),
          scope: this.session.scope,
          suggestions: launchPlan.suggestions,
          defaultActions,
        },
        isPromptCurrent: (candidatePromptId) =>
          entry.focusedSession.isCurrentPrompt(candidatePromptId),
        subscribeInput: this.host.subscribeInput,
        bindInputSubscription: (candidatePromptId, unsubscribe) =>
          entry.focusedSession.setInputSubscription(candidatePromptId, unsubscribe),
        showOverlay: this.host.showOverlay,
        startInitialWork: () => this.session.startInitialWork(promptId),
        onInput: (event) => {
          this.session.handleInput(event)
          if (event.scopeChanged && event.scope?.keyword === ACTIONS_SCOPE.keyword) refreshActions()
        },
        onResponse: async (response) => {
          const submitIntent = getBrowserFocusIntent()
          if (splitPicker) splitPicker.submitting = true
          submitting = true
          let accepted = false
          try {
            accepted = await this.session.handleResponse(promptId, response)
            // Native openSelection bypasses loadAddress's focus request. A new
            // foreground tab can also release this prompt before its reply, so
            // cleanup cannot restore the source. Transfer only the submitting
            // editor's still-current intent to the native-selected destination.
            if (accepted && response.action === 'submit' && response.restorePageFocus !== false &&
                response.selectedSuggestion?.type !== 'radius-action' && response.selectedSuggestion?.type !== 'radius-command' &&
                submitIntent?.target === 'address-bar' &&
                submitIntent.targetTabId === binding.activeTabId &&
                isCurrentBrowserFocusIntent(submitIntent)) {
              this.host.focusAcceptedNavigation(submitIntent)
            }
          } finally {
            submitting = false
            if (cleanupRequested) releaseAutocomplete()
            if (splitPicker) {
              splitPicker.submitting = false
              this.finishSplitPicker(entry, splitPicker, accepted)
            }
          }
        },
        finishPrompt: (candidatePromptId, restorePageFocus) => {
          entry.focusedSession.finish(candidatePromptId,
            splitPicker && !splitPicker.accepted ? false : restorePageFocus)
        },
      }).finally(unsubscribeActions)
    } catch (error) {
      entry.focusedSession.finish(promptId, false)
      throw error
    } finally {
      releaseAutocomplete()
    }
  }

  private currentBinding(
    entry: SurfaceEntry,
    lease: RendererOmniboxFocusedSessionActivationLease,
  ): RendererOmniboxSurfaceBinding | null {
    if (!lease.isCurrent()) return null
    const binding = entry.binding
    if (!binding.enabled || binding.activeTabId !== lease.targetTabId) return null
    if ((binding.webContents?.id ?? null) !== lease.webContentsId) return null
    return binding
  }
}

let windowRendererOmniboxWindowController: RendererOmniboxWindowController | null = null

export function getWindowRendererOmniboxWindowController(): RendererOmniboxWindowController {
  if (windowRendererOmniboxWindowController) return windowRendererOmniboxWindowController
  windowRendererOmniboxWindowController = new RendererOmniboxWindowController(
    rendererOmniboxFocusedSessionService,
    getWindowRendererOmniboxSessionController(),
    rendererOmniboxInteractionService,
    rendererWindowSearchProviderService,
    {
      readDefaultActionContext: (tabId) => omnibarDefaultActionContext(
        rendererNativeBrowserShellTabsBridgeStore.getSnapshot()?.source.getSnapshot()
          ?? { tabs: [], tabGroups: [] }, tabId,
        rendererChatConversationService.getBrowserTabExtras,
        (projectId) => rendererChatShellService.getSnapshot().projectsById[projectId],
      ),
      performDefaultAction: async (action, context, commandHeld, createTabInGroup) => {
        const tabs = rendererNativeBrowserShellTabsBridgeStore.getSnapshot()?.source.getSnapshot()
        if (!tabs) throw new Error('The browser tab commands are not available.')
        await performOmnibarDefaultAction(action, context, commandHeld, {
          ...tabs,
          addTabToGroupRight: createTabInGroup ?? tabs.addTabToGroupRight,
        }, undefined, (tabId, url) => rendererTabContentRuntimeService.navigateFromOmnibox(tabId, url), {
          readTabExtras: rendererChatConversationService.getBrowserTabExtras,
          readProject: (projectId) => rendererChatShellService.getSnapshot().projectsById[projectId],
          startChatInCurrentTab: rendererChatTabRoutingService.startChatInCurrentTab,
          attachProject: (tabId, project) => rendererProjectTabBindingService.attach(tabId, {
            rootPath: project.projectPath,
            label: project.projectLabel ?? '',
            kind: project.workspaceKind,
            workspaceId: project.workspaceId,
            sourceProjectPath: project.sourceProjectPath,
          }),
        })
      },
      createAutocompleteSource: () => createRendererOmniboxAutocompleteSource(
        rendererProfilesStore.getSnapshot().currentProfile, window.webContents,
      ),
      captureSearch: () => {
        window.browserShell.productAnalytics?.capture('radius_omnibox_search')
      },
      focusChat: (tabId) => rendererTabContentRuntimeService.focusChatFromOmnibox(tabId),
      focusAcceptedNavigation: (intent) => {
        rendererTabContentRuntimeService.focusAcceptedOmniboxNavigation(intent)
      },
      getFallbackSearchProvider: () => resolveProfileSearchProvider(
        rendererProfilesStore.getSnapshot().currentProfile,
      ),
      getContentViewElement: (tabId) => (
        rendererTabContentRuntimeService.getOmniboxContentViewElement(tabId)
      ),
      isOverlayAvailable: () => {
        const checkAvailability = window.browserShell.isOmnibarOverlayAvailable
        return typeof checkAvailability === 'function' ? checkAvailability() : true
      },
      now: () => window.performance.now(),
      navigate: (tabId, target) => {
        rendererTabContentRuntimeService.navigateFromOmnibox(tabId, target)
      },
      notifyPageFocusChanged: (webContents, promptId, active) => {
        const target = webContents as OmniboxCapableWebContents & {
          internalPages?: { send?: (channel: string, payload?: unknown) => void }
        }
        target?.internalPages?.send?.('newtab:omnibar-focus-changed', {
          promptId,
          active,
        })
      },
      openPageSearch: (query) => {
        const trimmed = query.trim()
        if (!trimmed) return
        window.dispatchEvent(new CustomEvent(FIND_COMMAND_EVENT, {
          detail: {
            command: 'open',
            query: trimmed,
          },
        }))
      },
      readTabs: () => (
        rendererNativeBrowserShellTabsBridgeStore.getSnapshot()?.source.getSnapshot().tabs ?? []
      ),
      recordDuration: recordBenchmarkDuration,
      recordEvent: recordBenchmarkEvent,
      reload: (tabId) => {
        rendererNativeBrowserShellTabsBridgeStore
          .getSnapshot()
          ?.source
          .getSnapshot()
          .reload({ tabId })
      },
      showOverlay: (request) => window.browserShell.showOmnibarOverlay(request),
      share: async (tabId) => {
        if (tabId === null) return
        const tab = rendererNativeBrowserShellTabsBridgeStore
          .getSnapshot()
          ?.source
          .getSnapshot()
          .tabs
          .find((candidate) => candidate.tabId === tabId)
        const url = tab?.url.trim()
        if (!url) return
        try {
          await navigator.clipboard.writeText(url)
        } catch (error) {
          console.error('[browser-shell] copy current URL failed', error)
        }
      },
      subscribeInput: (listener) => window.browserShell.onOmnibarOverlayInput(listener),
      switchToTab: (tabId) => (
        rendererNativeBrowserShellTabsBridgeStore
          .getSnapshot()
          ?.source
          .getSnapshot()
          .setActiveTab(tabId)
      ),
    },
  )
  const controller = windowRendererOmniboxWindowController
  startRendererActions((initialSubaction) => controller.activateActions(initialSubaction))
  return controller
}
