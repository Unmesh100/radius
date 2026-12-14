import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import type { BrowserWindowModel } from '@inspector/browser-runtime'
import { WindowGroupTitles, type WindowGroupTitlesPort } from '../../src/main/browser-runtime/window-group-titles'
import { startLocalGroupTitleProvider } from '../../src/renderer/browser-runtime/group-title-provider'

async function wait(check: () => boolean) {
  for (let i = 0; i < 100; i++) { if (check()) return; await delay(2) }
  assert.fail('Naming did not settle')
}
function fixture() {
  let notify = () => {}, allowed = true, privateWindow = false, closed = false
  const model: BrowserWindowModel = { revision: 1, layoutRevision: 1, ids: [1], activeTabId: 1,
    states: [{ id: 1, groupId: 7, title: 'Hiking Equipment', url: 'https://site.com/private?token=secret', loading: false }],
    groups: [{ id: 7, title: 'Group 1', collapsed: false,
      metadataJson: JSON.stringify({ opaque: 42, radius: { group: { id: 'new', kind: 'user' } } }) }],
    layout: { activeSlotId: null, focusedCellId: null, slots: [] } }
  const calls: Array<{ signal: AbortSignal; finish(title: string): void; tabs: unknown }> = []
  const plans: Parameters<WindowGroupTitlesPort['transaction']>[0][] = []
  const progress: unknown[] = []
  let reject = false
  const port: WindowGroupTitlesPort = {
    read: () => structuredClone(model), authorize: () => () => allowed, privateWindow: () => privateWindow,
    excludedTabIds: () => new Set(),
    subscribe: listener => { notify = listener; return () => { closed = true; notify = () => {} } },
    generate: (tabs, signal) => new Promise(finish => { calls.push({ tabs, signal, finish }) }),
    progress: (id, loading, generation) => { progress.push({ id, loading, generation }) },
    transaction: plan => {
      plans.push(plan)
      if (reject) return { success: false, error: 'injected rejection' }
      const op = plan.operations[0]
      model.groups[0].title = op.title as string
      model.groups[0].metadataJson = JSON.stringify(op.metadata)
      model.revision++
      notify() // Exercise synchronous native observers during the commit.
      return { success: true, error: '' }
    },
  }
  const titles = new WindowGroupTitles(port, 0)
  return { model, calls, plans, progress, titles, notify: () => notify(), start: () => titles.register('new', 7, 'Group 1'),
    deny: () => { allowed = false }, makePrivate: () => { privateWindow = true },
    reject: () => { reject = true }, closed: () => closed }
}

test('main naming commits once without a renderer and retains opaque native metadata', async () => {
  const f = fixture()
  try {
    f.start(); await wait(() => f.calls.length === 1)
    assert.deepEqual(f.progress, [{ id: 'new', loading: true, generation: 1 }])
    assert.deepEqual(f.calls[0].tabs, [{ title: 'Hiking Equipment', hostname: 'site.com' }])
    f.calls[0].finish('🥾 Hiking')
    await wait(() => f.plans.length === 1)
    assert.deepEqual(f.progress.at(-1), { id: 'new', loading: false, generation: 1 })
    assert.equal(f.plans[0].expectedRevision, 1)
    assert.equal(f.model.groups[0].title, '🥾 Hiking')
    assert.equal(JSON.parse(f.model.groups[0].metadataJson!).opaque, 42)
    f.notify(); await delay(8)
    assert.equal(f.calls.length, 1, 'own commit must not restart naming')
    for (let id = 2; id <= 4; id++) {
      f.model.ids.push(id)
      f.model.states.push({ id, groupId: 7, title: 'Hiking Trails', url: 'https://site.com/trails' })
    }
    f.model.revision++; f.notify()
    await wait(() => f.calls.length === 2)
    f.calls[1].finish('🌲 Trails'); await wait(() => f.plans.length === 2)
    assert.equal(f.model.groups[0].title, '🌲 Trails', 'synchronous observer must retain automatic eligibility')
  } finally { f.titles.dispose() }
  assert(f.closed())
})

for (const change of ['manual-same-name', 'navigation', 'membership', 'native-rename', 'private', 'auth', 'closed', 'dispose'] as const) {
  test(`main naming discards a late result after ${change}`, async () => {
    const f = fixture()
    try {
      f.start(); await wait(() => f.calls.length === 1)
      if (change === 'manual-same-name') f.titles.manualRename('new')
      if (change === 'navigation') f.model.states[0].url = 'https://different.com/'
      if (change === 'membership') f.model.states[0].groupId = -1
      if (change === 'native-rename') f.model.groups[0].title = 'Mine'
      if (change === 'private') f.makePrivate()
      if (change === 'auth') f.deny()
      if (change === 'closed') f.model.groups = []
      if (change === 'dispose') f.titles.dispose()
      // Do not notify: commit-time native reread must reject a raced result.
      // Observed navigation/loading may change without a structural revision.
      if (change !== 'navigation') f.model.revision++
      f.calls[0].finish('STALE'); await delay(10)
      assert.equal(f.plans.length, 0)
    } finally { f.titles.dispose() }
  })
}

test('restoration never opts into naming; rejection does not spin or replay', async () => {
  const f = fixture()
  try {
    f.notify(); await delay(5); assert.equal(f.calls.length, 0)
    f.start(); await wait(() => f.calls.length === 1)
    f.reject(); f.calls[0].finish('Rejected'); await wait(() => f.plans.length === 1)
    f.notify(); await delay(10); assert.equal(f.plans.length, 1); assert.equal(f.calls.length, 1)
  } finally { f.titles.dispose() }
})

test('optional local provider cancels retired work without any browser mutation API', async () => {
  let request!: Parameters<Parameters<typeof startLocalGroupTitleProvider>[0]['onRequest']>[0]
  let cancel!: (id: string) => void
  let finish!: (title: string) => void
  const responses: unknown[] = []
  const stop = startLocalGroupTitleProvider({
    onRequest: listener => { request = listener; return () => {} },
    onCancel: listener => { cancel = listener; return () => {} },
    respond: (id, title) => responses.push({ id, title }),
  }, () => new Promise(resolve => { finish = resolve }))
  request({ requestId: 'one', tabs: [{ title: 'Title', hostname: 'site.com' }] })
  cancel('one'); finish('Late'); await delay(5)
  assert.deepEqual(responses, [])
  request({ requestId: 'two', tabs: [] })
  stop(); finish('Retired'); await delay(5)
  assert.deepEqual(responses, [])
})

test('registration and title commit validate native pages even when observations lag', async () => {
  let cached: BrowserWindowModel = {
    revision: 1, layoutRevision: 1, ids: [1], activeTabId: 1,
    states: [{ id: 1, title: 'Hiking Equipment', url: 'https://site.com/gear', loading: false }],
    groups: [], layout: { activeSlotId: null, focusedCellId: null, slots: [] },
  }
  const fresh: BrowserWindowModel = {
    revision: 2, layoutRevision: 2, ids: [1], activeTabId: 1,
    states: [{ id: 1, groupId: 7, title: 'Hiking Equipment', url: 'https://site.com/gear', loading: false }],
    groups: [{ id: 7, title: 'Group 1', collapsed: false,
      metadataJson: JSON.stringify({ radius: { group: { id: 'new', kind: 'user' } } }) }],
    layout: { activeSlotId: null, focusedCellId: null, slots: [] },
  }
  const calls: Array<{ finish(title: string): void }> = []
  let readFreshCount = 0
  let committed = false
  const titles = new WindowGroupTitles({
    read: () => structuredClone(cached),
    readFresh: () => { readFreshCount++; cached = structuredClone(fresh); return structuredClone(fresh) },
    subscribe: () => () => {},
    authorize: () => () => true,
    privateWindow: () => false,
    excludedTabIds: () => new Set(),
    generate: () => new Promise(finish => { calls.push({ finish }) }),
    transaction: () => { committed = true; return { success: true, error: '' } },
  }, 0)
  try {
    titles.register('new', 7, 'Group 1')
    await wait(() => calls.length === 1)
    assert.equal(readFreshCount, 1)
    fresh.states[0].url = 'https://site.com/new-page'
    calls[0].finish('Previous page')
    await wait(() => readFreshCount === 2)
    assert.equal(committed, false)
  } finally {
    titles.dispose()
  }
})
