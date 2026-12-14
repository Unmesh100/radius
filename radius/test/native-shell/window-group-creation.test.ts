import assert from 'node:assert/strict'
import test from 'node:test'
import { WindowGroupCreationService, type WindowGroupCreationPort } from '../../src/main/browser-runtime/window-group-creation'
import { nativeGroupProject } from '../../src/main/browser-runtime/tab-creation-policy'
import { browserShellTabExtrasFromMetadata } from '@shared/tabs/tab-extras'
import { projectIdForRootPath } from '@shared/workspaces/project-record'
import { readChatCreationSeed } from '@shared/chat/chat-creation-seed'
import type { BrowserWindowModel } from '@inspector/browser-runtime'
import type { NativeSessionWindow } from '@inspector/browser-runtime/electron'

function fixture() {
  const model: BrowserWindowModel = { revision: 3, layoutRevision: 2, activeTabId: null, ids: [], states: [],
    groups: [{ id: 7, title: 'Repo', collapsed: false, metadataJson: JSON.stringify({ opaque: 'kept', radius: { group: {
      id: 'repo', kind: 'project-chat', managed: true, projectId: projectIdForRootPath('/repo'), workspaceKind: 'project',
    } } }) }], layout: { slots: [], activeSlotId: null, focusedCellId: null } }
  const calls: Record<string, unknown>[] = [], focused: number[] = [], excluded = new Set<number>()
  let allowed = true, profile = 'profile', closed = false
  const window = { isDestroyed: () => closed, getBrowserTabObservationToken: () => null, getBrowserTabModelSnapshot: () => model,
    getBrowserTab: (id: number) => model.ids.includes(id) ? { id, focused: model.activeTabId === id } : null,
    applyBrowserTabModelTransaction() { throw Error('No renderer repair') }, requestCloseBrowserTab() { throw Error('No fallback') },
    createPlacedBrowserTab(options: Record<string, unknown>) {
      calls.push(options)
      model.ids.push(42)
      model.states.push({ id: 42, groupId: 7, url: String(options.url), metadata: options.metadata })
      if (options.active !== false) model.activeTabId = 42
      model.revision++; model.layoutRevision++
      return { webContentsHandleId: 42, acceptedRevision: model.revision, acceptedLayoutRevision: model.layoutRevision }
    },
  } as unknown as NativeSessionWindow
  const port: WindowGroupCreationPort = { window,
    policy: { newTabOptions: url => ({ url: url ?? 'radius://newtab', partition: 'owned', preloadPath: '/owned',
      metadata: { opaque: 'new-tab', radius: { surfaceInstance: 'new-surface' } } }), confirmBeforeUnload: async () => false },
    authorize: () => () => allowed, profileId: () => profile, seed: () => null, excludedTabIds: () => excluded,
    workspace: (group, current) => nativeGroupProject(current, group), focus: async id => { focused.push(id) } }
  const service = new WindowGroupCreationService(port)
  return { service, port, model, calls, focused, excluded,
    revoke: () => { allowed = false }, profile: () => { profile = 'other' }, close: () => { closed = true } }
}

test('empty native project group creates one final scoped tab without a renderer or anchor', async () => {
  const f = fixture(), original = structuredClone(f.model.groups)
  const result = await f.service.execute('open', { groupId: 'repo', tabExtras: { projectPath: '/repo',
    projectLabel: 'Repo', persistenceRootPath: '/repo', workspaceKind: 'project' } })
  assert.deepEqual(result, { tabId: 42, groupId: 'repo', acceptedRevision: 4, acceptedLayoutRevision: 3 })
  assert.equal(f.calls.length, 1)
  assert.deepEqual(f.calls[0].placement, { groupId: 7 })
  assert.equal(f.calls[0].expectedRevision, 3)
  assert.equal(f.calls[0].partition, 'owned')
  assert.equal(f.calls[0].preloadPath, '/owned')
  assert.equal(browserShellTabExtrasFromMetadata(f.calls[0].metadata)?.projectPath, '/repo')
  assert.equal(browserShellTabExtrasFromMetadata(f.calls[0].metadata)?.profileId, 'profile')
  assert.equal((f.calls[0].metadata as { radius: { surfaceInstance: string } }).radius.surfaceInstance, 'new-surface')
  assert.equal(readChatCreationSeed(String(f.calls[0].url))?.project?.label, 'Repo')
  assert.deepEqual(f.focused, [42])
  assert.deepEqual(f.model.groups, original)
})

test('inactive grouped creation preserves focus and normalizes explicit addresses', async () => {
  const f = fixture()
  await f.service.execute('open', { groupId: 'native-7', url: 'example.com', active: false })
  assert.equal(f.calls[0].url, 'https://example.com')
  assert.equal(f.calls[0].active, false)
  assert.deepEqual(f.focused, [])
  assert.equal(f.model.activeTabId, null)
})

for (const asynchronous of [false, true]) {
  test(`grouped creation shares its fenced snapshot with options and uses target-only focus (async=${asynchronous})`, async () => {
    for (const count of [1, 30, 40, 70]) {
      const f = fixture()
      for (let index = 0; index < count; index++) {
        f.model.ids.push(100 + index); f.model.states.push({ id: 100 + index, groupId: 7 })
      }
      let reads = 0
      const snapshots: BrowserWindowModel[] = []
      f.port.window.getBrowserTabModelSnapshot = () => {
        reads++; const snapshot = structuredClone(f.model); snapshots.push(snapshot); return snapshot
      }
      if (asynchronous) f.port.workspace = async (group, model) => nativeGroupProject(model, group)
      const options = f.port.policy.newTabOptions, used: (BrowserWindowModel | undefined)[] = []
      f.port.policy.newTabOptions = (url, placement, model) => { used.push(model); return options(url, placement, model) }
      await f.service.execute('open', { groupId: 'repo' })
      assert.equal(reads, asynchronous ? 2 : 1, `snapshot reads at ${count} tabs`)
      assert.equal(used.length, 2)
      assert(used.every(snapshot => snapshot === snapshots.at(-1)))
      assert.deepEqual(f.focused, [42])
    }
  })
}

test('group identity, profile/workspace overrides and arbitrary native arguments fail before creation', async () => {
  for (const argument of [null, [], { groupId: 'foreign' }, { groupId: 'repo', partition: 'foreign' },
    { groupId: 'repo', active: 'yes' }, { groupId: 'repo', expectedRevision: 2 },
    { groupId: 'repo', expectedRevision: 3.5 }, { groupId: 'repo', url: 1 },
    ...[{ projectPath: '/elsewhere' }, { profileId: 'other' }, { preloadPath: '/evil' },
      { activeConversationId: 'old-chat' }, { startChatRuntime: {} }].map(tabExtras => ({ groupId: 'repo', tabExtras }))]) {
    const f = fixture(), original = structuredClone(f.model)
    await assert.rejects(f.service.execute('open', argument))
    assert.equal(f.calls.length, 0)
    assert.deepEqual(f.model, original)
  }
})

for (const change of ['revoke', 'profile', 'close', 'dispose', 'group', 'workspace', 'protected', 'fence'] as const) {
  test(`pending workspace lookup cannot outlive ${change}`, async () => {
    const f = fixture()
    let release!: () => void
    const ready = new Promise<void>(resolve => { release = resolve })
    f.port.workspace = async () => { await ready; return undefined }
    const pending = f.service.execute('open', { groupId: 'repo', expectedRevision: 3 })
    if (change === 'dispose') f.service.dispose()
    else if (change === 'group') f.model.groups.length = 0
    else if (change === 'workspace') f.model.groups[0].title = 'Different workspace label'
    else if (change === 'protected') {
      f.model.ids.push(1); f.model.states.push({ id: 1, groupId: 7 }); f.excluded.add(1)
    } else if (change === 'fence') f.model.revision++
    else f[change]()
    release()
    await assert.rejects(pending)
    assert.equal(f.calls.length, 0)
  })
}

test('trusted worktree identity may enrich scope, but caller hints cannot invent it', async () => {
  const f = fixture()
  f.port.workspace = async () => ({ projectPath: '/repo', projectLabel: 'Repo', persistenceRootPath: '/repo',
    workspaceKind: 'worktree', workspaceId: 'owned-worktree', sourceProjectPath: '/source', worktreeStatus: 'ready' })
  const request = { groupId: 'repo', tabExtras: { workspaceId: 'owned-worktree', sourceProjectPath: '/source' } }
  await f.service.execute('open', request)
  assert.equal(browserShellTabExtrasFromMetadata(f.calls[0].metadata)?.workspaceId, 'owned-worktree')
  const rejected = fixture()
  await assert.rejects(rejected.service.execute('open', request), /workspace context/)
  assert.equal(rejected.calls.length, 0)
})

test('protected, unreadable and deleting workspaces cannot acquire a new tab', async () => {
  for (const mode of ['agent', 'managed', 'malformed', 'deleting', 'foreign-workspace']) {
    const f = fixture()
    if (mode === 'agent' || mode === 'managed') f.model.groups[0].metadataJson = JSON.stringify({ radius: { group: {
      id: 'repo', kind: mode === 'agent' ? 'agent' : 'user', managed: mode === 'managed',
    } } })
    if (mode === 'malformed') f.model.groups[0].metadataJson = '{invalid'
    if (mode === 'deleting' || mode === 'foreign-workspace') f.port.workspace = async () => ({
      projectPath: mode === 'deleting' ? '/repo' : '/foreign', worktreeStatus: 'deleting',
    })
    await assert.rejects(f.service.execute('open', { groupId: 'repo' }))
    assert.equal(f.calls.length, 0)
  }
})

test('later native selection or revoked authorization suppresses only the post-commit focus', async () => {
  for (const mode of ['selection', 'authorization']) {
    const f = fixture(), create = f.port.window.createPlacedBrowserTab!
    f.port.window.createPlacedBrowserTab = options => {
      const receipt = create(options)
      if (mode === 'selection') f.model.activeTabId = null
      else f.revoke()
      return receipt
    }
    assert.equal((await f.service.execute('open', { groupId: 'repo' })).tabId, 42)
    assert.equal(f.calls.length, 1)
    assert.deepEqual(f.focused, [])
  }
})

test('native rejection is not replayed and post-commit focus failure retains accepted identity', async () => {
  const f = fixture()
  let attempts = 0
  f.port.window.createPlacedBrowserTab = () => { attempts++; throw Error('Native rejection') }
  await assert.rejects(f.service.execute('open', { groupId: 'repo' }), /Native rejection/)
  assert.equal(attempts, 1)
  const accepted = fixture()
  accepted.port.focus = async () => { throw Error('Focus unavailable') }
  const result = await accepted.service.execute('open', { groupId: 'repo' })
  assert.equal(result.tabId, 42)
  assert('focusWarning' in result)
  assert.match(result.focusWarning, /Focus unavailable/)
  assert.equal(accepted.calls.length, 1)
})
