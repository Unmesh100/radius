export type SplitAxis = 'horizontal' | 'vertical'
export type SplitDirection = 'left' | 'right' | 'up' | 'down'

export interface TabSlotLeaf {
  readonly kind: 'leaf'
  readonly id: string
  readonly tabId: number
  readonly metadata?: unknown
}

export interface TabSlotSplit {
  readonly kind: 'split'
  readonly id: string
  readonly axis: SplitAxis
  readonly children: readonly TabSlotNode[]
  readonly sizes?: readonly number[]
  readonly metadata?: unknown
}

export type TabSlotNode = TabSlotLeaf | TabSlotSplit

export interface TabSlot {
  readonly id: string
  readonly root: TabSlotNode
  readonly metadata?: unknown
}

export interface TabSlotsState {
  readonly slots: readonly TabSlot[]
  readonly activeSlotId: string | null
  readonly focusedCellId: string | null
}

export interface TabSlotView {
  readonly slotId: string
  readonly root: TabSlotNode
  readonly leaves: readonly TabSlotLeaf[]
  readonly active: boolean
  readonly split: boolean
}

export const EMPTY_TAB_SLOTS: TabSlotsState = {
  slots: [],
  activeSlotId: null,
  focusedCellId: null,
}

function cloneLayoutMetadata(metadata: unknown): unknown {
  if (metadata === undefined || metadata === null) return metadata
  try {
    return JSON.parse(JSON.stringify(metadata)) as unknown
  } catch {
    return undefined
  }
}

export function cloneTabSlotNode(node: TabSlotNode): TabSlotNode {
  if (node.kind === 'leaf') {
    return {
      kind: 'leaf',
      id: node.id,
      tabId: node.tabId,
      ...(node.metadata !== undefined ? { metadata: cloneLayoutMetadata(node.metadata) } : {}),
    }
  }
  return {
    kind: 'split',
    id: node.id,
    axis: node.axis,
    children: node.children.map(cloneTabSlotNode),
    ...(node.sizes ? { sizes: [...node.sizes] } : {}),
    ...(node.metadata !== undefined ? { metadata: cloneLayoutMetadata(node.metadata) } : {}),
  }
}

export function cloneTabSlotsState(layout: TabSlotsState | null | undefined): TabSlotsState {
  if (!layout) return EMPTY_TAB_SLOTS
  return {
    slots: layout.slots.map((slot) => ({
      id: slot.id,
      root: cloneTabSlotNode(slot.root),
      ...(slot.metadata !== undefined ? { metadata: cloneLayoutMetadata(slot.metadata) } : {}),
    })),
    activeSlotId: layout.activeSlotId,
    focusedCellId: layout.focusedCellId,
  }
}

function tabSlotNodesEqual(left: TabSlotNode, right: TabSlotNode): boolean {
  if (left === right) return true
  if (left.kind !== right.kind) return false
  if (left.id !== right.id) return false
  if (left.kind === 'leaf') {
    return right.kind === 'leaf' && left.tabId === right.tabId
  }
  if (right.kind !== 'split') return false
  if (left.axis !== right.axis) return false
  if (Boolean(left.sizes) !== Boolean(right.sizes)) return false
  if (left.sizes && right.sizes && !shallowEqualNumberArrays(left.sizes, right.sizes)) return false
  if (left.children.length !== right.children.length) return false
  return left.children.every((child, index) => tabSlotNodesEqual(child, right.children[index]))
}

export function tabSlotsStateEqual(left: TabSlotsState, right: TabSlotsState): boolean {
  if (left === right) return true
  if (left.activeSlotId !== right.activeSlotId || left.focusedCellId !== right.focusedCellId) return false
  if (left.slots.length !== right.slots.length) return false
  return left.slots.every((slot, index) => {
    const other = right.slots[index]
    return slot.id === other.id && tabSlotNodesEqual(slot.root, other.root)
  })
}

function directionToAxis(direction: SplitDirection): SplitAxis {
  return direction === 'left' || direction === 'right' ? 'horizontal' : 'vertical'
}

function insertAfterFocused(direction: SplitDirection): boolean {
  return direction === 'right' || direction === 'down'
}

function oppositeSplitDirection(direction: SplitDirection): SplitDirection {
  switch (direction) {
    case 'left':
      return 'right'
    case 'right':
      return 'left'
    case 'up':
      return 'down'
    case 'down':
      return 'up'
  }
}

function createLeaf(tabId: number): TabSlotLeaf {
  return { kind: 'leaf', id: makeCellId(), tabId }
}

export function makeSingleTabSlot(tabId: number): TabSlot {
  const leaf = createLeaf(tabId)
  return { id: makeSlotId(), root: leaf }
}

export function flattenLeaves(node: TabSlotNode): TabSlotLeaf[] {
  if (node.kind === 'leaf') return [node]
  return node.children.flatMap(flattenLeaves)
}

export function visibleTabIds(node: TabSlotNode): number[] {
  return flattenLeaves(node).map((leaf) => leaf.tabId)
}

/** Preserve split-slot identity while projecting native strip order. */
export function orderTabSlotsByTabIds(
  state: TabSlotsState,
  orderedTabIds: readonly number[],
): TabSlotsState {
  const orderRank = new Map(orderedTabIds.map((tabId, index) => [tabId, index]))
  const rankedSlots = state.slots.map((slot, originalIndex) => {
    const slotRank = Math.min(
      ...visibleTabIds(slot.root).map((tabId) => orderRank.get(tabId) ?? Number.MAX_SAFE_INTEGER),
    )
    return { slot, originalIndex, slotRank }
  })
  return {
    ...state,
    slots: rankedSlots
      .sort((left, right) => left.slotRank - right.slotRank || left.originalIndex - right.originalIndex)
      .map((entry) => entry.slot),
  }
}

export function expandTabIdsToContainingSplitSlots(
  state: TabSlotsState,
  tabIds: readonly number[],
  orderedTabIds?: readonly number[],
): number[] {
  const expanded = new Set<number>()
  for (const tabId of tabIds) {
    const slot = findSlotContainingTab(state, tabId)
    const slotTabIds = slot ? visibleTabIds(slot.root) : [tabId]
    for (const slotTabId of slotTabIds) {
      expanded.add(slotTabId)
    }
  }

  const preferredOrder = orderedTabIds ?? state.slots.flatMap((slot) => visibleTabIds(slot.root))
  const ordered = preferredOrder.filter((tabId) => expanded.has(tabId))
  const missing = Array.from(expanded).filter((tabId) => !ordered.includes(tabId))
  return [...ordered, ...missing]
}

export function findLeaf(node: TabSlotNode, cellId: string | null): TabSlotLeaf | null {
  if (!cellId) return null
  if (node.kind === 'leaf') return node.id === cellId ? node : null
  for (const child of node.children) {
    const found = findLeaf(child, cellId)
    if (found) return found
  }
  return null
}

export function findLeafByTabId(node: TabSlotNode, tabId: number): TabSlotLeaf | null {
  if (node.kind === 'leaf') return node.tabId === tabId ? node : null
  for (const child of node.children) {
    const found = findLeafByTabId(child, tabId)
    if (found) return found
  }
  return null
}

export function findSlotById(state: TabSlotsState, slotId: string | null): TabSlot | null {
  if (!slotId) return null
  return state.slots.find((slot) => slot.id === slotId) ?? null
}

export function findSlotContainingTab(state: TabSlotsState, tabId: number): TabSlot | null {
  return state.slots.find((slot) => Boolean(findLeafByTabId(slot.root, tabId))) ?? null
}

export function findSlotContainingCell(state: TabSlotsState, cellId: string | null): TabSlot | null {
  if (!cellId) return null
  return state.slots.find((slot) => Boolean(findLeaf(slot.root, cellId))) ?? null
}

export function activeSlot(state: TabSlotsState): TabSlot | null {
  return findSlotById(state, state.activeSlotId)
}

export function focusedLeaf(state: TabSlotsState): TabSlotLeaf | null {
  const slot = findSlotContainingCell(state, state.focusedCellId) ?? activeSlot(state)
  if (!slot) return null
  return findLeaf(slot.root, state.focusedCellId) ?? flattenLeaves(slot.root)[0] ?? null
}

export function tabSlotsFromTabIds(
  tabIds: readonly number[],
  activeTabId: number | null,
  previous: TabSlotsState = EMPTY_TAB_SLOTS,
): TabSlotsState {
  const tabIdSet = new Set(tabIds)
  const preservedByTabId = new Map<number, TabSlot>()

  for (const slot of previous.slots) {
    const leaves = flattenLeaves(slot.root)
    const survivingLeaves = leaves.filter((leaf) => tabIdSet.has(leaf.tabId))
    if (survivingLeaves.length === 0) continue
    const root = pruneNodeToTabIds(slot.root, tabIdSet)
    if (!root) continue
    const preservedSlot = { ...slot, root }
    for (const leaf of survivingLeaves) {
      preservedByTabId.set(leaf.tabId, preservedSlot)
    }
  }

  const preserved: TabSlot[] = []
  const emittedSlotIds = new Set<string>()
  for (const tabId of tabIds) {
    const slot = preservedByTabId.get(tabId)
    if (!slot) {
      preserved.push(makeSingleTabSlot(tabId))
      continue
    }
    if (emittedSlotIds.has(slot.id)) continue
    emittedSlotIds.add(slot.id)
    preserved.push(slot)
  }

  let activeSlotId = previous.activeSlotId
  let focusedCellId = previous.focusedCellId
  const activeTabSlot = activeTabId === null ? null : preserved.find((slot) => Boolean(findLeafByTabId(slot.root, activeTabId)))
  const activeTabLeaf = activeTabId !== null && activeTabSlot ? findLeafByTabId(activeTabSlot.root, activeTabId) : null

  if (activeTabSlot && activeTabLeaf) {
    activeSlotId = activeTabSlot.id
    focusedCellId = activeTabLeaf.id
  } else if (!activeSlotId || !preserved.some((slot) => slot.id === activeSlotId)) {
    activeSlotId = activeTabSlot?.id ?? preserved[0]?.id ?? null
  }

  if (!focusedCellId || !preserved.some((slot) => Boolean(findLeaf(slot.root, focusedCellId)))) {
    const activeSlot = activeSlotId
      ? findSlotById({ slots: preserved, activeSlotId, focusedCellId: null }, activeSlotId)
      : null
    focusedCellId =
      activeTabLeaf?.id ??
      (activeSlot ? flattenLeaves(activeSlot.root)[0]?.id : null) ??
      null
  }

  const next = { slots: preserved, activeSlotId, focusedCellId }
  return tabSlotsStateEqual(previous, next) ? previous : next
}

export function splitFocusedCellWithTab(
  state: TabSlotsState,
  tabId: number,
  direction: SplitDirection = 'right',
): TabSlotsState {
  const sourceSlot = findSlotContainingCell(state, state.focusedCellId) ?? activeSlot(state)
  if (!sourceSlot) return state

  const existingSlot = findSlotContainingTab(state, tabId)
  const existingLeaf = existingSlot ? findLeafByTabId(existingSlot.root, tabId) : null
  if (existingLeaf?.id === state.focusedCellId) return state

  const stateWithoutTab = existingSlot
    ? removeTabFromSlots(state, tabId, { closeEmptyWindow: false }).state
    : state
  const nextSourceSlot = findSlotById(stateWithoutTab, sourceSlot.id)
  if (!nextSourceSlot) return stateWithoutTab

  const newLeaf = existingLeaf ?? createLeaf(tabId)
  const split = splitLeafInNode(nextSourceSlot.root, state.focusedCellId, newLeaf, direction)
  if (!split.changed) return stateWithoutTab

  return {
    ...stateWithoutTab,
    slots: stateWithoutTab.slots.map((slot) =>
      slot.id === nextSourceSlot.id ? { ...slot, root: split.node } : slot,
    ),
    activeSlotId: nextSourceSlot.id,
    focusedCellId: newLeaf.id,
  }
}

/**
 * Split the focused cell so the existing focused tab keeps the `focusedSide`
 * half and `newTabId` takes the opposite half.
 *
 * Drag-out drops where the dragged tab stays anchored (self-drop / same-split)
 * create a fresh blank partner tab. The native drop intent names the side the
 * dragged (focused) tab should occupy, so the partner must land opposite it.
 * Encapsulating that inversion here keeps callers stating intent instead of
 * flipping a raw direction.
 */
export function splitFocusedCellPlacingFocusedTab(
  state: TabSlotsState,
  newTabId: number,
  focusedSide: SplitDirection,
): TabSlotsState {
  return splitFocusedCellWithTab(state, newTabId, oppositeSplitDirection(focusedSide))
}

export function splitTabWithAnchorTab(
  state: TabSlotsState,
  tabId: number,
  anchorTabId: number,
  direction: SplitDirection = 'right',
): TabSlotsState {
  if (tabId === anchorTabId) return state

  const anchorSlot = findSlotContainingTab(state, anchorTabId)
  const anchorLeaf = anchorSlot ? findLeafByTabId(anchorSlot.root, anchorTabId) : null
  if (!anchorSlot || !anchorLeaf) return state

  const existingSlot = findSlotContainingTab(state, tabId)
  const existingLeaf = existingSlot ? findLeafByTabId(existingSlot.root, tabId) : null
  const stateWithoutTab = existingSlot
    ? removeTabFromSlots(state, tabId, { closeEmptyWindow: false }).state
    : state
  const nextAnchorSlot = findSlotById(stateWithoutTab, anchorSlot.id)
  if (!nextAnchorSlot) return stateWithoutTab

  const newLeaf = existingLeaf ?? createLeaf(tabId)
  const split = splitLeafInNode(nextAnchorSlot.root, anchorLeaf.id, newLeaf, direction)
  if (!split.changed) return stateWithoutTab

  return {
    ...stateWithoutTab,
    slots: stateWithoutTab.slots.map((slot) =>
      slot.id === nextAnchorSlot.id ? { ...slot, root: split.node } : slot,
    ),
    activeSlotId: nextAnchorSlot.id,
    focusedCellId: newLeaf.id,
  }
}

export function setActiveCell(state: TabSlotsState, cellId: string): TabSlotsState {
  const slot = findSlotContainingCell(state, cellId)
  if (!slot) return state
  if (state.activeSlotId === slot.id && state.focusedCellId === cellId) return state
  return { ...state, activeSlotId: slot.id, focusedCellId: cellId }
}

export function setActiveTab(state: TabSlotsState, tabId: number): TabSlotsState {
  const slot = findSlotContainingTab(state, tabId)
  if (!slot) return state
  const leaf = findLeafByTabId(slot.root, tabId)
  const focusedCellId = leaf?.id ?? state.focusedCellId
  if (state.activeSlotId === slot.id && state.focusedCellId === focusedCellId) return state
  return { ...state, activeSlotId: slot.id, focusedCellId }
}

export function moveTabIdBlock(
  orderedTabIds: readonly number[],
  blockTabIds: readonly number[],
  toIndex: number,
): number[] {
  const blockSet = new Set(blockTabIds)
  const liveBlockTabIds = orderedTabIds.filter((tabId) => blockSet.has(tabId))
  if (liveBlockTabIds.length === 0) return [...orderedTabIds]

  const remainingTabIds = orderedTabIds.filter((tabId) => !blockSet.has(tabId))
  const targetIndex = Math.max(0, Math.min(remainingTabIds.length, Math.floor(toIndex)))
  return [
    ...remainingTabIds.slice(0, targetIndex),
    ...liveBlockTabIds,
    ...remainingTabIds.slice(targetIndex),
  ]
}

export function removeTabFromSlots(
  state: TabSlotsState,
  tabId: number,
  _options: { closeEmptyWindow?: boolean } = {},
): { state: TabSlotsState; removedCellId: string | null; removedSlotId: string | null } {
  const slotIndex = state.slots.findIndex((slot) => Boolean(findLeafByTabId(slot.root, tabId)))
  if (slotIndex < 0) {
    return { state, removedCellId: null, removedSlotId: null }
  }

  const slot = state.slots[slotIndex]
  const removedLeaf = findLeafByTabId(slot.root, tabId)
  const nextRoot = removeLeafFromNode(slot.root, tabId)
  const slots = state.slots.slice()
  let removedSlotId: string | null = null

  if (nextRoot) {
    slots[slotIndex] = { ...slot, root: nextRoot }
  } else {
    slots.splice(slotIndex, 1)
    removedSlotId = slot.id
  }

  let activeSlotId = state.activeSlotId
  let focusedCellId = state.focusedCellId
  if (removedSlotId && activeSlotId === removedSlotId) {
    activeSlotId = slots[slotIndex]?.id ?? slots[slotIndex - 1]?.id ?? slots[0]?.id ?? null
  }
  if (focusedCellId === removedLeaf?.id || !slots.some((candidate) => Boolean(findLeaf(candidate.root, focusedCellId)))) {
    const fallbackSlot = findSlotById({ slots, activeSlotId, focusedCellId: null }, activeSlotId)
    focusedCellId = fallbackSlot ? flattenLeaves(fallbackSlot.root)[0]?.id ?? null : null
  }

  return {
    state: { slots, activeSlotId, focusedCellId },
    removedCellId: removedLeaf?.id ?? null,
    removedSlotId,
  }
}

/**
 * Remove closed tabs while keeping the mounted active viewport identity for
 * the common singleton-to-singleton successor handoff. The tab structure
 * still follows the surviving native order; only renderer-owned slot/cell
 * keys are transferred from the closed active singleton to its successor.
 */
export function closeTabsPreservingActiveSlotIdentity(
  state: TabSlotsState,
  closedTabIds: readonly number[],
  orderedTabIds: readonly number[],
  activeTabId: number | null,
): TabSlotsState {
  const closed = new Set(closedTabIds)
  const previousActiveSlot = activeSlot(state)
  const previousActiveLeaves = previousActiveSlot ? flattenLeaves(previousActiveSlot.root) : []
  const previousFocusedLeaf = previousActiveSlot
    ? findLeaf(previousActiveSlot.root, state.focusedCellId) ?? previousActiveLeaves[0] ?? null
    : null

  let next = state
  for (const tabId of closed) {
    next = removeTabFromSlots(next, tabId, { closeEmptyWindow: false }).state
  }
  next = tabSlotsFromTabIds(orderedTabIds, activeTabId, next)

  const previousActiveSingletonClosed =
    previousActiveSlot !== null &&
    previousActiveLeaves.length === 1 &&
    previousFocusedLeaf !== null &&
    closed.has(previousFocusedLeaf.tabId)
  if (!previousActiveSingletonClosed || activeTabId === null) return next

  const successorSlot = findSlotContainingTab(next, activeTabId)
  if (!successorSlot) return next
  const successorLeaves = flattenLeaves(successorSlot.root)
  if (successorLeaves.length !== 1) return next
  const successorLeaf = successorLeaves[0]
  const slots = next.slots.map((slot) => slot.id === successorSlot.id
    ? {
        ...slot,
        id: previousActiveSlot.id,
        root: {
          ...successorLeaf,
          id: previousFocusedLeaf.id,
        },
      }
    : slot)
  const projected = {
    slots,
    activeSlotId: previousActiveSlot.id,
    focusedCellId: previousFocusedLeaf.id,
  }
  return tabSlotsStateEqual(state, projected) ? state : projected
}

export function detachTabsPreservingSplitSlots(
  state: TabSlotsState,
  tabIds: readonly number[],
  orderedTabIds: readonly number[],
  activeTabId: number | null,
): TabSlotsState {
  const detachedTabIds = new Set(tabIds)
  if (detachedTabIds.size === 0) return tabSlotsFromTabIds(orderedTabIds, activeTabId, state)

  const slots: TabSlot[] = []
  for (const slot of state.slots) {
    const leaves = flattenLeaves(slot.root)
    const hasDetachedTab = leaves.some((leaf) => detachedTabIds.has(leaf.tabId))
    if (!hasDetachedTab) {
      slots.push(slot)
      continue
    }

    const slotTabIds = new Set(leaves.map((leaf) => leaf.tabId))
    const keptTabIds = new Set(Array.from(slotTabIds).filter((tabId) => !detachedTabIds.has(tabId)))
    const detachedRoot = pruneNodeToTabIds(slot.root, detachedTabIds)
    const keptRoot = pruneNodeToTabIds(slot.root, keptTabIds)

    if (detachedRoot && !keptRoot) {
      slots.push(detachedRoot === slot.root ? slot : { ...slot, root: detachedRoot })
      continue
    }

    if (detachedRoot) {
      slots.push({ id: makeSlotId(), root: detachedRoot })
    }
    if (keptRoot) {
      slots.push({ ...slot, root: keptRoot })
    }
  }

  return tabSlotsFromTabIds(orderedTabIds, activeTabId, { ...state, slots })
}

export function tabToActivateAfterClosingTabSlot(
  state: TabSlotsState,
  tabId: number,
  orderedTabIds: readonly number[],
): number | null {
  const tabIndex = orderedTabIds.indexOf(tabId)
  const fallbackTabId = tabIndex < 0
    ? orderedTabIds[0] ?? null
    : orderedTabIds[tabIndex + 1] ?? orderedTabIds[tabIndex - 1] ?? null
  const slot = findSlotContainingTab(state, tabId)
  if (!slot) return fallbackTabId

  const leaves = flattenLeaves(slot.root)
  if (leaves.length <= 1) return fallbackTabId

  const leafIndex = leaves.findIndex((leaf) => leaf.tabId === tabId)
  if (leafIndex < 0) return fallbackTabId

  return leaves[leafIndex + 1]?.tabId ?? leaves[leafIndex - 1]?.tabId ?? fallbackTabId
}

export function tabSlotViews(state: TabSlotsState): TabSlotView[] {
  return state.slots.map((slot) => {
    const leaves = flattenLeaves(slot.root)
    return {
      slotId: slot.id,
      root: slot.root,
      leaves,
      active: slot.id === state.activeSlotId,
      split: leaves.length > 1,
    }
  })
}

function pruneNodeToTabIds(node: TabSlotNode, tabIds: Set<number>): TabSlotNode | null {
  if (node.kind === 'leaf') return tabIds.has(node.tabId) ? node : null
  return normalizeSplit({
    ...node,
    children: node.children
      .map((child) => pruneNodeToTabIds(child, tabIds))
      .filter((child): child is TabSlotNode => Boolean(child)),
  })
}

function removeLeafFromNode(node: TabSlotNode, tabId: number): TabSlotNode | null {
  if (node.kind === 'leaf') return node.tabId === tabId ? null : node
  return normalizeSplit({
    ...node,
    children: node.children
      .map((child) => removeLeafFromNode(child, tabId))
      .filter((child): child is TabSlotNode => Boolean(child)),
  })
}

/**
 * Replace the `sizes` array on the split node identified by `splitId`,
 * if any. Sizes are stored on the split itself so the resize survives
 * re-renders, HMR, and tear-out/recombine -- branch-local React state
 * would reset on every remount.
 */
export function setSplitSizes(
  state: TabSlotsState,
  splitId: string,
  sizes: readonly number[],
): TabSlotsState {
  let touched = false
  const slots = state.slots.map((slot) => {
    const nextRoot = setSplitSizesInNode(slot.root, splitId, sizes)
    if (nextRoot === slot.root) return slot
    touched = true
    return { ...slot, root: nextRoot }
  })
  if (!touched) return state
  return { ...state, slots }
}

function setSplitSizesInNode(
  node: TabSlotNode,
  splitId: string,
  sizes: readonly number[],
): TabSlotNode {
  if (node.kind === 'leaf') return node
  if (node.id === splitId) {
    if (sizes.length !== node.children.length) return node
    if (node.sizes && shallowEqualNumberArrays(node.sizes, sizes)) return node
    return { ...node, sizes: [...sizes] }
  }
  let touched = false
  const children = node.children.map((child) => {
    const nextChild = setSplitSizesInNode(child, splitId, sizes)
    if (nextChild !== child) touched = true
    return nextChild
  })
  if (!touched) return node
  return { ...node, children }
}

function shallowEqualNumberArrays(a: readonly number[], b: readonly number[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function normalizeSplit(node: TabSlotSplit): TabSlotNode | null {
  if (node.children.length === 0) return null
  if (node.children.length === 1) return node.children[0]

  const children: TabSlotNode[] = []
  for (const child of node.children) {
    if (child.kind === 'split' && child.axis === node.axis && !child.sizes) {
      children.push(...child.children)
    } else {
      children.push(child)
    }
  }

  return { ...node, children }
}

function splitLeafInNode(
  node: TabSlotNode,
  focusedCellId: string | null,
  newLeaf: TabSlotLeaf,
  direction: SplitDirection,
): { node: TabSlotNode; changed: boolean } {
  if (node.kind === 'leaf') {
    if (node.id !== focusedCellId) return { node, changed: false }
    const axis = directionToAxis(direction)
    const children = insertAfterFocused(direction) ? [node, newLeaf] : [newLeaf, node]
    return {
      node: { kind: 'split', id: makeSplitId(), axis, children },
      changed: true,
    }
  }

  const childIndex = node.children.findIndex((child) => Boolean(findLeaf(child, focusedCellId)))
  if (childIndex < 0) return { node, changed: false }
  const axis = directionToAxis(direction)

  if (node.axis === axis && node.children[childIndex].kind === 'leaf' && node.children[childIndex].id === focusedCellId) {
    const children = node.children.slice()
    children.splice(childIndex + (insertAfterFocused(direction) ? 1 : 0), 0, newLeaf)
    return { node: { ...node, children }, changed: true }
  }

  const nextChild = splitLeafInNode(node.children[childIndex], focusedCellId, newLeaf, direction)
  if (!nextChild.changed) return { node, changed: false }
  const children = node.children.slice()
  children[childIndex] = nextChild.node
  return { node: { ...node, children }, changed: true }
}

let slotIdCounter = 0
let cellIdCounter = 0
let splitIdCounter = 0

export function makeSlotId(): string {
  return `slot-${++slotIdCounter}-${Math.random().toString(36).slice(2, 8)}`
}

export function makeCellId(): string {
  return `cell-${++cellIdCounter}-${Math.random().toString(36).slice(2, 8)}`
}

export function makeSplitId(): string {
  return `split-${++splitIdCounter}-${Math.random().toString(36).slice(2, 8)}`
}

export function _resetSlotIdCounterForTests(): void {
  slotIdCounter = 0
  cellIdCounter = 0
  splitIdCounter = 0
}
