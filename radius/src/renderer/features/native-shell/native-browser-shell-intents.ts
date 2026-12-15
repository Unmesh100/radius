import type {
  NativeBrowserShellIntent,
  NativeBrowserShellState,
} from '@shared/native-shell/contracts'
import { nativeSplitResizeTargetAvailable } from '@shared/native-shell/split-resize-session'
import type { ProjectWorkspaceCommandResult } from '@renderer/features/tabs/runtime/project-workspace-command'
import type { RendererProjectCommandPort } from '@renderer/features/tabs/runtime/renderer-project-command-service'
import type { NativeBrowserShellTabsSourceSnapshot } from './native-browser-shell-tabs-source'
import { parseChatPageUrl } from '@shared/chat/chat-url'
import { requestChatInspectorOpen } from '@renderer/features/chat/inspector/inspector-navigation'

export type NativeBrowserShellCommandActions = Pick<
  NativeBrowserShellTabsSourceSnapshot,
  | 'addTab'
  | 'addTabToGroupRight'
  | 'addTabToRight'
  | 'beginTabTearOutPreview'
  | 'cancelTabTearOutPreview'
  | 'commitTabTearOut'
  | 'closeOtherTabs'
  | 'closeTabsToRight'
  | 'createGroupWithTab'
  | 'deleteTabGroup'
  | 'duplicateTab'
  | 'closeSplitCell'
  | 'focusSplitCell'
  | 'goBack'
  | 'goForward'
  | 'loadAddress'
  | 'moveSplitTab'
  | 'moveTabToSidebarSlot'
  | 'removeTab'
  | 'reload'
  | 'reorderTabEntryBlock'
  | 'reorderTabGroup'
  | 'separateTabFromSplit'
  | 'setActiveTab'
  | 'setSplitSizes'
  | 'setTabGroupPinned'
  | 'setTabMuted'
  | 'setTabPinned'
  | 'setTabTitleOverride'
  | 'splitTabWithNewTab'
  | 'splitTabWithTab'
  | 'splitTabWithUrl'
  | 'toggleTabGroupCollapsed'
  | 'updateTabTearOutPreview'
  | 'ungroupTabGroup'
> & Pick<NativeBrowserShellTabsSourceSnapshot, 'tabGroups' | 'tabSlots' | 'tabs'>
  & Pick<RendererProjectCommandPort, 'renameTabGroup'>

type IntentFor<Action extends NativeBrowserShellIntent['action']> = Extract<
  NativeBrowserShellIntent,
  { action: Action }
>

export interface NativeBrowserShellIntentEffects {
  controlAgentTab?: (tabId: number, controlId: string, action: 'take-control' | 'stop') => Promise<boolean>
  openNewTabSearch: () => Promise<boolean>
  addProject: () => Promise<ProjectWorkspaceCommandResult<unknown>>
  clearTabs: (
    sourceNativeRevision: number,
  ) => Promise<{ acceptedRevision: number; acceptedLayoutRevision: number } | null>
    | { acceptedRevision: number; acceptedLayoutRevision: number }
    | null
  focusAddress: (tabId: number) => void
  /**
   * Asks the fork, not the renderer's mirror, whether this window still has the tab.
   * `null` when the fork cannot answer.
   */
  nativeListsTab: (tabId: number) => boolean | null
  hoverTab: (intent: IntentFor<'hover-tab'>) => void
  leaveTab: (intent: IntentFor<'leave-tab'>) => void
  openGroupContextMenu: (intent: IntentFor<'open-group-context-menu'>) => void
  openSectionContextMenu: (
    intent: IntentFor<'open-section-context-menu'>,
    section: NativeBrowserShellState['tabSections'][number],
  ) => Promise<void>
  openBookmarkEditor: (intent: IntentFor<'open-bookmark-editor'>) => Promise<boolean>
  openBookmarkBarItem: (intent: IntentFor<'open-bookmark-bar-item'>) => Promise<boolean>
  executeBookmarkBarCommand: (intent: IntentFor<'bookmark-bar-command'>) => Promise<boolean>
  openPermissionPrompt: (intent: IntentFor<'open-permission-prompt'>) => Promise<boolean>
  openSiteMenu: (intent: IntentFor<'open-site-menu'>) => Promise<boolean>
  pageSiteControl?: (intent: IntentFor<'page-site-control'>) => Promise<boolean>
  executeExtensionAction: (intent: IntentFor<'execute-extension-action'>) => Promise<boolean>
  openExtensionActionContextMenu: (
    intent: IntentFor<'open-extension-action-context-menu'>,
  ) => Promise<boolean>
  toggleTerminal: (intent: IntentFor<'toggle-terminal'>) => boolean
  openProjectGitDiff: (intent: IntentFor<'open-project-git-diff'>) => Promise<boolean>
  installPwa: (intent: IntentFor<'install-pwa'>) => Promise<boolean>
  openProfileMenu: (intent: IntentFor<'open-profile-menu'>) => void
  selectSpace?: (profileId: string) => Promise<void>
  openDownloads: (intent: IntentFor<'open-downloads'>) => Promise<boolean>
  runUpdate?: () => Promise<boolean>
  openSplitMenu: (intent: IntentFor<'open-split-menu'>) => Promise<void> | void
  applySplitMenuCommand: (intent: IntentFor<'split-menu-command'>) => Promise<boolean>
  openTabContextMenu: (intent: IntentFor<'open-tab-context-menu'>) => void
  openTabSearch: (intent: IntentFor<'open-tab-search'>) => void
  previewSplitResize: (intent: IntentFor<'resize-split'>) => boolean
  rejectSplitResize: (sessionId: string) => void
  tabTearOut: (
    intent: IntentFor<'tab-tear-out'>,
    actions: NativeBrowserShellCommandActions,
  ) => Promise<{ status: 'accepted' | 'rejected'; message: string | null }>
  updateSidebarLayoutReservation: (width: number) => void
  setSidebarCollapsed: (collapsed: boolean) => void
  createWorktreeInSection: (
    section: NativeBrowserShellState['tabSections'][number],
  ) => Promise<ProjectWorkspaceCommandResult<unknown>>
}

export interface DispatchNativeBrowserShellIntentInput {
  actions: NativeBrowserShellCommandActions
  effects: NativeBrowserShellIntentEffects
  intent: NativeBrowserShellIntent
  state: NativeBrowserShellState
}

export type NativeBrowserShellIntentDispatchOutcome =
  | {
      status: 'accepted'
      acceptedRevision: number | null
      acceptedLayoutRevision: number | null
      message: null
    }
  | {
      status: 'rejected'
      acceptedRevision: null
      acceptedLayoutRevision: null
      message: string
    }

function accepted(
  acceptedRevision: number | null = null,
  acceptedLayoutRevision: number | null = null,
): NativeBrowserShellIntentDispatchOutcome {
  return { status: 'accepted', acceptedRevision, acceptedLayoutRevision, message: null }
}

function rejected(message: string): NativeBrowserShellIntentDispatchOutcome {
  return { status: 'rejected', acceptedRevision: null, acceptedLayoutRevision: null, message }
}

function closeRequestHandled(result: ElectronWebContentsCloseResult): boolean {
  return result.closed || result.reason === 'beforeunload-cancelled'
}

function projectCommandOutcome(
  result: ProjectWorkspaceCommandResult<unknown>,
): NativeBrowserShellIntentDispatchOutcome {
  if (result.status === 'rejected') return rejected(result.message)
  if (result.status === 'completed' && result.warning) return rejected(result.warning)
  if (result.status === 'completed' && result.value && typeof result.value === 'object') {
    const value = result.value as { acceptedRevision?: unknown; acceptedLayoutRevision?: unknown }
    return accepted(
      typeof value.acceptedRevision === 'number' ? value.acceptedRevision : null,
      typeof value.acceptedLayoutRevision === 'number' ? value.acceptedLayoutRevision : null,
    )
  }
  return accepted()
}

type NativeBrowserShellToolbarPresentation =
  | NativeBrowserShellState['singlePaneLayout']
  | NativeBrowserShellState['splitPaneToolbars'][number]

function toolbarPresentationForTab(
  state: NativeBrowserShellState,
  tabId: number,
): NativeBrowserShellToolbarPresentation | null {
  if (
    state.activeTabId === tabId &&
    state.singlePaneLayout.enabled &&
    state.singlePaneLayout.targetWebContentsId === tabId
  ) return state.singlePaneLayout

  const splitToolbar = state.splitPaneToolbars.find((toolbar) => (
    toolbar.tabId === tabId && toolbar.addressBarPresentation.tabId === tabId
  ))
  if (splitToolbar) return splitToolbar

  return null
}

function toolbarPresentationForTarget(
  state: NativeBrowserShellState,
  tabId: number,
  cellId: string | null,
): NativeBrowserShellToolbarPresentation | null {
  if (cellId === null) {
    return state.activeTabId === tabId &&
      state.singlePaneLayout.enabled &&
      state.singlePaneLayout.targetWebContentsId === tabId
      ? state.singlePaneLayout
      : null
  }
  return state.splitPaneToolbars.find((toolbar) => (
    toolbar.tabId === tabId && toolbar.cellId === cellId
  )) ?? null
}

function activeSlotTabIds(state: NativeBrowserShellState): number[] {
  const activeSlot = state.splitLayout.slots.find(
    (slot) => slot.id === state.splitLayout.activeSlotId,
  )
  const collect = (
    node: NativeBrowserShellState['splitLayout']['slots'][number]['root'],
  ): number[] => node.kind === 'leaf'
    ? [node.tabId]
    : node.children.flatMap(collect)
  return activeSlot ? collect(activeSlot.root) : []
}

function nativeSplitMenuSourceAvailable(
  state: NativeBrowserShellState,
  tabId: number,
  cellId: string | null,
): boolean {
  if (!state.nativeSplitControlEnabled) return false
  const slotTabIds = activeSlotTabIds(state)
  if (cellId === null) {
    return state.activeTabId === tabId && slotTabIds.length === 1 && slotTabIds[0] === tabId
  }
  const splitToolbar = state.splitPaneToolbars.find((toolbar) => (
    toolbar.tabId === tabId && toolbar.cellId === cellId
  )) ?? null
  return slotTabIds.length > 1 &&
    splitToolbar?.splitActionVisible === true &&
    splitToolbar.splitActionEnabled
}

function bookmarkBarItemForId(
  items: NativeBrowserShellState['bookmarkBar']['items'],
  bookmarkId: string,
): NativeBrowserShellState['bookmarkBar']['items'][number] | null {
  for (const item of items) {
    if (item.id === bookmarkId) return item
    const descendant = bookmarkBarItemForId(item.children, bookmarkId)
    if (descendant) return descendant
  }
  return null
}

async function focusSplitToolbarTargetIfNeeded(
  actions: NativeBrowserShellCommandActions,
  state: NativeBrowserShellState,
  presentation: NativeBrowserShellToolbarPresentation,
): Promise<void> {
  if (!('cellId' in presentation)) return
  if (
    state.activeTabId === presentation.tabId &&
    state.splitLayout.focusedCellId === presentation.cellId
  ) return
  await actions.setActiveTab(presentation.tabId, { focusedCellId: presentation.cellId })
  await actions.focusSplitCell(presentation.cellId)
}

/**
 * Routes one already-authenticated AppKit intent to a semantic Radius command.
 * AppKit never mutates committed browser state: every structural operation
 * passes through the existing tab runtime and therefore the Electron fork.
 */
export async function dispatchNativeBrowserShellIntent({
  actions,
  effects,
  intent,
  state,
}: DispatchNativeBrowserShellIntentInput): Promise<NativeBrowserShellIntentDispatchOutcome> {
  switch (intent.action) {
    case 'activate-tab':
      if (!actions.tabs.some((tab) => tab.tabId === intent.tabId)) {
        return rejected('The requested tab no longer exists.')
      }
      await actions.setActiveTab(intent.tabId, { forceFocus: true })
      return accepted()
    case 'focus-split-cell':
      if (!actions.tabs.some((tab) => tab.tabId === intent.tabId)) {
        return rejected('The requested split tab no longer exists.')
      }
      await actions.setActiveTab(intent.tabId, { focusedCellId: intent.cellId, forceFocus: true })
      await actions.focusSplitCell(intent.cellId)
      return accepted()
    case 'close-split-cell': {
      const presentation = state.splitPaneToolbars.find((toolbar) => (
        toolbar.tabId === intent.tabId && toolbar.cellId === intent.cellId
      ))
      if (
        !presentation ||
        !presentation.closeSplitVisible ||
        !presentation.closeSplitEnabled
      ) {
        return rejected('The native close-split action is not available.')
      }
      return closeRequestHandled(await actions.closeSplitCell(intent.cellId))
        ? accepted()
        : rejected('The split pane could not be closed.')
    }
    case 'hover-tab':
      effects.hoverTab(intent)
      return accepted()
    case 'leave-tab':
      effects.leaveTab(intent)
      return accepted()
    case 'open-tab-context-menu':
      effects.openTabContextMenu(intent)
      return accepted()
    case 'open-group-context-menu':
      effects.openGroupContextMenu(intent)
      return accepted()
    case 'open-section-context-menu': {
      const section = state.tabSections.find((candidate) => candidate.id === intent.sectionId)
      if (!section) return rejected('The requested project section no longer exists.')
      await effects.openSectionContextMenu(intent, section)
      return accepted()
    }
    case 'open-split-menu': {
      if (!actions.tabs.some((tab) => tab.tabId === intent.tabId)) {
        return rejected('The requested tab no longer exists.')
      }
      if (!state.nativeSplitControlEnabled) {
        return rejected('The native split control is not enabled.')
      }
      const splitToolbar = intent.cellId === null
        ? null
        : state.splitPaneToolbars.find((toolbar) => (
            toolbar.tabId === intent.tabId && toolbar.cellId === intent.cellId
          )) ?? null
      if (!nativeSplitMenuSourceAvailable(state, intent.tabId, intent.cellId)) {
        return rejected('The native split action is not available.')
      }
      if (splitToolbar) {
        await focusSplitToolbarTargetIfNeeded(actions, state, splitToolbar)
      }
      await effects.openSplitMenu(intent)
      return accepted()
    }
    case 'split-menu-command': {
      if (
        intent.sourceNativeRevision !== state.nativeRevision ||
        intent.sourceNativeLayoutRevision !== state.nativeLayoutRevision
      ) {
        return rejected('The native split menu command is stale.')
      }
      if (!actions.tabs.some((tab) => tab.tabId === intent.tabId)) {
        return rejected('The requested tab no longer exists.')
      }
      if (!nativeSplitMenuSourceAvailable(state, intent.tabId, intent.cellId)) {
        return rejected('The native split action is not available.')
      }
      const excludedTabIds = new Set(activeSlotTabIds(state))
      if (
        intent.command === 'select' &&
        (intent.targetTabId === null ||
          excludedTabIds.has(intent.targetTabId) ||
          !actions.tabs.some((tab) => tab.tabId === intent.targetTabId))
      ) {
        return rejected('The selected split target is no longer available.')
      }
      return await effects.applySplitMenuCommand(intent)
        ? accepted()
        : rejected('The split command could not be completed.')
    }
    case 'close-tab': {
      if (!actions.tabs.some((tab) => tab.tabId === intent.tabId)) {
        // The renderer only mirrors the fork's tab strip, and the mirror can be stale.
        // A tab the fork no longer lists is already closed (a double click, two closes
        // racing): nothing to do. One it still lists, or cannot rule out, was lost by
        // the renderer and stays a reported failure.
        return effects.nativeListsTab(intent.tabId) === false
          ? accepted()
          : rejected('The requested tab no longer exists.')
      }
      return closeRequestHandled(await actions.removeTab(intent.tabId))
        ? accepted()
        : rejected('The tab could not be closed.')
    }
    case 'new-tab': {
      return await effects.openNewTabSearch()
        ? accepted() : rejected('New-tab search could not be opened.')
    }
    case 'open-extensions': {
      if (intent.tabId !== state.activeTabId) return rejected('The source page changed.')
      const id = await actions.addTab('chrome://extensions')
      return id === null ? rejected('Extensions could not be opened.') : accepted()
    }
    case 'set-sidebar-collapsed':
      effects.setSidebarCollapsed(intent.collapsed)
      return accepted()
    case 'navigate-back': {
      const tab = state.tabs.find((candidate) => candidate.tabId === intent.tabId)
      const presentation = toolbarPresentationForTab(state, intent.tabId)
      if (!presentation) {
        return rejected('The requested tab is no longer the active native toolbar target.')
      }
      if (!tab?.canGoBack) return rejected('The active tab cannot go back.')
      await focusSplitToolbarTargetIfNeeded(actions, state, presentation)
      actions.goBack({ tabId: tab.tabId })
      return accepted()
    }
    case 'navigate-forward': {
      const tab = state.tabs.find((candidate) => candidate.tabId === intent.tabId)
      const presentation = toolbarPresentationForTab(state, intent.tabId)
      if (!presentation) {
        return rejected('The requested tab is no longer the active native toolbar target.')
      }
      if (!tab?.canGoForward) return rejected('The active tab cannot go forward.')
      await focusSplitToolbarTargetIfNeeded(actions, state, presentation)
      actions.goForward({ tabId: tab.tabId })
      return accepted()
    }
    case 'reload-active-tab': {
      const tab = state.tabs.find((candidate) => candidate.tabId === intent.tabId)
      const presentation = toolbarPresentationForTab(state, intent.tabId)
      if (!presentation) {
        return rejected('The requested tab is no longer the active native toolbar target.')
      }
      if (!tab) return rejected('The active tab no longer exists.')
      await focusSplitToolbarTargetIfNeeded(actions, state, presentation)
      actions.reload({ tabId: tab.tabId })
      return accepted()
    }
    case 'focus-address': {
      const tab = state.tabs.find((candidate) => candidate.tabId === intent.tabId)
      const presentation = toolbarPresentationForTab(state, intent.tabId)
      if (!presentation) {
        return rejected('The requested tab does not own the native omnibox.')
      }
      if (!tab) return rejected('The active tab no longer exists.')
      await focusSplitToolbarTargetIfNeeded(actions, state, presentation)
      effects.focusAddress(tab.tabId)
      return accepted()
    }
    case 'resize-split': {
      if (!nativeSplitResizeTargetAvailable(state, intent) ||
          (intent.phase === 'begin' && intent.sequence !== 0)) {
        effects.rejectSplitResize(intent.sessionId)
        return rejected('The native split resize session is stale.')
      }
      if (!effects.previewSplitResize(intent)) {
        effects.rejectSplitResize(intent.sessionId)
        return rejected('The native split resize preview is unavailable.')
      }
      if (intent.phase !== 'commit') return accepted()
      const outcome = actions.setSplitSizes(intent.splitId, intent.sizes)
      if (!outcome) {
        effects.rejectSplitResize(intent.sessionId)
        return rejected('The split resize could not be committed.')
      }
      return accepted(
        outcome.nativeResult.acceptedRevision,
        outcome.nativeResult.acceptedLayoutRevision,
      )
    }
    case 'toggle-terminal': {
      const presentation = toolbarPresentationForTarget(
        state,
        intent.tabId,
        intent.cellId,
      )
      if (
        !presentation ||
        !presentation.terminalActionVisible ||
        !presentation.terminalActionEnabled
      ) {
        return rejected('The native terminal action is not available.')
      }
      if (!state.tabs.some((candidate) => candidate.tabId === intent.tabId)) {
        return rejected('The active tab no longer exists.')
      }
      await focusSplitToolbarTargetIfNeeded(actions, state, presentation)
      return effects.toggleTerminal(intent)
        ? accepted()
        : rejected('The terminal could not be toggled.')
    }
    case 'open-project-git-diff': {
      const presentation = toolbarPresentationForTarget(
        state,
        intent.tabId,
        intent.cellId,
      )
      if (
        !presentation ||
        !presentation.diffActionVisible ||
        !presentation.diffActionEnabled
      ) {
        return rejected('The native project diff action is not available.')
      }
      if (!state.tabs.some((candidate) => candidate.tabId === intent.tabId)) {
        return rejected('The active tab no longer exists.')
      }
      await focusSplitToolbarTargetIfNeeded(actions, state, presentation)
      return await effects.openProjectGitDiff(intent)
        ? accepted()
        : rejected('The project diff could not be opened.')
    }
    case 'install-pwa': {
      const presentation = toolbarPresentationForTarget(
        state,
        intent.tabId,
        intent.cellId,
      )
      if (
        !presentation ||
        !presentation.pwaInstallActionVisible ||
        !presentation.pwaInstallActionEnabled
      ) {
        return rejected('The native PWA install action is not available.')
      }
      if (!state.tabs.some((candidate) => candidate.tabId === intent.tabId)) {
        return rejected('The active tab no longer exists.')
      }
      await focusSplitToolbarTargetIfNeeded(actions, state, presentation)
      return await effects.installPwa(intent)
        ? accepted()
        : rejected('The PWA could not be installed.')
    }
    case 'open-bookmark-editor': {
      const presentation = toolbarPresentationForTarget(
        state,
        intent.tabId,
        intent.cellId,
      )
      if (
        !presentation ||
        !presentation.bookmarkActionVisible ||
        !presentation.bookmarkActionEnabled
      ) {
        return rejected('The native bookmark action is not available.')
      }
      if (!state.tabs.some((candidate) => candidate.tabId === intent.tabId)) {
        return rejected('The active tab no longer exists.')
      }
      await focusSplitToolbarTargetIfNeeded(actions, state, presentation)
      return await effects.openBookmarkEditor(intent)
        ? accepted()
        : rejected('The bookmark editor could not be opened.')
    }
    case 'open-bookmark-bar-item': {
      const presentation = toolbarPresentationForTarget(
        state,
        intent.tabId,
        intent.cellId,
      )
      const item = bookmarkBarItemForId(state.bookmarkBar.items, intent.bookmarkId)
      if (!presentation?.bookmarksVisible || item?.type !== 'bookmark' || !item.url) {
        return rejected('The bookmark is no longer available in this pane.')
      }
      await focusSplitToolbarTargetIfNeeded(actions, state, presentation)
      return await effects.openBookmarkBarItem(intent)
        ? accepted()
        : rejected('The bookmark could not be opened.')
    }
    case 'bookmark-bar-command': {
      const presentation = toolbarPresentationForTarget(
        state,
        intent.tabId,
        intent.cellId,
      )
      if (!presentation || (!presentation.bookmarksVisible && intent.command !== 'manage-bookmarks')) {
        return rejected('The bookmarks bar is no longer available in this pane.')
      }
      const item = intent.bookmarkId
        ? bookmarkBarItemForId(state.bookmarkBar.items, intent.bookmarkId)
        : null
      const requiresItem =
        intent.command === 'rename' ||
        intent.command === 'edit-address' ||
        intent.command === 'move-to-other-bookmarks' ||
        intent.command === 'delete'
      if (requiresItem && !item) {
        return rejected('The bookmark item no longer exists.')
      }
      if (intent.command === 'edit-address' && item?.type !== 'bookmark') {
        return rejected('Folders do not have bookmark addresses.')
      }
      await focusSplitToolbarTargetIfNeeded(actions, state, presentation)
      return await effects.executeBookmarkBarCommand(intent)
        ? accepted()
        : rejected('The bookmark command could not be completed.')
    }
    case 'open-permission-prompt': {
      const presentation = toolbarPresentationForTarget(
        state,
        intent.tabId,
        intent.cellId,
      )
      if (
        !presentation ||
        presentation.permissionPromptId !== intent.promptId
      ) {
        return rejected('The permission prompt is no longer available.')
      }
      if (!state.tabs.some((candidate) => candidate.tabId === intent.tabId)) {
        return rejected('The active tab no longer exists.')
      }
      await focusSplitToolbarTargetIfNeeded(actions, state, presentation)
      return await effects.openPermissionPrompt(intent)
        ? accepted()
        : rejected('The permission prompt could not be opened.')
    }
    case 'page-site-control': {
      const presentation = toolbarPresentationForTarget(state, intent.tabId, intent.cellId)
      const tab = state.tabs.find((candidate) => candidate.tabId === intent.tabId)
      if (!presentation || !presentation.siteActionEnabled || tab?.url !== intent.url ||
          !/^https?:\/\//i.test(intent.url)) return rejected('The site control target has changed.')
      // Do not focus a different pane on behalf of an old popover.
      if (state.activeTabId !== intent.tabId) return rejected('The site is no longer active.')
      return await effects.pageSiteControl?.(intent) ? accepted() : rejected('The site control is unavailable.')
    }
    case 'open-site-menu': {
      const presentation = toolbarPresentationForTarget(
        state,
        intent.tabId,
        intent.cellId,
      )
      if (
        !presentation ||
        !presentation.siteMenuVisible ||
        !presentation.siteActionEnabled ||
        presentation.siteActionMenuOpen
      ) {
        return rejected('The native site menu is not available.')
      }
      if (!state.tabs.some((candidate) => candidate.tabId === intent.tabId)) {
        return rejected('The active tab no longer exists.')
      }
      await focusSplitToolbarTargetIfNeeded(actions, state, presentation)
      return await effects.openSiteMenu(intent)
        ? accepted()
        : rejected('The site menu could not be opened.')
    }
    case 'execute-extension-action': {
      const presentation = toolbarPresentationForTarget(
        state,
        intent.tabId,
        intent.cellId,
      )
      const action = (presentation?.extensionActions ?? []).find((candidate) => (
        candidate.extensionId === intent.extensionId
      ))
      if (!presentation || !action?.enabled) {
        return rejected('The native extension action is not available.')
      }
      await focusSplitToolbarTargetIfNeeded(actions, state, presentation)
      return await effects.executeExtensionAction(intent)
        ? accepted()
        : rejected('The extension action could not be executed.')
    }
    case 'open-extension-action-context-menu': {
      const presentation = toolbarPresentationForTarget(
        state,
        intent.tabId,
        intent.cellId,
      )
      const action = (presentation?.extensionActions ?? []).find((candidate) => (
        candidate.extensionId === intent.extensionId
      ))
      if (!presentation || !action) {
        return rejected('The native extension action is not available.')
      }
      await focusSplitToolbarTargetIfNeeded(actions, state, presentation)
      return await effects.openExtensionActionContextMenu(intent)
        ? accepted()
        : rejected('The extension action menu could not be opened.')
    }
    case 'open-profile-menu':
      effects.openProfileMenu(intent)
      return accepted()
    case 'warm-space':
      return rejected('Space prewarming belongs to the native window.')
    case 'select-space':
      if (!state.spaces?.some(space => space.id === intent.spaceId) || !effects.selectSpace) {
        return rejected('The requested Space is no longer available.')
      }
      await effects.selectSpace(intent.spaceId)
      return accepted()
    case 'create-space':
    case 'cancel-space-creation':
      return rejected('Space creation must be handled by the owning browser window.')
    case 'open-downloads':
      return await effects.openDownloads(intent)
        ? accepted()
        : rejected('Downloads could not be opened.')
    case 'run-update':
      if (!state.updatePresentation?.visible || state.updatePresentation.busy) {
        return rejected('The update button is not available.')
      }
      return await effects.runUpdate?.() === true
        ? accepted()
        : rejected('The update action is no longer available.')
    case 'open-tab-search':
      effects.openTabSearch(intent)
      return accepted()
    case 'add-project':
      return projectCommandOutcome(await effects.addProject())
    case 'clear-tabs': {
      const result = await effects.clearTabs(intent.sourceNativeRevision)
      return result
        ? accepted(result.acceptedRevision, result.acceptedLayoutRevision)
        : accepted()
    }
    case 'new-worktree-in-section': {
      const section = state.tabSections.find((candidate) => candidate.id === intent.sectionId)
      if (!section) return rejected('The requested project section no longer exists.')
      return projectCommandOutcome(await effects.createWorktreeInSection(section))
    }
    case 'resize-sidebar':
      effects.updateSidebarLayoutReservation(intent.width)
      return accepted()
    case 'tab-command': {
      const tabIndex = actions.tabs.findIndex((tab) => tab.tabId === intent.tabId)
      if (tabIndex < 0) return rejected('The requested tab no longer exists.')
      switch (intent.command) {
        case 'agent-take-control':
        case 'agent-stop':
          return intent.value && await effects.controlAgentTab?.(
            intent.tabId, intent.value, intent.command === 'agent-stop' ? 'stop' : 'take-control',
          ) ? accepted() : rejected('The agent no longer controls this tab.')
        case 'new-tab-right': {
          const tabId = await actions.addTabToRight(intent.tabId)
          return tabId === null ? rejected('A tab could not be created to the right.') : accepted()
        }
        case 'duplicate': {
          const tabId = await actions.duplicateTab(intent.tabId)
          return tabId === null ? rejected('The tab could not be duplicated.') : accepted()
        }
        case 'rename-tab':
          if (!intent.value?.trim()) return rejected('A tab title is required.')
          return await actions.setTabTitleOverride(intent.tabId, intent.value) ? accepted() : rejected('The tab title could not be changed.')
        case 'open-chat-inspector': {
          const conversationId = parseChatPageUrl(actions.tabs[tabIndex].url)
          if (!conversationId) return rejected('This tab is not a chat.')
          await actions.setActiveTab(intent.tabId, { forceFocus: true })
          requestChatInspectorOpen(conversationId, intent.value === 'toggle' ? 'toggle' : 'panel')
          return accepted()
        }
        case 'pin':
          actions.setTabPinned(intent.tabId, true)
          return accepted()
        case 'unpin':
          {
            const group = actions.tabGroups.find((candidate) =>
              candidate.tabIds.includes(intent.tabId),
            )
            if (group?.pinned && !group.managed) {
              actions.ungroupTab(intent.tabId)
              if (actions.tabs[tabIndex]?.pinned) {
                actions.setTabPinned(intent.tabId, false)
              }
            } else {
              actions.setTabPinned(intent.tabId, false)
            }
          }
          return accepted()
        case 'mute':
          actions.setTabMuted(intent.tabId, true)
          return accepted()
        case 'unmute':
          actions.setTabMuted(intent.tabId, false)
          return accepted()
        case 'new-group':
          actions.createGroupWithTab(intent.tabId)
          return accepted()
        case 'split': {
          await actions.setActiveTab(intent.tabId)
          const tabId = await actions.splitTabWithNewTab('right')
          return tabId === null ? rejected('The split could not be created.') : accepted()
        }
        case 'separate-split':
          await actions.separateTabFromSplit(intent.tabId)
          return accepted()
        case 'move-left':
        case 'move-right': {
          const splitSlot = actions.tabSlots.find((slot) =>
            slot.leaves.some((leaf) => leaf.tabId === intent.tabId),
          )
          if (splitSlot && splitSlot.leaves.length > 1) {
            await actions.moveSplitTab(
              intent.tabId,
              intent.command === 'move-left' ? 'left' : 'right',
            )
          } else {
            actions.reorderTabEntryBlock(
              intent.tabId,
              Math.max(
                0,
                Math.min(
                  actions.tabs.length - 1,
                  tabIndex + (intent.command === 'move-left' ? -1 : 1),
                ),
              ),
            )
          }
          return accepted()
        }
        case 'close-others':
          await actions.closeOtherTabs(intent.tabId)
          return accepted()
        case 'close-to-right':
          await actions.closeTabsToRight(intent.tabId)
          return accepted()
        case 'close':
          return closeRequestHandled(await actions.removeTab(intent.tabId))
            ? accepted()
            : rejected('The tab could not be closed.')
      }
      return rejected('The tab command is not supported.')
    }
    case 'group-command': {
      const group = actions.tabGroups.find((candidate) => candidate.id === intent.groupId)
      if (!group) return rejected('The requested tab group no longer exists.')
      switch (intent.command) {
        case 'toggle-collapsed':
          actions.toggleTabGroupCollapsed(group.id)
          return accepted()
        case 'new-tab-in-group': {
          const tabId = await actions.addTabToGroupRight(group.id)
          return tabId === null ? rejected('A tab could not be added to the group.') : accepted()
        }
        case 'rename-group':
          if (!intent.value?.trim()) return rejected('A tab group name is required.')
          return projectCommandOutcome(await actions.renameTabGroup(group.id, intent.value))
        case 'pin-group':
          actions.setTabGroupPinned(group.id, true)
          return accepted()
        case 'unpin-group':
          actions.setTabGroupPinned(group.id, false)
          return accepted()
        case 'ungroup':
          actions.ungroupTabGroup(group.id)
          return accepted()
        case 'close-group':
          if (group.managed) {
            const results = await Promise.all(group.tabIds.map((tabId) => actions.removeTab(tabId)))
            if (results.some((result) => !closeRequestHandled(result))) {
              return rejected('One or more tabs in the group could not be closed.')
            }
          } else {
            actions.deleteTabGroup(group.id)
          }
          return accepted()
      }
      return rejected('The tab group command is not supported.')
    }
    case 'tab-tear-out': {
      if (
        intent.phase !== 'cancel' &&
        !actions.tabs.some((tab) => tab.tabId === intent.tabId)
      ) return rejected('The dragged tab no longer exists.')
      const result = await effects.tabTearOut(intent, actions)
      return result.status === 'accepted'
        ? accepted()
        : rejected(result.message ?? 'The tab tear-out could not be completed.')
    }
    case 'reorder-tab': {
      const movingTabIds = intent.tabIds.filter((tabId) =>
        actions.tabs.some((tab) => tab.tabId === tabId),
      )
      if (!movingTabIds.includes(intent.tabId)) {
        return rejected('The dragged tab no longer exists.')
      }
      const targetIndex = actions.tabs.findIndex((tab) => tab.tabId === intent.targetTabId)
      if (targetIndex < 0) return rejected('The drop target no longer exists.')
      if (
        intent.targetGroupId &&
        !actions.tabGroups.some((group) => group.id === intent.targetGroupId)
      ) return rejected('The drop target group no longer exists.')

      const result = await actions.moveTabToSidebarSlot(
        movingTabIds,
        intent.index,
        intent.targetGroupId
          ? {
              groupId: intent.targetGroupId,
              ...(intent.targetGroupTabIndex === null
                ? {}
                : { tabIndex: intent.targetGroupTabIndex }),
            }
          : null,
        {
          anchorTabId: intent.targetTabId,
          anchorPosition: intent.targetPosition,
          expectedRevision: intent.sourceNativeRevision,
          ...(intent.targetGroupId
            ? {}
            : {
                targetPinned: intent.targetPinned,
                targetPinnedIndex: intent.targetPinnedIndex,
              }),
        },
      )
      return result
        ? accepted(result.acceptedRevision, result.acceptedLayoutRevision)
        : rejected('The tab move was not committed.')
    }
    case 'run-app-update':
      return rejected('App updates are handled by the main process.')
    case 'reorder-group':
      if (!actions.tabGroups.some((group) => group.id === intent.groupId)) {
        return rejected('The dragged tab group no longer exists.')
      }
      await actions.reorderTabGroup(intent.groupId, intent.index, {
        pinned: intent.targetPinned,
        ...(intent.targetPinned
          ? { pinnedGroupIndex: intent.targetSectionIndex }
          : { normalGroupOrderIndex: intent.targetSectionIndex }),
      })
      return accepted()
  }
}
