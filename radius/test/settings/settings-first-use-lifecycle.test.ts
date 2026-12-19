import assert from 'node:assert/strict'
import test from 'node:test'
import { loadSourceDeclarations } from '../helpers/source-declarations'

const tick = () => new Promise<void>(resolve => setImmediate(resolve))
function fixture() {
  const snapshots: Array<{ resolve: (value: unknown) => void; reject: (error: Error) => void }> = []
  const shows: unknown[] = [], updates: unknown[] = []
  let unavailable = 0
  const { MacNativeSettingsPresenter } = loadSourceDeclarations('src/main/features/settings/settings-presenter.ts', [
    'describeSettingsError',
    'MacNativeSettingsPresenter',
  ], {
    buildNativeSettingsSnapshot: () => new Promise((resolve, reject) => snapshots.push({ resolve, reject })),
    withNativeSettingsUpdateState: (snapshot: unknown) => snapshot,
    getBrowserShellUpdateState: () => ({}),
  })
  const presenter = new MacNativeSettingsPresenter({
    bridge: {
      showWindow: (snapshot: unknown) => { shows.push(snapshot); return true },
      updateWindow: (snapshot: unknown) => { updates.push(snapshot); return true },
      closeWindow: () => true,
    },
    onBridgeUnavailable: () => { unavailable++ },
  })
  return { presenter, snapshots, shows, updates, unavailable: () => unavailable }
}

for (const rejection of [false, true]) {
  test(`closing during first snapshot suppresses late ${rejection ? 'failure' : 'window'} and queued refresh`, async () => {
    const f = fixture()
    f.presenter.show({ section: 'profiles' })
    f.presenter.refresh({ section: 'sync' })
    f.presenter.close()
    if (rejection) f.snapshots[0].reject(new Error('obsolete snapshot'))
    else f.snapshots[0].resolve({ id: 'obsolete' })
    await tick()
    assert.deepEqual(f.shows, [])
    assert.deepEqual(f.updates, [])
    assert.equal(f.unavailable(), 0)
    assert.equal(f.snapshots.length, 1)
  })
}

test('newest first-use request wins even if the older snapshot finishes last', async () => {
  const f = fixture()
  f.presenter.show({ section: 'profiles' })
  f.presenter.show({ section: 'sync' })
  f.snapshots[1].resolve({ id: 'newest' })
  await tick()
  f.snapshots[0].resolve({ id: 'obsolete' })
  await tick()
  assert.deepEqual(f.shows, [{ id: 'newest' }])
  assert.equal(f.unavailable(), 0)
  f.presenter.close()
})

test('a refresh during first-use waits for the window instead of invalidating its initial show', async () => {
  const f = fixture()
  f.presenter.show({ section: 'profiles' })
  const refreshed = f.presenter.refreshNow({ section: 'sync' }, { harnessAuthMode: 'cached' })
  assert.equal(f.snapshots.length, 1)
  f.snapshots[0].resolve({ id: 'initial' })
  await tick()
  assert.deepEqual(f.shows, [{ id: 'initial' }])
  assert.equal(f.snapshots.length, 3) // initial show, background auth, requested refresh
  f.snapshots[2].resolve({ id: 'latest' })
  await refreshed
  f.snapshots[1].resolve({ id: 'obsolete-auth' })
  await tick()
  assert.deepEqual(f.updates, [{ id: 'latest' }])
  assert.equal(f.unavailable(), 0)
  f.presenter.close()
})

test('an active initial snapshot failure reports unavailable once', async () => {
  const f = fixture()
  f.presenter.show()
  f.snapshots[0].reject(new Error('current snapshot failure'))
  await tick()
  assert.equal(f.unavailable(), 1)
  assert.deepEqual(f.shows, [])
})

test('multiple refreshes queued during opening still use latest-wins publication', async () => {
  const f = fixture()
  f.presenter.show({ section: 'general' })
  const old = f.presenter.refreshNow({ section: 'profiles' })
  const latest = f.presenter.refreshNow({ section: 'sync' })
  f.snapshots[0].resolve({ id: 'initial' })
  await tick()
  assert.equal(f.snapshots.length, 4)
  f.snapshots[3].resolve({ id: 'latest-refresh' })
  await latest
  f.snapshots[2].resolve({ id: 'obsolete-refresh' })
  await old
  f.snapshots[1].resolve({ id: 'obsolete-auth' })
  await tick()
  assert.deepEqual(f.updates, [{ id: 'latest-refresh' }])
  f.presenter.close()
})
