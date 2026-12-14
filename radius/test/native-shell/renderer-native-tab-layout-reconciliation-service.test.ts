import assert from 'node:assert/strict'
import test from 'node:test'

import {
  RendererNativeTabLayoutReconciliationService,
} from '../../src/renderer/features/tabs/runtime/renderer-native-tab-layout-reconciliation-service.ts'
import {
  tabSlotsFromTabIds,
  type TabSlotsState,
} from '../../src/renderer/features/tabs/lib/tab-slots.ts'

function layout(tabIds: readonly number[], activeTabId = tabIds[0] ?? null): TabSlotsState {
  return tabSlotsFromTabIds(tabIds, activeTabId)
}

function splitLayout(sizes = [1, 1]): TabSlotsState {
  return {
    slots: [{ id: 'slot', root: {
      kind: 'split', id: 'split', axis: 'vertical', sizes,
      children: [1, 2].map(tabId => ({ kind: 'leaf', id: `cell-${tabId}`, tabId })),
    } }],
    activeSlotId: 'slot', focusedCellId: 'cell-1',
  }
}

test('coalesced complete snapshots recover gaps without another synchronous native read', () => {
  type Snapshot = BrowserShellElectronWebContentsCurrentWindowSnapshot
  const listeners: Array<(layout: unknown, revision?: number, snapshot?: Snapshot) => void> = []
  const service = new RendererNativeTabLayoutReconciliationService({ subscribe: listener => {
    listeners.push(listener)
    return () => {}
  } })
  let workspaceRevision = 5
  const recovered: Array<Snapshot | undefined> = []
  const binding = {
    enabled: true, getCurrentLayout: () => splitLayout(),
    getWorkspaceLayoutRevision: () => workspaceRevision,
    applyLayout: () => assert.fail('Gap recovery must fold the whole tuple'),
    reconcileWindow: (snapshot?: Snapshot) => {
      recovered.push(snapshot)
      workspaceRevision = snapshot?.layoutRevision ?? workspaceRevision
    },
  }
  const next = splitLayout([3, 1])
  const snapshot = {
    revision: 10, layoutRevision: 9, ids: [1, 2], activeTabId: 1,
    membershipComplete: true, handles: [], groups: [], states: [],
    layout: next, validation: { valid: true, issues: [] },
  } satisfies Snapshot
  service.bind({}, binding)
  listeners[0](next, 9, snapshot)
  assert.equal(recovered[0], snapshot, 'Pass the exact authoritative delivered tuple')
  assert.equal(service.getAcceptedRevision(), 9)
  listeners[0](next, 7, { ...snapshot, layoutRevision: 7 })
  assert.equal(recovered.length, 1, 'Stale deliveries must not reconcile')

  service.bind({}, binding)
  listeners[0](next, 15, { ...snapshot, layoutRevision: 15 })
  assert.equal(recovered.length, 1, 'Old subscription cannot recover the new owner')
  const gapSnapshot = { ...snapshot, layoutRevision: 13 }
  for (const invalid of [
    undefined,
    { ...gapSnapshot, membershipComplete: false },
    { ...gapSnapshot, validation: { valid: false, issues: [] } },
    { ...gapSnapshot, layoutRevision: 14 },
    { ...gapSnapshot, layout: splitLayout([4, 1]) },
  ]) {
    listeners[1](next, 13, invalid)
    assert.equal(recovered.at(-1), undefined, 'Legacy/incomplete/mismatched hints use native recovery')
  }
  assert.equal(recovered.length, 6)
})

test('focus events wait for the complete native snapshot without advancing its fence', () => {
  let listener: ((layout: unknown, revision?: number) => void) | undefined
  let current = layout([1, 2], 1)
  const original = current
  const logs: Array<{ event: string; detail: unknown }> = []
  const service = new RendererNativeTabLayoutReconciliationService({
    subscribe: (callback) => { listener = callback; return () => {} },
  })
  service.bind({}, {
    enabled: true,
    getCurrentLayout: () => current,
    getWorkspaceLayoutRevision: () => 1,
    logSelectionDebug: (event, detail) => logs.push({ event, detail }),
    reconcileWindow: () => {},
    applyLayout: (next) => { current = next },
  })
  const next = { ...current, activeSlotId: current.slots[1].id, focusedCellId: current.slots[1].root.id }
  assert.doesNotThrow(() => listener?.(next, 2))
  assert.equal(current, original)
  assert.equal(service.getAcceptedRevision(), 0)
  assert.deepEqual(logs.map((entry) => entry.event), [
    'native.layoutChanged.event', 'native.layoutChanged.awaitingCompleteSnapshot',
  ])
  current = next // Complete snapshot wins; its delayed layout echo is a no-op.
  service.noteAcceptedRevision(2)
  listener?.(next, 2)
  assert.equal(service.getAcceptedRevision(), 2)
})

test('native layout diagnostics traverse nested n-ary splits using the canonical tree', () => {
  let listener: ((layout: unknown, revision?: number) => void) | undefined
  const leaves = layout([1, 2, 3, 4]).slots.map((slot) => slot.root)
  const next: TabSlotsState = {
    slots: [{
      id: 'split-slot',
      root: {
        kind: 'split', id: 'outer', axis: 'horizontal', sizes: [1, 2, 1],
        children: [leaves[0], {
          kind: 'split', id: 'inner', axis: 'vertical',
          children: [leaves[1], leaves[2]],
        }, leaves[3]],
      },
    }],
    activeSlotId: 'split-slot',
    focusedCellId: leaves[2].id,
  }
  const summaries: unknown[] = []
  let applied: TabSlotsState | undefined
  const service = new RendererNativeTabLayoutReconciliationService({
    subscribe: (callback) => { listener = callback; return () => {} },
  })
  service.bind({}, {
    enabled: true,
    getCurrentLayout: () => ({ ...next, slots: [{ ...next.slots[0], root: {
      ...next.slots[0].root, sizes: [1, 1, 1],
    } }] }) as TabSlotsState,
    getWorkspaceLayoutRevision: () => 1,
    logSelectionDebug: (_event, detail) => summaries.push(detail?.nextLayout),
    reconcileWindow: () => {},
    applyLayout: (value) => { applied = value },
  })
  assert.doesNotThrow(() => listener?.(next, 2))
  assert.deepEqual(applied, next)
  assert.deepEqual(summaries, [0, 1].map(() => ({
    activeSlotId: 'split-slot', focusedCellId: leaves[2].id,
    slots: [{ id: 'split-slot', tabIds: [1, 2, 3, 4] }],
  })))
})

test('native layout reconciliation owns revision gating and gap recovery outside React', () => {
  let listener: ((layout: unknown, revision?: number) => void) | undefined
  let currentLayout = splitLayout()
  let workspaceRevision = 5
  const applied: TabSlotsState[] = []
  let reconciliations = 0
  let unsubscribed = 0
  const service = new RendererNativeTabLayoutReconciliationService({
    subscribe: (nextListener) => {
      listener = nextListener
      return () => {
        listener = undefined
        unsubscribed += 1
      }
    },
  })
  const owner = {}

  service.bind(owner, {
    applyLayout: (nextLayout) => {
      currentLayout = nextLayout
      applied.push(nextLayout)
    },
    enabled: true,
    getCurrentLayout: () => currentLayout,
    getWorkspaceLayoutRevision: () => workspaceRevision,
    reconcileWindow: () => {
      reconciliations += 1
      currentLayout = splitLayout([3, 1])
      workspaceRevision = 9
    },
  })
  service.noteAcceptedRevision(5)

  listener?.(splitLayout([2, 1]), 6)
  assert.equal(service.getAcceptedRevision(), 6)
  assert.equal(applied.length, 1)
  assert.equal(reconciliations, 0)

  listener?.(splitLayout(), 4)
  assert.equal(service.getAcceptedRevision(), 6)
  assert.equal(applied.length, 1)

  listener?.(splitLayout(), 8)
  assert.equal(service.getAcceptedRevision(), 9)
  assert.equal(applied.length, 1)
  assert.equal(reconciliations, 1)
  assert.deepEqual(currentLayout, splitLayout([3, 1]), 'Recovery cannot be overwritten by the older triggering layout')

  service.bind(owner, {
    applyLayout: () => {
      throw new Error('disabled binding must not apply layout')
    },
    enabled: false,
    getCurrentLayout: () => currentLayout,
    getWorkspaceLayoutRevision: () => 8,
    reconcileWindow: () => {
      throw new Error('disabled binding must not reconcile')
    },
  })
  assert.equal(unsubscribed, 1)
  assert.equal(listener, undefined)
  assert.equal(service.release(owner), true)
})

test('native layout reconciliation fences an obsolete subscription owner', () => {
  const listeners: Array<(layout: unknown, revision?: number) => void> = []
  const applied: number[] = []
  const service = new RendererNativeTabLayoutReconciliationService({
    subscribe: (listener) => {
      listeners.push(listener)
      return () => {}
    },
  })
  const firstOwner = {}
  const secondOwner = {}
  const firstLayout = splitLayout()

  const makeBinding = (marker: number) => ({
    applyLayout: () => applied.push(marker),
    enabled: true,
    getCurrentLayout: () => firstLayout,
    getWorkspaceLayoutRevision: () => 0,
    reconcileWindow: () => {},
  })

  service.bind(firstOwner, makeBinding(1))
  service.bind(secondOwner, makeBinding(2))
  listeners[0]?.(splitLayout([2, 1]), 1)
  listeners[1]?.(splitLayout([3, 1]), 1)
  assert.deepEqual(applied, [2])
})

test('every sequential resize is applied immediately with its revision and without a window resync', () => {
  let listener: ((layout: unknown, revision?: number) => void) | undefined
  let current = splitLayout()
  const revisions: number[] = []
  const service = new RendererNativeTabLayoutReconciliationService({ subscribe: callback => {
    listener = callback
    return () => {}
  } })
  service.bind({}, {
    enabled: true, getCurrentLayout: () => current, getWorkspaceLayoutRevision: () => 1,
    reconcileWindow: () => assert.fail('Size-only events must not fetch full native state'),
    applyLayout: (next, revision) => { current = next; revisions.push(revision) },
  })
  for (let revision = 2; revision <= 20; revision++) {
    const next = splitLayout([revision, 1])
    listener?.(next, revision)
    assert.deepEqual(current, next)
    assert.equal(revisions.at(-1), revision)
  }
  assert.equal(revisions.length, 19)
})

test('membership, slot ordering, split composition and focus never fold as layout-only changes', () => {
  let listener: ((layout: unknown, revision?: number) => void) | undefined
  const current = splitLayout()
  const service = new RendererNativeTabLayoutReconciliationService({ subscribe: callback => {
    listener = callback
    return () => {}
  } })
  service.bind({}, {
    enabled: true, getCurrentLayout: () => current, getWorkspaceLayoutRevision: () => 5,
    reconcileWindow: () => assert.fail('Sequential hints wait for their pushed snapshot'),
    applyLayout: () => assert.fail('Structural changes require the complete native tuple'),
  })
  service.noteAcceptedRevision(5)
  const variants = [
    layout([1]), layout([1, 2, 3]), layout([2, 1]), layout([1, 2]), layout([]),
    { ...current, focusedCellId: 'cell-2' },
    { ...current, activeSlotId: null },
    { ...current, slots: [{ ...current.slots[0], id: 'replacement-slot' }] },
  ]
  for (const next of variants) {
    listener?.(next, 6)
    assert.equal(service.getAcceptedRevision(), 5)
  }
  // An old resize arriving after a deferred close cannot overtake its snapshot.
  service.noteAcceptedRevision(7)
  listener?.(splitLayout([2, 1]), 6)
  assert.equal(service.getAcceptedRevision(), 7)
})
