import assert from 'node:assert/strict'
import test from 'node:test'
import { NativeRecentlyClosedService, type NativeRecentlyClosedDependencies, type NativeCloseReceipt } from '../../src/main/features/tabs/native-recently-closed-service'
import type { BrowserShellRecentlyClosedTabsSnapshot } from '../../src/shared/tabs/recently-closed'

let sequence = 0
const json = JSON.stringify({ schemaVersion: 1, window: { tabs: [{ id: 'tab-0', browserTabId: 7,
  url: 'https://closed.test/two', restoreTabIndex: 2, restoreToken: 'live-token', metadataJSON: '{"opaque":true}',
  navigationHistory: { entries: [{ url: 'https://closed.test/one' }, { url: 'https://closed.test/two' }], activeIndex: 1 } }], groups: [], activeTabId: 'tab-0' } })
const accepted: NativeCloseReceipt = { closed: true, closedAt: 12345, flags: 0, warnings: 0, sessionJSON: json }
function fixture() {
  const state = { authorized: true, persistent: true, excluded: new Set<number>(),
    profileId: `undo-unit-${++sequence}`, changed: 0, errors: [] as unknown[], captures: [] as boolean[],
    restored: [] as string[], snapshot: { version: 1, tabs: [], tabGroups: [], windows: [] } as BrowserShellRecentlyClosedTabsSnapshot }
  const deps: NativeRecentlyClosedDependencies = {
    policy: () => ({ profileId: state.profileId, persistent: state.persistent, isTabExcluded: id => state.excluded.has(id) }),
    authorization: () => () => state.authorized,
    window: {
      getBrowserTab: id => id === 7 ? { url: 'https://closed.test/two' } : null,
      getBrowserTabModelSnapshot: () => ({ revision: 1, layoutRevision: 1, ids: [7], activeTabId: 7,
        states: [{ id: 7, url: 'https://closed.test/two' }], groups: [], layout: { slots: [], activeSlotId: null, focusedCellId: null } }),
      requestCloseBrowserTabSession: async (_id, _prompt, authorize, capture = true) => {
        state.captures.push(capture)
        return authorize() ? accepted : { closed: false }
      },
      requestCloseBrowserTabsSession: async (ids, _options, _prompt, authorize) => ({
        acceptedRevision: 2, acceptedLayoutRevision: 2, ids: [], activeTabId: null,
        closedTabIds: ids.filter(id => authorize(id)), blockedTabIds: [],
        results: Object.fromEntries(ids.map(id => [id, { closed: true }])),
        receipts: ids.map(tabId => ({ ...accepted, tabId })),
      }),
      restoreBrowserTabSession: async (value, _options, authorize) => {
        if (!authorize()) throw Error('not authorized')
        state.restored.push(value)
        return { restoredIds: [70], restoredIdsByTabIndex: [70], diagnostics: { skippedTabCount: 0, skippedGroupCount: 0 } }
      },
    },
    store: profileId => {
      assert.equal(profileId, state.profileId)
      return { list: () => state.snapshot, record: entry => { state.snapshot.tabs.unshift(entry) },
        remove: entry => { state.snapshot.tabs = state.snapshot.tabs.filter(value => value.id !== entry.id) } }
    },
    restoreOptions: () => ({ preloadPath: '/trusted/preload', allowPopups: true }),
    confirmBeforeUnload: async () => true, restoreWindow: () => true,
    changed: () => { state.changed++ }, report: error => state.errors.push(error),
  }
  return { state, deps, service: new NativeRecentlyClosedService(deps) }
}

function groupedFixture() {
  const f = fixture()
  const group = { id: 'group-9', nativeGroupId: 9, title: 'Native research', color: 'blue', collapsed: true,
    metadataJSON: '{"radius":{"group":{"id":"research"}},"opaque":{"kept":true}}', tabIds: ['tab-7', 'tab-8'] }
  const tabs = [7, 8].map(id => ({ ...JSON.parse(json).window.tabs[0], id: `tab-${id}`, browserTabId: id,
    groupId: group.id, restoreTabIndex: id - 6 }))
  const groupJSON = JSON.stringify({ schemaVersion: 1, window: { tabs, groups: [group], activeTabId: 'tab-8' } })
  const receipts = tabs.slice().reverse().map(tab => ({ ...accepted, tabId: tab.browserTabId,
    sessionJSON: JSON.stringify({ schemaVersion: 1, window: { tabs: [tab], groups: [{ ...group, tabIds: [tab.id] }], activeTabId: tab.id } }) }))
  f.deps.window.getBrowserTab = () => ({ url: 'https://closed.test/two' })
  f.deps.window.requestCloseBrowserTabsSession = async (ids, options, _prompt, authorize) => {
    assert.equal(options.closeGroupId, 9)
    assert.deepEqual(options.expectedGroupMetadata, { 9: group.metadataJSON })
    assert.equal(authorize(0), true)
    return { acceptedRevision: 4, acceptedLayoutRevision: 4, ids: [], activeTabId: null,
      closedTabIds: [...ids], blockedTabIds: [], results: Object.fromEntries(ids.map(id => [id, { closed: true }])),
      receipts, groupSessionJSON: groupJSON, groupRemoved: true }
  }
  f.deps.store = () => ({ list: () => f.state.snapshot,
    record: entry => { f.state.snapshot.tabs.unshift(entry) },
    recordGroup: entry => { f.state.snapshot.tabGroups.unshift(entry) },
    remove: entry => { f.state.snapshot.tabGroups = f.state.snapshot.tabGroups.filter(value => value.id !== entry.id) } })
  const close = () => f.service.closeTabs([8, 7], () => f.state.authorized, undefined, '9', undefined, { 9: group.metadataJSON }, 9)
  return { ...f, close, groupJSON, receipts }
}

test('group deletion stores one opaque native capture, restores it once, and never sends history to UI', async () => {
  const f = groupedFixture(), result = await f.close()
  assert.equal(result.groupRemoved, true)
  assert.equal('groupSessionJSON' in result, false)
  assert.equal('receipts' in result, false)
  assert.equal(f.state.snapshot.tabs.length, 0)
  const saved = f.state.snapshot.tabGroups[0]
  assert.equal(saved.groupId, 'research')
  assert.equal(saved.nativeSessionJSON, f.groupJSON)
  assert.deepEqual(saved.tabs.map(tab => tab.tabIndex), [1, 2])
  assert.equal(saved.tabs[0].nativeSessionJSON, undefined)
  assert.equal((await f.service.execute('restore', undefined) as { restored: boolean }).restored, true)
  assert.deepEqual(f.state.restored, [f.groupJSON])
  assert.deepEqual(f.state.snapshot.tabGroups, [])
  assert.deepEqual(f.state.errors, [])
})

test('partial group closure and concurrent additions retain individual native undo entries', async () => {
  for (const partial of [true, false]) {
    const f = groupedFixture(), close = f.deps.window.requestCloseBrowserTabsSession
    f.deps.window.requestCloseBrowserTabsSession = async (...args) => ({ ...await close(...args), groupRemoved: false, groupSessionJSON: undefined,
      ...(partial ? { closedTabIds: [8], blockedTabIds: [7], receipts: [f.receipts[0]] } : {}) })
    await f.close()
    assert.equal(f.state.snapshot.tabGroups.length, 0)
    assert.equal(f.state.snapshot.tabs.length, partial ? 1 : 2)
    assert.ok(f.state.snapshot.tabs.every(tab => tab.nativeSessionJSON))
    assert.deepEqual(f.state.errors, [])
  }
})

test('a partial group close records its accepted prefix in one awaited worker batch', async () => {
  const f = groupedFixture(), close = f.deps.window.requestCloseBrowserTabsSession
  f.deps.window.requestCloseBrowserTabsSession = async (...args) => ({
    ...await close(...args), groupRemoved: false, groupSessionJSON: undefined,
  })
  let finish!: () => void, batches = 0
  f.deps.store = () => ({
    record() { assert.fail('must not perform N separate ledger rewrites') },
    async recordBatch(entries) {
      batches++
      assert.equal(entries.length, 2)
      await new Promise<void>(resolve => { finish = resolve })
    },
    remove() {},
  })
  const pending = f.close()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(batches, 1)
  assert.equal(f.state.changed, 0)
  finish()
  assert.equal((await pending).groupRemoved, false)
  assert.equal(f.state.changed, 1)
})

test('grouped undo cannot include private/excluded tabs or survive revoked authorization', async () => {
  for (const policy of ['private', 'excluded', 'revoked'] as const) {
    const f = groupedFixture()
    if (policy === 'private') f.state.persistent = false
    if (policy === 'excluded') f.state.excluded.add(7)
    if (policy === 'revoked') {
      const close = f.deps.window.requestCloseBrowserTabsSession
      f.deps.window.requestCloseBrowserTabsSession = async (...args) => {
        const result = await close(...args); f.state.authorized = false; return result
      }
    }
    await f.close()
    assert.equal(f.state.snapshot.tabGroups.length, 0)
    assert.equal(f.state.snapshot.tabs.length, policy === 'excluded' ? 1 : 0)
  }
})

test('group deletion preserves protected managed groups before any native mutation', async () => {
  const f = groupedFixture()
  f.deps.window.requestCloseBrowserTabsSession = async () => { throw Error('must not mutate') }
  await assert.rejects(f.service.closeTabs([8, 7], () => true, undefined, '9', undefined,
    { 9: '{"radius":{"group":{"managed":true}}}' }, 9), /Managed groups/)
  assert.deepEqual(f.state.snapshot.tabGroups, [])
})

test('a group ledger failure never also records individual tabs and duplicates undo', async () => {
  const f = groupedFixture(), store = f.deps.store
  f.deps.store = profile => ({ ...store(profile), recordGroup: entry => {
    f.state.snapshot.tabGroups.push(entry); throw Error('uncertain readback')
  } })
  assert.equal((await f.close()).groupRemoved, true)
  assert.equal(f.state.snapshot.tabGroups.length, 1)
  assert.equal(f.state.snapshot.tabs.length, 0)
  assert.equal(f.state.errors.length, 1)
})

test('page closes use the native authorization fence but never capture or persist undo', async () => {
  const { state, service, deps } = fixture()
  deps.window.getBrowserTab = () => { throw Error('Page close needs no history lookup') }
  assert.equal((await service.close(7, () => true, false)).closed, true)
  assert.deepEqual(state.captures, [false])
  assert.deepEqual(state.snapshot.tabs, [])
  assert.equal(state.changed, 0)
  await assert.rejects(service.close(7, () => false, false), /not authorized/)
  assert.deepEqual(state.captures, [false])
})

test('records only native accepted-close data and restores/consumes it without a UI', async () => {
  const { state, service, deps } = fixture()
  deps.window.getBrowserTabModelSnapshot = () => { throw Error('Native close/undo must not rescan the full window') }
  assert.deepEqual(await service.close(7, () => true), { closed: true })
  assert.equal(state.snapshot.tabs.length, 1)
  const entry = state.snapshot.tabs[0]
  assert.equal(entry.nativeSessionJSON, json)
  assert.equal(entry.tabIndex, 2)
  assert.equal(entry.closedAt, 12345)
  assert.equal(entry.navigationHistory?.entries.length, 2)
  assert.deepEqual(await service.execute('restore', undefined), { restored: true, entryId: entry.id })
  assert.deepEqual(state.restored, [json])
  assert.equal(state.snapshot.tabs.length, 0)
  assert.equal(state.changed, 2)
})

test('undo capture preserves opaque native group metadata fences through close dispatch', async () => {
  const { service, deps } = fixture()
  const expectedGroupMetadata = { '7': '{"opaque":"verbatim"}' }
  const batch = deps.window.requestCloseBrowserTabsSession
  deps.window.requestCloseBrowserTabsSession = async (...args) => {
    assert.deepEqual(args[1].expectedGroupMetadata, expectedGroupMetadata)
    return batch(...args)
  }
  await service.closeTabs([7], () => true, undefined, '9007199254740993', undefined, expectedGroupMetadata)
})

test('native undo policy forwards the single-cell layout fence without translating its uint64 value', async () => {
  const { service, deps } = fixture()
  const batch = deps.window.requestCloseBrowserTabsSession
  deps.window.requestCloseBrowserTabsSession = async (...args) => {
    assert.equal(args[1].expectedModelRevision, '9007199254740993')
    assert.equal(args[1].expectedLayoutRevision, '9007199254740995')
    return batch(...args)
  }
  const result = await service.closeTabs([7], () => true, undefined, '9007199254740993', '9007199254740995')
  assert.deepEqual(result.closedTabIds, [7])
  assert.equal('receipts' in result, false)
})

test('one native batch records only the accepted prefix and never forwards raw undo history', async () => {
  const { state, service, deps } = fixture()
  let calls = 0
  deps.window.requestCloseBrowserTabSession = async () => { throw Error('must not loop over single close') }
  deps.window.requestCloseBrowserTabsSession = async (ids, options, prompt, authorize) => {
    calls++
    assert.deepEqual(ids, [7, 8])
    assert.deepEqual(options, { expectedRevision: 12, expectedModelRevision: '9007199254740993', captureTabIds: [7] })
    assert.equal(authorize(7), true)
    assert.equal(authorize(999), false)
    assert.equal(await new Promise(resolve => prompt(7, false, resolve)), true)
    return { acceptedRevision: 13, acceptedLayoutRevision: 4, ids: [8], activeTabId: 8,
      closedTabIds: [7], blockedTabIds: [8], results: { 7: { closed: true }, 8: { closed: false, reason: 'beforeunload-cancelled' } },
      receipts: [{ ...accepted, tabId: 7 }] }
  }
  const result = await service.closeTabs([7, 8], () => true, 12, '9007199254740993')
  assert.equal(calls, 1)
  assert.equal(state.snapshot.tabs.length, 1)
  assert.equal(state.snapshot.tabs[0].nativeSessionJSON, json)
  assert.equal('receipts' in result, false)
  assert.equal(JSON.stringify(result).includes('navigationHistory'), false)
  assert.deepEqual(result.closedTabIds, [7])
  assert.deepEqual(result.blockedTabIds, [8])
})

for (const reason of ['private', 'excluded', 'revoked', 'profile-changed', 'duplicate-receipt'] as const) {
  test(`native batch respects per-target undo policy: ${reason}`, async () => {
    const { state, service, deps } = fixture()
    if (reason === 'private') state.persistent = false
    if (reason === 'excluded') state.excluded.add(7)
    if (reason === 'private' || reason === 'excluded') {
      deps.window.getBrowserTab = () => assert.fail('Excluded tabs need no undo capture lookup')
    }
    const original = deps.window.requestCloseBrowserTabsSession
    deps.window.requestCloseBrowserTabsSession = async (...args) => {
      assert.deepEqual(args[1].captureTabIds, reason === 'private' || reason === 'excluded' ? [] : [7])
      const result = await original(...args)
      if (reason === 'revoked') state.authorized = false
      if (reason === 'profile-changed') state.profileId += '-changed'
      if (reason === 'duplicate-receipt') result.receipts.push(result.receipts[0])
      return result
    }
    const result = await service.closeTabs([7], () => state.authorized)
    assert.deepEqual(result.closedTabIds, [7])
    assert.equal(state.snapshot.tabs.length, reason === 'duplicate-receipt' ? 1 : 0)
    assert.equal(state.errors.length, reason === 'duplicate-receipt' ? 1 : 0)
  })
}

for (const reason of ['cancelled', 'private', 'owned', 'disposed', 'revoked', 'ownership-changed', 'profile-changed', 'profile-removed']) {
  test(`does not record or leak excluded close: ${reason}`, async () => {
    const { deps, state, service } = fixture()
    if (reason === 'private') state.persistent = false
    if (reason === 'owned') state.excluded.add(7)
    const original = deps.window.requestCloseBrowserTabSession
    deps.window.requestCloseBrowserTabSession = async (...args) => {
      if (reason === 'cancelled') return { closed: false }
      if (reason === 'disposed') service.dispose()
      if (reason === 'revoked') state.authorized = false
      if (reason === 'ownership-changed') state.excluded.add(7)
      if (reason === 'profile-changed') state.profileId += '-changed'
      if (reason === 'profile-removed') deps.policy = () => { throw Error('Profile no longer exists') }
      return original(...args)
    }
    const result = await service.close(7, () => state.authorized)
    assert.equal(state.snapshot.tabs.length, 0)
    if (reason === 'private' || reason === 'owned') assert.deepEqual(state.captures, [false])
    else assert.equal(result.closed, false)
  })
}

test('a write failure reports loss of undo without pretending the committed close was cancelled', async () => {
  const { deps, state, service } = fixture()
  deps.store = () => { throw Error('disk failed') }
  assert.equal((await service.close(7, () => true)).closed, true)
  assert.equal(state.errors.length, 1)
  assert.equal(state.changed, 0)
})

test('unrelated ownership changes and borrowed-tab pruning do not discard a user undo record', async () => {
  const { deps, state, service } = fixture()
  const original = deps.window.requestCloseBrowserTabSession
  deps.window.requestCloseBrowserTabSession = async (...args) => {
    state.excluded.add(99) // Another agent changed; target remains a user/borrowed tab.
    const receipt = await original(...args)
    state.excluded.clear() // Native removal pruned unrelated/borrowed bookkeeping.
    return receipt
  }
  assert.equal((await service.close(7, () => true)).closed, true)
  assert.equal(state.snapshot.tabs.length, 1)
})

test('rejects mismatched captures and private native flags even under persistent application policy', async () => {
  for (const value of [{ ...accepted, flags: 1 }, { ...accepted, sessionJSON: json.replace('"browserTabId":7', '"browserTabId":8') }]) {
    const { deps, state, service } = fixture()
    deps.window.requestCloseBrowserTabSession = async () => value
    await service.close(7, () => true)
    assert.equal(state.snapshot.tabs.length, 0)
    assert.equal(state.errors.length, 1)
  }
})

test('fences confirmation replies and native worker completion against revoked authorization', async () => {
  const { deps, state, service } = fixture()
  deps.confirmBeforeUnload = async () => { state.authorized = false; return true }
  deps.window.requestCloseBrowserTabSession = async (_id, prompt) => new Promise(resolve => {
    prompt(false, accepted => resolve({ closed: accepted }))
  })
  assert.equal((await service.close(7, () => state.authorized)).closed, false)
  state.authorized = true
  state.snapshot.tabs.push({ id: 'revoked', closedAt: 1, url: 'https://closed.test', nativeSessionJSON: json })
  deps.window.restoreBrowserTabSession = async (_json, _options, authorized) => {
    state.authorized = false
    assert.equal(authorized(), false)
    throw Error('revoked')
  }
  await assert.rejects(service.execute('restore', undefined), /revoked/)
  assert.equal(state.snapshot.tabs.length, 1)
})

test('native precommit churn retries the same reserved undo payload without duplicating its commit', async () => {
  const { deps, state, service } = fixture()
  state.snapshot.tabs.push({ id: 'precommit', closedAt: 1, url: 'https://closed.test', nativeSessionJSON: json })
  const original = deps.window.restoreBrowserTabSession
  let attempts = 0
  deps.window.restoreBrowserTabSession = async (...args) => {
    assert.equal(args[0], json)
    if (++attempts < 3) throw Error('Native browser changed during restore')
    return original(...args)
  }
  assert.deepEqual(await service.execute('restore', undefined), { restored: true, entryId: 'precommit' })
  assert.equal(attempts, 3)
  assert.equal(state.restored.length, 1)
  assert.equal(state.snapshot.tabs.length, 0)
})

for (const failure of ['perpetual', 'revoked', 'other'] as const) {
  test(`native undo preparation retry fails closed for ${failure}`, async () => {
    const { deps, state, service } = fixture()
    state.snapshot.tabs.push({ id: 'precommit-' + failure, closedAt: 1, url: 'https://closed.test', nativeSessionJSON: json })
    let attempts = 0
    deps.window.restoreBrowserTabSession = async () => {
      attempts++
      if (failure === 'revoked') state.authorized = false
      throw Error(failure === 'other' ? 'Native restore failed' : 'Native browser changed during restore')
    }
    await assert.rejects(service.execute('restore', undefined))
    assert.equal(attempts, failure === 'perpetual' ? 5 : 1)
    assert.equal(state.restored.length, 0)
    assert.equal(state.snapshot.tabs.length, 1)
  })
}

test('reserves an entry across windows until native preparation finishes', async () => {
  const { deps, state, service } = fixture()
  state.snapshot.tabs.push({ id: 'shared', closedAt: 1, url: 'https://closed.test', nativeSessionJSON: json })
  let finish!: () => void
  const original = deps.window.restoreBrowserTabSession
  deps.window.restoreBrowserTabSession = async (...args) => { await new Promise<void>(resolve => { finish = resolve }); return original(...args) }
  const pending = service.execute('restore', undefined)
  await assert.rejects(new NativeRecentlyClosedService(deps).execute('restore', undefined), /already being restored/)
  finish()
  await pending
  assert.equal(state.restored.length, 1)
})

test('reserves the profile before asynchronous lookup and waits for durable consumption', async () => {
  const { deps, state, service } = fixture()
  const entry = { id: 'worker-entry', closedAt: 1, url: 'https://closed.test', nativeSessionJSON: json }
  let read!: () => void, consume!: () => void, reads = 0
  const consumed = new Promise<void>(resolve => { consume = resolve })
  deps.store = () => ({
    record() {},
    lookup: async () => {
      reads++
      await new Promise<void>(resolve => { read = resolve })
      return { type: 'tab', id: entry.id, closedAt: 1, entry }
    },
    remove: () => consumed,
  })
  const pending = service.execute('restore', { id: entry.id, type: 'tab' })
  await assert.rejects(new NativeRecentlyClosedService(deps).execute('restore', undefined), /already being restored/)
  assert.equal(reads, 1)
  read()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(state.restored.length, 1)
  assert.equal(state.changed, 0, 'Do not acknowledge restoration before the worker commits consumption')
  await assert.rejects(new NativeRecentlyClosedService(deps).execute('restore', undefined), /already being restored/)
  consume()
  assert.deepEqual(await pending, { restored: true, entryId: entry.id })
  assert.equal(state.changed, 1)
})

test('an asynchronous lookup cannot restore after authorization, profile, persistence or lifetime changes', async () => {
  for (const change of ['authorization', 'profile', 'private', 'dispose'] as const) {
    const { deps, state, service } = fixture()
    let read!: () => void
    deps.store = () => ({
      record() {}, remove() { assert.fail('must not consume a denied restore') },
      lookup: async () => {
        await new Promise<void>(resolve => { read = resolve })
        return { type: 'tab', id: 'fenced', closedAt: 1,
          entry: { id: 'fenced', closedAt: 1, url: 'https://closed.test', nativeSessionJSON: json } }
      },
    })
    const pending = service.execute('restore', undefined)
    if (change === 'authorization') state.authorized = false
    if (change === 'profile') state.profileId += '-replacement'
    if (change === 'private') state.persistent = false
    if (change === 'dispose') service.dispose()
    read()
    await assert.rejects(pending, /not authorized/)
    assert.equal(state.restored.length, 0)
  }
})

test('never blindly retries a partial commit or a committed restore whose ledger consumption failed', async () => {
  for (const partial of [false, true]) {
    const { deps, state, service } = fixture()
    state.snapshot.tabs.push({ id: 'not-consumed', closedAt: 1, url: 'https://closed.test', nativeSessionJSON: json })
    if (partial) deps.window.restoreBrowserTabSession = async () => ({ restoredIds: [70], restoredIdsByTabIndex: [70, 0], diagnostics: { skippedTabCount: 1, skippedGroupCount: 0 } })
    else deps.store = () => ({ list: () => state.snapshot, record() {}, remove() { throw Error('disk failed') } })
    await assert.rejects(service.execute('restore', undefined))
    await assert.rejects(new NativeRecentlyClosedService(deps).execute('restore', undefined), /automatic retry is unsafe/)
    assert.equal(state.snapshot.tabs.length, 1)
  }
})

test('converts a legacy entry without dropping history or original position', async () => {
  const { service, state } = fixture()
  state.snapshot.tabs.push({ id: 'legacy', closedAt: 1, url: 'https://closed.test', tabIndex: 4,
    navigationHistory: { entries: [{ url: 'https://closed.test/old' }, { url: 'https://closed.test' }], activeIndex: 1 } })
  await service.execute('restore', undefined)
  const value = JSON.parse(state.restored[0])
  assert.equal(value.window.tabs[0].restoreTabIndex, 4)
  assert.equal(value.window.tabs[0].navigationHistory.activeIndex, 1)
  assert.equal(value.window.version, undefined)
})

test('private undo and malformed targets never reach the ledger or native mutation', async () => {
  const { deps, service, state } = fixture()
  deps.store = () => { throw Error('must not read private history') }
  state.persistent = false
  assert.deepEqual(await service.execute('restore', undefined), { restored: false })
  state.persistent = true
  for (const value of [null, [], 'latest', {}, { id: 'a', profileId: 'other' }]) {
    await assert.rejects(service.execute('restore', value), /Invalid undo target/)
  }
})
