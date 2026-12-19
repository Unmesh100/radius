import type {
  NativeBrowserTabGroupSnapshot,
  NativeBrowserTabSnapshot,
  NativeBrowserTabsSnapshot,
} from '@shared/native-browser/contracts'

/**
 * Runs one `browserShell.nativeBrowser` current-window operation in the page
 * world, where `window.webContents` lives. The preload passes this function to
 * `contextBridge.executeInMainWorld`, which serializes it, so it must stay
 * self-contained: no references to imports or module scope, only globals.
 */
export function runNativeBrowserCurrentWindowOperation(
  operationName: string,
  requestValue: unknown,
  tabsChangedCallback?: (snapshot: unknown) => void,
): unknown {
  type CurrentWindowTabGroup = {
    id: number
    groupId: number
    windowId: number
    collapsed: boolean
    color: string
    title?: string
    shared: boolean
    metadata?: unknown
  }
  type CurrentWindowTabState = {
    id: number
    audible?: boolean
    autoDiscardable?: boolean
    browserTabId?: number
    browserWindowId?: number
    discarded?: boolean
    frozen?: boolean
    groupId?: number
    highlighted?: boolean
    loading?: boolean
    muted?: boolean
    needsAttention?: boolean
    openerTabId?: number
    pinned?: boolean
    title?: string
    url?: string
  }
  type CurrentWindowTabHandle = CurrentWindowTabState & {
    goBack: () => void
    goForward: () => void
    loadURL: (url: string) => Promise<void> | void
    reload: (options?: { ignoreCache?: boolean }) => void
    setAudioMuted?: (muted: boolean) => void
    setAutoDiscardable?: (autoDiscardable: boolean) => boolean
    setFrozen?: (frozen: boolean) => boolean
    setHighlighted?: (highlighted: boolean) => boolean
    stop: () => void
    isDestroyed?: boolean
  }
  type CurrentWindowLayoutLeaf = {
    kind: 'leaf'
    id: string
    tabId: number
  }
  type CurrentWindowLayoutSplit = {
    kind: 'split'
    id: string
    children: readonly CurrentWindowLayoutNode[]
  }
  type CurrentWindowLayoutNode = CurrentWindowLayoutLeaf | CurrentWindowLayoutSplit
  type CurrentWindowLayoutSlot = {
    id: string
    root: CurrentWindowLayoutNode
  }
  type CurrentWindowLayoutState = {
    slots: readonly CurrentWindowLayoutSlot[]
    activeSlotId: string | null
    focusedCellId: string | null
  }
  type CurrentWindowSnapshot = {
    activeTabId?: number | null
    ids: number[]
    states: CurrentWindowTabState[]
    groups: CurrentWindowTabGroup[]
    layout?: CurrentWindowLayoutState | null
    /** Bulk-built handles for `ids`, already registered in this renderer. */
    handles?: CurrentWindowTabHandle[]
  }
  type CurrentWindowNamespace = {
    closeTabs: (
      tabs: ReadonlyArray<CurrentWindowTabHandle>,
      options?: {
        chromePhase?: 'wait-for-close' | 'fast-if-no-beforeunload'
        snapshotMode?: 'full' | 'deferred'
        cause?: { source?: string; label?: string }
      },
    ) => Promise<{ closedTabIds: number[]; blockedTabIds: number[] }>
    duplicateTab: (source: CurrentWindowTabHandle) => CurrentWindowTabHandle
    fromId: (
      id: number,
      options?: {
        adopt?: boolean
        assumeInCurrentWindow?: boolean
        hydrate?: boolean
        initialObservedState?: Partial<CurrentWindowTabState>
        initialHydration?: 'full' | 'identity' | 'none'
      },
    ) => CurrentWindowTabHandle | null
    getCurrentWindowSnapshot: () => CurrentWindowSnapshot
    groupTabs: (
      tabs: ReadonlyArray<CurrentWindowTabHandle>,
      options?: {
        groupId?: number
        title?: string
        color?: string
        collapsed?: boolean
      },
    ) => number
    moveTabGroup: (groupId: number, index: number) => CurrentWindowTabGroup
    moveTabs: (
      tabs: ReadonlyArray<CurrentWindowTabHandle>,
      options: { placement: { index: number } },
    ) => unknown
    onCurrentWindowChanged: (
      callback: (ids: number[], details: { revision: number; layoutRevision: number }) => void,
    ) => () => void
    setTabPinned: (tab: CurrentWindowTabHandle, pinned: boolean) => boolean
    ungroupTabs: (tabs: ReadonlyArray<CurrentWindowTabHandle>) => boolean
    updateTabGroup: (
      groupId: number,
      properties: { collapsed?: boolean; color?: string; title?: string },
    ) => CurrentWindowTabGroup
  }
  type NativeBrowserMainWorldWindow = Window & {
    webContents?: CurrentWindowNamespace
    __browserShellNativeBrowserGroupKeys?: Map<string, number>
  }

  const root = window as NativeBrowserMainWorldWindow
  const namespace = root.webContents
  if (!namespace) throw new Error('nativeBrowser current-window tabs require page-world window.webContents')
  if (!root.__browserShellNativeBrowserGroupKeys) {
    root.__browserShellNativeBrowserGroupKeys = new Map<string, number>()
  }
  const groupKeys = root.__browserShellNativeBrowserGroupKeys

  const record = (value: unknown): Record<string, unknown> => (
    value && typeof value === 'object' ? value as Record<string, unknown> : {}
  )
  const numberValue = (value: unknown): number | null => {
    if (typeof value === 'number' && Number.isFinite(value)) return value
    if (typeof value === 'string' && value.trim()) {
      const parsed = Number(value)
      return Number.isFinite(parsed) ? parsed : null
    }
    return null
  }
  const stringValue = (value: unknown): string => (typeof value === 'string' ? value : '')
  const numberList = (value: unknown): number[] => {
    if (!Array.isArray(value)) return []
    const ids: number[] = []
    const seen = new Set<number>()
    for (const item of value) {
      const id = numberValue(item)
      if (id === null || id <= 0 || seen.has(id)) continue
      seen.add(id)
      ids.push(id)
    }
    return ids
  }
  const tabIdFrom = (value: unknown): number => {
    const request = record(value)
    const tabId = numberValue(request.tabId ?? request.id)
    if (tabId === null) throw new Error('nativeBrowser tab request requires a numeric tabId')
    return tabId
  }
  const groupKeyFrom = (request: Record<string, unknown>): string => stringValue(request.groupKey).trim()
  const rememberGroupKey = (request: Record<string, unknown>, groupId: number): void => {
    const groupKey = groupKeyFrom(request)
    if (!groupKey || !Number.isFinite(groupId) || groupId <= 0) return
    groupKeys.set(groupKey, groupId)
  }
  const groupIdFrom = (request: Record<string, unknown>): number | null => {
    const directGroupId = numberValue(request.groupId ?? request.id)
    if (directGroupId !== null && directGroupId > 0) return directGroupId
    const groupKey = groupKeyFrom(request)
    return groupKey ? groupKeys.get(groupKey) ?? null : null
  }
  const groupOptionsFrom = (request: Record<string, unknown>) => {
    const options: {
      groupId?: number
      title?: string
      color?: string
      collapsed?: boolean
    } = {}
    const groupId = groupIdFrom(request)
    if (groupId !== null) options.groupId = groupId
    if (typeof request.title === 'string') options.title = request.title
    if (typeof request.color === 'string') options.color = request.color
    if (typeof request.collapsed === 'boolean') options.collapsed = request.collapsed
    return options
  }
  const groupPropertiesFrom = (request: Record<string, unknown>) => {
    const properties: { collapsed?: boolean; color?: string; title?: string } = {}
    if (typeof request.title === 'string') properties.title = request.title
    if (typeof request.color === 'string') properties.color = request.color
    if (typeof request.collapsed === 'boolean') properties.collapsed = request.collapsed
    return properties
  }
  const browserTabIdFromState = (state: CurrentWindowTabState): number => (
    typeof state.browserTabId === 'number' && Number.isFinite(state.browserTabId) && state.browserTabId > 0
      ? state.browserTabId
      : state.id
  )
  // Index a snapshot's states by both webContents id and browser tab id. The
  // first state (in snapshot order) to claim an id wins, matching a linear
  // find() over the states.
  const indexStatesByTabId = (snapshot: CurrentWindowSnapshot): Map<number, CurrentWindowTabState> => {
    const statesByTabId = new Map<number, CurrentWindowTabState>()
    for (const state of snapshot.states) {
      if (!statesByTabId.has(state.id)) statesByTabId.set(state.id, state)
      if (typeof state.browserTabId === 'number' && !statesByTabId.has(state.browserTabId)) {
        statesByTabId.set(state.browserTabId, state)
      }
    }
    return statesByTabId
  }
  const resolveHandle = (
    tabId: number,
    state: CurrentWindowTabState | undefined,
    snapshotHandle: CurrentWindowTabHandle | undefined,
  ): CurrentWindowTabHandle => {
    if (state) {
      if (snapshotHandle && snapshotHandle.isDestroyed !== true) return snapshotHandle
      const byWebContentsId = namespace.fromId(state.id, {
        adopt: true,
        assumeInCurrentWindow: true,
        initialObservedState: state,
      })
      if (byWebContentsId) return byWebContentsId
    }

    const direct = namespace.fromId(tabId, {
      adopt: true,
      assumeInCurrentWindow: true,
    })
    if (direct) return direct

    throw new Error(`nativeBrowser current-window tab not found: ${tabId}`)
  }
  // Single-tab operations call methods on the handle (loadURL, reload, ...),
  // so they keep fromId()'s hydration and event-client rebind.
  const handleForBrowserTabId = (tabId: number): CurrentWindowTabHandle => {
    const snapshot = namespace.getCurrentWindowSnapshot()
    return resolveHandle(tabId, indexStatesByTabId(snapshot).get(tabId), undefined)
  }
  // Batch operations (groupTabs, ungroupTabs) only read handle ids. Resolve
  // every id from one snapshot and reuse the handles that snapshot already
  // built, instead of a fresh snapshot plus a synchronous fromId() per tab.
  const handlesForBrowserTabIds = (
    tabIds: number[],
    snapshot: CurrentWindowSnapshot = namespace.getCurrentWindowSnapshot(),
  ): CurrentWindowTabHandle[] => {
    const statesByTabId = indexStatesByTabId(snapshot)
    const handlesByWebContentsId = new Map<number, CurrentWindowTabHandle>()
    for (const handle of snapshot.handles ?? []) handlesByWebContentsId.set(handle.id, handle)
    return tabIds.map((tabId) => {
      const state = statesByTabId.get(tabId)
      return resolveHandle(tabId, state, state ? handlesByWebContentsId.get(state.id) : undefined)
    })
  }
  const tabIdsForGroupId = (snapshot: CurrentWindowSnapshot, groupId: number): number[] => {
    return snapshot.states
      .filter((state) => state.groupId === groupId)
      .map((state) => browserTabIdFromState(state))
  }
  const setHighlighted = (handle: CurrentWindowTabHandle, highlighted: boolean): boolean => {
    if (typeof handle.setHighlighted !== 'function') {
      throw new Error('nativeBrowser current-window tabs require ElectronWebContents.setHighlighted')
    }
    return handle.setHighlighted(highlighted)
  }
  const setMuted = (handle: CurrentWindowTabHandle, muted: boolean): void => {
    if (typeof handle.setAudioMuted !== 'function') {
      throw new Error('nativeBrowser current-window tabs require ElectronWebContents.setAudioMuted')
    }
    handle.setAudioMuted(muted)
  }
  const setFrozen = (handle: CurrentWindowTabHandle, frozen: boolean): boolean => {
    if (typeof handle.setFrozen !== 'function') {
      throw new Error('nativeBrowser current-window tabs require ElectronWebContents.setFrozen')
    }
    return handle.setFrozen(frozen)
  }
  const setAutoDiscardable = (handle: CurrentWindowTabHandle, autoDiscardable: boolean): boolean => {
    if (typeof handle.setAutoDiscardable !== 'function') {
      throw new Error('nativeBrowser current-window tabs require ElectronWebContents.setAutoDiscardable')
    }
    return handle.setAutoDiscardable(autoDiscardable)
  }
  const groupSnapshot = (
    snapshot: CurrentWindowSnapshot,
    group: CurrentWindowTabGroup,
  ): NativeBrowserTabGroupSnapshot => ({
    collapsed: group.collapsed,
    color: group.color,
    id: group.groupId,
    shared: group.shared,
    tabIds: snapshot.states
      .filter((state) => state.groupId === group.groupId)
      .map((state) => browserTabIdFromState(state)),
    title: group.title ?? '',
    windowId: group.windowId,
  })
  const findLayoutLeaf = (
    node: CurrentWindowLayoutNode | null | undefined,
    cellId: string | null | undefined,
  ): CurrentWindowLayoutLeaf | null => {
    if (!node || !cellId) return null
    if (node.kind === 'leaf') return node.id === cellId ? node : null
    if (!Array.isArray(node.children)) return null
    for (const child of node.children) {
      const found = findLayoutLeaf(child, cellId)
      if (found) return found
    }
    return null
  }
  const firstLayoutLeaf = (
    node: CurrentWindowLayoutNode | null | undefined,
  ): CurrentWindowLayoutLeaf | null => {
    if (!node) return null
    if (node.kind === 'leaf') return node
    if (!Array.isArray(node.children)) return null
    for (const child of node.children) {
      const found = firstLayoutLeaf(child)
      if (found) return found
    }
    return null
  }
  const focusedLayoutTabId = (
    layout: CurrentWindowLayoutState | null | undefined,
  ): number | null => {
    if (!layout || !Array.isArray(layout.slots)) return null
    const focusedCellId = typeof layout.focusedCellId === 'string' ? layout.focusedCellId : null
    const focusedSlot = focusedCellId
      ? layout.slots.find((candidate) => Boolean(findLayoutLeaf(candidate.root, focusedCellId))) ?? null
      : null
    const activeSlot = typeof layout.activeSlotId === 'string'
      ? layout.slots.find((candidate) => candidate.id === layout.activeSlotId) ?? null
      : null
    const slot = focusedSlot ?? activeSlot
    if (!slot) return null
    const leaf = findLayoutLeaf(slot.root, focusedCellId) ?? firstLayoutLeaf(slot.root)
    return leaf && typeof leaf.tabId === 'number' ? leaf.tabId : null
  }
  const activeTabIdFromSnapshot = (snapshot: CurrentWindowSnapshot): number | null => {
    if (typeof snapshot.activeTabId === 'number' && snapshot.ids.includes(snapshot.activeTabId)) {
      return snapshot.activeTabId
    }
    const highlightedStates = snapshot.states.filter((state) => state.highlighted === true)
    const focusedSlotTabId = focusedLayoutTabId(snapshot.layout)
    if (
      highlightedStates.length > 1 &&
      focusedSlotTabId !== null &&
      highlightedStates.some((state) => state.id === focusedSlotTabId)
    ) {
      return focusedSlotTabId
    }
    return highlightedStates[0]?.id ?? null
  }
  const tabSnapshotFromState = (
    state: CurrentWindowTabState,
    index: number,
    activeTabId: number | null,
  ): NativeBrowserTabSnapshot => {
    const highlighted = state.highlighted === true
    const active = activeTabId !== null && state.id === activeTabId
    return {
      active,
      audible: state.audible === true,
      autoDiscardable: state.autoDiscardable !== false,
      browserSurfaceHosted: false,
      crashed: false,
      discarded: state.discarded === true,
      focused: active,
      frozen: state.frozen === true,
      groupId: typeof state.groupId === 'number' ? state.groupId : -1,
      highlighted,
      id: browserTabIdFromState(state),
      index,
      loading: state.loading === true,
      muted: state.muted === true,
      needsAttention: state.needsAttention === true,
      openerTabId: typeof state.openerTabId === 'number' ? state.openerTabId : -1,
      pinned: state.pinned === true,
      selected: active,
      title: typeof state.title === 'string' ? state.title : '',
      url: typeof state.url === 'string' ? state.url : '',
      webContentsId: state.id,
      windowId: typeof state.browserWindowId === 'number' ? state.browserWindowId : 0,
    }
  }
  const tabsSnapshot = (): NativeBrowserTabsSnapshot => {
    const snapshot = namespace.getCurrentWindowSnapshot()
    const activeTabId = activeTabIdFromSnapshot(snapshot)
    return {
      groups: snapshot.groups.map((group) => groupSnapshot(snapshot, group)),
      surfaceTabs: [],
      tabs: (() => {
        const indexById = new Map<number, number>()
        snapshot.ids.forEach((id, index) => {
          if (!indexById.has(id)) indexById.set(id, index)
        })
        return snapshot.states.map((state) => tabSnapshotFromState(state, indexById.get(state.id) ?? -1, activeTabId))
      })(),
      windowId: snapshot.states.find((state) => typeof state.browserWindowId === 'number')?.browserWindowId ?? 0,
    }
  }
  const tabSnapshot = (tabId: number): NativeBrowserTabSnapshot | null => {
    const snapshot = namespace.getCurrentWindowSnapshot()
    const state = indexStatesByTabId(snapshot).get(tabId)
    return state
      ? tabSnapshotFromState(state, snapshot.ids.indexOf(state.id), activeTabIdFromSnapshot(snapshot))
      : null
  }
  const tabGroupSnapshot = (groupId: number): NativeBrowserTabGroupSnapshot | null => {
    const snapshot = namespace.getCurrentWindowSnapshot()
    const group = snapshot.groups.find((candidate) => candidate.groupId === groupId || candidate.id === groupId)
    return group ? groupSnapshot(snapshot, group) : null
  }

  const request = record(requestValue)
  switch (operationName) {
    case 'getTabsSnapshot':
      return tabsSnapshot()
    case 'subscribeTabsChanged':
      if (typeof tabsChangedCallback !== 'function') {
        throw new Error('nativeBrowser.onTabsChanged requires a callback')
      }
      return namespace.onCurrentWindowChanged(() => tabsChangedCallback(tabsSnapshot()))
    case 'setActive': {
      const tabId = tabIdFrom(request)
      const activated = setHighlighted(handleForBrowserTabId(tabId), true)
      return activated === false ? null : tabSnapshot(tabId)
    }
    case 'setPinned': {
      const tabId = tabIdFrom(request)
      namespace.setTabPinned(handleForBrowserTabId(tabId), Boolean(request.value))
      return tabSnapshot(tabId)
    }
    case 'setMuted': {
      const tabId = tabIdFrom(request)
      setMuted(handleForBrowserTabId(tabId), Boolean(request.value))
      return tabSnapshot(tabId)
    }
    case 'setHighlighted': {
      const tabId = tabIdFrom(request)
      setHighlighted(handleForBrowserTabId(tabId), Boolean(request.value))
      return tabSnapshot(tabId)
    }
    case 'setFrozen': {
      const tabId = tabIdFrom(request)
      setFrozen(handleForBrowserTabId(tabId), Boolean(request.value))
      return tabSnapshot(tabId)
    }
    case 'setAutoDiscardable': {
      const tabId = tabIdFrom(request)
      setAutoDiscardable(handleForBrowserTabId(tabId), Boolean(request.value))
      return tabSnapshot(tabId)
    }
    case 'move': {
      const tabId = tabIdFrom(request)
      const index = numberValue(request.index)
      if (index === null) throw new Error('nativeBrowser.move requires a numeric index')
      namespace.moveTabs([handleForBrowserTabId(tabId)], { placement: { index } })
      return tabSnapshot(tabId)
    }
    case 'close': {
      const tabId = tabIdFrom(request)
      const handle = handleForBrowserTabId(tabId)
      return namespace.closeTabs([handle], {
        chromePhase: 'fast-if-no-beforeunload',
        snapshotMode: 'full',
        cause: { source: 'radius', label: 'browserShell.nativeBrowser.close' },
      }).then((result) => (
        result.closedTabIds.includes(handle.id) &&
        !result.blockedTabIds.includes(handle.id)
      ))
    }
    case 'duplicate': {
      const duplicated = namespace.duplicateTab(handleForBrowserTabId(tabIdFrom(request)))
      return tabSnapshot(browserTabIdFromState(duplicated))
    }
    case 'navigate': {
      const tabId = tabIdFrom(request)
      return Promise.resolve(handleForBrowserTabId(tabId).loadURL(String(request.url)))
        .then(() => tabSnapshot(tabId))
    }
    case 'reload': {
      const tabId = tabIdFrom(request)
      handleForBrowserTabId(tabId).reload({ ignoreCache: Boolean(request.bypassCache) })
      return tabSnapshot(tabId)
    }
    case 'goBack': {
      const tabId = tabIdFrom(request)
      handleForBrowserTabId(tabId).goBack()
      return tabSnapshot(tabId)
    }
    case 'goForward': {
      const tabId = tabIdFrom(request)
      handleForBrowserTabId(tabId).goForward()
      return tabSnapshot(tabId)
    }
    case 'stop': {
      const tabId = tabIdFrom(request)
      handleForBrowserTabId(tabId).stop()
      return tabSnapshot(tabId)
    }
    case 'groupTabs': {
      const tabIds = numberList(request.tabIds)
      if (!tabIds.length) return null
      const groupId = namespace.groupTabs(
        handlesForBrowserTabIds(tabIds),
        groupOptionsFrom(request),
      )
      rememberGroupKey(request, groupId)
      return tabGroupSnapshot(groupId)
    }
    case 'ungroupTabs': {
      const groupId = groupIdFrom(request)
      const tabIds = numberList(request.tabIds)
      if (!tabIds.length && groupId === null) return true
      const snapshot = namespace.getCurrentWindowSnapshot()
      const ungroupTabIds = tabIds.length || groupId === null
        ? tabIds
        : tabIdsForGroupId(snapshot, groupId)
      if (!ungroupTabIds.length) return true
      return namespace.ungroupTabs(handlesForBrowserTabIds(ungroupTabIds, snapshot))
    }
    case 'updateGroup': {
      const groupId = groupIdFrom(request)
      if (groupId === null) return null
      const group = namespace.updateTabGroup(groupId, groupPropertiesFrom(request))
      rememberGroupKey(request, group.groupId)
      return tabGroupSnapshot(group.groupId)
    }
    case 'moveGroup': {
      const groupId = groupIdFrom(request)
      const index = numberValue(request.index)
      if (groupId === null || index === null) return null
      const group = namespace.moveTabGroup(groupId, index)
      rememberGroupKey(request, group.groupId)
      return tabGroupSnapshot(group.groupId)
    }
    default:
      throw new Error(`Unsupported nativeBrowser current-window operation: ${operationName}`)
  }
}
