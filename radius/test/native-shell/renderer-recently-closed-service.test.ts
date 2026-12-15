import assert from 'node:assert/strict'
import test from 'node:test'

import {
  RendererRecentlyClosedService,
  type RendererRecentlyClosedRuntimeBinding,
} from '../../src/renderer/features/tabs/runtime/renderer-recently-closed-service.ts'
import type { TabGroup } from '../../src/renderer/features/tabs/groups/tab-groups.ts'
import type {
  WebContentsHandle,
  WebContentsObservedState,
} from '../../src/renderer/features/tabs/runtime/tab-manager.ts'
import type {
  BrowserShellRecentlyClosedTabsSnapshot,
} from '../../src/shared/tabs/recently-closed.ts'
import { normalizeBrowserShellRecentlyClosedTabEntry, normalizeBrowserShellRecentlyClosedTabGroupEntry } from '../../src/shared/tabs/recently-closed.ts'
import type { BrowserShellTabSessionSnapshot } from '../../src/shared/tabs/tab-session.ts'

for (const originalGroupStillExists of [true, false]) {
  test(`single-tab restore preserves original group with group still present=${originalGroupStillExists}`, async () => {
    const service = new RendererRecentlyClosedService()
    const groupA: TabGroup = { id: 'group-a', nativeGroupId: 7, name: 'Research', color: 'blue',
      collapsed: false, createdAt: 1, tabIds: originalGroupStillExists ? [1, 2] : [2] }
    const groupB: TabGroup = { id: 'group-b', nativeGroupId: 8, name: 'Other',
      collapsed: false, createdAt: 2, tabIds: [3] }
    let groups = [groupA, groupB]
    let session: BrowserShellTabSessionSnapshot | undefined
    let closed: ReturnType<typeof normalizeBrowserShellRecentlyClosedTabEntry> = null
    let closedGroup: ReturnType<typeof normalizeBrowserShellRecentlyClosedTabGroupEntry> = null
    service.bind({}, binding({ getGroups: () => groups, getActiveTabId: () => 3,
      listEntries: async () => ({ version: 1, tabs: closed ? [closed] : [], tabGroups: closedGroup ? [closedGroup] : [], windows: [] }),
      recordTab: async request => { closed = normalizeBrowserShellRecentlyClosedTabEntry({ ...request, id: 'closed', closedAt: 10 }) },
      recordTabGroup: async request => { closedGroup = normalizeBrowserShellRecentlyClosedTabGroupEntry({ ...request,
        id: 'closed-group', closedAt: 10, tabs: request.tabs.map(tab => ({ ...tab, id: 'closed', closedAt: 10 })) }) },
      restoreTabSessionSnapshot: async (value) => { session = value; return [12] },
    }))
    const request = service.prepareTab(handle(2), 1)
    await service.recordTab(request)
    assert.equal(Boolean(closedGroup), !originalGroupStillExists)
    groups = originalGroupStillExists
      ? [{ ...groupA, nativeGroupId: 17, name: 'Renamed while closed', tabIds: [1] }, groupB]
      : [groupB]
    assert.equal(await service.restoreLatestEntry(), true)
    assert.equal(session?.tabs[0]?.groupId, 'group-a')
    assert.equal(session?.groups.length, 1)
    assert.equal(session?.groups[0]?.id, 'group-a')
    assert.equal(session?.groups[0]?.nativeGroupId, originalGroupStillExists ? 17 : undefined)
    assert.equal(session?.groups[0]?.name, originalGroupStillExists ? 'Renamed while closed' : 'Research')
    assert.deepEqual(session?.groups[0]?.tabIds, ['tab-0'])
    assert.equal(session?.groups[0]?.color, 'blue')
    assert.equal((session?.groups[0]?.metadata as { radius: { group: { id: string } } }).radius.group.id, 'group-a')
  })
}

test('legacy grouped records resolve only a matching live group, never the selected group', async () => {
  const service = new RendererRecentlyClosedService()
  let session: BrowserShellTabSessionSnapshot | undefined
  service.bind({}, binding({
    getActiveTabId: () => 3,
    getGroups: () => [
      { id: 'group-a', nativeGroupId: 7, name: 'A', collapsed: false, createdAt: 1, tabIds: [1] },
      { id: 'group-b', nativeGroupId: 8, name: 'B', collapsed: false, createdAt: 2, tabIds: [3] },
    ],
    listEntries: async () => ({ version: 1, tabs: [{ id: 'old', closedAt: 1,
      url: 'https://example.test', groupId: 'group-a' }], tabGroups: [], windows: [] }),
    restoreTabSessionSnapshot: async (value) => { session = value; return [12] },
  }))
  await service.restoreLatestEntry()
  assert.equal(session?.groups[0]?.nativeGroupId, 7)
})

test('a group in another Space is not matched by its title or recycled native id', async () => {
  const service = new RendererRecentlyClosedService()
  let session: BrowserShellTabSessionSnapshot | undefined
  service.bind({}, binding({
    getGroups: () => [{ id: 'other-space-group', nativeGroupId: 7, name: 'Research',
      collapsed: false, createdAt: 1, tabIds: [3] }],
    listEntries: async () => ({ version: 1, tabs: [{ id: 'old', closedAt: 1,
      url: 'https://example.test', groupId: 'original-space-group' }], tabGroups: [], windows: [] }),
    restoreTabSessionSnapshot: async (value) => { session = value; return [12] },
  }))
  await service.restoreLatestEntry()
  assert.equal(session?.tabs[0]?.groupId, 'original-space-group')
  assert.deepEqual(session?.groups, [])
})

test('explicit ungrouped close does not capture a last-member group', () => {
  const service = new RendererRecentlyClosedService()
  service.bind({}, binding({ getGroups: () => [{ id: 'g', name: 'Group',
    collapsed: false, createdAt: 1, tabIds: [2] }] }))
  const request = service.prepareTab(handle(2), 0, { groupId: null })
  assert.equal(request?.groupId, undefined)
  assert.equal(request?.closingGroup, undefined)
})

for (const tabIds of [[], [99]]) {
  test(`group-entry restore preserves retained project metadata (members=${tabIds.length})`, async () => {
    const service = new RendererRecentlyClosedService()
    let restored: BrowserShellTabSessionSnapshot | undefined
    const project: TabGroup = { id: 'project-chat:project-1', nativeGroupId: 42,
      savedGroupId: 'saved-project', name: 'Renamed Project', createdAt: 1, collapsed: true,
      color: 'blue', tabIds, kind: 'project-chat', projectId: 'project-1',
      pinned: true, managed: true, workspaceKind: 'worktree' }
    service.bind({}, binding({
      getGroups: () => [project],
      listEntries: async () => ({ version: 1, tabs: [], windows: [], tabGroups: [{
        id: 'closed', closedAt: 10, groupId: project.id, title: 'Old name', tabs: [{
          id: 'tab', closedAt: 10, url: 'https://example.test', groupId: project.id,
        }],
      }] }),
      restoreTabSessionSnapshot: async snapshot => { restored = snapshot; return [12] },
    }))
    assert.equal(await service.restoreLatestEntry(), true)
    const group = restored?.groups[0]
    assert.equal(group?.name, project.name)
    assert.equal(group?.savedGroupId, project.savedGroupId)
    assert.equal(group?.nativeGroupId, tabIds.length ? 42 : undefined)
    assert.deepEqual(group?.tabIds, ['tab-0'])
    const metadata = group?.metadata as { radius: { group: Record<string, unknown> } }
    for (const field of ['kind', 'projectId', 'pinned', 'managed', 'workspaceKind']) {
      assert.equal(metadata.radius.group[field], project[field as keyof TabGroup], field)
    }
  })
}

function handle(
  id: number,
  overrides: Record<string, unknown> = {},
): WebContentsHandle {
  return {
    id,
    isDestroyed: false,
    title: `Handle ${id}`,
    url: `https://example.com/${id}`,
    ...overrides,
  } as unknown as WebContentsHandle
}

function binding(
  overrides: Partial<RendererRecentlyClosedRuntimeBinding> = {},
): RendererRecentlyClosedRuntimeBinding {
  const handles: readonly WebContentsHandle[] = []
  return {
    tabManager: {
      list: () => handles,
      observedState: () => undefined,
    },
    offTheRecord: false,
    getActiveTabId: () => null,
    getGroups: () => [],
    getNavigationHistory: () => undefined,
    getOrderedTabIds: () => [],
    isTabPinned: () => false,
    listEntries: async () => ({ version: 1, tabs: [], tabGroups: [], windows: [] }),
    recordTab: async () => {},
    recordTabGroup: async () => {},
    removeEntry: async () => {},
    restoreTabSessionSnapshot: async () => [],
    restoreWindow: async () => ({ restored: false }),
    ...overrides,
  }
}

test('restore selects a tab entry, restores one native session, then removes the accepted record', async () => {
  const service = new RendererRecentlyClosedService()
  const owner = {}
  const snapshot: BrowserShellRecentlyClosedTabsSnapshot = {
    version: 1,
    tabs: [{
      id: 'closed-tab-1',
      closedAt: 20,
      url: 'https://example.com/restored',
      title: 'Restored',
      pinned: true,
    }],
    tabGroups: [],
    windows: [],
  }
  const events: string[] = []
  let restoredSnapshot: unknown = null

  service.bind(owner, binding({
    listEntries: async () => {
      events.push('list')
      return snapshot
    },
    restoreTabSessionSnapshot: async (session) => {
      events.push('restore')
      restoredSnapshot = session
      return [91]
    },
    removeEntry: async (request) => {
      events.push('remove')
      assert.deepEqual(request, { id: 'closed-tab-1', type: 'tab' })
    },
  }))

  assert.equal(await service.restoreEntry({ id: 'closed-tab-1', type: 'tab' }), true)
  assert.deepEqual(events, ['list', 'restore', 'remove'])
  assert.deepEqual(restoredSnapshot, {
    version: 2,
    tabs: [{
      id: 'tab-0',
      url: 'https://example.com/restored',
      title: 'Restored',
      pinned: true,
    }],
    groups: [],
    activeTabId: 'tab-0',
  })
})

test('restore routes window entries to main without removing them twice', async () => {
  const service = new RendererRecentlyClosedService()
  const owner = {}
  const events: string[] = []
  const snapshot = {
    version: 1,
    tabs: [],
    tabGroups: [],
    windows: [{
      id: 'closed-window-1',
      closedAt: 30,
      window: {},
    }],
  } as unknown as BrowserShellRecentlyClosedTabsSnapshot

  service.bind(owner, binding({
    listEntries: async () => snapshot,
    removeEntry: async () => {
      events.push('remove')
    },
    restoreTabSessionSnapshot: async () => {
      events.push('tab-session')
      return []
    },
    restoreWindow: async (request) => {
      events.push(`window:${request.id}`)
      return { restored: true, entryId: request.id, windowId: 44 }
    },
  }))

  assert.equal(await service.restoreLatestEntry(), true)
  assert.deepEqual(events, ['window:closed-window-1'])
})

test('restore requests are owner-scoped and deduplicated while in flight', async () => {
  const service = new RendererRecentlyClosedService()
  const owner = {}
  let finishRestore: ((ids: readonly number[]) => void) | null = null
  let restoreCount = 0

  const runtimeBinding = binding({
    listEntries: async () => ({
      version: 1,
      tabs: [{ id: 'closed-tab-2', closedAt: 40, url: 'https://example.com/2' }],
      tabGroups: [],
      windows: [],
    }),
    restoreTabSessionSnapshot: async () => {
      restoreCount += 1
      return new Promise<readonly number[]>((resolve) => {
        finishRestore = resolve
      })
    },
  })
  service.bind(owner, runtimeBinding)
  service.bind(owner, runtimeBinding)

  const pendingRestore = service.restoreEntry({ id: 'closed-tab-2', type: 'tab' })
  await Promise.resolve()
  assert.equal(restoreCount, 1)
  assert.equal(await service.restoreLatestEntry(), false)
  assert.ok(finishRestore)
  finishRestore([92])
  assert.equal(await pendingRestore, true)
  assert.equal(service.release(owner), true)
})

test('a replaced runtime owner cannot begin restoring from a stale list result', async () => {
  const service = new RendererRecentlyClosedService()
  const oldOwner = {}
  const currentOwner = {}
  let finishList: ((snapshot: BrowserShellRecentlyClosedTabsSnapshot) => void) | null = null
  let staleRestoreCount = 0
  let currentRestoreCount = 0

  service.bind(oldOwner, binding({
    listEntries: async () => new Promise<BrowserShellRecentlyClosedTabsSnapshot>((resolve) => {
      finishList = resolve
    }),
    restoreTabSessionSnapshot: async () => {
      staleRestoreCount += 1
      return [1]
    },
  }))
  const staleRestore = service.restoreLatestEntry()
  service.bind(currentOwner, binding({
    restoreTabSessionSnapshot: async () => {
      currentRestoreCount += 1
      return [2]
    },
  }))

  assert.ok(finishList)
  finishList({
    version: 1,
    tabs: [{ id: 'stale-tab', closedAt: 10, url: 'https://example.com/stale' }],
    tabGroups: [],
    windows: [],
  })
  assert.equal(await staleRestore, false)
  assert.equal(staleRestoreCount, 0)
  assert.equal(currentRestoreCount, 0)
  assert.equal(service.release(oldOwner), false)
  assert.equal(service.release(currentOwner), true)
})

test('private windows do not list or restore entries', async () => {
  const service = new RendererRecentlyClosedService()
  const owner = {}
  let listCount = 0
  service.bind(owner, binding({
    offTheRecord: true,
    listEntries: async () => {
      listCount += 1
      return { version: 1, tabs: [], tabGroups: [], windows: [] }
    },
  }))

  assert.equal(await service.restoreLatestEntry(), false)
  assert.equal(await service.hasEntry(), false)
  assert.equal(await service.getLatestEntryType(), null)
  assert.equal(listCount, 0)
})

test('recently-closed service builds one durable record from cached browser facts', () => {
  const service = new RendererRecentlyClosedService()
  const owner = {}
  const opener = handle(1)
  const tab = handle(2, {
    autoDiscardable: false,
    discarded: true,
    frozen: true,
    muted: true,
    openerTabId: 1,
    pinned: true,
  })
  const group: TabGroup = {
    id: 'group-2',
    name: 'Research',
    tabIds: [2],
    collapsed: false,
    createdAt: 1,
  }
  const observed = new Map<WebContentsHandle, WebContentsObservedState>([[tab, {
    title: 'Observed title',
    url: 'radius://newtab/?q=1',
  }]])
  service.bind(owner, binding({
    tabManager: {
      list: () => [opener, tab],
      observedState: (candidate) => observed.get(candidate),
    },
    getActiveTabId: () => 2,
    getGroups: () => [group],
    getNavigationHistory: () => ({
      activeIndex: 1,
      entries: [
        { url: 'https://example.com/start', title: 'Start' },
        { url: 'radius://newtab/?q=1', title: 'Observed title' },
      ],
    }),
    getOrderedTabIds: () => [1, 2],
    isTabPinned: () => false,
  }))

  assert.deepEqual(service.prepareTab(tab, 1), {
    url: 'radius://newtab/?q=1',
    tabIndex: 1,
    active: true,
    pinned: true,
    muted: true,
    frozen: true,
    discarded: true,
    navigationHistory: {
      activeIndex: 1,
      entries: [
        { url: 'https://example.com/start', title: 'Start' },
        { url: 'radius://newtab/?q=1', title: 'Observed title' },
      ],
    },
    title: 'Observed title',
    autoDiscardable: false,
    openerTabIndex: 0,
    groupId: 'group-2',
    closingGroup: { groupId: 'group-2', title: 'Research', collapsed: false },
  })
})

test('ordinary pages receive a live restore token and stash exactly once', () => {
  const service = new RendererRecentlyClosedService()
  const owner = {}
  const tokens: string[] = []
  const tab = handle(8, {
    stashForRestore: (token: string) => {
      tokens.push(token)
      return true
    },
  })
  service.bind(owner, binding({
    getOrderedTabIds: () => [8],
  }))

  const request = service.prepareTab(tab, 0)
  assert.match(request?.restoreToken ?? '', /^radius-live-restore:8:/)
  service.stash(tab, request)
  assert.deepEqual(tokens, [request?.restoreToken])
})

test('private windows neither stash nor persist recently-closed records', async () => {
  const service = new RendererRecentlyClosedService()
  const owner = {}
  const calls: string[] = []
  const tab = handle(3, {
    stashForRestore: () => {
      calls.push('stash')
      return true
    },
  })
  service.bind(owner, binding({
    offTheRecord: true,
    getOrderedTabIds: () => [3],
    recordTab: async () => {
      calls.push('record-tab')
    },
    recordTabGroup: async () => {
      calls.push('record-group')
    },
  }))

  const request = service.prepareTab(tab, 0)
  service.stash(tab, request)
  await service.recordTab(request)
  assert.equal(service.prepareGroup({
    id: 'private-group',
    name: 'Private',
    tabIds: [3],
    collapsed: false,
    createdAt: 1,
  }, [tab], [3]), null)
  await service.recordGroup({ groupId: 'private-group', tabs: [request!] })
  assert.deepEqual(calls, [])
})

test('group records preserve authoritative tab indexes and explicit membership', () => {
  const service = new RendererRecentlyClosedService()
  const owner = {}
  const first = handle(5)
  const second = handle(7)
  const group: TabGroup = {
    id: 'group-5',
    name: 'Grouped',
    tabIds: [5, 7],
    collapsed: true,
    createdAt: 1,
    color: 'blue',
  }
  service.bind(owner, binding({
    getGroups: () => [group],
    getOrderedTabIds: () => [1, 5, 6, 7],
  }))

  const request = service.prepareGroup(group, [first, second], [1, 5, 6, 7])
  assert.equal(request?.groupId, group.id)
  assert.equal(request?.title, group.name)
  assert.equal(request?.collapsed, true)
  assert.equal(request?.color, 'blue')
  assert.deepEqual(request?.tabs.map((tab) => ({
    groupId: tab.groupId,
    tabIndex: tab.tabIndex,
  })), [
    { groupId: group.id, tabIndex: 1 },
    { groupId: group.id, tabIndex: 3 },
  ])
})
