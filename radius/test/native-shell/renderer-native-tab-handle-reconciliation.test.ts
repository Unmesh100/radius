import assert from 'node:assert/strict'
import test from 'node:test'

import {
  reconcileNativeTabHandles,
  missingNativeVisibleTabHandleIds,
  reconcileNativeActivationHandles,
  type RendererNativeTabHandleManager,
} from '../../src/renderer/features/tabs/runtime/renderer-native-tab-handle-reconciliation.ts'
import { tabSlotsFromTabIds, type TabSlotsState } from '../../src/renderer/features/tabs/lib/tab-slots.ts'
import type {
  WebContentsHandle,
  WebContentsObservedState,
} from '../../src/renderer/features/tabs/runtime/tab-manager.ts'

function handle(id: number): WebContentsHandle {
  return { id, isDestroyed: false, ensureEventClientBinding: () => true } as WebContentsHandle
}

for (const count of [30, 70, 200, 1000]) {
  test(`known-handle reconciliation reads IDs linearly at ${count} tabs`, () => {
    let reads = 0
    const handles = Array.from({ length: count }, (_, index) => ({
      ...handle(index + 1), get id() { reads += 1; return index + 1 },
    }))
    const ids = Array.from({ length: count }, (_, index) => index + 1)
    const native = snapshot(10, ids, count)
    const model = manager(handles)
    const registered = new Set(handles)
    model.manager.has = candidate => registered.has(candidate)
    const api = namespace([])
    api.fromIds = () => assert.fail('Known background handles must not be hydrated')
    reads = 0
    const result = reconcileNativeTabHandles(model.manager, {
      currentActiveTabId: count, currentGroups: [], currentLayout: native.layout as TabSlotsState,
      nativeSnapshot: native, namespace: api, isClosing: () => false, tearOutInFlightTabIds: new Set(),
    })
    console.log(`ALGORITHM known-handles tabs=${count} idReads=${reads}`)
    assert.ok(reads <= 20 * count, `ID reads ${reads} exceed the linear bound ${20 * count}`)
    assert.equal(result.orderChanged, false)
    assert.equal(result.layoutChanged, false)
    assert.equal(result.reconciledLayout, native.layout)
    assert.deepEqual(model.manager.list(), handles)
  })
}

function snapshot(
  revision: number,
  ids: readonly number[],
  activeTabId: number | null,
): BrowserShellElectronWebContentsCurrentWindowSnapshot {
  return {
    activeTabId,
    cause: null,
    groups: [],
    handles: [],
    ids: [...ids],
    layout: tabSlotsFromTabIds(ids, activeTabId),
    layoutRevision: revision,
    membershipComplete: true,
    revision,
    states: ids.map((id) => ({
      highlighted: id === activeTabId,
      id,
      title: `Tab ${id}`,
    })),
    validation: { issues: [], valid: true },
  }
}

function manager(initial: readonly WebContentsHandle[]): {
  manager: RendererNativeTabHandleManager
  ids: () => number[]
} {
  let handles = [...initial]
  const states = new Map<number, WebContentsObservedState>()
  return {
    ids: () => handles.map((item) => item.id),
    manager: {
      adopt(candidate) {
        handles.push(candidate)
      },
      foldNativeSnapshotOrder(ids, nativeHandles) {
        const byId = new Map(
          [...handles, ...nativeHandles].map((candidate) => [candidate.id, candidate]),
        )
        handles = ids
          .map((id) => byId.get(id))
          .filter((candidate): candidate is WebContentsHandle => Boolean(candidate))
        return true
      },
      foldNativeSnapshotStates(nextStates) {
        for (const state of nextStates) states.set(state.id, state)
      },
      has: (candidate) => handles.includes(candidate),
      list: () => handles,
      observedState: (candidate) => states.get(candidate.id),
      removeWithoutDestroy(candidate) {
        const index = handles.indexOf(candidate)
        if (index < 0) return false
        handles.splice(index, 1)
        return true
      },
      size: () => handles.length,
    },
  }
}

function namespace(
  handles: readonly WebContentsHandle[],
  layout = tabSlotsFromTabIds(handles.map((item) => item.id), handles[0]?.id ?? null),
  revision = 1,
): Pick<ElectronWebContentsNamespace, 'fromIds' | 'getAll' | 'getTabGroups' | 'getTabLayoutSnapshot'> {
  return {
    fromIds: (ids) => ids
      .map((id) => handles.find((candidate) => candidate.id === id))
      .filter((candidate): candidate is WebContentsHandle => Boolean(candidate)),
    getAll: () => [...handles],
    getTabGroups: () => [],
    getTabLayoutSnapshot: () => ({
      layout: layout as BrowserShellElectronWebContentsTabLayoutState,
      revision,
    }),
  }
}

test('handle reconciliation adopts, removes, orders, and resolves active state outside React', () => {
  const first = handle(1)
  const second = handle(2)
  const third = handle(3)
  const model = manager([first, second])
  const nativeSnapshot = snapshot(7, [2, 3], 3)
  const currentLayout = tabSlotsFromTabIds([1, 2], 1)

  const result = reconcileNativeTabHandles(model.manager, {
    currentActiveTabId: 1,
    currentGroups: [],
    currentLayout,
    eventActiveTabId: 3,
    isClosing: () => false,
    nativeSnapshot,
    namespace: namespace([second, third], currentLayout),
    tearOutInFlightTabIds: new Set(),
  })

  assert.equal(result.status, 'reconciled')
  assert.deepEqual(model.ids(), [2, 3])
  assert.deepEqual(result.nativeIds, [2, 3])
  assert.equal(result.nextActiveTabId, 3)
  assert.equal(result.activeChanged, true)
  assert.equal(result.layoutRevision, 7)
  assert.equal(result.observedStatesById.get(3)?.title, 'Tab 3')
})

function splitSnapshot(): BrowserShellElectronWebContentsCurrentWindowSnapshot {
  const result = snapshot(12, [1, 2, 3, 4], 2)
  result.layout = {
    slots: [
      { id: 'background', root: { kind: 'leaf', id: 'one', tabId: 1 } },
      { id: 'split', root: { kind: 'split', id: 'pair', axis: 'vertical', sizes: [1, 1], children: [
        { kind: 'leaf', id: 'two', tabId: 2 },
        { kind: 'leaf', id: 'three', tabId: 3 },
      ] } },
      { id: 'lazy', root: { kind: 'leaf', id: 'four', tabId: 4 } },
    ], activeSlotId: 'split', focusedCellId: 'two',
  }
  // Split visibility comes from the accepted layout, not multi-selection.
  result.states = result.states.map(state => ({ ...state, materialized: state.id !== 4, highlighted: state.id === 1 || state.id === 2 }))
  return result
}

test('missing handles include restored split siblings but not highlighted background tabs', () => {
  const native = splitSnapshot()
  assert.deepEqual(missingNativeVisibleTabHandleIds([handle(2)], native), [3])
  assert.deepEqual(missingNativeVisibleTabHandleIds([handle(2), handle(3)], native), [])
  assert.deepEqual(missingNativeVisibleTabHandleIds([{ ...handle(2), isDestroyed: true }], native), [2, 3])
  assert.deepEqual(missingNativeVisibleTabHandleIds([], { ...native, activeTabId: 99 }), [])
})

test('reconciliation registers the entire restored visible split without hydrating background tabs', () => {
  const native = splitSnapshot()
  const model = manager([handle(2)])
  const fromIdsCalls: number[][] = []
  const api = namespace([handle(1), handle(2), handle(3), handle(4)])
  const fromIds = api.fromIds
  api.fromIds = (ids, options) => { fromIdsCalls.push([...ids]); return fromIds(ids, options) }
  reconcileNativeTabHandles(model.manager, {
    currentActiveTabId: 2, currentGroups: [], currentLayout: native.layout as TabSlotsState,
    nativeSnapshot: native, namespace: api, isClosing: () => false, tearOutInFlightTabIds: new Set(),
  })
  assert.deepEqual(model.ids(), [2, 3])
  assert.deepEqual(fromIdsCalls, [[3]])
})

test('linear deduplication retains live identity and the first replacement for a destroyed sibling', () => {
  const known = handle(2)
  const destroyed = { ...handle(3), isDestroyed: true }
  const replacement = handle(3)
  let bindings = 0
  replacement.ensureEventClientBinding = () => { bindings += 1; return true }
  const model = manager([known, destroyed])
  const native = splitSnapshot()
  const api = namespace([])
  api.fromIds = ids => {
    assert.deepEqual(ids, [3])
    return [handle(2), replacement, handle(3), handle(NaN)]
  }
  reconcileNativeTabHandles(model.manager, {
    currentActiveTabId: 2, currentGroups: [], currentLayout: native.layout as TabSlotsState,
    nativeSnapshot: native, namespace: api, isClosing: () => false, tearOutInFlightTabIds: new Set(),
  })
  assert.deepEqual(model.manager.list(), [known, replacement])
  assert.equal(model.manager.list()[0], known)
  assert.equal(model.manager.list()[1], replacement)
  assert.equal(bindings, 1)
})

test('compact restored activation registers target and sibling before its snapshot echo can be skipped', () => {
  const native = splitSnapshot()
  const model = manager([handle(1)])
  const bindings: number[] = []
  const handles = [handle(1), handle(2), handle(3), handle(4)]
  for (const item of handles) item.ensureEventClientBinding = () => { bindings.push(item.id); return true }
  const api = namespace(handles)
  const adopt = model.manager.adopt
  model.manager.adopt = item => {
    assert.ok(bindings.includes(item.id), 'the page event pipe must precede platform API installation')
    adopt(item)
  }
  let reads = 0
  let reconciles = 0
  const activate = () => reconcileNativeActivationHandles(model.manager.list(), native, () => {
    reads += 1
    return native
  }, snapshot => {
    reconciles += 1
    reconcileNativeTabHandles(model.manager, {
      currentActiveTabId: 1, currentGroups: [], currentLayout: snapshot.layout as TabSlotsState,
      nativeSnapshot: snapshot, namespace: api, isClosing: () => false, tearOutInFlightTabIds: new Set(),
    })
  })
  assert.equal(activate(), true)
  assert.deepEqual(model.ids(), [1, 2, 3])
  assert.deepEqual(bindings, [2, 3])
  assert.equal(reads, 1)
  assert.equal(reconciles, 1)
  assert.equal(activate(), true)
  assert.deepEqual(bindings, [2, 3], 'warm switches must not rebind known handles')
  assert.equal(reads, 1, 'warm and already-active switches must not add a snapshot read')
  assert.equal(reconciles, 1)
})

test('compact lazy single-tab activation also registers the returned native target', () => {
  const native = snapshot(8, [1, 2], 2)
  const model = manager([handle(1)])
  assert.equal(reconcileNativeActivationHandles(model.manager.list(), native, () => native, accepted => {
    reconcileNativeTabHandles(model.manager, {
      currentActiveTabId: 1, currentGroups: [], currentLayout: accepted.layout as TabSlotsState,
      nativeSnapshot: accepted, namespace: namespace([handle(1), handle(2)]),
      isClosing: () => false, tearOutInFlightTabIds: new Set(),
    })
  }), true)
  assert.deepEqual(model.ids(), [1, 2])
})

test('activation handle registration rejects stale/incomplete snapshots and preserves newer native selection', () => {
  const accepted = splitSnapshot()
  for (const invalid of [
    { ...accepted, revision: accepted.revision - 1 },
    { ...accepted, layoutRevision: accepted.layoutRevision - 1 },
    { ...accepted, membershipComplete: false },
    { ...accepted, validation: { valid: false, issues: [] } },
  ]) {
    assert.equal(reconcileNativeActivationHandles([], accepted, () => invalid, () => {
      assert.fail('rejected snapshots must not adopt handles or alter the projection')
    }), false)
  }
  const newer = snapshot(accepted.revision + 1, [1, 4], 4)
  let reconciled: BrowserShellElectronWebContentsCurrentWindowSnapshot | null = null
  assert.equal(reconcileNativeActivationHandles([], accepted, () => newer, latest => {
    reconciled = latest
  }), false, 'the caller must not project its superseded activation')
  assert.equal(reconciled, newer)
  const newerLayout = { ...accepted, layoutRevision: accepted.layoutRevision + 1 }
  assert.equal(reconcileNativeActivationHandles([], accepted, () => newerLayout, latest => {
    reconciled = latest
  }), false, 'a newer layout must also win when the same tab remains active')
  assert.equal(reconciled, newerLayout)
})

test('visible-handle reconciliation excludes closing and detached split members', () => {
  for (const excluded of ['closing', 'detached'] as const) {
    const native = splitSnapshot()
    const model = manager([handle(2)])
    const api = namespace([handle(2), handle(3)])
    api.fromIds = () => assert.fail('excluded siblings must not acquire a handle')
    reconcileNativeTabHandles(model.manager, {
      currentActiveTabId: 2, currentGroups: [], currentLayout: native.layout as TabSlotsState,
      nativeSnapshot: native, namespace: api, isClosing: id => excluded === 'closing' && id === 3,
      tearOutInFlightTabIds: new Set(excluded === 'detached' ? [3] : []),
    })
    assert.deepEqual(model.ids(), [2])
  }
})

test('handle reconciliation never reactivates a closing highlighted tab', () => {
  const first = handle(1)
  const second = handle(2)
  const model = manager([first, second])
  const nativeSnapshot = snapshot(8, [1, 2], 1)

  const result = reconcileNativeTabHandles(model.manager, {
    currentActiveTabId: 2,
    currentGroups: [],
    currentLayout: tabSlotsFromTabIds([1, 2], 2),
    isClosing: (tabId) => tabId === 1,
    nativeSnapshot,
    namespace: namespace([first, second], tabSlotsFromTabIds([1, 2], 2)),
    tearOutInFlightTabIds: new Set(),
  })

  assert.equal(result.nextActiveTabId, 2)
  assert.equal(result.activeChanged, false)
})

test('handle reconciliation excludes tabs detached by an in-flight tear-out', () => {
  const first = handle(1)
  const second = handle(2)
  const model = manager([first, second])

  const result = reconcileNativeTabHandles(model.manager, {
    currentActiveTabId: 1,
    currentGroups: [],
    currentLayout: tabSlotsFromTabIds([1, 2], 1),
    isClosing: () => false,
    namespace: namespace([first, second], tabSlotsFromTabIds([1], 1), 9),
    tearOutInFlightTabIds: new Set([2]),
    webContentsIds: [1, 2],
  })

  assert.equal(result.status, 'reconciled')
  assert.deepEqual(result.nativeIds, [1])
  assert.deepEqual(model.ids(), [1])
})
