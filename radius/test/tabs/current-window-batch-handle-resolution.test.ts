import assert from 'node:assert/strict'
import test from 'node:test'

import { runNativeBrowserCurrentWindowOperation } from '../../src/preload/lib/native-browser-current-window.ts'
import {
  invokeRadiusCoreBrowserShellPath,
} from '../../src/renderer/features/radius-core-surfaces/host-api-dispatch.ts'

// Issue #329: resolving N tab handles for groupTabs/ungroupTabs used to read
// a fresh current-window snapshot (a [Sync] mojo round trip plus a JSON parse
// of every tab) and call a hydrating fromId() for every tab.

type MockState = {
  id: number
  browserTabId?: number
  browserWindowId?: number
  groupId?: number
}

type MockHandle = { id: number; isDestroyed: boolean }

type MockOptions = {
  count?: number
  states?: MockState[]
  includeSnapshotHandles?: boolean
  destroyedSnapshotHandleIds?: number[]
  fromIdResolvesUnknownIds?: boolean
}

function createMockNamespace(options: MockOptions = {}) {
  const states: MockState[] = options.states ?? Array.from({ length: options.count ?? 3 }, (_, index) => ({
    id: index + 1,
    browserTabId: 1001 + index,
    browserWindowId: 1,
    groupId: -1,
  }))
  const registry = new Map<number, MockHandle>()
  const handleFor = (id: number): MockHandle => {
    let handle = registry.get(id)
    if (!handle) {
      handle = { id, isDestroyed: false }
      registry.set(id, handle)
    }
    return handle
  }
  const counts = { snapshotReads: 0, fromId: 0 }
  const fromIdCalls: Array<{ id: number; hasInitialState: boolean }> = []
  const mutations: Array<{ method: string; ids: number[] }> = []
  let nextGroupId = 40

  const namespace = {
    getCurrentWindowSnapshot: () => {
      counts.snapshotReads += 1
      return {
        ids: states.map((state) => state.id),
        states: states.map((state) => ({ ...state })),
        groups: [...new Set(states.map((state) => state.groupId).filter((id): id is number => typeof id === 'number' && id > 0))]
          .map((groupId) => ({ id: groupId, groupId, windowId: 1, collapsed: false, color: 'grey', title: 'G', shared: false })),
        ...(options.includeSnapshotHandles === false
          ? {}
          : {
              handles: states.map((state) => (
                options.destroyedSnapshotHandleIds?.includes(state.id)
                  ? { id: state.id, isDestroyed: true }
                  : handleFor(state.id)
              )),
            }),
      }
    },
    fromId: (id: number, fromIdOptions: { initialObservedState?: unknown } = {}) => {
      counts.fromId += 1
      fromIdCalls.push({ id, hasInitialState: fromIdOptions.initialObservedState !== undefined })
      if (states.some((state) => state.id === id) || options.fromIdResolvesUnknownIds) return handleFor(id)
      return null
    },
    groupTabs: (tabs: MockHandle[], groupOptions: { groupId?: number } = {}) => {
      const ids = tabs.map((tab) => tab.id)
      mutations.push({ method: 'groupTabs', ids })
      const groupId = groupOptions.groupId ?? nextGroupId++
      for (const state of states) if (ids.includes(state.id)) state.groupId = groupId
      return groupId
    },
    ungroupTabs: (tabs: MockHandle[]) => {
      const ids = tabs.map((tab) => tab.id)
      mutations.push({ method: 'ungroupTabs', ids })
      for (const state of states) if (ids.includes(state.id)) state.groupId = -1
      return true
    },
    setTabPinned: (tab: MockHandle) => {
      mutations.push({ method: 'setTabPinned', ids: [tab.id] })
      return true
    },
  }
  return { namespace, counts, fromIdCalls, mutations, states }
}

function withWindow<T>(value: unknown, run: () => Promise<T>): Promise<T> {
  const previous = (globalThis as { window?: unknown }).window
  Object.defineProperty(globalThis, 'window', { configurable: true, value })
  return run().finally(() => {
    if (previous === undefined) Reflect.deleteProperty(globalThis, 'window')
    else Object.defineProperty(globalThis, 'window', { configurable: true, value: previous })
  })
}

type Implementation = {
  name: string
  run: (
    mock: ReturnType<typeof createMockNamespace>,
    operation: 'groupTabs' | 'ungroupTabs' | 'setPinned',
    request: Record<string, unknown>,
  ) => Promise<unknown>
}

const implementations: Implementation[] = [
  {
    name: 'preload page world',
    run: (mock, operation, request) => withWindow({ webContents: mock.namespace }, async () => (
      runNativeBrowserCurrentWindowOperation(operation, request)
    )),
  },
  {
    name: 'renderer host dispatch',
    run: (mock, operation, request) => withWindow({
      browserShell: { nativeBrowser: {} },
      location: { href: 'radius://radius-core.test/' },
      webContents: mock.namespace,
    }, async () => {
      if (operation === 'setPinned') {
        return await invokeRadiusCoreBrowserShellPath('tabs.update', [{ tabId: request.tabId, pinned: request.value }])
      }
      return await invokeRadiusCoreBrowserShellPath(operation === 'groupTabs' ? 'tabs.group' : 'tabs.ungroup', [request])
    }),
  },
]

for (const implementation of implementations) {
  test(`${implementation.name}: grouping 50 tabs reads two snapshots and skips per-tab fromId`, async () => {
    const mock = createMockNamespace({ count: 50 })
    const tabIds = mock.states.map((state) => state.browserTabId as number).reverse()

    const group = await implementation.run(mock, 'groupTabs', { tabIds, title: 'Work' }) as { tabIds: number[] }

    // One read to resolve the batch, one fresh read after the mutation.
    assert.equal(mock.counts.snapshotReads, 2)
    assert.equal(mock.counts.fromId, 0)
    assert.deepEqual(mock.mutations[0].ids, mock.states.map((state) => state.id).reverse())
    assert.equal(group.tabIds.length, 50)
  })

  test(`${implementation.name}: resolves mixed browser-tab and webContents ids in request order`, async () => {
    const mock = createMockNamespace({ count: 4 })

    await implementation.run(mock, 'groupTabs', { tabIds: [1003, 2, 1004, 1] })

    assert.deepEqual(mock.mutations[0].ids, [3, 2, 4, 1])
  })

  test(`${implementation.name}: an id claimed first in snapshot order wins, like a linear find`, async () => {
    // State 1's browserTabId collides with state 2's webContents id.
    const mock = createMockNamespace({
      states: [
        { id: 1, browserTabId: 2, groupId: -1 },
        { id: 2, browserTabId: 9, groupId: -1 },
      ],
    })

    await implementation.run(mock, 'groupTabs', { tabIds: [2] })

    assert.deepEqual(mock.mutations[0].ids, [1])
  })

  test(`${implementation.name}: falls back to fromId with observed state when the snapshot has no handles`, async () => {
    const mock = createMockNamespace({ count: 3, includeSnapshotHandles: false })

    await implementation.run(mock, 'groupTabs', { tabIds: [1001, 1002, 1003] })

    assert.equal(mock.counts.snapshotReads, 2)
    assert.deepEqual(mock.fromIdCalls, [
      { id: 1, hasInitialState: true },
      { id: 2, hasInitialState: true },
      { id: 3, hasInitialState: true },
    ])
  })

  test(`${implementation.name}: replaces destroyed snapshot handles through fromId`, async () => {
    const mock = createMockNamespace({ count: 3, destroyedSnapshotHandleIds: [2] })

    await implementation.run(mock, 'groupTabs', { tabIds: [1001, 1002, 1003] })

    assert.deepEqual(mock.fromIdCalls, [{ id: 2, hasInitialState: true }])
    assert.deepEqual(mock.mutations[0].ids, [1, 2, 3])
  })

  test(`${implementation.name}: ids missing from the snapshot use the direct fromId lookup`, async () => {
    const mock = createMockNamespace({ count: 2, fromIdResolvesUnknownIds: true })

    await implementation.run(mock, 'groupTabs', { tabIds: [1001, 77] })

    assert.deepEqual(mock.fromIdCalls, [{ id: 77, hasInitialState: false }])
    assert.deepEqual(mock.mutations[0].ids, [1, 77])
  })

  test(`${implementation.name}: a tab that cannot be resolved fails without mutating`, async () => {
    const mock = createMockNamespace({ count: 2 })

    await assert.rejects(
      implementation.run(mock, 'groupTabs', { tabIds: [1001, 77] }),
      /77/,
    )
    assert.deepEqual(mock.mutations, [])
  })

  test(`${implementation.name}: ungrouping by group id reads one snapshot`, async () => {
    const mock = createMockNamespace({ count: 20 })
    for (const state of mock.states.slice(0, 10)) state.groupId = 7

    assert.equal(await implementation.run(mock, 'ungroupTabs', { groupId: 7 }), true)

    assert.equal(mock.counts.snapshotReads, 1)
    assert.equal(mock.counts.fromId, 0)
    assert.deepEqual(mock.mutations[0].ids, mock.states.slice(0, 10).map((state) => state.id))
  })

  test(`${implementation.name}: an empty ungroup request reads nothing`, async () => {
    const mock = createMockNamespace({ count: 2 })

    assert.equal(await implementation.run(mock, 'ungroupTabs', {}), true)

    assert.equal(mock.counts.snapshotReads, 0)
  })

  test(`${implementation.name}: single-tab operations keep the hydrating fromId lookup`, async () => {
    const mock = createMockNamespace({ count: 3 })

    await implementation.run(mock, 'setPinned', { tabId: 1002, value: true })

    assert.deepEqual(mock.fromIdCalls, [{ id: 2, hasInitialState: true }])
    assert.deepEqual(mock.mutations, [{ method: 'setTabPinned', ids: [2] }])
  })
}
