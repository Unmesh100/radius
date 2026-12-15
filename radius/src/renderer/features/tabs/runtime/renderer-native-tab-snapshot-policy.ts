import {
  buildTabGroupsFromNativeSnapshots,
  mergeNativeAndProductTabGroups,
  pruneTabGroups,
  type TabGroup,
} from '../groups/tab-groups'
import {
  flattenLeaves,
  focusedLeaf,
  setActiveTab,
  tabSlotsFromTabIds,
  tabSlotsStateEqual,
  type TabSlotsState,
} from '../lib/tab-slots'
import type { BrowserTab } from './browser-tab-model'

export interface RendererNativeTabStructuralProjection {
  activeContentViewCellId: string | null
  activeTabId: number | null
  groups: readonly TabGroup[]
  ids: readonly number[]
  layout: TabSlotsState
  pinnedTabIds: readonly number[]
}

export interface RendererNativeTabStructuralComparison {
  activeContentViewCellMatches: boolean
  activeMatches: boolean
  activeTabId: number | null
  groupsMatch: boolean
  idsMatch: boolean
  layoutMatches: boolean
  matches: boolean
  pinnedProjectionMatches: boolean
  projectedGroups: readonly TabGroup[]
  projectedLayout: TabSlotsState
  valid: boolean
}

export type RendererNativeTabSnapshotDisposition =
  | 'reject-membership'
  | 'reject-stale'
  | 'fold-unchanged'
  | 'fold-lifecycle'
  | 'fold-rendered-deferred'
  | 'reconcile'

export interface RendererNativeTabSnapshotAdmissionContext {
  coalesced: boolean
  pendingRevision: number | null
}

export interface RendererNativeTabSnapshotAdmissionState {
  acceptedLayoutRevision: number
  acceptedProjection: {
    ids: readonly number[]
    known: boolean
  }
  acceptedTabRevision: number
  currentTabs: readonly BrowserTab[]
  foldedSnapshotRevision: number
  hasFoldedSnapshot: boolean
  structuralComparison: RendererNativeTabStructuralComparison
  workspaceNativeRevision: number
  missingVisibleHandleIds?: readonly number[]
}

export interface RendererNativeTabSnapshotAdmission {
  acceptedMembershipCount: number
  acceptedLayoutRevision: number
  acceptedTabRevision: number
  authoritativeTabStateChanged: boolean
  disposition: RendererNativeTabSnapshotDisposition
  foldedSnapshotRevision: number
  lifecycleChangedFields: readonly string[]
  membershipSnapshotIncomplete: boolean
  membershipSnapshotTooOld: boolean
  renderedChangedFields: readonly string[]
  renderedTabStateChanged: boolean
  replacesAcceptedMembership: boolean
  staleFoldedSnapshot: boolean
  structuralComparison: RendererNativeTabStructuralComparison
  supersededPendingSnapshot: boolean
  workspaceNativeRevision: number
}

function orderedIdsEqual(left: readonly number[], right: readonly number[]): boolean {
  if (left.length !== right.length) return false
  return left.every((id, index) => id === right[index])
}

export function activeTabIdFromNativeSnapshot(
  snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot,
  focusedSlotTabId: number | null = null,
): number | null {
  if (typeof snapshot.activeTabId === 'number' && snapshot.ids.includes(snapshot.activeTabId)) {
    return snapshot.activeTabId
  }
  const highlightedStates = snapshot.states.filter((state) => state.highlighted === true)
  if (
    highlightedStates.length > 1 &&
    focusedSlotTabId !== null &&
    highlightedStates.some((state) => state.id === focusedSlotTabId)
  ) {
    return focusedSlotTabId
  }
  return highlightedStates[0]?.id ?? null
}

export function projectNativeLayoutWithStableSingleTabIdentity(
  nativeLayout: TabSlotsState,
  orderedTabIds: readonly number[],
  activeTabId: number | null,
  currentLayout: TabSlotsState,
): TabSlotsState {
  const nativeHasSplit = nativeLayout.slots.some((slot) => flattenLeaves(slot.root).length > 1)
  const currentHasSplit = currentLayout.slots.some((slot) => flattenLeaves(slot.root).length > 1)
  if (!nativeHasSplit && !currentHasSplit) {
    return tabSlotsFromTabIds(orderedTabIds, activeTabId, currentLayout)
  }
  return activeTabId === null
    ? nativeLayout
    : setActiveTab(nativeLayout, activeTabId)
}

export function compareNativeWindowSnapshotToProjection(
  snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot,
  current: RendererNativeTabStructuralProjection,
): RendererNativeTabStructuralComparison {
  const valid = snapshot.validation.valid
  const idsMatch = orderedIdsEqual(snapshot.ids, current.ids)
  const snapshotActiveTabId = activeTabIdFromNativeSnapshot(
    snapshot,
    focusedLeaf(snapshot.layout as TabSlotsState)?.tabId ?? null,
  )
  const activeMatches = snapshotActiveTabId === current.activeTabId
  const projectedLayout = projectNativeLayoutWithStableSingleTabIdentity(
    snapshot.layout as TabSlotsState,
    snapshot.ids,
    snapshotActiveTabId,
    current.layout,
  )
  const layoutMatches = tabSlotsStateEqual(current.layout, projectedLayout)
  const activeContentViewCellMatches =
    current.activeContentViewCellId === projectedLayout.focusedCellId
  const nativeGroupSnapshots = snapshot.states.map((state) => ({
    tabId: state.id,
    groupId: typeof state.groupId === 'number' ? state.groupId : -1,
  }))
  const nativeGroups = snapshot.groups.length > 0
    ? buildTabGroupsFromNativeSnapshots(
        nativeGroupSnapshots,
        snapshot.groups,
        current.groups,
      )
    : pruneTabGroups(current.groups, snapshot.ids)
  const projectedGroups = mergeNativeAndProductTabGroups(
    current.groups,
    nativeGroups,
    snapshot.ids,
  )
  const groupsMatch = JSON.stringify(current.groups) === JSON.stringify(projectedGroups)
  const snapshotPinnedTabIds = snapshot.states
    .filter((state) => state.pinned === true)
    .map((state) => state.id)
  const pinnedProjectionMatches = orderedIdsEqual(
    snapshotPinnedTabIds,
    current.pinnedTabIds,
  )
  return {
    activeContentViewCellMatches,
    activeMatches,
    activeTabId: snapshotActiveTabId,
    groupsMatch,
    idsMatch,
    layoutMatches,
    matches: valid &&
      idsMatch &&
      activeMatches &&
      layoutMatches &&
      groupsMatch &&
      pinnedProjectionMatches &&
      activeContentViewCellMatches,
    pinnedProjectionMatches,
    projectedGroups,
    projectedLayout,
    valid,
  }
}

export function classifyNativeWindowSnapshot(
  snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot,
  context: RendererNativeTabSnapshotAdmissionContext,
  state: RendererNativeTabSnapshotAdmissionState,
): RendererNativeTabSnapshotAdmission {
  const acceptedMembership = state.acceptedProjection.ids
  const replacesAcceptedMembership =
    state.acceptedProjection.known &&
    !orderedIdsEqual(snapshot.ids, acceptedMembership)
  const membershipSnapshotTooOld = snapshot.revision < state.acceptedTabRevision
  const membershipSnapshotIncomplete = snapshot.membershipComplete !== true
  const staleFoldedSnapshot = snapshot.revision <= Math.max(
    state.hasFoldedSnapshot ? state.foldedSnapshotRevision : 0,
    state.workspaceNativeRevision,
  )
  const supersededPendingSnapshot =
    context.pendingRevision !== null && snapshot.revision <= context.pendingRevision

  let disposition: RendererNativeTabSnapshotDisposition
  let authoritativeTabStateChanged = false
  let renderedTabStateChanged = false
  const lifecycleChangedFields = new Set<string>()
  const renderedChangedFields = new Set<string>()

  if (
    replacesAcceptedMembership &&
    (membershipSnapshotIncomplete || membershipSnapshotTooOld)
  ) {
    disposition = 'reject-membership'
  } else if (staleFoldedSnapshot || supersededPendingSnapshot) {
    disposition = 'reject-stale'
  } else if ((state.missingVisibleHandleIds?.length ?? 0) > 0) {
    disposition = 'reconcile'
  } else {
    const currentTabsById = new Map(state.currentTabs.map((tab) => [tab.tabId, tab]))
    for (const snapshotState of snapshot.states) {
      const tab = currentTabsById.get(snapshotState.id)
      if (!tab) {
        authoritativeTabStateChanged = true
        renderedTabStateChanged = true
        renderedChangedFields.add('missing-tab')
        continue
      }
      const metadataChanged = snapshotState.metadata !== undefined &&
        JSON.stringify(tab.metadata) !== JSON.stringify(snapshotState.metadata)
      const lifecycleProjectionChanged =
        tab.frozen !== snapshotState.frozen ||
        tab.discarded !== snapshotState.discarded ||
        tab.autoDiscardable !== snapshotState.autoDiscardable
      if (tab.frozen !== snapshotState.frozen) lifecycleChangedFields.add('frozen')
      if (tab.discarded !== snapshotState.discarded) lifecycleChangedFields.add('discarded')
      if (tab.autoDiscardable !== snapshotState.autoDiscardable) {
        lifecycleChangedFields.add('autoDiscardable')
      }
      const renderedProjectionChanged =
        tab.active !== (snapshotState.id === state.structuralComparison.activeTabId) ||
        tab.highlighted !== snapshotState.highlighted ||
        tab.pinned !== snapshotState.pinned ||
        tab.groupId !== snapshotState.groupId ||
        tab.needsAttention !== snapshotState.needsAttention ||
        tab.audible !== snapshotState.audible ||
        tab.muted !== snapshotState.muted ||
        (tab.materialized ?? true) !== (snapshotState.materialized ?? true) ||
        tab.loading !== snapshotState.loading ||
        tab.canGoBack !== snapshotState.canGoBack ||
        tab.canGoForward !== snapshotState.canGoForward ||
        tab.browserTabId !== snapshotState.browserTabId ||
        tab.browserWindowId !== snapshotState.browserWindowId ||
        tab.openerTabId !== snapshotState.openerTabId ||
        tab.url !== snapshotState.url ||
        tab.title !== snapshotState.title ||
        metadataChanged
      if (tab.active !== (snapshotState.id === state.structuralComparison.activeTabId)) {
        renderedChangedFields.add('active')
      }
      if (tab.highlighted !== snapshotState.highlighted) renderedChangedFields.add('highlighted')
      if (tab.pinned !== snapshotState.pinned) renderedChangedFields.add('pinned')
      if (tab.groupId !== snapshotState.groupId) renderedChangedFields.add('groupId')
      if (tab.needsAttention !== snapshotState.needsAttention) renderedChangedFields.add('needsAttention')
      if (tab.audible !== snapshotState.audible) renderedChangedFields.add('audible')
      if (tab.muted !== snapshotState.muted) renderedChangedFields.add('muted')
      if ((tab.materialized ?? true) !== (snapshotState.materialized ?? true)) {
        renderedChangedFields.add('materialized')
      }
      if (tab.loading !== snapshotState.loading) renderedChangedFields.add('loading')
      if (tab.canGoBack !== snapshotState.canGoBack) renderedChangedFields.add('canGoBack')
      if (tab.canGoForward !== snapshotState.canGoForward) renderedChangedFields.add('canGoForward')
      if (tab.browserTabId !== snapshotState.browserTabId) renderedChangedFields.add('browserTabId')
      if (tab.browserWindowId !== snapshotState.browserWindowId) renderedChangedFields.add('browserWindowId')
      if (tab.openerTabId !== snapshotState.openerTabId) renderedChangedFields.add('openerTabId')
      if (tab.url !== snapshotState.url) renderedChangedFields.add('url')
      if (tab.title !== snapshotState.title) renderedChangedFields.add('title')
      if (metadataChanged) renderedChangedFields.add('metadata')
      authoritativeTabStateChanged =
        authoritativeTabStateChanged || lifecycleProjectionChanged || renderedProjectionChanged
      renderedTabStateChanged = renderedTabStateChanged || renderedProjectionChanged
    }

    if (
      state.structuralComparison.matches &&
      !authoritativeTabStateChanged &&
      !renderedTabStateChanged
    ) {
      disposition = 'fold-unchanged'
    } else if (
      state.structuralComparison.matches &&
      authoritativeTabStateChanged &&
      !renderedTabStateChanged
    ) {
      disposition = 'fold-lifecycle'
    } else if (state.structuralComparison.matches && renderedTabStateChanged) {
      disposition = 'fold-rendered-deferred'
    } else {
      disposition = 'reconcile'
    }
  }

  return {
    acceptedMembershipCount: acceptedMembership.length,
    acceptedLayoutRevision: state.acceptedLayoutRevision,
    acceptedTabRevision: state.acceptedTabRevision,
    authoritativeTabStateChanged,
    disposition,
    foldedSnapshotRevision: state.foldedSnapshotRevision,
    lifecycleChangedFields: [...lifecycleChangedFields],
    membershipSnapshotIncomplete,
    membershipSnapshotTooOld,
    renderedChangedFields: [...renderedChangedFields],
    renderedTabStateChanged,
    replacesAcceptedMembership,
    staleFoldedSnapshot,
    structuralComparison: state.structuralComparison,
    supersededPendingSnapshot,
    workspaceNativeRevision: state.workspaceNativeRevision,
  }
}
