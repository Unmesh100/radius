import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import vm from 'node:vm'
import { resolveConfig } from 'electron-vite'
import { build } from 'vite'

const root = resolve(import.meta.dirname, '../..')
let output

before(async () => {
  output = await mkdtemp(resolve(tmpdir(), 'radius-sandbox-preloads-'))
  // Use the real dev configuration and electron-vite's preload plugins without
  // launching Electron, building main/renderer, or requiring release secrets.
  const { config } = await resolveConfig({
    root,
    configFile: resolve(root, 'electron.vite.config.ts'),
    mode: 'test',
    envFile: false,
    logLevel: 'silent',
    build: { outDir: output },
  }, 'serve', 'test')
  assert.ok(config?.preload)
  await build(config.preload)
})

after(async () => {
  if (output) await rm(output, { recursive: true, force: true })
})

function sandbox() {
  const exposed = new Map(), listeners = new Map(), calls = [], timers = []
  const document = {
    readyState: 'complete',
    addEventListener: (name, listener) => listeners.set(name, listener),
  }
  const window = {
    document,
    location: { href: 'https://example.test/', protocol: 'https:' },
    addEventListener: () => {},
    removeEventListener: () => {},
    setTimeout: callback => { timers.push(callback); return timers.length },
  }
  window.top = window
  const ipcRenderer = Object.assign(new EventEmitter(), {
    send: (channel, ...args) => calls.push({ channel, args }),
    sendSync: () => null,
    invoke: async (channel, ...args) => {
      calls.push({ channel, args })
      return channel === 'browser-shell:downloads:list' ? [] : false
    },
  })
  const electron = {
    ipcRenderer,
    contextBridge: { exposeInMainWorld: (name, api) => exposed.set(name, api) },
    webUtils: {},
  }
  const context = vm.createContext({
    window, document, location: window.location,
    hostBridge: { send: (channel, payload) => calls.push({ channel, payload }) },
    console: { info() {}, log() {}, warn() {}, error() {} },
    process: { argv: [], env: {}, versions: { electron: '43.0.0', chrome: '150.0.0' }, platform: 'darwin', pid: 1, uptime: () => 0, contextIsolated: true },
    Buffer,
    exports: {}, module: { exports: {} },
    // The real sandbox has no filesystem-backed require. Loading a sibling
    // bundle must fail here, just as it does before browserShell is exposed.
    require: name => {
      if (name === 'electron') return electron
      throw new Error(`module not found: ${name}`)
    },
  })
  return { context, exposed, listeners, calls, timers, ipcRenderer }
}

test('host preload loads with sandbox require and exposes working downloads IPC', async () => {
  const source = await readFile(resolve(output, 'preload/preload.js'), 'utf8')
  const fixture = sandbox()
  vm.runInContext(source, fixture.context, { filename: 'preload.js', timeout: 2000 })
  const shell = fixture.exposed.get('browserShell')
  assert.equal(typeof shell?.downloads?.list, 'function')
  assert.equal(typeof shell?.downloads?.onDownloadUpdated, 'function')
  assert.deepEqual(await shell.downloads.list(), [])
  assert.equal(fixture.calls.at(-1).channel, 'browser-shell:downloads:list')
})

test('host preload preserves settings and clipboard IPC names and delivery modes', async () => {
  const source = await readFile(resolve(output, 'preload/preload.js'), 'utf8')
  const { context, exposed, ipcRenderer } = sandbox()
  vm.runInContext(source, context, { filename: 'preload.js', timeout: 2000 })
  const shell = exposed.get('browserShell')

  const preferences = { theme: 'dark' }
  ipcRenderer.sendSync = channel => {
    assert.equal(channel, 'browser-shell:settings:get-preferences-sync')
    return preferences
  }
  assert.equal(shell.getSettingsPreferencesSync(), preferences)

  const received = []
  const unsubscribe = shell.onSettingsPreferencesUpdated(value => received.push(value))
  ipcRenderer.emit('settings-preferences-updated', {}, preferences)
  unsubscribe()
  assert.deepEqual(received, [preferences])
  assert.equal(ipcRenderer.listenerCount('settings-preferences-updated'), 0)

  const runtime = { projectPath: null, selection: { model: 'codex-bridge/test' } }
  ipcRenderer.invoke = async (channel, ...args) => ({ channel, args })
  for (const [method, channel, ...args] of [
    ['openSettings', 'browser-shell:settings:open', { section: 'general' }],
    ['getSettingsPreferences', 'browser-shell:settings:get-preferences'],
    ['updateSettingsPreferences', 'browser-shell:settings:update-preferences', preferences],
    ['setDefaultChatModel', 'browser-shell:settings:set-default-chat-model', runtime.selection.model],
    ['recordChatRuntimeUse', 'browser-shell:settings:record-chat-runtime-use', runtime],
    ['setDefaultChatEffort', 'browser-shell:settings:set-default-chat-effort', 'high'],
    ['setDefaultChatPermissions', 'browser-shell:settings:set-default-chat-permissions', 'ask'],
    ['readClipboardText', 'browser-shell:clipboard:read-text'],
  ]) {
    assert.deepEqual(await shell[method](...args), { channel, args })
  }
})

test('content preload loads standalone and preserves page keyboard forwarding', async () => {
  const source = await readFile(resolve(output, 'preload/contentview-keybindings.js'), 'utf8')
  const fixture = sandbox()
  vm.runInContext(source, fixture.context, { filename: 'contentview-keybindings.js', timeout: 2000 })
  const keydown = fixture.listeners.get('keydown')
  assert.equal(typeof keydown, 'function')
  keydown({ key: '1', metaKey: true, defaultPrevented: false, isTrusted: true })
  assert.equal(fixture.calls.length, 0, 'website listeners run before forwarding')
  for (const timer of fixture.timers) timer()
  assert.equal(fixture.calls.at(-1).channel, 'browser-shell:keybinding-event')
  assert.equal(fixture.calls.at(-1).payload.accelerator, 'Command+1')
})

test('content preload ignores synthetic keyboard events from the page', async () => {
  const source = await readFile(resolve(output, 'preload/contentview-keybindings.js'), 'utf8')
  const fixture = sandbox()
  vm.runInContext(source, fixture.context, { filename: 'contentview-keybindings.js', timeout: 2000 })
  const keydown = fixture.listeners.get('keydown')
  keydown({ key: 'w', metaKey: true, defaultPrevented: false, isTrusted: false })
  for (const timer of fixture.timers) timer()
  assert.equal(fixture.timers.length, 0)
  assert.equal(fixture.calls.length, 0)
})
