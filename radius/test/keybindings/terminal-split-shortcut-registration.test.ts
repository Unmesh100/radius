import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import test from 'node:test'
import ts from 'typescript'
import * as contracts from '../../src/shared/shortcuts/contracts.ts'

// Execute the production registration/dispatch module with only its Electron
// and host boundaries replaced. No global shortcuts are registered on this Mac.
const executable = ts.transpileModule(readFileSync(
  new URL('../../src/main/lib/browser-shortcuts.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText

for (const [shortcutId, defaultKey, remappedKey] of [
  ['terminal.split-down', 'Command+J', 'Command+Alt+J'],
  ['tabs.split-right', 'Command+D', 'Command+Alt+D'],
  ['tabs.split-down', 'Command+Shift+D', 'Command+Alt+Shift+D'],
  ['tabs.focus-pane-above', 'Command+Alt+Up', 'Command+Alt+Shift+Up'],
  ['tabs.focus-pane-below', 'Command+Alt+Down', 'Command+Alt+Shift+Down'],
  ['tabs.focus-previous-pane', 'Control+Alt+Left', 'Control+Alt+Shift+Left'],
  ['tabs.focus-next-pane', 'Control+Alt+Right', 'Control+Alt+Shift+Right'],
  ['help.shortcuts', 'Command+Shift+/', 'F8'],
] as const) {
test(`main ${defaultKey} registration targets ${shortcutId} and respects focus, remapping and disable`, () => {
  const registered = new Map<string, () => void>()
  const sent: Array<{ channel: string; payload: { id: string } }> = []
  let focused = true
  let split = true
  let scopeChanged: (() => void) | undefined
  let surfaceAllowed = true
  let accelerator: string | null = defaultKey
  let alternateOverrides: string[] | undefined
  const owner = { id: 7, isDestroyed: () => false,
    webContents: { id: 70, send: (channel: string, payload: { id: string }) => sent.push({ channel, payload }) } }
  const entries = () => ([shortcutId, 'bookmark.toggle'] as const).map(id => ({
    ...contracts.getShortcut(id)!,
    accelerator: id === shortcutId ? accelerator : contracts.getDefaultShortcutAccelerator(id, 'darwin'),
    defaultAccelerator: contracts.getDefaultShortcutAccelerator(id, 'darwin'),
    normalizedAlternateAccelerators: id === shortcutId ? alternateOverrides : undefined,
    conflictPolicy: 'radius-first',
  }))
  const modules: Record<string, unknown> = {
    './keybindings/split-pane-shortcut-scope': {
      hasSplitPaneShortcutScope: (id: number) => id === owner.webContents.id && split,
      onSplitPaneShortcutScopeChanged: (listener: () => void) => { scopeChanged = listener; return () => {} },
    },
    electron: { app: { isPackaged: true, on: () => {} },
      BrowserWindow: { getFocusedWindow: () => focused ? owner : null },
      globalShortcut: {
        isRegistered: (key: string) => registered.has(key),
        register: (key: string, handler: () => void) => { registered.set(key, handler); return true },
        unregister: (key: string) => registered.delete(key),
      } },
    '@shared/shortcuts/contracts': {
      ...contracts,
      // Imported functions retain the test runner's platform, not the VM's.
      // Keep this macOS registration fixture portable on Linux CI as well.
      isShortcutEnabledOnPlatform: (shortcut: contracts.BrowserShortcutDefinition) =>
        contracts.isShortcutEnabledOnPlatform(shortcut, 'darwin'),
    },
    '@main/lib/browser-shell-windows': {
      getFocusedBrowserShellWindow: () => focused ? owner : null,
      findHostBrowserShellWindow: () => owner,
    },
    '@main/features/browser-surfaces/native-surface-coordinator': {
      getActiveNativeBrowserSurfaceForWindow: () => null,
      getActiveNativeBrowserSurfaceOwnerWindow: () => null,
      isNativeBrowserSurfaceKeyboardScopeActive: () => false,
    },
    '@main/features/browser-surfaces/native-surface-shortcut-policy': {
      applyNativeSurfaceShortcutPolicy: () => surfaceAllowed,
    },
    '@main/lib/shortcut-debug': { logShortcutDebug: () => {}, shouldLogShortcutDebug: () => false },
    '@shared/tabs/sidebar-drag-debug': { SIDEBAR_DRAG_DEBUG_MARKER_CHANNEL: 'debug' },
    '@main/lib/keybindings/keybindings-store': {
      clearShortcutRegistrationStatuses: () => {},
      getEffectiveShortcutEntries: entries,
      onKeybindingsChanged: () => () => {},
      setShortcutRegistrationStatus: () => {},
    },
  }
  const exports = {} as { registerBrowserShortcuts: (options: { mainHandlers: object;
    resolveMainHandler?: (id: string) => ((options: { targetWindow: unknown }) => void) | undefined }) => void;
    refreshBrowserShortcuts: () => void }
  vm.runInNewContext(executable, { exports, process: { platform: 'darwin', env: {} }, console,
    require: (name: string) => { assert.ok(name in modules, name); return modules[name] } })
  exports.registerBrowserShortcuts({ mainHandlers: {
    'help.shortcuts': (options: { targetWindow: unknown }) => {
      assert.equal(options.targetWindow, owner, 'Main reference handler receives the owning browser window')
      sent.push({ channel: 'main', payload: { id: 'help.shortcuts' } })
    },
  } })
  const hasTerminalAlternate = shortcutId === 'terminal.split-down'
  assert.deepEqual([...registered.keys()].sort(), hasTerminalAlternate ? [defaultKey, 'Control+`'] : [defaultKey])
  registered.get(defaultKey)!()
  assert.equal(sent.at(-1)?.channel, shortcutId === 'help.shortcuts' ? 'main' : contracts.BROWSER_SHORTCUT_TRIGGER_CHANNEL)
  assert.equal(sent.at(-1)?.payload.id, shortcutId)
  if (shortcutId !== 'help.shortcuts') {
    exports.registerBrowserShortcuts({ mainHandlers: {}, resolveMainHandler: id => id === shortcutId ? options => {
      assert.equal(options.targetWindow, owner)
      sent.push({ channel: 'main-capability', payload: { id } })
    } : undefined })
    registered.get(defaultKey)!()
    assert.equal(sent.at(-1)?.channel, 'main-capability', 'A loaded window capability owns the command before renderer IPC')
    surfaceAllowed = false
    const count = sent.length
    registered.get(defaultKey)!()
    assert.equal(sent.length, count, 'Dynamic main routing still honors native surface ownership')
    surfaceAllowed = true
    exports.registerBrowserShortcuts({ mainHandlers: {} })
  }
  if (hasTerminalAlternate) {
    registered.get('Control+`')!()
    assert.equal(sent.at(-1)?.payload.id, 'terminal.split-down')
  }
  const dispatched = sent.length
  surfaceAllowed = false
  registered.get(defaultKey)!()
  assert.equal(sent.length, dispatched, 'Native surface policy still gates dispatch')
  surfaceAllowed = true

  accelerator = remappedKey
  exports.refreshBrowserShortcuts()
  assert.equal(registered.has(defaultKey), false, 'No other command should reclaim the remapped split shortcut')
  assert.equal(registered.has('Control+`'), false, 'Remapping replaces the default alternates too')
  registered.get(remappedKey)!()
  assert.equal(sent.at(-1)?.payload.id, shortcutId)
  alternateOverrides = ['control+alt+t']
  exports.refreshBrowserShortcuts()
  assert.equal(registered.has('Control+Alt+T'), true, 'TOML alternates are registered, not just catalog defaults')
  registered.get('Control+Alt+T')!()
  assert.equal(sent.at(-1)?.payload.id, shortcutId)
  accelerator = null
  exports.refreshBrowserShortcuts()
  assert.deepEqual([...registered.keys()], [])
  alternateOverrides = undefined
  accelerator = defaultKey; focused = false
  exports.refreshBrowserShortcuts()
  assert.equal(registered.size, 0)
  focused = true
  exports.refreshBrowserShortcuts()
  assert.equal(registered.has(defaultKey), true)
  if (contracts.getShortcut(shortcutId)?.scope === 'split-pane') {
    split = false
    scopeChanged!()
    assert.equal(registered.has(defaultKey), false, 'Pane shortcuts remain scoped to split tabs')
    split = true
    scopeChanged!()
    assert.equal(registered.has(defaultKey), true, 'Entering a split registers keys without a window-focus change')
  }
})
}
