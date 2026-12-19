import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { setImmediate } from 'node:timers'
import { URL } from 'node:url'
import vm from 'node:vm'
import ts from 'typescript'

const files = {
  snapshot: 'settings-snapshot-builder.ts',
  presenter: 'settings-presenter.ts',
  router: 'settings-router.ts',
  session: 'import-data/browser-session.ts',
}
const trees = Object.fromEntries(Object.entries(files).map(([key, path]) => {
  const source = readFileSync(new URL(`../../src/main/features/settings/${path}`, import.meta.url), 'utf8')
  return [key, ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true)]
}))
function declaration(file, name) {
  const tree = trees[file]
  const node = tree.statements.find(node => (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name?.text === name)
  assert.ok(node, name)
  return node.getText(tree).replace(/^export /, '')
}
// Execute the actual dispatcher, scheduler, presenter, snapshot/auth builders
// and import-session cleanup. External auth, registry and non-Profile UI
// dependencies are synthetic; never load Electron, accounts or user settings.
const code = ts.transpileModule([
  ...['harnessExtensionAuthKey', 'isHarnessExtensionSettingsLane', 'getHarnessExtensionAuthSnapshots', 'buildNativeProfilesPane', 'buildNativeToolbarItems', 'buildNativeSettingsSnapshot']
    .map(name => declaration('snapshot', name)),
  declaration('presenter', 'describeSettingsError'),
  declaration('presenter', 'MacNativeSettingsPresenter'),
  ...['getMacPresenter', 'refreshSettingsWindow', 'scheduleMacPresenterRefresh', 'shouldPreserveSettingsFocusAfterAction', 'handleMacNativeAction', 'handleMacNativeActionImpl']
    .map(name => declaration('router', name)),
  declaration('session', 'runSettingsBrowserImport'),
  'globalThis.Presenter = MacNativeSettingsPresenter;',
].join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText

const plain = value => JSON.parse(JSON.stringify(value))
const tick = () => new Promise(resolve => setImmediate(resolve))
const disconnected = { connected: false, credentialSource: 'none', credentialType: 'none' }
const connected = { connected: true, credentialSource: 'synthetic', credentialType: 'oauth' }
function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

function harness({ count = 5, cancelled = false, focusedProfileId = 'default' } = {}) {
  let profiles = [{ id: 'default', name: 'Default' }]
  let probe = async () => disconnected
  let credentials = async () => ({})
  let nextTimer = 0, focusCalls = 0
  let windowCallbacks
  let onUnavailable = () => {}
  const timers = new Map(), updates = [], shows = [], errors = [], probes = [], trace = []
  const config = [{ runtimeProvider: 'synthetic-harness', setupLanes: [{ id: 'native', primaryActionId: 'authenticate', credentialType: 'oauth' }] }]
  const initialOptions = { section: 'profiles', profileId: 'default', sourceWindowId: 42, workspacePath: '/synthetic/workspace' }
  const context = vm.createContext({
    console: { warn: (...args) => errors.push(args) }, process: { platform: 'darwin' },
    app: { getVersion: () => 'test', isPackaged: false },
    cachedHarnessExtensionAuthSnapshots: {}, DISCONNECTED_PROVIDER_AUTH: disconnected,
    getRuntimeManagedAgentSettingsStatus: (provider, input) => {
      probes.push({ provider, input }); trace.push('auth-start'); return probe(provider, input)
    },
    normalizeSettingsSection: section => section ?? 'profiles',
    getNativeSettingsPreferences: () => ({}), getAppearanceSnapshot: () => ({ preference: 'light', resolvedTheme: 'light' }),
    readRadiusDeclaredChatDefaults: () => null, listRuntimeManagedAgentRuntimeCatalogs: () => ({}),
    getPiRuntimeModelOverrides: () => ({}), buildDefaultChatEffortMenu: () => null,
    getBrowserShellUpdateState: () => ({ buildMetadata: { releaseChannel: 'test' } }), getBrowserShellUpdateChannelOptions: () => [],
    getContentBlockingPrefsForSettings: () => ({}), getAgentAuthStatuses: async () => ({}),
    getWorkOSAuthSession: async () => ({ authenticated: false }), PI_INFERENCE_PROVIDERS: [],
    listAgentHarnessSettingsConfigSources: () => config, parseAgentHarnessSettingsConfigSources: value => value,
    getHarnessSetupLaneCredentialSnapshots: () => credentials(),
    NATIVE_PANE_DEFINITIONS: [{ sectionId: 'profiles', toolbarLabel: 'Profiles', toolbarIcon: 'person' }],
    NATIVE_TOOLBAR_SECTION_ORDER: ['profiles'], SETTINGS_SECTION_LABELS: { profiles: 'Profiles' },
    getProfileRegistry: () => ({ listProfiles: () => profiles, getDefaultProfileId: () => 'default', getProfile: id => profiles.find(p => p.id === id) }),
    siteSearchStore: () => ({ space: null, sites: [] }), builtInSites: [], siteKeywords: () => [], resolveBrowserShellAssetPath: path => path,
    getSpaceRegistry: () => ({ list: () => profiles.map(p => ({ id: `space-${p.id}`, profileId: p.id, name: p.name })) }),
    resolveProfileColor: () => ({ hex: '#000000', id: 'blue' }), PROFILE_COLOR_PALETTE: [],
    infoRow: (id, label, rest) => ({ id, label, ...rest }),
    generalDownloadSession: () => ({ getDownloadPrefs: () => ({}), storagePath: '/synthetic/profile' }), buildGeneralSettingsRows: () => [],
    arrangeNativeSettingsPanes() {}, buildSavedDataPane: id => ({ id }), getSavedDataLibrarySnapshot: () => ({}),
    arrangeSettingsImports() {}, getSettingsImportFlow: () => ({}), buildSettingsImportPane: () => ({}),
    removeUnavailableSettingsPanes: (_panes, selected) => selected,
    withNativeSettingsUpdateState: snapshot => snapshot,
    macPresenter: null, latestMacOptions: { ...initialOptions },
    macRefreshTimer: null, macRefreshPreserveFocus: false, macRefreshHarnessAuthMode: undefined,
    activeNativeActionPreservesSettingsFocus: false, isSettingsActionAvailable: () => true,
    createMacNativeSettingsBridge: () => ({ isAvailable: () => true }), startPiConfigRefreshWatcher() {},
    setTimeout: callback => { const id = ++nextTimer; timers.set(id, callback); return id },
    clearTimeout: id => timers.delete(id), focusMacPresenter: () => { focusCalls++ },
    running: false,
  })
  vm.runInContext(code, context)
  let closeHost
  const importBridge = {
    showNuxInSettingsWindow: (_data, callbacks) => { closeHost = callbacks.onClose; trace.push('import-open'); return true },
    closeBrowserImportDialog: () => trace.push('import-dialog-closed'),
    closeNuxWindow: () => { trace.push('import-host-closed'); closeHost() },
    focusNuxWindow: () => { focusCalls++ },
  }
  context.profileSettingsHandlers = {
    getFocusedProfileId: () => focusedProfileId,
    setDefaultProfile: async id => id,
    importChromeProfile: async () => {
      // Publishing itself is independently covered by import tests. Supply
      // committed synthetic records at the real session's wizard boundary.
      await context.runSettingsBrowserImport({
        bridge: importBridge,
        runWizard: async options => {
          assert.equal(options.isCurrent(), true)
          if (cancelled) { closeHost(); return { profiles: [], outcome: { status: 'cancelled' } } }
          const imported = Array.from({ length: count }, (_, i) => ({ id: `import-${i + 1}`, name: `Synthetic ${i + 1}` }))
          profiles = [profiles[0], ...imported]
          trace.push(`published-${profiles.length}`)
          return { profiles: imported, outcome: { status: 'completed' } }
        },
        reportOutcome: async () => {},
      })
    },
  }
  const presenter = new context.Presenter({
    bridge: {
      showWindow: (snapshot, callbacks) => { windowCallbacks = callbacks; shows.push(plain(snapshot)); return true },
      updateWindow: snapshot => { updates.push(plain(snapshot)); trace.push(`update-${snapshot.panes.profiles.profiles.items.length}`); return true },
      focusWindow: () => { focusCalls++; return true }, closeWindow() {},
    },
    onBridgeUnavailable: () => { errors.push('bridge-unavailable'); onUnavailable() },
  })
  context.macPresenter = presenter
  return {
    context, timers, updates, probes, trace, errors, initialOptions,
    async start() {
      await presenter.showAsync(initialOptions)
      await tick()
      assert.deepEqual(shows[0].panes.profiles.profiles.items.map(p => p.id), ['default'])
      assert.equal(errors.length, 0)
      updates.length = 0; probes.length = 0; trace.length = 0
    },
    setProbe(fn) { probe = fn }, setCredentials(fn) { credentials = fn },
    setOnUnavailable(fn) { onUnavailable = fn },
    async importProfiles() { await context.handleMacNativeAction({ type: 'import-chrome-profile' }) },
    async fire() { const pending = [...timers.values()]; timers.clear(); for (const callback of pending) callback(); await tick() },
    // The actual exported production caller, including its default full policy.
    refreshDirect: options => context.refreshSettingsWindow(options),
    close: () => presenter.close(),
    nativeClose: () => windowCallbacks.onClose?.(),
    show: options => presenter.show(options),
    ids() { return updates.at(-1)?.panes.profiles.profiles.items.map(p => p.id) },
    focusCalls: () => focusCalls,
  }
}

test('actual import completion requests cached auth, preserves route/context and does not focus', async () => {
  for (const focusedProfileId of [null, 'import-1']) {
    const h = harness({ focusedProfileId }); await h.start(); await h.importProfiles()
    assert.equal(h.context.macRefreshHarnessAuthMode, 'cached')
    assert.equal(h.timers.size, 1)
    assert.deepEqual(plain(h.context.latestMacOptions), { ...h.initialOptions, profileId: focusedProfileId ?? 'default' })
    assert.equal(h.focusCalls(), 0)
  }
})

for (const count of [1, 5]) {
  test(`${count} imported profiles publish while unrelated status is pending, then auth reconciles`, async () => {
    const h = harness({ count }); await h.start(); const auth = deferred(); h.setProbe(() => auth.promise)
    await h.importProfiles(); await h.fire()
    const expected = ['default', ...Array.from({ length: count }, (_, i) => `import-${i + 1}`)]
    // Event ordering, not a latency threshold: the auth promise is still held.
    assert.deepEqual(h.ids(), expected)
    assert.equal(h.updates.length, 1); assert.equal(h.probes.length, 1)
    assert(h.trace.indexOf(`update-${count + 1}`) < h.trace.indexOf('auth-start'))
    auth.resolve(connected); await tick()
    assert.equal(h.updates.length, 2); assert.deepEqual(h.ids(), expected)
    assert.equal(h.context.cachedHarnessExtensionAuthSnapshots['synthetic-harness:native'].connected, true)
    assert.equal(h.errors.length, 0); assert.equal(h.focusCalls(), 0)
  })
}

test('rejected background status retains imported profiles and reconciles disconnected auth', async () => {
  const h = harness(); await h.start(); const auth = deferred(); h.setProbe(() => auth.promise)
  await h.importProfiles(); await h.fire()
  const expected = ['default', 'import-1', 'import-2', 'import-3', 'import-4', 'import-5']
  assert.deepEqual(h.ids(), expected)
  auth.reject(new Error('Synthetic auth failure')); await tick()
  assert.equal(h.updates.length, 2); assert.deepEqual(h.ids(), expected)
  assert.equal(h.context.cachedHarnessExtensionAuthSnapshots['synthetic-harness:native'].connected, false)
  assert.equal(h.errors.length, 0); assert.equal(h.focusCalls(), 0)
})

test('full refresh coalesced after import does not remove the cached acknowledgement', async () => {
  const h = harness(); await h.start(); const auth = deferred(); h.setProbe(() => auth.promise)
  await h.importProfiles(); h.context.scheduleMacPresenterRefresh()
  assert.equal(h.timers.size, 1); assert.equal(h.context.macRefreshHarnessAuthMode, 'cached')
  await h.fire(); assert.equal(h.ids().length, 6)
  auth.resolve(disconnected); await tick(); assert.equal(h.errors.length, 0); assert.equal(h.focusCalls(), 0)
})

test('older in-flight full refresh cannot overwrite the newer import acknowledgement', async () => {
  const h = harness(); await h.start(); const older = deferred(), newer = deferred(); let calls = 0
  h.setProbe(() => (++calls === 1 ? older.promise : newer.promise))
  h.context.scheduleMacPresenterRefresh(); await h.fire(); assert.equal(h.updates.length, 0)
  await h.importProfiles(); await h.fire()
  assert.equal(h.ids().length, 6); assert.equal(h.updates.length, 1); assert.equal(calls, 2)
  older.resolve(disconnected); await tick(); assert.equal(h.updates.length, 1)
  newer.resolve(connected); await tick(); assert.equal(h.updates.length, 2); assert.equal(h.ids().length, 6)
  assert.equal(h.focusCalls(), 0)
})

for (const cancelled of [false, true]) {
  test(`${cancelled ? 'cancelled' : 'empty'} import preserves Default and releases the session without focus`, async () => {
    const h = harness({ count: 0, cancelled }); await h.start(); const auth = deferred(); h.setProbe(() => auth.promise)
    await h.importProfiles(); await h.fire()
    assert.deepEqual(h.ids(), ['default']); assert.equal(h.context.running, false)
    assert.deepEqual(plain(h.context.latestMacOptions), h.initialOptions)
    if (!cancelled) assert(h.trace.includes('import-host-closed'))
    auth.resolve(disconnected); await tick(); assert.equal(h.focusCalls(), 0)
  })
}

test('cached status mode still awaits the separate credential-snapshot stage', async () => {
  const h = harness(); await h.start(); const credentials = deferred(); h.setCredentials(() => credentials.promise)
  await h.importProfiles(); await h.fire()
  assert.equal(h.updates.length, 0); assert.equal(h.probes.length, 0)
  credentials.resolve({}); await tick()
  assert.equal(h.ids().length, 6)
})

test('other profile actions retain their existing full-refresh policy', async () => {
  const h = harness(); await h.start()
  await h.context.handleMacNativeActionImpl({ type: 'set-default-profile', profileId: 'default' })
  assert.equal(h.context.macRefreshHarnessAuthMode, 'refresh')
})

for (const rejected of [false, true]) {
  test(`newer exported full refresh preserves pending import publication, then auth ${rejected ? 'rejects' : 'resolves'}`, async () => {
    const h = harness(); await h.start()
    const credentials = deferred(), auth = deferred()
    h.setCredentials(() => credentials.promise); h.setProbe(() => auth.promise)
    await h.importProfiles(); await h.fire()
    h.refreshDirect({ profileId: 'import-2', workspacePath: '/synthetic/newest' }); await tick()
    credentials.resolve({}); await tick()
    assert.equal(h.updates.length, 1, 'Newest cached-first generation must publish before status release')
    assert.equal(h.ids().length, 6)
    assert.equal(h.updates[0].panes.profiles.profiles.items.find(p => p.isSelected).id, 'import-2')
    assert.equal(h.updates[0].metadata.workspacePath, '/synthetic/newest')
    assert.equal(h.probes.length, 1, 'Only the delivered generation starts background auth')
    assert.equal(h.focusCalls(), 0)
    if (rejected) auth.reject(new Error('Synthetic status failure'))
    else auth.resolve(connected)
    await tick()
    assert.equal(h.updates.length, 2); assert.equal(h.ids().length, 6)
    assert.equal(h.context.cachedHarnessExtensionAuthSnapshots['synthetic-harness:native'].connected, !rejected)
    assert.equal(h.errors.length, 0)
  })
}

test('obsolete success cannot clear protection across multiple direct full and newly coalesced cached refreshes', async () => {
  const h = harness(); await h.start()
  const gates = Array.from({ length: 4 }, deferred), auth = deferred(); let reads = 0
  h.setCredentials(() => gates[reads++]?.promise ?? Promise.resolve({})); h.setProbe(() => auth.promise)
  await h.importProfiles(); await h.fire() // gate 0
  h.refreshDirect({ profileId: 'import-1' }); await tick() // gate 1
  gates[0].resolve({}); await tick()
  h.refreshDirect({ profileId: 'import-2' }); await tick() // gate 2 must still be cached-first
  gates[1].resolve({}); await tick()
  gates[2].resolve({}); await tick()
  assert.equal(h.updates.length, 1); assert.equal(h.ids().length, 6)
  assert.equal(h.updates[0].panes.profiles.profiles.items.find(p => p.isSelected).id, 'import-2')
  // Background auth now occupies gate 3. A fresh local request supersedes it.
  h.context.latestMacOptions = { ...h.context.latestMacOptions, profileId: 'import-4' }
  h.context.scheduleMacPresenterRefresh({ harnessAuthMode: 'cached', preserveFocus: true })
  h.context.scheduleMacPresenterRefresh()
  await h.fire()
  assert.equal(h.updates.length, 2)
  assert.equal(h.updates[1].panes.profiles.profiles.items.find(p => p.isSelected).id, 'import-4')
  assert.equal(h.focusCalls(), 1, 'Only the latest local request owns focus behavior')
  gates[3].resolve({}); await tick(); auth.resolve(connected); await tick()
  assert.equal(h.updates.length, 3, 'Only the latest generation may reconcile')
  assert.equal(h.updates[2].panes.profiles.profiles.items.find(p => p.isSelected).id, 'import-4')
  assert.equal(h.errors.length, 0)
})

test('obsolete credential rejection neither clears the newer pending marker nor reports bridge failure', async () => {
  const h = harness(); await h.start()
  const gates = Array.from({ length: 3 }, deferred), auth = deferred(); let reads = 0
  h.setCredentials(() => gates[reads++]?.promise ?? Promise.resolve({})); h.setProbe(() => auth.promise)
  await h.importProfiles(); await h.fire()
  h.refreshDirect({ profileId: 'import-2' }); await tick()
  gates[0].reject(new Error('Obsolete credential read')); await tick()
  assert.equal(h.errors.length, 0, 'Obsolete failure must not tear down the active presenter')
  h.refreshDirect({ profileId: 'import-3' }); await tick()
  gates[1].resolve({}); await tick(); assert.equal(h.updates.length, 0)
  gates[2].resolve({}); await tick(); assert.equal(h.updates.length, 1)
  assert.equal(h.ids().length, 6); assert.equal(h.probes.length, 1)
  auth.resolve(connected); await tick(); assert.equal(h.updates.length, 2)
})

test('current credential rejection clears cached protection and later direct refresh retains full policy', async () => {
  const h = harness(); await h.start()
  const credentials = deferred(), auth = deferred()
  h.setCredentials(() => credentials.promise)
  await h.importProfiles(); await h.fire()
  credentials.reject(new Error('Current credential read /Users/synthetic/.radius/config.toml')); await tick()
  assert.deepEqual(h.errors, [['[settings] Failed to refresh the native settings window:', 'Error: Current credential read <path>'], 'bridge-unavailable']); assert.equal(h.updates.length, 0)
  h.setCredentials(async () => ({})); h.setProbe(() => auth.promise)
  h.refreshDirect(); await tick()
  assert.equal(h.updates.length, 0, 'No pending cached publication: full refresh still waits for auth')
  auth.resolve(connected); await tick(); assert.equal(h.updates.length, 1)
})

test('failed owner releases protection before an unavailable callback can start another full refresh', async () => {
  const h = harness(); await h.start(); const credentials = deferred(), auth = deferred()
  h.setCredentials(() => credentials.promise); h.setProbe(() => auth.promise)
  h.setOnUnavailable(() => { h.setCredentials(async () => ({})); h.refreshDirect() })
  await h.importProfiles(); await h.fire()
  credentials.reject(new Error('Current credential read /Users/synthetic/.radius/config.toml')); await tick()
  assert.deepEqual(h.errors, [['[settings] Failed to refresh the native settings window:', 'Error: Current credential read <path>'], 'bridge-unavailable']); assert.equal(h.updates.length, 0)
  auth.resolve(connected); await tick(); assert.equal(h.updates.length, 1)
})

test('after cached publication, direct full refreshes retain full policy and latest-wins', async () => {
  const h = harness(); await h.start(); await h.importProfiles(); await h.fire()
  const published = h.updates.length, gates = [deferred(), deferred()]; let reads = 0
  h.setProbe(() => gates[reads++].promise)
  h.refreshDirect({ profileId: 'import-1' }); await tick()
  h.refreshDirect({ profileId: 'import-5' }); await tick()
  assert.equal(h.updates.length, published)
  gates[0].resolve(disconnected); await tick(); assert.equal(h.updates.length, published)
  gates[1].resolve(connected); await tick()
  assert.equal(h.updates.length, published + 1)
  assert.equal(h.updates.at(-1).panes.profiles.profiles.items.find(p => p.isSelected).id, 'import-5')
})

for (const close of ['close', 'nativeClose']) {
  for (const rejected of [false, true]) {
    test(`${close} cancels cached publication before credential ${rejected ? 'rejection' : 'resolution'}`, async () => {
      const h = harness(); await h.start(); const credentials = deferred()
      h.setCredentials(() => credentials.promise)
      await h.importProfiles(); await h.fire(); h[close]()
      if (rejected) credentials.reject(new Error('Closed credential read'))
      else credentials.resolve({})
      await tick()
      assert.equal(h.updates.length, 0); assert.equal(h.probes.length, 0)
      assert.equal(h.errors.length, 0, 'Cancelled work is not an unavailable bridge')
      assert.equal(h.context.macPresenter.pendingCachedRefreshGeneration, undefined)
    })
  }
  for (const reopenFirst of [false, true]) {
    test(`${close} prevents late auth delivery ${reopenFirst ? 'after reopening' : 'while closed'}`, async () => {
      const h = harness(); await h.start(); const old = deferred(), next = deferred(); let reads = 0
      h.setProbe(() => (++reads === 1 ? old.promise : next.promise))
      await h.importProfiles(); await h.fire(); assert.equal(h.updates.length, 1)
      h[close]()
      if (reopenFirst) { h.show({ section: 'profiles', profileId: 'import-3' }); await tick() }
      old.resolve(connected); await tick(); assert.equal(h.updates.length, 1)
      if (!reopenFirst) { h.show({ section: 'profiles', profileId: 'import-3' }); await tick() }
      next.resolve(disconnected); await tick(); assert.equal(h.updates.length, 2)
      assert.equal(h.updates[1].panes.profiles.profiles.items.find(p => p.isSelected).id, 'import-3')
      assert.equal(h.errors.length, 0)
    })
  }
}

test('late background auth from a prior generation cannot overwrite a newer cached-first publication', async () => {
  const h = harness(); await h.start(); const old = deferred(), next = deferred(); let reads = 0
  h.setProbe(() => (++reads === 1 ? old.promise : next.promise))
  await h.importProfiles(); await h.fire()
  const credentials = deferred(); h.setCredentials(() => credentials.promise)
  h.context.scheduleMacPresenterRefresh({ harnessAuthMode: 'cached' }); await h.fire()
  h.refreshDirect({ profileId: 'import-5' }); await tick()
  credentials.resolve({}); await tick(); assert.equal(h.updates.length, 2)
  old.resolve(connected); await tick(); assert.equal(h.updates.length, 2)
  next.resolve(disconnected); await tick(); assert.equal(h.updates.length, 3)
  assert.equal(h.updates[2].panes.profiles.profiles.items.find(p => p.isSelected).id, 'import-5')
})

test('settings error descriptions redact POSIX, home and Windows paths', () => {
  const context = vm.createContext({})
  vm.runInContext(ts.transpileModule(declaration('presenter', 'describeSettingsError'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, context)
  const describe = message => context.describeSettingsError(new TypeError(message))
  assert.equal(describe('bad /Users/a/.radius/config.toml line 3'), 'TypeError: bad <path> line 3')
  assert.equal(describe('see ~/x/y.toml'), 'TypeError: see <path>')
  assert.equal(describe("open 'C:\\Users\\a\\config.toml'"), "TypeError: open '<path>'")
  assert.equal(describe('and/or 1/2'), 'TypeError: and/or 1/2')
  assert.equal(context.describeSettingsError('plain'), 'string: plain')
})
