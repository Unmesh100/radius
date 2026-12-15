import React, { useMemo } from 'react'
import {
  TabsContext, TabsBarContext, TabsFrameContext, TabsFrameActionContext, ActiveBrowserViewContext,
  type TabsBarContextProps, type TabsBarContextStateProps, type TabsBarContextActionProps,
  type TabsFrameContextProps, type TabsFrameActionContextProps,
} from './tabs-context-state'
import { isMainOwnedWindow } from '@renderer/browser-runtime/window-session'
import { rendererTabPreviewStore } from '@renderer/features/native-shell/renderer-tab-preview-store'
import {
  type BrowserState,
  type BrowserTab,
  type BrowserTabSelectionOptions,
  type MoveTabToSidebarSlotOptions,
  type MoveTabToSidebarSlotResult,
  type SplitCellFocusOptions,

} from '@renderer/features/tabs/hooks/use-contentview-runtime'
import {
  useBrowserTabRuntime,
} from '@renderer/features/tabs/hooks/use-browser-tab-runtime'
import { useBrowserShellBenchmarkBridge } from '@renderer/features/tabs/hooks/use-browser-shell-benchmark-bridge'
import type { WebContentsHandle } from '@renderer/features/tabs/runtime/tab-manager'
import type {
  AttachedProjectTabCommandValue,
  CreatedWorktreeCommandValue,
  ProjectWorkspaceCommandResult,
} from '@renderer/features/tabs/runtime/project-workspace-command'
import { rendererProjectTabBindingService } from '@renderer/features/tabs/runtime/project-tab-binding-service'
import { rendererProjectCommandService } from '@renderer/features/tabs/runtime/renderer-project-command-service'
import { rendererTabProductService } from '@renderer/features/tabs/runtime/renderer-tab-product-service'
import { rendererTabContentRuntimeService } from '@renderer/features/tabs/runtime/renderer-tab-content-runtime-service'
import {
  isProjectFolderTabGroup,
  type ReorderTabGroupOptions,
  type TabGroup,
  type TabGroupMembershipTarget,
} from '@renderer/features/tabs/groups/tab-groups'
import type {
  SplitDirection,
  TabSlotNode,
  TabSlotsState,
  TabSlotView,
} from '@renderer/features/tabs/lib/tab-slots'
import { buildSidebarGroupSectionMap } from '@renderer/features/tabs/lib/sidebar-sections'
import {
  browserViewContextFromTabSlots,
} from '@renderer/features/tabs/runtime/renderer-chat-browser-state-service'
import {
  rendererChatTabRoutingService,
  type OpenChatInCurrentTabOptions,
  type OpenChatInNewTabOptions,
  type OpenOrFocusChatTabOptions,
  type OpenChatSplitOptions,
} from '@renderer/features/tabs/runtime/renderer-chat-tab-routing-service'
import { rendererChatLinkNavigationService } from '@renderer/features/tabs/runtime/renderer-chat-link-navigation-service'
import { rendererChatConversationService } from '@renderer/features/chat/host/renderer-chat-conversation-service'
import { rendererChatHostStore } from '@renderer/features/chat/host/renderer-chat-host-store'
import { useWorktreeDialogs } from '@renderer/features/tabs/hooks/use-worktree-dialogs'
import { parseChatPageUrl } from '@shared/chat/chat-url'
import type { BrowserShellBrowserViewContext } from '@shared/chat/contracts'
import type { ChatLinkNavigationTarget } from '@shared/chat/link-navigation'
import {
  type UseBookmarkStateResult,
  useBookmarkState,
} from '@renderer/features/bookmarks/hooks/use-bookmark-state'
import { useBrowserShortcut } from '@renderer/lib/shortcuts/use-browser-shortcut'
import { rendererOmniboxFocusedSessionService } from '@renderer/features/navigation/services/renderer-omnibox-focused-session-service'
import { runFocusedTerminalShortcut as runFocusedLocalTerminalShortcut } from '@renderer/features/terminal/terminal-shortcut-scope'
import { openTerminalSplitDown } from '@renderer/features/terminal/open-terminal-split-down'
import { openPageChatSplit } from '@renderer/features/chat/open-page-chat-split'
import { dispatchNewtabAttachProject } from '@renderer/features/tabs/internal-pages/newtab-events'
import type {
  BeginTearOutPreviewResponse,
  ScreenPoint,
  ScreenRect,
  TabsOrientation,
} from '@shared/tabs/tab-tearout'
import type { BrowserShellRecentlyClosedEntryType } from '@shared/tabs/recently-closed'
import {
  CHROME_HISTORY_URL,
  FOCUSED_NEWTAB_URL,
  isNewtabUrl,
  NEWTAB_URL,
} from '@shared/internal-pages/urls'
import { resolvePinnedTabCloseShortcutTarget } from '@renderer/features/tabs/lib/pinned-tab-close-shortcut'
import type {
  BrowserTabDisplayMetadata,
} from '@renderer/features/tabs/lib/browser-tab-display-metadata'
import type { ProjectRecord } from '@renderer/features/chat/context/chat-conversations-state'
import {
  recordBenchmarkDuration,
  recordBenchmarkEvent,
} from '@renderer/features/tabs/lib/benchmark-diagnostics'
import type { PageZoomCommand } from '@renderer/features/tabs/lib/page-zoom'
import { rendererPageZoomCommandService } from '@renderer/features/navigation/services/renderer-page-zoom-command-service'
import {
  projectToWorkspaceTabDescriptor,
} from '@renderer/features/tabs/lib/workspace-tab-descriptor'

export const DEFAULT_TAB_URL = NEWTAB_URL
const OPEN_ACTIVE_SPLIT_MENU_EVENT = 'browser-shell:open-active-split-menu'
const OPEN_ACTIVE_SITE_MENU_EVENT = 'browser-shell:open-active-site-menu'
export interface TabsContextProps {
  workspaceRevision: number
  nativeRevision: number
  nativeLayoutRevision: number
  browser: BrowserState
  tabs: BrowserTab[]
  tabGroups: TabGroup[]
  tabGroupSections: TabGroup[]
  projectsById: Record<string, ProjectRecord>
  editingTabGroupId: string | null
  tabSlots: TabSlotView[]
  splitLayout: TabSlotsState
  activeTabId: number | null
  activeCellId: string | null
  activeTab: BrowserTab | null
  activeBrowserViewContext: BrowserShellBrowserViewContext | null
  activeWebContents: WebContentsHandle | null
  getWebContentsById: (tabId: number | null | undefined) => WebContentsHandle | null
  /** Resolve the currently active cell's bound `<contentview>` element.
   *  Backed by the active-contentview registry; returns null when no
   *  cell is bound. Pull-style replacement for the previous push setter. */
  getContentViewElement: () => ContentViewElement | null
  /** Bind / unbind a cell's `<contentview>` element with the active
   *  registry. Cells call this from their `<ContentViewport onBound>`
   *  callback. Pass `null` to detach. */
  bindContentView: (cellId: string, element: ContentViewElement | null) => void
  /** Subscribe to active-contentview transitions; pairs with
   *  `getContentViewElement` for `useSyncExternalStore`. */
  subscribeContentViewChange: (
    listener: (element: ContentViewElement | null) => void,
  ) => () => void
  updateWebContentsObservedState: (tabId: number, state: { favicons?: readonly unknown[]; favicon?: unknown }) => void
  setTabDisplayMetadata: (tabId: number, metadata: BrowserTabDisplayMetadata | null) => void
  addTab: (url?: string) => Promise<number | null>
  addTabToRight: (tabId: number) => Promise<number | null>
  duplicateTab: (tabId: number) => Promise<number | null>
  removeTab: (tabId: number) => Promise<boolean>
  closeTabs: (
    tabIds: readonly number[],
    options?: { causeLabel?: string; expectedRevision?: number; nextActiveTabId?: number },
  ) => Promise<BrowserShellElectronWebContentsCloseTabsResult | null>
  closeOtherTabs: (tabId: number) => Promise<void>
  closeTabsToRight: (tabId: number) => Promise<void>
  closeTabsOutsideGroup: (groupId: string) => Promise<void>
  closeTabsToRightOfGroup: (groupId: string) => Promise<void>
  restoreRecentlyClosedEntry: (target?: { id: string; type?: 'tab' | 'tabGroup' | 'window' }) => Promise<boolean>
  restoreLastRecentlyClosedEntry: () => Promise<boolean>
  hasRecentlyClosedEntry: () => Promise<boolean>
  getRecentlyClosedEntryType: () => Promise<BrowserShellRecentlyClosedEntryType | null>
  /** Reorder a tab to a new index in the renderer-side tab strip. Pure
   *  renderer state until contentview gains a native `moveTab`; switches and
   *  closes still address tabs by `tabId`, which is order-independent. */
  reorderTab: (tabId: number, newIndex: number) => void
  reorderTabBlock: (tabIds: readonly number[], newIndex: number) => void
  /** Reorder the whole entry (split-slot block) containing `tabId` to an
   *  entry-aligned index (remove-then-insert basis). */
  reorderTabEntryBlock: (tabId: number, targetEntryIndex: number) => void
  reorderTabGroup: (groupId: string, newIndex: number, options?: ReorderTabGroupOptions) => void
  moveTabToSidebarSlot: (
    tabIds: readonly number[],
    newIndex: number,
    targetGroup: TabGroupMembershipTarget,
    options?: MoveTabToSidebarSlotOptions,
  ) => Promise<MoveTabToSidebarSlotResult | null>
  setActiveTab: (tabId: number, options?: BrowserTabSelectionOptions) => Promise<void>
  splitTabWithTab: (
    tabId: number,
    direction?: SplitDirection,
    options?: {
      createNewTabForSameSplitDrop?: boolean
      createNewTabOnSelfDrop?: boolean
      targetClientPoint?: { x: number; y: number } | null
    },
  ) => Promise<void>
  splitTabWithNewTab: (direction?: SplitDirection) => Promise<number | null>
  splitTabWithUrl: (url: string, direction?: SplitDirection) => Promise<number | null>
  separateTabFromSplit: (tabId: number, options?: { wholeSplit?: boolean }) => Promise<void>
  moveSplitTab: (tabId: number, direction: 'left' | 'right') => Promise<void>
  openChatSplit: (options?: OpenChatSplitOptions) => Promise<number | null>
  openChatInCurrentTab: (options?: OpenChatInCurrentTabOptions) => Promise<number | null>
  openChatInNewTab: (options?: OpenChatInNewTabOptions) => Promise<number | null>
  openOrFocusChatTab: (options: OpenOrFocusChatTabOptions) => Promise<number | null>
  focusSplitCell: (cellId: string, options?: SplitCellFocusOptions) => Promise<void>
  closeSplitCell: (cellId: string) => Promise<void>
  /** Persist drag-resize results onto the matching `TabSlotSplit.sizes`
   *  so they survive re-renders, HMR, and tear-out/recombine. */
  setSplitSizes: (splitId: string, sizes: readonly number[]) => void
  createGroupWithTab: (tabId: number, options?: {
    name?: string
    kind?: TabGroup['kind']
    managed?: boolean
    collapsed?: boolean
    pinned?: boolean
    pinnedGroupIndex?: number
    projectId?: string
    workspaceKind?: TabGroup['workspaceKind']
  }) => string | null | Promise<string | null>
  addTabToGroup: (
    tabId: number,
    groupId: string,
    tabIndex?: number,
    options?: { pinned?: boolean },
  ) => void
  addTabToGroupRight: (groupId: string, url?: string) => Promise<number | null>
  openChatLink: (request: {
    sourceTabId: number
    target: ChatLinkNavigationTarget
  }) => Promise<number | null>
  attachProjectToBrowserTabAndGroup: (
    browserTabId: number,
    projectPath: string,
    projectLabel?: string,
    options?: {
      workspaceKind?: TabGroup['workspaceKind']
      workspaceId?: string
      sourceProjectPath?: string
    },
  ) => Promise<ProjectWorkspaceCommandResult<AttachedProjectTabCommandValue>>
  detachProjectFromBrowserTabAndGroup: (browserTabId: number) => void
  createWorktreeFromProjectGroup: (
    group: TabGroup,
  ) => Promise<ProjectWorkspaceCommandResult<CreatedWorktreeCommandValue>>
  createWorktreeFromProjectSection: (section: {
    groupIds: readonly string[]
    rootPath: string
    title?: string | null
  }) => Promise<ProjectWorkspaceCommandResult<CreatedWorktreeCommandValue>>
  creatingWorktreeRootPath: string | null
  deleteWorktreeFromProjectGroup: (
    group: TabGroup,
  ) => Promise<ProjectWorkspaceCommandResult>
  setTabTitleOverride: (tabId: number, title: string | null | undefined) => boolean | Promise<boolean>
  renameTabGroup: (
    groupId: string,
    name: string,
  ) => Promise<ProjectWorkspaceCommandResult<unknown>>
  toggleTabGroupCollapsed: (groupId: string) => void
  setTabGroupPinned: (groupId: string, pinned: boolean) => void
  ungroupTab: (tabId: number) => void
  ungroupTabGroup: (groupId: string) => void
  setTabPinned: (
    tabId: number,
    pinned: boolean,
    options?: import('@shared/tabs/tab-pin-command').TabPinOptions,
  ) => void | Promise<boolean>
  setTabMuted: (tabId: number, muted: boolean) => boolean | Promise<boolean>
  deleteTabGroup: (
    groupId: string,
    options?: {
      deferredSnapshotDelayMs?: number
      presentImmediately?: boolean
      recordRecentlyClosed?: boolean
      snapshotMode?: 'full' | 'deferred'
      waitForBeforeUnload?: boolean
    },
  ) => void
  setEditingTabGroupId: (groupId: string | null) => void
  beginTabTearOutPreview: (
    tabId: number,
    pointer: ScreenPoint,
    tabRect: ScreenRect,
    options?: {
      alphaOverride?: number
      debugRunId?: string
      initialPhase?: 'reordering' | 'lifting'
      tabSnapshotDataUrl?: string
      orientation?: TabsOrientation
    },
  ) => Promise<BeginTearOutPreviewResponse | null>
  beginTabGroupTearOutPreview: (
    groupId: string,
    pointer: ScreenPoint,
    groupRect: ScreenRect,
    options?: {
      alphaOverride?: number
      debugRunId?: string
      initialPhase?: 'reordering' | 'lifting'
      tabSnapshotDataUrl?: string
      orientation?: TabsOrientation
    },
  ) => Promise<BeginTearOutPreviewResponse | null>
  /** Trigger the docked-replica → lifted-preview transition for an active
   *  preview session. Idempotent and safe to call before the native panel's
   *  first stable layout. */
  beginTabTearOutLift: (previewSessionId: string) => Promise<void>
  /** Reverse of `beginTabTearOutLift`: snap the lifted preview back into the
   *  docked replica state at `pointer`. Used when the user drags the lifted
   *  panel back into the source tab strip. Subsequent `beginTabTearOutLift`
   *  calls re-lift the same session. */
  returnTabTearOutToDockedReplica: (
    previewSessionId: string,
    pointer: ScreenPoint,
    options?: { alphaOverride?: number },
  ) => Promise<void>
  cancelTabTearOutPreview: (
    previewSessionId: string,
    options?: { mode?: 'cancel' | 'discard' },
  ) => Promise<void>
  commitTabTearOut: (previewSessionId: string, tabId: number) => Promise<void>
  commitTabGroupTearOut: (previewSessionId: string, groupId: string) => Promise<void>
  loadAddress: (value: string, options?: { tabId?: number | null }) => Promise<string | null>
  reload: (options?: { bypassCache?: boolean; tabId?: number | null }) => void
  goBack: (options?: { tabId?: number | null }) => void
  goForward: (options?: { tabId?: number | null }) => void
  toggleDevTools: (options?: { tabId?: number | null }) => void
  openPrintPreview: (options?: { tabId?: number | null }) => Promise<boolean>
  stopTabMediaCapture: (options?: { tabId?: number | null }) => boolean
  updateTabTearOutPreview: (
    previewSessionId: string,
    pointer: ScreenPoint,
    options?: { alphaOverride?: number; phase?: 'reordering' | 'lifting'; tabRect?: ScreenRect; tabSnapshotDataUrl?: string },
  ) => Promise<void>
  copyCurrentUrl: () => Promise<void>
  clearSiteCookies: (options?: { tabId?: number | null }) => Promise<void>
  clearSiteCache: (options?: { tabId?: number | null }) => Promise<void>
  getAdsBlocked: (options?: { tabId?: number | null }) => Promise<boolean>
  setAdsBlocked: (blocked: boolean, options?: { tabId?: number | null }) => Promise<void>
  getAutoPipEnabled: (options?: { tabId?: number | null }) => Promise<boolean>
  setAutoPipEnabled: (enabled: boolean, options?: { tabId?: number | null }) => Promise<void>
  openAdvancedSettings: (options?: { tabId?: number | null }) => void
  runFocusedTerminalShortcut: (action: 'new-tab' | 'close-tab') => boolean
  /** Bookmark icon state + open-popover handler for the address-bar icon cluster. */
  bookmark: UseBookmarkStateResult
  popoverPreviewTabId: number | null
  setPopoverPreviewTabId: (tabId: number | null) => void
  tabSwitcherHighlightedTabId: number | null
}

export { useTabs, useTabsBar, useTabsFrame, useTabsFrameActions, useActiveBrowserViewContext } from './tabs-context-state'

function tabSlotNodesHaveSameTabsBarStructure(
  left: TabSlotNode,
  right: TabSlotNode,
): boolean {
  if (left.kind !== right.kind || left.id !== right.id) return false
  if (left.kind === 'leaf' || right.kind === 'leaf') {
    return left.kind === 'leaf' && right.kind === 'leaf' && left.tabId === right.tabId
  }
  return left.axis === right.axis &&
    left.children.length === right.children.length &&
    left.children.every((child, index) =>
      tabSlotNodesHaveSameTabsBarStructure(child, right.children[index])) &&
    (left.sizes?.length ?? 0) === (right.sizes?.length ?? 0) &&
    (left.sizes ?? []).every((size, index) => size === right.sizes?.[index])
}

function tabSlotViewsHaveSameTabsBarStructure(
  left: readonly TabSlotView[],
  right: readonly TabSlotView[],
): boolean {
  return left.length === right.length &&
    left.every((slot, index) => {
      const other = right[index]
      return slot.slotId === other.slotId &&
        tabSlotNodesHaveSameTabsBarStructure(slot.root, other.root) &&
        slot.split === other.split &&
        slot.leaves.length === other.leaves.length &&
        slot.leaves.every((leaf, leafIndex) => {
          const otherLeaf = other.leaves[leafIndex]
          return leaf.id === otherLeaf.id && leaf.tabId === otherLeaf.tabId
        })
    })
}

function useStableTabsBarTabSlots(tabSlots: TabSlotView[]): TabSlotView[] {
  const stableTabSlotsRef = React.useRef<TabSlotView[]>(tabSlots)
  if (!tabSlotViewsHaveSameTabsBarStructure(stableTabSlotsRef.current, tabSlots)) {
    stableTabSlotsRef.current = tabSlots
  }
  return stableTabSlotsRef.current
}

function tabsHaveSameTabsBarPresentation(
  left: readonly BrowserTab[],
  right: readonly BrowserTab[],
): boolean {
  return left.length === right.length && left.every((tab, index) => {
    const other = right[index]
    return tab.tabId === other.tabId &&
      tab.url === other.url &&
      tab.title === other.title &&
      tab.displayTitle === other.displayTitle &&
      tab.displayTitleSource === other.displayTitleSource &&
      tab.faviconStatus === other.faviconStatus &&
      tab.hoverPreviewText === other.hoverPreviewText &&
      tab.diffStats?.additions === other.diffStats?.additions &&
      tab.diffStats?.deletions === other.diffStats?.deletions &&
      tab.pinned === other.pinned &&
      tab.groupId === other.groupId &&
      tab.needsAttention === other.needsAttention &&
      tab.audible === other.audible &&
      tab.muted === other.muted &&
      tab.materialized === other.materialized &&
      tab.loading === other.loading &&
      tab.loadProgress === other.loadProgress &&
      tab.mediaCapture.capturingAudio === other.mediaCapture.capturingAudio &&
      tab.mediaCapture.capturingVideo === other.mediaCapture.capturingVideo &&
      tab.mediaCapture.capturingTab === other.mediaCapture.capturingTab &&
      tab.mediaCapture.capturingWindow === other.mediaCapture.capturingWindow &&
      tab.mediaCapture.capturingDisplay === other.mediaCapture.capturingDisplay &&
      tab.mediaCapture.beingMirrored === other.mediaCapture.beingMirrored &&
      tab.mediaCapture.beingCaptured === other.mediaCapture.beingCaptured &&
      tab.favicons.length === other.favicons.length &&
      tab.favicons.every((favicon, faviconIndex) => favicon === other.favicons[faviconIndex])
  })
}

function useStableTabsBarTabs(tabs: BrowserTab[]): BrowserTab[] {
  const stableTabsRef = React.useRef<BrowserTab[]>(tabs)
  if (!tabsHaveSameTabsBarPresentation(stableTabsRef.current, tabs)) {
    stableTabsRef.current = tabs
  }
  return stableTabsRef.current
}

export function TabsContextProvider({
  children,
  closeWindowOnLastTab = false,
  compatibilityTabPresentation = true,
  initialUrl = DEFAULT_TAB_URL,
}: {
  children: React.ReactNode
  closeWindowOnLastTab?: boolean
  compatibilityTabPresentation?: boolean
  initialUrl?: string
}) {
  const { currentProfile, runtime } = useBrowserTabRuntime({
    closeWindowOnLastTab,
    compatibilityTabPresentation,
    initialUrl,
  })
  const chatHostState = React.useSyncExternalStore(
    rendererChatHostStore.subscribe,
    rendererChatHostStore.getSnapshot,
    rendererChatHostStore.getSnapshot,
  )
  const projectsById = chatHostState.projectsById
  const detachProjectFromBrowserTab = rendererChatConversationService.detachProjectFromBrowserTab
  const removeBrowserTab = rendererChatConversationService.removeBrowserTab
  const popoverPreviewTabId = React.useSyncExternalStore(
    rendererTabPreviewStore.subscribe,
    rendererTabPreviewStore.getSnapshot,
    rendererTabPreviewStore.getSnapshot,
  )
  const setPopoverPreviewTabId = rendererTabPreviewStore.set
  const tabSwitcherHighlightedTabId = React.useSyncExternalStore(
    rendererTabContentRuntimeService.subscribeTabSwitcherHighlightedTabId,
    rendererTabContentRuntimeService.getTabSwitcherHighlightedTabId,
    rendererTabContentRuntimeService.getTabSwitcherHighlightedTabId,
  )


  const activeTab = useMemo(
    () =>
      runtime.activeBrowserTab ??
      runtime.browser.tabs.find((tab) => tab.tabId === runtime.activeTabId) ??
      runtime.browser.tabs.find((tab) => tab.active) ??
      null,
    [runtime.activeBrowserTab, runtime.activeTabId, runtime.browser.tabs],
  )
  const activeTabId = runtime.activeTabId ?? activeTab?.tabId ?? null
  const activeBrowserViewContext = useMemo(
    () => browserViewContextFromTabSlots(
      runtime.tabSlots,
      activeTabId,
      runtime.splitLayout.focusedCellId,
    ),
    [activeTabId, runtime.splitLayout.focusedCellId, runtime.tabSlots],
  )
  const activeTabGroup = useMemo(
    () =>
      activeTabId === null
        ? null
        : runtime.tabGroups.find((group) => group.tabIds.includes(activeTabId)) ?? null,
    [activeTabId, runtime.tabGroups],
  )
  const bookmark = useBookmarkState(
    runtime.activeWebContents as Parameters<typeof useBookmarkState>[0],
    activeTab?.url ?? runtime.browser.currentUrl,
    activeTab?.title ?? runtime.browser.title,
  )
  const openChatSplit = rendererChatTabRoutingService.openChatSplit
  const openChatInCurrentTab = rendererChatTabRoutingService.openChatInCurrentTab
  const openChatInNewTab = rendererChatTabRoutingService.openChatInNewTab
  const openOrFocusChatTab = rendererChatTabRoutingService.openOrFocusChatTab
  const setTabTitleOverride = rendererTabProductService.setTabTitleOverride

  const attachProjectToBrowserTabAndGroup =
    rendererProjectCommandService.attachProjectToBrowserTabAndGroup

  const {
    createWorktreeFromProjectGroup,
    createWorktreeFromProjectSection,
    deleteWorktreeFromProjectGroup,
    renameTabGroup,
    worktreeDialogs,
  } = useWorktreeDialogs()

  const detachProjectFromBrowserTabAndGroup = React.useCallback((browserTabId: number) => {
    if (isMainOwnedWindow()) return detachProjectFromBrowserTab(browserTabId)
    // Native/project group membership is already authoritative for this tab.
    // Do not gate ungrouping on the renderer extras projection: that cache can
    // lag the attachment store during rapid attach/add/remove sequences,
    // leaving a detached chat inside the native project group.
    const projectGroup = runtime.tabGroups.find((group) =>
      isProjectFolderTabGroup(group) && group.tabIds.includes(browserTabId)
    ) ?? null
    detachProjectFromBrowserTab(browserTabId)
    if (projectGroup) runtime.ungroupTab(browserTabId)
    return true
  }, [detachProjectFromBrowserTab, runtime])

  const addTab = React.useCallback(async (url?: string) => {
    return runtime.addTab(url)
  }, [runtime])

  const addTabToRight = React.useCallback(async (tabId: number) => {
    return runtime.addTabToRight(tabId)
  }, [runtime])

  const addTabToGroupRight = React.useCallback(async (groupId: string, url?: string) => {
    if (url) {
      const tabId = await runtime.addTabToGroupRight(groupId, url)
      if (tabId !== null) removeBrowserTab(tabId)
      return tabId
    }
    const group = runtime.tabGroups.find((candidate) => candidate.id === groupId)
    if (group?.projectId) {
      const project = projectsById[group.projectId]
      if (project) {
        const workspace = projectToWorkspaceTabDescriptor(project)
        // Grouped chat creation intentionally uses the production cold-create
        // path. Final project metadata is part of native creation, and this
        // callback attaches the matching Radius project record afterward.
        return runtime.addTabToGroupRight(groupId, undefined, {
          tabExtras: {
            projectPath: workspace.rootPath,
            projectLabel: workspace.label,
            persistenceRootPath: workspace.rootPath,
            workspaceKind: workspace.kind,
            workspaceId: workspace.workspaceId,
            sourceProjectPath: workspace.sourceProjectPath,
          },
          onTabCreated: (tabId) => {
            rendererProjectTabBindingService.attach(tabId, workspace)
          },
        })
      }
    }
    const tabId = await runtime.addTabToGroupRight(groupId)
    return tabId
  }, [projectsById, removeBrowserTab, runtime])

  const addTabInActiveGroup = React.useCallback(async () => {
    if (activeTabGroup) {
      return addTabToGroupRight(activeTabGroup.id)
    }
    return addTab()
  }, [activeTabGroup, addTab, addTabToGroupRight])

  const openChatLink = rendererChatLinkNavigationService.openChatLink

  useBrowserShellBenchmarkBridge(runtime, {
    enabled: window.browserShell.isTestBridgeEnabled,
    currentProfileId: currentProfile?.id,
    attachProjectToBrowserTabAndGroup,
    detachProjectFromBrowserTabAndGroup,
    addTabToGroupRightFromUi: addTabToGroupRight,
  })


  // Browser-action shortcuts are dispatched from the main process via
  // `globalShortcut` (see `main/lib/browser-shortcuts.ts`) rather than a
  // renderer keydown listener. The renderer listener was silently broken
  // whenever an embedded <contentview> tab had focus, because compositor-
  // native tabs don't surface keys to the host renderer.
  //
  const switchToAdjacentTab = React.useCallback((direction: -1 | 1) => {
    // The fork owns slot traversal and per-slot focus memory. Its synchronous
    // compact acknowledgement updates the committed active id before another
    // held-key event can arrive, so rapid Cmd+Shift+[/] bursts never wait for
    // React to render between steps.
    runtime.switchToAdjacentTabSlot(direction)
  }, [runtime])

  const switchToNumberedTab = React.useCallback((number: number) => {
    runtime.switchToTabSlot(number === 9 ? 'last' : number - 1)
  }, [runtime])

  useBrowserShortcut('tabs.new', () => {
    const startedAtMs = window.performance.now()
    recordBenchmarkEvent('shortcut.tabs.new.received', {
      activeTabId,
      tabCount: runtime.browser.tabs.length,
    })
    if (runFocusedLocalTerminalShortcut('new-tab')) {
      recordBenchmarkDuration('shortcut.tabs.new.total', startedAtMs, {
        handledBy: 'local-terminal',
      })
      return
    }
    if (rendererTabContentRuntimeService.runFocusedContentTerminalShortcut('new-tab')) {
      recordBenchmarkDuration('shortcut.tabs.new.total', startedAtMs, {
        handledBy: 'content-terminal',
      })
      return
    }
    recordBenchmarkEvent('shortcut.tabs.new.addTabDispatch', {
      activeTabId,
      tabCount: runtime.browser.tabs.length,
    })
    window.queueMicrotask(() => {
      recordBenchmarkDuration('shortcut.tabs.new.microtaskAfterDispatch', startedAtMs, {
        activeTabId,
        tabCount: runtime.browser.tabs.length,
      })
    })
    window.requestAnimationFrame(() => {
      recordBenchmarkDuration('shortcut.tabs.new.nextAnimationFrameAfterDispatch', startedAtMs, {
        activeTabId,
        tabCount: runtime.browser.tabs.length,
      })
    })
    void addTab().then((tabId) => {
      recordBenchmarkDuration('shortcut.tabs.new.total', startedAtMs, {
        handledBy: 'tabs-runtime',
        tabCountAfter: runtime.browser.tabs.length,
        tabId,
      })
    }).catch((error) => {
      recordBenchmarkDuration('shortcut.tabs.new.failed', startedAtMs, {
        error: error instanceof Error ? error.message : String(error),
      })
    })
  })
  useBrowserShortcut('tabs.new-in-active-group', () => {
    if (!activeTabGroup) return
    void addTabInActiveGroup()
  })
  useBrowserShortcut('worktrees.new', () => {
    if (!activeTabGroup) return
    const projectSection = buildSidebarGroupSectionMap({
      groups: runtime.tabGroups,
      projectsById,
    }).get(activeTabGroup.id)
    if (!projectSection) return
    createWorktreeFromProjectSection(projectSection)
  })
  useBrowserShortcut('tabs.close', () => {
    const startedAtMs = window.performance.now()
    recordBenchmarkEvent('shortcut.tabs.close.received', {
      activeTabId,
      tabCount: runtime.browser.tabs.length,
    })
    if (runFocusedLocalTerminalShortcut('close-tab')) {
      recordBenchmarkDuration('shortcut.tabs.close.total', startedAtMs, {
        handledBy: 'local-terminal',
      })
      return
    }
    if (rendererTabContentRuntimeService.runFocusedContentTerminalShortcut('close-tab')) {
      recordBenchmarkDuration('shortcut.tabs.close.total', startedAtMs, {
        handledBy: 'content-terminal',
      })
      return
    }
    if (!activeTab) {
      // Transient quiet-window/restore/tearout states can project a null
      // active tab; closing then would let closeActiveTab's fallbacks pick
      // an arbitrary tab with the pinned guard skipped.
      recordBenchmarkDuration('shortcut.tabs.close.total', startedAtMs, {
        handledBy: 'no-active-tab',
      })
      return
    }
    const pinnedCloseShortcutTarget = resolvePinnedTabCloseShortcutTarget(
      activeTab,
      runtime.browser.tabs,
      runtime.splitLayout,
    )
    if (pinnedCloseShortcutTarget !== undefined) {
      if (pinnedCloseShortcutTarget !== null) {
        void runtime.switchTab(pinnedCloseShortcutTarget)
      }
      recordBenchmarkDuration('shortcut.tabs.close.total', startedAtMs, {
        handledBy: 'pinned-close-target',
        pinnedCloseShortcutTarget,
      })
      return
    }
    void runtime.closeActiveTab().then(() => {
      recordBenchmarkDuration('shortcut.tabs.close.total', startedAtMs, {
        handledBy: 'tabs-runtime',
        tabCountAfter: runtime.browser.tabs.length,
      })
    })
  })
  useBrowserShortcut('tabs.reopen-closed', () => {
    void runtime.restoreLastRecentlyClosedEntry()
  })
  useBrowserShortcut('chat.attach-project', () => {
    if (!activeTab || !isNewtabUrl(activeTab.url)) return
    dispatchNewtabAttachProject({ browserTabId: activeTab.tabId })
  })
  // Cmd+E lands here (globalShortcut) no matter which surface holds key
  // focus. Reuse the same native-guest + DOM-composer operation that tab
  // activation uses instead of maintaining a second shortcut-only path.
  useBrowserShortcut('chat.focus-composer', () => {
    const target = runtime.getWebContentsById(runtime.getActiveTabId())
    if (!target) return
    if (!isNewtabUrl(target.url) && parseChatPageUrl(target.url) === null) {
      window.dispatchEvent(new CustomEvent(OPEN_ACTIVE_SITE_MENU_EVENT))
      return
    }
    runtime.focusActiveTabSurface('chat-composer')
  })
  useBrowserShortcut('tabs.reload', () => {
    runtime.reload()
  })
  useBrowserShortcut('tabs.reload-bypass-cache', () => {
    runtime.reload({ bypassCache: true })
  })
  useBrowserShortcut('tabs.previous', () => {
    switchToAdjacentTab(-1)
  })
  useBrowserShortcut('tabs.next', () => {
    switchToAdjacentTab(1)
  })
  useBrowserShortcut('tabs.select-1', () => switchToNumberedTab(1))
  useBrowserShortcut('tabs.select-2', () => switchToNumberedTab(2))
  useBrowserShortcut('tabs.select-3', () => switchToNumberedTab(3))
  useBrowserShortcut('tabs.select-4', () => switchToNumberedTab(4))
  useBrowserShortcut('tabs.select-5', () => switchToNumberedTab(5))
  useBrowserShortcut('tabs.select-6', () => switchToNumberedTab(6))
  useBrowserShortcut('tabs.select-7', () => switchToNumberedTab(7))
  useBrowserShortcut('tabs.select-8', () => switchToNumberedTab(8))
  useBrowserShortcut('tabs.select-9', () => switchToNumberedTab(9))

  const runPageZoom = React.useCallback((command: PageZoomCommand) => {
    rendererPageZoomCommandService.execute(runtime.activeWebContents, command)
  }, [runtime])

  useBrowserShortcut('page.zoom-reset', () => {
    runPageZoom('reset')
  })
  useBrowserShortcut('page.zoom-in', () => {
    runPageZoom('in')
  })
  useBrowserShortcut('page.zoom-out', () => {
    runPageZoom('out')
  })
  useBrowserShortcut('tabs.split', () => {
    window.dispatchEvent(new CustomEvent(OPEN_ACTIVE_SPLIT_MENU_EVENT))
  })
  useBrowserShortcut('tabs.split-right', () => {
    if (!activeTab) return
    void runtime.splitTabWithUrl(FOCUSED_NEWTAB_URL, 'right', { anchorTabId: activeTab.tabId })
      .catch(error => console.error('[browser-shortcuts] tabs.split-right failed', error))
  })
  useBrowserShortcut('tabs.split-down', () => {
    if (!activeTab) return
    void runtime.splitTabWithNewTab('down', { anchorTabId: activeTab.tabId })
      .catch(error => console.error('[browser-shortcuts] tabs.split-down failed', error))
  })
  useBrowserShortcut('tabs.focus-previous-pane', () => {
    void rendererTabContentRuntimeService.focusAdjacentSplitPane('previous')
      .catch(error => console.error('[browser-shortcuts] tabs.focus-previous-pane failed', error))
  })
  useBrowserShortcut('tabs.focus-next-pane', () => {
    void rendererTabContentRuntimeService.focusAdjacentSplitPane('next')
      .catch(error => console.error('[browser-shortcuts] tabs.focus-next-pane failed', error))
  })
  useBrowserShortcut('tabs.focus-pane-above', () => {
    void rendererTabContentRuntimeService.focusAdjacentSplitPane('up')
      .catch(error => console.error('[browser-shortcuts] tabs.focus-pane-above failed', error))
  })
  useBrowserShortcut('tabs.focus-pane-below', () => {
    void rendererTabContentRuntimeService.focusAdjacentSplitPane('down')
      .catch(error => console.error('[browser-shortcuts] tabs.focus-pane-below failed', error))
  })
  useBrowserShortcut('terminal.split-down', () => {
    void openTerminalSplitDown({
      activeTabId: activeTab?.tabId ?? null,
      tabs: runtime.browser.tabs,
      tabGroups: runtime.tabGroups,
      splitTabWithUrl: runtime.splitTabWithUrl,
    }).catch(error => console.error('[browser-shortcuts] terminal.split-down failed', error))
  })
  useBrowserShortcut('chat.split-with-page', () => {
    void openPageChatSplit({
      activeTabId: activeTab?.tabId ?? null,
      tabs: runtime.browser.tabs,
      tabGroups: runtime.tabGroups,
      splitTabWithUrl: runtime.splitTabWithUrl,
    }).catch(error => console.error('[browser-shortcuts] chat.split-with-page failed', error))
  })
  useBrowserShortcut('address-bar.focus', () => {
    if (!activeTab) return
    rendererOmniboxFocusedSessionService.requestFocus(activeTab.tabId)
  })
  // Temporary verification bindings for the renderer-side reorder primitive.
  // Drag-based reorder will replace these once the in-strip stage lands.
  useBrowserShortcut('tabs.move-left', () => {
    if (!activeTab) return
    const currentIndex = runtime.browser.tabs.findIndex(
      (tab) => tab.tabId === activeTab.tabId,
    )
    if (currentIndex <= 0) return
    runtime.reorderTab(activeTab.tabId, currentIndex - 1)
  })
  useBrowserShortcut('tabs.move-right', () => {
    if (!activeTab) return
    const currentIndex = runtime.browser.tabs.findIndex(
      (tab) => tab.tabId === activeTab.tabId,
    )
    if (currentIndex < 0 || currentIndex >= runtime.browser.tabs.length - 1) return
    runtime.reorderTab(activeTab.tabId, currentIndex + 1)
  })
  // Navigation shortcuts. `nav.stop` is intentionally NOT wired
  // through the registry — see `register: 'never-global'` in
  // contracts.ts. Chromium handles Esc-stops-loading inside the
  // focused contentview natively; the registry entry exists purely so
  // the menu and the Stop button's tooltip can show the accelerator
  // label.
  useBrowserShortcut('nav.back', () => {
    runtime.goBack()
  })
  useBrowserShortcut('nav.forward', () => {
    runtime.goForward()
  })
  useBrowserShortcut('history.open', () => {
    void addTab(CHROME_HISTORY_URL)
  })

  const tabsContextValue = useMemo<TabsContextProps>(() => ({
    workspaceRevision: runtime.workspaceRevision,
    nativeRevision: runtime.nativeRevision,
    nativeLayoutRevision: runtime.nativeLayoutRevision,
    browser: runtime.browser,
    tabs: runtime.browser.tabs,
    tabGroups: runtime.tabGroups,
    tabGroupSections: runtime.tabGroupSections,
    projectsById,
    editingTabGroupId: runtime.editingTabGroupId,
    tabSlots: runtime.tabSlots,
    splitLayout: runtime.splitLayout,
    activeTabId,
    activeCellId: runtime.activeCellId,
    activeTab,
    activeBrowserViewContext,
    activeWebContents: runtime.activeWebContents,
    getWebContentsById: runtime.getWebContentsById,
    getContentViewElement: runtime.getContentViewElement,
    bindContentView: runtime.bindContentView,
    subscribeContentViewChange: runtime.subscribeContentViewChange,
    updateWebContentsObservedState: runtime.updateWebContentsObservedState,
    setTabDisplayMetadata: runtime.setTabDisplayMetadata,
    addTab,
    addTabToRight,
    duplicateTab: runtime.duplicateTab,
    removeTab: runtime.closeTab,
    closeTabs: runtime.closeTabs,
    closeOtherTabs: runtime.closeOtherTabs,
    closeTabsToRight: runtime.closeTabsToRight,
    closeTabsOutsideGroup: runtime.closeTabsOutsideGroup,
    closeTabsToRightOfGroup: runtime.closeTabsToRightOfGroup,
    restoreRecentlyClosedEntry: runtime.restoreRecentlyClosedEntry,
    restoreLastRecentlyClosedEntry: runtime.restoreLastRecentlyClosedEntry,
    hasRecentlyClosedEntry: runtime.hasRecentlyClosedEntry,
    getRecentlyClosedEntryType: runtime.getRecentlyClosedEntryType,
    reorderTab: runtime.reorderTab,
    reorderTabBlock: runtime.reorderTabBlock,
    reorderTabEntryBlock: runtime.reorderTabEntryBlock,
    reorderTabGroup: runtime.reorderTabGroup,
    moveTabToSidebarSlot: runtime.moveTabToSidebarSlot,
    setActiveTab: runtime.switchTab,
    splitTabWithTab: runtime.splitTabWithTab,
    splitTabWithNewTab: runtime.splitTabWithNewTab,
    splitTabWithUrl: runtime.splitTabWithUrl,
    openChatLink,
    moveSplitTab: runtime.moveSplitTab,
    separateTabFromSplit: runtime.separateTabFromSplit,
    openChatSplit,
    openChatInCurrentTab,
    openChatInNewTab,
    openOrFocusChatTab,
    focusSplitCell: runtime.focusSplitCell,
    closeSplitCell: runtime.closeSplitCell,
    setSplitSizes: runtime.setSplitSizes,
    createGroupWithTab: runtime.createGroupWithTab,
    addTabToGroup: runtime.addTabToGroup,
    addTabToGroupRight,
    attachProjectToBrowserTabAndGroup,
    detachProjectFromBrowserTabAndGroup,
    createWorktreeFromProjectGroup,
    createWorktreeFromProjectSection,
    deleteWorktreeFromProjectGroup,
    setTabTitleOverride,
    renameTabGroup,
    toggleTabGroupCollapsed: runtime.toggleTabGroupCollapsed,
    setTabGroupPinned: runtime.setTabGroupPinned,
    ungroupTab: runtime.ungroupTab,
    ungroupTabGroup: runtime.ungroupTabGroup,
    setTabPinned: runtime.setTabPinned,
    setTabMuted: runtime.setTabMuted,
    deleteTabGroup: runtime.deleteTabGroup,
    setEditingTabGroupId: runtime.setEditingTabGroupId,
    beginTabTearOutPreview: runtime.beginTabTearOutPreview,
    beginTabGroupTearOutPreview: runtime.beginTabGroupTearOutPreview,
    beginTabTearOutLift: runtime.beginTabTearOutLift,
    returnTabTearOutToDockedReplica: runtime.returnTabTearOutToDockedReplica,
    cancelTabTearOutPreview: runtime.cancelTabTearOutPreview,
    commitTabTearOut: runtime.commitTabTearOut,
    commitTabGroupTearOut: runtime.commitTabGroupTearOut,
    loadAddress: runtime.loadAddress,
    reload: runtime.reload,
    goBack: runtime.goBack,
    goForward: runtime.goForward,
    toggleDevTools: runtime.toggleDevTools,
    openPrintPreview: runtime.openPrintPreview,
    stopTabMediaCapture: runtime.stopTabMediaCapture,
    updateTabTearOutPreview: runtime.updateTabTearOutPreview,
    copyCurrentUrl: runtime.copyCurrentUrl,
    clearSiteCookies: runtime.clearSiteCookies,
    clearSiteCache: runtime.clearSiteCache,
    getAdsBlocked: runtime.getAdsBlocked,
    setAdsBlocked: runtime.setAdsBlocked,
    getAutoPipEnabled: runtime.getAutoPipEnabled,
    setAutoPipEnabled: runtime.setAutoPipEnabled,
    openAdvancedSettings: runtime.openAdvancedSettings,
    runFocusedTerminalShortcut: rendererTabContentRuntimeService.runFocusedContentTerminalShortcut,
    bookmark,
    popoverPreviewTabId,
    setPopoverPreviewTabId,
    tabSwitcherHighlightedTabId,
  }), [
    activeBrowserViewContext,
    activeTab,
    activeTabId,
    addTab,
    addTabToRight,
    bookmark,
    openChatInCurrentTab,
    openChatInNewTab,
    openChatLink,
    openChatSplit,
    openOrFocusChatTab,
    popoverPreviewTabId,
    projectsById,
    setPopoverPreviewTabId,
    tabSwitcherHighlightedTabId,
    runtime.activeCellId,
    runtime.activeWebContents,
    addTabToGroupRight,
    attachProjectToBrowserTabAndGroup,
    createWorktreeFromProjectGroup,
    createWorktreeFromProjectSection,
    deleteWorktreeFromProjectGroup,
    detachProjectFromBrowserTabAndGroup,
    setTabTitleOverride,
    runtime.addTabToGroup,
    runtime.beginTabGroupTearOutPreview,
    runtime.beginTabTearOutLift,
    runtime.beginTabTearOutPreview,
    runtime.bindContentView,
    runtime.browser,
    runtime.cancelTabTearOutPreview,
    runtime.clearSiteCache,
    runtime.clearSiteCookies,
    runtime.closeOtherTabs,
    runtime.closeSplitCell,
    runtime.closeTab,
    runtime.closeTabs,
    runtime.closeTabsOutsideGroup,
    runtime.closeTabsToRight,
    runtime.closeTabsToRightOfGroup,
    runtime.commitTabGroupTearOut,
    runtime.commitTabTearOut,
    runtime.copyCurrentUrl,
    runtime.createGroupWithTab,
    runtime.deleteTabGroup,
    runtime.duplicateTab,
    runtime.editingTabGroupId,
    runtime.focusSplitCell,
    runtime.getAdsBlocked,
    runtime.getAutoPipEnabled,
    runtime.getContentViewElement,
    runtime.getRecentlyClosedEntryType,
    runtime.getWebContentsById,
    runtime.goBack,
    runtime.goForward,
    runtime.hasRecentlyClosedEntry,
    runtime.loadAddress,
    runtime.moveTabToSidebarSlot,
    runtime.moveSplitTab,
    runtime.nativeLayoutRevision,
    runtime.nativeRevision,
    runtime.openAdvancedSettings,
    runtime.openPrintPreview,
    runtime.reload,
    renameTabGroup,
    runtime.reorderTab,
    runtime.reorderTabBlock,
    runtime.reorderTabEntryBlock,
    runtime.reorderTabGroup,
    runtime.restoreLastRecentlyClosedEntry,
    runtime.restoreRecentlyClosedEntry,
    runtime.returnTabTearOutToDockedReplica,
    runtime.setAdsBlocked,
    runtime.setAutoPipEnabled,
    runtime.setEditingTabGroupId,
    runtime.setSplitSizes,
    runtime.setTabDisplayMetadata,
    runtime.setTabGroupPinned,
    runtime.setTabMuted,
    runtime.setTabPinned,
    runtime.splitLayout,
    runtime.separateTabFromSplit,
    runtime.splitTabWithNewTab,
    runtime.splitTabWithTab,
    runtime.splitTabWithUrl,
    runtime.stopTabMediaCapture,
    runtime.subscribeContentViewChange,
    runtime.switchTab,
    runtime.tabGroups,
    runtime.tabGroupSections,
    runtime.tabSlots,
    runtime.toggleDevTools,
    runtime.toggleTabGroupCollapsed,
    runtime.ungroupTab,
    runtime.ungroupTabGroup,
    runtime.updateTabTearOutPreview,
    runtime.updateWebContentsObservedState,
    runtime.workspaceRevision,
  ])

  const tabsFrameActionRef = React.useRef<TabsFrameActionContextProps | null>(null)
  tabsFrameActionRef.current = {
    getWebContentsById: runtime.getWebContentsById,
    getContentViewElement: runtime.getContentViewElement,
    subscribeContentViewChange: runtime.subscribeContentViewChange,
    bindContentView: runtime.bindContentView,
    setActiveTab: runtime.switchTab,
    setPopoverPreviewTabId,
    focusSplitCell: runtime.focusSplitCell,
    closeSplitCell: runtime.closeSplitCell,
    splitTabWithTab: runtime.splitTabWithTab,
    splitTabWithNewTab: runtime.splitTabWithNewTab,
    splitTabWithUrl: runtime.splitTabWithUrl,
    openChatLink,
    moveSplitTab: runtime.moveSplitTab,
    separateTabFromSplit: runtime.separateTabFromSplit,
    setSplitSizes: runtime.setSplitSizes,
    openChatSplit,
    loadAddress: runtime.loadAddress,
    reload: runtime.reload,
    goBack: runtime.goBack,
    goForward: runtime.goForward,
    toggleDevTools: runtime.toggleDevTools,
    copyCurrentUrl: runtime.copyCurrentUrl,
    clearSiteCookies: runtime.clearSiteCookies,
    clearSiteCache: runtime.clearSiteCache,
    getAdsBlocked: runtime.getAdsBlocked,
    setAdsBlocked: runtime.setAdsBlocked,
    getAutoPipEnabled: runtime.getAutoPipEnabled,
    setAutoPipEnabled: runtime.setAutoPipEnabled,
    openAdvancedSettings: runtime.openAdvancedSettings,
  }
  const tabsFrameActions = useMemo<TabsFrameActionContextProps>(() => {
    const currentActions = () => {
      const actions = tabsFrameActionRef.current
      if (!actions) {
        throw new Error('Tabs frame actions are not initialized')
      }
      return actions
    }

    return {
      getWebContentsById: (...args) => currentActions().getWebContentsById(...args),
      getContentViewElement: (...args) => currentActions().getContentViewElement(...args),
      subscribeContentViewChange: (...args) => currentActions().subscribeContentViewChange(...args),
      bindContentView: (...args) => currentActions().bindContentView(...args),
      setActiveTab: (...args) => currentActions().setActiveTab(...args),
      setPopoverPreviewTabId: (...args) => currentActions().setPopoverPreviewTabId(...args),
      focusSplitCell: (...args) => currentActions().focusSplitCell(...args),
      closeSplitCell: (...args) => currentActions().closeSplitCell(...args),
      splitTabWithTab: (...args) => currentActions().splitTabWithTab(...args),
      splitTabWithNewTab: (...args) => currentActions().splitTabWithNewTab(...args),
      splitTabWithUrl: (...args) => currentActions().splitTabWithUrl(...args),
      openChatLink: (...args) => currentActions().openChatLink(...args),
      moveSplitTab: (...args) => currentActions().moveSplitTab(...args),
      separateTabFromSplit: (...args) => currentActions().separateTabFromSplit(...args),
      setSplitSizes: (...args) => currentActions().setSplitSizes(...args),
      openChatSplit: (...args) => currentActions().openChatSplit(...args),
      loadAddress: (...args) => currentActions().loadAddress(...args),
      reload: (...args) => currentActions().reload(...args),
      goBack: (...args) => currentActions().goBack(...args),
      goForward: (...args) => currentActions().goForward(...args),
      toggleDevTools: (...args) => currentActions().toggleDevTools(...args),
      copyCurrentUrl: (...args) => currentActions().copyCurrentUrl(...args),
      clearSiteCookies: (...args) => currentActions().clearSiteCookies(...args),
      clearSiteCache: (...args) => currentActions().clearSiteCache(...args),
      getAdsBlocked: (...args) => currentActions().getAdsBlocked(...args),
      setAdsBlocked: (...args) => currentActions().setAdsBlocked(...args),
      getAutoPipEnabled: (...args) => currentActions().getAutoPipEnabled(...args),
      setAutoPipEnabled: (...args) => currentActions().setAutoPipEnabled(...args),
      openAdvancedSettings: (...args) => currentActions().openAdvancedSettings(...args),
    }
  }, [])
  const stableTabSlots = useStableTabsBarTabSlots(runtime.tabSlots)
  const tabsBarTabs = useStableTabsBarTabs(runtime.browser.tabs)

  // The browser frame renders only the active slot (including its visible
  // split leaves). Background tab membership belongs to sidebar/session
  // projections and must not invalidate the active content tree.
  const activeFrameSlot = (
    activeTabId === null
      ? null
      : runtime.tabSlots.find((slot) =>
          slot.leaves.some((leaf) => leaf.tabId === activeTabId),
        )
  ) ?? runtime.tabSlots.find((slot) => slot.active) ?? runtime.tabSlots[0] ?? null
  const tabsFrameTabSlots = useStableTabsBarTabSlots(
    activeFrameSlot ? [activeFrameSlot] : [],
  )
  const tabsFrameTabIds = useMemo(
    () => new Set(tabsFrameTabSlots.flatMap((slot) => slot.leaves.map((leaf) => leaf.tabId))),
    [tabsFrameTabSlots],
  )
  const tabsFrameTabs = useStableTabsBarTabs(
    runtime.browser.tabs.filter((tab) => tabsFrameTabIds.has(tab.tabId)),
  )
  const tabsFrameBrowser = useMemo<BrowserState>(() => ({
    ready: runtime.browser.ready,
    loading: runtime.browser.loading,
    loadProgress: runtime.browser.loadProgress,
    canGoBack: runtime.browser.canGoBack,
    canGoForward: runtime.browser.canGoForward,
    devToolsOpened: runtime.browser.devToolsOpened,
    currentUrl: runtime.browser.currentUrl,
    title: runtime.browser.title,
    tabs: tabsFrameTabs,
  }), [
    runtime.browser.canGoBack,
    runtime.browser.canGoForward,
    runtime.browser.currentUrl,
    runtime.browser.devToolsOpened,
    runtime.browser.loading,
    runtime.browser.loadProgress,
    runtime.browser.ready,
    runtime.browser.title,
    tabsFrameTabs,
  ])

  const tabsFrameContextValue = useMemo<TabsFrameContextProps>(() => ({
    browser: tabsFrameBrowser,
    tabs: tabsFrameTabs,
    activeTabId,
    activeCellId: runtime.activeCellId,
    tabSlots: tabsFrameTabSlots,
    getWebContentsById: tabsFrameActions.getWebContentsById,
    getContentViewElement: tabsFrameActions.getContentViewElement,
    subscribeContentViewChange: tabsFrameActions.subscribeContentViewChange,
    bindContentView: tabsFrameActions.bindContentView,
    setActiveTab: tabsFrameActions.setActiveTab,
    setPopoverPreviewTabId: tabsFrameActions.setPopoverPreviewTabId,
    focusSplitCell: tabsFrameActions.focusSplitCell,
    closeSplitCell: tabsFrameActions.closeSplitCell,
    splitTabWithTab: tabsFrameActions.splitTabWithTab,
    splitTabWithNewTab: tabsFrameActions.splitTabWithNewTab,
    splitTabWithUrl: tabsFrameActions.splitTabWithUrl,
    moveSplitTab: tabsFrameActions.moveSplitTab,
    separateTabFromSplit: tabsFrameActions.separateTabFromSplit,
    setSplitSizes: tabsFrameActions.setSplitSizes,
    openChatSplit: tabsFrameActions.openChatSplit,
  }), [
    activeTabId,
    runtime.activeCellId,
    tabsFrameBrowser,
    tabsFrameTabs,
    tabsFrameTabSlots,
    tabsFrameActions,
  ])

  const tabsBarActionRef = React.useRef<TabsBarContextActionProps | null>(null)
  tabsBarActionRef.current = {
    getWebContentsById: runtime.getWebContentsById,
    addTab,
    addTabToRight,
    addTabToGroupRight,
    attachProjectToBrowserTabAndGroup,
    beginTabGroupTearOutPreview: runtime.beginTabGroupTearOutPreview,
    beginTabTearOutLift: runtime.beginTabTearOutLift,
    beginTabTearOutPreview: runtime.beginTabTearOutPreview,
    cancelTabTearOutPreview: runtime.cancelTabTearOutPreview,
    commitTabTearOut: runtime.commitTabTearOut,
    reorderTab: runtime.reorderTab,
    reorderTabBlock: runtime.reorderTabBlock,
    reorderTabEntryBlock: runtime.reorderTabEntryBlock,
    reorderTabGroup: runtime.reorderTabGroup,
    moveTabToSidebarSlot: runtime.moveTabToSidebarSlot,
    returnTabTearOutToDockedReplica: runtime.returnTabTearOutToDockedReplica,
    setActiveTab: runtime.switchTab,
    setTabPinned: runtime.setTabPinned,
    splitTabWithTab: runtime.splitTabWithTab,
    splitTabWithNewTab: runtime.splitTabWithNewTab,
    splitTabWithUrl: runtime.splitTabWithUrl,
    moveSplitTab: runtime.moveSplitTab,
    separateTabFromSplit: runtime.separateTabFromSplit,
    focusSplitCell: runtime.focusSplitCell,
    removeTab: runtime.closeTab,
    closeTabs: runtime.closeTabs,
    commitTabGroupTearOut: runtime.commitTabGroupTearOut,
    closeOtherTabs: runtime.closeOtherTabs,
    closeTabsOutsideGroup: runtime.closeTabsOutsideGroup,
    closeTabsToRight: runtime.closeTabsToRight,
    closeTabsToRightOfGroup: runtime.closeTabsToRightOfGroup,
    createGroupWithTab: runtime.createGroupWithTab,
    addTabToGroup: runtime.addTabToGroup,
    createWorktreeFromProjectGroup,
    createWorktreeFromProjectSection,
    deleteWorktreeFromProjectGroup,
    setTabTitleOverride,
    duplicateTab: runtime.duplicateTab,
    renameTabGroup,
    reload: runtime.reload,
    restoreLastRecentlyClosedEntry: runtime.restoreLastRecentlyClosedEntry,
    restoreRecentlyClosedEntry: runtime.restoreRecentlyClosedEntry,
    hasRecentlyClosedEntry: runtime.hasRecentlyClosedEntry,
    toggleTabGroupCollapsed: runtime.toggleTabGroupCollapsed,
    setTabGroupPinned: runtime.setTabGroupPinned,
    setTabMuted: runtime.setTabMuted,
    ungroupTab: runtime.ungroupTab,
    ungroupTabGroup: runtime.ungroupTabGroup,
    stopTabMediaCapture: runtime.stopTabMediaCapture,
    deleteTabGroup: runtime.deleteTabGroup,
    setEditingTabGroupId: runtime.setEditingTabGroupId,
    updateTabTearOutPreview: runtime.updateTabTearOutPreview,
    setPopoverPreviewTabId,
  }
  const tabsBarActions = useMemo<TabsBarContextActionProps>(() => {
    const currentActions = () => {
      const actions = tabsBarActionRef.current
      if (!actions) {
        throw new Error('TabsBar actions are not initialized')
      }
      return actions
    }

    return {
      getWebContentsById: (...args) => currentActions().getWebContentsById(...args),
      addTab: (...args) => currentActions().addTab(...args),
      addTabToRight: (...args) => currentActions().addTabToRight(...args),
      addTabToGroupRight: (...args) => currentActions().addTabToGroupRight(...args),
      attachProjectToBrowserTabAndGroup: (...args) =>
        currentActions().attachProjectToBrowserTabAndGroup(...args),
      beginTabGroupTearOutPreview: (...args) => currentActions().beginTabGroupTearOutPreview(...args),
      beginTabTearOutLift: (...args) => currentActions().beginTabTearOutLift(...args),
      beginTabTearOutPreview: (...args) => currentActions().beginTabTearOutPreview(...args),
      cancelTabTearOutPreview: (...args) => currentActions().cancelTabTearOutPreview(...args),
      commitTabTearOut: (...args) => currentActions().commitTabTearOut(...args),
      reorderTab: (...args) => currentActions().reorderTab(...args),
      reorderTabBlock: (...args) => currentActions().reorderTabBlock(...args),
      reorderTabEntryBlock: (...args) => currentActions().reorderTabEntryBlock(...args),
      reorderTabGroup: (...args) => currentActions().reorderTabGroup(...args),
      moveTabToSidebarSlot: (...args) => currentActions().moveTabToSidebarSlot(...args),
      returnTabTearOutToDockedReplica: (...args) => currentActions().returnTabTearOutToDockedReplica(...args),
      setActiveTab: (...args) => currentActions().setActiveTab(...args),
      setTabPinned: (...args) => currentActions().setTabPinned(...args),
      splitTabWithTab: (...args) => currentActions().splitTabWithTab(...args),
      splitTabWithNewTab: (...args) => currentActions().splitTabWithNewTab(...args),
      moveSplitTab: (...args) => currentActions().moveSplitTab(...args),
      separateTabFromSplit: (...args) => currentActions().separateTabFromSplit(...args),
      focusSplitCell: (...args) => currentActions().focusSplitCell(...args),
      removeTab: (...args) => currentActions().removeTab(...args),
      closeTabs: (...args) => currentActions().closeTabs(...args),
      commitTabGroupTearOut: (...args) => currentActions().commitTabGroupTearOut(...args),
      closeOtherTabs: (...args) => currentActions().closeOtherTabs(...args),
      closeTabsOutsideGroup: (...args) => currentActions().closeTabsOutsideGroup(...args),
      closeTabsToRight: (...args) => currentActions().closeTabsToRight(...args),
      closeTabsToRightOfGroup: (...args) => currentActions().closeTabsToRightOfGroup(...args),
      createGroupWithTab: (...args) => currentActions().createGroupWithTab(...args),
      addTabToGroup: (...args) => currentActions().addTabToGroup(...args),
      duplicateTab: (...args) => currentActions().duplicateTab(...args),
      createWorktreeFromProjectGroup: (...args) => currentActions().createWorktreeFromProjectGroup(...args),
      createWorktreeFromProjectSection: (...args) => currentActions().createWorktreeFromProjectSection(...args),
      deleteWorktreeFromProjectGroup: (...args) => currentActions().deleteWorktreeFromProjectGroup(...args),
      setTabTitleOverride: (...args) => currentActions().setTabTitleOverride(...args),
      renameTabGroup: (...args) => currentActions().renameTabGroup(...args),
      reload: (...args) => currentActions().reload(...args),
      restoreLastRecentlyClosedEntry: (...args) => currentActions().restoreLastRecentlyClosedEntry(...args),
      restoreRecentlyClosedEntry: (...args) => currentActions().restoreRecentlyClosedEntry(...args),
      hasRecentlyClosedEntry: (...args) => currentActions().hasRecentlyClosedEntry(...args),
      toggleTabGroupCollapsed: (...args) => currentActions().toggleTabGroupCollapsed(...args),
      setTabGroupPinned: (...args) => currentActions().setTabGroupPinned(...args),
      setTabMuted: (...args) => currentActions().setTabMuted(...args),
      ungroupTab: (...args) => currentActions().ungroupTab(...args),
      ungroupTabGroup: (...args) => currentActions().ungroupTabGroup(...args),
      stopTabMediaCapture: (...args) => currentActions().stopTabMediaCapture(...args),
      deleteTabGroup: (...args) => currentActions().deleteTabGroup(...args),
      setEditingTabGroupId: (...args) => currentActions().setEditingTabGroupId(...args),
      updateTabTearOutPreview: (...args) => currentActions().updateTabTearOutPreview(...args),
      setPopoverPreviewTabId: (...args) => currentActions().setPopoverPreviewTabId(...args),
    }
  }, [])

  // The workspace model publishes one coherent generation. Sidebar chrome
  // consumes it directly; delaying structure or selection here would create a
  // second presentation authority and can strand rows behind a quiet window.
  const tabsBarState = useMemo<TabsBarContextStateProps>(() => ({
    tabs: tabsBarTabs,
    tabGroups: runtime.tabGroups,
    tabGroupSections: runtime.tabGroupSections,
    projectsById,
    editingTabGroupId: runtime.editingTabGroupId,
    tabSlots: stableTabSlots,
    activeTabId,
    activeCellId: runtime.activeCellId,
    popoverPreviewTabId,
    tabSwitcherHighlightedTabId,
  }), [
    activeTabId,
    popoverPreviewTabId,
    projectsById,
    runtime.activeCellId,
    runtime.editingTabGroupId,
    runtime.tabGroupSections,
    runtime.tabGroups,
    tabSwitcherHighlightedTabId,
    tabsBarTabs,
    stableTabSlots,
  ])
  const tabsBarContextValue = useMemo<TabsBarContextProps>(() => ({
    ...tabsBarState,
    ...tabsBarActions,
  }), [tabsBarActions, tabsBarState])

  return (
    <TabsContext.Provider value={tabsContextValue}>
      <TabsFrameActionContext.Provider value={tabsFrameActions}>
        <ActiveBrowserViewContext.Provider value={activeBrowserViewContext}>
          <TabsFrameContext.Provider value={tabsFrameContextValue}>
            <TabsBarContext.Provider value={tabsBarContextValue}>
              {children}
              {worktreeDialogs}
            </TabsBarContext.Provider>
          </TabsFrameContext.Provider>
        </ActiveBrowserViewContext.Provider>
      </TabsFrameActionContext.Provider>
    </TabsContext.Provider>
  )
}
