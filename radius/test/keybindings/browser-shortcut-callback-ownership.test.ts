import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import * as contracts from '../../src/shared/shortcuts/contracts.ts'
import type { BrowserShortcutDispatchOptions } from '../../src/main/lib/browser-shortcuts.ts'

const executable = (path: string) => ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
const shortcutId = 'tabs.reopen-closed'
const key = contracts.getDefaultShortcutAccelerator(shortcutId, 'darwin')!

// Run the real dispatcher and popup policy, replacing only host/Electron
// boundaries. Saved callbacks model late OS delivery without real global input.
function fixture() {
  const registered = new Map<string, () => void>()
  const events = new Map<string, () => void>()
  const dispatched: BrowserShortcutDispatchOptions[] = []
  const closed: string[] = []
  let focused = true
  let enabled = true
  let surface: 'omnibar' | 'tab-switcher' | null = null
  let duringUnregister: (() => void) | undefined
  const owner = { id: 7, isDestroyed: () => false, webContents: { id: 70 } }
  const coordinator = {
    getActiveNativeBrowserSurfaceForWindow: () => surface ? { kind: surface, windowId: owner.id } : null,
    getActiveNativeBrowserSurfaceOwnerWindow: () => surface ? owner : null,
    isNativeBrowserSurfaceKeyboardScopeActive: () => Boolean(surface),
    closeNativeBrowserSurfaceForWindow: (id: number, reason: string) => {
      assert.equal(id, owner.id)
      closed.push(reason)
      surface = null
      focused = false // Dismissal must not change the already captured owner.
    },
  }
  const policy = {}
  vm.runInNewContext(executable('../../src/main/features/browser-surfaces/native-surface-shortcut-policy.ts'), {
    exports: policy,
    require: (name: string) => {
      assert.equal(name, '@main/features/browser-surfaces/native-surface-coordinator')
      return coordinator
    },
  })
  const modules: Record<string, unknown> = {
    electron: {
      app: { isPackaged: true, on: (event: string, listener: () => void) => events.set(event, listener) },
      BrowserWindow: { getFocusedWindow: () => focused ? owner : null },
      globalShortcut: {
        isRegistered: (accelerator: string) => registered.has(accelerator),
        register: (accelerator: string, callback: () => void) => { registered.set(accelerator, callback); return true },
        unregister: (accelerator: string) => { duringUnregister?.(); registered.delete(accelerator) },
      },
    },
    '@shared/shortcuts/contracts': contracts,
    './keybindings/split-pane-shortcut-scope': {
      hasSplitPaneShortcutScope: () => false,
      onSplitPaneShortcutScopeChanged: () => () => {},
    },
    '@main/lib/browser-shell-windows': {
      getFocusedBrowserShellWindow: () => focused ? owner : null,
      findHostBrowserShellWindow: () => owner,
    },
    '@main/features/browser-surfaces/native-surface-coordinator': coordinator,
    '@main/features/browser-surfaces/native-surface-shortcut-policy': policy,
    '@main/lib/shortcut-debug': { logShortcutDebug: () => {}, shouldLogShortcutDebug: () => false },
    '@shared/tabs/sidebar-drag-debug': { SIDEBAR_DRAG_DEBUG_MARKER_CHANNEL: 'debug' },
    '@main/lib/keybindings/keybindings-store': {
      clearShortcutRegistrationStatuses: () => {},
      getEffectiveShortcutEntries: () => [{ ...contracts.getShortcut(shortcutId),
        accelerator: enabled ? key : null, defaultAccelerator: key,
        normalizedAlternateAccelerators: [], conflictPolicy: 'radius-first' }],
      onKeybindingsChanged: () => () => {},
      setShortcutRegistrationStatus: () => {},
    },
  }
  const registry = {} as {
    registerBrowserShortcuts(options: { mainHandlers: { 'tabs.reopen-closed': (options: BrowserShortcutDispatchOptions) => void } }): void
    refreshBrowserShortcuts(): void
  }
  vm.runInNewContext(executable('../../src/main/lib/browser-shortcuts.ts'), {
    exports: registry, process: { platform: 'darwin', env: {} }, console,
    require: (name: string) => { assert.ok(name in modules, name); return modules[name] },
  })
  registry.registerBrowserShortcuts({ mainHandlers: { [shortcutId]: options => dispatched.push(options) } })
  return { registered, dispatched, closed, owner, registry,
    loseKeyboardScope: () => { focused = false; surface = null },
    blur: () => { focused = false; events.get('browser-window-blur')!() },
    focus: () => { focused = true; events.get('browser-window-focus')!() },
    disable: () => { enabled = false; registry.refreshBrowserShortcuts() },
    quit: () => events.get('will-quit')!(),
    surface: (kind: typeof surface) => { surface = kind; focused = false; registry.refreshBrowserShortcuts() },
    duringUnregister: (callback: () => void) => { duringUnregister = callback },
  }
}

for (const scope of ['window', 'native-popup'] as const) {
  test(`global callback cannot dispatch after ${scope} scope disappears before blur notification`, () => {
    const f = fixture(), current = f.registered.get(key)!
    if (scope === 'native-popup') f.surface('omnibar')
    f.loseKeyboardScope()
    assert.equal(f.registered.get(key), current, 'registration has not received the blur update yet')
    current()
    assert.equal(f.dispatched.length, 0)
    assert.deepEqual(f.closed, [])
  })
}

test('late global callback cannot dispatch after blur unregisters it', () => {
  const f = fixture(), stale = f.registered.get(key)!
  f.blur()
  assert.equal(f.registered.has(key), false)
  stale()
  assert.equal(f.dispatched.length, 0)
})

test('re-registering the same accelerator and command does not revive its old callback', () => {
  const f = fixture(), stale = f.registered.get(key)!
  f.blur(); f.focus()
  const current = f.registered.get(key)!
  assert.notEqual(current, stale)
  stale()
  assert.equal(f.dispatched.length, 0)
  current()
  assert.equal(f.dispatched.length, 1)
  assert.equal(f.dispatched[0].targetWindow, f.owner)
})

for (const retirement of ['disable', 'quit'] as const) {
  test(`late global callback cannot dispatch after ${retirement}`, () => {
    const f = fixture(), stale = f.registered.get(key)!
    f[retirement]()
    assert.equal(f.registered.has(key), false)
    stale()
    assert.equal(f.dispatched.length, 0)
  })
}

for (const retirement of ['blur', 'quit'] as const) {
  test(`callback ownership is retired before native unregister during ${retirement}`, () => {
    const f = fixture(), stale = f.registered.get(key)!
    f.duringUnregister(stale)
    f[retirement]()
    assert.equal(f.dispatched.length, 0)
  })
}

test('live callback survives unchanged refresh and preserves native popup policy and owner', () => {
  const f = fixture(), current = f.registered.get(key)!
  f.registry.refreshBrowserShortcuts()
  assert.equal(f.registered.get(key), current)
  current()
  assert.equal(f.dispatched.length, 1)
  f.surface('tab-switcher')
  current()
  assert.equal(f.dispatched.length, 1, 'tab-switcher still blocks keyboard dispatch')
  assert.deepEqual(f.closed, [])
  f.surface('omnibar')
  current()
  assert.deepEqual(f.closed, ['shortcut-gated'])
  assert.equal(f.dispatched.length, 2)
  assert.equal(f.dispatched[1].targetWindow, f.owner)
})
