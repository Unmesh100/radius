import type { TabSlotNode } from './split-pane-layout'
import type { BrowserWindowLayout } from '@inspector/browser-runtime'

type Pane = { id: string; tabId: number }

export function leaves(node: TabSlotNode): Pane[] {
  return node.kind === 'leaf' ? [node] : node.children.flatMap(leaves)
}

export function activeSlotPanes(layout: BrowserWindowLayout): Pane[] {
  const slot = layout.slots.find(slot => slot.id === layout.activeSlotId)
  return slot ? leaves(slot.root) : []
}

export function adjacentSplitPane(panes: readonly Pane[], activeTabId: number | null, direction: -1 | 1): Pane | undefined {
  const index = panes.findIndex(pane => pane.tabId === activeTabId)
  return index >= 0 ? panes[index + direction] : undefined
}
