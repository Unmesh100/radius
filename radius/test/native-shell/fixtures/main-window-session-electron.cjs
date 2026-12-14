const { app, BrowserWindow } = require('electron')
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { createServer } = require('node:http')
const { join } = require('node:path')
const scratch = process.env.RADIUS_MAIN_SESSION_SCRATCH
const { BrowserWindowSession } = require(join(scratch, 'window-session.cjs'))
const { electronWindowDriver } = require(join(scratch, 'electron-window-driver.cjs'))
const { WindowGroupService } = require(join(scratch, 'window-groups.cjs'))
const { WindowTabMoveService } = require(join(scratch, 'window-tab-moves.cjs'))
const { WindowGroupCreationService } = require(join(scratch, 'window-group-creation.cjs'))
const { WindowTabCreationService } = require(join(scratch, 'window-tab-creation.cjs'))
const { WindowWorkspaceAttachmentService } = require(join(scratch, 'window-workspace-attachment.cjs'))
const { WindowWorkspaceDetachmentService } = require(join(scratch, 'window-workspace-detachment.cjs'))
const { WindowTabMetadataService } = require(join(scratch, 'window-tab-metadata.cjs'))
app.setPath('userData', join(scratch, 'profile'))
app.on('window-all-closed', () => {})
const windows = []
const restoredTabIds = new WeakMap()
async function restoreCapturedWindow(capture, options = {}) {
  // Captures contain encoded metadataJSON. The constructor accepts decoded
  // application sessions; native captures must use the native restore API.
  const window = new BrowserWindow({ ...options, show: false, browserTabSessionWindow: {
    version: 3, id: `restore-${windows.length}`, updatedAt: 0, tabs: [], groups: [], activeTabId: null,
  } })
  windows.push(window)
  const result = await window.restoreBrowserTabSession(capture.sessionJSON, {}, () => true)
  assert.equal(result.restoredIds.length, JSON.parse(capture.sessionJSON).window.tabs.length)
  assert(result.restoredIdsByTabIndex.every(id => id > 0), JSON.stringify(result))
  restoredTabIds.set(window, result.restoredIdsByTabIndex)
  return window
}
app.whenReady().then(async () => {
  app.setActivationPolicy('accessory')
  const creationWindow = new BrowserWindow({ show: false,
    webPreferences: { partition: 'persist:creation-ui' }, browserTabSessionOptions: { partition: 'persist:creation-content' } })
  windows.push(creationWindow)
  const focus = []
  const creation = new WindowTabCreationService({ window: creationWindow,
    policy: { newTabOptions: url => ({ url: url ?? 'about:blank', partition: 'persist:creation-content' }),
      confirmBeforeUnload: async () => false },
    authorize: () => () => true, profileId: () => 'creation-profile', seed: () => null,
    focus: async (id, mode) => { focus.push([id, mode]) },
  })
  const created = await creation.execute('open', {})
  const beforeNeighbor = creationWindow.getBrowserTabModelSnapshot()
  const neighbor = await creation.execute('open', { afterTabId: created.tabId, url: 'about:blank', active: false })
  assert.deepEqual(creationWindow.getBrowserTabModelSnapshot().ids, [created.tabId, neighbor.tabId])
  assert.equal(creationWindow.getBrowserTabModelSnapshot().activeTabId, created.tabId)
  assert.equal(neighbor.acceptedRevision, beforeNeighbor.revision + 1)
  assert.deepEqual(focus, [[created.tabId, 'address']])
  assert.equal(creationWindow.getBrowserTabModelSnapshot().states[0].metadata.radius.tabExtras.profileId, 'creation-profile')
  await assert.rejects(creation.execute('open', { afterTabId: created.tabId, expectedRevision: beforeNeighbor.revision }), /stale/)
  creation.dispose()
  await assert.rejects(creation.execute('open', {}), /authorized/)
  assert.deepEqual(creationWindow.getBrowserTabModelSnapshot().ids, [created.tabId, neighbor.tabId])
  assert.equal(creationWindow.webContents.getURL(), '')
  const titles = new WindowTabMetadataService({ read: () => creationWindow.getBrowserTabModelSnapshot(), authorize: () => () => true,
    profileId: () => 'creation-profile',
    transaction: plan => creationWindow.applyBrowserTabModelTransaction(plan) })
  titles.execute('set-title', { tabId: created.tabId, title: '  Saved title  ' })
  const baseExtras = { profileId: 'creation-profile' }
  const context = { tabId: created.tabId, baseExtras, extras: { ...baseExtras, browsingSessionId: 'main-context' },
    baseChat: null, chat: { conversationId: 'main-binding', profileId: 'creation-profile' } }
  assert.equal(titles.execute('sync-context', context).accepted, true)
  const currentContext = creationWindow.getBrowserTabModelSnapshot()
  assert.equal(titles.execute('sync-context', context).accepted, false, 'stale annotations cannot replay over native context')
  assert.deepEqual(creationWindow.getBrowserTabModelSnapshot(), currentContext)
  const savedCreation = await creationWindow.captureBrowserTabSession()
  const restoredCreation = await restoreCapturedWindow(savedCreation, { webPreferences: { partition: 'persist:creation-ui' },
    browserTabSessionOptions: { partition: 'persist:creation-content' } })
  for (const owner of [creationWindow, restoredCreation]) {
    const before = owner.getBrowserTabModelSnapshot()
    assert.equal(before.states.find(tab => tab.id === before.ids[0])?.metadata?.radius?.tab?.titleOverride, 'Saved title',
      owner === restoredCreation ? 'restored title annotation' : 'fresh title annotation')
    assert.equal(before.states.find(tab => tab.id === before.ids[0]).metadata.radius.tabExtras.browsingSessionId, 'main-context')
    assert.equal(before.states.find(tab => tab.id === before.ids[0]).metadata.radius.chat.conversationId, 'main-binding')
    const service = new WindowTabCreationService({ window: owner,
      policy: { newTabOptions: url => ({ url: url ?? 'about:blank', partition: 'persist:creation-content' }), confirmBeforeUnload: async () => false },
      authorize: () => () => true, profileId: () => 'creation-profile', seed: () => null,
      workspace: async request => ({ ...request, kind: 'worktree', label: 'Durable', workspaceId: 'durable', worktreeStatus: 'ready' }),
      focus: async () => { throw Error('Background workspace creation must not focus') },
    })
    const created = await service.execute('open', { active: false, workspace: { rootPath: '/repo', label: 'Stale' } })
    const state = owner.getBrowserTabModelSnapshot()
    assert.equal(state.activeTabId, before.activeTabId)
    assert.deepEqual(state.ids, [...before.ids, created.tabId])
    const extras = state.states.find(tab => tab.id === created.tabId).metadata.radius.tabExtras
    assert.equal(extras.projectPath, '/repo'); assert.equal(extras.persistenceRootPath, '/repo')
    assert.equal(extras.projectLabel, 'Durable'); assert.equal(extras.workspaceId, 'durable')
    assert.equal(extras.worktreeStatus, 'ready'); assert.equal(extras.profileId, 'creation-profile')
    assert.equal(owner.webContents.getURL(), '')
    service.dispose()
    const groups = new WindowGroupService({ read: () => owner.getBrowserTabModelSnapshot(), authorize: () => () => true,
      excludedTabIds: () => new Set(), transaction: plan => owner.applyBrowserTabModelTransaction(plan),
      ungroup: id => owner.deleteBrowserTabGroup(id), renameWorktree: async () => { throw Error('Unexpected worktree rename') } })
    const named = await groups.execute('create', { tabId: created.tabId, name: 'Explicit automation group' })
    assert.equal(owner.getBrowserTabGroups().find(group => group.id === named.nativeGroupId).title, 'Explicit automation group')
    await groups.execute('rename', { groupId: named.groupId, name: 'Main rename' })
    assert.equal(owner.getBrowserTabGroups().find(group => group.id === named.nativeGroupId).title, 'Main rename')
    const driver = electronWindowDriver(owner, { newTabOptions: url => ({ url }), confirmBeforeUnload: async () => false })
    const revision = owner.getBrowserTabModelSnapshot().revision
    await assert.rejects(driver.execute({ type: 'select', target: { kind: 'tab', tabId: created.tabId }, expectedRevision: revision - 1 }), /stale/)
    await assert.rejects(driver.execute({ type: 'navigate', tabId: created.tabId, url: 'about:blank', expectedRevision: revision - 1 }), /stale/)
    assert.equal(owner.getBrowserTabModelSnapshot().revision, revision)
    await driver.execute({ type: 'select', target: { kind: 'tab', tabId: created.tabId }, expectedRevision: revision, focus: 'preserve' })
    assert.equal(owner.getBrowserTabModelSnapshot().activeTabId, created.tabId)
    assert.equal(owner.webContents.getURL(), '', 'named groups and fenced commands require no host document')
    const metadata = { radius: { surfaceInstance: 'warm-surface', tabExtras: { profileId: 'creation-profile' } } }
    const detached = owner.createDetachedBrowserSurface({ url: 'about:blank', partition: 'persist:creation-content', metadata })
    const folderCreation = new WindowGroupCreationService({ window: owner,
      policy: { newTabOptions: url => ({ url: url ?? 'radius://newtab' }), confirmBeforeUnload: async () => false },
      promoteWarm: commit => commit(detached.webContentsHandleId, metadata) ? detached.webContentsHandleId : null,
      authorize: () => () => true, profileId: () => 'creation-profile', seed: () => null,
      excludedTabIds: () => new Set(), workspace: () => undefined, focus: async () => {},
    })
    const opened = await folderCreation.execute('open', { groupId: named.groupId })
    assert.equal(opened.tabId, detached.webContentsHandleId)
    const promoted = owner.getBrowserTabModelSnapshot()
    assert.equal(promoted.activeTabId, opened.tabId)
    assert.equal(promoted.ids.indexOf(opened.tabId), promoted.ids.indexOf(created.tabId) + 1)
    const member = promoted.states.find(tab => tab.id === opened.tabId)
    assert.equal(member.groupId, named.nativeGroupId)
    assert.equal(member.metadata.radius.surfaceInstance, 'warm-surface')
    assert.equal(member.metadata.electronPersistentTab.groupId, named.groupId)
    folderCreation.dispose()
    groups.dispose()
  }
  restoredCreation.destroy()
  titles.dispose()
  creationWindow.destroy()
  const workspaceWindow = new BrowserWindow({ show: false })
  windows.push(workspaceWindow)
  const workspaceAnchor = workspaceWindow.createBrowserTab({ url: 'about:blank', active: true })
  const workspacePane = workspaceWindow.createPlacedBrowserTab({ url: 'about:blank', active: false,
    placement: { splitTabId: workspaceAnchor.id, direction: 'right' }, expectedRevision: workspaceWindow.getBrowserTabModelSnapshot().revision })
  const workspacePeer = workspaceWindow.createBrowserTab({ url: 'about:blank', active: false })
  const workspaceGroup = workspaceWindow.groupBrowserTabs([workspacePeer.id])
  workspaceWindow.updateBrowserTabGroup(workspaceGroup.id, { title: 'Existing', metadata: { opaque: 'retained',
    radius: { group: { id: 'existing-project', kind: 'project-chat', projectId: 'project:%2Fexisting', pinned: true, createdAt: 1 } },
    electronPersistentTabGroupPlacement: { sectionRank: 0, sectionOrder: 0 } } })
  const workspaceInitial = workspaceWindow.getBrowserTabModelSnapshot()
  const workspaceSaved = await workspaceWindow.captureBrowserTabSession()
  const workspaceRestored = await restoreCapturedWindow(workspaceSaved)
  for (const owner of [workspaceWindow, workspaceRestored]) {
    const initial = owner.getBrowserTabModelSnapshot(), calls = [], records = []
    const aligned = restoredTabIds.get(owner) ?? initial.ids
    const a = aligned[workspaceInitial.ids.indexOf(workspaceAnchor.id)]
    const b = aligned[workspaceInitial.ids.indexOf(workspacePane.webContentsHandleId)]
    const c = aligned[workspaceInitial.ids.indexOf(workspacePeer.id)]
    const service = new WindowWorkspaceAttachmentService({ read: () => owner.getBrowserTabModelSnapshot(),
      authorize: () => () => true, profileId: () => 'workspace-profile', excludedTabIds: () => new Set(),
      workspace: async request => ({ ...request, kind: 'project' }),
      transaction: plan => { calls.push(plan); return owner.applyBrowserTabModelTransaction(plan) },
      record: workspace => records.push(workspace),
    })
    const split = initial.layout.slots.find(slot => slot.root.kind === 'split').root
    const attached = await service.execute('attach', { tabId: a, workspace: { rootPath: '/repo', label: 'Repo' },
      placement: { pinned: true, pinnedGroupIndex: 0 }, expectedRevision: initial.revision })
    const snapshot = owner.getBrowserTabModelSnapshot(), groupId = owner.getBrowserTab(a).groupId
    assert.equal(calls.length, 1)
    assert.equal(attached.acceptedRevision, initial.revision + 1)
    assert.equal(owner.getBrowserTab(b).groupId, groupId)
    assert.notEqual(owner.getBrowserTab(c).groupId, groupId)
    assert.deepEqual(snapshot.ids.slice(0, 2), [a, b])
    assert.deepEqual(snapshot.layout.slots.find(slot => slot.root.kind === 'split').root, split)
    assert.equal(snapshot.activeTabId, initial.activeTabId)
    assert.equal(snapshot.states.find(tab => tab.id === a).metadata.radius.tabExtras.projectPath, '/repo')
    const joined = await service.execute('attach', { tabId: c, workspace: { rootPath: '/repo', label: 'Repo' } })
    assert.equal(joined.groupId, attached.groupId)
    assert.equal(calls.length, 2)
    assert.equal(owner.getBrowserTab(c).groupId, groupId)
    const moved = await service.execute('attach', { tabId: a, workspace: { rootPath: '/other', label: 'Other' }, placement: { pinned: false } })
    assert.notEqual(moved.groupId, attached.groupId)
    assert.equal(calls.length, 3)
    assert.equal(owner.getBrowserTab(a).groupId, owner.getBrowserTab(b).groupId)
    assert.notEqual(owner.getBrowserTab(a).groupId, owner.getBrowserTab(c).groupId)
    assert.equal(owner.getBrowserTabModelSnapshot().states.find(tab => tab.id === a).metadata.radius.tabExtras.projectPath, '/other')
    assert.equal(records.length, 3)
    const stable = owner.getBrowserTabModelSnapshot()
    await assert.rejects(service.execute('attach', { tabId: a, workspace: { rootPath: '/repo', label: 'Repo' }, expectedRevision: initial.revision }), /stale/)
    assert.equal(calls.length, 3)
    assert.deepEqual(owner.getBrowserTabModelSnapshot().ids, stable.ids)
    const detachment = new WindowWorkspaceDetachmentService({
      read: () => owner.getBrowserTabModelSnapshot(), authorize: () => () => true,
      profileId: () => 'workspace-profile', excludedTabIds: () => new Set(),
      transaction: plan => { calls.push(plan); return owner.applyBrowserTabModelTransaction(plan) },
    })
    const detached = detachment.execute('detach', { tabId: a, conversationId: 'native-detachment' })
    assert.equal(calls.length, 4)
    assert.equal(detached.acceptedRevision, stable.revision + 1)
    const afterDetach = owner.getBrowserTabModelSnapshot()
    assert.deepEqual(afterDetach.ids, stable.ids)
    assert.deepEqual(afterDetach.layout.slots.find(slot => slot.root.kind === 'split').root, split)
    assert.equal(afterDetach.activeTabId, stable.activeTabId)
    assert(owner.getBrowserTab(a).groupId <= 0 && owner.getBrowserTab(b).groupId <= 0)
    assert.equal(owner.getBrowserTab(c).groupId, groupId)
    const detachedMetadata = afterDetach.states.find(tab => tab.id === a).metadata
    assert.equal(detachedMetadata.radius.tabExtras.projectPath, undefined)
    assert.equal(detachedMetadata.radius.chat.projectPath, undefined)
    assert.equal(detachedMetadata.radius.chat.scopeId, 'no-project:workspace-profile:' + a)
    const detachedSaved = await owner.captureBrowserTabSession()
    const detachedRestored = await restoreCapturedWindow(detachedSaved)
    const remappedId = restoredTabIds.get(detachedRestored)[afterDetach.ids.indexOf(a)]
    const restoredMetadata = detachedRestored.getBrowserTabModelSnapshot().states.find(tab => tab.id === remappedId).metadata
    assert.equal(restoredMetadata.radius.tabExtras.projectPath, undefined)
    assert.equal(restoredMetadata.radius.chat.persistenceRootPath, 'browser-shell:scratch:workspace-profile:conversation:native-detachment')
    assert.equal(detachedRestored.webContents.getURL(), '')
    detachedRestored.destroy(); detachment.dispose()
    assert.equal(owner.webContents.getURL(), '')
    service.dispose(); owner.destroy()
  }
  const placementWindow = new BrowserWindow({ show: false })
  windows.push(placementWindow)
  const placementSession = new BrowserWindowSession(electronWindowDriver(placementWindow, {
    newTabOptions: (url = 'about:blank') => ({ url, active: true, highlighted: true }),
    confirmBeforeUnload: async () => false,
  }))
  placementSession.start()
  const anchor = await placementSession.execute({ type: 'open' })
  const outside = await placementSession.execute({ type: 'open' })
  const nativeGroup = placementWindow.groupBrowserTabs([anchor.tabId])
  const beforePlaced = placementWindow.getBrowserTabModelSnapshot()
  const groupedTab = await placementSession.execute({ type: 'open', active: false,
    placement: { groupId: nativeGroup.id }, expectedRevision: beforePlaced.revision })
  const afterGrouped = placementWindow.getBrowserTabModelSnapshot()
  assert.deepEqual(afterGrouped.ids, [anchor.tabId, groupedTab.tabId, outside.tabId])
  assert.equal(afterGrouped.activeTabId, outside.tabId)
  assert.equal(placementWindow.getBrowserTab(groupedTab.tabId).groupId, nativeGroup.id)
  assert.equal(groupedTab.acceptedRevision, afterGrouped.revision)
  const splitTab = await placementSession.execute({ type: 'open', active: false,
    placement: { splitTabId: anchor.tabId, direction: 'down' }, expectedRevision: afterGrouped.revision })
  const afterSplit = placementWindow.getBrowserTabModelSnapshot()
  const splitSlot = afterSplit.layout.slots.find(slot => slot.root.kind === 'split')
  assert.equal(splitSlot.root.axis, 'vertical')
  assert.deepEqual(splitSlot.root.children.map(leaf => leaf.tabId), [anchor.tabId, splitTab.tabId])
  assert.equal(afterSplit.activeTabId, outside.tabId)
  assert.equal(splitTab.acceptedLayoutRevision, afterSplit.layoutRevision)
  await assert.rejects(placementSession.execute({ type: 'open',
    placement: { afterTabId: anchor.tabId }, expectedRevision: beforePlaced.revision }), /stale/)
  assert.deepEqual(placementWindow.getBrowserTabModelSnapshot().ids, afterSplit.ids)
  assert.equal(placementWindow.webContents.getURL(), '')
  const savedPlacement = await placementWindow.captureBrowserTabSession()
  const restoredPlacement = await restoreCapturedWindow(savedPlacement)
  for (const owner of [placementWindow, restoredPlacement]) {
    const initial = owner.getBrowserTabModelSnapshot()
    const aligned = restoredTabIds.get(owner) ?? initial.ids
    const a = aligned[afterSplit.ids.indexOf(anchor.tabId)], b = aligned[afterSplit.ids.indexOf(splitTab.tabId)]
    let transactions = 0
    const groups = new WindowGroupService({ read: () => owner.getBrowserTabModelSnapshot(), authorize: () => () => true,
      excludedTabIds: () => new Set(),
      transaction: plan => { transactions++; return owner.applyBrowserTabModelTransaction(plan) },
      ungroup: id => owner.deleteBrowserTabGroup(id), renameWorktree: async () => { throw Error('Unexpected rename') } })
    const execute = (command, argument) => groups.execute(command, { ...argument, expectedRevision: owner.getBrowserTabModelSnapshot().revision })
    const splitBefore = initial.layout.slots.find(slot => slot.root.kind === 'split').root
    await execute('pin-tab', { tabId: a, pinned: true, options: { index: 0 } })
    assert.equal(owner.getBrowserTab(a).pinned, true)
    assert.equal(owner.getBrowserTab(b).pinned, true)
    assert.deepEqual(owner.getBrowserTabModelSnapshot().ids.slice(0, 2), [a, b])
    assert.equal(transactions, 1, 'a split pin is one transaction')
    const destinationGroupId = initial.groups[0].id
    await execute('pin-tab', { tabId: a, pinned: false, options: { targetGroup: { groupId: 'native-' + destinationGroupId, tabIndex: 0 } } })
    assert.equal(owner.getBrowserTab(a).pinned, false)
    assert.equal(owner.getBrowserTab(b).pinned, false)
    assert.equal(owner.getBrowserTab(a).groupId, destinationGroupId)
    assert.equal(owner.getBrowserTab(b).groupId, destinationGroupId)
    assert.equal(transactions, 2, 'unpin and group join commit together')
    const regrouped = owner.groupBrowserTabs([a, b])
    const beforeUngroup = owner.getBrowserTabModelSnapshot()
    const receipt = await execute('ungroup-tab', { tabId: b })
    assert.equal(receipt.clearedEditingGroupId, 'native-' + regrouped.id)
    const afterUngroup = owner.getBrowserTabModelSnapshot()
    assert.deepEqual(afterUngroup.ids, beforeUngroup.ids)
    assert.deepEqual(afterUngroup.layout.slots.find(slot => slot.root.kind === 'split').root, splitBefore)
    assert.equal(owner.getBrowserTab(a).groupId, -1)
    assert.equal(owner.getBrowserTab(b).groupId, -1)
    assert.equal(transactions, 3, 'unpin and ungroup each add one transaction')
    await assert.rejects(groups.execute('pin-tab', { tabId: a, pinned: true, expectedRevision: initial.revision }), /stale/)
    assert.equal(transactions, 3)
    const moves = new WindowTabMoveService({ read: () => owner.getBrowserTabModelSnapshot(), authorize: () => true,
      excludedTabIds: () => new Set(), transaction: plan => { transactions++; return owner.applyBrowserTabModelTransaction(plan) } })
    const move = value => moves.execute('move', { tabIds: [b], index: 0, targetGroup: null,
      expectedRevision: owner.getBrowserTabModelSnapshot().revision, ...value })
    const active = owner.getBrowserTabModelSnapshot().activeTabId
    const end = owner.getBrowserTabModelSnapshot().ids.filter(id => ![a,b].includes(id)).at(-1)
    const receiptMove = await move({ anchorTabId: end, anchorPosition: 'after' })
    let moved = owner.getBrowserTabModelSnapshot()
    assert.equal(receiptMove.acceptedRevision, moved.revision)
    assert.deepEqual(moved.ids.slice(moved.ids.indexOf(a), moved.ids.indexOf(a) + 2), [a,b])
    assert.equal(moved.ids.indexOf(a), moved.ids.indexOf(end) + 1)
    assert.equal(moved.activeTabId, active)
    assert.deepEqual(moved.layout.slots.find(slot => slot.root.kind === 'split').root, splitBefore)
    assert.equal(transactions, 4)
    await move({ targetPinned: true, targetPinnedIndex: 0 })
    assert.deepEqual(owner.getBrowserTabModelSnapshot().ids.slice(0, 2), [a,b])
    assert.equal(transactions, 5)
    await move({ targetGroup: { groupId: 'native-' + destinationGroupId, tabIndex: 0 } })
    moved = owner.getBrowserTabModelSnapshot()
    assert.equal(owner.getBrowserTab(a).groupId, destinationGroupId)
    assert.equal(owner.getBrowserTab(b).pinned, false)
    assert.equal(moved.activeTabId, active)
    assert.deepEqual(moved.layout.slots.find(slot => slot.root.kind === 'split').root, splitBefore)
    assert.equal(transactions, 6, 'unpin and group placement are one transaction, not a renderer repair')
    await assert.rejects(moves.execute('move', { tabIds: [a], index: 0, targetGroup: null, expectedRevision: initial.revision }), /stale/)
    assert.equal(transactions, 6)
    const moveGroup = value => moves.execute('move-group', { groupId: 'native-' + destinationGroupId, index: 0,
      expectedRevision: owner.getBrowserTabModelSnapshot().revision, ...value })
    for (const options of [{ pinned: true, pinnedGroupIndex: 0 }, { pinned: false, normalGroupOrderIndex: 0 }]) {
      const before = owner.getBrowserTabModelSnapshot()
      const result = await moveGroup({ options })
      const after = owner.getBrowserTabModelSnapshot()
      assert.equal(result.acceptedRevision, after.revision)
      assert.equal(after.revision, before.revision + 1)
      assert.equal(after.activeTabId, active)
      assert.equal(owner.getBrowserTab(a).pinned, false)
      assert.deepEqual(after.layout.slots.find(slot => slot.root.kind === 'split').root, splitBefore)
      assert.deepEqual(after.ids.slice(0, 2), [a, b])
      assert.equal(JSON.parse(after.groups.find(group => group.id === destinationGroupId).metadataJson).radius.group.pinned, options.pinned)
    }
    assert.equal(transactions, 8, 'each group placement is one native transaction')
    assert.equal(owner.webContents.getURL(), '', 'fresh and restored tab edits never load a host')
  }
  restoredPlacement.destroy()
  placementSession.dispose()
  placementWindow.destroy()
  const emptyWindow = new BrowserWindow({ show: false, browserTabSessionOptions: { partition: 'persist:only-group-moves' }, browserTabSessionWindow: {
    id: 'only-groups', updatedAt: Date.now(), activeTabId: null, tabs: [],
    groups: ['a', 'b', 'c'].map((id, index) => ({ id, name: id, orderIndex: index, createdAt: 1, collapsed: false,
      tabIds: [], preserveWhenEmpty: true, metadata: { radius: { group: { id, preserveWhenEmpty: true } } } }))
  } })
  windows.push(emptyWindow)
  const emptyMoves = new WindowTabMoveService({ read: () => emptyWindow.getBrowserTabModelSnapshot(),
    authorize: () => true, excludedTabIds: () => new Set(), transaction: plan => emptyWindow.applyBrowserTabModelTransaction(plan) })
  for (const groupId of ['c', 'b']) {
    const before = emptyWindow.getBrowserTabModelSnapshot()
    await emptyMoves.execute('move-group', { groupId, index: 0, options: { normalGroupOrderIndex: 0 }, expectedRevision: before.revision })
    assert.deepEqual(emptyWindow.getBrowserTabModelSnapshot().ids, [])
    assert.equal(emptyWindow.getBrowserTabModelSnapshot().revision, before.revision + 1)
  }
  const savedEmpty = await emptyWindow.captureBrowserTabSession()
  const restoredEmpty = new BrowserWindow({ show: false, browserTabSessionOptions: { partition: 'persist:only-group-moves' },
    browserTabSessionWindow: { id: 'restored-only-groups', updatedAt: Date.now(), activeTabId: null, tabs: [], groups: [] } })
  windows.push(restoredEmpty)
  await restoredEmpty.restoreBrowserTabSession(savedEmpty.sessionJSON, {}, () => true)
  for (const owner of [emptyWindow, restoredEmpty]) {
    const observed = owner.getBrowserTabModelSnapshot()
    assert.equal(observed.groups.length, 3, JSON.stringify(observed))
    const metadata = observed.groups.map(group => {
      const annotation = JSON.parse(group.metadataJson).radius?.group
      assert(annotation, JSON.stringify({ restored: owner === restoredEmpty, observed }))
      return annotation
    })
    assert.deepEqual(metadata.sort((a, b) => a.sectionOrder - b.sectionOrder).map(group => group.id), ['b', 'c', 'a'])
    assert.equal(owner.webContents.getURL(), '')
    const grouped = new WindowGroupCreationService({ window: owner,
      policy: { newTabOptions: url => ({ url: url ?? 'about:blank', partition: 'persist:only-group-moves' }),
        confirmBeforeUnload: async () => false },
      authorize: () => () => true, profileId: () => 'framework', seed: () => null,
      excludedTabIds: () => new Set(), workspace: async () => undefined,
      focus: async () => { throw Error('Inactive creation must not focus') },
    })
    const emptySession = new BrowserWindowSession({ ...electronWindowDriver(owner, {
      newTabOptions: (url = 'about:blank') => ({ url, partition: 'persist:only-group-moves', active: true }),
      confirmBeforeUnload: async () => false,
    }), capabilities: [{ descriptor: { id: 'group-creation', title: 'Grouped tabs', commands: [{ id: 'open', title: 'Open' }] },
      load: async () => grouped }] })
    emptySession.start()
    const target = observed.groups.find(group => JSON.parse(group.metadataJson).radius.group.id === 'c')
    const changes = []
    const unsubscribe = emptySession.subscribe(event => changes.push(event))
    const opened = await emptySession.execute(owner === emptyWindow
      ? { type: 'capability', capability: 'group-creation', command: 'open',
        argument: { groupId: 'c', url: 'about:blank', active: false, expectedRevision: observed.revision } }
      : { type: 'open', placement: { groupId: target.id }, expectedRevision: observed.revision })
    const populated = owner.getBrowserTabModelSnapshot()
    assert.deepEqual(populated.ids, [opened.tabId], 'opening in an empty group creates no temporary anchor')
    assert.equal(populated.activeTabId, opened.tabId)
    assert.equal(owner.getBrowserTab(opened.tabId).groupId, target.id)
    assert.equal(populated.revision, observed.revision + 1)
    assert.equal(opened.acceptedRevision, populated.revision)
    // Snapshot iteration follows native strip position, not Radius section
    // annotations. Materializing one zero-width group may change that order.
    assert.deepEqual(populated.groups.map(group => group.id).sort(), observed.groups.map(group => group.id).sort())
    for (const group of populated.groups) {
      const original = observed.groups.find(item => item.id === group.id)
      assert.deepEqual(JSON.parse(group.metadataJson).radius, JSON.parse(original.metadataJson).radius)
      assert.deepEqual(populated.states.filter(tab => tab.groupId === group.id).map(tab => tab.id),
        group.id === target.id ? [opened.tabId] : [])
    }
    assert.deepEqual(emptySession.getSnapshot().model.ids, [opened.tabId])
    assert(changes.some(event => event.type === 'change' && event.change.nativeRevision === populated.revision
      && event.change.upserted.some(tab => tab.id === opened.tabId)), 'the adapter observes the native creation commit')
    await assert.rejects(emptySession.execute({ type: 'open', placement: { groupId: target.id },
      expectedRevision: observed.revision }), /stale/)
    assert.deepEqual(owner.getBrowserTabModelSnapshot().ids, [opened.tabId])
    const second = await emptySession.execute({ type: 'capability', capability: 'group-creation', command: 'open',
      argument: { groupId: 'c', url: 'about:blank', active: false, expectedRevision: populated.revision } })
    assert.equal(second.groupId, 'c')
    assert.equal(owner.getBrowserTab(second.tabId).groupId, target.id)
    assert.equal(owner.getBrowserTabModelSnapshot().activeTabId, opened.tabId)
    assert.equal(second.acceptedRevision, populated.revision + 1)
    unsubscribe()
    emptySession.dispose()
    assert.deepEqual(owner.getBrowserTabModelSnapshot().ids, [opened.tabId, second.tabId], 'disposing the adapters leaves native content alive')
    assert.equal(owner.webContents.getURL(), '', 'fresh and restored empty-group creation never loads a host')
  }
  emptyWindow.destroy(); restoredEmpty.destroy()
  const window = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contentviewTag: true } })
  windows.push(window)
  // Intentionally never load the host document. There is no host JS adapter.
  let prompts = 0, accept = false
  const session = new BrowserWindowSession(electronWindowDriver(window, {
    newTabOptions: (url = 'about:blank') => ({ url, active: true, highlighted: true, resultMode: 'details' }),
    confirmBeforeUnload: async () => { prompts++; return accept },
  }))
  session.start()
  const events = []
  const off = session.subscribe(event => events.push(event))
  const first = await session.execute({ type: 'open' })
  const second = await session.execute({ type: 'open' })
  assert.deepEqual(session.getSnapshot().model.ids, [first.tabId, second.tabId])
  await session.execute({ type: 'select', target: { kind: 'index', index: 0 }, focus: 'preserve' })
  assert.equal(window.getBrowserTabModelSnapshot().activeTabId, first.tabId)
  await session.execute({ type: 'select', target: { kind: 'next' } })
  assert.equal(window.getBrowserTabModelSnapshot().activeTabId, second.tabId)
  await session.execute({ type: 'select', target: { kind: 'previous' } })
  assert.equal(window.getBrowserTabModelSnapshot().activeTabId, first.tabId)
  await session.execute({ type: 'select', target: { kind: 'last' } })
  assert.equal(window.getBrowserTabModelSnapshot().activeTabId, second.tabId)
  await session.execute({ type: 'activate', tabId: first.tabId })
  assert.equal(session.getSnapshot().model.activeTabId, first.tabId)
  const navigated = once(window.getBrowserTab(first.tabId).webContents, 'did-finish-load')
  await session.execute({ type: 'navigate', tabId: first.tabId, url: 'data:text/html,<title>Main-owned navigation</title>' })
  await navigated
  assert.equal(window.getBrowserTab(first.tabId).webContents.getTitle(), 'Main-owned navigation')
  const contents = window.getBrowserTab(first.tabId).webContents
  const navigation = async command => {
    const stopped = once(contents, 'did-stop-loading')
    const result = await session.execute(command)
    await stopped
    return result
  }
  await navigation({ type: 'navigate', tabId: first.tabId, url: 'data:text/html,<title>Second native page</title>' })
  await navigation({ type: 'back', tabId: first.tabId })
  assert.equal(contents.getTitle(), 'Main-owned navigation')
  await navigation({ type: 'forward', tabId: first.tabId })
  assert.equal(contents.getTitle(), 'Second native page')
  assert.deepEqual(await navigation({ type: 'navigate-active', action: 'reload-or-stop' }), { accepted: true, action: 'reload' })
  assert.deepEqual(await navigation({ type: 'reload', tabId: first.tabId, ignoreCache: true }), { accepted: true, action: 'reload' })
  let received
  const requested = new Promise(resolve => { received = resolve })
  const slow = createServer(() => received())
  try {
    await new Promise(resolve => slow.listen(0, '127.0.0.1', resolve))
    await session.execute({ type: 'navigate', tabId: first.tabId, url: `http://127.0.0.1:${slow.address().port}/pending` })
    await requested
    assert.equal(window.getBrowserTab(first.tabId).loading, true)
    assert.deepEqual(await navigation({ type: 'reload-or-stop', tabId: first.tabId, ignoreCache: true }), { accepted: true, action: 'stop' })
    assert.equal(window.getBrowserTab(first.tabId).loading, false)
    assert.equal(window.webContents.getURL(), '', 'navigation never loads a UI host')
  } finally { slow.closeAllConnections(); await new Promise(resolve => slow.close(resolve)) }
  await navigation({ type: 'navigate', tabId: first.tabId, url: 'data:text/html,<title>Main-owned navigation</title>' })
  const revision = session.getSnapshot().model.revision
  await session.execute({ type: 'transaction', plan: { expectedRevision: revision, operations: [
    { type: 'moveTabs', wcIds: [second.tabId], toIndex: 0 },
    { type: 'activateTab', wcId: second.tabId },
  ] } })
  assert.deepEqual(session.getSnapshot().model.ids, [second.tabId, first.tabId])
  assert.equal(session.getSnapshot().model.activeTabId, second.tabId)
  const beforeLayout = window.getBrowserTabModelSnapshot()
  const layoutChanged = once(window, 'browser-tab-model-changed')
  assert.equal(window.applyBrowserTabModelTransaction({ expectedRevision: beforeLayout.revision, operations: [
    { type: 'setLayout', anchorWcId: first.tabId, layoutJson: JSON.stringify(beforeLayout.layout) },
  ] }).success, true)
  await layoutChanged
  assert(session.getSnapshot().model.revision > beforeLayout.revision, 'main observes external layout-only mutations')
  const group = window.groupBrowserTabs([second.tabId, first.tabId])
  assert(group?.id > 0)
  const grouped = window.getBrowserTabModelSnapshot()
  const splitLayout = {
    slots: [{ id: 'group-collapse-slot', root: { kind: 'split', id: 'group-collapse-split', axis: 'horizontal',
      children: [{ kind: 'leaf', id: 'left', tabId: second.tabId }, { kind: 'leaf', id: 'right', tabId: first.tabId }], sizes: [0.3, 0.7] } }],
    activeSlotId: 'group-collapse-slot', focusedCellId: 'left',
  }
  assert.equal(window.applyBrowserTabModelTransaction({ expectedRevision: grouped.revision, operations: [
    { type: 'setLayout', anchorWcId: second.tabId, layoutJson: JSON.stringify(splitLayout) },
  ] }).success, true)
  await session.execute({ type: 'select', target: { kind: 'tab', tabId: first.tabId, cellId: 'right' } })
  assert.equal(window.getBrowserTabModelSnapshot().layout.focusedCellId, 'right')
  const beforeInvalidCell = window.getBrowserTabModelSnapshot()
  await assert.rejects(session.execute({ type: 'select', target: { kind: 'tab', tabId: first.tabId, cellId: 'left' } }), /cell/)
  assert.deepEqual(window.getBrowserTabModelSnapshot(), beforeInvalidCell)
  for (let i = 0; i < 8; i++) {
    const before = window.getBrowserTabModelSnapshot()
    const result = await session.execute({ type: 'toggle-group-collapsed', groupId: group.id })
    const after = window.getBrowserTabModelSnapshot()
    assert.equal(result.collapsed, i % 2 === 0)
    assert.equal(after.groups.find(value => value.id === group.id).collapsed, result.collapsed)
    assert.deepEqual(after.ids, before.ids)
    assert.equal(after.activeTabId, before.activeTabId)
    assert.equal(after.layoutRevision, before.layoutRevision)
    assert.deepEqual(after.layout, before.layout)
    assert.deepEqual(after.states.map(tab => [tab.id, tab.groupId, tab.pinned]), before.states.map(tab => [tab.id, tab.groupId, tab.pinned]))
    assert(after.revision > before.revision)
  }
  assert.equal(window.applyBrowserTabModelTransaction({ operations: [
    { type: 'setLayout', anchorWcId: second.tabId, layoutJson: JSON.stringify(beforeLayout.layout) },
  ] }).success, true)
  window.ungroupBrowserTabs([second.tabId, first.tabId])
  const beforeForeignGroup = window.getBrowserTabModelSnapshot()
  await assert.rejects(session.execute({ type: 'toggle-group-collapsed', groupId: 2147483647 }), /not owned/)
  assert.deepEqual(window.getBrowserTabModelSnapshot().groups, beforeForeignGroup.groups)
  await assert.rejects(session.execute({ type: 'transaction', plan: { expectedRevision: revision,
    operations: [{ type: 'activateTab', wcId: first.tabId }] } }), /stale/)
  const other = new BrowserWindow({ show: false }); windows.push(other)
  const foreign = other.createBrowserTab({ url: 'about:blank', active: true, resultMode: 'details' })
  const foreignGroup = other.groupBrowserTabs([foreign.webContentsHandleId])
  assert(foreignGroup?.id > 0)
  await assert.rejects(session.execute({ type: 'toggle-group-collapsed', groupId: foreignGroup.id }), /not owned/)
  assert.equal(other.getBrowserTabGroups().find(group => group.id === foreignGroup.id).collapsed, false)
  const rejected = window.applyBrowserTabModelTransaction({ operations: [{ type: 'activateTab', wcId: foreign.webContentsHandleId }] })
  assert.equal(rejected.success, false)
  assert.match(rejected.error, /own/)
  off()
  await session.execute({ type: 'open' })
  assert.equal(session.getSnapshot().model.ids.length, 3, 'detaching all UI subscriptions does not stop the session')
  const tab = window.getBrowserTabs().find(tab => tab.webContentsHandleId === first.tabId)
  await tab.webContents.loadURL('data:text/html,<title>Before unload</title>')
  await tab.webContents.executeJavaScript('window.onbeforeunload = () => "unsaved"; true', true)
  await session.execute({ type: 'activate', tabId: first.tabId })
  const cancelled = await session.execute({ type: 'close-active' })
  assert.equal(cancelled.closed, false)
  assert.equal(prompts, 1)
  assert(session.getSnapshot().model.ids.includes(first.tabId))
  accept = true
  const closed = await session.execute({ type: 'close', tabId: first.tabId })
  assert.equal(closed.closed, true)
  assert.equal(prompts, 2)
  assert(!session.getSnapshot().model.ids.includes(first.tabId))
  assert.equal(window.webContents.getURL(), '')
  const ownedIds = session.getSnapshot().model.ids
  await window.loadURL('data:text/html,<title>Original host</title>')
  await window.loadURL('data:text/html,<title>Replacement host</title>')
  assert.deepEqual(window.getBrowserTabModelSnapshot().ids, ownedIds,
    'native ownership must survive replacement of the host document')
  assert.deepEqual(await window.webContents.executeJavaScript(
    'window.webContents.getAll({ adopt: true }).map(tab => tab.id)'), [],
    'replacement documents do not inherit prior renderer capabilities')
  const afterReplacement = await session.execute({ type: 'open' })
  assert(afterReplacement.tabId > 0)
  await session.execute({ type: 'activate', tabId: second.tabId })
  assert.equal(session.getSnapshot().model.activeTabId, second.tabId)
  assert.equal((await session.execute({ type: 'close-active' })).closed, true)
  const crashed = once(window.webContents, 'render-process-gone')
  window.webContents.forcefullyCrashRenderer()
  await crashed
  const afterCrash = await session.execute({ type: 'open' })
  assert(afterCrash.tabId > 0, 'the native runtime accepts commands without a live host renderer')
  const background = new BrowserWindow({ show: false, browserTabSessionWindow: {
    id: 'main-background-demand', updatedAt: 1, groups: [], activeTabId: 'active', tabs: [
      { id: 'active', url: 'about:blank', restoreDisposition: 'immediate' },
      { id: 'lazy', url: 'data:text/html,<title>Native background demand</title>', frozen: true, restoreDisposition: 'on-demand' },
    ],
  } })
  windows.push(background)
  const backgroundSession = new BrowserWindowSession(electronWindowDriver(background, {
    newTabOptions: () => ({ url: 'about:blank' }), confirmBeforeUnload: async () => false,
  }))
  backgroundSession.start()
  const backgroundBefore = background.getBrowserTabModelSnapshot()
  const lazy = background.getBrowserTabs()[1]
  assert.equal(lazy.materialized, false)
  assert.deepEqual(await backgroundSession.execute({ type: 'materialize', tabId: lazy.id }), { tabId: lazy.id, materialized: true })
  const materialized = background.getBrowserTab(lazy.id)
  if (materialized.webContents.isLoadingMainFrame()) await once(materialized.webContents, 'did-stop-loading')
  assert.equal(materialized.webContents.getTitle(), 'Native background demand')
  assert.equal(background.getBrowserTabModelSnapshot().activeTabId, backgroundBefore.activeTabId)
  assert.equal(background.webContents.getURL(), '')
  assert(events.some(event => event.type === 'change'))
  const backgroundDestroyed = once(materialized.webContents, 'destroyed')
  for (const owned of windows) owned.destroy()
  await backgroundDestroyed
  await new Promise(resolve => setImmediate(resolve))
  assert.throws(session.getSnapshot, /not running/)
  console.log('MAIN_WINDOW_SESSION_PASSED ' + JSON.stringify({ prompts, hostDocumentLoaded: false, nativeCommands: true, backgroundMaterialization: true }))
  app.exit(0)
}).catch(error => {
  console.error(error)
  for (const owned of windows) if (!owned.isDestroyed()) owned.destroy()
  app.exit(1)
})
