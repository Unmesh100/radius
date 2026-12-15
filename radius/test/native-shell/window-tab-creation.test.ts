import assert from 'node:assert/strict'
import test from 'node:test'
import { WindowTabCreationService, type WindowTabCreationPort, type CreatedTabFocus } from '../../src/main/browser-runtime/window-tab-creation'
import type { BrowserWindowModel } from '@inspector/browser-runtime'
import type { NativeSessionWindow } from '@inspector/browser-runtime/electron'
import { browserShellTabExtrasFromMetadata } from '@shared/tabs/tab-extras'
import { buildRadiusCoreTerminalPopoutPageUrl, buildRadiusCoreProjectGitDiffPageUrl } from '@shared/internal-pages/urls'

function fixture() {
  const model: BrowserWindowModel = { revision: 4, layoutRevision: 3, ids: [1], activeTabId: 1,
    states: [{ id: 1, url: 'https://source.test/' }], groups: [],
    layout: { slots: [{ id: 'one', root: { kind: 'leaf', id: 'one', tabId: 1 } }], activeSlotId: 'one', focusedCellId: 'one' } }
  const calls: Array<{ method: string; options: Record<string, unknown> }> = [], focused: Array<[number, CreatedTabFocus]> = []
  let allowed = true, profile = 'owned', closed = false
  const create = (method: string, options: Record<string, unknown>) => {
    calls.push({ method, options })
    model.ids.push(2); model.states.push({ id: 2, url: String(options.url), metadata: options.metadata })
    model.revision++; model.layoutRevision++
    if (options.active !== false) model.activeTabId = 2
    return { webContentsHandleId: 2, acceptedRevision: model.revision, acceptedLayoutRevision: model.layoutRevision }
  }
  const window = { isDestroyed: () => closed, getBrowserTabObservationToken: () => null, getBrowserTabModelSnapshot: () => model,
    getBrowserTab: (id: number) => model.ids.includes(id)
      ? { id, webContentsHandleId: id, focused: model.activeTabId === id } : null,
    applyBrowserTabModelTransaction() { throw Error('No repair') }, requestCloseBrowserTab() { throw Error('No fallback') },
    createBrowserTab: (options: Record<string, unknown>) => create('open', options),
    createPlacedBrowserTab: (options: Record<string, unknown>) => create('placed', options),
  } as unknown as NativeSessionWindow
  const port: WindowTabCreationPort = { window,
    policy: { newTabOptions: url => ({ url: url ?? 'radius://newtab', partition: 'owned-partition', preloadPath: '/owned',
      metadata: { radius: { surfaceInstance: 'fresh' } } }), confirmBeforeUnload: async () => false },
    authorize: () => () => allowed, profileId: () => profile, seed: () => null,
    focus: async (id, mode) => { focused.push([id, mode]) } }
  const service = new WindowTabCreationService(port)
  return { port, service, model, calls, focused, revoke: () => { allowed = false },
    profile: () => { profile = 'other' }, close: () => { closed = true } }
}

test('plain new-tab creation uses main defaults and requests the address surface after native acceptance', async () => {
  const f = fixture()
  assert.deepEqual(await f.service.execute('open', {}), { tabId: 2 })
  assert.equal(f.calls.length, 1)
  assert.equal(f.calls[0].method, 'open')
  assert.equal(f.calls[0].options.partition, 'owned-partition')
  assert.equal(f.calls[0].options.preloadPath, '/owned')
  assert.equal(browserShellTabExtrasFromMetadata(f.calls[0].options.metadata)?.profileId, 'owned')
  assert.deepEqual(f.focused, [[2, 'address']])
})

test('ordinary creation serializes one model at 1, 30, 40 and 70 tabs; focus reads only its native tab', async () => {
  for (const count of [1, 30, 40, 70]) {
    const f = fixture()
    for (let id = 3; id < count + 2; id++) {
      f.model.ids.push(id); f.model.states.push({ id, url: 'https://background.test/' })
    }
    let reads = 0
    f.port.window.getBrowserTabModelSnapshot = () => { reads++; return structuredClone(f.model) }
    await f.service.execute('open', {})
    assert.equal(reads, 1, `full snapshots at ${count} tabs`)
    assert.deepEqual(f.focused, [[2, 'address']])
  }
})

test('accepted native prewarm is never followed by cold creation, even when focus fails', async () => {
  const f = fixture()
  f.port.promoteWarm = () => { f.model.ids.push(42); f.model.activeTabId = 42; return 42 }
  f.port.focus = async () => { throw Error('Post-commit focus failed') }
  const result = await f.service.execute('open', {})
  assert.equal(result.tabId, 42)
  assert('focusWarning' in result)
  assert.equal(f.calls.length, 0)
})

test('cold creation remains exact-once when prewarm is unavailable; placed/background tabs never consume it', async () => {
  for (const input of [{}, { active: false }, { afterTabId: 1 }]) {
    const f = fixture(); let warm = 0
    f.port.promoteWarm = () => { warm++; return null }
    await f.service.execute('open', input)
    assert.equal(f.calls.length, 1)
    assert.equal(warm, Object.keys(input).length ? 0 : 1)
  }
})

test('after-tab creation resolves its live native anchor and supplies one current native fence', async () => {
  const f = fixture()
  f.model.revision = 9
  assert.deepEqual(await f.service.execute('open', { afterTabId: 1, focus: 'chat-composer' }), {
    tabId: 2, acceptedRevision: 10, acceptedLayoutRevision: 4,
  })
  assert.equal(f.calls.length, 1)
  assert.equal(f.calls[0].method, 'placed')
  assert.deepEqual(f.calls[0].options.placement, { afterTabId: 1 })
  assert.equal(f.calls[0].options.expectedRevision, 9)
  assert.deepEqual(f.focused, [[2, 'chat-composer']])
})

test('an explicit chat URL preserves composer intent instead of stealing focus into its page body', async () => {
  const f = fixture()
  await f.service.execute('open', { url: 'radius://chat/' })
  assert.deepEqual(f.focused, [[2, 'chat-composer']])
})

for (const active of [true, false]) test(`explicit address creation active=${active} preserves intended focus policy`, async () => {
  const f = fixture()
  await f.service.execute('open', { url: 'example.com', active })
  assert.equal(f.calls[0].options.url, 'https://example.com')
  assert.deepEqual(f.focused, active ? [[2, 'page']] : [])
  assert.equal(f.model.activeTabId, active ? 2 : 1)
})

test('invalid, stale and foreign requests cannot manufacture native options or mutate tabs', async () => {
  for (const argument of [null, [], { afterTabId: 99 }, { afterTabId: -1 }, { expectedRevision: 3 },
    { expectedRevision: '4' }, { active: 'true' }, { focus: {} }, { focus: 'unknown' }, { url: 12 },
    { partition: 'foreign' }, { preloadPath: '/evil' }, { metadata: {} }, { groupId: 'foreign' }, { layout: {} }]) {
    const f = fixture(), before = structuredClone(f.model)
    await assert.rejects(f.service.execute('open', argument))
    assert.deepEqual(f.model, before)
    assert.equal(f.calls.length, 0)
  }
})

test('native placed rejection or missing API never retries ordinary creation', async () => {
  for (const mode of ['rejected', 'missing']) {
    const f = fixture()
    let attempts = 0
    f.port.window.createPlacedBrowserTab = mode === 'missing' ? undefined : () => { attempts++; return null }
    await assert.rejects(f.service.execute('open', { afterTabId: 1 }))
    assert.equal(attempts, mode === 'missing' ? 0 : 1)
    assert.equal(f.calls.length, 0)
    assert.deepEqual(f.focused, [])
  }
})

test('authorization and lifecycle fence commands, while a post-commit focus failure retains the created identity', async () => {
  for (const change of ['revoke', 'close', 'dispose'] as const) {
    const f = fixture()
    if (change === 'dispose') f.service.dispose(); else f[change]()
    await assert.rejects(f.service.execute('open', {}))
    assert.equal(f.calls.length, 0)
  }
  const f = fixture()
  f.port.focus = async () => { throw Error('Address surface unavailable') }
  const accepted = await f.service.execute('open', {})
  assert.equal(accepted.tabId, 2)
  assert('focusWarning' in accepted)
  assert.match(accepted.focusWarning, /Address surface unavailable/)
  assert.equal(f.calls.length, 1)
})

test('a later selection or revoked profile suppresses only the post-commit focus', async () => {
  for (const change of ['selection', 'profile', 'revoke']) {
    const f = fixture(), create = f.port.window.createBrowserTab
    f.port.window.createBrowserTab = options => {
      const receipt = create(options)
      if (change === 'selection') f.model.activeTabId = 1
      else if (change === 'profile') f.profile()
      else f.revoke()
      return receipt
    }
    assert.equal((await f.service.execute('open', {})).tabId, 2)
    assert.deepEqual(f.focused, [])
    assert.equal(f.calls.length, 1)
  }
})

test('background project creation has main-resolved workspace scope and presentation at birth', async () => {
  const f = fixture()
  f.port.workspace = async request => ({ ...request, kind: 'worktree', workspaceId: 'durable', label: 'Durable', worktreeStatus: 'ready' })
  await f.service.execute('open', { active: false, workspace: { rootPath: '/repo', label: 'Stale', worktreeStatus: 'failed' } })
  const extras = browserShellTabExtrasFromMetadata(f.calls[0].options.metadata)
  assert.equal(extras?.projectPath, '/repo')
  assert.equal(extras?.persistenceRootPath, '/repo')
  assert.equal(extras?.profileId, 'owned')
  assert.equal(extras?.workspaceKind, 'worktree')
  assert.equal(extras?.workspaceId, 'durable')
  assert.equal(extras?.projectLabel, 'Durable')
  assert.equal(extras?.worktreeStatus, 'ready')
  assert.equal(new URL(String(f.calls[0].options.url)).searchParams.get('projectLabel'), 'Durable')
  assert.equal(f.model.activeTabId, 1)
  assert.deepEqual(f.focused, [])
  assert.equal(f.calls.length, 1)
})

test('workspace resolution cannot outlive authorization, profile, lifecycle, target or an explicit revision', async () => {
  for (const change of ['revoke', 'profile', 'close', 'dispose', 'anchor', 'revision', 'root', 'deleting']) {
    const f = fixture()
    f.port.workspace = async request => {
      if (change === 'revoke') f.revoke()
      if (change === 'profile') f.profile()
      if (change === 'close') f.close()
      if (change === 'dispose') f.service.dispose()
      if (change === 'anchor') f.model.states[0].url = 'https://changed.test/'
      if (change === 'revision') f.model.revision++
      return { ...request, ...(change === 'root' ? { rootPath: '/other' } : {}),
        ...(change === 'deleting' ? { worktreeStatus: 'deleting' as const } : {}) }
    }
    await assert.rejects(f.service.execute('open', { afterTabId: 1, expectedRevision: 4,
      workspace: { rootPath: '/repo', label: 'Repo' } }), Error, change)
    assert.equal(f.calls.length, 0, change)
  }
})

test('stale or foreign creation cannot even start workspace resolution', async () => {
  for (const argument of [{ expectedRevision: 3 }, { afterTabId: 99 }]) {
    const f = fixture(); let lookups = 0
    f.port.workspace = async request => { lookups++; return request }
    await assert.rejects(f.service.execute('open', { ...argument, workspace: { rootPath: '/repo', label: 'Repo' } }))
    assert.equal(lookups, 0)
  }
})

test('draft extras cannot forge profile, workspace or source conversation metadata', async () => {
  for (const tabExtras of [{ profileId: 'foreign' }, { projectPath: '/unresolved' },
    { activeConversationId: 'source' }, { partition: 'foreign' }, { startChatRuntime: 'malformed' }, []]) {
    const f = fixture()
    await assert.rejects(f.service.execute('open', { tabExtras }))
    assert.equal(f.calls.length, 0)
  }
})

test('terminal and diff automation destinations resolve explicit workspace scope in main before creation', async () => {
  for (const url of [buildRadiusCoreTerminalPopoutPageUrl({ projectPath: '/repo', scopeId: 'automation', conversationId: 'automation', terminalInstanceId: 'source-instance' }),
    buildRadiusCoreProjectGitDiffPageUrl({ projectPath: '/repo' })]) {
    const f = fixture(), requests: unknown[] = []
    f.port.workspace = async request => { requests.push(request); return { ...request, kind: 'project', label: 'Repo' } }
    await f.service.execute('open', { url, active: false })
    assert.deepEqual(requests, [{ rootPath: '/repo', label: '', kind: undefined }])
    assert.equal(browserShellTabExtrasFromMetadata(f.calls[0].options.metadata)?.projectPath, '/repo')
    await assert.rejects(f.service.execute('open', { url, workspace: { rootPath: '/other', label: 'Other' } }), /destination workspace/)
    assert.equal(f.calls.length, 1)
  }
})
