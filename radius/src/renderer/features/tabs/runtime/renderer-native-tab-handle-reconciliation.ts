import {
  cloneTabSlotsState,
  flattenLeaves,
  tabSlotsStateEqual,
  type TabSlotsState,
} from '../lib/tab-slots'
import {
  buildTabGroupsFromNativeSnapshots,
  mergeNativeAndProductTabGroups,
  pruneTabGroups,
  type TabGroup,
} from '../groups/tab-groups'
import { cloneNativeTabLayoutSnapshot } from '../lib/native-tab-layout'
import type { WebContentsHandle, WebContentsObservedState } from './tab-manager'
import { projectNativeLayoutWithStableSingleTabIdentity } from './renderer-native-tab-snapshot-policy'

export interface RendererNativeTabHandleManager {
  adopt: (handle: WebContentsHandle) => unknown
  foldNativeSnapshotOrder: (
    ids: readonly number[],
    handles: readonly WebContentsHandle[],
  ) => boolean
  foldNativeSnapshotStates: (
    states: readonly (WebContentsObservedState & { id: number })[],
  ) => unknown
  has: (handle: WebContentsHandle) => boolean
  list: () => readonly WebContentsHandle[]
  observedState: (handle: WebContentsHandle) => WebContentsObservedState | undefined
  removeWithoutDestroy: (handle: WebContentsHandle) => unknown
  size: () => number
}

export interface RendererNativeTabHandleReconciliationInput {
  currentActiveTabId: number | null
  currentGroups: readonly TabGroup[]
  currentLayout: TabSlotsState
  eventActiveTabId?: number | null
  isClosing: (tabId: number) => boolean
  nativeSnapshot?: BrowserShellElectronWebContentsCurrentWindowSnapshot
  namespace: Pick<
    ElectronWebContentsNamespace,
    'fromIds' | 'getAll' | 'getTabGroups' | 'getTabLayoutSnapshot'
  > | null
  tearOutInFlightTabIds: ReadonlySet<number>
  webContentsIds?: readonly number[]
}

export interface RendererNativeTabHandleReconciliationResult {
  activeChanged: boolean
  beforeIds: readonly number[]
  changed: boolean
  layoutChanged: boolean
  layoutRevision: number
  nativeIds: readonly number[]
  nextActiveTabId: number | null
  observedStatesById: ReadonlyMap<number, WebContentsObservedState>
  orderChanged: boolean
  projectedGroups: readonly TabGroup[]
  reconciledLayout: TabSlotsState
  status: 'already-empty' | 'missing-native-handles' | 'no-change' | 'reconciled'
}

function tabGroupsEqual(left: readonly TabGroup[], right: readonly TabGroup[]): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

type NativeVisibleTabProjection = {
  ids: readonly number[]
  activeTabId: number | null
  layout: TabSlotsState
}

/** Selection of background rows is not visibility. Only the native active
 * slot needs renderer handles, including its nonfocused restored siblings. */
export function missingNativeVisibleTabHandleIds(
  handles: readonly WebContentsHandle[],
  projection: NativeVisibleTabProjection,
): number[] {
  const { activeTabId, ids, layout } = projection
  if (activeTabId === null || !ids.includes(activeTabId)) return []
  const slot = layout.slots.find(candidate => (
    flattenLeaves(candidate.root).some(leaf => leaf.tabId === activeTabId)
  ))
  const visibleIds = slot ? flattenLeaves(slot.root).map(leaf => leaf.tabId) : [activeTabId]
  const membership = new Set(ids)
  const registered = new Set(handles.filter(handle => !handle.isDestroyed).map(handle => handle.id))
  return [...new Set(visibleIds)].filter(id => (
    Number.isInteger(id) && id > 0 && membership.has(id) && !registered.has(id)
  ))
}

/** Compact activation can materialize an entire restored slot, but returns
 * only the focused handle. Read a complete snapshot only on this cold path,
 * before the compact revision makes its observer echo eligible to be skipped. */
export function reconcileNativeActivationHandles(
  handles: readonly WebContentsHandle[],
  accepted: NativeVisibleTabProjection & { revision: number; layoutRevision: number },
  readSnapshot: () => BrowserShellElectronWebContentsCurrentWindowSnapshot,
  reconcile: (snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot) => void,
): boolean {
  if (missingNativeVisibleTabHandleIds(handles, accepted).length === 0) return true
  const snapshot = readSnapshot()
  if (
    !snapshot.validation.valid || snapshot.membershipComplete !== true ||
    snapshot.revision < accepted.revision || snapshot.layoutRevision < accepted.layoutRevision
  ) return false
  reconcile(snapshot)
  // A newer native selection or layout wins; never project the obsolete
  // activation over it, even if the same tab remains active in a changed split.
  return snapshot.activeTabId === accepted.activeTabId &&
    snapshot.layoutRevision === accepted.layoutRevision
}

export function reconcileNativeTabHandles(
  manager: RendererNativeTabHandleManager,
  input: RendererNativeTabHandleReconciliationInput,
): RendererNativeTabHandleReconciliationResult {
  const beforeHandles = [...manager.list()]
  const beforeIds = beforeHandles.map((handle) => handle.id)
  const knownById = new Map(beforeHandles.map((handle) => [handle.id, handle]))
  const candidateNativeIds = input.nativeSnapshot?.ids ?? input.webContentsIds
  const candidateNativeIdSet = candidateNativeIds ? new Set(candidateNativeIds) : null
  const snapshotStatesById = new Map<number, WebContentsObservedState>(
    input.nativeSnapshot?.states.map((state) => [state.id, state]) ?? [],
  )
  const unresolvedVisibleIds = (input.nativeSnapshot
    ? missingNativeVisibleTabHandleIds(beforeHandles, input.nativeSnapshot)
    : (candidateNativeIds ?? []).filter(id => !knownById.has(id))
  ).filter(id => !input.isClosing(id) && !input.tearOutInFlightTabIds.has(id))
  let rawNativeHandles: readonly WebContentsHandle[] | null = null
  if (input.namespace) {
    if (candidateNativeIdSet) {
      const resolvedVisibleHandles = unresolvedVisibleIds.length > 0
        ? input.namespace.fromIds(unresolvedVisibleIds, {
            adopt: true,
            assumeInCurrentWindow: true,
            hydrate: false,
            initialHydration: 'none',
            initialObservedStates: snapshotStatesById,
            rebindEventClient: true,
          }).map((handle) => {
            const known = knownById.get(handle.id)
            return known && !known.isDestroyed ? known : handle
          })
        : []
      const uniqueHandles: WebContentsHandle[] = []
      const seenIds = new Set<number>()
      for (const handle of [
        ...beforeHandles.filter((handle) => !handle.isDestroyed && candidateNativeIdSet.has(handle.id)),
        ...resolvedVisibleHandles,
      ]) {
        const id = handle.id
        // Preserve the first handle, including preference for a live known
        // handle, without searching the entire combined list for every entry.
        // NaN never matched the previous strict-equality findIndex predicate.
        if (Number.isNaN(id) || seenIds.has(id)) continue
        seenIds.add(id)
        uniqueHandles.push(handle)
      }
      rawNativeHandles = uniqueHandles
    } else {
      try {
        rawNativeHandles = input.namespace.getAll({ adopt: true }).map((handle) => {
          const known = knownById.get(handle.id)
          return known && !known.isDestroyed ? known : handle
        })
      } catch (error) {
        console.warn('[browser-shell] failed to enumerate current-window WebContents handles', error)
      }
    }
  }
  if (!rawNativeHandles) {
    return {
      activeChanged: false,
      beforeIds,
      changed: false,
      layoutChanged: false,
      layoutRevision: 0,
      nativeIds: [],
      nextActiveTabId: input.currentActiveTabId,
      observedStatesById: new Map(),
      orderChanged: false,
      projectedGroups: input.currentGroups,
      reconciledLayout: input.currentLayout,
      status: 'missing-native-handles',
    }
  }

  const nativeHandles = input.tearOutInFlightTabIds.size > 0
    ? rawNativeHandles.filter((handle) => !input.tearOutInFlightTabIds.has(handle.id))
    : [...rawNativeHandles]
  const nativeIds = (
    input.nativeSnapshot?.ids ??
    input.webContentsIds ??
    nativeHandles.map((handle) => handle.id)
  ).filter((id): id is number => (
    Number.isInteger(id) && id > 0 && !input.tearOutInFlightTabIds.has(id)
  ))
  if (nativeIds.length === 0 && manager.size() === 0) {
    return {
      activeChanged: false,
      beforeIds,
      changed: false,
      layoutChanged: false,
      layoutRevision: 0,
      nativeIds,
      nextActiveTabId: input.currentActiveTabId,
      observedStatesById: new Map(),
      orderChanged: false,
      projectedGroups: input.currentGroups,
      reconciledLayout: input.currentLayout,
      status: 'already-empty',
    }
  }

  const nativeIdSet = new Set(nativeIds)
  const nativeHandlesById = new Map(nativeHandles.map((handle) => [handle.id, handle]))
  let changed = false
  for (const handle of beforeHandles) {
    if (handle.isDestroyed || !nativeIdSet.has(handle.id)) {
      changed = Boolean(manager.removeWithoutDestroy(handle)) || changed
    }
  }
  for (const handle of nativeHandles) {
    if (!manager.has(handle)) {
      // Installation sends the internal-page ready handshake. Establish the
      // event pipe first, for every visible sibling rather than just focus.
      handle.ensureEventClientBinding()
      manager.adopt(handle)
      changed = true
    }
  }

  const orderedHandles = nativeIds
    .map((tabId) => nativeHandlesById.get(tabId))
    .filter((handle): handle is WebContentsHandle => Boolean(handle) && manager.has(handle))
  const currentOrder = manager.list()
  const orderChanged =
    orderedHandles.length !== currentOrder.length ||
    orderedHandles.some((handle, index) => handle !== currentOrder[index])
  if (orderChanged) {
    changed = manager.foldNativeSnapshotOrder(nativeIds, nativeHandles) || changed
  }

  if (!changed && !input.nativeSnapshot) {
    return {
      activeChanged: false,
      beforeIds,
      changed,
      layoutChanged: false,
      layoutRevision: 0,
      nativeIds,
      nextActiveTabId: input.currentActiveTabId,
      observedStatesById: new Map(),
      orderChanged,
      projectedGroups: input.currentGroups,
      reconciledLayout: input.currentLayout,
      status: 'no-change',
    }
  }

  if (snapshotStatesById.size > 0) {
    manager.foldNativeSnapshotStates(
      [...snapshotStatesById].map(([id, state]) => ({ ...state, id })),
    )
  }
  const observedStatesById = new Map<number, WebContentsObservedState>()
  for (const tabId of nativeIds) {
    const state = snapshotStatesById.get(tabId)
      ?? (() => {
        const handle = nativeHandlesById.get(tabId)
        return handle ? manager.observedState(handle) : undefined
      })()
    if (state) observedStatesById.set(tabId, state)
  }

  const eligibleAsNativeActive = (tabId: number): boolean => (
    nativeIdSet.has(tabId) && !input.isClosing(tabId)
  )
  const snapshotActiveTabId = input.nativeSnapshot?.activeTabId
  const highlightedId =
    typeof input.eventActiveTabId === 'number' && eligibleAsNativeActive(input.eventActiveTabId)
      ? input.eventActiveTabId
      : typeof snapshotActiveTabId === 'number' && eligibleAsNativeActive(snapshotActiveTabId)
        ? snapshotActiveTabId
        : nativeIds.find((tabId) => (
          observedStatesById.get(tabId)?.highlighted === true && eligibleAsNativeActive(tabId)
        )) ?? null
  const currentActiveStillPresent =
    input.currentActiveTabId !== null && nativeIdSet.has(input.currentActiveTabId)
  const nextActiveTabId = highlightedId !== null
    ? highlightedId
    : currentActiveStillPresent
      ? input.currentActiveTabId
      : null
  const activeChanged = nextActiveTabId !== input.currentActiveTabId
  const nativeLayoutSnapshot = input.nativeSnapshot
    ? {
        layout: cloneTabSlotsState(input.nativeSnapshot.layout as TabSlotsState),
        revision: input.nativeSnapshot.layoutRevision,
      }
    : cloneNativeTabLayoutSnapshot(
        input.namespace?.getTabLayoutSnapshot(manager.list()[0] ?? undefined),
      )
  const nextLayout = projectNativeLayoutWithStableSingleTabIdentity(
    nativeLayoutSnapshot.layout,
    nativeIds,
    nextActiveTabId,
    input.currentLayout,
  )
  const layoutChanged = !tabSlotsStateEqual(input.currentLayout, nextLayout)
  let nativeGroups: readonly BrowserShellElectronWebContentsTabGroup[] = input.nativeSnapshot?.groups ?? []
  if (!input.nativeSnapshot && input.namespace) {
    try {
      nativeGroups = input.namespace.getTabGroups(manager.list()[0] ?? undefined)
    } catch (error) {
      console.warn('[browser-shell] failed to read native tab groups', error)
    }
  }
  const nativeGroupSnapshots = nativeIds.map((tabId) => ({
    groupId: observedStatesById.get(tabId)?.groupId ?? -1,
    tabId,
  }))
  const nativeProjectedGroups = nativeGroups.length > 0
    ? buildTabGroupsFromNativeSnapshots(
        nativeGroupSnapshots,
        nativeGroups,
        input.currentGroups,
      )
    : pruneTabGroups([...input.currentGroups], nativeIds)
  const projectedGroupCandidate = mergeNativeAndProductTabGroups(
    input.currentGroups,
    nativeProjectedGroups,
    nativeIds,
  )
  const projectedGroups = tabGroupsEqual(input.currentGroups, projectedGroupCandidate)
    ? input.currentGroups
    : projectedGroupCandidate

  return {
    activeChanged,
    beforeIds,
    changed,
    layoutChanged,
    layoutRevision: nativeLayoutSnapshot.revision,
    nativeIds,
    nextActiveTabId,
    observedStatesById,
    orderChanged,
    projectedGroups,
    reconciledLayout: layoutChanged ? nextLayout : input.currentLayout,
    status: 'reconciled',
  }
}
