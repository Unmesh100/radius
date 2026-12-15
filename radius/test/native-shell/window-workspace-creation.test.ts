import assert from 'node:assert/strict'
import test from 'node:test'
import { WindowWorkspaceCreationService, type WindowWorkspaceCreationPort } from '../../src/main/browser-runtime/window-workspace-creation'
import type { BrowserWindowModel } from '@inspector/browser-runtime'
import type { NativeSessionWindow } from '@inspector/browser-runtime/electron'
import { browserShellTabExtrasFromMetadata } from '@shared/tabs/tab-extras'
import { projectIdForRootPath } from '@shared/workspaces/project-record'
import { readChatCreationSeed } from '@shared/chat/chat-creation-seed'
import { resolveWindowWorkspace } from '../../src/main/browser-runtime/window-workspace-policy'

function fixture() {
  const model: BrowserWindowModel = { revision: 3, layoutRevision: 2, activeTabId: null, ids: [], states: [],
    groups: [], layout: { slots: [], activeSlotId: null, focusedCellId: null } }
  const calls: Record<string, unknown>[] = [], focused: number[] = [], records: unknown[] = [], excluded = new Set<number>()
  let allowed = true, profile = 'profile', closed = false
  const window = { isDestroyed: () => closed, getBrowserTabObservationToken: () => null, getBrowserTabModelSnapshot: () => model,
    applyBrowserTabModelTransaction() { throw Error('No repair') },
    createPlacedBrowserTab(options: Record<string, unknown>) {
      calls.push(options)
      model.ids.push(42)
      model.states.push({ id: 42, url: String(options.url), metadata: options.metadata })
      if (options.active !== false) model.activeTabId = 42
      return { webContentsHandleId: 42, acceptedRevision: ++model.revision, acceptedLayoutRevision: ++model.layoutRevision }
    },
  } as unknown as NativeSessionWindow
  const port: WindowWorkspaceCreationPort = { window,
    policy: { newTabOptions: url => ({ url, partition: 'owned', preloadPath: '/owned', metadata: { opaque: true } }),
      confirmBeforeUnload: async () => false },
    authorize: () => () => allowed, profileId: () => profile, seed: () => null, excludedTabIds: () => excluded,
    workspace: async workspace => workspace, focus: async id => { focused.push(id) }, record: value => { records.push(value) } }
  return { service: new WindowWorkspaceCreationService(port), port, model, calls, focused, records, excluded,
    revoke: () => { allowed = false }, profile: () => { profile = 'other' }, close: () => { closed = true } }
}
const workspace = { rootPath: '/repo', label: 'Repo', kind: 'project' as const }
test('ordinary project record IDs are not durable worktree IDs', async () => {
  const f = fixture()
  f.port.workspace = request => resolveWindowWorkspace(request, {
    recent: () => [], worktrees: () => [], isDirectory: async () => true,
  })
  const receipt = await f.service.execute('open', { workspace: { ...workspace, id: '/repo' } })
  assert.equal(receipt.workspace.kind, 'project')
  assert.equal(receipt.workspace.workspaceId, undefined)
  assert.equal(f.calls.length, 1)
})
function addGroup(model: BrowserWindowModel, id: number, path: string, pinned = true) {
  model.groups.push({ id, title: path, collapsed: false, index: model.ids.length, metadataJson: JSON.stringify({
    opaque: 'keep', electronPersistentTabGroupPlacement: { sectionRank: 0, sectionOrder: model.groups.length },
    radius: { group: { id: `group-${id}`, kind: 'project-chat', pinned, projectId: projectIdForRootPath(path) } },
  }) })
  model.ids.push(id)
  model.states.push({ id, groupId: id })
}

for (const active of [false, true]) test(`one atomic workspace creation without a host or anchor (active=${active})`, async () => {
  const f = fixture()
  const receipt = await f.service.execute('open', { workspace, active })
  assert.equal(f.calls.length, 1)
  const call = f.calls[0], placement = call.placement as { newGroup: { title: string; index: number; metadata: unknown } }
  assert.equal(call.partition, 'owned')
  assert.equal(call.preloadPath, '/owned')
  assert.equal(call.expectedRevision, 3)
  assert.equal(call.active, active)
  assert.equal(placement.newGroup.title, 'Repo')
  assert.equal(placement.newGroup.index, 0)
  assert.equal(browserShellTabExtrasFromMetadata(call.metadata)?.projectPath, '/repo')
  assert.equal(browserShellTabExtrasFromMetadata(call.metadata)?.profileId, 'profile')
  assert.equal((call.metadata as { opaque: boolean }).opaque, true)
  assert.equal(readChatCreationSeed(String(call.url))?.project?.label, 'Repo')
  assert.equal(receipt.tabId, 42)
  assert.equal(receipt.acceptedRevision, 4)
  assert.deepEqual(f.focused, active ? [42] : [])
  assert.equal(f.records.length, 1)
})

test('native peers determine placement and opaque peer metadata is updated atomically', async () => {
  const f = fixture()
  addGroup(f.model, 1, '/one'); addGroup(f.model, 2, '/two')
  await f.service.execute('open', { workspace, afterGroupIds: ['group-1'] })
  const target = (f.calls[0].placement as { newGroup: { index: number; peerMetadata: { groupId: number; metadata: Record<string, unknown> }[] } }).newGroup
  assert.equal(target.index, 1)
  assert.deepEqual(target.peerMetadata.map(peer => peer.groupId), [2])
  assert.equal(target.peerMetadata[0].metadata.opaque, 'keep')
  assert.deepEqual(target.peerMetadata[0].metadata.electronPersistentTabGroupPlacement, { sectionRank: 0, sectionOrder: 2 })
})

test('existing workspace uses its native group rather than making a second group', async () => {
  const f = fixture(); addGroup(f.model, 7, '/repo')
  const result = await f.service.execute('open', { workspace })
  assert.equal(result.groupId, 'group-7')
  assert.deepEqual(f.calls[0].placement, { groupId: 7 })
})

test('invalid requests, foreign peers and protected collections never create', async () => {
  for (const argument of [null, [], { workspace, active: 'yes' }, { workspace, metadata: {} },
    { workspace, expectedRevision: 2 }, { workspace, afterGroupIds: ['foreign'] }, { workspace, afterGroupIds: [1] },
    { workspace, afterGroupIds: ['group-1', 'group-1'] }, { workspace: { ...workspace, rootPath: 'relative' } }]) {
    const f = fixture()
    await assert.rejects(f.service.execute('open', argument))
    assert.equal(f.calls.length, 0)
  }
  for (const mode of ['protected', 'ambiguous', 'deleting']) {
    const f = fixture(); addGroup(f.model, 1, '/repo')
    if (mode === 'protected') f.excluded.add(1)
    if (mode === 'ambiguous') addGroup(f.model, 2, '/repo')
    if (mode === 'deleting') f.port.workspace = async value => ({ ...value, worktreeStatus: 'deleting' })
    await assert.rejects(f.service.execute('open', { workspace }))
    assert.equal(f.calls.length, 0)
  }
})

for (const change of ['revoke', 'profile', 'close', 'dispose', 'placement'] as const) {
  test(`workspace lookup cannot outlive ${change}`, async () => {
    const f = fixture()
    let release!: () => void
    const ready = new Promise<void>(resolve => { release = resolve })
    f.port.workspace = async value => { await ready; return value }
    const pending = f.service.execute('open', { workspace })
    if (change === 'dispose') f.service.dispose()
    else if (change === 'placement') addGroup(f.model, 1, '/peer')
    else f[change]()
    release(); await assert.rejects(pending)
    assert.equal(f.calls.length, 0)
  })
}

test('native rejection is not replayed; post-commit failures retain the accepted receipt', async () => {
  const f = fixture()
  let attempts = 0
  f.port.window.createPlacedBrowserTab = () => { attempts++; throw Error('Rejected') }
  await assert.rejects(f.service.execute('open', { workspace }), /Rejected/)
  assert.equal(attempts, 1)
  const accepted = fixture()
  accepted.port.record = () => { throw Error('Recent store offline') }
  accepted.port.focus = async () => { throw Error('Focus offline') }
  const receipt = await accepted.service.execute('open', { workspace })
  assert.equal(receipt.tabId, 42)
  assert.match(receipt.warning ?? '', /Recent.*Focus/s)
  assert.equal(accepted.calls.length, 1)
})
