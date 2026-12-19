import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  createMacOSDockReconciler,
  createMacOSDockInteraction,
  type MacOSDockResult,
} from '../../src/main/lib/macos-dock-pin.ts'

function fixture(overrides: Partial<Parameters<typeof createMacOSDockReconciler>[0]> = {}) {
  const calls: boolean[] = []
  const reports: MacOSDockResult[] = []
  let refreshes = 0
  const reconcile = createMacOSDockReconciler({
    platform: 'darwin',
    isPackaged: true,
    executablePath: () => '/Applications/Radius.app/Contents/MacOS/Radius',
    isDisabled: () => false,
    loadBridge: () => ({
      reconcile: async (_path, allowCreate) => {
        calls.push(allowCreate)
        return 'unchanged'
      },
    }),
    refreshDock: async () => { refreshes++ },
    report: (result) => { reports.push(result) },
    ...overrides,
  })
  return { reconcile, calls, reports, refreshes: () => refreshes }
}

test('startup repairs existing entries without creating pins', async () => {
  const state = fixture()
  assert.equal(await state.reconcile(), 'unchanged')
  assert.deepEqual(state.calls, [false])
  assert.equal(state.refreshes(), 0)
})

test('only an explicit request permits a new pin', async () => {
  const state = fixture()
  await state.reconcile(true)
  assert.deepEqual(state.calls, [true])
})

for (const outcome of ['repaired', 'pinned'] as const) {
  test(`refreshes once after verified ${outcome}`, async () => {
    const state = fixture({ loadBridge: () => ({ reconcile: async () => outcome }) })
    assert.equal(await state.reconcile(), outcome)
    assert.equal(state.refreshes(), 1)
    assert.deepEqual(state.reports, [outcome])
  })
}

for (const outcome of [
  'temporary-installation', 'invalid-app-bundle', 'preferences-unavailable',
  'preferences-changed', 'managed-preferences', 'verification-failed', 'failed',
] as const) {
  test(`does not restart Dock after ${outcome}`, async () => {
    const state = fixture({ loadBridge: () => ({ reconcile: async () => outcome }) })
    assert.equal(await state.reconcile(), outcome)
    assert.equal(state.refreshes(), 0)
    assert.deepEqual(state.reports, [outcome])
  })
}

test('reports refresh failures separately from preference failures', async () => {
  const state = fixture({
    loadBridge: () => ({ reconcile: async () => 'repaired' }),
    refreshDock: async () => { throw new Error('failed to restart Dock') },
  })
  assert.equal(await state.reconcile(), 'refresh-failed')
  assert.deepEqual(state.reports, ['refresh-failed'])
})

test('missing or throwing addons fail without exposing paths or exception details', async () => {
  for (const loadBridge of [
    () => null,
    () => { throw new Error('/Users/private/sensitive-path') },
    () => ({ reconcile: async (): Promise<MacOSDockResult> => { throw new Error('private Dock data') } }),
  ]) {
    const state = fixture({ loadBridge })
    assert.equal(await state.reconcile(), 'failed')
    assert.deepEqual(state.reports, ['failed'])
    assert.equal(state.refreshes(), 0)
  }
})

test('development, other platforms, and emergency disable skip all native work', async () => {
  for (const overrides of [
    { platform: 'linux' as const }, { isPackaged: false }, { isDisabled: () => true },
  ]) {
    const state = fixture({
      ...overrides,
      loadBridge: () => { assert.fail('must not load addon') },
      executablePath: () => { assert.fail('must not read executable') },
    })
    assert.equal(await state.reconcile(true), 'isDisabled' in overrides ? 'disabled' : 'unsupported')
    assert.deepEqual(state.reports, [])
  }
})

test('coalesces automatic requests and serializes explicit requests behind repair', async () => {
  const first = Promise.withResolvers<MacOSDockResult>()
  const calls: boolean[] = []
  const state = fixture({
    loadBridge: () => ({ reconcile: async (_path, allowCreate) => {
      calls.push(allowCreate)
      return calls.length === 1 ? first.promise : 'unchanged'
    } }),
  })
  const startup = state.reconcile()
  const duplicate = state.reconcile()
  const explicit = state.reconcile(true)
  const anotherExplicit = state.reconcile(true)
  assert.deepEqual(calls, [false])
  first.resolve('repaired')
  assert.deepEqual(await Promise.all([startup, duplicate, explicit, anotherExplicit]), [
    'repaired', 'repaired', 'unchanged', 'unchanged',
  ])
  assert.deepEqual(calls, [false, true, true])
  assert.equal(state.refreshes(), 1)
})

test('failed repairs retry on the next launch attempt rather than marking migration complete', async () => {
  let attempts = 0
  const state = fixture({ loadBridge: () => ({ reconcile: async () => ++attempts === 1 ? 'preferences-changed' : 'repaired' }) })
  assert.equal(await state.reconcile(), 'preferences-changed')
  assert.equal(await state.reconcile(), 'repaired')
  assert.equal(state.refreshes(), 1)
})

function interactionFixture(overrides: Partial<Parameters<typeof createMacOSDockInteraction>[0]> = {}) {
  const calls: string[] = []
  const interact = createMacOSDockInteraction({
    hasFocusedWindow: () => true,
    confirmInstallation: async () => { calls.push('confirm'); return true },
    moveToApplications: () => { calls.push('move'); return true },
    showInstallFailure: async () => { calls.push('install-failure') },
    showPinFailure: async () => { calls.push('pin-failure') },
    ...overrides,
  })
  return { interact, calls }
}

test('installation requires consent and is offered automatically only once per session', async () => {
  const state = interactionFixture()
  await state.interact('temporary-installation', false)
  await state.interact('temporary-installation', false)
  assert.deepEqual(state.calls, ['confirm', 'move'])
  await state.interact('temporary-installation', true)
  assert.deepEqual(state.calls, ['confirm', 'move', 'confirm', 'move'])
})

test('declining installation does not move, pin, or nag again', async () => {
  let prompts = 0
  const state = interactionFixture({ confirmInstallation: async () => { prompts++; return false } })
  await state.interact('temporary-installation', false)
  await state.interact('temporary-installation', false)
  assert.deepEqual(state.calls, [])
  assert.equal(prompts, 1)
})

test('automatic installation offers do not steal focus', async () => {
  const state = interactionFixture({ hasFocusedWindow: () => false })
  await state.interact('temporary-installation', false)
  assert.deepEqual(state.calls, [])
  await state.interact('temporary-installation', true)
  assert.deepEqual(state.calls, ['confirm', 'move'])
})

test('cancelled or failed moves explain manual installation without overwriting an app', async () => {
  for (const moveToApplications of [() => false, () => { throw new Error('private path') }]) {
    const state = interactionFixture({ moveToApplications })
    await state.interact('temporary-installation', true)
    assert.deepEqual(state.calls, ['confirm', 'install-failure'])
  }
})

test('only explicit pin failures display a message', async () => {
  const state = interactionFixture()
  for (const outcome of ['failed', 'disabled', 'preferences-changed', 'repaired', 'unchanged', 'pinned'] as const) {
    await state.interact(outcome, false)
  }
  assert.deepEqual(state.calls, [])
  await state.interact('preferences-changed', true)
  assert.deepEqual(state.calls, ['pin-failure'])
})

test('installation prompts cannot overlap', async () => {
  const decision = Promise.withResolvers<boolean>()
  let prompts = 0
  const state = interactionFixture({ confirmInstallation: async () => { prompts++; return decision.promise } })
  const first = state.interact('temporary-installation', false)
  await state.interact('temporary-installation', true)
  assert.equal(prompts, 1)
  decision.resolve(false)
  await first
})

test('telemetry failures cannot fail a successful repair', async () => {
  const state = fixture({ report: () => { throw new Error('telemetry unavailable') } })
  assert.equal(await state.reconcile(), 'unchanged')
})

test('startup and explicit menu are wired separately, without append-only defaults commands', () => {
  const main = readFileSync(new URL('../../src/main/index.ts', import.meta.url), 'utf8')
  const menu = readFileSync(new URL('../../src/main/lib/application-menu.ts', import.meta.url), 'utf8')
  const integration = readFileSync(new URL('../../src/main/lib/macos-dock-integration.ts', import.meta.url), 'utf8')
  assert.ok(main.indexOf('scheduleMacOSDockRepair()') > main.indexOf('await restoreStartupNuxOrInitialBrowserWindows('))
  assert.match(main, /keepInDock: keepRadiusInDock/)
  assert.match(menu, /label: t\('appMenu\.keepInDock'\)/)
  assert.match(integration, /moveToApplicationsFolder\(\{ conflictHandler: \(\) => false \}\)/)
  assert.match(integration, /RADIUS_DISABLE_DOCK_REPAIR|MACOS_DOCK_REPAIR_DISABLED_ENV/)
  assert.doesNotMatch(main, /ensureMacOSDockPin|scheduleMacOSDockPin/)
  assert.doesNotMatch(integration, /-array-add|\/usr\/bin\/defaults/)
})

test('production app identity remains stable for future updates', () => {
  const builder = readFileSync(new URL('../../electron-builder.yml', import.meta.url), 'utf8')
  const product = readFileSync(new URL('../../src/main/lib/updates/release-kit-product.ts', import.meta.url), 'utf8')
  assert.match(builder, /^appId: com\.inspector\.radiusbrowser$/m)
  assert.match(builder, /^productName: Radius$/m)
  assert.match(builder, /^executableName: Radius$/m)
  assert.match(product, /bundleId: 'com\.inspector\.radiusbrowser'/)
})
