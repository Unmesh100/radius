import {
  isProjectFolderTabGroup,
  type TabGroup,
  type TabGroupMembershipTarget,
} from '../groups/tab-groups.ts'
import type {
  SidebarOrderItemReverseReleaseMode,
  SidebarSourceGroupPlaceholderSide,
} from './sidebar-layout-model.ts'

export type SidebarDragDirection = 'down' | 'up'
export type SidebarTabPreviewShape = 'grouped' | 'normal' | 'pinned'

export type SidebarDropTarget = {
  orderIndex: number
  targetGroup: TabGroupMembershipTarget
}

export type SidebarPendingGroupDrop = {
  sourceGroupPlaceholderSide?: SidebarSourceGroupPlaceholderSide | null
  sourceGroupId: string | null
  tabId: number
  tabIds?: readonly number[]
  targetGroupTabIndex: number | null
  targetGroupId: string | null
  targetOrderIndex: number
}

export type SidebarDragPreviewState =
  | {
      direction: SidebarDragDirection
      kind: 'outside'
      sourceGroupId: string | null
      targetGroupId: null
      targetGroupTabIndex: null
      targetOrderIndex: number
    }
  | {
      direction: SidebarDragDirection
      kind: 'insideGroup'
      sourceGroupId: string | null
      targetGroupId: string
      targetGroupTabIndex: number
      targetOrderIndex: number
    }
  | {
      direction: SidebarDragDirection
      kind: 'exitingGroup'
      sourceGroupId: string | null
      targetGroupId: string
      targetGroupTabIndex: number | null
      targetOrderIndex: number
    }

export type SidebarDragPreviewProjection = SidebarPendingGroupDrop & {
  previewState?: SidebarDragPreviewState
}

export type SidebarDragMemory = {
  lastExitedGroupDirection: SidebarDragDirection | null
  lastExitedGroupId: string | null
}

export type SidebarDragPolicy = {
  bottomEntryCenterInsetPx: number
  bottomExitCenterOffsetPx: number
  bottomReentryCenterInsetPx: number
  topEntryCenterInsetPx: number
  topExitCenterInsetPx: number
  topPassThroughExitCenterInsetPx: number
  topReentryCenterInsetPx: number
}

export type SidebarGroupBoundary = {
  bottom: number | null
  top: number | null
}

export type SidebarDragGeometry = {
  projectedDraggedTabBottom: number
  projectedDraggedTabCenter: number
  projectedDraggedTabTop: number
  groupBoundaries: ReadonlyMap<string, SidebarGroupBoundary>
}

export function resolveSidebarExitedGroupMemoryState(input: {
  direction: SidebarDragDirection
  geometry: SidebarDragGeometry
  memory: SidebarDragMemory
  policy: SidebarDragPolicy
}): {
  hasActiveExitedGroupMemory: boolean
  hasClearedExitedGroupInDirection: boolean
  hasReenteredExitedGroup: boolean
} {
  const exitedGroupBoundary = input.memory.lastExitedGroupId
    ? input.geometry.groupBoundaries.get(input.memory.lastExitedGroupId) ?? null
    : null
  const exitedGroupDirection = input.memory.lastExitedGroupDirection
  const hasClearedExitedGroupInDirection =
    input.memory.lastExitedGroupId !== null &&
    exitedGroupDirection === input.direction &&
    (
      input.direction === 'up'
        ? exitedGroupBoundary?.top !== null &&
          exitedGroupBoundary?.top !== undefined &&
          input.geometry.projectedDraggedTabBottom <= exitedGroupBoundary.top
        : exitedGroupBoundary?.bottom !== null &&
          exitedGroupBoundary?.bottom !== undefined &&
          input.geometry.projectedDraggedTabTop >= exitedGroupBoundary.bottom
    )
  const hasReenteredExitedGroup =
    input.memory.lastExitedGroupId !== null &&
    (
      exitedGroupDirection === 'up'
        ? exitedGroupBoundary?.top !== null &&
          exitedGroupBoundary?.top !== undefined &&
          exitedGroupBoundary?.bottom !== null &&
          exitedGroupBoundary?.bottom !== undefined &&
          input.geometry.projectedDraggedTabCenter >=
            exitedGroupBoundary.top + input.policy.topReentryCenterInsetPx &&
          input.geometry.projectedDraggedTabCenter <= exitedGroupBoundary.bottom
        : exitedGroupDirection === 'down'
          ? exitedGroupBoundary?.bottom !== null &&
            exitedGroupBoundary?.bottom !== undefined &&
            exitedGroupBoundary?.top !== null &&
            exitedGroupBoundary?.top !== undefined &&
            input.geometry.projectedDraggedTabCenter <=
              exitedGroupBoundary.bottom - input.policy.bottomReentryCenterInsetPx &&
            input.geometry.projectedDraggedTabCenter >= exitedGroupBoundary.top
          : false
    )

  return {
    hasActiveExitedGroupMemory:
      input.memory.lastExitedGroupId !== null &&
      !hasClearedExitedGroupInDirection,
    hasClearedExitedGroupInDirection,
    hasReenteredExitedGroup,
  }
}

export type SidebarDragPreparedLookup = {
  draggedTabIdSet: ReadonlySet<number>
  groupById: ReadonlyMap<string, TabGroup>
  groupTabIdSetByGroupId: ReadonlyMap<string, ReadonlySet<number>>
}

export type DecideSidebarTabDragInput = {
  currentGroupId: string | null
  direction: SidebarDragDirection
  draggedTabIds: readonly number[]
  geometry: SidebarDragGeometry
  leadingEdgeDropTarget: SidebarDropTarget
  lookup?: SidebarDragPreparedLookup
  memory: SidebarDragMemory
  pendingMembership: SidebarPendingGroupDrop | null
  policy: SidebarDragPolicy
  rawDropTarget: SidebarDropTarget
  sourceGroupId: string | null
  tabGroups: readonly TabGroup[]
  tabOrder: readonly number[]
}

export type SidebarTabDragDecision = SidebarDropTarget & {
  memory: SidebarDragMemory
  neutralReason: 'cross-group' | 'exited-group' | null
  previewState: SidebarDragPreviewState
  previewShape: SidebarTabPreviewShape
}

export type SidebarCanonicalDragTarget = {
  dropTarget: SidebarDropTarget
  pendingGroupDrop: SidebarDragPreviewProjection
  previewShape: SidebarTabPreviewShape
  targetGroupId: string | null
  targetGroupTabIndex: number | null
  targetOrderIndex: number
}

export function resolveSidebarSlotMovementDirection(input: {
  currentInsertIndex: number
  fallbackDirection: SidebarDragDirection
  targetOrderIndex: number
}): SidebarDragDirection {
  if (input.targetOrderIndex < input.currentInsertIndex) return 'up'
  if (input.targetOrderIndex > input.currentInsertIndex) return 'down'
  return input.fallbackDirection
}

export function resolveSidebarDragIntentDirection(input: {
  currentInsertIndex: number
  pendingMembership: SidebarPendingGroupDrop | null
  pointerDirection: SidebarDragDirection
  sourceInsertIndex: number | null
  targetOrderIndex: number
}): SidebarDragDirection {
  if (input.pendingMembership && input.pendingMembership.targetGroupId !== null) {
    return input.pointerDirection
  }
  if (input.pendingMembership && input.sourceInsertIndex !== null) {
    const pendingOrderIndex = input.pendingMembership.targetOrderIndex
    const sourceOrderIndex = input.sourceInsertIndex
    if (pendingOrderIndex < sourceOrderIndex && input.targetOrderIndex <= sourceOrderIndex) {
      return 'up'
    }
    if (pendingOrderIndex > sourceOrderIndex && input.targetOrderIndex >= sourceOrderIndex) {
      return 'down'
    }
  }

  return resolveSidebarSlotMovementDirection({
    currentInsertIndex: input.sourceInsertIndex ?? input.currentInsertIndex,
    fallbackDirection: input.pointerDirection,
    targetOrderIndex: input.targetOrderIndex,
  })
}

export function shouldHoldSidebarNormalPendingReorder(input: {
  acceptedClientY: number | null
  candidateOrderIndex: number
  pendingTargetOrderIndex: number | null
  pointerClientY: number
  reverseHysteresisPx: number
  sourceOrderIndex: number | null
}): boolean {
  if (
    input.acceptedClientY === null ||
    input.pendingTargetOrderIndex === null ||
    input.sourceOrderIndex === null ||
    input.reverseHysteresisPx <= 0
  ) {
    return false
  }

  const pendingOrderIndex = input.pendingTargetOrderIndex
  const sourceOrderIndex = input.sourceOrderIndex
  if (pendingOrderIndex < sourceOrderIndex) {
    if (
      input.candidateOrderIndex <= pendingOrderIndex ||
      input.candidateOrderIndex > sourceOrderIndex
    ) {
      return false
    }
    return input.pointerClientY - input.acceptedClientY < input.reverseHysteresisPx
  }
  if (pendingOrderIndex > sourceOrderIndex) {
    if (
      input.candidateOrderIndex >= pendingOrderIndex ||
      input.candidateOrderIndex < sourceOrderIndex
    ) {
      return false
    }
    return input.acceptedClientY - input.pointerClientY < input.reverseHysteresisPx
  }
  return false
}

export function shouldHoldSidebarMembershipBoundaryTransition(input: {
  acceptedClientY: number | null
  candidateTarget: SidebarDropTarget
  pendingTarget: SidebarDropTarget | null
  pointerClientY: number
  reverseHysteresisPx: number
}): boolean {
  if (
    input.acceptedClientY === null ||
    input.pendingTarget === null ||
    input.reverseHysteresisPx <= 0 ||
    input.candidateTarget.orderIndex !== input.pendingTarget.orderIndex
  ) {
    return false
  }

  const candidateGroupId = input.candidateTarget.targetGroup?.groupId ?? null
  const pendingGroupId = input.pendingTarget.targetGroup?.groupId ?? null
  const crossesGroupBoundary =
    (candidateGroupId === null && pendingGroupId !== null) ||
    (candidateGroupId !== null && pendingGroupId === null)
  if (!crossesGroupBoundary) return false

  return Math.abs(input.pointerClientY - input.acceptedClientY) < input.reverseHysteresisPx
}

export function resolveSidebarGroupAcceptedTargetReorder(input: {
  acceptedClientY: number | null
  acceptedTargetIndex: number | null
  acceptedTargetResolveDirection?: SidebarDragDirection | null
  candidateTargetIndex: number
  pointerClientY: number
  reverseHysteresisPx: number
  sourceOrderIndex: number | null
}): {
  held: boolean
  previewTargetIndex: number | null
  reverseDistancePx: number | null
  targetIndex: number
} {
  const acceptCandidate = (reverseDistancePx: number | null = null) => ({
    held: false,
    previewTargetIndex: input.candidateTargetIndex === input.sourceOrderIndex
      ? null
      : input.candidateTargetIndex,
    reverseDistancePx,
    targetIndex: input.candidateTargetIndex,
  })

  if (
    input.acceptedClientY === null ||
    input.acceptedTargetIndex === null ||
    input.reverseHysteresisPx <= 0 ||
    input.candidateTargetIndex === input.acceptedTargetIndex
  ) {
    return acceptCandidate()
  }

  const acceptedTargetIndex = input.acceptedTargetIndex
  const candidateTargetIndex = input.candidateTargetIndex
  if (input.sourceOrderIndex === null) {
    if (!input.acceptedTargetResolveDirection) {
      return acceptCandidate()
    }
    const movingWithAcceptedEdge = input.acceptedTargetResolveDirection === 'up'
      ? candidateTargetIndex < acceptedTargetIndex
      : candidateTargetIndex > acceptedTargetIndex
    if (movingWithAcceptedEdge) {
      return acceptCandidate()
    }
    const reverseDistancePx = input.acceptedTargetResolveDirection === 'up'
      ? input.pointerClientY - input.acceptedClientY
      : input.acceptedClientY - input.pointerClientY
    const held = reverseDistancePx >= 0 && reverseDistancePx < input.reverseHysteresisPx
    if (!held) {
      return acceptCandidate(reverseDistancePx)
    }

    return {
      held: true,
      previewTargetIndex: acceptedTargetIndex,
      reverseDistancePx,
      targetIndex: acceptedTargetIndex,
    }
  }

  const acceptedDistanceFromSource = Math.abs(acceptedTargetIndex - input.sourceOrderIndex)
  const candidateDistanceFromSource = Math.abs(candidateTargetIndex - input.sourceOrderIndex)
  const movingAwayFromSource =
    acceptedTargetIndex === input.sourceOrderIndex ||
    candidateDistanceFromSource > acceptedDistanceFromSource

  if (movingAwayFromSource) {
    return acceptCandidate()
  }

  const reverseDistancePx = candidateTargetIndex < acceptedTargetIndex
    ? input.acceptedClientY - input.pointerClientY
    : input.pointerClientY - input.acceptedClientY
  const held = reverseDistancePx >= 0 && reverseDistancePx < input.reverseHysteresisPx
  if (!held) {
    return acceptCandidate(reverseDistancePx)
  }

  return {
    held: true,
    previewTargetIndex: acceptedTargetIndex === input.sourceOrderIndex
      ? null
      : acceptedTargetIndex,
    reverseDistancePx,
    targetIndex: acceptedTargetIndex,
  }
}

export function resolveSidebarGroupBlockTargetResolveDirection(input: {
  acceptedTargetIndex: number | null
  acceptedTargetResolveDirection?: SidebarDragDirection | null
  dragDirection: SidebarDragDirection
  sourceOrderIndex: number | null
}): SidebarDragDirection {
  if (input.acceptedTargetIndex === null) {
    return input.dragDirection
  }
  if (input.sourceOrderIndex === null && input.acceptedTargetResolveDirection) {
    return input.acceptedTargetResolveDirection
  }
  if (input.sourceOrderIndex === null) return input.dragDirection
  if (input.acceptedTargetIndex < input.sourceOrderIndex) return 'up'
  if (input.acceptedTargetIndex > input.sourceOrderIndex) return 'down'
  return input.dragDirection
}

export function resolveSidebarGroupSourceBandReorder(input: {
  acceptedClientY: number | null
  draggedTabCount: number
  maxTargetOrderIndex: number | null
  mode: 'source' | 'target'
  originTargetIndex: number | null
  pointerClientY: number
  rawPreviewTargetIndex: number | null
  reverseReleaseMode?: SidebarOrderItemReverseReleaseMode
  reverseHysteresisPx: number
  sourceOrderIndex: number | null
}): {
  held: boolean
  previewTargetIndex: number | null
  reverseDistancePx: number | null
} {
  if (
    input.acceptedClientY === null ||
    input.originTargetIndex === null ||
    input.sourceOrderIndex === null ||
    input.reverseHysteresisPx <= 0
  ) {
    return {
      held: false,
      previewTargetIndex: input.rawPreviewTargetIndex,
      reverseDistancePx: null,
    }
  }

  const originTargetIndex = input.originTargetIndex
  const sourceOrderIndex = input.sourceOrderIndex
  const rawPreviewTargetIndex = input.rawPreviewTargetIndex
  const draggedTabCount = Math.max(1, Math.floor(input.draggedTabCount))
  const maxTargetOrderIndex = input.maxTargetOrderIndex
  const reverseReleaseMode = input.reverseReleaseMode ?? 'source'
  const resolveAdjacentReleaseTargetIndex = () => {
    if (originTargetIndex < sourceOrderIndex) {
      const adjacentTargetIndex = originTargetIndex + draggedTabCount
      if (maxTargetOrderIndex !== null && adjacentTargetIndex > maxTargetOrderIndex) return null
      if (adjacentTargetIndex === sourceOrderIndex) return null
      return adjacentTargetIndex
    }
    if (originTargetIndex > sourceOrderIndex) {
      const adjacentTargetIndex = originTargetIndex - 1
      if (adjacentTargetIndex === sourceOrderIndex) return null
      return adjacentTargetIndex >= 0 ? adjacentTargetIndex : null
    }
    return null
  }
  const rawTargetReachedSource = rawPreviewTargetIndex === null
  const hasRawReachedAdjacentReleaseTarget = (
    adjacentTargetIndex: number | null,
  ) => {
    if (reverseReleaseMode !== 'adjacent') return true
    if (adjacentTargetIndex === null) return rawTargetReachedSource
    if (rawPreviewTargetIndex === null) return false
    return originTargetIndex < sourceOrderIndex
      ? rawPreviewTargetIndex >= adjacentTargetIndex
      : rawPreviewTargetIndex <= adjacentTargetIndex
  }
  const resolveSourceReleaseTargetIndex = () => {
    if (rawTargetReachedSource) return null
    if (originTargetIndex < sourceOrderIndex) {
      return rawPreviewTargetIndex > originTargetIndex
        ? rawPreviewTargetIndex
        : originTargetIndex
    }
    if (originTargetIndex > sourceOrderIndex) {
      return rawPreviewTargetIndex < originTargetIndex
        ? rawPreviewTargetIndex
        : originTargetIndex
    }
    return rawPreviewTargetIndex
  }
  if (originTargetIndex < sourceOrderIndex) {
    const reverseDistancePx = input.pointerClientY - input.acceptedClientY
    if (input.mode === 'target' && reverseDistancePx >= 0) {
      const releasedTargetIndex = reverseReleaseMode === 'adjacent'
        ? resolveAdjacentReleaseTargetIndex()
        : resolveSourceReleaseTargetIndex()
      const held =
        reverseDistancePx < input.reverseHysteresisPx ||
        releasedTargetIndex === originTargetIndex ||
        !hasRawReachedAdjacentReleaseTarget(releasedTargetIndex)
      return {
        held,
        previewTargetIndex: held ? originTargetIndex : releasedTargetIndex,
        reverseDistancePx,
      }
    }
    const shouldHoldSource =
      input.mode === 'source' &&
      reverseDistancePx >= 0
    if (shouldHoldSource) {
      const releasedTargetIndex =
        rawPreviewTargetIndex !== null && rawPreviewTargetIndex > sourceOrderIndex
          ? rawPreviewTargetIndex
          : null
      const held =
        reverseDistancePx < input.reverseHysteresisPx ||
        releasedTargetIndex === null
      return {
        held,
        previewTargetIndex: held
          ? null
          : releasedTargetIndex,
        reverseDistancePx,
      }
    }
  }
  if (originTargetIndex > sourceOrderIndex) {
    const reverseDistancePx = input.acceptedClientY - input.pointerClientY
    if (input.mode === 'target' && reverseDistancePx >= 0) {
      const releasedTargetIndex = reverseReleaseMode === 'adjacent'
        ? resolveAdjacentReleaseTargetIndex()
        : resolveSourceReleaseTargetIndex()
      const held =
        reverseDistancePx < input.reverseHysteresisPx ||
        releasedTargetIndex === originTargetIndex ||
        !hasRawReachedAdjacentReleaseTarget(releasedTargetIndex)
      return {
        held,
        previewTargetIndex: held ? originTargetIndex : releasedTargetIndex,
        reverseDistancePx,
      }
    }
    const shouldHoldSource =
      input.mode === 'source' &&
      reverseDistancePx >= 0
    if (shouldHoldSource) {
      const releasedTargetIndex =
        rawPreviewTargetIndex !== null && rawPreviewTargetIndex < sourceOrderIndex
          ? rawPreviewTargetIndex
          : null
      const held =
        reverseDistancePx < input.reverseHysteresisPx ||
        releasedTargetIndex === null
      return {
        held,
        previewTargetIndex: held
          ? null
          : releasedTargetIndex,
        reverseDistancePx,
      }
    }
  }

  return {
    held: false,
    previewTargetIndex: rawPreviewTargetIndex,
    reverseDistancePx: null,
  }
}

export function resolveSidebarGroupTargetBandReverseDirection(input: {
  dragDirection: SidebarDragDirection
  originTargetIndex: number | null
  sourceOrderIndex: number | null
}): SidebarDragDirection | null {
  if (input.originTargetIndex === null || input.sourceOrderIndex === null) {
    return null
  }
  if (input.originTargetIndex < input.sourceOrderIndex && input.dragDirection === 'down') {
    return 'down'
  }
  if (input.originTargetIndex > input.sourceOrderIndex && input.dragDirection === 'up') {
    return 'up'
  }
  return null
}

export function resolveSidebarGroupSourceBandCrossing(input: {
  originTargetIndex: number | null
  sourceOrderIndex: number | null
}): {
  crossingPointerDirection: SidebarDragDirection
  targetResolveDirection: SidebarDragDirection
} | null {
  if (input.originTargetIndex === null || input.sourceOrderIndex === null) {
    return null
  }
  if (input.originTargetIndex < input.sourceOrderIndex) {
    return {
      crossingPointerDirection: 'down',
      targetResolveDirection: 'up',
    }
  }
  if (input.originTargetIndex > input.sourceOrderIndex) {
    return {
      crossingPointerDirection: 'up',
      targetResolveDirection: 'down',
    }
  }
  return null
}

export function createSidebarCanonicalDragTarget(input: {
  dropTarget: SidebarDropTarget
  previewState: SidebarDragPreviewState
  sourceGroupId: string | null
  sourceGroupPlaceholderSide?: SidebarSourceGroupPlaceholderSide | null
  tabId: number
  tabIds: readonly number[]
}): SidebarCanonicalDragTarget {
  const targetGroupId = input.dropTarget.targetGroup?.groupId ?? null
  const targetGroupTabIndex = input.dropTarget.targetGroup?.tabIndex ?? null
  const targetOrderIndex = input.dropTarget.orderIndex
  const pendingGroupDrop: SidebarDragPreviewProjection = {
    previewState: input.previewState,
    sourceGroupId: input.sourceGroupId,
    tabId: input.tabId,
    tabIds: [...input.tabIds],
    targetGroupId,
    targetGroupTabIndex,
    targetOrderIndex,
  }
  if (input.sourceGroupPlaceholderSide !== undefined) {
    pendingGroupDrop.sourceGroupPlaceholderSide = input.sourceGroupPlaceholderSide
  }

  return {
    dropTarget: input.dropTarget,
    pendingGroupDrop,
    previewShape: input.previewState.kind === 'insideGroup' ? 'grouped' : 'normal',
    targetGroupId,
    targetGroupTabIndex,
    targetOrderIndex,
  }
}

export function resolveSidebarDragLeadingEdgeY(input: {
  direction: SidebarDragDirection
  projectedDraggedTabBottom: number
  projectedDraggedTabTop: number
  reorderAdvancePx?: number
  sourceArea: 'normal' | 'pinned'
}): number {
  if (input.sourceArea === 'pinned') {
    return input.projectedDraggedTabTop
  }

  return input.direction === 'up'
    ? input.projectedDraggedTabTop - (input.reorderAdvancePx ?? 0)
    : input.projectedDraggedTabBottom + (input.reorderAdvancePx ?? 0)
}

export function resolvePinnedSourceNormalHitTestY(input: {
  projectedDraggedTabHeight: number
  projectedDraggedTabTop: number
}): number {
  return input.projectedDraggedTabTop + input.projectedDraggedTabHeight / 2
}

export function resolvePinnedSourceNormalDropTarget(input: {
  dropTarget: SidebarDropTarget
  tabGroups: readonly TabGroup[]
  tabOrder: readonly number[]
}): SidebarDropTarget {
  const targetGroupId = input.dropTarget.targetGroup?.groupId
  if (!targetGroupId) {
    return {
      orderIndex: input.dropTarget.orderIndex,
      targetGroup: null,
    }
  }

  const group = input.tabGroups.find((candidate) => candidate.id === targetGroupId)
  if (!group) {
    return {
      orderIndex: input.dropTarget.orderIndex,
      targetGroup: null,
    }
  }

  const groupTabIds = new Set(group.tabIds)
  const groupOrderIndexes = input.tabOrder
    .map((tabId, index) => groupTabIds.has(tabId) ? index : -1)
    .filter((index) => index >= 0)
  if (groupOrderIndexes.length === 0) {
    return {
      orderIndex: input.dropTarget.orderIndex,
      targetGroup: null,
    }
  }

  const firstGroupOrderIndex = Math.min(...groupOrderIndexes)
  const afterGroupOrderIndex = Math.max(...groupOrderIndexes) + 1
  const targetGroupTabIndex = input.dropTarget.targetGroup?.tabIndex ?? 0
  const useAfterGroup = targetGroupTabIndex > group.tabIds.length / 2
  return {
    orderIndex: useAfterGroup ? afterGroupOrderIndex : firstGroupOrderIndex,
    targetGroup: null,
  }
}

function groupById(
  groups: readonly TabGroup[],
  groupId: string | null,
  lookup?: SidebarDragPreparedLookup,
): TabGroup | null {
  return groupId ? lookup?.groupById.get(groupId) ?? groups.find((group) => group.id === groupId) ?? null : null
}

export function resolveSidebarSourceGroupPlaceholderSide(input: {
  direction: SidebarDragDirection
  previousSide?: SidebarSourceGroupPlaceholderSide | null
  sourceGroupId: string | null
  sourceTabOrderIndex: number | null
  targetGroupId: string | null
  targetOrderIndex: number
}): SidebarSourceGroupPlaceholderSide | null {
  if (!input.sourceGroupId || input.sourceTabOrderIndex === null || input.targetGroupId !== null) {
    return null
  }
  if (input.targetOrderIndex < input.sourceTabOrderIndex) {
    return 'after-dragged-tab'
  }
  if (input.targetOrderIndex > input.sourceTabOrderIndex) {
    return 'before-dragged-tab'
  }
  if (input.previousSide) {
    return input.previousSide
  }
  return input.direction === 'up' ? 'after-dragged-tab' : 'before-dragged-tab'
}

function previewStateFromPendingGroupDrop(
  pending: SidebarDragPreviewProjection | null,
  direction: SidebarDragDirection,
): SidebarDragPreviewState | null {
  if (!pending) return null
  if (pending.previewState) return pending.previewState
  if (pending.targetGroupId) {
    return {
      direction,
      kind: 'insideGroup',
      sourceGroupId: pending.sourceGroupId,
      targetGroupId: pending.targetGroupId,
      targetGroupTabIndex: pending.targetGroupTabIndex ?? 0,
      targetOrderIndex: pending.targetOrderIndex,
    }
  }
  return {
    direction,
    kind: 'outside',
    sourceGroupId: pending.sourceGroupId,
    targetGroupId: null,
    targetGroupTabIndex: null,
    targetOrderIndex: pending.targetOrderIndex,
  }
}

export function resolveInternalGroupIndex(input: {
  draggedTabCount?: number
  group: TabGroup | null
  targetGroupTabIndex: number | null | undefined
}): number {
  const groupSize = input.group?.tabIds.length ?? 0
  const maxIndex = Math.max(0, groupSize - (input.draggedTabCount ?? 0))
  return Math.max(0, Math.min(maxIndex, input.targetGroupTabIndex ?? groupSize))
}

export function createSidebarDragPreviewState(input: {
  direction: SidebarDragDirection
  dropTarget: SidebarDropTarget
  lookup?: SidebarDragPreparedLookup
  neutralReason: SidebarTabDragDecision['neutralReason']
  pendingMembership: SidebarDragPreviewProjection | null
  sourceGroupId: string | null
  tabGroups: readonly TabGroup[]
}): SidebarDragPreviewState {
  const previous = previewStateFromPendingGroupDrop(input.pendingMembership, input.direction)
  const targetGroupId = input.dropTarget.targetGroup?.groupId ?? null
  const targetGroup = groupById(input.tabGroups, targetGroupId, input.lookup)
  const targetGroupTabIndex = targetGroupId
    ? resolveInternalGroupIndex({
        group: targetGroup,
        targetGroupTabIndex: input.dropTarget.targetGroup?.tabIndex,
      })
    : null
  const next: SidebarDragPreviewState = targetGroupId
    ? {
        direction: input.direction,
        kind: 'insideGroup',
        sourceGroupId: input.sourceGroupId,
        targetGroupId,
        targetGroupTabIndex: targetGroupTabIndex ?? 0,
        targetOrderIndex: input.dropTarget.orderIndex,
      }
    : previous?.kind === 'insideGroup' && input.neutralReason === 'exited-group'
      ? {
          direction: input.direction,
          kind: 'exitingGroup',
          sourceGroupId: input.sourceGroupId,
          targetGroupId: previous.targetGroupId,
          targetGroupTabIndex: previous.targetGroupTabIndex,
          targetOrderIndex: input.dropTarget.orderIndex,
        }
      : {
          direction: input.direction,
          kind: 'outside',
          sourceGroupId: input.sourceGroupId,
          targetGroupId: null,
          targetGroupTabIndex: null,
          targetOrderIndex: input.dropTarget.orderIndex,
        }

  return next
}

export function projectSidebarTabGroupsForPreview(
  groups: readonly TabGroup[],
  pending: SidebarDragPreviewProjection | null,
): TabGroup[] {
  if (!pending) return groups.map((group) => ({ ...group, tabIds: [...group.tabIds] }))
  const draggedTabIds = pending.tabIds ?? [pending.tabId]
  const draggedTabIdSet = new Set(draggedTabIds)
  const previewState = previewStateFromPendingGroupDrop(pending, pending.previewState?.direction ?? 'down')
  const targetGroupId = previewState?.kind === 'insideGroup' ? previewState.targetGroupId : null
  const targetGroupTabIndex = previewState?.kind === 'insideGroup'
    ? previewState.targetGroupTabIndex
    : null

  return groups
    .map((group) => {
      const withoutDraggedTab = group.tabIds.filter((tabId) => !draggedTabIdSet.has(tabId))
      if (group.id !== targetGroupId) {
        return { ...group, tabIds: withoutDraggedTab }
      }
      const targetIndex = resolveInternalGroupIndex({
        group: { ...group, tabIds: withoutDraggedTab },
        targetGroupTabIndex,
      })
      return {
        ...group,
        collapsed: false,
        tabIds: [
          ...withoutDraggedTab.slice(0, targetIndex),
          ...draggedTabIds,
          ...withoutDraggedTab.slice(targetIndex),
        ],
      }
    })
    .filter((group) => group.tabIds.length > 0 || isProjectFolderTabGroup(group))
}

function countGroupTabsBeforeOrderIndex(input: {
  draggedTabIds: readonly number[]
  group: TabGroup
  lookup?: SidebarDragPreparedLookup
  orderIndex: number
  tabOrder: readonly number[]
}): number {
  const dragged = input.lookup?.draggedTabIdSet ?? new Set(input.draggedTabIds)
  const groupTabIdSet = input.lookup?.groupTabIdSetByGroupId.get(input.group.id)
  let groupTabIndex = 0
  let visibleOrderIndex = 0

  for (const tabId of input.tabOrder) {
    if (dragged.has(tabId)) continue
    if (visibleOrderIndex >= input.orderIndex) break
    if (groupTabIdSet ? groupTabIdSet.has(tabId) : input.group.tabIds.includes(tabId)) {
      groupTabIndex += 1
    }
    visibleOrderIndex += 1
  }

  return groupTabIndex
}

function resolveGroupBottomInsertionIndex(input: {
  draggedTabIds: readonly number[]
  group: TabGroup | null
  lookup?: SidebarDragPreparedLookup
}): number {
  if (!input.group) return 0
  const dragged = input.lookup?.draggedTabIdSet ?? new Set(input.draggedTabIds)
  let draggedInGroupCount = 0
  for (const tabId of input.group.tabIds) {
    if (dragged.has(tabId)) {
      draggedInGroupCount += 1
    }
  }
  return Math.max(0, input.group.tabIds.length - draggedInGroupCount)
}

function reconcileGroupDropTargetWithOrderIndex(
  input: DecideSidebarTabDragInput,
  target: SidebarDropTarget,
): SidebarDropTarget {
  if (!target.targetGroup) return target
  const targetGroup = groupById(input.tabGroups, target.targetGroup.groupId, input.lookup)
  if (!targetGroup) return target

  const dragged = input.lookup?.draggedTabIdSet ?? new Set(input.draggedTabIds)
  const draggedInTargetGroupCount = targetGroup.tabIds.filter((tabId) => dragged.has(tabId)).length
  const maxTargetGroupTabIndex = Math.max(0, targetGroup.tabIds.length - draggedInTargetGroupCount)
  const groupTabIndex = countGroupTabsBeforeOrderIndex({
    draggedTabIds: input.draggedTabIds,
    group: targetGroup,
    lookup: input.lookup,
    orderIndex: Math.max(0, target.orderIndex),
    tabOrder: input.tabOrder,
  })
  const rawTargetTabIndex = target.targetGroup.tabIndex ?? targetGroup.tabIds.length
  const monotonicGroupTabIndex = input.direction === 'down'
    ? Math.max(groupTabIndex, rawTargetTabIndex)
    : Math.min(groupTabIndex, rawTargetTabIndex)
  const targetGroupTabIndex = Math.max(
    0,
    Math.min(monotonicGroupTabIndex, maxTargetGroupTabIndex),
  )
  const orderIndex = targetGroupTabIndex === rawTargetTabIndex && targetGroupTabIndex !== groupTabIndex
    ? input.rawDropTarget.orderIndex
    : target.orderIndex

  return {
    orderIndex,
    targetGroup: {
      groupId: target.targetGroup.groupId,
      tabIndex: targetGroupTabIndex,
    },
  }
}

export function decideSidebarTabDrag(input: DecideSidebarTabDragInput): SidebarTabDragDecision {
  const rawDropTargetGroupId = input.rawDropTarget.targetGroup?.groupId ?? null
  const hasNoActivePendingGroup =
    input.pendingMembership === null ||
    input.pendingMembership.targetGroupId === null
  const activePreviewGroupId = input.pendingMembership
    ? input.pendingMembership.targetGroupId
    : input.currentGroupId
  const activePreviewGroup = groupById(input.tabGroups, activePreviewGroupId, input.lookup)
  const activePreviewOrigin = activePreviewGroupId === input.sourceGroupId
    ? 'source'
    : activePreviewGroupId
      ? 'target'
      : 'outside'
  const {
    hasActiveExitedGroupMemory,
    hasClearedExitedGroupInDirection,
    hasReenteredExitedGroup,
  } = resolveSidebarExitedGroupMemoryState({
    direction: input.direction,
    geometry: input.geometry,
    memory: input.memory,
    policy: input.policy,
  })
  const isCrossGroupHandoff =
    input.pendingMembership?.targetGroupId !== null &&
    input.pendingMembership?.targetGroupId !== undefined &&
    rawDropTargetGroupId !== null &&
    rawDropTargetGroupId !== input.pendingMembership.targetGroupId
  const shouldUseRawAfterCrossGroupExit =
    hasActiveExitedGroupMemory &&
    hasNoActivePendingGroup &&
    rawDropTargetGroupId !== null &&
    rawDropTargetGroupId !== input.memory.lastExitedGroupId
  const leadingEdgeGroupTarget =
    !isCrossGroupHandoff &&
    !shouldUseRawAfterCrossGroupExit &&
    input.leadingEdgeDropTarget.targetGroup &&
    input.rawDropTarget.targetGroup?.groupId === input.leadingEdgeDropTarget.targetGroup.groupId
      ? input.leadingEdgeDropTarget.targetGroup
      : null
  const pendingLeadingEdgeGroupTarget =
    !isCrossGroupHandoff &&
    !shouldUseRawAfterCrossGroupExit &&
    input.pendingMembership?.targetGroupId &&
    input.leadingEdgeDropTarget.targetGroup?.groupId === input.pendingMembership.targetGroupId
      ? input.leadingEdgeDropTarget.targetGroup
      : null
  const effectiveRawDropTarget = reconcileGroupDropTargetWithOrderIndex(input, {
    ...input.rawDropTarget,
    orderIndex: isCrossGroupHandoff || shouldUseRawAfterCrossGroupExit
      ? input.rawDropTarget.orderIndex
      : input.leadingEdgeDropTarget.orderIndex,
    targetGroup: leadingEdgeGroupTarget ??
      pendingLeadingEdgeGroupTarget ??
      (isCrossGroupHandoff
        ? null
        : input.rawDropTarget.targetGroup),
  })

  const rawTargetGroupId = effectiveRawDropTarget.targetGroup?.groupId ?? null
  const boundaryGroupId = rawTargetGroupId ?? (input.pendingMembership ? input.pendingMembership.targetGroupId : input.currentGroupId)
  const boundaryGroup = groupById(input.tabGroups, boundaryGroupId, input.lookup)
  const pendingMembership = input.pendingMembership
  const targetGroupBoundary = boundaryGroupId ? input.geometry.groupBoundaries.get(boundaryGroupId) ?? null : null
  const sourceGroupBoundary = input.sourceGroupId
    ? input.geometry.groupBoundaries.get(input.sourceGroupId) ?? null
    : null
  const boundaryGroupBottomInsertionIndex = resolveGroupBottomInsertionIndex({
    draggedTabIds: input.draggedTabIds,
    group: boundaryGroup,
    lookup: input.lookup,
  })
  const pendingGroupBoundary = pendingMembership?.targetGroupId
    ? input.geometry.groupBoundaries.get(pendingMembership.targetGroupId) ?? null
    : null
  const boundaryTargetGroupTabIndex =
    effectiveRawDropTarget.targetGroup?.tabIndex ??
    input.pendingMembership?.targetGroupTabIndex ??
    -1
  const rawBoundaryTargetGroupTabIndex =
    input.rawDropTarget.targetGroup?.groupId === boundaryGroupId
      ? input.rawDropTarget.targetGroup.tabIndex ?? -1
      : boundaryTargetGroupTabIndex
  const isPendingAtTargetGroupBottom =
    input.pendingMembership?.targetGroupId === boundaryGroupId &&
    input.pendingMembership.targetGroupTabIndex !== null &&
    input.pendingMembership.targetGroupTabIndex >= boundaryGroupBottomInsertionIndex
  const isTopBoundary =
    input.sourceGroupId === null &&
    Boolean(boundaryGroup) &&
    targetGroupBoundary?.top !== null &&
    targetGroupBoundary?.top !== undefined &&
    (Boolean(effectiveRawDropTarget.targetGroup) || input.pendingMembership?.targetGroupId === boundaryGroup?.id) &&
    boundaryTargetGroupTabIndex <= 0
  const isBottomBoundary =
    input.sourceGroupId === null &&
    Boolean(boundaryGroup) &&
    targetGroupBoundary?.bottom !== null &&
    targetGroupBoundary?.bottom !== undefined &&
    (Boolean(effectiveRawDropTarget.targetGroup) || input.pendingMembership?.targetGroupId === boundaryGroup?.id) &&
    rawBoundaryTargetGroupTabIndex >= boundaryGroupBottomInsertionIndex
  const isSameGroupBottomBoundary =
    input.sourceGroupId !== null &&
    boundaryGroup?.id === input.sourceGroupId &&
    targetGroupBoundary?.bottom !== null &&
    targetGroupBoundary?.bottom !== undefined &&
    (
      effectiveRawDropTarget.targetGroup?.groupId === input.sourceGroupId ||
      input.pendingMembership?.targetGroupId === input.sourceGroupId ||
      input.currentGroupId === input.sourceGroupId
    ) &&
    rawBoundaryTargetGroupTabIndex >= boundaryGroupBottomInsertionIndex
  const pendingBottomBoundaryLine = input.pendingMembership?.targetGroupId && pendingGroupBoundary?.bottom !== null && pendingGroupBoundary?.bottom !== undefined
    ? pendingGroupBoundary.bottom - input.policy.bottomEntryCenterInsetPx
    : null
  const shouldUsePreparedBottomExitLine =
    input.direction === 'down' &&
    Boolean(input.pendingMembership?.targetGroupId) &&
    isPendingAtTargetGroupBottom
  const pendingBottomExitLine = input.pendingMembership?.targetGroupId && pendingGroupBoundary?.bottom !== null && pendingGroupBoundary?.bottom !== undefined
    ? pendingGroupBoundary.bottom + input.policy.bottomExitCenterOffsetPx
    : null
  const pendingBottomHoldLine = shouldUsePreparedBottomExitLine
    ? pendingBottomExitLine
    : pendingBottomBoundaryLine
  const topBoundaryLine = isTopBoundary && targetGroupBoundary?.top !== null && targetGroupBoundary?.top !== undefined
    ? targetGroupBoundary.top + input.policy.topEntryCenterInsetPx
    : null
  const bottomBoundaryLine = isBottomBoundary && targetGroupBoundary?.bottom !== null && targetGroupBoundary?.bottom !== undefined
    ? targetGroupBoundary.bottom - input.policy.bottomEntryCenterInsetPx
    : null
  const sameGroupBottomBoundaryLine = isSameGroupBottomBoundary && targetGroupBoundary?.bottom !== null && targetGroupBoundary?.bottom !== undefined
    ? targetGroupBoundary.bottom + input.policy.bottomExitCenterOffsetPx
    : null
  const isTopPassThroughMembership =
    activePreviewOrigin === 'target' &&
    Boolean(activePreviewGroup) &&
    Boolean(input.pendingMembership?.targetGroupId) &&
    (input.pendingMembership?.targetGroupTabIndex ?? Number.MAX_SAFE_INTEGER) <= 0 &&
    targetGroupBoundary?.top !== null &&
    targetGroupBoundary?.top !== undefined
  const topMembershipExitLine = isTopPassThroughMembership && targetGroupBoundary?.top !== null && targetGroupBoundary?.top !== undefined
    ? targetGroupBoundary.top + input.policy.topPassThroughExitCenterInsetPx
    : topBoundaryLine
  const shouldHoldCrossGroupNeutral =
    hasActiveExitedGroupMemory &&
    input.memory.lastExitedGroupDirection !== null &&
    hasNoActivePendingGroup &&
    effectiveRawDropTarget.targetGroup &&
    effectiveRawDropTarget.targetGroup.groupId !== input.memory.lastExitedGroupId &&
    (
      input.memory.lastExitedGroupDirection === 'up'
        ? targetGroupBoundary?.bottom !== null &&
          targetGroupBoundary?.bottom !== undefined &&
          input.geometry.projectedDraggedTabBottom > targetGroupBoundary.bottom
        : targetGroupBoundary?.top !== null &&
          targetGroupBoundary?.top !== undefined &&
          input.geometry.projectedDraggedTabTop < targetGroupBoundary.top
    )
  const shouldHoldExitedGroupNeutral =
    hasActiveExitedGroupMemory &&
    !hasReenteredExitedGroup &&
    hasNoActivePendingGroup &&
    effectiveRawDropTarget.targetGroup?.groupId === input.memory.lastExitedGroupId
  const isPendingInEffectiveRawTarget =
    Boolean(effectiveRawDropTarget.targetGroup?.groupId) &&
    input.pendingMembership?.targetGroupId === effectiveRawDropTarget.targetGroup?.groupId
  const shouldGateTopEntry =
    isTopBoundary &&
    !isPendingInEffectiveRawTarget &&
    Boolean(effectiveRawDropTarget.targetGroup) &&
    effectiveRawDropTarget.targetGroup?.tabIndex !== undefined &&
    topBoundaryLine !== null &&
    input.geometry.projectedDraggedTabCenter < topBoundaryLine
  const shouldGateBottomEntry =
    isBottomBoundary &&
    !isPendingInEffectiveRawTarget &&
    Boolean(effectiveRawDropTarget.targetGroup) &&
    effectiveRawDropTarget.targetGroup?.tabIndex !== undefined &&
    bottomBoundaryLine !== null &&
    input.geometry.projectedDraggedTabCenter > bottomBoundaryLine
  const shouldKeepTopMembership =
    isTopBoundary &&
    !effectiveRawDropTarget.targetGroup &&
    input.pendingMembership?.targetGroupId === boundaryGroupId &&
    topMembershipExitLine !== null &&
    targetGroupBoundary?.bottom !== null &&
    targetGroupBoundary?.bottom !== undefined &&
    input.geometry.projectedDraggedTabCenter <= targetGroupBoundary.bottom &&
    input.geometry.projectedDraggedTabCenter >= topMembershipExitLine
  const shouldKeepBottomMembership =
    isBottomBoundary &&
    !effectiveRawDropTarget.targetGroup &&
    input.pendingMembership?.targetGroupId === boundaryGroupId &&
    bottomBoundaryLine !== null &&
    input.geometry.projectedDraggedTabCenter <= bottomBoundaryLine
  const shouldKeepExternalGroupMembership =
    input.sourceGroupId === null &&
    input.pendingMembership?.sourceGroupId === null &&
    Boolean(input.pendingMembership?.targetGroupId) &&
    !effectiveRawDropTarget.targetGroup &&
    input.pendingMembership?.targetGroupId === boundaryGroupId &&
    targetGroupBoundary?.top !== null &&
    targetGroupBoundary?.top !== undefined &&
    targetGroupBoundary?.bottom !== null &&
    targetGroupBoundary?.bottom !== undefined &&
    input.geometry.projectedDraggedTabCenter >= targetGroupBoundary.top &&
    input.geometry.projectedDraggedTabCenter <= targetGroupBoundary.bottom
  const shouldKeepExternalBottomHoldMembership =
    input.sourceGroupId === null &&
    input.pendingMembership?.sourceGroupId === null &&
    Boolean(input.pendingMembership?.targetGroupId) &&
    !effectiveRawDropTarget.targetGroup &&
    input.pendingMembership?.targetGroupId === boundaryGroupId &&
    targetGroupBoundary?.top !== null &&
    targetGroupBoundary?.top !== undefined &&
    pendingBottomHoldLine !== null &&
    input.geometry.projectedDraggedTabCenter >= targetGroupBoundary.top &&
    input.geometry.projectedDraggedTabCenter <= pendingBottomHoldLine
  const shouldExitBottomMembership =
    input.sourceGroupId === null &&
    Boolean(input.pendingMembership?.targetGroupId) &&
    isPendingAtTargetGroupBottom &&
    pendingBottomHoldLine !== null &&
    input.geometry.projectedDraggedTabCenter > pendingBottomHoldLine &&
    (effectiveRawDropTarget.targetGroup?.groupId === input.pendingMembership?.targetGroupId || !effectiveRawDropTarget.targetGroup)
  const shouldHoldBottomPlacement =
    input.sourceGroupId === null &&
    Boolean(effectiveRawDropTarget.targetGroup) &&
    pendingMembership?.targetGroupId === effectiveRawDropTarget.targetGroup?.groupId &&
    (pendingMembership?.targetGroupTabIndex ?? -1) >= (boundaryGroup?.tabIds.length ?? 0) &&
    pendingBottomBoundaryLine !== null &&
    (effectiveRawDropTarget.targetGroup?.tabIndex ?? -1) > (pendingMembership?.targetGroupTabIndex ?? -1) &&
    input.geometry.projectedDraggedTabCenter <= pendingBottomBoundaryLine
  const shouldHoldSameGroupUpwardPlacement =
    input.sourceGroupId !== null &&
    input.pendingMembership?.targetGroupId === input.sourceGroupId &&
    effectiveRawDropTarget.targetGroup?.groupId === input.sourceGroupId &&
    input.direction === 'up' &&
    input.pendingMembership.targetGroupTabIndex !== null &&
    effectiveRawDropTarget.targetGroup.tabIndex !== undefined &&
    effectiveRawDropTarget.targetGroup.tabIndex > input.pendingMembership.targetGroupTabIndex
  const shouldKeepSameGroupBottomMembership =
    input.sourceGroupId !== null &&
    input.pendingMembership?.targetGroupId === input.sourceGroupId &&
    !effectiveRawDropTarget.targetGroup &&
    input.pendingMembership.targetGroupTabIndex !== null &&
    pendingBottomBoundaryLine !== null &&
    input.geometry.projectedDraggedTabCenter <= pendingBottomBoundaryLine
  const shouldKeepSameGroupCurrentSlotMembership =
    input.sourceGroupId !== null &&
    input.pendingMembership?.targetGroupId === input.sourceGroupId &&
    !effectiveRawDropTarget.targetGroup &&
    input.pendingMembership.targetGroupTabIndex !== null &&
    effectiveRawDropTarget.orderIndex === input.pendingMembership.targetOrderIndex &&
    (pendingBottomBoundaryLine === null || input.geometry.projectedDraggedTabCenter <= pendingBottomBoundaryLine)
  const sourceGroupTopExitLine = sourceGroupBoundary?.top !== null && sourceGroupBoundary?.top !== undefined
    ? sourceGroupBoundary.top + input.policy.topExitCenterInsetPx
    : null
  const sourceGroupTopReentryLine = sourceGroupBoundary?.top !== null && sourceGroupBoundary?.top !== undefined
    ? sourceGroupBoundary.top + input.policy.topReentryCenterInsetPx
    : null
  const shouldRespectTopExitBand =
    input.direction === 'up' ||
    input.memory.lastExitedGroupId === effectiveRawDropTarget.targetGroup?.groupId
  const shouldExitSameGroupTopMembership =
    input.sourceGroupId !== null &&
    activePreviewOrigin === 'source' &&
    sourceGroupTopExitLine !== null &&
    input.geometry.projectedDraggedTabCenter < sourceGroupTopExitLine &&
    (
      input.direction === 'up' ||
      effectiveRawDropTarget.targetGroup === null ||
      input.memory.lastExitedGroupId === input.sourceGroupId
    ) &&
    (
      effectiveRawDropTarget.targetGroup === null ||
      (
        effectiveRawDropTarget.targetGroup.groupId === input.sourceGroupId &&
        effectiveRawDropTarget.targetGroup.tabIndex === 0
      )
    )
  const shouldHoldExitedSourceGroupTop =
    input.sourceGroupId !== null &&
    input.memory.lastExitedGroupId === input.sourceGroupId &&
    sourceGroupTopReentryLine !== null &&
    input.geometry.projectedDraggedTabCenter < sourceGroupTopReentryLine &&
    (
      effectiveRawDropTarget.targetGroup === null ||
      effectiveRawDropTarget.targetGroup.groupId === input.sourceGroupId
    )
  const shouldExitSameGroupBottomMembership =
    input.sourceGroupId !== null &&
    input.direction === 'down' &&
    isSameGroupBottomBoundary &&
    sameGroupBottomBoundaryLine !== null &&
    input.geometry.projectedDraggedTabCenter > sameGroupBottomBoundaryLine &&
    (
      effectiveRawDropTarget.targetGroup?.groupId === input.sourceGroupId ||
      !effectiveRawDropTarget.targetGroup
    )
  const shouldGateSameGroupBottomEntry =
    input.sourceGroupId !== null &&
    activePreviewOrigin !== 'source' &&
    isSameGroupBottomBoundary &&
    boundaryGroupBottomInsertionIndex > 0 &&
    Boolean(effectiveRawDropTarget.targetGroup) &&
    sameGroupBottomBoundaryLine !== null &&
    input.geometry.projectedDraggedTabCenter > sameGroupBottomBoundaryLine
  const shouldUseSameGroupBottomRawTarget =
    input.sourceGroupId !== null &&
    activePreviewOrigin !== 'source' &&
    isSameGroupBottomBoundary &&
    input.rawDropTarget.targetGroup?.groupId === input.sourceGroupId &&
    sameGroupBottomBoundaryLine !== null &&
    input.geometry.projectedDraggedTabCenter <= sameGroupBottomBoundaryLine
  const shouldExitTopPassThroughMembership =
    activePreviewOrigin === 'target' &&
    shouldRespectTopExitBand &&
    Boolean(activePreviewGroup) &&
    input.pendingMembership?.targetGroupId === effectiveRawDropTarget.targetGroup?.groupId &&
    (input.pendingMembership?.targetGroupTabIndex ?? Number.MAX_SAFE_INTEGER) <= 0 &&
    effectiveRawDropTarget.targetGroup?.tabIndex === 0 &&
    targetGroupBoundary?.top !== null &&
    targetGroupBoundary?.top !== undefined &&
    input.geometry.projectedDraggedTabCenter < targetGroupBoundary.top + input.policy.topPassThroughExitCenterInsetPx

  let dropTarget: SidebarDropTarget
  let neutralReason: SidebarTabDragDecision['neutralReason'] = null
  if (
    shouldHoldCrossGroupNeutral ||
    shouldHoldExitedGroupNeutral ||
    shouldGateTopEntry ||
    shouldGateBottomEntry ||
    shouldGateSameGroupBottomEntry ||
    shouldExitBottomMembership ||
    shouldExitSameGroupTopMembership ||
    shouldHoldExitedSourceGroupTop ||
    shouldExitSameGroupBottomMembership ||
    shouldExitTopPassThroughMembership
  ) {
    dropTarget = {
      ...effectiveRawDropTarget,
      orderIndex: shouldGateSameGroupBottomEntry
        ? input.pendingMembership?.targetOrderIndex ?? input.rawDropTarget.orderIndex
        : effectiveRawDropTarget.orderIndex,
      targetGroup: null,
    }
    neutralReason = shouldHoldCrossGroupNeutral || shouldHoldExitedGroupNeutral || isCrossGroupHandoff
      ? 'cross-group'
      : 'exited-group'
  } else if (shouldHoldSameGroupUpwardPlacement && pendingMembership?.targetGroupId) {
    dropTarget = {
      ...effectiveRawDropTarget,
      orderIndex: pendingMembership.targetOrderIndex,
      targetGroup: {
        groupId: pendingMembership.targetGroupId,
        tabIndex: pendingMembership.targetGroupTabIndex ?? undefined,
      },
    }
  } else if (shouldKeepSameGroupBottomMembership && pendingMembership?.targetGroupId) {
    dropTarget = {
      ...effectiveRawDropTarget,
      orderIndex: pendingMembership.targetOrderIndex,
      targetGroup: {
        groupId: pendingMembership.targetGroupId,
        tabIndex: pendingMembership.targetGroupTabIndex ?? undefined,
      },
    }
  } else if (shouldKeepSameGroupCurrentSlotMembership && pendingMembership?.targetGroupId) {
    dropTarget = {
      ...effectiveRawDropTarget,
      orderIndex: pendingMembership.targetOrderIndex,
      targetGroup: {
        groupId: pendingMembership.targetGroupId,
        tabIndex: pendingMembership.targetGroupTabIndex ?? undefined,
      },
    }
  } else if ((shouldKeepTopMembership || shouldKeepBottomMembership || shouldKeepExternalGroupMembership || shouldKeepExternalBottomHoldMembership || shouldHoldBottomPlacement) && pendingMembership?.targetGroupId) {
    dropTarget = {
      ...effectiveRawDropTarget,
      targetGroup: {
        groupId: pendingMembership.targetGroupId,
        tabIndex: pendingMembership.targetGroupTabIndex ?? boundaryGroup?.tabIds.length,
      },
    }
  } else if (shouldUseSameGroupBottomRawTarget && input.rawDropTarget.targetGroup) {
    dropTarget = reconcileGroupDropTargetWithOrderIndex(input, input.rawDropTarget)
  } else {
    dropTarget = effectiveRawDropTarget
  }

  const exitedGroupId =
    isCrossGroupHandoff || shouldExitBottomMembership || shouldExitTopPassThroughMembership
      ? input.pendingMembership?.targetGroupId ?? null
      : shouldExitSameGroupTopMembership
        ? input.sourceGroupId
        : shouldExitSameGroupBottomMembership
          ? input.sourceGroupId
          : null
  const memory = { ...input.memory }
  if (exitedGroupId) {
    memory.lastExitedGroupId = exitedGroupId
    memory.lastExitedGroupDirection =
      shouldExitSameGroupTopMembership || shouldExitTopPassThroughMembership
        ? 'up'
        : input.direction
  } else if (dropTarget.targetGroup || hasClearedExitedGroupInDirection) {
    memory.lastExitedGroupId = null
    memory.lastExitedGroupDirection = null
  }

  const previewState = createSidebarDragPreviewState({
    direction: input.direction,
    dropTarget,
    lookup: input.lookup,
    neutralReason,
    pendingMembership: input.pendingMembership,
    sourceGroupId: input.sourceGroupId,
    tabGroups: input.tabGroups,
  })

  return {
    ...dropTarget,
    memory,
    neutralReason,
    previewState,
    previewShape: dropTarget.targetGroup ? 'grouped' : 'normal',
  }
}
