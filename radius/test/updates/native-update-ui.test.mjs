import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import console from 'node:console'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { fileURLToPath, URL } from 'node:url'
import { setTimeout, clearTimeout, setImmediate } from 'node:timers'
import ts from 'typescript'
import i18next from 'i18next'
import * as desktopUpdates from '@sandbox-technologies/release-kit/desktop'
import { createReleaseKitElectronUpdateController } from '@sandbox-technologies/release-kit/electron'

test('install capability predicate accepts actual Radius and SDK state types', {
  skip: !existsSync(new URL('../../../release-kit/packages/desktop-updates/src/electron.ts', import.meta.url))
    && 'Requires private release-kit/ workspace sources outside the standalone OSS repo',
}, () => {
  const parse = path => ts.createSourceFile(path, readFileSync(new URL(path, import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true)
  const controller = parse('../../src/main/lib/updates/update-controller.ts')
  const sdk = parse('../../../release-kit/packages/desktop-updates/src/electron.ts')
  const declaration = (source, name) => {
    const node = source.statements.find(node => node.name?.text === name)
    assert(node, `Missing production declaration: ${name}`)
    return node.getText(source)
  }
  const file = fileURLToPath(new URL('./__install-state-contract__.ts', import.meta.url))
  const code = `
    import type { BrowserShellUpdateState } from '../../src/shared/updates/contracts'
    import type { DesktopUpdateChannel, DesktopUpdatePolicyResponse, ReleaseKitBuildMetadata } from '@sandbox-technologies/release-kit/desktop'
    ${declaration(sdk, 'ReleaseKitElectronUpdateStatus')}
    ${declaration(sdk, 'ReleaseKitElectronUpdateState')}
    ${declaration(controller, 'updateStateCanInstall')}
    declare const radiusState: BrowserShellUpdateState
    declare const sdkState: ReleaseKitElectronUpdateState
    updateStateCanInstall(radiusState)
    updateStateCanInstall(sdkState)
    updateStateCanInstall({ status: 'idle' })
  `
  const options = { noEmit: true, strict: true, types: [], target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    paths: { '@sandbox-technologies/release-kit/desktop': [fileURLToPath(new URL('../../../release-kit/packages/desktop-updates/src/index.ts', import.meta.url))] } }
  const host = ts.createCompilerHost(options)
  const getSourceFile = host.getSourceFile.bind(host)
  host.getSourceFile = (name, ...args) => name === file
    ? ts.createSourceFile(name, code, ts.ScriptTarget.Latest, true)
    : getSourceFile(name, ...args)
  const diagnostics = ts.getPreEmitDiagnostics(ts.createProgram([file], options, host))
  assert.deepEqual(diagnostics.map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`), [])
})

function loadModule(path, mocks = {}, platform = 'darwin', globals = {}) {
  const source = readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8')
  const executable = ts.transpileModule(source.replaceAll('import.meta.url', JSON.stringify(import.meta.url)), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const exports = {}
  vm.runInNewContext(executable, {
    exports, console, setTimeout, clearTimeout, setInterval: () => ({ unref() {} }), clearInterval() {}, process: { platform, arch: 'arm64', env: {} },
    require(name) {
      assert.ok(name in mocks, `Unexpected dependency: ${name}`)
      return mocks[name]
    },
    ...globals,
  })
  return exports
}

const presentationModule = loadModule('shared/updates/native-update-presentation.ts')
const localeModule = loadModule('shared/i18n/locale.ts')
const enModule = loadModule('shared/i18n/locales/en.ts')
const zhCNModule = loadModule('shared/i18n/locales/zh-CN.ts')
const i18nModule = loadModule('shared/i18n/i18n.ts', {
  i18next: { default: i18next, ...i18next },
  './locale': localeModule,
  './locales/en': enModule,
  './locales/zh-CN': zhCNModule,
})
const { getNativeUpdatePresentation } = presentationModule
const initialState = {
  status: 'idle', currentVersion: '0.1.90-nightly.4', buildMetadata: { releaseChannel: 'nightly', updateChecksEnabled: true },
  updateChecksEnabled: true, channel: 'nightly', requestedChannel: 'nightly',
  canDownload: false, canInstall: false,
}
const state = (patch = {}) => ({ ...initialState, ...patch })

test('sidebar Update and Restart controls show only actionable updates, progress, or explicit dev previews', () => {
  const { getNativeSidebarUpdatePresentation: sidebar } = presentationModule
  for (const status of ['idle', 'checking', 'no-update', 'error']) {
    assert.equal(sidebar(state({ status })).visible, false, status)
  }
  const available = sidebar(state({ status: 'update-available', canDownload: true, version: 'nightly.5' }))
  assert.equal(available.visible, true)
  assert.equal(available.enabled, true)
  assert.equal(available.action, 'download-update')
  assert.equal(available.label, 'Update')
  assert.match(available.tooltip, /nightly.5/)
  assert.equal(sidebar(state({ status: 'error', canDownload: true })).label, 'Retry')
  const ready = sidebar(state({ status: 'ready-to-install', canInstall: true }))
  assert.equal(ready.label, 'Restart')
  assert.equal(ready.action, 'install-update')
  for (const status of ['downloading', 'installing']) {
    const busy = sidebar(state({ status, progress: 43 }))
    assert.equal(busy.visible, true)
    assert.equal(busy.enabled, false)
  }
  assert.equal(sidebar(state({ status: 'update-available', canDownload: true, channel: 'stable' })).visible, false)
  const preview = sidebar(state({ dev: { forceUpdateButtonVisible: true } }))
  assert.equal(preview.visible, true)
  assert.equal(preview.enabled, false, 'dev previews never install anything')
})

test('native updater presents every lifecycle state using updater capabilities', () => {
  const cases = [
    [{}, 'check-for-updates', 'Check for Updates…', true],
    [{ status: 'checking' }, 'check-for-updates', 'Checking for Updates…', false],
    [{ status: 'no-update' }, 'check-for-updates', 'Check for Updates…', true],
    [{ status: 'update-available', canDownload: true }, 'download-update', 'Update and Restart', true],
    [{ status: 'forced-update-required', canDownload: true }, 'download-update', 'Update and Restart', true],
    [{ status: 'downloading', progress: 42.6, canDownload: true }, 'check-for-updates', 'Downloading Update 43%…', false],
    [{ status: 'downloaded', canInstall: true }, 'install-update', 'Restart to Update', true],
    [{ status: 'ready-to-install', canInstall: true }, 'install-update', 'Restart to Update', true],
    [{ status: 'installing', canInstall: true }, 'check-for-updates', 'Installing Update…', false],
    [{ status: 'error', error: 'Offline' }, 'check-for-updates', 'Check for Updates…', true],
    [{ status: 'error', canDownload: true }, 'download-update', 'Retry Update and Restart', true],
  ]
  for (const [patch, action, label, enabled] of cases) {
    const result = getNativeUpdatePresentation(state(patch))
    assert.equal(result.action, action, patch.status)
    assert.equal(result.buttonLabel, label, patch.status)
    assert.equal(result.enabled, enabled, patch.status)
    const row = presentationModule.generalSettingsUpdateRow(state(patch))
    assert.equal(row.statusAccessory, undefined, patch.status)
    assert.ok(!row.reserveStatusAccessory, patch.status)
  }
})

test('native updater preserves errors, versions, and bounded progress', () => {
  assert.equal(getNativeUpdatePresentation(state({ status: 'error', error: 'Network unavailable' })).detail, 'Network unavailable')
  assert.match(getNativeUpdatePresentation(state({ status: 'no-update' })).detail, /0.1.90-nightly.4/)
  assert.match(getNativeUpdatePresentation(state({ status: 'update-available', canDownload: true, version: '0.1.90-nightly.5' })).detail, /nightly.5/)
  assert.match(getNativeUpdatePresentation(state({ status: 'downloading', progress: 120 })).buttonLabel, /100%/)
  assert.doesNotMatch(getNativeUpdatePresentation(state({ status: 'downloading', progress: NaN })).buttonLabel, /NaN/)
})

test('a cancelled restart remains actionable without hiding why it was cancelled', () => {
  const message = 'Restart cancelled. The downloaded update is ready to retry.'
  const cancelled = state({ status: 'ready-to-install', canInstall: true, version: 'nightly.5', message })
  const presentation = getNativeUpdatePresentation(cancelled)
  assert.equal(presentation.detail, message)
  assert.equal(presentation.action, 'install-update')
  assert.equal(presentation.enabled, true)
  assert.equal(presentationModule.getNativeSidebarUpdatePresentation(cancelled).tooltip, message)
  assert.equal(presentationModule.generalSettingsUpdateRow(cancelled).description, message)
  const refreshed = presentationModule.withNativeSettingsUpdateState(settingsSnapshot(), cancelled)
  assert.equal(refreshed.panes.general.rows[0].description, message)

  const failed = state({ status: 'error', canInstall: true, error: 'Unable to restart.', message })
  assert.equal(getNativeUpdatePresentation(failed).detail, failed.error)
  for (const message of [undefined, '', '   ']) {
    assert.match(getNativeUpdatePresentation(state({ canInstall: true, version: 'nightly.5', message })).detail, /nightly\.5/)
  }
})

test('disabled builds and stale channels never offer a download or install', () => {
  for (const status of ['update-available', 'downloaded', 'ready-to-install', 'error']) {
    const stale = getNativeUpdatePresentation(state({ status, channel: 'stable', canDownload: true, canInstall: true }))
    assert.equal(stale.action, 'check-for-updates')
    const disabled = getNativeUpdatePresentation(state({ status, updateChecksEnabled: false, canDownload: true, canInstall: true }))
    assert.equal(disabled.enabled, false)
    assert.equal(disabled.action, 'check-for-updates')
  }
  assert.equal(getNativeUpdatePresentation(state({ status: 'downloaded' })).action, 'check-for-updates', 'do not invent install capability')
})

function settingsSnapshot() {
  return {
    selectedPaneId: 'about', metadata: { profileId: 'personal' },
    panes: {
      chat: { id: 'chat', rows: [] },
      about: { id: 'about', rows: [{ id: 'app-version', value: initialState.currentVersion }] },
      general: { id: 'general', rows: [
        presentationModule.generalSettingsUpdateRow(initialState),
        { id: 'update-channel', menuOptions: ['stable', 'nightly', 'wrecking-ball'].map(id => ({ id, label: id, description: `${id} builds`,
          selected: id === 'stable', actionPayload: { type: 'set-update-channel', channel: id } })) },
      ] },
    },
  }
}

test('native update refresh patches only update rows and preserves channel selection', () => {
  const original = settingsSnapshot()
  const updated = presentationModule.withNativeSettingsUpdateState(original, state({ status: 'downloading', progress: 37 }))
  assert.equal(updated.panes.chat, original.panes.chat)
  assert.equal(updated.metadata, original.metadata)
  assert.equal(updated.panes.about, original.panes.about, 'update progress leaves diagnostics untouched')
  const channel = updated.panes.general.rows[1]
  assert.deepEqual(channel.menuOptions.map(option => option.selected), [false, true, false])
  assert.equal(channel.description, 'nightly builds')
  assert.equal(channel.enabled, false)
  assert.deepEqual(channel.menuOptions.map(option => option.actionPayload), original.panes.general.rows[1].menuOptions.map(option => option.actionPayload),
    'menu options keep their own channel; only the selection moves')
  assert.equal(original.panes.general.rows[1].menuOptions[0].selected, true, 'do not mutate the prior snapshot')
  const wreckingBall = presentationModule.withNativeSettingsUpdateState(original, state({ channel: 'wrecking-ball', requestedChannel: 'wrecking-ball' })).panes.general.rows[1]
  assert.deepEqual(wreckingBall.menuOptions.map(option => option.selected), [false, false, true])
  assert.equal(wreckingBall.enabled, true)
  const unlisted = presentationModule.withNativeSettingsUpdateState(original, state({ channel: 'internal', requestedChannel: 'internal' })).panes.general.rows[1]
  assert.deepEqual(unlisted.menuOptions.map(option => option.selected), [false, false, false])
  assert.equal(unlisted.description, '')
  assert.equal(updated.panes.general.rows[0].buttonLabel, 'Downloading Update 37%…')
  assert.equal(updated.panes.general.rows[0].buttonEnabled, false)
})

test('native progress refresh avoids auth probes and slow snapshots cannot rewind updater state', async () => {
  let current = state()
  const builds = []
  const published = []
  let closed = false
  const { MacNativeSettingsPresenter } = loadModule('main/features/settings/settings-presenter.ts', {
    './settings-snapshot-builder': { buildNativeSettingsSnapshot: () => new Promise(resolve => builds.push(resolve)) },
    '@main/lib/updates/update-controller': { getBrowserShellUpdateState: () => current },
    '@shared/updates/native-update-presentation': presentationModule,
  })
  const presenter = new MacNativeSettingsPresenter({ bridge: {
    showWindow: snapshot => { published.push(snapshot); return true },
    updateWindow: snapshot => { published.push(snapshot); return true },
    closeWindow: () => { closed = true },
  } })
  presenter.show({ section: 'about' })
  builds[0](settingsSnapshot())
  await new Promise(setImmediate)
  assert.equal(builds.length, 2, 'one initial read and one deferred auth refresh')
  for (const progress of [1, 20, 50, 99]) {
    current = state({ status: 'downloading', progress })
    presenter.refreshUpdateState(current)
  }
  assert.equal(builds.length, 2, 'progress must not schedule additional auth probes')
  current = state({ status: 'ready-to-install', canInstall: true })
  presenter.refreshUpdateState(current)
  builds[1](settingsSnapshot())
  await new Promise(setImmediate)
  assert.equal(published.at(-1).panes.general.rows[0].actionPayload.type, 'install-update')
  current = state({ status: 'no-update' })
  presenter.refreshUpdateState(current, true)
  assert.equal(published.at(-1).showUpToDateToast, true)
  presenter.refreshUpdateState(current)
  assert.equal(published.at(-1).showUpToDateToast, undefined, 'a background refresh cannot replay the confirmation')
  presenter.close()
  const count = published.length
  presenter.refreshUpdateState(state({ status: 'no-update' }))
  assert.equal(published.length, count, 'closed Settings must not reopen on updater events')
  assert.equal(closed, true)
})

function controllerHarness(initial = state(), runtime = { enabled: false, idleSeconds: 0 }, {
  telemetryDisabled = false, start = true, loadError, factoryError, startError, preferredChannel, onStart, ready = false, download, check,
} = {}) {
  let current = initial
  let options
  let loads = 0
  let starts = 0
  let constructions = 0
  let stops = 0
  let intervals = 0
  const lifecycle = new Map()
  const autoUpdater = {}
  const product = desktopUpdates.releaseKitProduct({ key: 'radiusbrowser', appId: 'radiusbrowser', displayName: 'Radius Browser', productName: 'Radius',
    bundleId: 'com.inspector.updater-lazy-unit', channels: { stable: { public: true, requireConfirmation: true }, nightly: { public: true }, 'wrecking-ball': { public: true }, internal: { public: false } } })
  let settleInstall
  const calls = []
  const progress = [], prompts = []
  const publish = (patch) => {
    current = { ...current, ...patch }
    options.onState(current)
    return current
  }
  const result = () => ({ ok: true, state: current })
  const sdk = {
    getState: () => current,
    start() { starts++; if (startError) throw startError; onStart?.(() => lifecycle.get('will-quit')?.()) },
    stop() { stops++ },
    async checkManually(input) {
      calls.push(['check', input])
      if (check) return check({ publish, result, prompt: patch => options.ui.onPrompt({ ...current, ...patch }, { manual: true }) })
      publish({ status: 'checking' })
      publish({ status: 'update-available', canDownload: true, version: '0.1.90-nightly.5' })
      return result()
    },
    async download(input) {
      calls.push(['download', input])
      if (download) return download({ publish, result, prompt: patch => options.ui.onPrompt({ ...current, ...patch }, { manual: true }) })
      publish({ status: 'downloading', canDownload: false })
      publish({ status: 'ready-to-install', canInstall: true })
      return result()
    },
    install(input) {
      settleInstall = input?.onSettled
      calls.push(['install'])
      publish({ status: 'installing', canInstall: false, installInProgress: true })
      return result()
    },
  }
  const controller = loadModule('main/lib/updates/update-controller.ts', {
    electron: {
      app: { getVersion: () => current.currentVersion, isReady: () => ready, once(name, callback) { lifecycle.set(name, callback) },
        focus() { calls.push(['focus']) }, quit() { calls.push(['quit']) } },
      BrowserWindow: { getAllWindows: () => [], getFocusedWindow: () => null },
      dialog: { async showMessageBox(_parent, options) { prompts.push(options); return { response: 1 } } },
      ipcMain: { handle() {} },
      powerMonitor: { getSystemIdleTime: () => runtime.idleSeconds },
    },
    'node:module': { createRequire: () => name => {
      assert.equal(name, 'electron-updater')
      loads++
      if (loadError) throw loadError
      return { autoUpdater }
    } },
    '@sandbox-technologies/release-kit/desktop': desktopUpdates,
    '@sandbox-technologies/release-kit/electron': {
      createReleaseKitElectronProductUpdates(_product, input) {
        constructions++
        if (factoryError) throw factoryError
        options = input
        return sdk
      },
      truncateReleaseKitElectronUpdateDetail: detail => detail,
    },
    '@shared/updates/contracts': {},
    '@shared/updates/native-update-presentation': presentationModule,
    '@main/features/settings/settings-preferences-store': {
      getNativeSettingsPreferences: () => ({ updateAutomatically: runtime.enabled }),
      getNativeSettingsPreferenceOverrides: () => ({ updateChannel: preferredChannel }),
    },
    '@main/features/settings/general-runtime-policy': loadModule('main/features/settings/general-runtime-policy.ts'),
    '@main/lib/build-metadata': { getRadiusBrowserBuildMetadata: () => current.buildMetadata },
    '@main/lib/observability/telemetry-switch': { telemetryDisabled: () => telemetryDisabled },
    '@main/lib/install-id': { getInstallId: () => 'test-install' },
    '@main/lib/observability/operation': { observeOperation: (_name, operation) => operation() },
    '@main/lib/observability/sentry-runtime': { withSentryMain() {} },
    '@main/lib/workos-auth/scoped-vm-session': { resolveActiveScopedVmClaims: () => null },
    './release-kit-product': { radiusReleaseKitProduct: product },
    './update-progress-window': { syncUpdateProgressWindow(next, options) { progress.push({ status: next.status, show: options?.showProgress === true }) } },
  }, 'darwin', { setInterval: () => { intervals++; return { unref() {} } } })
  if (start) controller.setupBrowserShellAutoUpdater()
  return { controller, publish, calls, progress, prompts, settleInstall: next => settleInstall?.(next), installSettlement: () => settleInstall, updaterOptions: () => options, autoUpdater, product,
    counts: () => ({ loads, starts, constructions }), quit: () => lifecycle.get('will-quit')?.(), stops: () => stops,
    intervals: () => intervals }
}

test('native boot state, channels, subscriptions, preferences and unused cancellation never load the updater', () => {
  const fixture = controllerHarness(undefined, undefined, { start: false })
  const { controller } = fixture
  const unsubscribe = controller.onBrowserShellUpdateStateChanged(() => {})
  assert.equal(controller.getBrowserShellUpdateState().status, 'idle')
  assert.ok(controller.getBrowserShellUpdateChannelOptions().length > 0)
  assert.equal(controller.getBrowserShellUpdateChannelLabel('nightly'), 'Early Access')
  assert.equal(controller.getBrowserShellUpdateChannelLabel('stable'), 'Stable')
  assert.equal(controller.getBrowserShellUpdateChannelLabel('wrecking-ball'), 'Wrecking Ball')
  controller.refreshAutomaticUpdateSettings()
  controller.setBrowserShellDevUpdateButtonOverride(true)
  controller.cancelBrowserShellUpdateRestart()
  unsubscribe()
  assert.deepEqual(fixture.counts(), { loads: 0, starts: 0, constructions: 0 })
})

test('lightweight initial state and channels agree with the real SDK controller for every release lane and preference', () => {
  for (const releaseChannel of ['stable', 'nightly', 'wrecking-ball', 'internal']) {
    for (const preferredChannel of [undefined, 'stable', 'nightly', 'wrecking-ball', 'internal', 'invalid']) {
      for (const enabled of [false, true]) {
        const fixture = controllerHarness(state({ buildMetadata: { schemaVersion: 1, appId: 'radiusbrowser', releaseChannel,
          releaseLane: 'production', releaseKitUrl: 'https://release-kit.dev', updateChecksEnabled: enabled } }), undefined,
        { start: false, preferredChannel })
        const actual = fixture.controller.getBrowserShellUpdateState()
        const sdk = createReleaseKitElectronUpdateController({
          app: { isPackaged: true }, autoUpdater: {},
          appId: fixture.product.appId, appBundleId: fixture.product.bundleId, appConfig: fixture.product.appConfig,
          buildMetadata: actual.buildMetadata, currentVersion: () => actual.currentVersion, platform: 'darwin', arch: 'arm64',
          getPreferredChannel: () => preferredChannel,
        })
        const core = { ...actual }
        delete core.dev
        assert.deepEqual(JSON.parse(JSON.stringify(core)), sdk.getState())
        assert.deepEqual(fixture.controller.getBrowserShellUpdateChannelOptions(), sdk.getChannelOptions())
        assert.deepEqual(fixture.counts(), { loads: 0, starts: 0, constructions: 0 })
      }
    }
  }
})

test('first command and later setup share one real updater object and start only once', async () => {
  const runtime = { enabled: true, idleSeconds: 0 }
  const fixture = controllerHarness(undefined, runtime, { start: false })
  const { controller } = fixture
  const one = controller.runBrowserShellNativeUpdateAction()
  assert.equal(one, controller.runBrowserShellNativeUpdateAction())
  await one
  assert.equal(fixture.updaterOptions().autoUpdater, fixture.autoUpdater)
  controller.setupBrowserShellAutoUpdater()
  controller.setupBrowserShellAutoUpdater()
  assert.deepEqual(fixture.counts(), { loads: 1, starts: 1, constructions: 1 })
  assert.equal(fixture.autoUpdater.autoInstallOnAppQuit, true)
  runtime.enabled = false
  controller.refreshAutomaticUpdateSettings()
  assert.equal(fixture.autoUpdater.autoInstallOnAppQuit, false)
})

test('disabled builds still start SDK cleanup at setup, not at module evaluation', () => {
  const fixture = controllerHarness(undefined, undefined, { start: false, telemetryDisabled: true })
  assert.equal(fixture.controller.getBrowserShellUpdateState().updateChecksEnabled, false)
  assert.equal(fixture.counts().loads, 0)
  fixture.controller.setupBrowserShellAutoUpdater()
  assert.equal(fixture.updaterOptions().state.buildMetadata.updateChecksEnabled, false)
  assert.deepEqual(fixture.counts(), { loads: 1, starts: 1, constructions: 1 })
})

for (const failure of ['loadError', 'factoryError', 'startError']) {
  test(`${failure} is explicit and cannot replay partial initialization`, async () => {
    const error = new Error('updater unavailable')
    const fixture = controllerHarness(undefined, undefined, { start: false, [failure]: error })
    for (let i = 0; i < 2; i++) await assert.rejects(fixture.controller.checkForBrowserShellUpdatesManually(), candidate => candidate === error)
    assert.deepEqual(fixture.counts(), { loads: 1, starts: failure === 'startError' ? 1 : 0, constructions: failure === 'loadError' ? 0 : 1 })
    assert.equal(fixture.controller.getBrowserShellUpdateState().status, 'idle')
  })
}

test('deferred registration is cheap, quit does not load, and late startup cannot resurrect the service', async () => {
  const fixture = controllerHarness(undefined, undefined, { start: false })
  fixture.controller.setupBrowserShellAutoUpdater({ deferStartup: true })
  assert.equal(fixture.counts().loads, 0)
  fixture.quit()
  fixture.controller.startBrowserShellAutoUpdater()
  await assert.rejects(fixture.controller.checkForBrowserShellUpdatesManually(), /disposed/)
  assert.deepEqual(fixture.counts(), { loads: 0, starts: 0, constructions: 0 })
})

test('deferred setup installs restart policy before a first-use update command', async () => {
  const fixture = controllerHarness(state({ status: 'ready-to-install', canInstall: true }), undefined, { start: false })
  let prepared = 0
  fixture.controller.setupBrowserShellAutoUpdater({ deferStartup: true, beforeInstall: () => { prepared++; return false } })
  assert.equal(fixture.counts().loads, 0)
  const result = await fixture.controller.installBrowserShellUpdate()
  assert.equal(result.ok, false)
  assert.equal(prepared, 1)
  assert.equal(fixture.calls.length, 0, 'veto must precede installer')
  fixture.controller.startBrowserShellAutoUpdater()
  assert.deepEqual(fixture.counts(), { loads: 1, starts: 1, constructions: 1 })
  fixture.quit()
  assert.equal(fixture.stops(), 1)
})

test('quit reentered during SDK startup cannot leave an automatic timer or allow a later command', async () => {
  const fixture = controllerHarness(undefined, undefined, { start: false, onStart: quit => quit() })
  fixture.controller.setupBrowserShellAutoUpdater({ deferStartup: true })
  fixture.controller.startBrowserShellAutoUpdater()
  assert.equal(fixture.intervals(), 0)
  await assert.rejects(fixture.controller.checkForBrowserShellUpdatesManually(), /disposed/)
  assert.equal(fixture.counts().starts, 1)
})

test('production registers update restart controls before restore and starts the SDK only after restoration', () => {
  const source = readFileSync(new URL('../../src/main/index.ts', import.meta.url), 'utf8')
  const file = ts.createSourceFile('main.ts', source, ts.ScriptTarget.Latest, true)
  const calls = new Map()
  const visit = node => {
    if (ts.isCallExpression(node)) {
      const name = node.expression.getText(file)
      if (['setupBrowserShellAutoUpdater', 'startBrowserShellAutoUpdater', 'restoreStartupNuxOrInitialBrowserWindows'].includes(name)) {
        assert.equal(calls.has(name), false, `ambiguous lifecycle owner: ${name}`)
        calls.set(name, node)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  const setup = calls.get('setupBrowserShellAutoUpdater')
  const restore = calls.get('restoreStartupNuxOrInitialBrowserWindows')
  const start = calls.get('startBrowserShellAutoUpdater')
  assert.ok(setup && restore && start)
  assert.ok(setup.pos < restore.pos && restore.pos < start.pos)
  assert.ok(ts.isAwaitExpression(restore.parent), 'SDK startup must wait for actual restore, not just its dispatch')
  assert.ok(setup.arguments[0].properties.some(property => property.name?.getText(file) === 'deferStartup' && property.initializer?.kind === ts.SyntaxKind.TrueKeyword))
})

const turn = () => new Promise(setImmediate)
function pendingDownload() {
  let finish
  const download = async ({ publish, result, prompt }) => {
    publish({ status: 'downloading', canDownload: false })
    const ok = await new Promise(resolve => { finish = ok => {
      if (ok) publish({ status: 'ready-to-install', canInstall: true })
      else {
        publish({ status: 'error', error: 'Download offline', canDownload: true })
        prompt({}) // SDK incorrectly calls every failed transfer manual.
      }
      resolve(ok)
    } })
    return { ...result(), ok, ...(!ok ? { error: 'Download offline' } : {}) }
  }
  return { download, finish: ok => finish(ok) }
}

test('background download success/error stays silent, including late SDK manual prompts', async () => {
  for (const ok of [true, false]) {
    const pending = pendingDownload()
    const h = controllerHarness(state({ canDownload: true }), { enabled: true }, { ready: true, download: pending.download })
    const action = h.controller.downloadBrowserShellUpdate({ installAfterDownload: false, intent: 'background' })
    await turn(); pending.finish(ok); await action; await turn()
    h.updaterOptions().ui.onPrompt(state({ status: 'error', error: 'Late recovery error' }), { manual: true })
    assert.equal(h.progress.some(p => p.show), false)
    assert.equal(h.prompts.length, 0)
    assert.equal(h.calls.some(([name]) => name === 'focus'), false)
  }
})

test('explicit download shows progress and its error even with automatic updates enabled', async () => {
  const pending = pendingDownload()
  const h = controllerHarness(state({ canDownload: true }), { enabled: true }, { ready: true, download: pending.download })
  const action = h.controller.downloadBrowserShellUpdate({ installAfterDownload: false })
  await turn()
  assert(h.progress.some(p => p.status === 'downloading' && p.show))
  pending.finish(false); await action; await turn()
  assert.equal(h.prompts.length, 1)
  assert.match(h.prompts[0].detail, /Download offline/)
})

test('manual joins promote one background download; background joins and checks cannot demote it', async () => {
  const pending = pendingDownload()
  const h = controllerHarness(state({ canDownload: true }), { enabled: true }, { ready: true, download: pending.download,
    check: async ({ result }) => result() })
  const background = h.controller.downloadBrowserShellUpdate({ installAfterDownload: false, intent: 'background' })
  await turn()
  await h.controller.checkForBrowserShellUpdatesManually({ showNativePrompt: false })
  assert.equal(h.progress.some(p => p.show), false, 'Check alone must not promote the transfer')
  const manual = h.controller.downloadBrowserShellUpdate({ installAfterDownload: false })
  const secondBackground = h.controller.downloadBrowserShellUpdate({ installAfterDownload: false, intent: 'background' })
  await h.controller.checkForBrowserShellUpdatesManually({ showNativePrompt: false })
  assert.equal(h.progress.at(-1).show, true)
  assert.equal(h.calls.filter(([name]) => name === 'download').length, 1)
  pending.finish(true)
  assert((await Promise.all([background, manual, secondBackground])).every(result => result.state.canInstall))
  assert.equal(h.progress.at(-1).show, false, 'Completed intent must not leak into another download')
  h.publish({ status: 'downloading' }); assert.equal(h.progress.at(-1).show, false)
})

test('a manual Check during a background failure presents only its own result', async () => {
  const pending = pendingDownload()
  let completeCheck
  const h = controllerHarness(state({ canDownload: true }), { enabled: true }, { ready: true, download: pending.download,
    check: () => new Promise(resolve => { completeCheck = () => resolve({ ok: true, state: state({ status: 'no-update' }) }) }) })
  const background = h.controller.downloadBrowserShellUpdate({ installAfterDownload: false, intent: 'background' })
  await turn()
  const check = h.controller.checkForBrowserShellUpdatesManually()
  pending.finish(false); await background; await turn()
  assert.equal(h.prompts.length, 0)
  completeCheck(); await check; await turn()
  assert.equal(h.prompts.length, 1)
  assert.equal(h.prompts[0].message, 'Radius is up to date')
})

test('background joins cannot hide a manual transfer or install before its shared completion', async () => {
  for (const firstIntent of ['user', 'background']) {
    const pending = pendingDownload()
    const h = controllerHarness(state({ canDownload: true }), { enabled: true }, { ready: true, download: pending.download })
    h.controller.setupBrowserShellAutoUpdater({ beforeInstall: async () => { h.calls.push(['prepare']) } })
    const first = h.controller.downloadBrowserShellUpdate({ intent: firstIntent, installAfterDownload: false })
    await turn()
    const manual = h.controller.downloadBrowserShellUpdate()
    const anotherManual = h.controller.downloadBrowserShellUpdate()
    const background = h.controller.downloadBrowserShellUpdate({ intent: 'background', installAfterDownload: false })
    await turn()
    assert.equal(h.progress.at(-1).show, true)
    assert.equal(h.calls.filter(([name]) => name === 'download').length, 1)
    assert.equal(h.calls.some(([name]) => name === 'prepare' || name === 'install'), false)
    pending.finish(true)
    await Promise.all([first, manual, anotherManual, background])
    assert.equal(h.calls.filter(([name]) => name === 'prepare').length, 1)
    assert.equal(h.calls.filter(([name]) => name === 'install').length, 1)
  }
})

test('failed manual intent is retired before the next background transfer', async () => {
  const pending = pendingDownload()
  const h = controllerHarness(state({ canDownload: true }), { enabled: true }, { ready: true, download: pending.download })
  const manual = h.controller.downloadBrowserShellUpdate({ installAfterDownload: false })
  await turn(); pending.finish(false); await manual; await turn()
  assert.equal(h.prompts.length, 1)
  h.progress.length = 0
  const background = h.controller.downloadBrowserShellUpdate({ installAfterDownload: false, intent: 'background' })
  await turn(); pending.finish(false); await background; await turn()
  assert.equal(h.progress.some(p => p.show), false)
  assert.equal(h.prompts.length, 1)
})

test('explicit install recovery errors retain their intent after state cleanup', async () => {
  const h = controllerHarness(state({ canInstall: true }), { enabled: true }, { ready: true })
  // Simulate the real SDK's delayed install lifecycle and same-state prompt.
  h.controller.setupBrowserShellAutoUpdater({ beforeInstall: async () => {} })
  await h.controller.installBrowserShellUpdate()
  const failed = h.publish({ status: 'error', installInProgress: false, error: 'Integrity failed' })
  h.settleInstall(failed)
  h.updaterOptions().ui.onPrompt(failed, { manual: true })
  assert.equal(h.prompts.length, 1)
  assert.match(h.prompts[0].detail, /Integrity failed/)
})

test('install recovery owns its error across concurrent check transitions, then retires intent', async () => {
  for (const checkStatus of ['checking', 'no-update', 'error']) {
    const h = controllerHarness(state({ canInstall: true }), { enabled: true }, { ready: true })
    h.controller.setupBrowserShellAutoUpdater({ beforeInstall: async () => {} })
    await h.controller.installBrowserShellUpdate()
    // SDK recovery has cancelled its install timer and is awaiting cache I/O.
    const unrelated = h.publish({ status: checkStatus, installInProgress: false,
      error: checkStatus === 'error' ? 'Check offline' : undefined })
    h.updaterOptions().ui.onPrompt(unrelated, {})
    assert.equal(h.prompts.length, 0, 'The check must not inherit install intent')
    const failed = h.publish({ status: 'error', installInProgress: false, error: 'Integrity failed' })
    h.settleInstall(failed)
    h.updaterOptions().ui.onPrompt(failed, { manual: true })
    assert.equal(h.prompts.length, 1, checkStatus)
    await turn()
    h.updaterOptions().ui.onPrompt(failed, { manual: true })
    assert.equal(h.prompts.length, 1, 'A terminal error marker is consumed once')
    h.publish({ status: 'downloading', error: undefined })
    assert.equal(h.progress.at(-1).show, false, 'Settled install intent must not authorize another transfer')
  }
})

test('SDK forced-update-required errors preserve existing downloadable and unavailable behavior', async () => {
  for (const canDownload of [true, false]) {
    const h = controllerHarness(state(), { enabled: true }, { ready: true })
    h.updaterOptions().ui.onPrompt(state({ status: 'forced-update-required', forced: true,
      canDownload, error: 'Required update failed' }), { manual: true })
    assert.equal(h.prompts.length, canDownload ? 1 : 0)
    if (canDownload) {
      assert.equal(h.prompts[0].message, 'Update required')
      assert.deepEqual(Array.from(h.prompts[0].buttons), ['Update and Restart', 'Quit'])
    }
    await turn()
    assert.equal(h.calls.some(([name]) => name === 'quit'), canDownload)
  }
})

test('cancelled install ownership cannot leak into a background retry or a later attempt', async () => {
  const h = controllerHarness(state({ canInstall: true }), { enabled: true, idleSeconds: 3600 }, { ready: true })
  h.controller.setupBrowserShellAutoUpdater({ beforeInstall: async () => true, canInstallAutomatically: () => true })
  await h.controller.installBrowserShellUpdate()
  const firstSettlement = h.installSettlement()
  const cancelled = h.publish({ status: 'ready-to-install', canInstall: true, installInProgress: false, error: undefined })
  firstSettlement(cancelled)
  await h.controller.installBrowserShellUpdate({ automatic: true })
  const late = state({ status: 'error', error: 'Late old install error', installInProgress: false })
  firstSettlement(late)
  h.updaterOptions().ui.onPrompt(late, { manual: true })
  assert.equal(h.prompts.length, 0)
  const failed = h.publish({ status: 'error', error: 'Automatic retry failed', installInProgress: false })
  h.settleInstall(failed)
  h.updaterOptions().ui.onPrompt(failed, { manual: true })
  assert.equal(h.prompts.length, 0)
  h.publish({ status: 'ready-to-install', canInstall: true, error: undefined })
  await h.controller.installBrowserShellUpdate()
  const manualFailure = h.publish({ status: 'error', error: 'New manual retry failed', installInProgress: false })
  h.settleInstall(manualFailure)
  h.updaterOptions().ui.onPrompt(manualFailure, { manual: true })
  assert.equal(h.prompts.length, 1)
  assert.match(h.prompts[0].detail, /New manual retry failed/)
})

test('progress window requires explicit presentation and ignores a late ready callback after dismissal', () => {
  const windows = []
  const parent = { isDestroyed: () => false, isVisible: () => true,
    getBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }) }
  class Window extends EventEmitter {
    static getAllWindows() { return [parent] }
    constructor(options) {
      super(); this.options = options; this.destroyed = false; this.shown = false
      this.webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {}, executeJavaScript: async () => {} })
      windows.push(this)
    }
    isDestroyed() { return this.destroyed }
    getParentWindow() { return parent }
    isVisible() { return this.shown }
    async loadURL() {}
    showInactive() { this.shown = true }
    close() { this.destroyed = true; this.emit('closed') }
  }
  const { syncUpdateProgressWindow: sync } = loadModule('main/lib/updates/update-progress-window.ts', {
    electron: { app: { getAppPath: () => '' }, BrowserWindow: Window, nativeTheme: {}, screen: {
      getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
    } },
    fs: { existsSync: () => false }, path: { join: (...parts) => parts.join('/') },
    '@main/lib/browser-shell-windows': { findHostBrowserShellWindow: () => parent },
  })
  const downloading = state({ status: 'downloading' })
  sync(downloading); assert.equal(windows.length, 0)
  sync(downloading, { showProgress: true }); assert.equal(windows.length, 1)
  sync(downloading, { showProgress: false })
  windows[0].webContents.emit('did-finish-load')
  assert.equal(windows[0].shown, false)
  sync(downloading, { showProgress: true })
  windows[1].webContents.emit('did-finish-load')
  assert.equal(windows[1].shown, true)
  sync(state({ status: 'ready-to-install' }), { showProgress: true })
  assert.equal(windows[1].destroyed, true)
})

test('forced error policy retains prompt authority without optional user intent', async () => {
  const h = controllerHarness(state(), { enabled: true }, { ready: true })
  h.updaterOptions().ui.onPrompt(state({ status: 'error', forced: true, canDownload: true, error: 'Required update failed' }), {})
  assert.equal(h.prompts.length, 1)
})

test('native actions check nightly, download, preserve the session, then install exactly once', async () => {
  const { controller, calls } = controllerHarness()
  controller.setupBrowserShellAutoUpdater({ beforeInstall: async () => { calls.push(['prepare-session']) } })
  const states = []
  const unsubscribe = controller.onBrowserShellUpdateStateChanged((next) => states.push(next.status))
  await controller.runBrowserShellNativeUpdateAction({ expectedAction: 'check-for-updates', showNativePrompt: false })
  assert.equal(calls[0][0], 'check')
  assert.equal(calls[0][1].showNativePrompt, false)
  const first = controller.runBrowserShellNativeUpdateAction({ expectedAction: 'download-update' })
  const duplicate = controller.runBrowserShellNativeUpdateAction({ expectedAction: 'download-update' })
  assert.equal(first, duplicate)
  await first
  assert.deepEqual(calls.map(([action]) => action), ['check', 'download', 'prepare-session', 'install'])
  assert.equal(calls[1][1].installAfterDownload, false, 'session preservation must precede install')
  assert.equal(controller.getBrowserShellUpdateState().channel, 'nightly')
  assert.equal(controller.getBrowserShellUpdateState().requestedChannel, 'nightly')
  assert.ok(states.includes('checking'))
  assert.ok(states.includes('ready-to-install'))
  unsubscribe()
})

test('the telemetry switch turns off update checks, which report the install to Release Kit', () => {
  const enabled = controllerHarness(state({ buildMetadata: { releaseChannel: 'nightly', updateChecksEnabled: true } }))
  assert.equal(enabled.updaterOptions().state.buildMetadata.updateChecksEnabled, true)
  const disabled = controllerHarness(state({ buildMetadata: { releaseChannel: 'nightly', updateChecksEnabled: true } }), undefined, { telemetryDisabled: true })
  assert.equal(disabled.updaterOptions().state.buildMetadata.updateChecksEnabled, false)
})

test('ready updates install without a second check or download', async () => {
  const { controller, calls } = controllerHarness(state({ status: 'ready-to-install', canInstall: true }))
  await controller.runBrowserShellNativeUpdateAction({ expectedAction: 'install-update' })
  assert.deepEqual(calls.map(([action]) => action), ['install'])
})

test('stale native clicks, disabled builds, and busy states cannot start an update', async () => {
  for (const patch of [
    { status: 'checking' }, { status: 'downloading' }, { status: 'installing' },
    { updateChecksEnabled: false }, { channel: 'stable', canDownload: true },
    { status: 'ready-to-install', canInstall: true },
  ]) {
    const { controller, calls } = controllerHarness(state(patch))
    const result = await controller.runBrowserShellNativeUpdateAction({ expectedAction: 'download-update' })
    assert.equal(result.ok, false)
    assert.equal(calls.length, 0)
  }
})

test('native state subscriptions unsubscribe', () => {
  const { controller, publish } = controllerHarness()
  const observed = []
  const unsubscribe = controller.onBrowserShellUpdateStateChanged((next) => observed.push(next.status))
  publish({ status: 'checking' })
  unsubscribe()
  publish({ status: 'no-update' })
  assert.deepEqual(observed, ['checking'])
})

for (const platform of ['darwin', 'win32']) {
  test(`${platform} application menu updates work without renderer chrome or a browser window`, () => {
    let menu
    let current = state()
    let clicks = 0
    const findUpdate = (items) => items.flatMap((item) => [item, ...(Array.isArray(item.submenu) ? item.submenu : [])])
      .find((item) => item.id === 'radius-update')
    const module = loadModule('main/lib/application-menu.ts', {
      electron: {
        app: { getName: () => 'Radius' },
        Menu: {
          buildFromTemplate: (items) => ({ items, getMenuItemById: () => findUpdate(items) }),
          setApplicationMenu: (value) => { menu = value },
          getApplicationMenu: () => menu,
        },
      },
      '@main/lib/browser-shortcuts': {},
      '@main/features/browser-harness/page-session/synthetic-key-log': { recentSyntheticKeys: () => [] },
      '@main/lib/keybindings/keybindings-store': { getEffectiveShortcutEntries: () => [] },
      '@main/lib/replay/replay-menu': {},
      '@main/lib/chat/chat-history-menu-groups': {},
      '@shared/i18n': i18nModule,
      '@shared/updates/native-update-presentation': presentationModule,
    }, platform)
    module.installApplicationMenu({
      getUpdateState: () => current, runUpdateAction: () => { clicks++ },
      getFocusedProfileId: () => null, isDefaultBrowser: () => false, listProfiles: () => [],
    })
    const item = findUpdate(menu.items)
    assert.equal(item.label, 'Check for Updates…')
    item.click()
    assert.equal(clicks, 1)
    for (const patch of [{ status: 'checking' }, { status: 'update-available', canDownload: true }, { status: 'ready-to-install', canInstall: true }]) {
      current = state(patch)
      module.syncApplicationUpdateMenu(current)
      assert.equal(item.label, getNativeUpdatePresentation(current).buttonLabel)
      assert.equal(item.enabled, getNativeUpdatePresentation(current).enabled)
    }
  })
}

test('failed session preparation aborts installation', async () => {
  const { controller, calls } = controllerHarness(state({ status: 'ready-to-install', canInstall: true }))
  controller.setupBrowserShellAutoUpdater({ beforeInstall: async () => { throw new Error('snapshot failed') } })
  await assert.rejects(controller.installBrowserShellUpdate(), /snapshot failed/)
  assert.equal(calls.some(([action]) => action === 'install'), false)
})

test('global modal cancellation keeps the downloaded update and never arms quit', async () => {
  const { controller, calls, publish } = controllerHarness()
  let cleaned = false
  publish({ status: 'ready-to-install', canInstall: true })
  controller.setupBrowserShellAutoUpdater({
    beforeInstall: async () => false,
    cancelInstall: () => { cleaned = true },
    armRestartWindowCloseGuard: () => { assert.fail('Cancel must not arm native quit') },
  })
  const result = await controller.installBrowserShellUpdate()
  assert.equal(result.ok, false)
  assert.match(result.error, /cancelled/)
  assert.equal(result.state.canInstall, true)
  assert.equal(calls.some(([action]) => action === 'install'), false)
  assert.equal(cleaned, true, 'Discard any restore marker saved before cancellation')
})

for (const change of ['activity', 'disabled', 'busy']) {
  test(`automatic restart rechecks ${change} after saving the session`, async () => {
    const runtime = { enabled: true, idleSeconds: 300 }
    let busy = false
    let cancelled = false
    const { controller, calls } = controllerHarness(state({ status: 'ready-to-install', canInstall: true }), runtime)
    controller.setupBrowserShellAutoUpdater({
      canInstallAutomatically: () => !busy,
      cancelInstall: () => { cancelled = true },
      beforeInstall: async () => {
        if (change === 'activity') runtime.idleSeconds = 0
        if (change === 'disabled') runtime.enabled = false
        if (change === 'busy') busy = true
      },
    })
    const result = await controller.installBrowserShellUpdate({ automatic: true })
    assert.equal(result.ok, false)
    assert.equal(cancelled, true)
    assert.equal(calls.some(([action]) => action === 'install'), false)
  })
}
