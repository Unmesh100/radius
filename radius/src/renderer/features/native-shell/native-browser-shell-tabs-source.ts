import type {
  BrowserTab,
  BrowserTabSelectionOptions,
  MoveTabToSidebarSlotOptions,
  MoveTabToSidebarSlotResult,
} from '@renderer/features/tabs/runtime/browser-tab-model'
import type { BrowserTabDisplayMetadata } from '@renderer/features/tabs/lib/browser-tab-display-metadata'
import { isChatAppFavicon } from '@shared/tabs/chat-app-favicon'
import { getBrowserTabFaviconsForUrl, usesChatTabFavicon } from '@renderer/features/tabs/lib/chat-page-favicon'
import { tabTitleOverrideFromMetadata } from '@renderer/features/tabs/lib/tab-title-override-metadata'
import type {
  ReorderTabGroupOptions,
  TabGroup,
  TabGroupMembershipTarget,
} from '@renderer/features/tabs/groups/tab-groups'
import { tabSlotViews, type TabSlotsState, type TabSlotView } from '@renderer/features/tabs/lib/tab-slots'
import type {
  TabManager,
  TabManagerSnapshot,
  WebContentsHandle,
  WebContentsObservedState,
} from '@renderer/features/tabs/runtime/tab-manager'
import type { BrowserShellTabExtras } from '@renderer/features/tabs/state/tab-extras-store'
import type {
  TabWorkspaceModel,
  WorkspaceSnapshot,
} from '@renderer/features/tabs/workspace/tab-workspace-model'
import type { SplitPaneFocusDirection } from '@shared/tabs/split-pane-layout'
import type {
  RendererSeparateTabOptions,
  RendererSplitRevisionOptions,
  RendererSplitTabWithNewTabOptions,
  RendererSplitTabWithTabOptions,
  RendererSplitTabWithUrlOptions,
} from '@renderer/features/tabs/runtime/renderer-tab-split-service'
import { toUserFacingInternalPageUrl } from '@shared/internal-pages/urls'
import type {
  BeginTearOutPreviewResponse,
  ScreenPoint,
  ScreenRect,
  TabsOrientation,
} from '@shared/tabs/tab-tearout'

export interface NativeBrowserShellTabsSourceSnapshot {
  workspaceRevision: number
  nativeRevision: number
  nativeLayoutRevision: number
  tabs: readonly BrowserTab[]
  tabGroups: readonly TabGroup[]
  tabGroupSections: readonly TabGroup[]
  tabSlots: readonly TabSlotView[]
  splitLayout: TabSlotsState
  activeTabId: number | null
  ready: boolean
  loadAddress: (
    value: string,
    options?: { tabId?: number | null; navigationMode?: 'push' | 'replace' },
  ) => Promise<string | null>
  replaceAddressInPlace: (
    value: string,
    options?: { tabId?: number | null; chatId?: string | null },
  ) => Promise<string | null>
  copyCurrentUrl: () => Promise<void>
  clearSiteCookies: (options?: { tabId?: number | null }) => Promise<void>
  clearSiteCache: (options?: { tabId?: number | null }) => Promise<void>
  getAdsBlocked: (options?: { tabId?: number | null }) => Promise<boolean>
  setAdsBlocked: (blocked: boolean, options?: { tabId?: number | null }) => Promise<void>
  getAutoPipEnabled: (options?: { tabId?: number | null }) => Promise<boolean>
  setAutoPipEnabled: (enabled: boolean, options?: { tabId?: number | null }) => Promise<void>
  toggleDevTools?: (options?: { tabId?: number | null }) => void
  openAdvancedSettings: (options?: { tabId?: number | null }) => void
  addTab: (url?: string, active?: boolean) => Promise<number | null>
  addTabToGroup: (
    tabId: number,
    groupId: string,
    tabIndex?: number,
    options?: { pinned?: boolean },
  ) => void | Promise<void | boolean>
  addTabToGroupRight: (
    groupId: string,
    url?: string,
    options?: {
      onTabCreated?: (tabId: number) => void
      tabExtras?: BrowserShellTabExtras
    },
  ) => Promise<number | null>
  addTabToRight: (tabId: number) => Promise<number | null>
  beginTabTearOutPreview: (
    tabId: number,
    pointer: ScreenPoint,
    tabRect: ScreenRect,
    options?: {
      alphaOverride?: number
      debugRunId?: string
      initialPhase?: 'reordering' | 'lifting'
      nativeDragOperationId?: string
      tabSnapshotDataUrl?: string
      orientation?: TabsOrientation
    },
  ) => Promise<BeginTearOutPreviewResponse | null>
  cancelTabTearOutPreview: (
    previewSessionId: string,
    options?: { mode?: 'cancel' | 'discard' },
  ) => Promise<void>
  commitTabTearOut: (previewSessionId: string, tabId: number) => Promise<void>
  updateTabTearOutPreview: (
    previewSessionId: string,
    pointer: ScreenPoint,
    options?: {
      alphaOverride?: number
      phase?: 'reordering' | 'lifting'
      tabRect?: ScreenRect
      tabSnapshotDataUrl?: string
    },
  ) => Promise<void>
  duplicateTab: (tabId: number) => Promise<number | null>
  removeTab: (tabId: number) => Promise<ElectronWebContentsCloseResult>
  closeTabs: (
    tabIds: readonly number[],
    options?: { causeLabel?: string; expectedRevision?: number; nextActiveTabId?: number },
  ) => Promise<BrowserShellElectronWebContentsCloseTabsResult | null>
  closeOtherTabs: (tabId: number) => Promise<void>
  closeTabsOutsideGroup: (groupId: string) => Promise<void>
  closeTabsToRight: (tabId: number) => Promise<void>
  closeTabsToRightOfGroup: (groupId: string) => Promise<void>
  restoreLastRecentlyClosedEntry: () => Promise<boolean>
  restoreRecentlyClosedEntry: (
    target?: { id: string; type?: 'tab' | 'tabGroup' | 'window' },
  ) => Promise<boolean>
  reorderTabEntryBlock: (tabId: number, targetEntryIndex: number) => void
  reorderTabGroup: (
    groupId: string,
    newIndex: number,
    options?: ReorderTabGroupOptions,
  ) => void
  moveTabToSidebarSlot: (
    tabIds: readonly number[],
    newIndex: number,
    targetGroup: TabGroupMembershipTarget,
    options?: MoveTabToSidebarSlotOptions,
  ) => Promise<MoveTabToSidebarSlotResult | null>
  setActiveTab: (tabId: number, options?: BrowserTabSelectionOptions) => Promise<void>
  focusSplitCell: (cellId: string) => Promise<void>
  focusAdjacentSplitPane: (direction: SplitPaneFocusDirection) => Promise<void>
  closeSplitCell: (cellId: string) => Promise<ElectronWebContentsCloseResult>
  setSplitSizes: (splitId: string, sizes: readonly number[]) => ReturnType<
    TabWorkspaceModel['setSplitSizes']
  >
  splitTabWithTab: (
    tabId: number,
    direction?: 'left' | 'right',
    options?: RendererSplitTabWithTabOptions,
  ) => Promise<void>
  splitTabWithNewTab: (
    direction?: 'left' | 'right' | 'up' | 'down',
    options?: RendererSplitTabWithNewTabOptions,
  ) => Promise<number | null>
  splitTabWithUrl: (
    url: string,
    direction?: 'left' | 'right' | 'up' | 'down',
    options?: RendererSplitTabWithUrlOptions,
  ) => Promise<number | null>
  separateTabFromSplit: (tabId: number, options?: RendererSeparateTabOptions) => Promise<void>
  moveSplitTab: (
    tabId: number,
    direction: 'left' | 'right',
    options?: RendererSplitRevisionOptions,
  ) => Promise<void>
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
  setTabTitleOverride: (tabId: number, title: string | null | undefined) => boolean | Promise<boolean>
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
  stopTabMediaCapture: (options?: { tabId?: number | null }) => boolean
  deleteTabGroup: (groupId: string) => void
  getWebContentsById: (tabId: number | null | undefined) => WebContentsHandle | null
  goBack: (options?: { tabId?: number | null }) => void
  goForward: (options?: { tabId?: number | null }) => void
  reload: (options?: { bypassCache?: boolean; tabId?: number | null }) => void
}

export interface NativeBrowserShellTabsAuthority {
  displayMetadata?: {
    getSnapshot: () => Readonly<Record<number, BrowserTabDisplayMetadata | undefined>>
    subscribe: (listener: () => void) => () => void
  }
  tabManager: Pick<TabManager, 'getSnapshot' | 'subscribe'>
  workspaceModel: Pick<TabWorkspaceModel, 'getSnapshot' | 'subscribe'>
}

const NATIVE_BROWSER_SHELL_TAB_STATE_KEYS = [
  'workspaceRevision',
  'nativeRevision',
  'nativeLayoutRevision',
  'tabs',
  'tabGroups',
  'tabGroupSections',
  'tabSlots',
  'splitLayout',
  'activeTabId',
  'ready',
] as const satisfies readonly (keyof NativeBrowserShellTabsSourceSnapshot)[]

const NATIVE_BROWSER_SHELL_TAB_COMMAND_KEYS = [
  'addTab',
  'addTabToGroup',
  'addTabToGroupRight',
  'addTabToRight',
  'beginTabTearOutPreview',
  'cancelTabTearOutPreview',
  'commitTabTearOut',
  'duplicateTab',
  'removeTab',
  'closeTabs',
  'closeOtherTabs',
  'closeTabsOutsideGroup',
  'closeTabsToRight',
  'closeTabsToRightOfGroup',
  'restoreLastRecentlyClosedEntry',
  'restoreRecentlyClosedEntry',
  'reorderTabEntryBlock',
  'reorderTabGroup',
  'moveTabToSidebarSlot',
  'setActiveTab',
  'focusSplitCell',
  'focusAdjacentSplitPane',
  'closeSplitCell',
  'setSplitSizes',
  'splitTabWithTab',
  'splitTabWithNewTab',
  'splitTabWithUrl',
  'separateTabFromSplit',
  'moveSplitTab',
  'createGroupWithTab',
  'setTabTitleOverride',
  'toggleTabGroupCollapsed',
  'updateTabTearOutPreview',
  'setTabGroupPinned',
  'ungroupTab',
  'ungroupTabGroup',
  'setTabPinned',
  'setTabMuted',
  'stopTabMediaCapture',
  'deleteTabGroup',
  'getWebContentsById',
  'goBack',
  'goForward',
  'reload',
  'loadAddress',
  'replaceAddressInPlace',
  'copyCurrentUrl',
  'clearSiteCookies',
  'clearSiteCache',
  'getAdsBlocked',
  'setAdsBlocked',
  'getAutoPipEnabled',
  'setAutoPipEnabled',
  'toggleDevTools',
  'openAdvancedSettings',
] as const satisfies readonly (keyof NativeBrowserShellTabsSourceSnapshot)[]

type NativeBrowserShellTabStateKey =
  (typeof NATIVE_BROWSER_SHELL_TAB_STATE_KEYS)[number]
type NativeBrowserShellTabCommandKey =
  (typeof NATIVE_BROWSER_SHELL_TAB_COMMAND_KEYS)[number]

export type NativeBrowserShellTabsSourceCommands = Pick<
  NativeBrowserShellTabsSourceSnapshot,
  NativeBrowserShellTabCommandKey
>

function projectNativeBrowserShellTabsSource(
  value: NativeBrowserShellTabsSourceSnapshot,
  commands: NativeBrowserShellTabsSourceCommands,
): NativeBrowserShellTabsSourceSnapshot {
  const projected = { ...commands } as NativeBrowserShellTabsSourceSnapshot
  const mutable = projected as Record<NativeBrowserShellTabStateKey, unknown>
  for (const key of NATIVE_BROWSER_SHELL_TAB_STATE_KEYS) {
    mutable[key] = value[key]
  }
  return projected
}

function projectNativeBrowserShellTabsCommands(
  value: NativeBrowserShellTabsSourceSnapshot,
): NativeBrowserShellTabsSourceCommands {
  const commands = {} as NativeBrowserShellTabsSourceCommands
  const mutable = commands as Record<NativeBrowserShellTabCommandKey, unknown>
  for (const key of NATIVE_BROWSER_SHELL_TAB_COMMAND_KEYS) {
    mutable[key] = value[key]
  }
  return commands
}

function nativeBrowserShellTabCommandsEqual(
  left: NativeBrowserShellTabsSourceCommands | null,
  right: NativeBrowserShellTabsSourceCommands,
): boolean {
  return left !== null && NATIVE_BROWSER_SHELL_TAB_COMMAND_KEYS.every((key) => (
    Object.is(left[key], right[key])
  ))
}

function mergeDefinedObservedState(
  workspaceState: WebContentsObservedState | undefined,
  managerState: WebContentsObservedState | undefined,
): WebContentsObservedState | undefined {
  if (!workspaceState) return managerState
  if (!managerState) return workspaceState
  const merged: Record<string, unknown> = { ...workspaceState }
  for (const [key, value] of Object.entries(managerState)) {
    if (value !== undefined) merged[key] = value
  }
  return merged as WebContentsObservedState
}

function mediaCaptureState(
  value: unknown,
  fallback: BrowserTab['mediaCapture'] | undefined,
): BrowserTab['mediaCapture'] {
  const source = value && typeof value === 'object'
    ? value as Record<string, unknown>
    : fallback ?? {}
  return {
    capturingAudio: Boolean(source.capturingAudio),
    capturingVideo: Boolean(source.capturingVideo),
    capturingTab: Boolean(source.capturingTab),
    capturingWindow: Boolean(source.capturingWindow),
    capturingDisplay: Boolean(source.capturingDisplay),
    beingMirrored: Boolean(source.beingMirrored),
    beingCaptured: Boolean(source.beingCaptured),
  }
}

function stringFavicons(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null
  return value.filter((candidate): candidate is string => typeof candidate === 'string')
}

function tabFromAuthority(
  tabId: number,
  activeTabId: number | null,
  current: BrowserTab | undefined,
  state: WebContentsObservedState | undefined,
  handle: WebContentsHandle | undefined,
  displayMetadata: BrowserTabDisplayMetadata | undefined,
  hasDisplayMetadataAuthority: boolean,
): BrowserTab {
  const url = typeof state?.url === 'string'
    ? toUserFacingInternalPageUrl(state.url)
    : current?.url ?? ''
  const nativeFavicons = stringFavicons(state?.favicons)
    ?? (typeof state?.favicon === 'string' ? [state.favicon] : current?.favicons ?? [])
  const favicons = hasDisplayMetadataAuthority || usesChatTabFavicon(url)
    ? getBrowserTabFaviconsForUrl(
        url,
        nativeFavicons,
        state?.favicon ?? current?.favicons[0],
        displayMetadata?.faviconStatus,
        displayMetadata?.faviconBadgeColor,
        hasDisplayMetadataAuthority ? displayMetadata?.faviconOverride : nativeFavicons.find(isChatAppFavicon),
        displayMetadata?.faviconTheme,
      )
    : nativeFavicons
  const openerTabId = typeof state?.openerTabId === 'number'
    ? state.openerTabId
    : current?.openerTabId ?? -1
  const metadata = state?.metadata ?? current?.metadata
  const titleOverride = tabTitleOverrideFromMetadata(metadata)
  const displayMetadataTitle = displayMetadata?.displayTitle?.trim() || null
  const displayTitle = titleOverride ?? (
    hasDisplayMetadataAuthority
      ? displayMetadataTitle
      : current?.displayTitle?.trim() || null
  )
  const displayTitleSource = titleOverride
    ? 'user' as const
    : hasDisplayMetadataAuthority
      ? displayMetadata?.displayTitleSource ?? null
      : current?.displayTitleSource ?? null
  const faviconStatus = hasDisplayMetadataAuthority
    ? displayMetadata?.faviconStatus
    : current?.faviconStatus
  const hoverPreviewText = hasDisplayMetadataAuthority
    ? displayMetadata?.hoverPreviewText
    : current?.hoverPreviewText
  const diffStats = hasDisplayMetadataAuthority
    ? displayMetadata?.diffStats
    : current?.diffStats
  // The shell projects observed back/forward availability, not the full
  // navigation stack. History menus read it on demand; session persistence
  // takes its own fresh native snapshot. Re-reading every tab here turns each
  // title, focus or toolbar publication into O(tabs) synchronous IPC.
  const navigationHistory = current?.navigationHistory
  return {
    tabId,
    openerTabId,
    webContentsId: tabId,
    rendererWebContentsId: handle?.id ?? null,
    browserTabId: typeof state?.browserTabId === 'number'
      ? state.browserTabId
      : handle?.browserTabId ?? current?.browserTabId ?? -1,
    browserOpenerTabId: openerTabId,
    browserWindowId: typeof state?.browserWindowId === 'number'
      ? state.browserWindowId
      : current?.browserWindowId ?? -1,
    url,
    title: typeof state?.title === 'string' ? state.title : current?.title ?? '',
    ...(displayTitle ? { displayTitle, displayTitleSource } : {}),
    ...(faviconStatus ? { faviconStatus } : {}),
    chatIndicators: hasDisplayMetadataAuthority ? displayMetadata?.chatIndicators : current?.chatIndicators,
    ...(hoverPreviewText ? { hoverPreviewText } : {}),
    ...(diffStats ? { diffStats } : {}),
    ...(navigationHistory ? { navigationHistory } : {}),
    active: tabId === activeTabId,
    pinned: state?.pinned ?? current?.pinned ?? false,
    highlighted: state?.highlighted ?? tabId === activeTabId,
    groupId: state?.groupId ?? current?.groupId ?? -1,
    frozen: state?.frozen ?? current?.frozen ?? false,
    discarded: state?.discarded ?? current?.discarded ?? false,
    needsAttention: state?.needsAttention ?? current?.needsAttention ?? false,
    autoDiscardable: state?.autoDiscardable ?? current?.autoDiscardable ?? true,
    audible: state?.audible ?? current?.audible ?? false,
    muted: state?.muted ?? current?.muted ?? false,
    mediaCapture: mediaCaptureState(state?.mediaCapture, current?.mediaCapture),
    materialized: state?.materialized ?? current?.materialized ?? true,
    loading: state?.loading ?? current?.loading ?? false,
    loadProgress: state?.loadProgress ?? current?.loadProgress ?? 1,
    canGoBack: state?.canGoBack ?? current?.canGoBack ?? false,
    canGoForward: state?.canGoForward ?? current?.canGoForward ?? false,
    devToolsOpened: state?.devToolsOpened ?? current?.devToolsOpened ?? false,
    favicons,
    topEdgeColor: state?.topEdgeColor ?? current?.topEdgeColor,
    metadata,
  }
}

function projectAuthoritySnapshot(
  current: NativeBrowserShellTabsSourceSnapshot,
  workspace: WorkspaceSnapshot,
  manager: TabManagerSnapshot,
  displayMetadataByTabId: Readonly<Record<number, BrowserTabDisplayMetadata | undefined>> | null,
): NativeBrowserShellTabsSourceSnapshot {
  const currentTabs = new Map(current.tabs.map((tab) => [tab.tabId, tab]))
  const handles = new Map(manager.tabs.map((handle) => [handle.id, handle]))
  const tabs = workspace.displayTabIds.map((tabId) => {
    const handle = handles.get(tabId)
    const workspaceState = workspace.statesById.get(tabId) as WebContentsObservedState | undefined
    const managerState = handle ? manager.observedStates.get(handle) : undefined
    const previous = currentTabs.get(tabId)
    const projected = tabFromAuthority(
      tabId,
      workspace.activeTabId,
      currentTabs.get(tabId),
      mergeDefinedObservedState(workspaceState, managerState),
      handle,
      displayMetadataByTabId?.[tabId],
      displayMetadataByTabId !== null,
    )
    return previous && projectedValueEqual(previous, projected) ? previous : projected
  })
  const splitLayout = projectedValueEqual(current.splitLayout, workspace.splits)
    ? current.splitLayout
    : workspace.splits
  return {
    ...current,
    workspaceRevision: workspace.workspaceRevision,
    nativeRevision: workspace.nativeRevision,
    nativeLayoutRevision: workspace.nativeLayoutRevision,
    tabs,
    tabGroups: workspace.groups,
    tabGroupSections: workspace.sections,
    tabSlots: splitLayout === current.splitLayout ? current.tabSlots : tabSlotViews(splitLayout),
    splitLayout,
    activeTabId: workspace.activeTabId,
  }
}

/** Compare the JSON-shaped projection, including metadata and materialization.
 * Identity/revision alone cannot detect page-state or display-metadata changes.
 * Non-plain values are opaque and must retain identity to be reused.
 */
function projectedValueEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length &&
      left.every((value, index) => projectedValueEqual(value, right[index]))
  }
  if (Object.getPrototypeOf(left) !== Object.prototype ||
      Object.getPrototypeOf(right) !== Object.prototype) return false
  const leftRecord = left as Record<string, unknown>
  const rightRecord = right as Record<string, unknown>
  const keys = Object.keys(leftRecord)
  return keys.length === Object.keys(rightRecord).length && keys.every((key) => (
    Object.hasOwn(rightRecord, key) && projectedValueEqual(leftRecord[key], rightRecord[key])
  ))
}

/**
 * Read-only compatibility source for the native shell.
 *
 * This object does not own or mutate tab state. It publishes a narrow view of
 * the current Electron-backed workspace snapshot plus semantic command
 * functions. Keeping it framework-independent lets the AppKit bridge survive
 * the eventual removal of the React tabs context without creating another tab
 * model in the meantime.
 */
export class NativeBrowserShellTabsSource {
  private authority: NativeBrowserShellTabsAuthority | null = null
  private authorityUnsubscribers: Array<() => void> = []
  private authorityHandles: readonly WebContentsHandle[] = []
  private commandOwner: object | null = null
  private commandBinding: NativeBrowserShellTabsSourceCommands | null
  private snapshot: NativeBrowserShellTabsSourceSnapshot
  private readonly listeners = new Set<() => void>()

  private readonly commandPort: NativeBrowserShellTabsSourceCommands = {
    loadAddress: (value, options) => (
      this.commandBinding?.loadAddress(value, options) ?? Promise.resolve(null)
    ),
    replaceAddressInPlace: (value, options) => (
      this.commandBinding?.replaceAddressInPlace(value, options) ?? Promise.resolve(null)
    ),
    copyCurrentUrl: () => this.commandBinding?.copyCurrentUrl() ?? Promise.resolve(),
    clearSiteCookies: (options) => (
      this.commandBinding?.clearSiteCookies(options) ?? Promise.resolve()
    ),
    clearSiteCache: (options) => (
      this.commandBinding?.clearSiteCache(options) ?? Promise.resolve()
    ),
    getAdsBlocked: (options) => (
      this.commandBinding?.getAdsBlocked?.(options) ?? Promise.reject(new Error('Ad blocking controls unavailable'))
    ),
    setAdsBlocked: (blocked, options) => (
      this.commandBinding?.setAdsBlocked?.(blocked, options) ?? Promise.reject(new Error('Ad blocking controls unavailable'))
    ),
    getAutoPipEnabled: (options) => (
      this.commandBinding?.getAutoPipEnabled?.(options) ?? Promise.reject(new Error('Automatic PiP controls unavailable'))
    ),
    setAutoPipEnabled: (enabled, options) => (
      this.commandBinding?.setAutoPipEnabled?.(enabled, options) ?? Promise.reject(new Error('Automatic PiP controls unavailable'))
    ),
    toggleDevTools: (options) => { this.commandBinding?.toggleDevTools?.(options) },
    openAdvancedSettings: (options) => {
      this.commandBinding?.openAdvancedSettings(options)
    },
    addTab: (url, active) => this.commandBinding?.addTab(url, active) ?? Promise.resolve(null),
    addTabToGroup: (tabId, groupId, tabIndex, options) =>
      this.commandBinding?.addTabToGroup(tabId, groupId, tabIndex, options),
    addTabToGroupRight: (groupId, url, options) => (
      this.commandBinding?.addTabToGroupRight(groupId, url, options) ?? Promise.resolve(null)
    ),
    addTabToRight: (tabId) => (
      this.commandBinding?.addTabToRight(tabId) ?? Promise.resolve(null)
    ),
    beginTabTearOutPreview: (tabId, pointer, tabRect, options) => (
      this.commandBinding?.beginTabTearOutPreview(tabId, pointer, tabRect, options)
        ?? Promise.resolve(null)
    ),
    cancelTabTearOutPreview: (previewSessionId, options) => (
      this.commandBinding?.cancelTabTearOutPreview(previewSessionId, options) ?? Promise.resolve()
    ),
    commitTabTearOut: (previewSessionId, tabId) => (
      this.commandBinding?.commitTabTearOut(previewSessionId, tabId) ?? Promise.resolve()
    ),
    duplicateTab: (tabId) => (
      this.commandBinding?.duplicateTab(tabId) ?? Promise.resolve(null)
    ),
    removeTab: (tabId) => (
      this.commandBinding?.removeTab(tabId) ?? Promise.resolve({ closed: false, reason: 'runtime-unbound' })
    ),
    closeTabs: (tabIds, options) => (
      this.commandBinding?.closeTabs(tabIds, options) ?? Promise.resolve(null)
    ),
    closeOtherTabs: (tabId) => (
      this.commandBinding?.closeOtherTabs(tabId) ?? Promise.resolve()
    ),
    closeTabsOutsideGroup: (tabIds) => (
      this.commandBinding?.closeTabsOutsideGroup(tabIds) ?? Promise.resolve()
    ),
    closeTabsToRight: (tabId) => (
      this.commandBinding?.closeTabsToRight(tabId) ?? Promise.resolve()
    ),
    closeTabsToRightOfGroup: (tabIds) => (
      this.commandBinding?.closeTabsToRightOfGroup(tabIds) ?? Promise.resolve()
    ),
    restoreLastRecentlyClosedEntry: () => (
      this.commandBinding?.restoreLastRecentlyClosedEntry() ?? Promise.resolve(false)
    ),
    restoreRecentlyClosedEntry: (target) => (
      this.commandBinding?.restoreRecentlyClosedEntry(target) ?? Promise.resolve(false)
    ),
    reorderTabEntryBlock: (tabId, targetEntryIndex) => {
      this.commandBinding?.reorderTabEntryBlock(tabId, targetEntryIndex)
    },
    reorderTabGroup: (groupId, newIndex, options) => {
      this.commandBinding?.reorderTabGroup(groupId, newIndex, options)
    },
    moveTabToSidebarSlot: (tabIds, newIndex, targetGroup, options) => (
      this.commandBinding?.moveTabToSidebarSlot(tabIds, newIndex, targetGroup, options)
        ?? Promise.resolve(null)
    ),
    setActiveTab: (tabId, options) => (
      this.commandBinding?.setActiveTab(tabId, options) ?? Promise.resolve()
    ),
    focusSplitCell: (cellId) => (
      this.commandBinding?.focusSplitCell(cellId) ?? Promise.resolve()
    ),
    focusAdjacentSplitPane: (direction) => (
      this.commandBinding?.focusAdjacentSplitPane(direction) ?? Promise.resolve()
    ),
    closeSplitCell: (cellId) => (
      this.commandBinding?.closeSplitCell(cellId) ?? Promise.resolve({ closed: false, reason: 'runtime-unbound' })
    ),
    setSplitSizes: (splitId, sizes) => (
      this.commandBinding?.setSplitSizes(splitId, sizes) ?? null
    ),
    splitTabWithTab: (tabId, direction, options) => (
      this.commandBinding?.splitTabWithTab(tabId, direction, options) ?? Promise.resolve()
    ),
    splitTabWithNewTab: (...args) => (
      this.commandBinding?.splitTabWithNewTab(...args) ?? Promise.resolve(null)
    ),
    splitTabWithUrl: (...args) => (
      this.commandBinding?.splitTabWithUrl(...args) ?? Promise.resolve(null)
    ),
    separateTabFromSplit: (...args) => (
      this.commandBinding?.separateTabFromSplit(...args) ?? Promise.resolve()
    ),
    moveSplitTab: (...args) => (
      this.commandBinding?.moveSplitTab(...args) ?? Promise.resolve()
    ),
    createGroupWithTab: (tabId, options) => (
      this.commandBinding?.createGroupWithTab(tabId, options) ?? null
    ),
    setTabTitleOverride: (tabId, title) => (
      this.commandBinding?.setTabTitleOverride(tabId, title) ?? false
    ),
    toggleTabGroupCollapsed: (groupId) => {
      this.commandBinding?.toggleTabGroupCollapsed(groupId)
    },
    updateTabTearOutPreview: (previewSessionId, pointer, options) => (
      this.commandBinding?.updateTabTearOutPreview(previewSessionId, pointer, options)
        ?? Promise.resolve()
    ),
    setTabGroupPinned: (groupId, pinned) => {
      this.commandBinding?.setTabGroupPinned(groupId, pinned)
    },
    ungroupTab: (tabId) => {
      this.commandBinding?.ungroupTab(tabId)
    },
    ungroupTabGroup: (groupId) => {
      this.commandBinding?.ungroupTabGroup(groupId)
    },
    setTabPinned: (tabId, pinned, options) => {
      return this.commandBinding?.setTabPinned(tabId, pinned, options)
    },
    setTabMuted: (tabId, muted) => (
      this.commandBinding?.setTabMuted(tabId, muted) ?? false
    ),
    stopTabMediaCapture: (options) => (
      this.commandBinding?.stopTabMediaCapture(options) ?? false
    ),
    deleteTabGroup: (groupId) => {
      this.commandBinding?.deleteTabGroup(groupId)
    },
    getWebContentsById: (tabId) => (
      this.commandBinding?.getWebContentsById(tabId) ?? null
    ),
    goBack: (options) => {
      this.commandBinding?.goBack(options)
    },
    goForward: (options) => {
      this.commandBinding?.goForward(options)
    },
    reload: (options) => {
      this.commandBinding?.reload(options)
    },
  }

  constructor(initialValue: NativeBrowserShellTabsSourceSnapshot) {
    this.commandBinding = projectNativeBrowserShellTabsCommands(initialValue)
    this.snapshot = projectNativeBrowserShellTabsSource(initialValue, this.commandPort)
  }

  readonly getSnapshot = (): NativeBrowserShellTabsSourceSnapshot => this.snapshot

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  bindAuthority(authority: NativeBrowserShellTabsAuthority): void {
    if (
      this.authority?.workspaceModel === authority.workspaceModel &&
      this.authority.tabManager === authority.tabManager &&
      this.authority.displayMetadata === authority.displayMetadata
    ) return

    for (const unsubscribe of this.authorityUnsubscribers) unsubscribe()
    this.authority = authority
    const refresh = () => this.refreshFromAuthority()
    this.authorityUnsubscribers = [
      authority.workspaceModel.subscribe(refresh),
      authority.tabManager.subscribe(refresh),
      ...(authority.displayMetadata ? [authority.displayMetadata.subscribe(refresh)] : []),
    ]
    this.refreshFromAuthority()
  }

  publish(value: NativeBrowserShellTabsSourceSnapshot): boolean {
    const nextCommands = projectNativeBrowserShellTabsCommands(value)
    const commandsChanged = !nativeBrowserShellTabCommandsEqual(
      this.commandBinding,
      nextCommands,
    )
    this.commandBinding = nextCommands
    const stateChanged = this.publishState(value)
    if (commandsChanged && !stateChanged) this.notify()
    return commandsChanged || stateChanged
  }

  bind(owner: object, value: NativeBrowserShellTabsSourceSnapshot): boolean {
    const nextCommands = projectNativeBrowserShellTabsCommands(value)
    const commandsChanged = this.commandOwner !== owner ||
      !nativeBrowserShellTabCommandsEqual(this.commandBinding, nextCommands)
    this.commandOwner = owner
    this.commandBinding = nextCommands
    const stateChanged = this.publishState(value)
    if (commandsChanged && !stateChanged) this.notify()
    return commandsChanged || stateChanged
  }

  release(owner: object): boolean {
    if (this.commandOwner !== owner) return false
    this.commandOwner = null
    this.commandBinding = null
    this.notify()
    return true
  }

  private publishState(value: NativeBrowserShellTabsSourceSnapshot): boolean {
    const projected = projectNativeBrowserShellTabsSource(value, this.commandPort)
    return this.authority ? this.replaceFromAuthority(projected) : this.replace(projected)
  }

  private refreshFromAuthority(): boolean {
    if (!this.authority) return false
    return this.replaceFromAuthority(this.snapshot)
  }

  private replaceFromAuthority(projected: NativeBrowserShellTabsSourceSnapshot): boolean {
    if (!this.authority) return false
    const manager = this.authority.tabManager.getSnapshot()
    const handlesChanged = this.authorityHandles.length !== manager.tabs.length ||
      manager.tabs.some((handle, index) => handle !== this.authorityHandles[index])
    this.authorityHandles = manager.tabs
    const stateChanged = this.replace(projectAuthoritySnapshot(
      projected,
      this.authority.workspaceModel.getSnapshot(),
      manager,
      this.authority.displayMetadata?.getSnapshot() ?? null,
    ))
    // A replacement handle can have the same IDs and observed fields. Notify
    // target consumers even though the presentation can keep its references.
    if (handlesChanged && !stateChanged) this.notify()
    return stateChanged || handlesChanged
  }

  private replace(next: NativeBrowserShellTabsSourceSnapshot): boolean {
    // Authority notifications and React rebinding often describe exactly the
    // accepted state. Keep references stable and do not wake synchronous
    // consumers for an equivalent projection.
    const retainEquivalent = <K extends NativeBrowserShellTabStateKey>(key: K): void => {
      if (projectedValueEqual(this.snapshot[key], next[key])) next[key] = this.snapshot[key]
    }
    for (const key of NATIVE_BROWSER_SHELL_TAB_STATE_KEYS) retainEquivalent(key)
    const unchanged = [
      ...NATIVE_BROWSER_SHELL_TAB_STATE_KEYS,
      ...NATIVE_BROWSER_SHELL_TAB_COMMAND_KEYS,
    ].every((key) =>
      Object.is(this.snapshot[key], next[key]),
    )
    if (unchanged) return false

    this.snapshot = next
    this.notify()
    return true
  }

  private notify(): void {
    for (const listener of this.listeners) listener()
  }
}

const sourceByWorkspaceAuthority = new WeakMap<object, NativeBrowserShellTabsSource>()

/** Keep native-shell transport identity aligned with the owning workspace. */
export function getOrCreateNativeBrowserShellTabsSource(
  workspaceAuthority: object,
  initialValue: NativeBrowserShellTabsSourceSnapshot,
  authority?: NativeBrowserShellTabsAuthority,
): NativeBrowserShellTabsSource {
  const existing = sourceByWorkspaceAuthority.get(workspaceAuthority)
  if (existing) {
    if (authority) existing.bindAuthority(authority)
    return existing
  }
  const source = new NativeBrowserShellTabsSource(initialValue)
  if (authority) source.bindAuthority(authority)
  sourceByWorkspaceAuthority.set(workspaceAuthority, source)
  return source
}
