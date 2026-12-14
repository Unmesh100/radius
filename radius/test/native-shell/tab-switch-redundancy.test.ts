import assert from 'node:assert/strict'
import test from 'node:test'
import { BrowserWindowSession } from '@inspector/browser-runtime/session'
import type { BrowserWindowModel } from '@inspector/browser-runtime'
import { AppKitProjectionCache, freezeAppKitProjection, projectAppKitWindow, projectNativeSections } from '../../src/shared/browser-runtime/appkit-projection'

const presentation = { shellId: 'switch-test', profileName: 'Test', accentColor: '#4285f4', dark: false, privateWindow: false }
function fixture(count = 3) {
  let model: BrowserWindowModel = { revision: 1, layoutRevision: 1,
    ids: Array.from({ length: count }, (_, i) => i + 1), activeTabId: 1,
    states: Array.from({ length: count }, (_, i) => ({ id: i + 1, title: `Tab ${i}`, url: 'https://example.test/' })),
    groups: [], layout: { slots: [], activeSlotId: null, focusedCellId: null } }
  let token: string | undefined = '1', reads = 0, notify = () => {}
  const session = new BrowserWindowSession({
    observationToken: () => token,
    read: () => { reads++; return model },
    observe: changed => { notify = changed; return () => {} },
    execute: async () => { model = { ...model, activeTabId: 2 }; token = '2' },
  })
  session.start()
  return { session, notify: () => notify(), reads: () => reads,
    patch: (patch: Partial<BrowserWindowModel>, nextToken: string | undefined) => {
      model = { ...model, ...patch }; token = nextToken
    } }
}

test('a native token deduplicates command/observer echoes before full-window reads', async () => {
  const f = fixture()
  await f.session.execute({ type: 'select', target: { kind: 'tab', tabId: 2 } })
  assert.equal(f.reads(), 2)
  for (let i = 0; i < 20; i++) f.notify()
  assert.equal(f.reads(), 2)
  assert.equal(f.session.getSnapshot().model.activeTabId, 2)
  const before = f.session.getSnapshot().model
  f.patch({ states: [{ id: 1, title: 'Changed without a model revision' }, ...before.states.slice(1)] }, 'metadata:3')
  f.notify()
  const after = f.session.getSnapshot().model
  assert.equal(f.reads(), 3)
  assert.equal(after.revision, before.revision)
  assert.equal(after.states[0].title, 'Changed without a model revision')
  assert.equal(after.ids, before.ids)
  assert.equal(after.groups, before.groups)
  assert.equal(after.layout, before.layout)
  f.session.dispose()
})

test('unavailable native tokens never suppress reads', () => {
  const f = fixture()
  f.patch({}, undefined)
  f.notify(); f.notify()
  assert.equal(f.reads(), 3)
  f.patch({ states: [{ id: 1, title: 'Bootstrap changed' }] }, undefined)
  f.notify()
  assert.equal(f.session.getSnapshot().model.states[0].title, 'Bootstrap changed')
  f.session.dispose()
})

test('explicit synchronization reads authoritative state before queued invalidations', () => {
  const f = fixture()
  f.patch({ states: [{ id: 1, title: 'Before notification' }] }, '1')
  assert.equal(f.session.synchronize().model.states[0].title, 'Before notification')
  assert.equal(f.reads(), 2)
  f.notify(); assert.equal(f.reads(), 2)
  f.session.dispose()
})

test('a failed clone does not consume an observation token', () => {
  const f = fixture()
  f.patch({ states: [{ id: 1, title: 'Retry' }] }, 'retry')
  const clone = globalThis.structuredClone
  try {
    globalThis.structuredClone = () => { throw Error('clone failed') }
    assert.throws(f.notify, /clone failed/)
  } finally { globalThis.structuredClone = clone }
  f.notify()
  assert.equal(f.session.getSnapshot().model.states[0].title, 'Retry')
  assert.equal(f.reads(), 3)
  f.session.dispose()
})

test('500-tab selection reuses 498 immutable rows and refreshes theme/favicon inputs', async () => {
  const f = fixture(500), cache = new AppKitProjectionCache()
  const before = projectAppKitWindow(f.session.getSnapshot().model, presentation, 1, null, cache)
  await f.session.execute({ type: 'select', target: { kind: 'tab', tabId: 2 } })
  const model = f.session.getSnapshot().model
  const after = projectAppKitWindow(model, presentation, 2, null, cache)
  assert.equal(after.tabs.filter((row, i) => row === before.tabs[i]).length, 498)
  assert.equal(after.tabs[0].active, false); assert.equal(after.tabs[1].active, true)
  const images = new Map([[3, 'data:image/png;base64,AA==']])
  const icons = projectAppKitWindow(model, { ...presentation, favicons: images }, 3, null, cache)
  assert.notEqual(icons.tabs[2], after.tabs[2])
  assert.equal(icons.tabs[3], after.tabs[3])
  images.set(3, 'data:image/png;base64,BB==')
  assert.equal(projectAppKitWindow(model, { ...presentation, favicons: images }, 4, null, cache).tabs[2].favicons[0], images.get(3))
  const dark = projectAppKitWindow(model, { ...presentation, dark: true }, 5, null, cache)
  assert.notEqual(dark.tabs[3], after.tabs[3])
  assert.throws(() => { after.tabs[4].title = 'Corrupt cache' }, TypeError)
  cache.clear()
  assert.notEqual(projectAppKitWindow(model, presentation, 6, null, cache).tabs[4], after.tabs[4])
  f.session.dispose()
})

test('group projection keeps state-order ancestry and does not scan all states per group', () => {
  const count = 200
  let visits = 0, idReads = 0
  const metadata = (index: number) => ({ radius: { tabExtras: { projectPath: `/repo-${index}`,
    workspaceKind: 'worktree', sourceProjectPath: `/source-${index}` } } })
  const states = Array.from({ length: count }, (_, i) => ({ get id() { idReads++; return i + 1 }, groupId: i + 1,
    get metadata() { visits++; return metadata(i) } }))
  const model: BrowserWindowModel = { revision: 1, layoutRevision: 1, ids: states.map(tab => tab.id), activeTabId: 1,
    states, groups: states.map(tab => ({ id: tab.id, title: 'Project', collapsed: false,
      metadataJson: JSON.stringify({ radius: { group: { kind: 'project-chat', projectId: `project:%2Frepo-${tab.id - 1}`, workspaceKind: 'worktree' } } }) })),
    layout: { slots: [], activeSlotId: null, focusedCellId: null } }
  idReads = 0
  assert.equal(projectNativeSections(model, null).length, count)
  assert.equal(visits, count)
  assert.ok(idReads <= count * 6, `expected linear native ID reads, got ${idReads}`)
  // ids order and states order can differ; the first native state still wins.
  model.ids = [2, 1]
  model.states = [{ id: 1, groupId: 1, metadata: { radius: { tabExtras: {
    ...metadata(0).radius.tabExtras, sourceProjectPath: '/source-10',
  } } } }, { id: 2, groupId: 1, metadata: metadata(0) }]
  model.groups = model.groups.slice(0, 1)
  assert.equal(projectNativeSections(model, null)[0].rootPath, '/source-10')
})

test('cached structures update for same-revision metadata, groups, removals and supplemental collapse', () => {
  const f = fixture(), cache = new AppKitProjectionCache()
  f.patch({ states: [{ id: 1, groupId: 7, metadata: { radius: { tabExtras: {
    projectPath: '/checkout', workspaceKind: 'worktree', sourceProjectPath: '/source',
  } } } }], groups: [{ id: 7, title: 'Project', collapsed: false, metadataJson: JSON.stringify({ radius: {
    group: { kind: 'project-chat', projectId: 'project:%2Fcheckout', workspaceKind: 'worktree' },
  } }) }] }, 'groups')
  f.notify()
  const first = projectAppKitWindow(f.session.getSnapshot().model, presentation, 1, null, cache)
  assert.equal(first.tabSections[0].rootPath, '/source')
  const extra = freezeAppKitProjection(structuredClone({ ...first,
    tabSections: first.tabSections.map(section => ({ ...section, collapsed: true })),
  }))
  assert.equal(projectAppKitWindow(f.session.getSnapshot().model, presentation, 2, extra, cache).tabSections[0].collapsed, true)
  const previous = f.session.getSnapshot().model
  f.patch({ states: [{ ...previous.states[0], metadata: { radius: { tabExtras: {
    projectPath: '/checkout', workspaceKind: 'worktree', sourceProjectPath: '/moved-source',
  } } } }] }, 'metadata'); f.notify()
  assert.equal(f.session.getSnapshot().model.revision, previous.revision)
  assert.equal(projectAppKitWindow(f.session.getSnapshot().model, presentation, 3, null, cache).tabSections[0].rootPath, '/moved-source')
  f.patch({ ids: [], states: [], groups: [] }, 'removed'); f.notify()
  const empty = projectAppKitWindow(f.session.getSnapshot().model, presentation, 3, null, cache)
  assert.deepEqual(empty.tabs, []); assert.deepEqual(empty.tabSections, [])
  f.session.dispose()
})
