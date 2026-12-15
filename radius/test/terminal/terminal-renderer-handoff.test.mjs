import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'

const require = createRequire(import.meta.url)
const { build } = createRequire(require.resolve('vite/package.json'))('esbuild')
const radius = resolve(import.meta.dirname, '../..')
const artifact = await readFile(resolve(radius, '../packages/ghostty-terminal/assets/ghostty-vt.wasm'))
const bundle = await build({
  absWorkingDir: radius, bundle: true, write: false, platform: 'node', format: 'cjs',
  tsconfig: 'tsconfig.test.json', external: ['react'],
  stdin: { resolveDir: radius, contents: `
    export {useTerminalViews} from './src/renderer/features/terminal/use-terminal-views';
    export {getTerminalEngineState} from './src/renderer/features/terminal/terminal-engine';
    export {Terminal, FitAddon} from '../packages/ghostty-terminal/src/index';
  ` },
  plugins: [{ name: 'fixture-asset', setup(builder) {
    builder.onResolve({ filter: /ghostty-vt\.wasm\?url&inline$/ }, () => ({ path: 'asset', namespace: 'asset' }))
    builder.onLoad({ filter: /.*/, namespace: 'asset' }, () => ({
      contents: `export default ${JSON.stringify(`data:application/wasm;base64,${artifact.toString('base64')}`)}`, loader: 'js',
    }))
  } }],
})

async function fixture(run, { deferEngine = false } = {}) {
  const module = { exports: {} }
  new Function('require', 'exports', 'module', bundle.outputFiles[0].text)(require, module.exports, module)
  const { useTerminalViews, getTerminalEngineState, Terminal, FitAddon } = module.exports
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://terminal.test', pretendToBeVisual: true })
  const { window } = dom
  const saved = new Map(), frames = new Map(), observers = new Set()
  let frameId = 0, api, scope = 'first', desired = { cols: 80, rows: 30 }
  let releaseEngine
  const engineGate = deferEngine ? new Promise(done => { releaseEngine = done }) : Promise.resolve()
  const terminals = [], starts = [], sizes = [], states = new Map(), changes = [], scripts = []
  const globals = {
    window, document: window.document, navigator: window.navigator, localStorage: window.localStorage,
    HTMLElement: window.HTMLElement, Node: window.Node, AbortController: window.AbortController,
    MutationObserver: window.MutationObserver, IntersectionObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class {
      constructor(callback) { this.callback = callback }
      observe() { observers.add(this) }
      disconnect() { observers.delete(this) }
    },
    IS_REACT_ACT_ENVIRONMENT: true,
    crypto: { randomUUID: () => webcrypto.randomUUID(), subtle: {
      digest: async (...args) => { await engineGate; return webcrypto.subtle.digest(...args) },
    } },
    requestAnimationFrame: callback => { frames.set(++frameId, callback); return frameId },
    cancelAnimationFrame: id => frames.delete(id),
    fetch: () => { throw new TypeError('offline fixture') },
  }
  for (const [name, value] of Object.entries(globals)) {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
    Object.defineProperty(globalThis, name, { configurable: true, value })
  }
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  window.HTMLElement.prototype.checkVisibility = function () { return this.isConnected }
  window.HTMLCanvasElement.prototype.getContext = () => new Proxy({ measureText: () => ({ width: 8, actualBoundingBoxAscent: 10, actualBoundingBoxDescent: 3 }) }, {
    get: (target, name) => Reflect.get(target, name) ?? (() => {}),
  })
  const open = Terminal.prototype.open
  Terminal.prototype.open = function (...args) { terminals.push(this); return open.apply(this, args) }
  FitAddon.prototype.proposeDimensions = () => desired
  window.browserShell = { terminal: {
    start: request => new Promise(done => starts.push({ request, done })),
    stop: async () => ({ success: true }), stopSession: async () => ({ success: true }),
    resize: async request => { sizes.push(request); return { success: true } },
    write: async () => ({ success: true }), setOutputPaused: async () => ({ success: true }),
    runProjectScript: request => new Promise(done => scripts.push({ request, done })),
    onData: () => () => {},
    onState: (id, callback) => { states.set(id, callback); return () => states.delete(id) },
  } }
  function Page() {
    api = useTerminalViews({ activeInstanceId: 'one', conversationId: scope, scopeId: scope,
      isOpen: true, allowHomeDirectory: true, retentionScope: 'handoff',
      onSnapshotChange: snapshot => changes.push({ scope, snapshot }),
    })
    return React.createElement('div', { ref: api.getTerminalContainerRef('one') })
  }
  const root = createRoot(window.document.getElementById('root'))
  const render = async next => { scope = next; await act(async () => root.render(React.createElement(Page))) }
  const snapshot = (index, values = {}) => ({ ...starts[index].request,
    id: `session-${index}`, state: 'running', ...values })
  const finish = async index => act(async () => starts[index].done({ success: true, replayData: '', snapshot: snapshot(index) }))
  const ready = async () => act(async () => {
    releaseEngine?.()
    while (getTerminalEngineState().status === 'loading') await delay(1)
    assert.equal(getTerminalEngineState().status, 'ready')
  })
  try {
    await render(scope)
    if (!deferEngine) await ready()
    assert.equal(starts.length, deferEngine ? 0 : 1)
    await run({ render, finish, snapshot, starts, sizes, states, changes, scripts, terminals,
      bridge: window.browserShell.terminal,
      ready,
      api: () => api,
      resize: async cols => {
        desired = { cols, rows: 30 }
        await act(async () => {
          for (const observer of observers) observer.callback()
          const callbacks = [...frames.values()]; frames.clear()
          for (const callback of callbacks) callback(0)
        })
      },
    })
  } finally {
    await ready()
    for (const next of new Set(starts.map(start => start.request.scopeId))) {
      await render(next)
      await act(async () => api.stopTerminalInstance('one'))
    }
    await act(async () => root.unmount())
    dom.window.close()
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else Reflect.deleteProperty(globalThis, name)
    }
  }
}

test('PTY startup adopts the latest pane size rather than the pre-drag size', async () => fixture(async f => {
  await f.resize(110)
  await f.finish(0)
  assert.equal(f.sizes.at(-1).cols, 110)
}))

test('detached session updates cannot change the newly attached conversation', async () => fixture(async f => {
  await f.finish(0)
  await f.render('second')
  await f.finish(1)
  f.changes.length = 0
  await act(async () => f.states.get('session-0')(f.snapshot(0, { state: 'exited' })))
  assert.deepEqual(f.changes, [], 'old subscriptions retain their buffer, not the current hook callback')
  await act(async () => f.states.get('session-1')(f.snapshot(1, { cols: 90 })))
  assert.equal(f.changes.length, 1, 'one state event produces one mounted notification')
  assert.equal(f.changes[0].snapshot.id, 'session-1')
}))

test('a late project-script reply cannot roll back the ordered terminal grid', async () => fixture(async f => {
  await f.finish(0)
  const running = f.api().runProjectScriptInTerminal({ kind: 'run', scriptId: 'script' })
  assert.equal(f.scripts.length, 1)
  await act(async () => f.states.get('session-0')(f.snapshot(0, { cols: 110 })))
  assert.equal(f.terminals[0].cols, 110)
  await act(async () => {
    f.scripts[0].done({ success: true, snapshot: f.snapshot(0, { cols: 80 }) })
    await running
  })
  assert.equal(f.terminals[0].cols, 110)
}))

test('a script waiting for startup cannot jump into another conversation', async () => fixture(async f => {
  const running = f.api().runProjectScriptInTerminal({ kind: 'run', scriptId: 'script' })
    .then(() => null, error => error)
  await f.render('second')
  await f.finish(1)
  await act(async () => { await delay(120) })
  const wrongSession = f.scripts[0]
  // Settle the faulty baseline's request too, so the reproduction cannot hang.
  wrongSession?.done({ success: true })
  const result = await running
  assert.equal(f.scripts.length, 0, 'the old command must never run in the replacement terminal')
  assert.match(result?.message ?? '', /changed|closed|available/i)
}))

test('a script waiting for the original shell still runs once startup completes', async () => fixture(async f => {
  const running = f.api().runProjectScriptInTerminal({ kind: 'run', scriptId: 'script' })
  await f.finish(0)
  await act(async () => { await delay(120) })
  assert.equal(f.scripts.length, 1)
  assert.equal(f.scripts[0].request.terminalId, 'session-0')
  f.scripts[0].done({ success: true })
  await running
}))

test('closing a terminal cancels a script that is still waiting for startup', async () => fixture(async f => {
  const running = f.api().runProjectScriptInTerminal({ kind: 'run', scriptId: 'script' })
    .then(() => null, error => error)
  await act(async () => f.api().stopTerminalInstance('one'))
  const result = await running
  assert.equal(f.scripts.length, 0)
  assert.match(result?.message ?? '', /changed|closed/i)
}))

test('late script errors are not printed into a closed terminal', async () => fixture(async f => {
  await f.finish(0)
  const running = f.api().runProjectScriptInTerminal({ kind: 'run', scriptId: 'script' })
    .then(() => null, error => error)
  await act(async () => f.api().stopTerminalInstance('one'))
  f.terminals[0].writeln = () => assert.fail('cannot write into the disposed emulator')
  f.scripts[0].done({ success: false, error: 'script failed' })
  assert.equal((await running).message, 'script failed')
}))

test('cold-engine initialization still allows a script to wait for its first view', async () => fixture(async f => {
  const running = f.api().runProjectScriptInTerminal({ kind: 'run', scriptId: 'script' })
  await f.ready()
  await f.finish(0)
  await act(async () => { await delay(120) })
  assert.equal(f.scripts.length, 1)
  assert.equal(f.scripts[0].request.terminalId, 'session-0')
  f.scripts[0].done({ success: true })
  await running
}, { deferEngine: true }))

test('a conversation switch during engine loading cancels the original script', async () => fixture(async f => {
  const running = f.api().runProjectScriptInTerminal({ kind: 'run', scriptId: 'script' })
    .then(() => null, error => error)
  await f.render('second')
  await f.ready()
  await f.finish(0)
  assert.match((await running)?.message ?? '', /changed|closed/i)
  assert.equal(f.scripts.length, 0)
}, { deferEngine: true }))

for (const command of ['paste', 'interrupt', 'resize']) {
  test(`late ${command} errors cannot be written into a restarted terminal`, async () => fixture(async f => {
    await f.finish(0)
    let resolveReply
    const pending = () => new Promise(done => { resolveReply = done })
    if (command === 'resize') f.bridge.resize = pending
    else f.bridge.write = pending
    if (command === 'paste') f.api().pasteIntoTerminalInstance('one', 'hello')
    else if (command === 'interrupt') f.api().interruptTerminalInstance('one')
    else await f.resize(100)
    assert(resolveReply)
    const oldReply = resolveReply
    await act(async () => f.states.get('session-0')(f.snapshot(0, { state: 'exited' })))
    // Switching away and back reuses the retained emulator, but starts a new PTY.
    await f.render('second')
    await f.render('first')
    assert.equal(f.starts.length, 3)
    await f.finish(2)
    assert.equal(f.terminals.length, 2, 'restart must reuse the original emulator')
    const errors = []
    f.terminals[0].writeln = text => errors.push(text)
    await act(async () => oldReply({ success: false, error: 'old session failed' }))
    assert.deepEqual(errors, [], 'an old session reply must not corrupt the replacement screen')
  }))
}

test('interrupt commands identify their view lease', async () => fixture(async f => {
  await f.finish(0)
  const requests = []
  f.bridge.write = async request => { requests.push(request); return { success: true } }
  f.api().interruptTerminalInstance('one')
  assert.equal(requests[0].ownerId, f.starts[0].request.ownerId)
}))

for (const command of ['paste', 'interrupt', 'resize']) {
  test(`${command} errors are visible for the current session but ignored after disposal`, async () => fixture(async f => {
    await f.finish(0)
    const replies = [], errors = []
    const pending = () => new Promise(done => replies.push(done))
    if (command === 'resize') f.bridge.resize = pending
    else f.bridge.write = pending
    f.terminals[0].writeln = text => errors.push(text)
    const send = async cols => {
      if (command === 'paste') f.api().pasteIntoTerminalInstance('one', 'hello')
      else if (command === 'interrupt') f.api().interruptTerminalInstance('one')
      else await f.resize(cols)
    }
    await send(100)
    await act(async () => replies[0]({ success: false, error: 'current failure' }))
    assert.deepEqual(errors, ['\r\ncurrent failure'])
    await send(110)
    await act(async () => f.api().stopTerminalInstance('one'))
    await act(async () => replies[1]({ success: false, error: 'disposed failure' }))
    assert.deepEqual(errors, ['\r\ncurrent failure'])
  }))
}

test('a superseded start retires its replay cursor and stops without subscribing to onData', async () => fixture(async f => {
  const retired = []
  const stopped = []
  const subscribed = []
  f.bridge.retireReplayCursor = (terminalId, token, ownerId) => retired.push({ terminalId, token, ownerId })
  f.bridge.stop = async request => { stopped.push(request); return { success: true } }
  f.bridge.onData = (terminalId) => { subscribed.push(terminalId); return () => {} }

  await act(async () => f.api().stopTerminalInstance('one'))
  await act(async () => f.starts[0].done({
    success: true,
    replayData: 'stale',
    replayCursor: 5,
    replayCursorToken: 42,
    snapshot: f.snapshot(0),
  }))

  assert.deepEqual(subscribed, [])
  assert.deepEqual(retired, [{
    terminalId: 'session-0',
    token: 42,
    ownerId: f.starts[0].request.ownerId,
  }])
  assert.deepEqual(stopped, [{
    terminalId: 'session-0',
    ownerId: f.starts[0].request.ownerId,
  }])
}))
