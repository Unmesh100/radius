import assert from 'node:assert/strict'
import test from 'node:test'
import { electronWindowDriver, type NativeSessionWindow } from '@inspector/browser-runtime/electron'
import type { BrowserWindowCommand } from '@inspector/browser-runtime'

function fixture() {
  const calls: unknown[][] = []
  let destroyed = false
  let collapsed = false
  let loading = false
  const window = {
    isDestroyed: () => destroyed,
    getBrowserTabObservationToken: () => null,
    getBrowserTabModelSnapshot: () => { throw Error('No full-window reads on a target command') },
    getBrowserTab(id: number) { calls.push(['lookup', id]); return id === 42 ? { id, webContentsHandleId: id, loading } : null },
    getBrowserTabGroups() { calls.push(['groups']); return [{ id: 7, collapsed }] },
    updateBrowserTabGroup(id: number, options: { collapsed: boolean }): { id: number; collapsed: boolean } | null {
      calls.push(['update-group', id, options]); collapsed = options.collapsed; return { id, collapsed }
    },
    materializeBrowserTab(id: number): { id: number; materialized: boolean } { calls.push(['materialize', id]); return { id, materialized: true } },
    createBrowserTab(options: unknown) { calls.push(['open', options]); return { webContentsHandleId: 43 } },
    duplicateBrowserTab(id: number, options: { active: boolean }): { id: number } | null { calls.push(['duplicate', id, options]); return { id: 43 } },
    setBrowserTabPinned(id: number, value: boolean): unknown { calls.push(['pin', id, value]); return { id } },
    setBrowserTabMuted(id: number, value: boolean): unknown { calls.push(['mute', id, value]); return { id } },
    setBrowserTabHighlighted(id: number) { calls.push(['activate', id]); return { focused: true } },
    focusBrowserTabViewport(id: number) { calls.push(['focus', id]); return true },
    navigateBrowserTab(id: number, url: string) { calls.push(['navigate', id, url]); return true },
    goBackBrowserTab(id: number) { calls.push(['back', id]) },
    goForwardBrowserTab(id: number) { calls.push(['forward', id]) },
    reloadBrowserTab(id: number, options?: { ignoreCache?: boolean }): unknown { calls.push(['reload', id, options]); return { id } },
    stopBrowserTab(id: number): unknown { calls.push(['stop', id]); return { id } },
    requestCloseBrowserTab: async (_id: number, prompt: (_reload: boolean, reply: (accepted: boolean) => void) => void) =>
      new Promise<boolean>(resolve => prompt(false, resolve)),
    applyBrowserTabModelTransaction: (plan: unknown): { success: boolean; error: string; revision: number; layoutRevision: number } => {
      calls.push(['transaction', plan]); return { success: true, error: '', revision: 9, layoutRevision: 8 }
    },
    on() {}, removeListener() {},
  } satisfies NativeSessionWindow
  const driver = electronWindowDriver(window, {
    newTabOptions: url => ({ url: url ?? 'about:blank', partition: 'application-owned' }),
    confirmBeforeUnload: async () => false,
  })
  return { calls, window, driver, destroy: () => { destroyed = true }, setLoading: (value: boolean) => { loading = value } }
}

test('observation tokens stay opaque and malformed tokens cannot suppress native reads', () => {
  const f = fixture()
  const window = f.window as NativeSessionWindow
  assert.equal(f.driver.observationToken?.(), undefined)
  window.getBrowserTabObservationToken = () => 'opaque-native-epoch'
  assert.equal(f.driver.observationToken?.(), 'opaque-native-epoch')
  window.getBrowserTabObservationToken = () => ''
  assert.throws(() => f.driver.observationToken?.(), /Invalid native tab observation token/)
  f.destroy()
  assert.throws(() => f.driver.observationToken?.(), /closed/)
})

test('address navigation resolves the active target on main and uses native replacement without replay', async () => {
  const f = fixture(), native: NativeSessionWindow = f.window, focus: unknown[] = []
  let selected = true
  native.getBrowserTabModelSnapshot = () => ({ activeTabId: 42 }) as ReturnType<NativeSessionWindow['getBrowserTabModelSnapshot']>
  native.getBrowserTab = id => id === 42 ? { id, webContentsHandleId: id, focused: selected } : null
  native.navigateBrowserTab = (...args) => { f.calls.push(['navigate', ...args]); return true }
  native.navigateBrowserTabWithOptions = native.navigateBrowserTab
  const driver = electronWindowDriver(native, { newTabOptions: () => ({}), confirmBeforeUnload: async () => false,
    requestFocus: (...args) => { focus.push(args) } })
  assert.deepEqual(await driver.execute({ type: 'navigate', url: 'https://example.test/replace', replaceCurrentEntry: true, focus: 'preserve' }),
    { tabId: 42, accepted: true })
  assert.deepEqual(f.calls, [['navigate', 42, 'https://example.test/replace', { replaceCurrentEntry: true }]])
  assert.deepEqual(focus, [[42, 'preserve']])
  selected = false
  native.getBrowserTabModelSnapshot = () => { throw Error('Explicit targets cannot serialize or select the window') }
  await driver.execute({ type: 'navigate', tabId: 42, url: 'https://example.test/background', focus: 'content' })
  assert.equal(focus.length, 1, 'background navigation cannot steal focus')
  native.navigateBrowserTabWithOptions = (...args) => { f.calls.push(['rejected', ...args]); return null }
  const count = f.calls.length
  await assert.rejects(driver.execute({ type: 'navigate', tabId: 42, url: 'https://example.test/', replaceCurrentEntry: true }), /rejected/)
  assert.equal(f.calls.length, count + 1)
  delete native.navigateBrowserTabWithOptions
  await assert.rejects(driver.execute({ type: 'navigate', tabId: 42, url: 'about:blank', replaceCurrentEntry: true }), /must provide.*navigateBrowserTabWithOptions/)
  assert.equal(f.calls.length, count + 1, 'an older fork cannot silently turn replace into push')
  native.getBrowserTabModelSnapshot = () => ({ activeTabId: null }) as ReturnType<NativeSessionWindow['getBrowserTabModelSnapshot']>
  assert.deepEqual(await driver.execute({ type: 'navigate', url: 'about:blank' }), { accepted: false, reason: 'empty-window' })
})

test('address navigation validates in-process requests before reading or mutating native state', async () => {
  const f = fixture()
  for (const extra of [{ tabId: 0 }, { tabId: 2 ** 32 + 42 }, { tabId: null }, { replaceCurrentEntry: 'true' },
    { replaceCurrentEntry: null }, { focus: 'renderer' }, { url: '' }, { url: 'a'.repeat(16385) }, { userGesture: true }]) {
    await assert.rejects(f.driver.execute({ type: 'navigate', url: 'about:blank', ...extra } as BrowserWindowCommand), /Invalid navigation/)
  }
  assert.deepEqual(f.calls, [])
})

test('explicit selection and navigation fences are checked on main before native mutation', async () => {
  const f = fixture(), native: NativeSessionWindow = f.window
  native.getBrowserTabModelSnapshot = () => ({ revision: 7 }) as ReturnType<NativeSessionWindow['getBrowserTabModelSnapshot']>
  native.selectBrowserTab = target => { f.calls.push(['select', target]); return { success: true, changed: true, activeTabId: 42, revision: 8, layoutRevision: 2 } }
  const intents: BrowserWindowCommand[] = [{ type: 'select', target: { kind: 'tab', tabId: 42 }, focus: 'preserve' },
    { type: 'navigate', tabId: 42, url: 'about:blank', focus: 'preserve' }]
  for (const command of intents) {
    for (const expectedRevision of [6, -1, 1.5, NaN]) {
      await assert.rejects(f.driver.execute({ ...command, expectedRevision } as BrowserWindowCommand))
    }
  }
  assert.deepEqual(f.calls, [])
  for (const command of intents) await f.driver.execute({ ...command, expectedRevision: 7 } as BrowserWindowCommand)
  assert.equal(f.calls.filter(call => call[0] === 'select').length, 1)
  assert.equal(f.calls.filter(call => call[0] === 'navigate').length, 1)
})

test('selection delegates slot and cell semantics to one native operation, preserving focus policy', async () => {
  const f = fixture(), native: NativeSessionWindow = f.window, notifications: unknown[][] = []
  native.selectBrowserTab = target => {
    f.calls.push(['select', target])
    return { success: true, changed: false, activeTabId: 42, revision: 9, layoutRevision: 8 }
  }
  const driver = electronWindowDriver(native, { newTabOptions: () => ({}), confirmBeforeUnload: async () => false,
    didActivate: (...args) => { notifications.push(args) } })
  for (const target of [{ kind: 'tab', tabId: 42, cellId: 'pane' }, { kind: 'next' },
    { kind: 'previous' }, { kind: 'last' }, { kind: 'index', index: 0 }] as const) {
    await driver.execute({ type: 'select', target })
    assert.deepEqual(f.calls.splice(0), [['select', target], ['focus', 42]])
  }
  assert.equal(notifications.length, 5, 'idempotent selection still restores requested input ownership')
  await driver.execute({ type: 'select', target: { kind: 'tab', tabId: 42 }, focus: 'preserve' })
  assert.deepEqual(f.calls.splice(0), [['select', { kind: 'tab', tabId: 42 }]])
  assert.equal(notifications.length, 5)
  await driver.execute({ type: 'select', target: { kind: 'last' }, focus: 'content' })
  assert.deepEqual(notifications.at(-1), [42, 'content'])
})

test('selection rejects absent APIs, native errors and invalid receipts without local activation or focus', async () => {
  const f = fixture(), native: NativeSessionWindow = f.window
  const command = { type: 'select', target: { kind: 'tab', tabId: 42 } } as const
  await assert.rejects(f.driver.execute(command), /must provide.*selectBrowserTab/)
  native.selectBrowserTab = () => ({ success: false, error: 'stale selection cell' })
  await assert.rejects(f.driver.execute(command), /stale selection cell/)
  for (const extra of [{ activeTabId: 43 }, { revision: -1 }, { changed: undefined }, { layoutRevision: 0.5 }]) {
    native.selectBrowserTab = () => ({ success: true, changed: true, activeTabId: 42, revision: 9, layoutRevision: 8, ...extra })
    await assert.rejects(f.driver.execute(command), /Invalid native selection receipt/)
  }
  assert.deepEqual(f.calls, [])
})

test('application viewport-ready focus is requested once and preserve cancels the previous request', async () => {
  const f = fixture(), native: NativeSessionWindow = f.window, requests: unknown[][] = []
  native.selectBrowserTab = () => ({ success: true, changed: true, activeTabId: 42, revision: 1, layoutRevision: 1 })
  const driver = electronWindowDriver(native, { newTabOptions: () => ({}), confirmBeforeUnload: async () => false,
    requestFocus: (...args) => { requests.push(args) }, didActivate: () => assert.fail('viewport owner completes focus') })
  for (const focus of ['default', 'content', 'preserve'] as const) {
    await driver.execute({ type: 'select', target: { kind: 'tab', tabId: 42 }, focus })
  }
  assert.deepEqual(requests, [[42, 'default'], [42, 'content'], [42, 'preserve']])
  assert.deepEqual(f.calls, [])
})

test('reload/stop chooses from current native loading, preserves bypass-cache and reports rejection', async () => {
  const f = fixture()
  assert.deepEqual(await f.driver.execute({ type: 'reload-or-stop', tabId: 42, ignoreCache: true }), { accepted: true, action: 'reload' })
  assert.deepEqual(f.calls, [['lookup', 42], ['reload', 42, { ignoreCache: true }]])
  f.setLoading(true)
  assert.deepEqual(await f.driver.execute({ type: 'reload-or-stop', tabId: 42, ignoreCache: true }), { accepted: true, action: 'stop' })
  assert.deepEqual(f.calls.at(-1), ['stop', 42])
  assert.deepEqual(await f.driver.execute({ type: 'reload', tabId: 42 }), { accepted: true, action: 'reload' })
  assert.deepEqual(f.calls.at(-1), ['reload', 42, { ignoreCache: false }])
  f.window.stopBrowserTab = () => null
  await assert.rejects(f.driver.execute({ type: 'reload-or-stop', tabId: 42 }), /rejected/)
  f.window.reloadBrowserTab = () => null
  await assert.rejects(f.driver.execute({ type: 'reload', tabId: 42 }), /rejected/)
  await assert.rejects(f.driver.execute({ type: 'reload-or-stop', tabId: 99 }), /not owned/)
  const native: NativeSessionWindow = f.window
  native.getBrowserTab = id => ({ id, webContentsHandleId: id })
  await assert.rejects(f.driver.execute({ type: 'reload-or-stop', tabId: 42 }), /loading state is unavailable/)
})

test('trusted split resize sends only captured layout fence without reading the whole window', async () => {
  const f = fixture()
  const command: BrowserWindowCommand = { type: 'transaction', plan: { operations: [{
    type: 'setSplitSizes', anchorWcId: 42, splitId: 'split', sizes: [0.6, 0.4], expectedLayoutRevision: 7,
  }] } }
  assert.deepEqual(await f.driver.execute(command), { success: true, error: '', revision: 9, layoutRevision: 8 })
  assert.deepEqual(f.calls, [['transaction', command.plan]])
  f.window.applyBrowserTabModelTransaction = () => ({ success: false, error: 'stale layout revision', revision: 9, layoutRevision: 8 })
  await assert.rejects(f.driver.execute(command), /stale layout/)
})

test('semantic split delegates to one native command and never repairs rejected state', async () => {
  const f = fixture(), native = f.window as NativeSessionWindow
  const command: BrowserWindowCommand = { type: 'split-command', command: { type: 'split', tabId: 42,
    targetTabId: 43, direction: 'down', expectedRevision: 7, expectedLayoutRevision: 5 } }
  await assert.rejects(f.driver.execute(command), /must provide/)
  native.applyBrowserTabSplitCommand = value => { f.calls.push(['split', value]); return { success: true, error: '', revision: 8, layoutRevision: 6 } }
  assert.deepEqual(await f.driver.execute(command), { success: true, error: '', revision: 8, layoutRevision: 6 })
  assert.deepEqual(f.calls, [['split', command.command]])
  native.applyBrowserTabSplitCommand = () => ({ success: false, error: 'stale split', revision: 8, layoutRevision: 6 })
  await assert.rejects(f.driver.execute(command), /stale split/)
  assert.equal(f.calls.length, 1)
})

test('semantic creation uses one native operation without reading or repairing the model', async () => {
  const f = fixture(), native = f.window as NativeSessionWindow
  native.createPlacedBrowserTab = options => {
    f.calls.push(['placed', options])
    return { webContentsHandleId: 43, acceptedRevision: 12, acceptedLayoutRevision: 18 }
  }
  for (const placement of [{ afterTabId: 42 }, { groupId: 7 }, { splitTabId: 42, direction: 'down' as const }]) {
    assert.deepEqual(await f.driver.execute({ type: 'open', url: 'https://example.test/', active: false,
      placement, expectedRevision: 11 }), { tabId: 43, acceptedRevision: 12, acceptedLayoutRevision: 18 })
    assert.deepEqual(f.calls.at(-1), ['placed', { url: 'https://example.test/', partition: 'application-owned',
      active: false, highlighted: false, placement, expectedRevision: 11 }])
  }
  assert.equal(f.calls.length, 3)
})

test('an older fork or rejected semantic create never falls back to ordinary tab creation', async () => {
  const f = fixture(), native = f.window as NativeSessionWindow
  const command = { type: 'open' as const, placement: { afterTabId: 42 }, expectedRevision: 9 }
  await assert.rejects(f.driver.execute(command), /createPlacedBrowserTab/)
  assert.deepEqual(f.calls, [])
  native.createPlacedBrowserTab = () => { throw Error('stale native revision') }
  await assert.rejects(f.driver.execute(command), /stale native revision/)
  assert.deepEqual(f.calls, [])
  native.createPlacedBrowserTab = () => null
  await assert.rejects(f.driver.execute(command), /rejected/)
})

test('group toggles use current native state and a single update without tab, layout or focus mutations', async () => {
  const f = fixture()
  const first = f.driver.execute({ type: 'toggle-group-collapsed', groupId: 7 })
  const second = f.driver.execute({ type: 'toggle-group-collapsed', groupId: 7 })
  assert.deepEqual(await first, { groupId: 7, collapsed: true })
  assert.deepEqual(await second, { groupId: 7, collapsed: false })
  assert.deepEqual(f.calls, [
    ['groups'], ['update-group', 7, { collapsed: true }],
    ['groups'], ['update-group', 7, { collapsed: false }],
  ])
})

test('missing or foreign groups and native rejection fail without a repair path', async () => {
  const f = fixture()
  await assert.rejects(f.driver.execute({ type: 'toggle-group-collapsed', groupId: 99 }), /not owned/)
  assert.deepEqual(f.calls, [['groups']])
  f.window.updateBrowserTabGroup = () => null
  await assert.rejects(f.driver.execute({ type: 'toggle-group-collapsed', groupId: 7 }), /rejected/)
  f.window.updateBrowserTabGroup = id => ({ id, collapsed: false })
  await assert.rejects(f.driver.execute({ type: 'toggle-group-collapsed', groupId: 7 }), /rejected/)
  for (const groupId of [0, -1, 0.5, NaN]) await assert.rejects(f.driver.execute({ type: 'toggle-group-collapsed', groupId }), /Invalid/)
  const driver = electronWindowDriver({ ...f.window, getBrowserTabGroups: undefined } as unknown as NativeSessionWindow,
    { newTabOptions: () => ({}), confirmBeforeUnload: async () => false })
  await assert.rejects(driver.execute({ type: 'toggle-group-collapsed', groupId: 7 }), /getBrowserTabGroups/)
})

for (const type of ['close-other', 'close-right'] as const) test(`generic driver resolves ${type} natively and dispatches one revision-fenced batch`, async () => {
  const f = fixture(), native = f.window as NativeSessionWindow
  native.getBrowserTabClosePlan = (id, mode) => {
    f.calls.push(['plan', id, mode]); return { tabIds: [8, 7], expectedModelRevision: '9007199254740993' }
  }
  native.requestCloseBrowserTabsSession = async (ids, options) => {
    f.calls.push(['batch', ids, options])
    return { ids: [42], activeTabId: 42, closedTabIds: [8, 7], blockedTabIds: [], results: {},
      acceptedRevision: 14, acceptedLayoutRevision: 0, receipts: ['private history'] }
  }
  const result = await f.driver.execute({ type, tabId: 42 })
  assert.deepEqual(f.calls, [['plan', 42, type === 'close-other' ? 'other' : 'right'],
    ['batch', [8, 7], { expectedModelRevision: '9007199254740993', captureTabIds: [] }]])
  assert.equal('receipts' in (result as object), false)
})

for (const type of ['close-outside-group', 'close-right-of-group', 'close-group'] as const) test(`${type} uses one native group plan and passes its exact fence to the batch`, async () => {
  const f = fixture(), native = f.window as NativeSessionWindow
  native.getBrowserTabGroupClosePlan = (id, mode) => {
    f.calls.push(['group-plan', id, mode]); return { tabIds: [8], expectedModelRevision: '9007199254740993', expectedGroupMetadata: { 7: '{}' } }
  }
  native.requestCloseBrowserTabsSession = async (ids, options) => {
    f.calls.push(['batch', ids, options])
    return { ids: [42], activeTabId: 42, closedTabIds: [8], blockedTabIds: [], results: {}, acceptedRevision: 14, acceptedLayoutRevision: 0 }
  }
  await f.driver.execute({ type, groupId: 7 })
  assert.deepEqual(f.calls, [['group-plan', 7, type === 'close-group' ? 'members' : type === 'close-outside-group' ? 'other' : 'right'],
    ['batch', [8], { expectedModelRevision: '9007199254740993', captureTabIds: [],
      ...(type === 'close-group' ? { closeGroupId: 7, expectedGroupMetadata: { 7: '{}' } } : {}) }]])
})

test('cell close plans retain exact model/layout fences and reject missing or mismatched cells', async () => {
  const f = fixture(), native = f.window as NativeSessionWindow
  const valid = { tabIds: [42], expectedModelRevision: '9007199254740993', expectedLayoutRevision: '9007199254740995' }
  let plan: typeof valid | null = valid
  native.getBrowserTabCellClosePlan = (id, cellId) => { f.calls.push(['cell-plan', id, cellId]); return plan }
  native.requestCloseBrowserTabsSession = async (ids, options) => {
    f.calls.push(['batch', ids, options])
    return { ids: [], activeTabId: null, closedTabIds: [42], blockedTabIds: [], results: {}, acceptedRevision: 3, acceptedLayoutRevision: 5 }
  }
  await f.driver.execute({ type: 'close-cell', tabId: 42, cellId: 'pane' })
  assert.deepEqual(f.calls, [['cell-plan', 42, 'pane'], ['batch', [42], {
    expectedModelRevision: valid.expectedModelRevision, expectedLayoutRevision: valid.expectedLayoutRevision, captureTabIds: [],
  }]])
  for (const invalid of [null, { ...valid, tabIds: [] }, { ...valid, tabIds: [7] }, { ...valid, expectedLayoutRevision: '-1' },
    { ...valid, expectedLayoutRevision: '18446744073709551616' }]) {
    plan = invalid
    await assert.rejects(f.driver.execute({ type: 'close-cell', tabId: 42, cellId: 'pane' }), /Invalid native.*close plan/)
  }
  assert.equal(f.calls.filter(call => call[0] === 'batch').length, 1)
})

test('target commands perform one native identity lookup, never a full-window read', async () => {
  const f = fixture()
  await f.driver.execute({ type: 'navigate', tabId: 42, url: 'https://example.test/' })
  for (const type of ['back', 'forward', 'reload', 'stop', 'activate'] as const) {
    await f.driver.execute({ type, tabId: 42 })
  }
  assert.equal(f.calls.filter(call => call[0] === 'lookup').length, 6)
  assert.deepEqual(f.calls[1], ['navigate', 42, 'https://example.test/'])
  assert.deepEqual(f.calls.at(-1), ['focus', 42])
})

test('active navigation resolves Chromium selection once without trusting a UI projection', async () => {
  const f = fixture(), native: NativeSessionWindow = f.window
  native.getBrowserTabModelSnapshot = () => {
    f.calls.push(['active-snapshot'])
    return { activeTabId: 42 } as ReturnType<NativeSessionWindow['getBrowserTabModelSnapshot']>
  }
  f.setLoading(true)
  assert.deepEqual(await f.driver.execute({ type: 'navigate-active', action: 'reload-or-stop', ignoreCache: true }), { accepted: true, action: 'stop' })
  assert.deepEqual(f.calls, [['active-snapshot'], ['lookup', 42], ['stop', 42]])
  native.getBrowserTabModelSnapshot = () => ({ activeTabId: null }) as ReturnType<NativeSessionWindow['getBrowserTabModelSnapshot']>
  assert.deepEqual(await f.driver.execute({ type: 'navigate-active', action: 'back' }), { accepted: false, reason: 'empty-window' })
  assert.equal(f.calls.length, 3)
})

test('active close reads the native target once and preserves native cancellation', async () => {
  const f = fixture()
  const native = f.window as NativeSessionWindow
  native.getBrowserTabModelSnapshot = () => {
    f.calls.push(['active-snapshot'])
    return { activeTabId: 42 } as ReturnType<NativeSessionWindow['getBrowserTabModelSnapshot']>
  }
  assert.deepEqual(await f.driver.execute({ type: 'close-active' }), { closed: false })
  assert.deepEqual(f.calls, [['active-snapshot'], ['lookup', 42]])
  native.getBrowserTabModelSnapshot = () => ({ activeTabId: null }) as ReturnType<NativeSessionWindow['getBrowserTabModelSnapshot']>
  assert.deepEqual(await f.driver.execute({ type: 'close-active' }), { closed: false })
  assert.equal(f.calls.length, 2)
  native.getBrowserTabModelSnapshot = () => ({ activeTabId: 99 }) as ReturnType<NativeSessionWindow['getBrowserTabModelSnapshot']>
  await assert.rejects(f.driver.execute({ type: 'close-active' }), /not owned/)
  native.getBrowserTabModelSnapshot = () => ({ activeTabId: -1 }) as ReturnType<NativeSessionWindow['getBrowserTabModelSnapshot']>
  await assert.rejects(f.driver.execute({ type: 'close-active' }), /Invalid native active/)
})

test('foreign tabs and destroyed windows are rejected before mutation', async () => {
  const f = fixture()
  await assert.rejects(f.driver.execute({ type: 'close', tabId: 99 }), /not owned/)
  assert.deepEqual(f.calls, [['lookup', 99]])
  f.destroy()
  await assert.rejects(f.driver.execute({ type: 'open' }), /closed/)
  assert.deepEqual(f.calls, [['lookup', 99]])
})

test('batch close is one native command and never exposes native undo payloads', async () => {
  const f = fixture()
  await assert.rejects(f.driver.execute({ type: 'close-tabs', tabIds: [42] }), /requestCloseBrowserTabsSession/)
  const native = f.window as NativeSessionWindow
  native.requestCloseBrowserTabsSession = async (ids, options, prompt, authorize) => {
    f.calls.push(['batch', ids, options])
    assert.equal(authorize(42), true)
    assert.equal(await new Promise(resolve => prompt(42, false, resolve)), false)
    return { acceptedRevision: 3, acceptedLayoutRevision: 2, ids: [42], activeTabId: 42,
      closedTabIds: [], blockedTabIds: [42], results: { 42: { closed: false } }, receipts: ['must stay native'] }
  }
  const result = await f.driver.execute({ type: 'close-tabs', tabIds: [42], expectedRevision: 2 })
  assert.equal('receipts' in (result as object), false)
  assert.deepEqual(f.calls, [['batch', [42], { expectedRevision: 2, captureTabIds: [] }]])
})

test('background materialization is a target-only native command, never activation or focus', async () => {
  const f = fixture()
  assert.deepEqual(await f.driver.execute({ type: 'materialize', tabId: 42 }), { tabId: 42, materialized: true })
  assert.deepEqual(f.calls, [['lookup', 42], ['materialize', 42]])
  await assert.rejects(f.driver.execute({ type: 'materialize', tabId: 99 }), /not owned/)
  f.window.materializeBrowserTab = id => ({ id, materialized: false })
  await assert.rejects(f.driver.execute({ type: 'materialize', tabId: 42 }), /rejected/)
})

test('application policy owns creation options and cancelled close stays cancelled', async () => {
  const f = fixture()
  assert.deepEqual(await f.driver.execute({ type: 'open' }), { tabId: 43 })
  assert.deepEqual(f.calls[0], ['open', { url: 'about:blank', partition: 'application-owned' }])
  assert.deepEqual(await f.driver.execute({ type: 'close', tabId: 42 }), { closed: false })
})

test('duplication is one native command with no full-window read or placement repair', async () => {
  const f = fixture()
  assert.deepEqual(await f.driver.execute({ type: 'duplicate', tabId: 42, active: false }), { tabId: 43 })
  assert.deepEqual(f.calls, [['lookup', 42], ['duplicate', 42, { active: false }]])
  await f.driver.execute({ type: 'duplicate', tabId: 42 })
  assert.deepEqual(f.calls.at(-1), ['duplicate', 42, { active: true }])
  await assert.rejects(f.driver.execute({ type: 'duplicate', tabId: 99 }), /not owned/)
  f.window.duplicateBrowserTab = () => null
  await assert.rejects(f.driver.execute({ type: 'duplicate', tabId: 42 }), /rejected/)
  assert.equal(f.calls.filter(call => call[0] === 'duplicate').length, 2)
})

test('missing native duplication fails explicitly without a URL-only fallback', async () => {
  const f = fixture()
  const driver = electronWindowDriver({ ...f.window, duplicateBrowserTab: undefined } as unknown as NativeSessionWindow,
    { newTabOptions: () => ({}), confirmBeforeUnload: async () => false })
  await assert.rejects(driver.execute({ type: 'duplicate', tabId: 42 }), /duplicateBrowserTab/)
  assert.deepEqual(f.calls, [['lookup', 42]])
})

test('pin and mute are target-only native mutations with explicit rejection', async () => {
  const f = fixture()
  await f.driver.execute({ type: 'set-pinned', tabId: 42, value: true })
  await f.driver.execute({ type: 'set-muted', tabId: 42, value: false })
  assert.deepEqual(f.calls, [['lookup', 42], ['pin', 42, true], ['lookup', 42], ['mute', 42, false]])
  await assert.rejects(f.driver.execute({ type: 'set-muted', tabId: 99, value: true }), /not owned/)
  f.window.setBrowserTabPinned = () => null
  await assert.rejects(f.driver.execute({ type: 'set-pinned', tabId: 42, value: true }), /rejected/)
  const driver = electronWindowDriver({ ...f.window, setBrowserTabMuted: undefined } as unknown as NativeSessionWindow,
    { newTabOptions: () => ({}), confirmBeforeUnload: async () => false })
  await assert.rejects(driver.execute({ type: 'set-muted', tabId: 42, value: true }), /setBrowserTabMuted/)
})

test('atomic plans and native rejections retain their native meaning', async () => {
  const f = fixture()
  const plan = { expectedRevision: 8, operations: [{ type: 'activateTab', wcId: 42 }] }
  assert.equal((await f.driver.execute({ type: 'transaction', plan }) as { revision: number }).revision, 9)
  assert.deepEqual(f.calls, [['transaction', plan]])
  f.window.applyBrowserTabModelTransaction = () => ({ success: false, error: 'stale revision', revision: 9, layoutRevision: 8 })
  await assert.rejects(f.driver.execute({ type: 'transaction', plan }), /stale revision/)
  f.window.navigateBrowserTab = () => false
  await assert.rejects(f.driver.execute({ type: 'navigate', tabId: 42, url: 'about:blank' }), /rejected/)
})

test('missing fork APIs fail explicitly instead of silently using a renderer', () => {
  const f = fixture()
  assert.throws(() => electronWindowDriver({ ...f.window, requestCloseBrowserTab: undefined } as unknown as NativeSessionWindow,
    { newTabOptions: () => ({}), confirmBeforeUnload: async () => false }), /requestCloseBrowserTab/)
})

test('an unavailable native materialization API fails without selecting the tab', async () => {
  const f = fixture()
  const driver = electronWindowDriver({ ...f.window, materializeBrowserTab: undefined } as unknown as NativeSessionWindow,
    { newTabOptions: () => ({}), confirmBeforeUnload: async () => false })
  await assert.rejects(driver.execute({ type: 'materialize', tabId: 42 }), /materializeBrowserTab/)
  assert.deepEqual(f.calls, [['lookup', 42]])
})
