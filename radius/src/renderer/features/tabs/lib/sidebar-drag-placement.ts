import type {
  SidebarDragPreviewState,
  SidebarDropTarget,
  SidebarTabPreviewShape,
} from './sidebar-drag-model.ts'
import {
  resolvePreparedSidebarSlotDropTarget,
  type PreparedSidebarSlot,
  type SidebarSourceGroupPlaceholderSide,
} from './sidebar-layout-model.ts'
import type { SidebarPendingGroupDropProjection } from './sidebar-pending-group-drop.ts'

export type SidebarDragPlacement =
  | { kind: 'group'; groupId: string; orderIndex: number; tabIndex: number }
  | { kind: 'normal'; orderIndex: number }
  | { index: number | null; kind: 'pinned-tab' }
  | { kind: 'pinned-group'; groupId: string; orderIndex: number; tabIndex: number }
  | { kind: 'tearout' }

export type SidebarDragPlacementRect = {
  height: number
  width: number
  x: number
  y: number
} | null

export type SidebarDragPlacementSlotBand =
  | 'after-group'
  | 'before-group'
  | 'group-title'
  | 'inside-group-index'
  | 'outside'

export type SidebarDragPlacementSlotRegion =
  | { kind: 'after-group'; groupId: string }
  | { kind: 'before-group'; groupId: string }
  | { kind: 'group-header'; groupId: string }
  | { kind: 'inside-group-index'; groupId: string; tabIndex: number }
  | { kind: 'outside' }

export type PreparedSidebarDragPlacementSlot = {
  band: SidebarDragPlacementSlotBand
  dropTarget: SidebarDropTarget
  fromY: number
  key: string
  placement: SidebarDragPlacement
  region: SidebarDragPlacementSlotRegion
  sampleY: number
  toY: number
}

export type PreparedSidebarDragPlacementSlotTable = {
  draggedTabIds: readonly number[]
  slots: readonly PreparedSidebarDragPlacementSlot[]
}

const PLACEMENT_TABLE_EPSILON = 0.001

export function sidebarDragPlacementBackgroundGroupId(
  placement: SidebarDragPlacement | null,
): string | null {
  return placement?.kind === 'group' || placement?.kind === 'pinned-group'
    ? placement.groupId
    : null
}

export function sidebarDragPlacementIsInsideGroup(
  placement: SidebarDragPlacement | null,
): boolean {
  return sidebarDragPlacementBackgroundGroupId(placement) !== null
}

export function sidebarDragPlacementPreviewShape(
  placement: SidebarDragPlacement | null,
): SidebarTabPreviewShape {
  if (placement?.kind === 'pinned-tab') return 'pinned'
  return sidebarDragPlacementIsInsideGroup(placement) ? 'grouped' : 'normal'
}

export function sidebarDragPlacementKey(
  placement: SidebarDragPlacement | null,
): string {
  if (!placement) return 'none'
  if (placement.kind === 'normal') return `normal:${placement.orderIndex}`
  if (placement.kind === 'group') {
    return `group:${placement.groupId}:${placement.tabIndex}:${placement.orderIndex}`
  }
  if (placement.kind === 'pinned-tab') return `pinned-tab:${placement.index ?? 'none'}`
  if (placement.kind === 'pinned-group') {
    return `pinned-group:${placement.groupId}:${placement.tabIndex}:${placement.orderIndex}`
  }
  return 'tearout'
}

export function sidebarDropTargetEquals(
  left: SidebarDropTarget,
  right: SidebarDropTarget,
): boolean {
  return (
    left.orderIndex === right.orderIndex &&
    (left.targetGroup?.groupId ?? null) === (right.targetGroup?.groupId ?? null) &&
    (left.targetGroup?.tabIndex ?? null) === (right.targetGroup?.tabIndex ?? null)
  )
}

function sidebarDropTargetKey(dropTarget: SidebarDropTarget): string {
  return [
    dropTarget.orderIndex,
    dropTarget.targetGroup?.groupId ?? 'none',
    dropTarget.targetGroup?.tabIndex ?? 'none',
  ].join(':')
}

function preparedSlotGroupId<TabEntry extends { slotId: string }>(
  slot: PreparedSidebarSlot<TabEntry>,
): string | null {
  return slot.kind === 'group-title-slot' || slot.kind === 'group-tab-slot'
    ? slot.group.id
    : null
}

type PreparedPlacementGroupRange = {
  bottom: number
  groupId: string
  titleBottom: number
  titleTop: number
  top: number
}

function buildPreparedPlacementGroupRanges<TabEntry extends { slotId: string }>(
  slots: readonly PreparedSidebarSlot<TabEntry>[],
): PreparedPlacementGroupRange[] {
  const ranges = new Map<string, PreparedPlacementGroupRange>()

  for (const slot of slots) {
    const groupId = preparedSlotGroupId(slot)
    if (!groupId) continue

    const previous = ranges.get(groupId)
    const next: PreparedPlacementGroupRange = previous
      ? {
          ...previous,
          bottom: Math.max(previous.bottom, slot.rect.bottom),
          top: Math.min(previous.top, slot.rect.top),
        }
      : {
          bottom: slot.rect.bottom,
          groupId,
          titleBottom: slot.rect.bottom,
          titleTop: slot.rect.top,
          top: slot.rect.top,
        }

    if (slot.kind === 'group-title-slot') {
      next.titleBottom = slot.rect.bottom
      next.titleTop = slot.rect.top
    }

    ranges.set(groupId, next)
  }

  return [...ranges.values()].sort((left, right) => left.top - right.top)
}

export function sidebarDragPlacementSlotBandFromRegion(
  region: SidebarDragPlacementSlotRegion,
): SidebarDragPlacementSlotBand {
  if (region.kind === 'group-header') return 'group-title'
  return region.kind
}

export function sidebarDragPlacementSlotRegionGroupId(
  region: SidebarDragPlacementSlotRegion | null,
): string | null {
  return region && region.kind !== 'outside' ? region.groupId : null
}

export function sidebarDragPlacementSlotRegionIsInsideGroup(
  region: SidebarDragPlacementSlotRegion | null,
): boolean {
  return region?.kind === 'group-header' || region?.kind === 'inside-group-index'
}

export function sidebarDragPlacementSlotRegionKey(
  region: SidebarDragPlacementSlotRegion,
): string {
  if (region.kind === 'outside') return 'outside'
  if (region.kind === 'inside-group-index') {
    return `${region.kind}:${region.groupId}:${region.tabIndex}`
  }
  return `${region.kind}:${region.groupId}`
}

function addPlacementTableBoundary(boundaries: number[], value: number) {
  if (Number.isFinite(value)) boundaries.push(value)
}

function sortedUniquePlacementBoundaries(boundaries: readonly number[]): number[] {
  const sorted = [...boundaries].sort((left, right) => left - right)
  const unique: number[] = []
  for (const boundary of sorted) {
    const previous = unique[unique.length - 1]
    if (previous === undefined || Math.abs(previous - boundary) > PLACEMENT_TABLE_EPSILON) {
      unique.push(boundary)
    }
  }
  return unique
}

function samplePlacementInterval(fromY: number, toY: number): number {
  if (!Number.isFinite(fromY) && !Number.isFinite(toY)) return 0
  if (!Number.isFinite(fromY)) return toY - 1
  if (!Number.isFinite(toY)) return fromY + 1
  return fromY + (toY - fromY) / 2
}

function resolveOutsidePlacementSlotRegion(
  groupRanges: readonly PreparedPlacementGroupRange[],
  sampleY: number,
): SidebarDragPlacementSlotRegion {
  let closest:
    | { distance: number; region: SidebarDragPlacementSlotRegion }
    | null = null

  for (const range of groupRanges) {
    if (sampleY >= range.titleTop && sampleY <= range.titleBottom) {
      return { groupId: range.groupId, kind: 'group-header' }
    }

    const candidate =
      sampleY < range.top
        ? {
            distance: range.top - sampleY,
            region: { groupId: range.groupId, kind: 'before-group' } satisfies SidebarDragPlacementSlotRegion,
          }
        : sampleY > range.bottom
          ? {
              distance: sampleY - range.bottom,
              region: { groupId: range.groupId, kind: 'after-group' } satisfies SidebarDragPlacementSlotRegion,
            }
          : null

    if (candidate && (!closest || candidate.distance < closest.distance)) {
      closest = candidate
    }
  }

  return closest?.region ?? { kind: 'outside' }
}

function resolvePlacementSlotRegion(input: {
  groupRanges: readonly PreparedPlacementGroupRange[]
  placement: SidebarDragPlacement
  sampleY: number
}): SidebarDragPlacementSlotRegion {
  const placement = input.placement
  if (placement.kind !== 'group' && placement.kind !== 'pinned-group') {
    return resolveOutsidePlacementSlotRegion(input.groupRanges, input.sampleY)
  }

  const groupRange = input.groupRanges.find((range) => range.groupId === placement.groupId)
  if (!groupRange) {
    return {
      groupId: placement.groupId,
      kind: 'inside-group-index',
      tabIndex: placement.tabIndex,
    }
  }

  if (input.sampleY < groupRange.top) {
    return { groupId: placement.groupId, kind: 'before-group' }
  }
  if (input.sampleY > groupRange.bottom) {
    return { groupId: placement.groupId, kind: 'after-group' }
  }

  if (input.sampleY <= groupRange.titleBottom && placement.tabIndex <= 0) {
    return { groupId: placement.groupId, kind: 'group-header' }
  }
  return {
    groupId: placement.groupId,
    kind: 'inside-group-index',
    tabIndex: placement.tabIndex,
  }
}

export function buildPreparedSidebarDragPlacementSlotTable<TabEntry extends { slotId: string }>(
  input: {
    allowedCollapsedGroupId?: string | null
    bottomExitBufferPx: number
    bottomExitGroupId?: string | null
    canDropOnGroupTitle?: (slot: Extract<PreparedSidebarSlot<TabEntry>, { kind: 'group-title-slot' }>) => boolean
    draggedSlotBoundaryOffsetPx: number
    draggedTabIds: readonly number[]
    groupTitleTopEntryInsetPx: number
    isPinnedGroupId?: (groupId: string) => boolean
    slots: readonly PreparedSidebarSlot<TabEntry>[]
  },
): PreparedSidebarDragPlacementSlotTable {
  const boundaries: number[] = []
  for (const slot of input.slots) {
    const rect = slot.rect
    addPlacementTableBoundary(boundaries, rect.top)
    addPlacementTableBoundary(boundaries, rect.bottom)
    addPlacementTableBoundary(boundaries, rect.top + rect.height / 2)
    addPlacementTableBoundary(boundaries, rect.bottom + input.bottomExitBufferPx)
    addPlacementTableBoundary(boundaries, rect.top + input.draggedSlotBoundaryOffsetPx)
    if (slot.kind === 'group-title-slot') {
      addPlacementTableBoundary(boundaries, rect.top + input.groupTitleTopEntryInsetPx)
    }
  }

  const sortedBoundaries = sortedUniquePlacementBoundaries(boundaries)
  const edges = [
    Number.NEGATIVE_INFINITY,
    ...sortedBoundaries,
    Number.POSITIVE_INFINITY,
  ]
  const slots: PreparedSidebarDragPlacementSlot[] = []
  const groupRanges = buildPreparedPlacementGroupRanges(input.slots)

  for (let index = 0; index < edges.length - 1; index += 1) {
    const fromY = edges[index]
    const toY = edges[index + 1]
    if (toY - fromY <= PLACEMENT_TABLE_EPSILON) continue

    const sampleY = samplePlacementInterval(fromY, toY)
    const dropTarget = resolvePreparedSidebarSlotDropTarget({
      allowedCollapsedGroupId: input.allowedCollapsedGroupId ?? null,
      bottomExitBufferPx: input.bottomExitBufferPx,
      bottomExitGroupId: input.bottomExitGroupId ?? null,
      canDropOnGroupTitle: input.canDropOnGroupTitle,
      draggedSlotBoundaryOffsetPx: input.draggedSlotBoundaryOffsetPx,
      draggedTabIds: input.draggedTabIds,
      groupTitleTopEntryInsetPx: input.groupTitleTopEntryInsetPx,
      pointerClientY: sampleY,
      slots: input.slots,
    })
    const placement = sidebarDragPlacementFromDropTarget({
      dropTarget,
      isPinnedGroupId: input.isPinnedGroupId,
    })
    const region = resolvePlacementSlotRegion({
      groupRanges,
      placement,
      sampleY,
    })
    const key = [
      sidebarDragPlacementKey(placement),
      sidebarDropTargetKey(dropTarget),
      sidebarDragPlacementSlotRegionKey(region),
    ].join(':')
    const previous = slots[slots.length - 1]
    if (previous?.key === key) {
      slots[slots.length - 1] = {
        ...previous,
        toY,
      }
      continue
    }
    slots.push({
      band: sidebarDragPlacementSlotBandFromRegion(region),
      dropTarget,
      fromY,
      key,
      placement,
      region,
      sampleY,
      toY,
    })
  }

  return {
    draggedTabIds: [...input.draggedTabIds],
    slots,
  }
}

export function resolvePreparedSidebarDragPlacementSlot(
  table: PreparedSidebarDragPlacementSlotTable,
  pointerClientY: number,
): PreparedSidebarDragPlacementSlot | null {
  const slots = table.slots
  if (slots.length === 0) return null

  let low = 0
  let high = slots.length - 1
  while (low <= high) {
    const mid = Math.floor((low + high) / 2)
    const slot = slots[mid]
    if (pointerClientY < slot.fromY) {
      high = mid - 1
      continue
    }
    if (pointerClientY >= slot.toY) {
      low = mid + 1
      continue
    }
    return slot
  }

  return pointerClientY < slots[0].fromY ? slots[0] : slots[slots.length - 1]
}

export function sidebarDragPlacementFromDropTarget(input: {
  dropTarget: SidebarDropTarget
  isPinnedGroupId?: (groupId: string) => boolean
}): SidebarDragPlacement {
  const targetGroup = input.dropTarget.targetGroup
  if (!targetGroup) {
    return {
      kind: 'normal',
      orderIndex: input.dropTarget.orderIndex,
    }
  }

  const groupId = targetGroup.groupId
  const tabIndex = targetGroup.tabIndex ?? 0
  return {
    groupId,
    kind: input.isPinnedGroupId?.(groupId) ? 'pinned-group' : 'group',
    orderIndex: input.dropTarget.orderIndex,
    tabIndex,
  }
}

export function sidebarDragPlacementPreviewState(input: {
  direction: 'down' | 'up'
  placement: SidebarDragPlacement
  sourceGroupId: string | null
}): SidebarDragPreviewState | null {
  if (input.placement.kind === 'group' || input.placement.kind === 'pinned-group') {
    return {
      direction: input.direction,
      kind: 'insideGroup',
      sourceGroupId: input.sourceGroupId,
      targetGroupId: input.placement.groupId,
      targetGroupTabIndex: input.placement.tabIndex,
      targetOrderIndex: input.placement.orderIndex,
    }
  }
  if (input.placement.kind === 'normal') {
    return {
      direction: input.direction,
      kind: 'outside',
      sourceGroupId: input.sourceGroupId,
      targetGroupId: null,
      targetGroupTabIndex: null,
      targetOrderIndex: input.placement.orderIndex,
    }
  }
  return null
}

export function sidebarDragPlacementToPendingGroupDrop(input: {
  direction: 'down' | 'up'
  placement: SidebarDragPlacement
  requiresStructuralProjection?: boolean
  sourceGroupId: string | null
  sourceGroupPlaceholderSide?: SidebarSourceGroupPlaceholderSide | null
  tabId: number
  tabIds: readonly number[]
  targetRect: SidebarDragPlacementRect
}): SidebarPendingGroupDropProjection | null {
  if (input.placement.kind !== 'normal' &&
      input.placement.kind !== 'group' &&
      input.placement.kind !== 'pinned-group') {
    return null
  }

  const previewState = sidebarDragPlacementPreviewState({
    direction: input.direction,
    placement: input.placement,
    sourceGroupId: input.sourceGroupId,
  })
  const targetGroupId =
    input.placement.kind === 'group' || input.placement.kind === 'pinned-group'
      ? input.placement.groupId
      : null
  const targetGroupTabIndex =
    input.placement.kind === 'group' || input.placement.kind === 'pinned-group'
      ? input.placement.tabIndex
      : null

  const pendingGroupDrop: SidebarPendingGroupDropProjection = {
    previewState: previewState ?? undefined,
    sourceGroupId: input.sourceGroupId,
    tabId: input.tabId,
    tabIds: [...input.tabIds],
    targetGroupId,
    targetGroupTabIndex,
    targetOrderIndex: input.placement.orderIndex,
    targetRect: input.targetRect,
  }
  if (input.sourceGroupPlaceholderSide !== undefined) {
    pendingGroupDrop.sourceGroupPlaceholderSide = input.sourceGroupPlaceholderSide
  }
  if (input.requiresStructuralProjection) {
    pendingGroupDrop.requiresStructuralProjection = true
  }
  return pendingGroupDrop
}
