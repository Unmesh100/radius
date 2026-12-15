import assert from 'node:assert/strict'
import test from 'node:test'
import { splitPaneLayout, verticalSplitNeighbor } from '../../src/shared/tabs/split-pane-layout.ts'
import { normalizeTabHoverPreviewPanes } from '../../src/shared/tab-hover-card/contracts.ts'
import type { TabSlotNode } from '../../src/renderer/features/tabs/lib/tab-slots.ts'

const leaf = (tabId: number): TabSlotNode => ({ kind: 'leaf', id: `leaf-${tabId}`, tabId })

test('split preview projects nested positions, orientations and unequal native weights without mutation', () => {
  const root: TabSlotNode = { kind: 'split', id: 'root', axis: 'horizontal', sizes: [1, 3], children: [
    leaf(3), { kind: 'split', id: 'right', axis: 'vertical', sizes: [3, 1], children: [leaf(2), leaf(1)] },
  ] }
  const original = structuredClone(root)
  assert.deepEqual(splitPaneLayout(root), [
    { tabId: 3, rect: { x: 0, y: 0, width: 0.25, height: 1 } },
    { tabId: 2, rect: { x: 0.25, y: 0, width: 0.75, height: 0.75 } },
    { tabId: 1, rect: { x: 0.25, y: 0.75, width: 0.75, height: 0.25 } },
  ])
  assert.deepEqual(root, original)
})

test('split preview supports equal defaults, a single tab, and large finite weights', () => {
  for (const sizes of [undefined, [Number.MAX_VALUE, Number.MAX_VALUE]]) {
    assert.deepEqual(splitPaneLayout({ kind: 'split', id: 'root', axis: 'vertical', sizes,
      children: [leaf(1), leaf(2)] }).map(pane => pane.rect), [
      { x: 0, y: 0, width: 1, height: 0.5 }, { x: 0, y: 0.5, width: 1, height: 0.5 },
    ])
  }
  assert.deepEqual(splitPaneLayout(leaf(1)), [{ tabId: 1, rect: { x: 0, y: 0, width: 1, height: 1 } }])
})

test('vertical navigation chooses the pane sharing the longest edge in an uneven grid', () => {
  const root: TabSlotNode = { kind: 'split', id: 'rows', axis: 'vertical', children: [
    { kind: 'split', id: 'top', axis: 'horizontal', sizes: [1, 3], children: [leaf(1), leaf(2)] },
    { kind: 'split', id: 'bottom', axis: 'horizontal', sizes: [3, 1], children: [leaf(3), leaf(4)] },
  ] }
  assert.equal(verticalSplitNeighbor(root, 3, 'up')?.tabId, 2)
  assert.equal(verticalSplitNeighbor(root, 2, 'down')?.tabId, 3)
  assert.equal(verticalSplitNeighbor(root, 1, 'up'), null)
  assert.equal(verticalSplitNeighbor(root, 4, 'down'), null)
})

test('split preview IPC rejects invalid bounds and retains geometry for unavailable or unsafe rasters', () => {
  const panes = splitPaneLayout({ kind: 'split', id: 'root', axis: 'horizontal', children: [leaf(1), leaf(2)] })
    .map(pane => ({ ...pane, title: 'Page', previewDataUri: 'https://remote.test/image.png' }))
  const valid = normalizeTabHoverPreviewPanes(panes)!
  assert.deepEqual(valid.map(pane => pane.previewDataUri), [null, null])
  assert.deepEqual(valid.map(pane => pane.rect), panes.map(pane => pane.rect))
  for (const rect of [
    { x: -0.1, y: 0, width: 0.5, height: 1 }, { x: 0.6, y: 0, width: 0.5, height: 1 },
    { x: 0, y: 0, width: 0, height: 1 }, { x: 0, y: NaN, width: 1, height: 1 },
  ]) assert.equal(normalizeTabHoverPreviewPanes([{ ...panes[0], rect }, panes[1]]), null)
  assert.equal(normalizeTabHoverPreviewPanes([]), null)
  assert.equal(normalizeTabHoverPreviewPanes([panes[0]]), null)
  assert.equal(normalizeTabHoverPreviewPanes(Array(33).fill(panes[0])), null)
})
