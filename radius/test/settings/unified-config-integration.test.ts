import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import test from 'node:test'
import { parse } from 'smol-toml'
import { buildShortcutReference } from '../../src/shared/settings/shortcut-reference'

test('Settings, shortcuts, custom commands and legacy stores share one configuration authority', async t => {
  const root = resolve(import.meta.dirname, '../..')
  const home = mkdtempSync(join(tmpdir(), 'radius-unified-config-'))
  const userData = join(home, 'user-data'); mkdirSync(userData)
  const oldHome = process.env.RADIUS_HOME; process.env.RADIUS_HOME = home
  t.after(() => { if (oldHome === undefined) delete process.env.RADIUS_HOME; else process.env.RADIUS_HOME = oldHome; rmSync(home, { recursive: true, force: true }) })
  writeFileSync(join(userData, 'settings-preferences.json'), JSON.stringify({ themePreference: 'dark', agentCompletionSound: true }))
  writeFileSync(join(home, 'settings.toml'), '[chat]\neffort = "high"\n')
  const require = createRequire(import.meta.resolve('vite'))
  const esbuild = require('esbuild')
  const bundle = await esbuild.build({
    stdin: { contents: `export * from './src/main/features/settings/settings-preferences-store'; export * from './src/main/features/settings/radius-settings-toml'; export * from './src/main/features/settings/radius-config'; export * from './src/main/lib/keybindings/keybindings-store'; export * from './src/main/features/settings/profile-config';`, resolveDir: root },
    bundle: true, write: false, platform: 'node', format: 'cjs', tsconfig: join(root, 'tsconfig.node.json'), logLevel: 'silent',
    plugins: [{ name: 'test-electron', setup(build: { onResolve: (options: { filter: RegExp }, callback: (args: { path: string }) => unknown) => void; onLoad: (options: { filter: RegExp; namespace: string }, callback: (args: { path: string }) => unknown) => void }) {
      build.onResolve({ filter: /^(electron|@sandbox-technologies\/release-kit\/desktop|@sentry\/.*)$/ }, args => ({ path: args.path, namespace: 'fixture' }))
      build.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({ contents: args.path === 'electron'
        ? `module.exports={app:{getPath:()=>${JSON.stringify(userData)}}, session:{}};`
        : args.path.startsWith('@sentry/') ? 'module.exports = new Proxy({}, {get: () => () => undefined});'
          : 'module.exports={normalizeReleaseKitSelectableUpdateChannel:value=>value||"stable",readReleaseKitBuildMetadata:()=>({}),releaseKitProduct:input=>({appConfig:{channels:input.channels}})};' }))
    } }],
  })
  const module = { exports: {} }
  new Function('require', 'module', 'exports', bundle.outputFiles[0].text)(createRequire(join(root, 'package.json')), module, module.exports)
  const api = module.exports as typeof import('../../src/main/features/settings/settings-preferences-store') & typeof import('../../src/main/features/settings/radius-settings-toml') & typeof import('../../src/main/features/settings/radius-config') & typeof import('../../src/main/lib/keybindings/keybindings-store') & typeof import('../../src/main/features/settings/profile-config')
  assert.equal(api.getNativeSettingsPreferences().themePreference, 'dark')
  assert.equal(api.getNativeSettingsPreferences().sidebarOnRight, false)
  api.updateNativeSettingsPreferences({ sidebarOnRight: true })
  assert.equal(api.getNativeSettingsPreferences().sidebarOnRight, true)
  assert.equal((parse(readFileSync(join(home, 'config.toml'), 'utf8')).preferences as Record<string, unknown>).sidebar_on_right, true)
  assert.equal(api.getNativeSettingsPreferences().fitPdfsInSplitView, true)
  api.updateNativeSettingsPreferences({ fitPdfsInSplitView: false })
  assert.equal(api.getNativeSettingsPreferences().fitPdfsInSplitView, false)
  assert.equal((parse(readFileSync(join(home, 'config.toml'), 'utf8')).preferences as Record<string, unknown>).fit_pdfs_in_split_view, false)
  assert.throws(() => api.getRadiusConfig().update([{ path: ['preferences', 'fit_pdfs_in_split_view'], value: 'yes' }]))
  api.updateNativeSettingsPreferences({ fitPdfsInSplitView: true })
  assert.equal(api.getNativeSettingsPreferences().spaceSwipeHaptics, true)
  api.getRadiusConfig().update([{ path: ['preferences', 'animate_pane_insertion'], value: true }])
  assert.ok(!Object.hasOwn(api.getNativeSettingsPreferenceOverrides(), 'animatePaneInsertion'))
  assert.ok(!Object.hasOwn(api.getNativeSettingsPreferences(), 'animatePaneInsertion'))
  api.updateNativeSettingsPreferences({ spaceSwipeHaptics: false })
  assert.equal(api.getNativeSettingsPreferences().spaceSwipeHaptics, false)
  assert.equal((parse(readFileSync(join(home, 'config.toml'), 'utf8')).preferences as Record<string, unknown>).space_swipe_haptics, false)
  api.updateNativeSettingsPreferences({ spaceSwipeHaptics: true })
  assert.equal(api.getNativeSettingsPreferences().spaceSwipeHaptics, true)
  assert.equal(api.getNativeSettingsPreferences().enterDuringTurn, 'steer')
  api.updateNativeSettingsPreferences({ enterDuringTurn: 'queue' })
  assert.equal(api.getNativeSettingsPreferences().enterDuringTurn, 'queue')
  assert.equal((parse(readFileSync(join(home, 'config.toml'), 'utf8')).preferences as Record<string, unknown>).enter_during_turn, 'queue')
  api.updateNativeSettingsPreferences({ enterDuringTurn: 'steer' })
  assert.equal(api.getNativeSettingsPreferences().enterDuringTurn, 'steer')
  assert.equal(api.readRadiusDeclaredChatDefaults()?.intelligenceLevel, 'high')
  api.updateNativeSettingsPreferences({ themePreference: 'light' })
  api.writeRadiusDeclaredChatDefaults({ intelligenceLevel: 'low' })
  api.setKeybindingOverride('tabs.close', null)
  const file = api.getRadiusConfig()
  const terminalEntry = () => api.getBrowserKeybindingsSnapshot().commands.find(command => command.id === 'terminal.split-down')!
  if (process.platform === 'darwin') {
    assert.equal(terminalEntry().accelerator, 'Command+J')
    assert.deepEqual(terminalEntry().normalizedAlternateAccelerators, ['control+`'])
  }
  assert.ok(!api.getBrowserKeybindingsSnapshot().commands.some(command => String(command.id) === 'terminal.toggle'))
  file.update([{ path: ['shortcuts', 'terminal.split-down'], value: ['Command+Alt+J', 'Control+Alt+T'] }])
  assert.deepEqual(terminalEntry().normalizedAlternateAccelerators, ['control+alt+t'])
  api.setKeybindingOverride('terminal.split-down', null)
  assert.equal(terminalEntry().accelerator, null)
  assert.deepEqual(terminalEntry().normalizedAlternateAccelerators, [])
  api.resetKeybinding('terminal.split-down')
  assert.equal(file.path, join(home, 'config.toml'))
  assert.equal(file.read().appearance?.theme, 'light')
  assert.equal(file.read().chat?.effort, 'low')
  assert.deepEqual(file.read().shortcuts?.['tabs.close'], [])
  writeFileSync(join(userData, 'settings-preferences.json'), JSON.stringify({ themePreference: 'dark', agentCompletionSound: false }))
  assert.equal(api.getNativeSettingsPreferences().themePreference, 'light', 'legacy JSON is no longer authoritative')
  assert.equal(api.getNativeSettingsPreferences().agentCompletionSound, true)
  file.update([{ path: ['actions', 'custom'], value: [{ id: 'custom.dashboard', label: 'Dashboard', command: 'browser.open-url', args: { url: 'https://example.test', target: 'new-tab' } }] }])
  api.setKeybindingOverride('custom.dashboard', 'CommandOrControl+Shift+Alt+K')
  assert.ok(api.getBrowserKeybindingsSnapshot().commands.some(command => command.id === 'custom.dashboard' && command.accelerator))
  const reference = buildShortcutReference(api.getBrowserKeybindingsSnapshot())
  assert.equal(reference.commands.find(command => command.id === 'custom.dashboard')?.display, process.platform === 'darwin' ? '⌥⇧⌘K' : 'Ctrl+Alt+Shift+K')
  assert.equal(reference.commands.find(command => command.id === 'tabs.close')?.accelerator, null)
  if (process.platform === 'darwin') {
    api.setKeybindingOverride('help.shortcuts', 'F8')
    assert.equal(buildShortcutReference(api.getBrowserKeybindingsSnapshot()).commands.find(command => command.id === 'help.shortcuts')?.display, 'F8')
    api.resetKeybinding('help.shortcuts')
  }
  file.update([{ path: ['actions', 'overrides', 'custom.dashboard', 'visible'], value: false }])
  assert.ok(api.getBrowserKeybindingsSnapshot().commands.find(command => command.id === 'custom.dashboard')?.accelerator, 'hiding from Actions does not unbind a shortcut')
  api.writeProfilePreferences([{ id: 'default', name: 'Default', avatar: '', partition: 'persist:default', createdAtMs: 1 }], 'default')
  assert.equal(api.configuredProfile({ id: 'default', name: 'Stale', avatar: '', partition: 'persist:default', createdAtMs: 1 }).name, 'Default')
  file.update([{ path: ['profiles', 'default', 'name'], value: undefined }])
  assert.equal(api.configuredProfile({ id: 'default', name: 'Stale', avatar: '', partition: 'persist:default', createdAtMs: 1 }).name, 'Profile', 'removing a setting restores defaults, not stale cached values')
  assert.equal(parse(readFileSync(file.path, 'utf8')).version, 1)
})
