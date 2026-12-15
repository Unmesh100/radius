import { adjacentSplitPane, leaves } from './adjacent-split-pane'
import type { TabHoverPreviewPane } from '@shared/tab-hover-card/contracts'

export type SplitAxis = 'horizontal' | 'vertical'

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

export function findLeafByTabId(node: TabSlotNode, tabId: number): TabSlotLeaf | null {
  if (node.kind === 'leaf') return node.tabId === tabId ? node : null
  for (const child of node.children) {
    const found = findLeafByTabId(child, tabId)
    if (found) return found
  }
  return null
}

/** Pane bounds in normalized slot coordinates, including nested split weights. */
export function splitPaneLayout(root: TabSlotNode): Array<Pick<TabHoverPreviewPane, 'tabId' | 'rect'>> {
  const result: Array<Pick<TabHoverPreviewPane, 'tabId' | 'rect'>> = []
  const visit = (node: TabSlotNode, rect: TabHoverPreviewPane['rect']): void => {
    if (node.kind === 'leaf') { result.push({ tabId: node.tabId, rect }); return }
    const weights = node.children.map((_, index) => {
      const size = node.sizes?.[index]
      return typeof size === 'number' && Number.isFinite(size) && size > 0 ? size : 1
    })
    const maximum = Math.max(1, ...weights)
    const normalized = weights.map(size => size / maximum)
    const total = normalized.reduce((sum, size) => sum + size, 0)
    let offset = 0
    node.children.forEach((child, index) => {
      const fraction = normalized[index] / total
      visit(child, node.axis === 'horizontal'
        ? { x: rect.x + offset * rect.width, y: rect.y, width: fraction * rect.width, height: rect.height }
        : { x: rect.x, y: rect.y + offset * rect.height, width: rect.width, height: fraction * rect.height })
      offset += fraction
    })
  }
  visit(root, { x: 0, y: 0, width: 1, height: 1 })
  return result
}

export function verticalSplitNeighbor(root: TabSlotNode, activeTabId: number, direction: 'up' | 'down') {
  const panes = splitPaneLayout(root)
  const current = panes.find(pane => pane.tabId === activeTabId)?.rect
  if (!current) return null
  const edge = direction === 'up' ? current.y : current.y + current.height
  // Split boundaries computed through different branches may differ by roundoff.
  const tolerance = Number.EPSILON * 8
  let bestOverlap = tolerance
  let targetTabId: number | undefined
  for (const { tabId, rect } of panes) {
    if (tabId === activeTabId) continue
    const facingEdge = direction === 'up' ? rect.y + rect.height : rect.y
    if (Math.abs(edge - facingEdge) > tolerance) continue
    const overlap = Math.min(current.x + current.width, rect.x + rect.width) - Math.max(current.x, rect.x)
    if (overlap > bestOverlap) {
      bestOverlap = overlap
      targetTabId = tabId
    }
  }
  return targetTabId === undefined ? null : findLeafByTabId(root, targetTabId)
}

export type SplitPaneFocusDirection = 'previous' | 'next' | 'up' | 'down'

export function splitPaneFocusTarget(root: TabSlotNode, activeTabId: number | null, direction: SplitPaneFocusDirection) {
  if (activeTabId === null) return null
  if (direction === 'up' || direction === 'down') return verticalSplitNeighbor(root, activeTabId, direction)
  return adjacentSplitPane(leaves(root), activeTabId, direction === 'previous' ? -1 : 1)
}
