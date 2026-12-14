import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import * as channels from '../../src/shared/tabs/tab-switcher.ts'
type Handler = (...args: unknown[]) => unknown

// Execute the real main-process handlers. Native presentation and time are
// controlled independently; no renderer end-session acknowledgment is faked.
function harness() {
  const sent: Array<{ kind: string }> = [], ended: string[] = []
  const started: Array<{ handle: string; bounds: unknown }> = []
  const updated: Array<{ bounds: unknown }> = []
  const ipc = new Map<string, Handler>()
  const shortcuts = new Map<string, () => void>()
  const intervals = new Set<() => void>(), immediates: Array<() => void> = []
  const deactivated = new Set<() => void>()
  const wc = Object.assign(new EventEmitter(), { send: (_channel: string, input: { kind: string }) => sent.push(input) })
  const source = { id: 2, webContents: wc, isDestroyed: () => false, isVisible: () => false,
    getContentBounds: () => ({ x: 0, y: 0, width: 700, height: 500 }), getNativeWindowHandle: () => 'hidden' }
  const host = { id: 1, isDestroyed: () => false, isVisible: () => true,
    getContentBounds: () => ({ x: 400, y: 200, width: 1200, height: 800 }), getNativeWindowHandle: () => 'visible' }
  const unrelated = { ...host, id: 3 }
  let active = source, control = true, released = false, cancelled = false
  const app = Object.assign(new EventEmitter(), { isActive: () => true })
  const bridge = {
    isAvailable: () => true,
    isControlModifierPressed: () => control,
    consumeControlModifierRelease: () => { const result = released; released = false; return result },
    consumeCancellation: () => { const result = cancelled; cancelled = false; return result },
    startSession: (_id: string, handle: string, payload: { bounds: unknown }) => { started.push({ handle, ...payload }); return true },
    updateSession: (_id: string, payload: { bounds: unknown }) => { updated.push(payload); return true },
    setSelectedIndex: () => true,
    endSession: (id: string) => { ended.push(id); return true },
  }
  const dependencies: Record<string, unknown> = {
    electron: { app, BrowserWindow: { fromId: (id: number) => id === 2 ? source : host,
      fromWebContents: () => source, getFocusedWindow: () => source },
    webContents: { getAllWebContents: () => [wc] }, ipcMain: { handle: (name: string, fn: Handler) => ipc.set(name, fn) },
    globalShortcut: { register: (key: string, fn: () => void) => { shortcuts.set(key, fn); return true },
      unregister: (key: string) => shortcuts.delete(key), isRegistered: (key: string) => shortcuts.has(key) } },
    '@shared/tabs/tab-switcher': channels,
    '@main/features/tabs/native-tab-switcher-bridge': { createNativeTabSwitcherBridge: () => bridge },
    '@main/features/profiles/window-manager/profile-space-presentation': {
      activeProfileSpaceWindow: () => active, profileSpaceHost: () => host,
      onProfileSpaceDeactivated: (_window: unknown, fn: () => void) => { deactivated.add(fn); return () => deactivated.delete(fn) },
    },
    '../rampart/preview-policy-state': { rampartPreviewPolicy: () => ({ enabled: false }), onRampartPreviewPolicyChanged: () => {} },
    '@main/lib/browser-shell-windows': { findHostBrowserShellWindow: () => source, browserShellWindowForWindow: () => source, isBrowserShellWindow: (id: number) => id === 2 },
    '@main/features/browser-surfaces/native-surface-coordinator': {
      enterNativeBrowserSurface: () => {}, leaveNativeBrowserSurface: () => {},
      getActiveNativeBrowserSurfaceOwnerWindow: () => null, isNativeBrowserSurfaceKeyboardScopeActive: () => false,
    },
  }
  const exports: Record<string, Handler> = {}
  const code = ts.transpileModule(readFileSync(new URL('../../src/main/features/tabs/tab-switcher.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  runInNewContext(code, { exports, console, URL, setImmediate: (fn: () => void) => immediates.push(fn),
    setInterval: (fn: () => void) => { intervals.add(fn); return fn }, clearInterval: (fn: () => void) => intervals.delete(fn),
    require: (name: string) => { assert(name in dependencies, `Unexpected dependency ${name}`); return dependencies[name] } })
  exports.registerTabSwitcherHandlers()
  const invoke = (channel: string, request: object) => ipc.get(channel)!({ sender: wc }, request)
  const start = (id = 'session') => invoke(channels.TAB_SWITCHER_START_CHANNEL, { sessionId: id, tabs: [{ tabId: 1 }], selectedIndex: 0 })
  return { app, source, host, unrelated, wc, sent, ended, started, updated, deactivated, start, invoke,
    advance: () => shortcuts.get('Control+Tab')!(),
    poll: () => { for (const fn of [...intervals]) fn() },
    flush: () => { for (const fn of immediates.splice(0)) fn() },
    release: (withEvent = true) => { control = false; released = withEvent },
    escapeNative: () => { cancelled = true },
    deactivate: () => { active = unrelated as typeof source; for (const fn of [...deactivated]) fn() },
    cleanup: () => exports.cleanupTabSwitcherSessionsForWindow(source.id),
  }
}

test('switcher starts and updates against visible Space host geometry, retaining source ownership', () => {
  const h = harness(); h.advance(); assert(h.start())
  assert.equal(h.started[0].handle, 'visible')
  assert.deepEqual(h.started[0].bounds, h.host.getContentBounds())
  h.invoke(channels.TAB_SWITCHER_UPDATE_CHANNEL, { sessionId: 'session', tabs: [], selectedIndex: 0 })
  assert.deepEqual(h.updated[0].bounds, h.host.getContentBounds())
  h.cleanup(); assert.deepEqual(h.ended, ['session']); assert.equal(h.deactivated.size, 0)
})

for (const withEvent of [true, false]) {
  test(`Control release hides native panel without renderer acknowledgement (monitor event=${withEvent})`, () => {
    const h = harness(); h.advance(); h.start(); h.flush(); h.release(withEvent); h.poll(); h.poll()
    assert.deepEqual(h.ended, ['session'])
    assert.deepEqual(h.sent.map(e => e.kind), ['advance', 'commit'])
    assert.equal(h.deactivated.size, 0)
  })
}

test('Control released before native presentation is committed once', () => {
  const h = harness(); h.advance(); h.release(false); h.start(); h.flush(); h.poll()
  assert.deepEqual(h.ended, ['session']); assert.equal(h.sent.at(-1)?.kind, 'commit')
})

for (const controlReleased of [true, false]) {
  test(`native Escape wins before the queued startup callback (Control released=${controlReleased})`, () => {
    const h = harness(); h.advance(); h.start()
    // Native Escape is pending when the setImmediate queued by start runs.
    // A simultaneous Control release must not convert cancellation to commit.
    h.escapeNative()
    if (controlReleased) h.release()
    h.flush()
    assert.deepEqual(h.sent.map(event => event.kind), ['advance', 'cancel'])
    assert.deepEqual(h.ended, ['session'])
    h.release(); h.poll(); h.flush()
    assert.deepEqual(h.sent.map(event => event.kind), ['advance', 'cancel'])
    assert.deepEqual(h.ended, ['session'])
    assert.equal(h.deactivated.size, 0)
  })
}

for (const native of [true, false]) {
  test(`Escape cancels without activating selection (native=${native})`, () => {
    const h = harness(); h.advance(); h.start()
    if (native) { h.escapeNative(); h.poll() }
    else {
      let prevented = false
      h.wc.emit('before-input-event', { preventDefault: () => { prevented = true } }, { type: 'keyDown', key: 'Escape' })
      assert(prevented)
    }
    h.release(); h.poll()
    assert.deepEqual(h.ended, ['session']); assert.deepEqual(h.sent.map(e => e.kind), ['advance', 'cancel'])
  })
}

test('unrelated blur does not cancel; visible host blur closes and rejects late starts/updates', () => {
  const h = harness(); h.advance(); h.start()
  h.app.emit('browser-window-blur', {}, h.unrelated); assert.deepEqual(h.ended, [])
  h.app.emit('browser-window-blur', {}, h.host)
  assert.deepEqual(h.ended, ['session']); assert.equal(h.sent.at(-1)?.kind, 'cancel')
  assert.equal(h.start('late'), false)
  assert.equal(h.invoke(channels.TAB_SWITCHER_UPDATE_CHANNEL, { sessionId: 'session', tabs: [], selectedIndex: 0 }), false)
})

test('Space deactivation independently cancels the old logical owner and detaches subscription', () => {
  const h = harness(); h.advance(); h.start(); h.deactivate()
  assert.deepEqual(h.ended, ['session']); assert.equal(h.sent.at(-1)?.kind, 'cancel')
  assert.equal(h.deactivated.size, 0); assert.equal(h.start('late-space'), false)
})

test('Space deactivation before async renderer start cannot resurrect the overlay', () => {
  const h = harness(); h.advance(); h.deactivate()
  assert.equal(h.start(), false); assert.deepEqual(h.started, [])
})

test('renderer end followed by release cannot activate or close a later session', () => {
  const h = harness(); h.advance(); h.start()
  h.invoke(channels.TAB_SWITCHER_END_CHANNEL, { sessionId: 'session' })
  h.release(); h.poll(); h.flush()
  assert.deepEqual(h.ended, ['session']); assert.deepEqual(h.sent.map(e => e.kind), ['advance'])
  assert.equal(h.deactivated.size, 0)
})

test('no eligible previews releases the chord without presenting a native panel', () => {
  const h = harness()
  h.advance()
  assert.equal(h.invoke(channels.TAB_SWITCHER_START_CHANNEL, {
    sessionId: 'empty', tabs: [], selectedIndex: 0,
  }), false)
  assert.deepEqual(h.started, [])
  assert.equal(h.deactivated.size, 0)
  h.advance()
  assert(h.start())
})
