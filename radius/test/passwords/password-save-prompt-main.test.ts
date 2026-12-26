import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
import test from 'node:test'
import {
  PASSWORD_SAVE_PROMPT_HIDE_CHANNEL,
  PASSWORD_SAVE_PROMPT_OWNER_DEPARTURE_EVENT,
  PASSWORD_SAVE_PROMPT_SHOW_CHANNEL,
  type PasswordSavePromptDecision,
} from '../../src/shared/password-save-prompt/contracts.ts'

const app = new EventEmitter()
type Sender = EventEmitter & { id: number; isDestroyed: () => boolean; send: (channel: string) => void }
type Handler = (event: { sender: Sender }, request: Record<string, unknown>) => unknown
const handlers = new Map<string, Handler>()
const windows = new Map<number, FakeWindow>()
class FakeWindow extends EventEmitter {
  constructor(readonly webContents: Sender) { super() }
  focused = true
  visible = true
  minimized = false
  destroyed = false
  isDestroyed() { return this.destroyed }
  isFocused() { return this.focused }
  isVisible() { return this.visible }
  isMinimized() { return this.minimized }
  getNativeWindowHandle() { return Buffer.alloc(8, this.webContents.id) }
}
Object.assign(globalThis, { __passwordPromptMainTestElectron: {
  app,
  ipcMain: { handle: (channel: string, handler: Handler) => handlers.set(channel, handler) },
  BrowserWindow: {
    fromWebContents: (sender: Sender) => windows.get(sender.id),
    getAllWindows: () => [...windows.values()],
  },
} })
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') {
      return { shortCircuit: true, url: 'data:text/javascript,export const { app, ipcMain, BrowserWindow } = globalThis.__passwordPromptMainTestElectron' }
    }
    if (specifier === '@main/features/passwords/native-password-save-prompt-bridge') {
      return { shortCircuit: true, url: 'data:text/javascript,export const getNativePasswordSavePromptBridge = () => globalThis.__passwordPromptMainTestBridge' }
    }
    if (specifier === '@main/features/native-shell/native-browser-shell-bridge') {
      return { shortCircuit: true, url: 'data:text/javascript,export const getNativeBrowserShellBridge = () => ({ isPasswordSavePromptAvailable: () => false })' }
    }
    if (specifier === '@main/features/native-shell/native-browser-shell') {
      return { shortCircuit: true, url: 'data:text/javascript,export const getNativeBrowserShellIdForWebContents = () => null' }
    }
    if (specifier === '@main/features/profiles/window-manager/profile-space-presentation') {
      return {
        shortCircuit: true,
        url: 'data:text/javascript,'
          + 'export const profileSpaceHost = (window) => globalThis.__passwordPromptPresentation?.profileSpaceHost(window) ?? window;'
          + 'export const activeProfileSpaceWindow = (window) => globalThis.__passwordPromptPresentation?.activeProfileSpaceWindow(window) ?? window;'
          + 'export const onProfileSpaceDeactivated = (window, listener) => globalThis.__passwordPromptPresentation?.onProfileSpaceDeactivated(window, listener) ?? (() => {});',
      }
    }
    if (specifier === '@shared/password-save-prompt/contracts') {
      return nextResolve(new URL('../../src/shared/password-save-prompt/contracts.ts', import.meta.url).href, context)
    }
    return nextResolve(specifier, context)
  },
})
const { registerPasswordSavePromptHandlers } = await import('../../src/main/features/passwords/password-save-prompt.ts')
hooks.deregister()

function harness() {
  app.removeAllListeners()
  handlers.clear()
  windows.clear()
  delete (globalThis as { __passwordPromptPresentation?: unknown }).__passwordPromptPresentation
  const departures: string[] = []
  const sender = Object.assign(new EventEmitter(), {
    id: 1, isDestroyed: () => false, send: (channel: string) => { departures.push(channel) },
  })
  const window = new FakeWindow(sender)
  windows.set(sender.id, window)
  const shown: string[] = []
  const hidden: string[] = []
  const handles: Buffer[] = []
  const callbacks = new Map<string, (decision: PasswordSavePromptDecision) => void>()
  Object.assign(globalThis, { __passwordPromptMainTestBridge: {
    isAvailable: () => true,
    showPasswordSavePrompt(promptId: string, sourceWindowHandle: Buffer) {
      shown.push(promptId)
      handles.push(sourceWindowHandle)
      return new Promise<PasswordSavePromptDecision>((resolve) => callbacks.set(promptId, resolve))
    },
    hidePasswordSavePrompt(promptId: string) {
      hidden.push(promptId)
      // Native teardown can complete the pending show too. Main must win once.
      callbacks.get(promptId)?.('dismiss')
      return true
    },
  } })
  registerPasswordSavePromptHandlers()
  return {
    sender, window, shown, hidden, handles, callbacks, departures,
    show: (promptId = 'prompt') => handlers.get(PASSWORD_SAVE_PROMPT_SHOW_CHANNEL)!({ sender }, { promptId }),
    hide: (promptId = 'prompt') => handlers.get(PASSWORD_SAVE_PROMPT_HIDE_CHANNEL)!({ sender }, { promptId }),
    assertClean() {
      assert.equal(sender.listenerCount('destroyed'), 0)
      // The owner-scoped notification remains until window close; prompt listeners do not.
      for (const event of ['close', 'blur', 'hide', 'minimize']) assert.equal(window.listenerCount(event), 1, event)
    },
  }
}

for (const departure of ['blur', 'hide', 'minimize', 'close']) {
  test(`owner ${departure} notifies before any availability/show request, only its own renderer`, () => {
    const h = harness()
    const otherDepartures: string[] = []
    const otherSender = Object.assign(new EventEmitter(), {
      id: 2, isDestroyed: () => false, send: (channel: string) => { otherDepartures.push(channel) },
    })
    const otherWindow = new FakeWindow(otherSender)
    app.emit('browser-window-created', {}, otherWindow)
    otherWindow.emit(departure)
    assert.deepEqual(h.departures, [])
    assert.deepEqual(otherDepartures, [PASSWORD_SAVE_PROMPT_OWNER_DEPARTURE_EVENT])
    h.window.emit(departure)
    h.window.emit('focus')
    h.window.emit('show')
    h.window.emit('restore')
    assert.deepEqual(h.departures, [PASSWORD_SAVE_PROMPT_OWNER_DEPARTURE_EVENT])
    assert.deepEqual(h.shown, [])
  })
}

test('owner notifications ignore guest webContents blur and detach on window close', () => {
  const h = harness()
  h.sender.emit('blur')
  assert.deepEqual(h.departures, [])
  h.window.emit('closed')
  for (const event of ['close', 'blur', 'hide', 'minimize']) {
    assert.equal(h.window.listenerCount(event), 0)
    h.window.emit(event)
  }
  assert.deepEqual(h.departures, [])
})

test('owner notification does not send to a destroyed renderer', () => {
  const h = harness()
  h.sender.isDestroyed = () => true
  h.window.emit('blur')
  assert.deepEqual(h.departures, [])
})

for (const departure of ['blur', 'hide', 'minimize', 'close', 'destroyed', 'before-quit', 'will-quit']) {
  test(`${departure} dismisses exactly once, removes listeners and never restores`, async () => {
    const h = harness()
    const pending = h.show()
    if (departure === 'destroyed') h.sender.emit(departure)
    else if (departure.endsWith('quit')) app.emit(departure)
    else h.window.emit(departure)
    h.callbacks.get('prompt')!('save')
    assert.equal(await pending, 'dismiss')
    h.window.emit('focus')
    h.window.emit('show')
    h.window.emit('restore')
    h.hide()
    assert.deepEqual(h.shown, ['prompt'])
    assert.deepEqual(h.hidden, ['prompt'])
    h.assertClean()
  })
}

for (const state of ['unfocused', 'hidden', 'minimized', 'destroyed', 'missing']) {
  test(`${state} owner cannot show a new prompt`, async () => {
    const h = harness()
    if (state === 'unfocused') h.window.focused = false
    if (state === 'hidden') h.window.visible = false
    if (state === 'minimized') h.window.minimized = true
    if (state === 'destroyed') h.window.destroyed = true
    if (state === 'missing') windows.clear()
    assert.equal(await h.show(), 'dismiss')
    assert.deepEqual(h.shown, [])
    h.assertClean()
  })
}

test('replacement and late native completion cannot remove the current prompt', async () => {
  const h = harness()
  const first = h.show('first')
  const second = h.show('second')
  assert.equal(await first, 'dismiss')
  h.callbacks.get('first')!('save')
  h.hide('first')
  assert.deepEqual(h.hidden, ['first'])
  h.callbacks.get('second')!('never')
  assert.equal(await second, 'never')
  h.assertClean()
})

for (const decision of ['save', 'decline', 'never', 'dismiss'] as const) {
  test(`native ${decision} removes all departure listeners without a second hide`, async () => {
    const h = harness()
    const pending = h.show()
    h.callbacks.get('prompt')!(decision)
    assert.equal(await pending, decision)
    h.window.emit('blur')
    app.emit('before-quit')
    assert.deepEqual(h.hidden, [])
    h.assertClean()
  })
}


function hostedWindow(h: ReturnType<typeof harness>): { host: FakeWindow; hostSender: Sender } {
  const hostSender: Sender = Object.assign(new EventEmitter(), {
    id: 7, isDestroyed: () => false, send: () => {},
  })
  return { host: new FakeWindow(hostSender), hostSender }
}

test('stable Space password prompt is presented on the visible host window', async () => {
  const h = harness()
  const { host } = hostedWindow(h)
  h.window.focused = false
  h.window.visible = false
  let deactivationListener: (() => void) | null = null
  Object.assign(globalThis, { __passwordPromptPresentation: {
    profileSpaceHost: (window: FakeWindow) => window === h.window ? host : window,
    activeProfileSpaceWindow: (window: FakeWindow) => window === h.window ? h.window : window,
    onProfileSpaceDeactivated: (_window: FakeWindow, listener: () => void) => {
      deactivationListener = listener
      return () => { if (deactivationListener === listener) deactivationListener = null }
    },
  } })
  const pending = h.show()
  assert.deepEqual(h.shown, ['prompt'])
  assert.deepEqual(h.handles, [host.getNativeWindowHandle()])
  assert.ok(deactivationListener)
  host.emit('hide')
  assert.equal(await pending, 'dismiss')
  assert.deepEqual(h.hidden, ['prompt'])
  assert.equal(deactivationListener, null)
  for (const event of ['close', 'closed', 'blur', 'hide', 'minimize']) {
    assert.equal(host.listenerCount(event), 0, event)
  }
  h.assertClean()
})

test('hosted Space password prompt requires the active source Space on a visible focused host', async () => {
  const h = harness()
  const { host } = hostedWindow(h)
  h.window.focused = false
  h.window.visible = false
  let active: FakeWindow = host
  let deactivationListener: (() => void) | null = null
  Object.assign(globalThis, { __passwordPromptPresentation: {
    profileSpaceHost: (window: FakeWindow) => window === h.window ? host : window,
    activeProfileSpaceWindow: () => active,
    onProfileSpaceDeactivated: (_window: FakeWindow, listener: () => void) => {
      deactivationListener = listener
      return () => { if (deactivationListener === listener) deactivationListener = null }
    },
  } })
  assert.equal(await h.show(), 'dismiss')
  active = h.window
  host.focused = false
  assert.equal(await h.show(), 'dismiss')
  host.focused = true
  host.visible = false
  assert.equal(await h.show(), 'dismiss')
  host.visible = true
  host.minimized = true
  assert.equal(await h.show(), 'dismiss')
  assert.deepEqual(h.shown, [])
  host.minimized = false
  const pending = h.show()
  assert.deepEqual(h.shown, ['prompt'])
  assert.ok(deactivationListener)
  deactivationListener()
  assert.equal(await pending, 'dismiss')
  assert.equal(deactivationListener, null)
  assert.deepEqual(h.hidden, ['prompt'])
  h.assertClean()
})
