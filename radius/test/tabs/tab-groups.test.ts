import assert from 'node:assert/strict'
import test from 'node:test'

import {
  _resetTabGroupIdCounterForTests,
  buildGroupedTabRenderItems,
  buildSidebarTabGroupSlots,
  buildTabGroupsFromNativeSnapshots,
  createGroupWithTab,
  emptyProjectFolderOrderIndexForClosingLastTab,
  isProjectFolderTabGroup,
  mergeNativeAndProductTabGroups,
  moveTabGroupMembership,
  moveTabGroupMembershipBlock,
  nativeMetadataForGroup,
  nativePersistentTabGroupPlacement,
  nativePersistentTabGroupPlacementFromMetadata,
  orderPinnedTabGroupsBySection,
  orderTabIdsForGroupMembershipInsertion,
  orderTabIdsForGroupTabIndex,
  orderTabIdsWithPinnedGroups,
  parseTabGroupsSnapshot,
  preserveEmptyProjectFolderOrderAfterRemovingTabs,
  preserveTabGroupRecordOrder,
  projectNativeTabSessionSnapshot,
  pruneTabGroups,
  pruneTabGroupsAfterRemovingTabs,
  reconcileProjectChatTabGroups,
  renameTabGroup,
  reorderPinnedTabGroupOrder,
  resolveSidebarSlotDropTarget,
  restorePinnedTabIdsFromSnapshot,
  restoreTabLayoutFromSnapshot,
  restoreTabGroupsFromSnapshot,
  serializeTabGroupsSnapshot,
  setTabGroupPinned,
  shouldCommitPinnedTabReorderOnRelease,
  tabMetadataWithChatRestore,
  tabToActivateAfterClosingTabGroup,
  toggleTabGroupCollapsed,
  type TabGroup,
  type SidebarTabGroupSlot,
} from '../../src/renderer/features/tabs/groups/tab-groups.ts'
import {
  browserShellTabSessionSnapshotForNativeRestore,
  normalizeBrowserShellTabSessionSnapshot,
} from '../../src/shared/tabs/tab-session.ts'

for (const count of [30, 70, 200, 1000]) {
  test(`group membership pruning reads members linearly at ${count} tabs`, () => {
    let reads = 0
    const ids = Array.from({ length: count }, (_, i) => i + 1)
    const groups: TabGroup[] = Array.from({ length: Math.ceil(count / 10) }, (_, i) => ({
      id: `group-${i}`, name: `Group ${i}`, collapsed: false,
      tabIds: new Proxy(ids.slice(i * 10, (i + 1) * 10).reverse(), {
        get(target, property, receiver) {
          if (typeof property === 'string' && /^(0|[1-9]\d*)$/.test(property)) reads += 1
          return Reflect.get(target, property, receiver)
        },
      }),
    }))
    const result = pruneTabGroups(groups, ids)
    console.log(`ALGORITHM group-membership tabs=${count} memberReads=${reads}`)
    assert.ok(reads <= 3 * count, `Member reads ${reads} exceed the linear bound ${3 * count}`)
    assert.deepEqual(result.flatMap(group => group.tabIds), ids)
  })
}

test('indexed membership preserves filter semantics for overlap, duplicates, missing tabs and native order', () => {
  let seed = 0x53117
  const next = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed }
  for (let fixture = 0; fixture < 100; fixture++) {
    const ids = Array.from({ length: next() % 70 }, () => next() % 40)
    const groups: TabGroup[] = Array.from({ length: next() % 25 }, (_, i) => ({
      id: `group-${i}`, name: `Group ${i}`, collapsed: i % 2 === 0, nativeOrderIndex: i,
      tabIds: Array.from({ length: next() % 25 }, () => next() % 60),
    }))
    const before = structuredClone(groups)
    const expected = groups.map(group => ({...group, tabIds: ids.filter(id => group.tabIds.includes(id))}))
      .filter(group => group.tabIds.length > 0)
    assert.deepEqual(pruneTabGroups(groups, ids), expected)
    assert.deepEqual(groups, before, 'Indexing must not mutate input membership')
  }
})
import {
  linkSavedTabGroupToProject,
  normalizeBrowserShellSavedTabGroupMetadata,
  savedTabGroupEnsureCandidateIds,
  savedTabGroupIdForProject,
  unlinkSavedTabGroupMetadata,
} from '../../src/shared/tabs/saved-tab-groups.ts'

test('saved project group metadata keeps one Chromium GUID per project', () => {
  const initial = normalizeBrowserShellSavedTabGroupMetadata({
    version: 99,
    groups: {
      'saved-old': { projectId: 'project:one' },
      malformed: { projectId: '' },
    },
  })
  const linked = linkSavedTabGroupToProject(initial, 'saved-new', 'project:one')
  const withSecondProject = linkSavedTabGroupToProject(linked, 'saved-two', 'project:two')

  assert.deepEqual(withSecondProject, {
    version: 1,
    groups: {
      'saved-new': { projectId: 'project:one' },
      'saved-two': { projectId: 'project:two' },
    },
  })
  assert.equal(savedTabGroupIdForProject(withSecondProject, 'project:one'), 'saved-new')
  assert.equal(savedTabGroupIdForProject(withSecondProject, 'project:two'), 'saved-two')
  assert.equal(savedTabGroupIdForProject(withSecondProject, 'project:missing'), null)
  assert.deepEqual(
    savedTabGroupEnsureCandidateIds('saved-canonical', 'saved-stale-renderer'),
    ['saved-canonical', 'saved-stale-renderer'],
  )
  assert.deepEqual(
    savedTabGroupEnsureCandidateIds('saved-canonical', 'saved-canonical'),
    ['saved-canonical'],
  )
  assert.deepEqual(unlinkSavedTabGroupMetadata(withSecondProject, 'saved-new'), {
    version: 1,
    groups: {
      'saved-two': { projectId: 'project:two' },
    },
  })
})

test('creating a group removes the tab from older groups', () => {
  _resetTabGroupIdCounterForTests()

  const previous: TabGroup[] = [
    { id: 'old', name: 'Old', tabIds: [1, 2], collapsed: false, createdAt: 1 },
  ]

  const next = createGroupWithTab(previous, 2, 'New')

  assert.deepEqual(next[0], { ...previous[0], tabIds: [1] })
  assert.equal(next[1].name, 'New')
  assert.deepEqual(next[1].tabIds, [2])
})

test('group tab-index order maps to the flat tab strip order', () => {
  assert.deepEqual(
    orderTabIdsForGroupTabIndex([1, 2, 3, 4, 5, 6, 7], [1], [2, 3, 4, 5, 6], 2),
    [2, 3, 1, 4, 5, 6, 7],
  )
  assert.deepEqual(
    orderTabIdsForGroupTabIndex([2, 3, 1, 4, 5, 6, 7], [1], [2, 3, 1, 4, 5, 6], 0),
    [1, 2, 3, 4, 5, 6, 7],
  )
  assert.deepEqual(
    orderTabIdsForGroupTabIndex([1, 2, 3, 4, 5, 6, 7], [1], [2, 3, 4, 5, 6]),
    [2, 3, 4, 5, 6, 1, 7],
  )
  assert.deepEqual(
    orderTabIdsForGroupTabIndex([1, 2, 3, 4, 5, 6, 7], [2, 3], [2, 3, 4, 5, 6], 2),
    [1, 4, 5, 2, 3, 6, 7],
  )
})

test('adding the first tab to an empty pinned project group honors the group order', () => {
  const emptyTopGroups: TabGroup[] = [
    {
      id: 'empty',
      name: 'Empty Project',
      tabIds: [],
      collapsed: false,
      createdAt: 1,
      kind: 'project-chat',
      pinned: true,
      projectId: 'project:empty',
    },
    {
      id: 'live',
      name: 'Live Project',
      tabIds: [2],
      collapsed: false,
      createdAt: 2,
      kind: 'project-chat',
      pinned: true,
      projectId: 'project:live',
    },
  ]

  assert.deepEqual(
    orderTabIdsForGroupMembershipInsertion([1, 2, 3], [3], emptyTopGroups, 'empty', [1], 0),
    [1, 3, 2],
  )

  const emptyBottomGroups = [...emptyTopGroups].reverse()
  assert.deepEqual(
    orderTabIdsForGroupMembershipInsertion([1, 2, 3], [3], emptyBottomGroups, 'empty', [1], 0),
    [1, 2, 3],
  )
})

test('empty project groups keep durable saved identity and discard deleted live ids', () => {
  const next = pruneTabGroups([
    {
      id: 'native-42',
      savedGroupId: '69c9f77c-9597-45aa-aaf7-a829d349c42e',
      nativeGroupId: 42,
      nativeOrderIndex: 3,
      name: 'Durable Project',
      tabIds: [],
      collapsed: false,
      createdAt: 1,
      kind: 'project-chat',
      projectId: 'project:durable',
      pinned: true,
    },
  ], [])

  assert.deepEqual(next, [{
    id: 'native-42',
    savedGroupId: '69c9f77c-9597-45aa-aaf7-a829d349c42e',
    name: 'Durable Project',
    tabIds: [],
    collapsed: false,
    createdAt: 1,
    kind: 'project-chat',
    projectId: 'project:durable',
    pinned: true,
  }])
})

test('project group native metadata links the saved GUID without preserving a fake empty group', () => {
  const metadata = nativeMetadataForGroup({
    id: 'project-chat:project:durable',
    savedGroupId: '69c9f77c-9597-45aa-aaf7-a829d349c42e',
    nativeGroupId: 52,
    name: 'Durable Project',
    tabIds: [7],
    collapsed: false,
    createdAt: 1,
    kind: 'project-chat',
    projectId: 'project:durable',
    pinned: true,
  })

  assert.equal(metadata?.radius?.group?.savedGroupId, '69c9f77c-9597-45aa-aaf7-a829d349c42e')
  assert.equal(metadata?.radius?.group?.preserveWhenEmpty, undefined)
})

test('native session normalization recovers saved group identity from group metadata', () => {
  const snapshot = normalizeBrowserShellTabSessionSnapshot({
    version: 3,
    tabs: [{ id: 'tab-1', url: 'https://example.test' }],
    groups: [{
      id: 'native-52',
      name: 'Durable Project',
      collapsed: false,
      createdAt: 1,
      tabIds: ['tab-1'],
      metadata: {
        radius: {
          group: {
            kind: 'project-chat',
            projectId: 'project:durable',
            savedGroupId: '69c9f77c-9597-45aa-aaf7-a829d349c42e',
          },
        },
      },
    }],
    activeTabId: 'tab-1',
  })

  assert.equal(snapshot?.groups[0]?.savedGroupId, '69c9f77c-9597-45aa-aaf7-a829d349c42e')
})

test('native session restore preserves durable empty project records explicitly', () => {
  const snapshot = normalizeBrowserShellTabSessionSnapshot({
    version: 3,
    tabs: [{ id: 'tab-1', url: 'https://example.test' }],
    groups: [{
      id: 'project-chat:project:durable',
      savedGroupId: '69c9f77c-9597-45aa-aaf7-a829d349c42e',
      nativeGroupId: 52,
      name: 'Durable Project',
      collapsed: false,
      createdAt: 1,
      tabIds: [],
      metadata: {
        radius: {
          group: {
            kind: 'project-chat',
            projectId: 'project:durable',
            savedGroupId: '69c9f77c-9597-45aa-aaf7-a829d349c42e',
          },
        },
      },
    }],
    activeTabId: 'tab-1',
  })
  assert.ok(snapshot)
  assert.equal(snapshot.groups.length, 1)
  assert.equal(snapshot.groups[0].nativeGroupId, 52)

  const nativeSnapshot = browserShellTabSessionSnapshotForNativeRestore(snapshot)
  assert.equal(nativeSnapshot.groups.length, 1)
  assert.equal(nativeSnapshot.groups[0].preserveWhenEmpty, true)
  assert.equal(nativeSnapshot.groups[0].emptyGroupOrderIndex, undefined)
})

test('session restore classifies only active and protected tabs for eager loading', () => {
  const serialized = serializeTabGroupsSnapshot(
    [
      { tabId: 10, url: 'https://active.test' },
      { tabId: 20, url: 'radius://chat/?id=chat%3Astreaming', autoDiscardable: false },
      { tabId: 30, url: 'https://ordinary.test' },
    ],
    [],
    10,
  )

  assert.deepEqual(
    serialized.tabs.map((tab) => tab.restoreDisposition),
    ['immediate', 'eager', 'on-demand'],
  )

  const legacy = normalizeBrowserShellTabSessionSnapshot({
    version: 3,
    tabs: [
      { id: 'ordinary', url: 'https://ordinary.test' },
      { id: 'protected', url: 'radius://chat/?id=chat%3Aunread', autoDiscardable: false },
      { id: 'active', url: 'https://active.test' },
    ],
    groups: [],
    activeTabId: 'active',
  })
  assert.ok(legacy)

  const nativeSnapshot = browserShellTabSessionSnapshotForNativeRestore(legacy)
  assert.deepEqual(
    nativeSnapshot.tabs.map((tab) => tab.restoreDisposition),
    ['on-demand', 'eager', 'immediate'],
  )
})

test('adding the first tab to an empty unpinned project group honors its placeholder order', () => {
  const groups: TabGroup[] = [
    {
      id: 'empty',
      name: 'Empty Project',
      tabIds: [],
      collapsed: false,
      createdAt: 1,
      kind: 'project-chat',
      projectId: 'project:empty',
      emptyGroupOrderIndex: 1,
    },
    { id: 'live', name: 'Live', tabIds: [2], collapsed: false, createdAt: 2 },
  ]

  assert.deepEqual(
    orderTabIdsForGroupMembershipInsertion([1, 2, 3], [3], groups, 'empty', [], 0),
    [1, 3, 2],
  )
})

test('adding the first tab to an empty unpinned project group resolves after pinned tabs', () => {
  const groups: TabGroup[] = [
    {
      id: 'empty',
      name: 'Empty Project',
      tabIds: [],
      collapsed: false,
      createdAt: 1,
      kind: 'project-chat',
      projectId: 'project:empty',
      emptyGroupOrderIndex: 1,
    },
  ]

  assert.deepEqual(
    orderTabIdsForGroupMembershipInsertion([9, 1, 2, 3], [3], groups, 'empty', [9], 0),
    [9, 1, 3, 2],
  )
})

test('adding the first tab to an empty project group accounts for earlier empty placeholders', () => {
  const groups: TabGroup[] = [
    {
      id: 'empty-before',
      name: 'Empty Before',
      tabIds: [],
      collapsed: false,
      createdAt: 1,
      kind: 'project-chat',
      projectId: 'project:before',
      emptyGroupOrderIndex: 0,
    },
    {
      id: 'empty-target',
      name: 'Empty Target',
      tabIds: [],
      collapsed: false,
      createdAt: 2,
      kind: 'project-chat',
      projectId: 'project:target',
      emptyGroupOrderIndex: 1,
    },
  ]

  assert.deepEqual(
    orderTabIdsForGroupMembershipInsertion([1, 2, 3], [3], groups, 'empty-target', [], 0),
    [3, 1, 2],
  )
})

test('closing last tab in an unpinned project group stores its normal sidebar frame order', () => {
  const groups: TabGroup[] = [
    {
      id: 'native-2',
      nativeGroupId: 2,
      nativeOrderIndex: 0,
      name: 'Pinned Project',
      tabIds: [12],
      collapsed: false,
      createdAt: 1,
      pinned: true,
      kind: 'project-chat',
      projectId: 'project:pinned',
    },
    {
      id: 'native-1',
      nativeGroupId: 1,
      nativeOrderIndex: 5,
      name: 'Unpinned Project',
      tabIds: [13],
      collapsed: false,
      createdAt: 2,
      kind: 'project-chat',
      projectId: 'project:normal',
    },
  ]

  const emptyGroupOrderIndex = emptyProjectFolderOrderIndexForClosingLastTab(
    [12, 1, 2, 3, 4, 13, 5],
    13,
    groups,
    [],
  )

  assert.equal(emptyGroupOrderIndex, 4)

  const slotsAfterClose = buildSidebarTabGroupSlots(
    [1, 2, 3, 4, 5],
    [{
        ...groups[1],
        tabIds: [],
        emptyGroupOrderIndex,
    }],
    (tabId) => tabId,
  )

  assert.deepEqual(
    slotsAfterClose.map((slot) =>
      slot.kind === 'group-title-slot' ? `group:${slot.group.id}` : `tab:${slot.tabId}`,
    ),
    ['tab:1', 'tab:2', 'tab:3', 'tab:4', 'group:native-1', 'tab:5'],
  )
})

test('agent tab groups preserve managed pinned agent metadata', () => {
  const next = createGroupWithTab([], 7, 'Agent Tabs', 'agent-tabs', {
    kind: 'agent',
    managed: true,
    collapsed: false,
    pinned: true,
  })

  assert.deepEqual(next, [{
    id: 'agent-tabs',
    name: 'Agent Tabs',
    tabIds: [7],
    collapsed: false,
    createdAt: next[0].createdAt,
    kind: 'agent',
    managed: true,
    pinned: true,
  }])
})

test('reordering pinned tab groups supports empty project folder groups', () => {
  const groups: TabGroup[] = [
    {
      id: 'empty-a',
      name: 'Project A',
      tabIds: [],
      collapsed: false,
      createdAt: 1,
      kind: 'project-chat',
      pinned: true,
      projectId: 'project:a',
    },
    { id: 'loose', name: 'Loose', tabIds: [9], collapsed: false, createdAt: 2 },
    {
      id: 'non-empty',
      name: 'Project B',
      tabIds: [3],
      collapsed: false,
      createdAt: 3,
      kind: 'project-chat',
      pinned: true,
      projectId: 'project:b',
    },
    {
      id: 'empty-c',
      name: 'Project C',
      tabIds: [],
      collapsed: false,
      createdAt: 4,
      kind: 'project-chat',
      pinned: true,
      projectId: 'project:c',
    },
  ]

  assert.deepEqual(
    reorderPinnedTabGroupOrder(groups, 'empty-c', 0).map((group) => group.id),
    ['empty-c', 'loose', 'empty-a', 'non-empty'],
  )
  assert.deepEqual(
    reorderPinnedTabGroupOrder(groups, 'empty-a', 2).map((group) => group.id),
    ['non-empty', 'loose', 'empty-c', 'empty-a'],
  )

  const emptyBeforeLiveProjectGroups: TabGroup[] = [
    {
      id: 'empty',
      name: 'Empty Project',
      tabIds: [],
      collapsed: false,
      createdAt: 1,
      kind: 'project-chat',
      pinned: true,
      projectId: 'project:empty',
    },
    {
      id: 'live',
      name: 'Live Project',
      tabIds: [3],
      collapsed: false,
      createdAt: 2,
      kind: 'project-chat',
      pinned: true,
      projectId: 'project:live',
    },
  ]
  assert.deepEqual(
    reorderPinnedTabGroupOrder(
      pruneTabGroups(emptyBeforeLiveProjectGroups, [3]),
      'live',
      0,
    ).map((group) => group.id),
    ['live', 'empty'],
  )

  const liveBeforeEmptyProjectGroups = [...emptyBeforeLiveProjectGroups].reverse()
  assert.deepEqual(
    reorderPinnedTabGroupOrder(
      pruneTabGroups(liveBeforeEmptyProjectGroups, [3]),
      'live',
      1,
    ).map((group) => group.id),
    ['empty', 'live'],
  )
})

test('project groups created from explicit attach preserve project metadata without becoming managed', () => {
  const next = createGroupWithTab([], 9, 'Worktree', 'native-12', {
    kind: 'project-chat',
    managed: false,
    pinned: true,
    projectId: 'project:%2FUsers%2Fme%2Fworktree',
    workspaceKind: 'worktree',
  })

  assert.deepEqual(next, [{
    id: 'native-12',
    name: 'Worktree',
    tabIds: [9],
    collapsed: false,
    createdAt: next[0].createdAt,
    kind: 'project-chat',
    managed: false,
    pinned: true,
    projectId: 'project:%2FUsers%2Fme%2Fworktree',
    workspaceKind: 'worktree',
  }])
})

test('project chat reconciliation leaves explicit project groups alone', () => {
  const groups: TabGroup[] = [
    {
      id: 'native-12',
      nativeGroupId: 12,
      name: 'Worktree',
      tabIds: [9],
      collapsed: false,
      createdAt: 1,
      kind: 'project-chat',
      managed: false,
      pinned: true,
      projectId: 'project:%2FUsers%2Fme%2Fworktree',
      workspaceKind: 'worktree',
    },
  ]

  assert.deepEqual(reconcileProjectChatTabGroups(groups, [9], []), groups)
})

test('project chat reconciliation preserves agent-managed groups', () => {
  const groups: TabGroup[] = [
    {
      id: 'agent-tabs',
      name: 'Agent Tabs',
      tabIds: [2],
      collapsed: false,
      createdAt: 1,
      kind: 'agent',
      managed: true,
    },
  ]

  assert.deepEqual(
    reconcileProjectChatTabGroups(groups, [1, 2], []),
    groups,
  )
})

test('rename and collapse preserve group membership', () => {
  const groups: TabGroup[] = [
    { id: 'group', name: 'Group 1', tabIds: [1, 2], collapsed: false, createdAt: 1 },
  ]

  const renamed = renameTabGroup(groups, 'group', 'Work')
  const collapsed = toggleTabGroupCollapsed(renamed, 'group')

  assert.equal(collapsed[0].name, 'Work')
  assert.equal(collapsed[0].collapsed, true)
  assert.deepEqual(collapsed[0].tabIds, [1, 2])
})

test('empty project folder groups can stay collapsed after reconciliation', () => {
  const groups: TabGroup[] = [
    {
      id: 'native-12',
      nativeGroupId: 12,
      name: 'Project',
      tabIds: [],
      collapsed: false,
      createdAt: 1,
      kind: 'project-chat',
      pinned: true,
      projectId: 'project:%2Ftmp%2Fproject',
      workspaceKind: 'project',
    },
  ]

  const collapsed = toggleTabGroupCollapsed(groups, 'native-12')
  const expected = { ...groups[0], collapsed: true }
  delete expected.nativeGroupId

  assert.equal(collapsed[0].collapsed, true)
  assert.deepEqual(pruneTabGroups(collapsed, [1, 2]), [expected])
})

test('pinning a group preserves membership and can be reversed', () => {
  const groups: TabGroup[] = [
    {
      id: 'group',
      name: 'Group 1',
      tabIds: [1, 2],
      collapsed: false,
      createdAt: 1,
      emptyGroupOrderIndex: 2,
    },
  ]

  const pinned = setTabGroupPinned(groups, 'group', true)
  assert.deepEqual(pinned, [{
    id: 'group',
    name: 'Group 1',
    tabIds: [1, 2],
    collapsed: false,
    createdAt: 1,
    pinned: true,
  }])

  const unpinned = setTabGroupPinned(pinned, 'group', false)
  assert.deepEqual(unpinned, [{
    id: 'group',
    name: 'Group 1',
    tabIds: [1, 2],
    collapsed: false,
    createdAt: 1,
  }])
})

test('native group metadata reflects group pin changes for native reconciliation', () => {
  const group: TabGroup = {
    id: 'native-7',
    nativeGroupId: 7,
    name: 'Group 1',
    tabIds: [1, 2],
    collapsed: false,
    createdAt: 1,
  }

  assert.deepEqual(nativeMetadataForGroup(setTabGroupPinned([group], 'native-7', true)[0]), {
    electronPersistentTabGroupPlacement: {
      sectionRank: 1,
      sectionOrder: 0,
    },
    radius: {
      group: {
        id: 'native-7',
        name: 'Group 1',
        pinned: true,
        createdAt: 1,
      },
    },
  })
  assert.deepEqual(nativeMetadataForGroup(setTabGroupPinned([{ ...group, pinned: true }], 'native-7', false)[0]), {
    radius: {
      group: {
        id: 'native-7',
        name: 'Group 1',
        pinned: false,
        createdAt: 1,
      },
    },
  })
})

test('native group metadata only persists empty order while the group is empty', () => {
  const emptyProjectGroup: TabGroup = {
    id: 'native-7',
    nativeGroupId: 7,
    name: 'Project',
    tabIds: [],
    collapsed: false,
    createdAt: 1,
    emptyGroupOrderIndex: 3,
    kind: 'project-chat',
    projectId: 'project:%2Ftmp%2Fproject',
  }

  assert.equal(
    nativeMetadataForGroup(emptyProjectGroup)?.radius?.group?.emptyGroupOrderIndex,
    3,
  )
  assert.equal(
    nativeMetadataForGroup({ ...emptyProjectGroup, tabIds: [12] })?.radius?.group?.emptyGroupOrderIndex,
    undefined,
  )
})

test('pinned group tab order is restored after normal group tabs are removed', () => {
  const groups: TabGroup[] = [
    { id: 'pinned', name: 'Pinned', tabIds: [4, 5], collapsed: false, createdAt: 1, pinned: true },
    { id: 'normal', name: 'Normal', tabIds: [2, 3], collapsed: false, createdAt: 2 },
  ]

  assert.deepEqual(
    orderTabIdsWithPinnedGroups([1, 4, 5, 6], [1], groups),
    [1, 4, 5, 6],
  )
})

test('pinned group order is normalized even when backing tab order is interleaved', () => {
  const groups: TabGroup[] = [
    { id: 'pinned-a', name: 'Pinned A', tabIds: [5, 3], collapsed: false, createdAt: 1, pinned: true },
    { id: 'normal', name: 'Normal', tabIds: [4], collapsed: false, createdAt: 2 },
    { id: 'pinned-b', name: 'Pinned B', tabIds: [7], collapsed: false, createdAt: 3, pinned: true },
  ]

  assert.deepEqual(
    orderTabIdsWithPinnedGroups([3, 1, 4, 5, 6, 7], [1], groups),
    [1, 5, 3, 7, 4, 6],
  )
})

test('project groups stay ahead of ordinary pinned groups in native order', () => {
  const groups: TabGroup[] = [
    { id: 'ordinary', name: 'Ordinary', tabIds: [4, 5], collapsed: false, createdAt: 1, pinned: true },
    {
      id: 'project',
      name: 'Project',
      tabIds: [7, 8],
      collapsed: false,
      createdAt: 2,
      pinned: true,
      kind: 'project-chat',
      projectId: 'project-1',
    },
  ]

  assert.deepEqual(
    orderTabIdsWithPinnedGroups([1, 4, 5, 6, 7, 8, 9], [1], groups),
    [1, 7, 8, 4, 5, 6, 9],
  )
  assert.deepEqual(
    orderPinnedTabGroupsBySection(groups).map((group) => group.id),
    ['project', 'ordinary'],
  )
  assert.deepEqual(nativePersistentTabGroupPlacement(groups[1], groups), {
    sectionRank: 0,
    sectionOrder: 0,
  })
  assert.deepEqual(nativePersistentTabGroupPlacement(groups[0], groups), {
    sectionRank: 1,
    sectionOrder: 0,
  })
  assert.deepEqual(
    nativePersistentTabGroupPlacementFromMetadata(nativeMetadataForGroup(groups[1], groups)),
    { sectionRank: 0, sectionOrder: 0 },
  )
})

test('persistent group placement records stable order inside each sidebar section, including empty projects', () => {
  const groups: TabGroup[] = [
    { id: 'ordinary-a', name: 'Ordinary A', tabIds: [1], collapsed: false, createdAt: 1, pinned: true },
    {
      id: 'project-a', name: 'Project A', tabIds: [], collapsed: false, createdAt: 2,
      pinned: true, kind: 'project-chat', projectId: 'project-a',
    },
    { id: 'ordinary-b', name: 'Ordinary B', tabIds: [3], collapsed: false, createdAt: 3, pinned: true },
    {
      id: 'project-b', name: 'Project B', tabIds: [4], collapsed: false, createdAt: 4,
      pinned: true, kind: 'project-chat', projectId: 'project-b',
    },
  ]
  const ordered = orderPinnedTabGroupsBySection(groups)

  assert.deepEqual(ordered.map((group) => group.id), [
    'project-a', 'project-b', 'ordinary-a', 'ordinary-b',
  ])
  assert.deepEqual(ordered.map((group) => nativePersistentTabGroupPlacement(group, ordered)), [
    { sectionRank: 0, sectionOrder: 0 },
    { sectionRank: 0, sectionOrder: 1 },
    { sectionRank: 1, sectionOrder: 0 },
    { sectionRank: 1, sectionOrder: 1 },
  ])
})

test('session serialization preserves distinct project-group section order', () => {
  const groups: TabGroup[] = [
    {
      id: 'project-a', name: 'Project A', tabIds: [1], collapsed: false, createdAt: 1,
      pinned: true, kind: 'project-chat', projectId: 'project-a',
    },
    {
      id: 'project-empty', name: 'Empty Project', tabIds: [], collapsed: false, createdAt: 2,
      pinned: true, kind: 'project-chat', projectId: 'project-empty', emptyGroupOrderIndex: 1,
    },
    {
      id: 'project-b', name: 'Project B', tabIds: [2], collapsed: false, createdAt: 3,
      pinned: true, kind: 'project-chat', projectId: 'project-b',
    },
  ]

  const snapshot = serializeTabGroupsSnapshot(
    [
      { tabId: 1, url: 'https://a.test' },
      { tabId: 2, url: 'https://b.test' },
    ],
    groups,
    1,
  )

  assert.deepEqual(
    snapshot.groups.map((group) =>
      nativePersistentTabGroupPlacementFromMetadata(group.metadata)),
    [
      { sectionRank: 0, sectionOrder: 0 },
      { sectionRank: 0, sectionOrder: 1 },
      { sectionRank: 0, sectionOrder: 2 },
    ],
  )
})

test('native snapshot reconciliation keeps renderer-pinned group collapse state stable', () => {
  const groups: TabGroup[] = [
    {
      id: 'native-42',
      nativeGroupId: 42,
      name: 'Pinned Native',
      tabIds: [2, 3],
      collapsed: false,
      createdAt: 1,
      pinned: true,
    },
  ]

  const next = buildTabGroupsFromNativeSnapshots(
    [
      { tabId: 2, groupId: 42 },
      { tabId: 3, groupId: 42 },
    ],
    [{
      id: 42,
      title: 'Pinned Native',
      collapsed: true,
      metadata: {
        radius: {
          group: {
            id: 'native-42',
            name: 'Pinned Native',
            pinned: true,
            createdAt: 1,
          },
        },
      },
    }],
    groups,
  )

  assert.equal(next[0]?.collapsed, false)
  assert.equal(next[0]?.pinned, true)
  assert.deepEqual(next[0]?.tabIds, [2, 3])
})

test('restore projection materializes preserved-empty project groups as detached records', () => {
  const next = buildTabGroupsFromNativeSnapshots(
    [
      { tabId: 7, groupId: 3 },
    ],
    [
      {
        id: 3,
        groupId: 3,
        index: 0,
        title: 'Live Group',
        collapsed: false,
      },
      {
        id: 9,
        groupId: 9,
        index: 1,
        title: 'Empty Project',
        collapsed: false,
        metadata: {
          radius: {
            group: {
              id: 'project-chat:project%3A%2Ftmp%2Fempty',
              name: 'Empty Project',
              pinned: true,
              kind: 'project-chat',
              projectId: 'project:%2Ftmp%2Fempty',
              emptyGroupOrderIndex: 1,
              createdAt: 5,
            },
          },
        },
      },
    ],
    [],
    { includePreservedEmptyProjectGroups: true },
  )

  assert.equal(next.length, 2)
  const emptyProject = next.find((group) => group.projectId === 'project:%2Ftmp%2Fempty')
  assert.ok(emptyProject, 'expected the preserved-empty project group to materialize')
  assert.deepEqual(emptyProject.tabIds, [])
  assert.equal(emptyProject.kind, 'project-chat')
  assert.equal(emptyProject.pinned, true)
  assert.equal(emptyProject.nativeGroupId, undefined, 'detached records must not keep a native group id')
  assert.equal(emptyProject.nativeOrderIndex, undefined)
  assert.equal(emptyProject.emptyGroupOrderIndex, 1)
  assert.equal(emptyProject.id, 'project-chat:project%3A%2Ftmp%2Fempty')
})

test('restore projection does not materialize preserved-empty non-project sidecars', () => {
  const next = buildTabGroupsFromNativeSnapshots(
    [],
    [
      {
        id: 9,
        groupId: 9,
        index: 0,
        title: 'Plain Group',
        collapsed: false,
        metadata: {
          radius: {
            group: { id: 'group-x-1', name: 'Plain Group', kind: 'user', createdAt: 5 },
          },
        },
      },
    ],
    [],
    { includePreservedEmptyProjectGroups: true },
  )

  assert.deepEqual(next, [])
})

test('native snapshot reconciliation ignores a deleted project group sidecar', () => {
  const previous: TabGroup[] = [
    {
      id: 'native-1',
      nativeGroupId: 1,
      nativeOrderIndex: 4,
      emptyGroupOrderIndex: 4,
      name: 'Project',
      tabIds: [],
      collapsed: false,
      createdAt: 1,
      kind: 'project-chat',
      projectId: 'project:%2Ftmp%2Fproject',
    },
  ]

  const next = buildTabGroupsFromNativeSnapshots(
    [],
    [{
      id: 1,
      groupId: 1,
      index: 4,
      title: 'Project',
      collapsed: false,
      metadata: nativeMetadataForGroup({
        ...previous[0],
        pinned: true,
      }),
    }],
    previous,
  )

  assert.deepEqual(next, [])
})

test('native snapshot reconciliation preserves native group index order after membership changes', () => {
  const next = buildTabGroupsFromNativeSnapshots(
    [
      { tabId: 4, groupId: 20 },
      { tabId: 1, groupId: 10 },
      { tabId: 2, groupId: 10 },
    ],
    [
      {
        id: 10,
        groupId: 10,
        index: 0,
        title: 'Restored first',
        collapsed: false,
        color: 'blue',
      },
      {
        id: 20,
        groupId: 20,
        index: 1,
        title: 'Restored second',
        collapsed: false,
        color: 'red',
      },
    ],
  )

  assert.deepEqual(next.map((group) => group.nativeGroupId), [10, 20])
  assert.deepEqual(next.map((group) => group.tabIds), [[1, 2], [4]])
})

test('native snapshot reconciliation does not restore an empty project from a former live id', () => {
  const previous: TabGroup[] = [
    {
      id: 'native-1',
      nativeGroupId: 1,
      nativeOrderIndex: 2,
      emptyGroupOrderIndex: 2,
      name: 'Project',
      tabIds: [],
      collapsed: false,
      createdAt: 1,
      kind: 'project-chat',
      projectId: 'project:%2Ftmp%2Fproject',
    },
  ]

  const { emptyGroupOrderIndex: _emptyGroupOrderIndex, ...nativeMetadataGroup } = previous[0]
  void _emptyGroupOrderIndex

  const next = buildTabGroupsFromNativeSnapshots(
    [],
    [{
      id: 1,
      groupId: 1,
      index: 0,
      title: 'Project',
      collapsed: false,
      metadata: nativeMetadataForGroup(nativeMetadataGroup),
    }],
    previous,
  )

  assert.deepEqual(next, [])
})

test('native snapshot reconciliation ignores empty-order metadata without live membership', () => {
  const previous: TabGroup[] = [
    {
      id: 'native-1',
      nativeGroupId: 1,
      nativeOrderIndex: 5,
      emptyGroupOrderIndex: 5,
      name: 'Project',
      tabIds: [],
      collapsed: false,
      createdAt: 1,
      kind: 'project-chat',
      projectId: 'project:%2Ftmp%2Fproject',
    },
  ]

  const next = buildTabGroupsFromNativeSnapshots(
    [],
    [{
      id: 1,
      groupId: 1,
      index: 5,
      title: 'Project',
      collapsed: false,
      metadata: nativeMetadataForGroup({
        ...previous[0],
        emptyGroupOrderIndex: 3,
      }),
    }],
    previous,
  )

  assert.deepEqual(next, [])
})

test('pinned tab reorder commits from pinned drop-zone release', () => {
  assert.equal(
    shouldCommitPinnedTabReorderOnRelease({
      sourcePinned: true,
      stageAtRelease: 'reordering',
      releasedInPinnedDropZone: true,
      finalPinnedDropIndex: 0,
    }),
    true,
  )
  assert.equal(
    shouldCommitPinnedTabReorderOnRelease({
      sourcePinned: true,
      stageAtRelease: 'reordering',
      releasedInPinnedDropZone: true,
      finalPinnedDropIndex: null,
    }),
    false,
  )
  assert.equal(
    shouldCommitPinnedTabReorderOnRelease({
      sourcePinned: true,
      stageAtRelease: 'pressed',
      releasedInPinnedDropZone: true,
      finalPinnedDropIndex: 0,
    }),
    false,
  )
  assert.equal(
    shouldCommitPinnedTabReorderOnRelease({
      sourcePinned: false,
      stageAtRelease: 'reordering',
      releasedInPinnedDropZone: true,
      finalPinnedDropIndex: 0,
    }),
    false,
  )
})

test('closing active tab group selects the next tab outside the group', () => {
  assert.equal(tabToActivateAfterClosingTabGroup([1, 2, 3, 4], 2, new Set([2, 3])), 4)
})

test('closing active tab group falls back to the previous outside tab', () => {
  assert.equal(tabToActivateAfterClosingTabGroup([1, 2, 3, 4], 3, new Set([3, 4])), 2)
})

test('closing inactive tab group preserves the active tab', () => {
  assert.equal(tabToActivateAfterClosingTabGroup([1, 2, 3, 4], 1, new Set([2, 3])), 1)
})

test('closing a tab group with no outside tabs has no next tab', () => {
  assert.equal(tabToActivateAfterClosingTabGroup([2, 3], 2, new Set([2, 3])), null)
})

test('pruning removes closed tabs and empty groups', () => {
  const groups: TabGroup[] = [
    { id: 'keep', name: 'Keep', tabIds: [1, 3], collapsed: false, createdAt: 1 },
    { id: 'drop', name: 'Drop', tabIds: [2], collapsed: false, createdAt: 2 },
  ]

  assert.deepEqual(pruneTabGroups(groups, [3, 1]), [
    { ...groups[0], tabIds: [3, 1] },
  ])
})

test('pruning preserves empty project folder groups without remounting the header or collapse state', () => {
  const groups: TabGroup[] = [
    { id: 'keep', name: 'Keep', tabIds: [1], collapsed: false, createdAt: 1 },
    {
      id: 'native-12',
      name: 'Project',
      tabIds: [2],
      collapsed: true,
      createdAt: 2,
      kind: 'project-chat',
      pinned: true,
      projectId: 'project:%2Ftmp%2Fproject',
      workspaceKind: 'project',
    },
  ]

  assert.deepEqual(pruneTabGroups(groups, [1]), [
    groups[0],
    {
      id: 'native-12',
      name: 'Project',
      tabIds: [],
      collapsed: true,
      createdAt: 2,
      kind: 'project-chat',
      pinned: true,
      projectId: 'project:%2Ftmp%2Fproject',
      workspaceKind: 'project',
    },
  ])
})

test('close projection preserves group topology across every 12-tab close permutation', () => {
  const orderedTabIds = Array.from({ length: 12 }, (_, index) => index + 1)
  const groups: TabGroup[] = [
    {
      id: 'project-pinned',
      nativeGroupId: 41,
      nativeOrderIndex: 8,
      name: 'Pinned project',
      tabIds: [1, 2],
      collapsed: true,
      createdAt: 1,
      kind: 'project-chat',
      projectId: 'project:pinned',
      pinned: true,
    },
    {
      id: 'ordinary-a',
      nativeGroupId: 42,
      nativeOrderIndex: 0,
      name: 'Ordinary A',
      tabIds: [3, 4, 5],
      collapsed: false,
      createdAt: 2,
    },
    {
      id: 'project-normal',
      nativeGroupId: 43,
      nativeOrderIndex: 1,
      name: 'Normal project',
      tabIds: [6, 7],
      collapsed: false,
      createdAt: 3,
      kind: 'project-chat',
      projectId: 'project:normal',
    },
    {
      id: 'ordinary-single',
      nativeGroupId: 44,
      nativeOrderIndex: 2,
      name: 'Ordinary single',
      tabIds: [8],
      collapsed: true,
      createdAt: 4,
    },
    {
      id: 'ordinary-c',
      nativeGroupId: 45,
      nativeOrderIndex: 3,
      name: 'Ordinary C',
      tabIds: [9, 10],
      collapsed: false,
      createdAt: 5,
    },
    {
      id: 'project-empty',
      name: 'Already empty project',
      tabIds: [],
      collapsed: true,
      createdAt: 6,
      kind: 'project-chat',
      projectId: 'project:empty',
      emptyGroupOrderIndex: 10,
    },
  ]
  const originalById = new Map(groups.map((group) => [group.id, group]))
  const slotSignature = (nextGroups: readonly TabGroup[], liveTabIds: readonly number[]) =>
    buildSidebarTabGroupSlots(
      liveTabIds.map((tabId) => ({ tabId })),
      nextGroups,
      (entry) => entry.tabId,
    ).map((slot) => slot.kind === 'group-title-slot'
      ? `group:${slot.group.id}`
      : `tab:${slot.tabId}`)

  let permutationCount = 0
  for (let mask = 1; mask < 2 ** orderedTabIds.length; mask += 1) {
    permutationCount += 1
    const removedTabIds = orderedTabIds.filter((_, index) => (mask & (1 << index)) !== 0)
    const removed = new Set(removedTabIds)
    const liveTabIds = orderedTabIds.filter((tabId) => !removed.has(tabId))
    const batch = pruneTabGroupsAfterRemovingTabs(groups, orderedTabIds, removedTabIds)

    const expectedGroupIds = groups
      .filter((group) => (
        isProjectFolderTabGroup(group) || group.tabIds.some((tabId) => !removed.has(tabId))
      ))
      .map((group) => group.id)
    assert.deepEqual(batch.map((group) => group.id), expectedGroupIds, `group order for mask ${mask}`)

    for (const group of batch) {
      const original = originalById.get(group.id)
      assert.ok(original)
      assert.deepEqual(
        group.tabIds,
        original.tabIds.filter((tabId) => !removed.has(tabId)),
        `membership for ${group.id}, mask ${mask}`,
      )
      assert.equal(group.name, original.name)
      assert.equal(group.collapsed, original.collapsed)
      assert.equal(group.createdAt, original.createdAt)
      assert.equal(group.kind, original.kind)
      assert.equal(group.projectId, original.projectId)
      assert.equal(group.pinned, original.pinned)
      if (original.tabIds.every((tabId) => !removed.has(tabId))) {
        assert.deepEqual(group, original, `unrelated group ${group.id} changed for mask ${mask}`)
      }
    }

    let sequentialGroups = groups
    let sequentialOrder = orderedTabIds
    for (const tabId of [...removedTabIds].reverse()) {
      sequentialGroups = pruneTabGroupsAfterRemovingTabs(sequentialGroups, sequentialOrder, [tabId])
      sequentialOrder = sequentialOrder.filter((candidate) => candidate !== tabId)
    }
    assert.deepEqual(
      sequentialGroups.map((group) => ({ id: group.id, tabIds: group.tabIds })),
      batch.map((group) => ({ id: group.id, tabIds: group.tabIds })),
      `sequential topology for mask ${mask}`,
    )
    assert.deepEqual(
      slotSignature(sequentialGroups, liveTabIds),
      slotSignature(batch, liveTabIds),
      `sequential sidebar order for mask ${mask}`,
    )
  }

  assert.equal(permutationCount, 4095)
})

test('pruning orders groups by their first live tab', () => {
  const groups: TabGroup[] = [
    { id: 'middle', name: 'Middle', tabIds: [7], collapsed: false, createdAt: 1 },
    { id: 'first', name: 'First', tabIds: [10, 15], collapsed: false, createdAt: 2 },
    { id: 'last', name: 'Last', tabIds: [5], collapsed: false, createdAt: 3 },
  ]

  assert.deepEqual(pruneTabGroups(groups, [10, 15, 7, 5]), [
    groups[1],
    groups[0],
    groups[2],
  ])
})

test('pruning preserves native group index order when restored members shift', () => {
  const groups: TabGroup[] = [
    {
      id: 'native-20',
      nativeGroupId: 20,
      nativeOrderIndex: 1,
      name: 'Second restored',
      tabIds: [4],
      collapsed: false,
      createdAt: 1,
    },
    {
      id: 'native-10',
      nativeGroupId: 10,
      nativeOrderIndex: 0,
      name: 'First restored',
      tabIds: [2],
      collapsed: false,
      createdAt: 2,
    },
  ]

  const pruned = pruneTabGroups(groups, [4, 2])

  assert.deepEqual(pruned.map((group) => group.id), ['native-10', 'native-20'])
})

test('pruning after closing the last unpinned project tab preserves the folder slot', () => {
  const groups: TabGroup[] = [
    {
      id: 'native-1',
      nativeGroupId: 1,
      nativeOrderIndex: 0,
      name: 'Project',
      tabIds: [22],
      collapsed: false,
      createdAt: 1,
      kind: 'project-chat',
      projectId: 'project:%2Ftmp%2Fproject',
    },
  ]

  const pruned = pruneTabGroupsAfterRemovingTabs(groups, [1, 2, 22, 3, 5], [22])
  assert.equal(pruned[0]?.emptyGroupOrderIndex, 2)

  const slots = buildSidebarTabGroupSlots(
    [{ tabId: 1 }, { tabId: 2 }, { tabId: 3 }, { tabId: 5 }],
    pruned,
    (entry) => entry.tabId,
  )
  assert.deepEqual(slots.map((slot) =>
    slot.kind === 'group-title-slot' ? `group:${slot.group.id}` : `tab:${slot.tabId}`,
  ), [
    'tab:1',
    'tab:2',
    'group:native-1',
    'tab:3',
    'tab:5',
  ])
})

test('pruning after closing a preseeded project tab keeps the sidebar frame slot', () => {
  const groups: TabGroup[] = [
    {
      id: 'native-1',
      nativeGroupId: 1,
      nativeOrderIndex: 5,
      emptyGroupOrderIndex: 4,
      name: 'Project',
      tabIds: [16],
      collapsed: false,
      createdAt: 1,
      kind: 'project-chat',
      projectId: 'project:%2Ftmp%2Fproject',
    },
  ]

  const pruned = pruneTabGroupsAfterRemovingTabs(groups, [12, 1, 2, 3, 4, 16, 5], [16])
  assert.equal(pruned[0]?.emptyGroupOrderIndex, 4)

  const slots = buildSidebarTabGroupSlots(
    [{ tabId: 1 }, { tabId: 2 }, { tabId: 3 }, { tabId: 4 }, { tabId: 5 }],
    pruned,
    (entry) => entry.tabId,
  )
  assert.deepEqual(slots.map((slot) =>
    slot.kind === 'group-title-slot' ? `group:${slot.group.id}` : `tab:${slot.tabId}`,
  ), [
    'tab:1',
    'tab:2',
    'tab:3',
    'tab:4',
    'group:native-1',
    'tab:5',
  ])
})

test('removing the last tab from an unpinned project group preserves the source slot', () => {
  const groups: TabGroup[] = [
    {
      id: 'native-1',
      nativeGroupId: 1,
      nativeOrderIndex: 0,
      name: 'Project',
      tabIds: [22],
      collapsed: false,
      createdAt: 1,
      kind: 'project-chat',
      projectId: 'project:%2Ftmp%2Fproject',
    },
  ]
  const nextGroups = preserveEmptyProjectFolderOrderAfterRemovingTabs(
    groups,
    moveTabGroupMembership(groups, 22, null),
    [1, 2, 22, 3, 5],
    [22],
  )

  const slots = buildSidebarTabGroupSlots(
    [{ tabId: 1 }, { tabId: 2 }, { tabId: 22 }, { tabId: 3 }, { tabId: 5 }],
    nextGroups,
    (entry) => entry.tabId,
  )

  assert.deepEqual(slots.map((slot) =>
    slot.kind === 'group-title-slot' ? `group:${slot.group.id}` : `tab:${slot.tabId}`,
  ), [
    'tab:1',
    'tab:2',
    'group:native-1',
    'tab:22',
    'tab:3',
    'tab:5',
  ])
})

test('project chat reconciliation creates managed pinned project groups and preserves user groups', () => {
  const groups: TabGroup[] = [
    { id: 'user', name: 'User', tabIds: [1, 2, 3], collapsed: false, createdAt: 1 },
  ]

  assert.deepEqual(
    reconcileProjectChatTabGroups(
      groups,
      [1, 2, 3, 4],
      [{ name: 'Project', projectId: 'project:%2Ftmp%2Fproject', tabIds: [2, 4] }],
      99,
    ),
    [
      { id: 'user', name: 'User', tabIds: [1, 3], collapsed: false, createdAt: 1 },
      {
        id: 'project-chat:project:%2Ftmp%2Fproject',
        name: 'Project',
        tabIds: [2, 4],
        collapsed: false,
        createdAt: 99,
        pinned: true,
        kind: 'project-chat',
        managed: true,
        projectId: 'project:%2Ftmp%2Fproject',
      },
    ],
  )
})

test('reconciling an existing managed group keeps it pinned and stable', () => {
  const groups: TabGroup[] = [
    {
      id: 'project-chat:project:%2Ftmp%2Fproject',
      name: 'Project',
      tabIds: [2, 4],
      collapsed: false,
      createdAt: 1,
      pinned: true,
      kind: 'project-chat',
      managed: true,
      projectId: 'project:%2Ftmp%2Fproject',
    },
  ]

  const next = reconcileProjectChatTabGroups(
    groups,
    [1, 2, 3, 4],
    [{ name: 'Project', projectId: 'project:%2Ftmp%2Fproject', tabIds: [2, 4] }],
    99,
  )

  // No structural change → identity-preserving (returns the original array
  // so React memos see no diff).
  assert.equal(next, groups)
  assert.equal(next[0].pinned, true)
})

test('project chat reconciliation follows reordered tab order for managed pinned groups', () => {
  const groups: TabGroup[] = [
    {
      id: 'project-chat:a',
      name: 'A',
      tabIds: [1],
      collapsed: false,
      createdAt: 1,
      pinned: true,
      kind: 'project-chat',
      managed: true,
      projectId: 'a',
    },
    {
      id: 'project-chat:b',
      name: 'B',
      tabIds: [2],
      collapsed: false,
      createdAt: 2,
      pinned: true,
      kind: 'project-chat',
      managed: true,
      projectId: 'b',
    },
  ]

  assert.deepEqual(
    reconcileProjectChatTabGroups(
      groups,
      [2, 1],
      [
        { name: 'A', projectId: 'a', tabIds: [1] },
        { name: 'B', projectId: 'b', tabIds: [2] },
      ],
      99,
    ).map((group) => group.id),
    ['project-chat:b', 'project-chat:a'],
  )
})

test('project chat reconciliation drops stale managed groups', () => {
  const groups: TabGroup[] = [
    {
      id: 'project-chat:old',
      name: 'Old',
      tabIds: [2],
      collapsed: false,
      createdAt: 1,
      kind: 'project-chat',
      managed: true,
      projectId: 'old',
    },
    { id: 'user', name: 'User', tabIds: [1], collapsed: false, createdAt: 2 },
  ]

  assert.deepEqual(reconcileProjectChatTabGroups(groups, [1, 2], [], 99), [
    { id: 'user', name: 'User', tabIds: [1], collapsed: false, createdAt: 2 },
  ])
})

test('native tab group merge lets managed project groups keep their pinned projection', () => {
  const projectGroup: TabGroup = {
    id: 'project-chat:project:%2Ftmp%2Fworktree',
    name: 'Worktree',
    tabIds: [2],
    collapsed: false,
    createdAt: 1,
    pinned: true,
    kind: 'project-chat',
    managed: true,
    projectId: 'project:%2Ftmp%2Fworktree',
    workspaceKind: 'worktree',
  }
  const nativeGroups: TabGroup[] = [
    {
      id: 'native-7',
      nativeGroupId: 7,
      name: 'Worktree',
      tabIds: [2],
      collapsed: false,
      createdAt: 2,
    },
  ]

  assert.deepEqual(
    mergeNativeAndProductTabGroups([projectGroup], nativeGroups, [1, 2]),
    [projectGroup],
  )
})

test('native tab group merge removes managed project tabs from ordinary native groups', () => {
  const projectGroup: TabGroup = {
    id: 'project-chat:project:%2Ftmp%2Fworktree',
    name: 'Worktree',
    tabIds: [2],
    collapsed: false,
    createdAt: 1,
    pinned: true,
    kind: 'project-chat',
    managed: true,
    projectId: 'project:%2Ftmp%2Fworktree',
    workspaceKind: 'worktree',
  }
  const nativeGroup: TabGroup = {
    id: 'native-7',
    nativeGroupId: 7,
    name: 'Native',
    tabIds: [2, 3],
    collapsed: false,
    createdAt: 2,
  }

  assert.deepEqual(
    mergeNativeAndProductTabGroups([projectGroup], [nativeGroup], [1, 2, 3]),
    [
      projectGroup,
      { ...nativeGroup, tabIds: [3] },
    ],
  )
})

test('native tab group merge interleaves project groups by live tab order', () => {
  const firstNativeGroup: TabGroup = {
    id: 'native-2',
    nativeGroupId: 2,
    name: 'Native 2',
    tabIds: [7],
    collapsed: false,
    createdAt: 1,
    pinned: true,
  }
  const secondNativeGroup: TabGroup = {
    id: 'native-1',
    nativeGroupId: 1,
    name: 'Native 1',
    tabIds: [5],
    collapsed: false,
    createdAt: 2,
    pinned: true,
  }
  const projectGroup: TabGroup = {
    id: 'native-3',
    nativeGroupId: 3,
    name: 'Project',
    tabIds: [10, 15],
    collapsed: false,
    createdAt: 3,
    pinned: true,
    kind: 'project-chat',
  }

  assert.deepEqual(
    mergeNativeAndProductTabGroups(
      [firstNativeGroup, secondNativeGroup, projectGroup],
      [projectGroup, firstNativeGroup, secondNativeGroup],
      [10, 15, 7, 5, 1],
    ),
    [projectGroup, firstNativeGroup, secondNativeGroup],
  )
})

test('canonical close snapshots follow native group order without a local preservation heuristic', () => {
  const project: TabGroup = {
    id: 'project',
    nativeGroupId: 30,
    name: 'Project',
    tabIds: [6, 7],
    collapsed: false,
    createdAt: 1,
    pinned: true,
    kind: 'project-chat',
    projectId: 'project:close-order',
  }
  const emptyProject: TabGroup = {
    id: 'empty-project',
    name: 'Empty project',
    tabIds: [],
    collapsed: false,
    createdAt: 2,
    pinned: true,
    kind: 'project-chat',
    projectId: 'project:empty-close-order',
  }
  const ordinaryA: TabGroup = {
    id: 'native-10',
    nativeGroupId: 10,
    name: 'Ordinary A',
    tabIds: [2, 4],
    collapsed: false,
    createdAt: 3,
  }
  const ordinaryB: TabGroup = {
    id: 'native-20',
    nativeGroupId: 20,
    name: 'Ordinary B',
    tabIds: [5],
    collapsed: false,
    createdAt: 4,
  }

  const next = mergeNativeAndProductTabGroups(
    [project, emptyProject, ordinaryA, ordinaryB],
    [
      { ...ordinaryA, nativeOrderIndex: 0 },
      { ...project, nativeOrderIndex: 1 },
    ],
    [1, 2, 4, 6, 7, 8],
  )

  assert.deepEqual(next.map((group) => group.id), [ordinaryA.id, project.id, emptyProject.id])
  assert.deepEqual(next.find((group) => group.id === ordinaryA.id)?.tabIds, [2, 4])
  assert.deepEqual(next.find((group) => group.id === project.id)?.tabIds, [6, 7])
})

test('close folds preserve durable group-record order after native deletes an empty live group', () => {
  const previous = [
    { id: 'project', name: 'Project', tabIds: [7], collapsed: false, createdAt: 1, pinned: true, kind: 'project-chat', projectId: 'p' },
    { id: 'empty-project', name: 'Empty', tabIds: [], collapsed: false, createdAt: 2, pinned: true, kind: 'project-chat', projectId: 'empty' },
    { id: 'ordinary', name: 'Ordinary', tabIds: [3], collapsed: false, createdAt: 3 },
  ] as TabGroup[]
  const projected = [
    { ...previous[2] },
    { ...previous[0], tabIds: [], nativeGroupId: undefined },
    { ...previous[1] },
  ]

  assert.deepEqual(
    preserveTabGroupRecordOrder(previous, projected).map((group) => group.id),
    ['project', 'empty-project', 'ordinary'],
  )
})

test('native reconciliation keeps an empty project at its durable strip position', () => {
  const project: TabGroup = {
    id: 'project',
    name: 'Project',
    tabIds: [],
    collapsed: false,
    createdAt: 1,
    pinned: true,
    kind: 'project-chat',
    projectId: 'project:live',
    emptyGroupOrderIndex: 0,
  }
  const emptyProject: TabGroup = {
    id: 'empty-project',
    name: 'Empty project',
    tabIds: [],
    collapsed: false,
    createdAt: 2,
    pinned: true,
    kind: 'project-chat',
    projectId: 'project:empty',
    emptyGroupOrderIndex: 2,
  }
  const ordinary: TabGroup = {
    id: 'native-10',
    nativeGroupId: 10,
    nativeOrderIndex: 2,
    name: 'Ordinary',
    tabIds: [2],
    collapsed: false,
    createdAt: 3,
  }

  const merged = mergeNativeAndProductTabGroups(
    [project, emptyProject, ordinary],
    [ordinary],
    [8, 1, 2],
  )

  assert.deepEqual(merged.map((group) => group.id), [project.id, emptyProject.id, ordinary.id])
})

test('native tab group merge does not duplicate native-backed pinned groups', () => {
  const pinnedGroup: TabGroup = {
    id: 'native-7',
    nativeGroupId: 7,
    name: 'Pinned',
    tabIds: [2, 3],
    collapsed: false,
    createdAt: 1,
    pinned: true,
  }

  assert.deepEqual(
    mergeNativeAndProductTabGroups([pinnedGroup], [pinnedGroup], [1, 2, 3]),
    [pinnedGroup],
  )
})

test('native tab group merge preserves pinned project order when a sibling is empty', () => {
  const liveProjectGroup: TabGroup = {
    id: 'native-1',
    nativeGroupId: 1,
    name: 'Live Project',
    tabIds: [8],
    collapsed: false,
    createdAt: 1,
    pinned: true,
    kind: 'project-chat',
    projectId: 'project:live',
    workspaceKind: 'worktree',
  }
  const emptyProjectGroup: TabGroup = {
    id: 'native-2',
    nativeGroupId: 2,
    nativeOrderIndex: 0,
    name: 'Empty Project',
    tabIds: [],
    collapsed: false,
    createdAt: 2,
    pinned: true,
    kind: 'project-chat',
    projectId: 'project:empty',
    workspaceKind: 'worktree',
    emptyGroupOrderIndex: 0,
  }

  const merged = mergeNativeAndProductTabGroups(
    [liveProjectGroup, emptyProjectGroup],
    [
      { ...liveProjectGroup, nativeOrderIndex: 0 },
      emptyProjectGroup,
    ],
    [8, 1, 2, 3],
  )

  assert.deepEqual(merged.map((group) => group.id), ['native-1', 'native-2'])
  assert.deepEqual(merged[0].tabIds, [8])
  assert.deepEqual(merged[1].tabIds, [])
})

test('flattening one native group into another preserves an unrelated empty project group', () => {
  const emptyProjectGroup: TabGroup = {
    id: 'project-chat:project:empty',
    name: 'Empty Project',
    tabIds: [],
    collapsed: true,
    createdAt: 1,
    pinned: false,
    kind: 'project-chat',
    managed: true,
    projectId: 'project:empty',
    workspaceKind: 'worktree',
    emptyGroupOrderIndex: 0,
  }
  const formerSourceGroup: TabGroup = {
    id: 'native-10',
    nativeGroupId: 10,
    name: 'Source',
    tabIds: [2],
    collapsed: false,
    createdAt: 2,
  }
  const mergedTargetGroup: TabGroup = {
    id: 'native-11',
    nativeGroupId: 11,
    name: 'Target',
    tabIds: [1, 2],
    collapsed: false,
    createdAt: 3,
  }

  const merged = mergeNativeAndProductTabGroups(
    [emptyProjectGroup, formerSourceGroup],
    [mergedTargetGroup],
    [1, 2],
  )

  assert.deepEqual(
    new Set(merged.map((group) => group.id)),
    new Set([emptyProjectGroup.id, mergedTargetGroup.id]),
  )
  assert.deepEqual(merged.find((group) => group.id === emptyProjectGroup.id)?.tabIds, [])
  assert.equal(merged.some((group) => group.id === formerSourceGroup.id), false)
})

test('native tab group merge keeps previous empty pinned project order for tied native indexes', () => {
  const emptyFirst: TabGroup = {
    id: 'native-2',
    nativeGroupId: 2,
    nativeOrderIndex: 0,
    name: 'Empty First',
    tabIds: [],
    collapsed: false,
    createdAt: 1,
    pinned: true,
    kind: 'project-chat',
    projectId: 'project:first',
    workspaceKind: 'worktree',
    emptyGroupOrderIndex: 0,
  }
  const emptySecond: TabGroup = {
    id: 'native-1',
    nativeGroupId: 1,
    nativeOrderIndex: 0,
    name: 'Empty Second',
    tabIds: [],
    collapsed: false,
    createdAt: 2,
    pinned: true,
    kind: 'project-chat',
    projectId: 'project:second',
    workspaceKind: 'worktree',
    emptyGroupOrderIndex: 0,
  }

  const merged = mergeNativeAndProductTabGroups(
    [emptyFirst, emptySecond],
    [emptySecond, emptyFirst],
    [1, 2, 3],
  )

  assert.deepEqual(merged.map((group) => group.id), ['native-2', 'native-1'])
})

test('native tab group merge drops stale empty project folder duplicates', () => {
  const emptyProjectGroup: TabGroup = {
    id: 'project-chat:project:%2Ftmp%2Fproject',
    name: 'Project',
    tabIds: [],
    collapsed: true,
    createdAt: 1,
    pinned: true,
    kind: 'project-chat',
    projectId: 'project:%2Ftmp%2Fproject',
    workspaceKind: 'project',
  }
  const liveNativeProjectGroup: TabGroup = {
    id: 'native-7',
    nativeGroupId: 7,
    name: 'Project',
    tabIds: [2],
    collapsed: false,
    createdAt: 2,
    pinned: true,
    kind: 'project-chat',
    projectId: 'project:%2Ftmp%2Fproject',
    workspaceKind: 'project',
  }

  assert.deepEqual(
    mergeNativeAndProductTabGroups([emptyProjectGroup], [liveNativeProjectGroup], [1, 2]),
    [liveNativeProjectGroup],
  )
})

test('native tab group merge dematerializes a project group whose live Chromium group was deleted', () => {
  const staleProjectGroup: TabGroup = {
    id: 'project-chat:project:stale',
    savedGroupId: 'saved-project-stale',
    nativeGroupId: 7,
    nativeOrderIndex: 2,
    name: 'Stale Project',
    tabIds: [2, 3],
    collapsed: false,
    createdAt: 1,
    pinned: true,
    kind: 'project-chat',
    projectId: 'project:stale',
  }

  assert.deepEqual(
    mergeNativeAndProductTabGroups([staleProjectGroup], [], [1, 2, 3, 4]),
    [{
      id: staleProjectGroup.id,
      savedGroupId: staleProjectGroup.savedGroupId,
      name: staleProjectGroup.name,
      tabIds: [],
      collapsed: false,
      createdAt: staleProjectGroup.createdAt,
      pinned: true,
      kind: 'project-chat',
      projectId: staleProjectGroup.projectId,
      emptyGroupOrderIndex: 2,
    }],
  )
})

test('native tab group merge adopts a replacement project group id and native order', () => {
  const staleProjectGroup: TabGroup = {
    id: 'project-chat:project:replacement',
    savedGroupId: 'saved-project-replacement',
    nativeGroupId: 7,
    nativeOrderIndex: 4,
    name: 'Stale Project Name',
    tabIds: [2],
    collapsed: true,
    createdAt: 1,
    pinned: true,
    kind: 'project-chat',
    projectId: 'project:replacement',
  }
  const replacementNativeGroup: TabGroup = {
    id: 'native-12',
    savedGroupId: staleProjectGroup.savedGroupId,
    nativeGroupId: 12,
    nativeOrderIndex: 1,
    name: 'Native Project Name',
    tabIds: [3, 2],
    collapsed: false,
    createdAt: 2,
    kind: 'project-chat',
    projectId: staleProjectGroup.projectId,
  }

  assert.deepEqual(
    mergeNativeAndProductTabGroups(
      [staleProjectGroup],
      [replacementNativeGroup],
      [1, 3, 2, 4],
    ),
    [{
      ...staleProjectGroup,
      name: replacementNativeGroup.name,
      tabIds: [3, 2],
      collapsed: false,
      nativeGroupId: 12,
      nativeOrderIndex: 1,
    }],
  )
})

test('native tab group merge preserves empty restored group insertion index', () => {
  const restoredProjectGroup: TabGroup = {
    id: 'native-1',
    nativeGroupId: 1,
    nativeOrderIndex: 3,
    name: 'Project',
    tabIds: [4],
    collapsed: false,
    createdAt: 1,
    kind: 'project-chat',
    projectId: 'project:%2Ftmp%2Fproject',
  }
  const emptyNativeProjectGroup: TabGroup = {
    ...restoredProjectGroup,
    tabIds: [],
    emptyGroupOrderIndex: 3,
  }

  const merged = mergeNativeAndProductTabGroups(
    [restoredProjectGroup],
    [emptyNativeProjectGroup],
    [1, 2, 3, 5, 6, 7],
  )
  const expectedEmptyGroup = { ...emptyNativeProjectGroup }
  delete expectedEmptyGroup.nativeGroupId
  delete expectedEmptyGroup.nativeOrderIndex

  assert.deepEqual(merged, [expectedEmptyGroup])
  assert.deepEqual(
    orderTabIdsForGroupMembershipInsertion(
      [1, 2, 3, 5, 6, 7, 8],
      [8],
      merged,
      'native-1',
      [],
      0,
    ),
    [1, 2, 3, 8, 5, 6, 7],
  )
})

test('native session projection persists exact Chromium membership with Radius metadata only', () => {
  const projectGroup: TabGroup = {
    id: 'project-chat:project:one',
    savedGroupId: 'saved-project-one',
    nativeGroupId: 7,
    name: 'Stale Product Title',
    tabIds: [1],
    collapsed: false,
    color: 'red',
    createdAt: 10,
    pinned: true,
    kind: 'project-chat',
    managed: true,
    projectId: 'project:one',
    workspaceKind: 'worktree',
  }
  const result = projectNativeTabSessionSnapshot(
    {
      ids: [1, 2],
      states: [
        { id: 1, url: 'https://one.example/', highlighted: true, groupId: -1 },
        { id: 2, url: 'https://two.example/', highlighted: false, groupId: 7, openerTabId: 1 },
      ],
      groups: [{
        id: 7,
        title: 'Native Title',
        collapsed: true,
        color: 'blue',
        index: 0,
        metadata: {
          radius: {
            group: {
              savedGroupId: projectGroup.savedGroupId,
              kind: 'project-chat',
              projectId: projectGroup.projectId,
            },
          },
        },
      }],
      layout: {
        slots: [
          { id: 'slot-1', root: { kind: 'leaf', id: 'cell-1', tabId: 1 } },
          { id: 'slot-2', root: { kind: 'leaf', id: 'cell-2', tabId: 2 } },
        ],
        activeSlotId: 'slot-1',
        focusedCellId: 'cell-1',
      },
      validation: { valid: true },
    },
    [{
      tabId: 2,
      url: 'https://two.example/',
      navigationHistory: {
        activeIndex: 2,
        entries: [
          { url: 'https://two.example/first' },
          { url: 'https://two.example/second' },
          { url: 'https://two.example/' },
        ],
      },
    }],
    [projectGroup],
  )

  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.deepEqual(result.value.groups, [{
    id: projectGroup.id,
    savedGroupId: projectGroup.savedGroupId,
    nativeGroupId: 7,
    name: 'Native Title',
    tabIds: [2],
    collapsed: true,
    color: 'blue',
    createdAt: 10,
    nativeOrderIndex: 0,
    pinned: true,
    kind: 'project-chat',
    managed: true,
    projectId: 'project:one',
    workspaceKind: 'worktree',
  }])

  const persisted = serializeTabGroupsSnapshot(
    result.value.tabs,
    result.value.groups,
    result.value.activeTabId,
    { layout: result.value.layout },
  )
  assert.equal(persisted.tabs[0]?.groupId, undefined)
  assert.equal(persisted.tabs[1]?.groupId, projectGroup.id)
  assert.equal(persisted.tabs[1]?.openerTabId, 'tab-0')
  assert.deepEqual(persisted.tabs[1]?.navigationHistory, {
    activeIndex: 2,
    entries: [
      { url: 'https://two.example/first' },
      { url: 'https://two.example/second' },
      { url: 'https://two.example/' },
    ],
  })
})

test('native session projection persists split highlights through the singular native active tab', () => {
  const layout = {
    slots: [{
      id: 'slot-split',
      root: {
        kind: 'split' as const,
        id: 'split-main',
        axis: 'horizontal' as const,
        sizes: [0.4, 0.6],
        children: [
          { kind: 'leaf' as const, id: 'cell-1', tabId: 1 },
          { kind: 'leaf' as const, id: 'cell-2', tabId: 2 },
        ],
      },
    }],
    activeSlotId: 'slot-split',
    focusedCellId: 'cell-2',
  }
  const result = projectNativeTabSessionSnapshot(
    {
      ids: [1, 2],
      activeTabId: 2,
      states: [
        { id: 1, url: 'https://one.example/', highlighted: true, groupId: -1 },
        { id: 2, url: 'https://two.example/', highlighted: true, groupId: -1 },
      ],
      groups: [],
      layout,
      validation: { valid: true },
    },
    [],
    [],
  )

  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.value.activeTabId, 2)
  assert.deepEqual(result.value.layout, layout)
})

test('native session projection preserves Electron persistent tab identity over stale product metadata', () => {
  const result = projectNativeTabSessionSnapshot(
    {
      ids: [1],
      states: [{
        id: 1,
        url: 'https://project.example/',
        highlighted: true,
        groupId: -1,
        metadata: {
          electronPersistentTab: {
            id: 'profile-tab-id',
            kind: 'project',
            groupId: 'profile-group-id',
          },
          radius: { source: 'native' },
        },
      }],
      groups: [],
      layout: {
        slots: [{ id: 'slot-1', root: { kind: 'leaf', id: 'cell-1', tabId: 1 } }],
        activeSlotId: 'slot-1',
        focusedCellId: 'cell-1',
      },
      validation: { valid: true },
    },
    [{
      tabId: 1,
      url: 'https://project.example/',
      metadata: {
        electronPersistentTab: { kind: 'project' },
        radius: { source: 'product' },
      },
    }],
    [],
  )

  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.deepEqual(result.value.tabs[0]?.metadata, {
    electronPersistentTab: {
      id: 'profile-tab-id',
      kind: 'project',
      groupId: 'profile-group-id',
    },
    radius: { source: 'product' },
  })
})

test('native session projection preserves Electron pinned-group identity over a local group id', () => {
  const result = projectNativeTabSessionSnapshot(
    {
      ids: [1],
      states: [{
        id: 1,
        url: 'https://group.example/',
        highlighted: true,
        groupId: 9,
        metadata: {
          electronPersistentTab: {
            id: 'profile-group-tab-id',
            kind: 'group',
            groupId: 'profile-group-id',
          },
        },
      }],
      groups: [{ id: 9, title: 'Pinned Group', collapsed: false, color: 'blue', index: 0 }],
      layout: {
        slots: [{ id: 'slot-1', root: { kind: 'leaf', id: 'cell-1', tabId: 1 } }],
        activeSlotId: 'slot-1',
        focusedCellId: 'cell-1',
      },
      validation: { valid: true },
    },
    [{
      tabId: 1,
      url: 'https://group.example/',
      metadata: {
        electronPersistentTab: {
          kind: 'group',
          groupId: 'native-9',
        },
      },
    }],
    [{
      id: 'native-9',
      nativeGroupId: 9,
      name: 'Pinned Group',
      tabIds: [1],
      collapsed: false,
      pinned: true,
      createdAt: 1,
    }],
  )

  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.deepEqual(result.value.tabs[0]?.metadata, {
    electronPersistentTab: {
      id: 'profile-group-tab-id',
      kind: 'group',
      groupId: 'profile-group-id',
    },
  })
})

test('native session projection keeps native metadata when no product projection exists', () => {
  const result = projectNativeTabSessionSnapshot(
    {
      ids: [1],
      states: [{
        id: 1,
        url: 'https://pinned.example/',
        highlighted: true,
        groupId: -1,
        metadata: {
          electronPersistentTab: { id: 'profile-tab-id', kind: 'pinned' },
          radius: { source: 'native' },
        },
      }],
      groups: [],
      layout: {
        slots: [{ id: 'slot-1', root: { kind: 'leaf', id: 'cell-1', tabId: 1 } }],
        activeSlotId: 'slot-1',
        focusedCellId: 'cell-1',
      },
      validation: { valid: true },
    },
    [],
    [],
  )

  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.deepEqual(result.value.tabs[0]?.metadata, {
    electronPersistentTab: { id: 'profile-tab-id', kind: 'pinned' },
    radius: { source: 'native' },
  })
})

test('native session projection includes groups created only in Chromium', () => {
  const result = projectNativeTabSessionSnapshot(
    {
      ids: [1, 2],
      states: [
        { id: 1, url: 'https://one.example/', highlighted: true, groupId: 9 },
        { id: 2, url: 'https://two.example/', highlighted: false, groupId: 9 },
      ],
      groups: [{ id: 9, title: 'Native Only', collapsed: false, color: 'green', index: 0 }],
      layout: {
        slots: [
          { id: 'slot-1', root: { kind: 'leaf', id: 'cell-1', tabId: 1 } },
          { id: 'slot-2', root: { kind: 'leaf', id: 'cell-2', tabId: 2 } },
        ],
        activeSlotId: 'slot-1',
        focusedCellId: 'cell-1',
      },
      validation: { valid: true },
    },
    [],
    [],
  )

  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.deepEqual(result.value.groups.map((group) => ({
    id: group.id,
    nativeGroupId: group.nativeGroupId,
    name: group.name,
    tabIds: group.tabIds,
  })), [{
    id: 'native-9',
    nativeGroupId: 9,
    name: 'Native Only',
    tabIds: [1, 2],
  }])
})

test('native session projection dematerializes a deleted live project group', () => {
  const projectGroup: TabGroup = {
    id: 'project-chat:project:empty',
    savedGroupId: 'saved-project-empty',
    nativeGroupId: 7,
    nativeOrderIndex: 3,
    name: 'Project',
    tabIds: [1],
    collapsed: false,
    createdAt: 10,
    kind: 'project-chat',
    projectId: 'project:empty',
  }
  const result = projectNativeTabSessionSnapshot(
    {
      ids: [1],
      states: [{ id: 1, url: 'https://one.example/', highlighted: true, groupId: -1 }],
      groups: [],
      layout: {
        slots: [{ id: 'slot-1', root: { kind: 'leaf', id: 'cell-1', tabId: 1 } }],
        activeSlotId: 'slot-1',
        focusedCellId: 'cell-1',
      },
      validation: { valid: true },
    },
    [],
    [projectGroup],
  )

  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.deepEqual(result.value.groups, [{
    id: projectGroup.id,
    savedGroupId: projectGroup.savedGroupId,
    name: 'Project',
    tabIds: [],
    collapsed: false,
    createdAt: 10,
    kind: 'project-chat',
    projectId: 'project:empty',
    emptyGroupOrderIndex: 3,
  }])
})

test('native session projection never attaches durable metadata through a recycled native group id', () => {
  const staleProjectGroup: TabGroup = {
    id: 'project-chat:project:stale',
    savedGroupId: 'saved-project-stale',
    nativeGroupId: 7,
    name: 'Stale Project',
    tabIds: [],
    collapsed: false,
    createdAt: 10,
    kind: 'project-chat',
    projectId: 'project:stale',
  }
  const result = projectNativeTabSessionSnapshot(
    {
      ids: [1],
      states: [{ id: 1, url: 'https://one.example/', highlighted: true, groupId: 7 }],
      groups: [{ id: 7, title: 'Unrelated Live Group', collapsed: false, index: 0 }],
      layout: {
        slots: [{ id: 'slot-1', root: { kind: 'leaf', id: 'cell-1', tabId: 1 } }],
        activeSlotId: 'slot-1',
        focusedCellId: 'cell-1',
      },
      validation: { valid: true },
    },
    [],
    [staleProjectGroup],
  )

  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.deepEqual(result.value.groups, [
    {
      id: 'native-7',
      nativeGroupId: 7,
      name: 'Unrelated Live Group',
      tabIds: [1],
      collapsed: false,
      createdAt: result.value.groups[0]?.createdAt,
      nativeOrderIndex: 0,
    },
    {
      id: staleProjectGroup.id,
      savedGroupId: staleProjectGroup.savedGroupId,
      name: staleProjectGroup.name,
      tabIds: [],
      collapsed: false,
      createdAt: staleProjectGroup.createdAt,
      kind: 'project-chat',
      projectId: staleProjectGroup.projectId,
      emptyGroupOrderIndex: 0,
    },
  ])
})

test('native group projection ignores preserved-empty sidecars', () => {
  const groups = buildTabGroupsFromNativeSnapshots(
    [{ tabId: 1, groupId: -1 }],
    [{
      id: 42,
      title: 'Deleted Live Group',
      metadata: { radius: { group: { preserveWhenEmpty: true } } },
    }],
    [],
  )

  assert.deepEqual(groups, [])
})

test('native session projection fails closed for a url-less tab', () => {
  const result = projectNativeTabSessionSnapshot(
    {
      ids: [1],
      states: [{ id: 1, url: '', highlighted: true, groupId: -1 }],
      groups: [],
      layout: {
        slots: [{ id: 'slot-1', root: { kind: 'leaf', id: 'cell-1', tabId: 1 } }],
        activeSlotId: 'slot-1',
        focusedCellId: 'cell-1',
      },
      validation: { valid: true },
    },
    [],
    [],
  )

  assert.deepEqual(result, {
    ok: false,
    issues: [{
      code: 'url-less-native-tab',
      message: 'The native snapshot contains tabs without a restorable URL.',
      tabIds: [1],
    }],
  })
})

test('render items place a group header before visible member tabs', () => {
  const groups: TabGroup[] = [
    { id: 'group', name: 'Group', tabIds: [2, 3], collapsed: false, createdAt: 1 },
  ]
  const entries = [{ tabId: 1 }, { tabId: 2 }, { tabId: 3 }]

  const items = buildGroupedTabRenderItems(entries, groups, (entry) => entry.tabId)

  assert.deepEqual(items.map((item) => item.kind), ['tab', 'group', 'tab', 'tab'])
})

test('collapsed render items hide member tabs behind the group header', () => {
  const groups: TabGroup[] = [
    { id: 'group', name: 'Group', tabIds: [2, 3], collapsed: true, createdAt: 1 },
  ]
  const entries = [{ tabId: 1 }, { tabId: 2 }, { tabId: 3 }]

  const items = buildGroupedTabRenderItems(entries, groups, (entry) => entry.tabId)

  assert.deepEqual(items.map((item) => item.kind), ['tab', 'group'])
})

test('split slots remain grouped when their primary leaf belongs to a group', () => {
  const groups: TabGroup[] = [
    { id: 'group', name: 'Group', tabIds: [2, 3], collapsed: false, createdAt: 1 },
  ]
  const entries = [
    { kind: 'single' as const, leaves: [{ tabId: 1 }], tabId: 1 },
    { kind: 'split' as const, leaves: [{ tabId: 2 }, { tabId: 3 }], tabId: 2 },
    { kind: 'single' as const, leaves: [{ tabId: 4 }], tabId: 4 },
  ]

  const items = buildGroupedTabRenderItems(entries, groups, (entry) => entry.tabId)
  const group = items.find((item) => item.kind === 'group')

  assert.ok(group)
  assert.equal(group.tabs.length, 1)
  assert.equal(group.tabs[0].kind, 'split')
  assert.deepEqual(group.tabs[0].leaves.map((leaf) => leaf.tabId), [2, 3])
})

test('sidebar slot projection makes group titles and tabs peer slots', () => {
  const groups: TabGroup[] = [
    { id: 'group', name: 'Group', tabIds: [2, 3], collapsed: false, createdAt: 1 },
  ]
  const entries = [{ tabId: 1 }, { tabId: 2 }, { tabId: 3 }, { tabId: 4 }]

  const slots = buildSidebarTabGroupSlots(entries, groups, (entry) => entry.tabId)

  assert.deepEqual(slots.map((slot) => slot.kind), [
    'ungrouped-tab-slot',
    'group-title-slot',
    'group-tab-slot',
    'group-tab-slot',
    'ungrouped-tab-slot',
  ])
})

test('collapsed sidebar slot projection keeps a group as one title slot', () => {
  const groups: TabGroup[] = [
    { id: 'group', name: 'Group', tabIds: [2, 3], collapsed: true, createdAt: 1 },
  ]
  const entries = [{ tabId: 1 }, { tabId: 2 }, { tabId: 3 }, { tabId: 4 }]

  const slots = buildSidebarTabGroupSlots(entries, groups, (entry) => entry.tabId)

  assert.deepEqual(slots.map((slot) => slot.kind), [
    'ungrouped-tab-slot',
    'group-title-slot',
    'ungrouped-tab-slot',
  ])
})

test('sidebar slot projection includes empty project folders', () => {
  const groups: TabGroup[] = [
    {
      id: 'project-chat:project:%2Ftmp%2Fproject',
      name: 'Project',
      tabIds: [],
      collapsed: false,
      createdAt: 1,
      kind: 'project-chat',
      pinned: true,
      projectId: 'project:%2Ftmp%2Fproject',
      workspaceKind: 'project',
    },
  ]
  const entries = [{ tabId: 1 }, { tabId: 2 }]

  const slots = buildSidebarTabGroupSlots(entries, groups, (entry) => entry.tabId)

  assert.deepEqual(slots.map((slot) => slot.kind), [
    'ungrouped-tab-slot',
    'ungrouped-tab-slot',
    'group-title-slot',
  ])
  const groupSlot = slots[2]
  assert.equal(groupSlot.kind, 'group-title-slot')
  assert.deepEqual(groupSlot.tabs, [])
  assert.equal(groupSlot.representativeTab, null)
})

test('sidebar slot projection keeps a project folder visible while its last tab is closing', () => {
  const groups: TabGroup[] = [
    {
      id: 'native-12',
      nativeGroupId: 12,
      name: 'Project',
      tabIds: [2],
      collapsed: false,
      createdAt: 1,
      kind: 'project-chat',
      pinned: true,
      projectId: 'project:%2Ftmp%2Fproject',
      workspaceKind: 'project',
    },
  ]
  const entries = [{ tabId: 1 }, { tabId: 3 }]

  const slots = buildSidebarTabGroupSlots(entries, groups, (entry) => entry.tabId)

  assert.deepEqual(slots.map((slot) => slot.kind), [
    'ungrouped-tab-slot',
    'ungrouped-tab-slot',
    'group-title-slot',
  ])
  const groupSlot = slots[2]
  assert.equal(groupSlot.kind, 'group-title-slot')
  const expectedGroup = { ...groups[0], tabIds: [] }
  delete expectedGroup.nativeGroupId
  assert.deepEqual(groupSlot.group.tabIds, [])
  assert.equal(groupSlot.group.nativeGroupId, undefined)
  assert.deepEqual(groupSlot.group, expectedGroup)
  assert.deepEqual(groupSlot.tabs, [])
  assert.equal(groupSlot.representativeTab, null)
})

test('sidebar slot projection keeps empty folders between neighboring groups', () => {
  const groups: TabGroup[] = [
    { id: 'first', name: 'First', tabIds: [1], collapsed: false, createdAt: 1 },
    {
      id: 'native-12',
      name: 'Project',
      tabIds: [],
      collapsed: false,
      createdAt: 2,
      kind: 'project-chat',
      pinned: true,
      projectId: 'project:%2Ftmp%2Fproject',
      workspaceKind: 'project',
    },
    { id: 'last', name: 'Last', tabIds: [2], collapsed: false, createdAt: 3 },
  ]
  const entries = [{ tabId: 1 }, { tabId: 2 }, { tabId: 3 }]

  const slots = buildSidebarTabGroupSlots(entries, groups, (entry) => entry.tabId)

  assert.deepEqual(slots.map((slot) =>
    slot.kind === 'group-title-slot' ? `group:${slot.group.id}` : slot.kind,
  ), [
    'group:first',
    'group-tab-slot',
    'group:native-12',
    'group:last',
    'group-tab-slot',
    'ungrouped-tab-slot',
  ])
})

test('sidebar slot projection can place empty project folders among normal tabs', () => {
  const groups: TabGroup[] = [
    {
      id: 'folder',
      name: 'Project',
      tabIds: [],
      collapsed: false,
      createdAt: 1,
      kind: 'project-chat',
      projectId: 'project:%2Ftmp%2Fproject',
      workspaceKind: 'project',
      emptyGroupOrderIndex: 1,
    },
  ]
  const entries = [{ tabId: 1 }, { tabId: 2 }, { tabId: 3 }]

  const slots = buildSidebarTabGroupSlots(entries, groups, (entry) => entry.tabId)

  assert.deepEqual(slots.map((slot) =>
    slot.kind === 'group-title-slot' ? `group:${slot.group.id}` : `tab:${slot.tabId}`,
  ), [
    'tab:1',
    'group:folder',
    'tab:2',
    'tab:3',
  ])
})

test('sidebar slot projection suppresses stale empty project duplicates', () => {
  const groups: TabGroup[] = [
    {
      id: 'project-chat:project:%2Ftmp%2Fproject',
      savedGroupId: '69c9f77c-9597-45aa-aaf7-a829d349c42e',
      name: 'Project',
      tabIds: [],
      collapsed: false,
      createdAt: 1,
      kind: 'project-chat',
      pinned: true,
      projectId: 'project:%2Ftmp%2Fproject',
      workspaceKind: 'project',
    },
    {
      id: 'native-12',
      name: 'Project',
      tabIds: [2],
      collapsed: false,
      createdAt: 2,
      kind: 'project-chat',
      pinned: true,
      projectId: 'project:%2Ftmp%2Fproject',
      workspaceKind: 'project',
    },
  ]
  const entries = [{ tabId: 1 }, { tabId: 2 }]

  const slots = buildSidebarTabGroupSlots(entries, groups, (entry) => entry.tabId)

  assert.deepEqual(slots.map((slot) =>
    slot.kind === 'group-title-slot' ? `group:${slot.group.id}` : `tab:${slot.tabId}`,
  ), [
    'tab:1',
    'group:native-12',
    'tab:2',
  ])
})

test('sidebar group drop target activates at the top of a group title', () => {
  type Entry = { leaves: { tabId: number }[]; slotId: string; tabId: number }
  const group: TabGroup = { id: 'group', name: 'Group', tabIds: [2, 3], collapsed: false, createdAt: 1 }
  const draggedEntry: Entry = { leaves: [{ tabId: 1 }], slotId: 'dragged', tabId: 1 }
  const firstGroupEntry: Entry = { leaves: [{ tabId: 2 }], slotId: 'first', tabId: 2 }
  const secondGroupEntry: Entry = { leaves: [{ tabId: 3 }], slotId: 'second', tabId: 3 }
  const slots: SidebarTabGroupSlot<Entry>[] = [
    { kind: 'ungrouped-tab-slot', entry: draggedEntry, tabId: 1 },
    { kind: 'group-title-slot', group, representativeTab: firstGroupEntry, tabs: [firstGroupEntry, secondGroupEntry] },
    { kind: 'group-tab-slot', entry: firstGroupEntry, group, groupTabIndex: 0, tabId: 2 },
    { kind: 'group-tab-slot', entry: secondGroupEntry, group, groupTabIndex: 1, tabId: 3 },
  ]
  const rects = new Map<SidebarTabGroupSlot<Entry>, { bottom: number; height: number; top: number }>([
    [slots[0], { top: 0, bottom: 34, height: 34 }],
    [slots[1], { top: 40, bottom: 74, height: 34 }],
    [slots[2], { top: 78, bottom: 112, height: 34 }],
    [slots[3], { top: 116, bottom: 150, height: 34 }],
  ])

  const beforeGroup = resolveSidebarSlotDropTarget(
    slots,
    [1],
    39,
    24,
    (slot) => (slot.kind === 'group-title-slot' ? [] : slot.entry.leaves.map((leaf) => leaf.tabId)),
    (slot) => rects.get(slot) ?? null,
  )
  const insideGroupTitle = resolveSidebarSlotDropTarget(
    slots,
    [1],
    41,
    24,
    (slot) => (slot.kind === 'group-title-slot' ? [] : slot.entry.leaves.map((leaf) => leaf.tabId)),
    (slot) => rects.get(slot) ?? null,
  )

  assert.deepEqual(beforeGroup, { orderIndex: 0, targetGroup: null })
  assert.deepEqual(insideGroupTitle, { orderIndex: 0, targetGroup: { groupId: 'group', tabIndex: 0 } })
})

test('empty sidebar group titles only accept drops inside the title rect', () => {
  type Entry = { leaves: { tabId: number }[]; slotId: string; tabId: number }
  const group: TabGroup = { id: 'group', name: 'Group', tabIds: [], collapsed: false, createdAt: 1 }
  const beforeEntry: Entry = { leaves: [{ tabId: 1 }], slotId: 'before', tabId: 1 }
  const afterEntry: Entry = { leaves: [{ tabId: 2 }], slotId: 'after', tabId: 2 }
  const slots: SidebarTabGroupSlot<Entry>[] = [
    { kind: 'ungrouped-tab-slot', entry: beforeEntry, tabId: 1 },
    { kind: 'group-title-slot', group, representativeTab: null, tabs: [] },
    { kind: 'ungrouped-tab-slot', entry: afterEntry, tabId: 2 },
  ]
  const rects = new Map<SidebarTabGroupSlot<Entry>, { bottom: number; height: number; top: number }>([
    [slots[0], { top: 0, bottom: 34, height: 34 }],
    [slots[1], { top: 40, bottom: 74, height: 34 }],
    [slots[2], { top: 80, bottom: 114, height: 34 }],
  ])
  const getSlotTabIds = (slot: SidebarTabGroupSlot<Entry>) =>
    slot.kind === 'group-title-slot'
      ? []
      : slot.entry.leaves.map((leaf) => leaf.tabId)
  const resolve = (pointerY: number) => resolveSidebarSlotDropTarget(
    slots,
    [2],
    pointerY,
    -12,
    getSlotTabIds,
    (slot) => rects.get(slot) ?? null,
    { groupTitleTopEntryInsetPx: -18 },
  )

  assert.deepEqual(resolve(39), { orderIndex: 1, targetGroup: null })
  assert.deepEqual(resolve(40), { orderIndex: 1, targetGroup: { groupId: 'group', tabIndex: 0 } })
  assert.deepEqual(resolve(73), { orderIndex: 1, targetGroup: { groupId: 'group', tabIndex: 0 } })
  assert.deepEqual(resolve(74), { orderIndex: 1, targetGroup: null })
})

test('collapsed sidebar group titles reorder as blocks until group drop is allowed', () => {
  type Entry = { leaves: { tabId: number }[]; slotId: string; tabId: number }
  const group: TabGroup = { id: 'group', name: 'Group', tabIds: [2, 3], collapsed: true, createdAt: 1 }
  const beforeEntry: Entry = { leaves: [{ tabId: 1 }], slotId: 'before', tabId: 1 }
  const firstGroupEntry: Entry = { leaves: [{ tabId: 2 }], slotId: 'first', tabId: 2 }
  const secondGroupEntry: Entry = { leaves: [{ tabId: 3 }], slotId: 'second', tabId: 3 }
  const afterEntry: Entry = { leaves: [{ tabId: 4 }], slotId: 'after', tabId: 4 }
  const draggedEntry: Entry = { leaves: [{ tabId: 5 }], slotId: 'dragged', tabId: 5 }
  const slots: SidebarTabGroupSlot<Entry>[] = [
    { kind: 'ungrouped-tab-slot', entry: beforeEntry, tabId: 1 },
    { kind: 'group-title-slot', group, representativeTab: firstGroupEntry, tabs: [firstGroupEntry, secondGroupEntry] },
    { kind: 'ungrouped-tab-slot', entry: afterEntry, tabId: 4 },
    { kind: 'ungrouped-tab-slot', entry: draggedEntry, tabId: 5 },
  ]
  const rects = new Map<SidebarTabGroupSlot<Entry>, { bottom: number; height: number; top: number }>([
    [slots[0], { top: 0, bottom: 34, height: 34 }],
    [slots[1], { top: 40, bottom: 74, height: 34 }],
    [slots[2], { top: 80, bottom: 114, height: 34 }],
    [slots[3], { top: 120, bottom: 154, height: 34 }],
  ])
  const getSlotTabIds = (slot: SidebarTabGroupSlot<Entry>) =>
    slot.kind === 'group-title-slot'
      ? slot.group.tabIds
      : slot.entry.leaves.map((leaf) => leaf.tabId)

  const quickHover = resolveSidebarSlotDropTarget(
    slots,
    [5],
    60,
    24,
    getSlotTabIds,
    (slot) => rects.get(slot) ?? null,
    { canDropOnGroupTitle: () => false },
  )
  const dwelledHover = resolveSidebarSlotDropTarget(
    slots,
    [5],
    60,
    24,
    getSlotTabIds,
    (slot) => rects.get(slot) ?? null,
    { canDropOnGroupTitle: () => true },
  )

  assert.deepEqual(quickHover, { orderIndex: 3, targetGroup: null })
  assert.deepEqual(dwelledHover, { orderIndex: 3, targetGroup: { groupId: 'group', tabIndex: 2 } })
})

test('collapsed sidebar group titles count hidden tabs when the title is droppable', () => {
  type Entry = { leaves: { tabId: number }[]; slotId: string; tabId: number }
  const group: TabGroup = { id: 'group', name: 'Group', tabIds: [2, 3], collapsed: true, createdAt: 1 }
  const beforeEntry: Entry = { leaves: [{ tabId: 1 }], slotId: 'before', tabId: 1 }
  const firstGroupEntry: Entry = { leaves: [{ tabId: 2 }], slotId: 'first', tabId: 2 }
  const secondGroupEntry: Entry = { leaves: [{ tabId: 3 }], slotId: 'second', tabId: 3 }
  const afterEntry: Entry = { leaves: [{ tabId: 4 }], slotId: 'after', tabId: 4 }
  const draggedEntry: Entry = { leaves: [{ tabId: 5 }], slotId: 'dragged', tabId: 5 }
  const slots: SidebarTabGroupSlot<Entry>[] = [
    { kind: 'ungrouped-tab-slot', entry: beforeEntry, tabId: 1 },
    { kind: 'group-title-slot', group, representativeTab: firstGroupEntry, tabs: [firstGroupEntry, secondGroupEntry] },
    { kind: 'ungrouped-tab-slot', entry: afterEntry, tabId: 4 },
    { kind: 'ungrouped-tab-slot', entry: draggedEntry, tabId: 5 },
  ]
  const rects = new Map<SidebarTabGroupSlot<Entry>, { bottom: number; height: number; top: number }>([
    [slots[0], { top: 0, bottom: 34, height: 34 }],
    [slots[1], { top: 40, bottom: 74, height: 34 }],
    [slots[2], { top: 80, bottom: 114, height: 34 }],
    [slots[3], { top: 120, bottom: 154, height: 34 }],
  ])
  const getSlotTabIds = (slot: SidebarTabGroupSlot<Entry>) =>
    slot.kind === 'group-title-slot'
      ? []
      : slot.entry.leaves.map((leaf) => leaf.tabId)

  const afterCollapsedGroup = resolveSidebarSlotDropTarget(
    slots,
    [5],
    81,
    24,
    getSlotTabIds,
    (slot) => rects.get(slot) ?? null,
    { canDropOnGroupTitle: () => true },
  )

  assert.deepEqual(afterCollapsedGroup, {
    orderIndex: 3,
    targetGroup: { groupId: 'group', tabIndex: 2 },
  })
})

test('sidebar drop target keeps last group membership past the final member midpoint', () => {
  type Entry = { leaves: { tabId: number }[]; slotId: string; tabId: number }
  const group: TabGroup = { id: 'group', name: 'Group', tabIds: [2, 3], collapsed: false, createdAt: 1 }
  const draggedEntry: Entry = { leaves: [{ tabId: 1 }], slotId: 'dragged', tabId: 1 }
  const firstGroupEntry: Entry = { leaves: [{ tabId: 2 }], slotId: 'first', tabId: 2 }
  const secondGroupEntry: Entry = { leaves: [{ tabId: 3 }], slotId: 'second', tabId: 3 }
  const slots: SidebarTabGroupSlot<Entry>[] = [
    { kind: 'ungrouped-tab-slot', entry: draggedEntry, tabId: 1 },
    { kind: 'group-title-slot', group, representativeTab: firstGroupEntry, tabs: [firstGroupEntry, secondGroupEntry] },
    { kind: 'group-tab-slot', entry: firstGroupEntry, group, groupTabIndex: 0, tabId: 2 },
    { kind: 'group-tab-slot', entry: secondGroupEntry, group, groupTabIndex: 1, tabId: 3 },
  ]
  const rects = new Map<SidebarTabGroupSlot<Entry>, { bottom: number; height: number; top: number }>([
    [slots[0], { top: 0, bottom: 34, height: 34 }],
    [slots[1], { top: 40, bottom: 74, height: 34 }],
    [slots[2], { top: 78, bottom: 112, height: 34 }],
    [slots[3], { top: 116, bottom: 150, height: 34 }],
  ])

  const afterLastGroupMember = resolveSidebarSlotDropTarget(
    slots,
    [1],
    151,
    24,
    (slot) => (slot.kind === 'group-title-slot' ? [] : slot.entry.leaves.map((leaf) => leaf.tabId)),
    (slot) => rects.get(slot) ?? null,
  )

  assert.deepEqual(afterLastGroupMember, {
    orderIndex: 2,
    targetGroup: { groupId: 'group', tabIndex: 2 },
  })
})

test('sidebar drop target exits final group after the bottom buffer', () => {
  type Entry = { leaves: { tabId: number }[]; slotId: string; tabId: number }
  const group: TabGroup = { id: 'group', name: 'Group', tabIds: [2, 3], collapsed: false, createdAt: 1 }
  const draggedEntry: Entry = { leaves: [{ tabId: 1 }], slotId: 'dragged', tabId: 1 }
  const firstGroupEntry: Entry = { leaves: [{ tabId: 2 }], slotId: 'first', tabId: 2 }
  const secondGroupEntry: Entry = { leaves: [{ tabId: 3 }], slotId: 'second', tabId: 3 }
  const slots: SidebarTabGroupSlot<Entry>[] = [
    { kind: 'ungrouped-tab-slot', entry: draggedEntry, tabId: 1 },
    { kind: 'group-title-slot', group, representativeTab: firstGroupEntry, tabs: [firstGroupEntry, secondGroupEntry] },
    { kind: 'group-tab-slot', entry: firstGroupEntry, group, groupTabIndex: 0, tabId: 2 },
    { kind: 'group-tab-slot', entry: secondGroupEntry, group, groupTabIndex: 1, tabId: 3 },
  ]
  const rects = new Map<SidebarTabGroupSlot<Entry>, { bottom: number; height: number; top: number }>([
    [slots[0], { top: 0, bottom: 34, height: 34 }],
    [slots[1], { top: 40, bottom: 74, height: 34 }],
    [slots[2], { top: 78, bottom: 112, height: 34 }],
    [slots[3], { top: 116, bottom: 150, height: 34 }],
  ])

  const belowFinalGroup = resolveSidebarSlotDropTarget(
    slots,
    [1],
    174,
    24,
    (slot) => (slot.kind === 'group-title-slot' ? [] : slot.entry.leaves.map((leaf) => leaf.tabId)),
    (slot) => rects.get(slot) ?? null,
  )

  assert.deepEqual(belowFinalGroup, {
    orderIndex: 2,
    targetGroup: null,
  })
})

test('sidebar drop target exits group when dragging its final member below the group', () => {
  type Entry = { leaves: { tabId: number }[]; slotId: string; tabId: number }
  const group: TabGroup = { id: 'group', name: 'Group', tabIds: [2, 3], collapsed: false, createdAt: 1 }
  const firstGroupEntry: Entry = { leaves: [{ tabId: 2 }], slotId: 'first', tabId: 2 }
  const draggedGroupEntry: Entry = { leaves: [{ tabId: 3 }], slotId: 'dragged', tabId: 3 }
  const slots: SidebarTabGroupSlot<Entry>[] = [
    { kind: 'group-title-slot', group, representativeTab: firstGroupEntry, tabs: [firstGroupEntry, draggedGroupEntry] },
    { kind: 'group-tab-slot', entry: firstGroupEntry, group, groupTabIndex: 0, tabId: 2 },
    { kind: 'group-tab-slot', entry: draggedGroupEntry, group, groupTabIndex: 1, tabId: 3 },
  ]
  const rects = new Map<SidebarTabGroupSlot<Entry>, { bottom: number; height: number; top: number }>([
    [slots[0], { top: 40, bottom: 74, height: 34 }],
    [slots[1], { top: 78, bottom: 112, height: 34 }],
    [slots[2], { top: 116, bottom: 150, height: 34 }],
  ])
  const getSlotTabIds = (slot: SidebarTabGroupSlot<Entry>) =>
    slot.kind === 'group-title-slot' ? [] : slot.entry.leaves.map((leaf) => leaf.tabId)
  const getSlotRect = (slot: SidebarTabGroupSlot<Entry>) => rects.get(slot) ?? null

  const stillInsideGroupBuffer = resolveSidebarSlotDropTarget(
    slots,
    [3],
    173,
    24,
    getSlotTabIds,
    getSlotRect,
  )
  const belowFinalGroupMember = resolveSidebarSlotDropTarget(
    slots,
    [3],
    174,
    24,
    getSlotTabIds,
    getSlotRect,
  )

  assert.deepEqual(stillInsideGroupBuffer, {
    orderIndex: 1,
    targetGroup: { groupId: 'group', tabIndex: 1 },
  })
  assert.deepEqual(belowFinalGroupMember, {
    orderIndex: 1,
    targetGroup: null,
  })
})

test('sidebar drop target exits group at the next slot midpoint when dragging out from the bottom', () => {
  type Entry = { leaves: { tabId: number }[]; slotId: string; tabId: number }
  const group: TabGroup = { id: 'group', name: 'Group', tabIds: [2, 3], collapsed: false, createdAt: 1 }
  const firstGroupEntry: Entry = { leaves: [{ tabId: 2 }], slotId: 'first', tabId: 2 }
  const draggedGroupEntry: Entry = { leaves: [{ tabId: 3 }], slotId: 'dragged', tabId: 3 }
  const afterEntry: Entry = { leaves: [{ tabId: 4 }], slotId: 'after', tabId: 4 }
  const slots: SidebarTabGroupSlot<Entry>[] = [
    { kind: 'group-title-slot', group, representativeTab: firstGroupEntry, tabs: [firstGroupEntry, draggedGroupEntry] },
    { kind: 'group-tab-slot', entry: firstGroupEntry, group, groupTabIndex: 0, tabId: 2 },
    { kind: 'group-tab-slot', entry: draggedGroupEntry, group, groupTabIndex: 1, tabId: 3 },
    { kind: 'ungrouped-tab-slot', entry: afterEntry, tabId: 4 },
  ]
  const rects = new Map<SidebarTabGroupSlot<Entry>, { bottom: number; height: number; top: number }>([
    [slots[0], { top: 40, bottom: 74, height: 34 }],
    [slots[1], { top: 78, bottom: 112, height: 34 }],
    [slots[2], { top: 116, bottom: 150, height: 34 }],
    [slots[3], { top: 180, bottom: 214, height: 34 }],
  ])
  const getSlotTabIds = (slot: SidebarTabGroupSlot<Entry>) =>
    slot.kind === 'group-title-slot' ? [] : slot.entry.leaves.map((leaf) => leaf.tabId)
  const getSlotRect = (slot: SidebarTabGroupSlot<Entry>) => rects.get(slot) ?? null

  const beforeNextSlotMidpoint = resolveSidebarSlotDropTarget(
    slots,
    [3],
    196,
    24,
    getSlotTabIds,
    getSlotRect,
  )
  const afterNextSlotMidpoint = resolveSidebarSlotDropTarget(
    slots,
    [3],
    198,
    24,
    getSlotTabIds,
    getSlotRect,
  )

  assert.deepEqual(beforeNextSlotMidpoint, {
    orderIndex: 1,
    targetGroup: { groupId: 'group', tabIndex: 1 },
  })
  assert.deepEqual(afterNextSlotMidpoint, {
    orderIndex: 2,
    targetGroup: null,
  })
})

test('sidebar drop target uses the dragged outside slot midpoint when entering from the bottom', () => {
  type Entry = { leaves: { tabId: number }[]; slotId: string; tabId: number }
  const group: TabGroup = { id: 'group', name: 'Group', tabIds: [2, 3], collapsed: false, createdAt: 1 }
  const firstGroupEntry: Entry = { leaves: [{ tabId: 2 }], slotId: 'first', tabId: 2 }
  const secondGroupEntry: Entry = { leaves: [{ tabId: 3 }], slotId: 'second', tabId: 3 }
  const draggedEntry: Entry = { leaves: [{ tabId: 4 }], slotId: 'dragged', tabId: 4 }
  const slots: SidebarTabGroupSlot<Entry>[] = [
    { kind: 'group-title-slot', group, representativeTab: firstGroupEntry, tabs: [firstGroupEntry, secondGroupEntry] },
    { kind: 'group-tab-slot', entry: firstGroupEntry, group, groupTabIndex: 0, tabId: 2 },
    { kind: 'group-tab-slot', entry: secondGroupEntry, group, groupTabIndex: 1, tabId: 3 },
    { kind: 'ungrouped-tab-slot', entry: draggedEntry, tabId: 4 },
  ]
  const rects = new Map<SidebarTabGroupSlot<Entry>, { bottom: number; height: number; top: number }>([
    [slots[0], { top: 40, bottom: 74, height: 34 }],
    [slots[1], { top: 78, bottom: 112, height: 34 }],
    [slots[2], { top: 116, bottom: 150, height: 34 }],
    [slots[3], { top: 154, bottom: 188, height: 34 }],
  ])
  const getSlotTabIds = (slot: SidebarTabGroupSlot<Entry>) =>
    slot.kind === 'group-title-slot' ? [] : slot.entry.leaves.map((leaf) => leaf.tabId)
  const getSlotRect = (slot: SidebarTabGroupSlot<Entry>) => rects.get(slot) ?? null

  const aboveDraggedSlotMidpoint = resolveSidebarSlotDropTarget(
    slots,
    [4],
    170,
    17,
    getSlotTabIds,
    getSlotRect,
  )
  const belowDraggedSlotMidpoint = resolveSidebarSlotDropTarget(
    slots,
    [4],
    171,
    17,
    getSlotTabIds,
    getSlotRect,
  )

  assert.deepEqual(aboveDraggedSlotMidpoint, {
    orderIndex: 2,
    targetGroup: { groupId: 'group', tabIndex: 2 },
  })
  assert.deepEqual(belowDraggedSlotMidpoint, {
    orderIndex: 2,
    targetGroup: null,
  })
})

test('sidebar drop target can move the shared bottom boundary above the dragged slot midpoint', () => {
  type Entry = { leaves: { tabId: number }[]; slotId: string; tabId: number }
  const group: TabGroup = { id: 'group', name: 'Group', tabIds: [2, 3], collapsed: false, createdAt: 1 }
  const firstGroupEntry: Entry = { leaves: [{ tabId: 2 }], slotId: 'first', tabId: 2 }
  const secondGroupEntry: Entry = { leaves: [{ tabId: 3 }], slotId: 'second', tabId: 3 }
  const draggedEntry: Entry = { leaves: [{ tabId: 4 }], slotId: 'dragged', tabId: 4 }
  const slots: SidebarTabGroupSlot<Entry>[] = [
    { kind: 'group-title-slot', group, representativeTab: firstGroupEntry, tabs: [firstGroupEntry, secondGroupEntry] },
    { kind: 'group-tab-slot', entry: firstGroupEntry, group, groupTabIndex: 0, tabId: 2 },
    { kind: 'group-tab-slot', entry: secondGroupEntry, group, groupTabIndex: 1, tabId: 3 },
    { kind: 'ungrouped-tab-slot', entry: draggedEntry, tabId: 4 },
  ]
  const rects = new Map<SidebarTabGroupSlot<Entry>, { bottom: number; height: number; top: number }>([
    [slots[0], { top: 40, bottom: 74, height: 34 }],
    [slots[1], { top: 78, bottom: 112, height: 34 }],
    [slots[2], { top: 116, bottom: 150, height: 34 }],
    [slots[3], { top: 154, bottom: 188, height: 34 }],
  ])
  const getSlotTabIds = (slot: SidebarTabGroupSlot<Entry>) =>
    slot.kind === 'group-title-slot' ? [] : slot.entry.leaves.map((leaf) => leaf.tabId)
  const getSlotRect = (slot: SidebarTabGroupSlot<Entry>) => rects.get(slot) ?? null

  const aboveCustomBoundary = resolveSidebarSlotDropTarget(
    slots,
    [4],
    163,
    10,
    getSlotTabIds,
    getSlotRect,
    { draggedSlotBoundaryOffsetPx: 10 },
  )
  const belowCustomBoundary = resolveSidebarSlotDropTarget(
    slots,
    [4],
    164,
    10,
    getSlotTabIds,
    getSlotRect,
    { draggedSlotBoundaryOffsetPx: 10 },
  )

  assert.deepEqual(aboveCustomBoundary, {
    orderIndex: 2,
    targetGroup: { groupId: 'group', tabIndex: 2 },
  })
  assert.deepEqual(belowCustomBoundary, {
    orderIndex: 2,
    targetGroup: null,
  })
})

test('sidebar drop target ignores the pending dragged group slot when reordering through a group', () => {
  type Entry = { leaves: { tabId: number }[]; slotId: string; tabId: number }
  const group: TabGroup = { id: 'group', name: 'Group', tabIds: [4, 2, 3], collapsed: false, createdAt: 1 }
  const draggedEntry: Entry = { leaves: [{ tabId: 4 }], slotId: 'dragged', tabId: 4 }
  const firstGroupEntry: Entry = { leaves: [{ tabId: 2 }], slotId: 'first', tabId: 2 }
  const secondGroupEntry: Entry = { leaves: [{ tabId: 3 }], slotId: 'second', tabId: 3 }
  const slots: SidebarTabGroupSlot<Entry>[] = [
    { kind: 'group-title-slot', group, representativeTab: draggedEntry, tabs: [draggedEntry, firstGroupEntry, secondGroupEntry] },
    { kind: 'group-tab-slot', entry: draggedEntry, group, groupTabIndex: 0, tabId: 4 },
    { kind: 'group-tab-slot', entry: firstGroupEntry, group, groupTabIndex: 1, tabId: 2 },
    { kind: 'group-tab-slot', entry: secondGroupEntry, group, groupTabIndex: 2, tabId: 3 },
  ]
  const rects = new Map<SidebarTabGroupSlot<Entry>, { bottom: number; height: number; top: number }>([
    [slots[0], { top: 40, bottom: 74, height: 34 }],
    [slots[1], { top: 78, bottom: 112, height: 34 }],
    [slots[2], { top: 116, bottom: 150, height: 34 }],
    [slots[3], { top: 154, bottom: 188, height: 34 }],
  ])
  const getSlotTabIds = (slot: SidebarTabGroupSlot<Entry>) =>
    slot.kind === 'group-title-slot' ? [] : slot.entry.leaves.map((leaf) => leaf.tabId)
  const getSlotRect = (slot: SidebarTabGroupSlot<Entry>) => rects.get(slot) ?? null

  const afterFirstMember = resolveSidebarSlotDropTarget(
    slots,
    [4],
    134,
    24,
    getSlotTabIds,
    getSlotRect,
  )
  const afterSecondMember = resolveSidebarSlotDropTarget(
    slots,
    [4],
    172,
    24,
    getSlotTabIds,
    getSlotRect,
  )

  assert.deepEqual(afterFirstMember, {
    orderIndex: 1,
    targetGroup: { groupId: 'group', tabIndex: 1 },
  })
  assert.deepEqual(afterSecondMember, {
    orderIndex: 2,
    targetGroup: { groupId: 'group', tabIndex: 2 },
  })
})

test('sidebar drop target lets an already-grouped tab exit through the bottom buffer', () => {
  type Entry = { leaves: { tabId: number }[]; slotId: string; tabId: number }
  const group: TabGroup = { id: 'group', name: 'Group', tabIds: [2, 3], collapsed: false, createdAt: 1 }
  const firstGroupEntry: Entry = { leaves: [{ tabId: 2 }], slotId: 'first', tabId: 2 }
  const draggedGroupEntry: Entry = { leaves: [{ tabId: 3 }], slotId: 'dragged', tabId: 3 }
  const afterEntry: Entry = { leaves: [{ tabId: 4 }], slotId: 'after', tabId: 4 }
  const slots: SidebarTabGroupSlot<Entry>[] = [
    { kind: 'group-title-slot', group, representativeTab: firstGroupEntry, tabs: [firstGroupEntry, draggedGroupEntry] },
    { kind: 'group-tab-slot', entry: firstGroupEntry, group, groupTabIndex: 0, tabId: 2 },
    { kind: 'group-tab-slot', entry: draggedGroupEntry, group, groupTabIndex: 1, tabId: 3 },
    { kind: 'ungrouped-tab-slot', entry: afterEntry, tabId: 4 },
  ]
  const rects = new Map<SidebarTabGroupSlot<Entry>, { bottom: number; height: number; top: number }>([
    [slots[0], { top: 40, bottom: 74, height: 34 }],
    [slots[1], { top: 78, bottom: 112, height: 34 }],
    [slots[2], { top: 116, bottom: 150, height: 34 }],
    [slots[3], { top: 180, bottom: 214, height: 34 }],
  ])
  const getSlotTabIds = (slot: SidebarTabGroupSlot<Entry>) =>
    slot.kind === 'group-title-slot' ? [] : slot.entry.leaves.map((leaf) => leaf.tabId)
  const getSlotRect = (slot: SidebarTabGroupSlot<Entry>) => rects.get(slot) ?? null

  const justBeforeBottomBuffer = resolveSidebarSlotDropTarget(
    slots,
    [3],
    157,
    8,
    getSlotTabIds,
    getSlotRect,
    { bottomExitGroupId: 'group' },
  )
  const justAfterBottomBuffer = resolveSidebarSlotDropTarget(
    slots,
    [3],
    158,
    8,
    getSlotTabIds,
    getSlotRect,
    { bottomExitGroupId: 'group' },
  )

  assert.deepEqual(justBeforeBottomBuffer, {
    orderIndex: 1,
    targetGroup: { groupId: 'group', tabIndex: 1 },
  })
  assert.deepEqual(justAfterBottomBuffer, {
    orderIndex: 1,
    targetGroup: null,
  })
})

test('moving tab membership can insert into the middle of a group', () => {
  const groups: TabGroup[] = [
    { id: 'group', name: 'Group', tabIds: [2, 4], collapsed: false, createdAt: 1 },
  ]

  assert.deepEqual(moveTabGroupMembership(groups, 3, { groupId: 'group', tabIndex: 1 }), [
    { ...groups[0], tabIds: [2, 3, 4] },
  ])
})

test('moving tab membership can reorder within a group', () => {
  const groups: TabGroup[] = [
    { id: 'group', name: 'Group', tabIds: [2, 3, 4], collapsed: false, createdAt: 1 },
  ]

  assert.deepEqual(moveTabGroupMembership(groups, 4, { groupId: 'group', tabIndex: 1 }), [
    { ...groups[0], tabIds: [2, 4, 3] },
  ])
})

test('moving tab membership as a block preserves dragged slot order', () => {
  const groups: TabGroup[] = [
    { id: 'source', name: 'Source', tabIds: [1, 2, 20, 3], collapsed: false, createdAt: 1 },
    { id: 'target', name: 'Target', tabIds: [4, 5], collapsed: false, createdAt: 2 },
  ]

  assert.deepEqual(moveTabGroupMembershipBlock(groups, [2, 20], { groupId: 'target', tabIndex: 1 }), [
    { ...groups[0], tabIds: [1, 3] },
    { ...groups[1], collapsed: false, tabIds: [4, 2, 20, 5] },
  ])
})

test('moving tab membership block out of groups removes every dragged slot tab', () => {
  const groups: TabGroup[] = [
    { id: 'source', name: 'Source', tabIds: [1, 2, 20], collapsed: false, createdAt: 1 },
    { id: 'target', name: 'Target', tabIds: [4, 5], collapsed: false, createdAt: 2 },
  ]

  assert.deepEqual(moveTabGroupMembershipBlock(groups, [2, 20], null), [
    { ...groups[0], tabIds: [1] },
    groups[1],
  ])
})

test('moving tab membership out of a group prunes empty groups', () => {
  const groups: TabGroup[] = [
    { id: 'keep', name: 'Keep', tabIds: [1, 2], collapsed: false, createdAt: 1 },
    { id: 'drop', name: 'Drop', tabIds: [3], collapsed: false, createdAt: 2 },
  ]

  assert.deepEqual(moveTabGroupMembership(groups, 3, null), [
    groups[0],
  ])
})

test('moving the last tab out of a project folder group leaves an empty folder', () => {
  const groups: TabGroup[] = [
    {
      id: 'native-12',
      nativeGroupId: 12,
      name: 'Project',
      tabIds: [3],
      collapsed: false,
      createdAt: 2,
      kind: 'project-chat',
      pinned: true,
      projectId: 'project:%2Ftmp%2Fproject',
      workspaceKind: 'project',
    },
  ]

  assert.deepEqual(moveTabGroupMembership(groups, 3, null), [
    {
      id: 'native-12',
      name: 'Project',
      tabIds: [],
      collapsed: false,
      createdAt: 2,
      kind: 'project-chat',
      pinned: true,
      projectId: 'project:%2Ftmp%2Fproject',
      workspaceKind: 'project',
    },
  ])
})

test('snapshot restore remaps persisted tab ids to live tab ids', () => {
  const groups: TabGroup[] = [
    { id: 'group', name: 'Group', tabIds: [20, 30], collapsed: true, createdAt: 1 },
  ]
  const snapshot = serializeTabGroupsSnapshot(
    [
      { tabId: 10, url: 'https://a.test' },
      { tabId: 20, url: 'https://b.test' },
      { tabId: 30, url: 'https://c.test' },
    ],
    groups,
    30,
  )

  const parsed = parseTabGroupsSnapshot(JSON.stringify(snapshot))
  assert.ok(parsed)
  assert.equal(parsed.activeTabId, 'tab-2')
  assert.deepEqual(restoreTabGroupsFromSnapshot(parsed, [101, 102, 103]), [
    { ...groups[0], tabIds: [102, 103] },
  ])
})

test('snapshot restore remaps persisted split layout to live tab ids', () => {
  const snapshot = serializeTabGroupsSnapshot(
    [
      { tabId: 10, url: 'https://a.test' },
      { tabId: 20, url: 'https://b.test' },
      { tabId: 30, url: 'https://c.test' },
    ],
    [],
    20,
    {
      layout: {
        slots: [
          {
            id: 'split-slot',
            root: {
              kind: 'split',
              id: 'split-root',
              axis: 'horizontal',
              sizes: [0.4, 0.6],
              children: [
                { kind: 'leaf', id: 'cell-a', tabId: 10 },
                { kind: 'leaf', id: 'cell-b', tabId: 20 },
              ],
            },
          },
          {
            id: 'single-slot',
            root: { kind: 'leaf', id: 'cell-c', tabId: 30 },
          },
        ],
        activeSlotId: 'split-slot',
        focusedCellId: 'cell-b',
      },
    },
  )

  const parsed = parseTabGroupsSnapshot(JSON.stringify(snapshot))
  assert.ok(parsed)
  assert.deepEqual(restoreTabLayoutFromSnapshot(parsed, [101, 102, 103]), {
    slots: [
      {
        id: 'split-slot',
        root: {
          kind: 'split',
          id: 'split-root',
          axis: 'horizontal',
          sizes: [0.4, 0.6],
          children: [
            { kind: 'leaf', id: 'cell-a', tabId: 101 },
            { kind: 'leaf', id: 'cell-b', tabId: 102 },
          ],
        },
      },
      {
        id: 'single-slot',
        root: { kind: 'leaf', id: 'cell-c', tabId: 103 },
      },
    ],
    activeSlotId: 'split-slot',
    focusedCellId: 'cell-b',
  })
})

test('snapshot restore keeps empty project folders', () => {
  const groups: TabGroup[] = [
    {
      id: 'project-chat:project:%2Ftmp%2Fproject',
      savedGroupId: '69c9f77c-9597-45aa-aaf7-a829d349c42e',
      name: 'Project',
      tabIds: [],
      collapsed: false,
      createdAt: 1,
      kind: 'project-chat',
      pinned: true,
      projectId: 'project:%2Ftmp%2Fproject',
      workspaceKind: 'project',
    },
  ]
  const snapshot = serializeTabGroupsSnapshot(
    [
      { tabId: 10, url: 'https://a.test' },
    ],
    groups,
    10,
  )

  assert.equal(snapshot.groups.length, 1)
  assert.deepEqual(snapshot.groups[0].tabIds, [])

  const parsed = parseTabGroupsSnapshot(JSON.stringify(snapshot))
  assert.ok(parsed)
  assert.deepEqual(restoreTabGroupsFromSnapshot(parsed, [101]), groups)
})

test('snapshot restore accepts empty project folders without tabs', () => {
  const rawSnapshot = {
    version: 3,
    tabs: [],
    groups: [
      {
        id: 'project-chat:project:%2Ftmp%2Fempty-a',
        savedGroupId: '69c9f77c-9597-45aa-aaf7-a829d349c42a',
        name: 'Empty A',
        collapsed: true,
        createdAt: 1,
        metadata: {
          radius: {
            group: {
              id: 'project-chat:project:%2Ftmp%2Fempty-a',
              savedGroupId: '69c9f77c-9597-45aa-aaf7-a829d349c42a',
              name: 'Empty A',
              pinned: true,
              kind: 'project-chat',
              managed: true,
              projectId: 'project:%2Ftmp%2Fempty-a',
              workspaceKind: 'project',
              emptyGroupOrderIndex: 0,
              createdAt: 1,
            },
          },
        },
        tabIds: [],
      },
      {
        id: 'project-chat:project:%2Ftmp%2Fempty-b',
        savedGroupId: '69c9f77c-9597-45aa-aaf7-a829d349c42b',
        name: 'Empty B',
        collapsed: false,
        createdAt: 2,
        metadata: {
          radius: {
            group: {
              id: 'project-chat:project:%2Ftmp%2Fempty-b',
              savedGroupId: '69c9f77c-9597-45aa-aaf7-a829d349c42b',
              name: 'Empty B',
              pinned: true,
              kind: 'project-chat',
              managed: true,
              projectId: 'project:%2Ftmp%2Fempty-b',
              workspaceKind: 'project',
              emptyGroupOrderIndex: 1,
              createdAt: 2,
            },
          },
        },
        tabIds: [],
      },
    ],
    activeTabId: null,
  }

  const parsed = parseTabGroupsSnapshot(JSON.stringify(rawSnapshot))
  assert.ok(parsed)
  assert.equal(parsed.activeTabId, null)
  assert.deepEqual(parsed.tabs, [])
  assert.deepEqual(parsed.groups.map((group) => ({
    collapsed: group.collapsed,
    id: group.id,
    tabIds: group.tabIds,
  })), [
    { id: 'project-chat:project:%2Ftmp%2Fempty-a', collapsed: true, tabIds: [] },
    { id: 'project-chat:project:%2Ftmp%2Fempty-b', collapsed: false, tabIds: [] },
  ])
  assert.deepEqual(restoreTabGroupsFromSnapshot(parsed, []), [
    {
      id: 'project-chat:project:%2Ftmp%2Fempty-a',
      savedGroupId: '69c9f77c-9597-45aa-aaf7-a829d349c42a',
      name: 'Empty A',
      tabIds: [],
      collapsed: true,
      createdAt: 1,
      pinned: true,
      kind: 'project-chat',
      managed: true,
      projectId: 'project:%2Ftmp%2Fempty-a',
      workspaceKind: 'project',
      emptyGroupOrderIndex: 0,
    },
    {
      id: 'project-chat:project:%2Ftmp%2Fempty-b',
      savedGroupId: '69c9f77c-9597-45aa-aaf7-a829d349c42b',
      name: 'Empty B',
      tabIds: [],
      collapsed: false,
      createdAt: 2,
      pinned: true,
      kind: 'project-chat',
      managed: true,
      projectId: 'project:%2Ftmp%2Fempty-b',
      workspaceKind: 'project',
      emptyGroupOrderIndex: 1,
    },
  ])
})

test('snapshot restore drops stale empty project folder duplicates', () => {
  const parsed = parseTabGroupsSnapshot(JSON.stringify({
    version: 3,
    tabs: [
      { id: 'tab-0', url: 'radius://chat/?id=chat%3Aone', groupId: 'native-12' },
    ],
    groups: [
      {
        id: 'project-chat:project:%2Ftmp%2Fproject',
        name: 'Project',
        collapsed: true,
        createdAt: 1,
        metadata: {
          radius: {
            group: {
              id: 'project-chat:project:%2Ftmp%2Fproject',
              name: 'Project',
              pinned: true,
              kind: 'project-chat',
              projectId: 'project:%2Ftmp%2Fproject',
              workspaceKind: 'project',
              createdAt: 1,
            },
          },
        },
        tabIds: [],
      },
      {
        id: 'native-12',
        nativeGroupId: 12,
        name: 'Project',
        collapsed: false,
        createdAt: 2,
        metadata: {
          radius: {
            group: {
              id: 'native-12',
              name: 'Project',
              pinned: true,
              kind: 'project-chat',
              projectId: 'project:%2Ftmp%2Fproject',
              workspaceKind: 'project',
              createdAt: 2,
            },
          },
        },
        tabIds: ['tab-0'],
      },
    ],
    activeTabId: 'tab-0',
  }))

  assert.ok(parsed)
  assert.deepEqual(restoreTabGroupsFromSnapshot(parsed, [101]), [
    {
      id: 'native-12',
      nativeGroupId: 12,
      name: 'Project',
      tabIds: [101],
      collapsed: false,
      createdAt: 2,
      pinned: true,
      kind: 'project-chat',
      projectId: 'project:%2Ftmp%2Fproject',
      workspaceKind: 'project',
    },
  ])
})

test('snapshot serialization drops stale empty project folder duplicates', () => {
  const groups: TabGroup[] = [
    {
      id: 'project-chat:project:%2Ftmp%2Fproject',
      name: 'Project',
      tabIds: [],
      collapsed: true,
      createdAt: 1,
      pinned: true,
      kind: 'project-chat',
      projectId: 'project:%2Ftmp%2Fproject',
      workspaceKind: 'project',
    },
    {
      id: 'native-12',
      nativeGroupId: 12,
      name: 'Project',
      tabIds: [10],
      collapsed: false,
      createdAt: 2,
      pinned: true,
      kind: 'project-chat',
      projectId: 'project:%2Ftmp%2Fproject',
      workspaceKind: 'project',
    },
  ]

  const snapshot = serializeTabGroupsSnapshot(
    [{ tabId: 10, url: 'radius://chat/?id=chat%3Aone' }],
    groups,
    10,
  )

  assert.deepEqual(snapshot.groups.map((group) => group.id), ['native-12'])
  assert.equal(snapshot.tabs[0]?.groupId, 'native-12')
})

test('snapshot restore rejects legacy v1 snapshots', () => {
  assert.equal(parseTabGroupsSnapshot(JSON.stringify({
    version: 1,
    tabs: [{ url: 'https://legacy.test' }],
    groups: [],
    activeTabIndex: 0,
  })), null)
  assert.equal(normalizeBrowserShellTabSessionSnapshot({
    version: 1,
    tabs: [{ url: 'https://legacy.test' }],
    groups: [],
    activeTabIndex: 0,
  }), null)
})

test('snapshot serialization persists split layout by tab ids', () => {
  const snapshot = serializeTabGroupsSnapshot(
    [
      { tabId: 10, url: 'https://a.test' },
      { tabId: 20, url: 'https://b.test' },
      { tabId: 30, url: 'https://c.test' },
    ],
    [],
    20,
    {
      layout: {
        slots: [
          {
            id: 'slot-split',
            metadata: { slot: { source: 'native' } },
            root: {
              kind: 'split',
              id: 'split-main',
              axis: 'horizontal',
              sizes: [40, 60],
              metadata: { split: { source: 'restore' } },
              children: [
                { kind: 'leaf', id: 'cell-a', tabId: 10, metadata: { cell: 'a' } },
                { kind: 'leaf', id: 'cell-b', tabId: 20, metadata: { cell: 'b' } },
              ],
            },
          },
        ],
        activeSlotId: 'slot-split',
        focusedCellId: 'cell-b',
      },
    },
  )

  assert.deepEqual(snapshot.layout, {
    slots: [
      {
        id: 'slot-split',
        metadata: { slot: { source: 'native' } },
        root: {
          kind: 'split',
          id: 'split-main',
          axis: 'horizontal',
          sizes: [40, 60],
          metadata: { split: { source: 'restore' } },
          children: [
            { kind: 'leaf', id: 'cell-a', tabId: 'tab-0', metadata: { cell: 'a' } },
            { kind: 'leaf', id: 'cell-b', tabId: 'tab-1', metadata: { cell: 'b' } },
          ],
        },
      },
      {
        id: 'slot-tab-2',
        root: { kind: 'leaf', id: 'cell-tab-2', tabId: 'tab-2' },
      },
    ],
    activeSlotId: 'slot-split',
    focusedCellId: 'cell-b',
  })
})

test('snapshot normalization prunes invalid split layout leaves', () => {
  const parsed = parseTabGroupsSnapshot(JSON.stringify({
    version: 3,
    tabs: [
      { id: 'tab-0', url: 'https://a.test' },
      { id: 'tab-1', url: 'https://b.test' },
    ],
    groups: [],
    activeTabId: 'tab-1',
    layout: {
      slots: [
        {
          id: 'slot-split',
          root: {
            kind: 'split',
            id: 'split-main',
            axis: 'horizontal',
            children: [
              { kind: 'leaf', id: 'cell-a', tabId: 'tab-0' },
              { kind: 'leaf', id: 'cell-missing', tabId: 'missing-tab' },
            ],
          },
        },
      ],
      activeSlotId: 'slot-missing',
      focusedCellId: 'cell-missing',
    },
  }))

  assert.ok(parsed)
  assert.deepEqual(parsed.layout?.slots, [
    {
      id: 'slot-split',
      root: { kind: 'leaf', id: 'cell-a', tabId: 'tab-0' },
    },
    {
      id: 'slot-tab-1',
      root: { kind: 'leaf', id: 'cell-tab-1', tabId: 'tab-1' },
    },
  ])
  assert.equal(parsed.layout?.activeSlotId, 'slot-split')
  assert.equal(parsed.layout?.focusedCellId, 'cell-a')
})

test('snapshot restore preserves pinned tabs outside groups', () => {
  const groups: TabGroup[] = [
    { id: 'group', name: 'Group', tabIds: [10, 20], collapsed: false, createdAt: 1 },
  ]
  const snapshot = serializeTabGroupsSnapshot(
    [
      { tabId: 10, url: 'https://a.test', pinned: true },
      { tabId: 20, url: 'https://b.test' },
      { tabId: 30, url: 'https://c.test', pinned: true },
    ],
    groups,
    10,
  )

  assert.deepEqual(snapshot.tabs, [
    { id: 'tab-0', url: 'https://a.test', pinned: true, restoreDisposition: 'immediate' },
    { id: 'tab-1', url: 'https://b.test', groupId: 'group', restoreDisposition: 'on-demand' },
    { id: 'tab-2', url: 'https://c.test', pinned: true, restoreDisposition: 'on-demand' },
  ])
  assert.deepEqual(snapshot.groups[0].tabIds, ['tab-1'])

  const parsed = parseTabGroupsSnapshot(JSON.stringify(snapshot))
  assert.ok(parsed)
  assert.deepEqual(restorePinnedTabIdsFromSnapshot(parsed, [101, 102, 103]), [101, 103])
  assert.deepEqual(restoreTabGroupsFromSnapshot(parsed, [101, 102, 103]), [
    { ...groups[0], tabIds: [102] },
  ])
})

test('snapshot restore preserves tab favicons for first paint', () => {
  const snapshot = serializeTabGroupsSnapshot(
    [
      {
        tabId: 10,
        url: 'https://a.test',
        title: 'A',
        favicons: ['data:image/png;base64,a'],
      },
      {
        tabId: 20,
        url: 'https://b.test',
        title: 'B',
        favicons: [],
      },
    ],
    [],
    10,
  )

  assert.deepEqual(snapshot.tabs, [
    {
      id: 'tab-0',
      url: 'https://a.test',
      title: 'A',
      favicons: ['data:image/png;base64,a'],
      restoreDisposition: 'immediate',
    },
    {
      id: 'tab-1',
      url: 'https://b.test',
      title: 'B',
      restoreDisposition: 'on-demand',
    },
  ])

  const parsed = parseTabGroupsSnapshot(JSON.stringify({
    ...snapshot,
    tabs: [
      ...snapshot.tabs,
      { id: 'tab-2', url: 'https://empty-favicon.test', favicons: ['', null] },
    ],
  }))

  assert.ok(parsed)
  assert.deepEqual(parsed.tabs.map((tab) => tab.favicons), [
    ['data:image/png;base64,a'],
    undefined,
    undefined,
  ])
})

test('snapshot restore preserves chat restore metadata', () => {
  const snapshot = serializeTabGroupsSnapshot(
    [
      {
        tabId: 10,
        url: 'radius://chat/?id=chat%3Aone',
        metadata: tabMetadataWithChatRestore(undefined, {
          conversationId: 'chat:one',
          scopeId: 'no-project:default:10',
          profileId: 'default',
          projectPath: '/tmp/worktree',
          projectLabel: 'Worktree',
          workspaceKind: 'worktree',
          workspaceId: 'workspace-one',
          sourceProjectPath: '/tmp/source',
          persistenceRootPath: 'browser-shell:scratch:default:conversation:chat:one',
        }),
      },
    ],
    [],
    10,
  )

  assert.deepEqual(snapshot.tabs, [
    {
      id: 'tab-0',
      url: 'radius://chat/?id=chat%3Aone',
      restoreDisposition: 'immediate',
      metadata: {
        radius: {
          chat: {
            conversationId: 'chat:one',
            scopeId: 'no-project:default:10',
            profileId: 'default',
            projectPath: '/tmp/worktree',
            projectLabel: 'Worktree',
            workspaceKind: 'worktree',
            workspaceId: 'workspace-one',
            sourceProjectPath: '/tmp/source',
            persistenceRootPath: 'browser-shell:scratch:default:conversation:chat:one',
          },
        },
      },
    },
  ])

  const parsed = parseTabGroupsSnapshot(JSON.stringify(snapshot))
  assert.deepEqual(parsed?.tabs[0]?.metadata, snapshot.tabs[0].metadata)
  assert.deepEqual(normalizeBrowserShellTabSessionSnapshot(snapshot)?.tabs[0]?.metadata, snapshot.tabs[0].metadata)
})

test('snapshot restore preserves pinned groups', () => {
  const groups: TabGroup[] = [
    { id: 'group', name: 'Group', tabIds: [10, 20], collapsed: false, createdAt: 1, pinned: true },
  ]
  const snapshot = serializeTabGroupsSnapshot(
    [
      { tabId: 10, url: 'https://a.test' },
      { tabId: 20, url: 'https://b.test' },
    ],
    groups,
    10,
  )

  assert.deepEqual(snapshot.groups[0].metadata, {
    electronPersistentTabGroupPlacement: {
      sectionRank: 1,
      sectionOrder: 0,
    },
    radius: {
      group: {
        id: 'group',
        name: 'Group',
        pinned: true,
        createdAt: 1,
      },
    },
  })
  const parsed = parseTabGroupsSnapshot(JSON.stringify(snapshot))
  assert.ok(parsed)
  assert.deepEqual(restoreTabGroupsFromSnapshot(parsed, [101, 102]), [
    { ...groups[0], tabIds: [101, 102] },
  ])
})

test('snapshot restore preserves managed worktree group metadata', () => {
  const groups: TabGroup[] = [
    {
      id: 'project-chat:project:%2Ftmp%2Fworktree',
      savedGroupId: '69c9f77c-9597-45aa-aaf7-a829d349c42e',
      name: 'Worktree',
      tabIds: [10],
      collapsed: false,
      createdAt: 1,
      pinned: true,
      kind: 'project-chat',
      managed: true,
      projectId: 'project:%2Ftmp%2Fworktree',
      workspaceKind: 'worktree',
    },
  ]
  const snapshot = serializeTabGroupsSnapshot(
    [{ tabId: 10, url: 'radius://chat/?id=chat%3Aone' }],
    groups,
    10,
  )

  const parsed = parseTabGroupsSnapshot(JSON.stringify(snapshot))
  assert.ok(parsed)
  const parsedGroupRecord = parsed.groups[0] as Record<string, unknown> | undefined
  assert.equal(parsedGroupRecord?.pinned, undefined)
  assert.equal(parsedGroupRecord?.kind, undefined)
  assert.equal(parsedGroupRecord?.managed, undefined)
  assert.equal(parsedGroupRecord?.projectId, undefined)
  assert.equal(parsedGroupRecord?.workspaceKind, undefined)
  assert.deepEqual(restoreTabGroupsFromSnapshot(parsed, [101]), [
    { ...groups[0], tabIds: [101] },
  ])
  assert.deepEqual(parsed.groups[0]?.metadata, {
    electronPersistentTabGroupPlacement: {
      sectionRank: 0,
      sectionOrder: 0,
    },
    radius: {
      group: {
        id: 'project-chat:project:%2Ftmp%2Fworktree',
        savedGroupId: '69c9f77c-9597-45aa-aaf7-a829d349c42e',
        name: 'Worktree',
        pinned: true,
        kind: 'project-chat',
        managed: true,
        projectId: 'project:%2Ftmp%2Fworktree',
        workspaceKind: 'worktree',
        createdAt: 1,
      },
    },
  })
})

test('snapshot serialization excludes agent-owned tabs and the agent group', () => {
  const groups: TabGroup[] = [
    { id: 'user-group', name: 'Research', tabIds: [20], collapsed: false, createdAt: 1 },
    {
      id: 'agent-group',
      name: 'Agent Tabs',
      tabIds: [30, 40],
      collapsed: true,
      createdAt: 2,
      kind: 'agent',
      managed: true,
      pinned: true,
    },
  ]
  const snapshot = serializeTabGroupsSnapshot(
    [
      { tabId: 10, url: 'https://a.test' },
      { tabId: 20, url: 'https://b.test' },
      // Agent-OWNED page: conversation-scoped, never persisted.
      { tabId: 30, url: 'https://agent-owned.test' },
      // Claimed (borrowed) user tab: persists as a normal tab, but its
      // membership in the transient agent group does not.
      { tabId: 40, url: 'https://claimed.test' },
    ],
    groups,
    40,
    { excludeTabIds: new Set([30]) },
  )

  assert.deepEqual(snapshot.tabs, [
    { id: 'tab-0', url: 'https://a.test', restoreDisposition: 'on-demand' },
    { id: 'tab-1', url: 'https://b.test', groupId: 'user-group', restoreDisposition: 'on-demand' },
    { id: 'tab-2', url: 'https://claimed.test', restoreDisposition: 'immediate' },
  ])
  assert.deepEqual(snapshot.groups.map((group) => group.id), ['user-group'])
  assert.equal(snapshot.activeTabId, 'tab-2')

  const parsed = parseTabGroupsSnapshot(JSON.stringify(snapshot))
  assert.ok(parsed)
  assert.deepEqual(restoreTabGroupsFromSnapshot(parsed, [101, 102, 103]), [
    { id: 'user-group', name: 'Research', tabIds: [102], collapsed: false, createdAt: 1 },
  ])
})

test('session snapshots persist each tab\'s browser tab id so restore can hand it back', () => {
  const serialized = serializeTabGroupsSnapshot(
    [
      { tabId: 1289607531, browserTabId: 1289607531, url: 'https://one.test' },
      { tabId: 1289607532, browserTabId: 1289607532, url: 'https://two.test' },
      // A tab whose id the fork has not reported is persisted without one
      // rather than with a made-up number.
      { tabId: 7, browserTabId: -1, url: 'https://three.test' },
    ] as unknown as Parameters<typeof serializeTabGroupsSnapshot>[0],
    [],
    1289607531,
  )
  assert.deepEqual(
    serialized.tabs.map((tab) => [tab.id, tab.browserTabId]),
    [['tab-0', 1289607531], ['tab-1', 1289607532], ['tab-2', undefined]],
  )

  // The native-snapshot projection carries the fork's browserTabId per state
  // into the serializer's input.
  const projected = projectNativeTabSessionSnapshot(
    {
      ids: [1289607531, 1289607532],
      states: [
        { id: 1289607531, browserTabId: 1289607531, url: 'https://one.test', highlighted: true, groupId: -1 },
        { id: 1289607532, browserTabId: 1289607532, url: 'https://two.test', highlighted: false, groupId: -1 },
      ],
      groups: [],
      layout: null,
      validation: { valid: true, issues: [] },
    } as unknown as Parameters<typeof projectNativeTabSessionSnapshot>[0],
    [],
    [],
  )
  assert.equal(projected.ok, true)
  if (projected.ok) {
    assert.deepEqual(projected.value.tabs.map((tab) => tab.browserTabId), [1289607531, 1289607532])
  }

  // The normalizer keeps the id on the way back in and drops junk.
  const normalized = normalizeBrowserShellTabSessionSnapshot({
    version: 3,
    tabs: [
      { id: 'tab-0', browserTabId: 1289607531, url: 'https://one.test' },
      { id: 'tab-1', browserTabId: '42', url: 'https://two.test' },
      { id: 'tab-2', browserTabId: 0, url: 'https://three.test' },
    ],
    groups: [],
    activeTabId: 'tab-0',
  })
  assert.ok(normalized)
  assert.deepEqual(
    normalized.tabs.map((tab) => tab.browserTabId),
    [1289607531, undefined, undefined],
  )
})
