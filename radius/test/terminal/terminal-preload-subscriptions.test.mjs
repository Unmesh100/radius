import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFile } from 'node:fs/promises'
import { URL } from 'node:url'
import test from 'node:test'
import ts from 'typescript'

const source = await readFile(new URL('../../src/preload/lib/browser-shell.ts', import.meta.url), 'utf8')
const parsed = ts.createSourceFile('browser-shell.ts', source, ts.ScriptTarget.Latest, true)
const retainDeclaration = parsed.statements.find(
  node => ts.isFunctionDeclaration(node) && node.name?.text === 'retainTerminalEventSubscription',
)
const retireDeclaration = parsed.statements.find(
  node => ts.isFunctionDeclaration(node) && node.name?.text === 'retireTerminalReplayCursor',
)
const createApiDeclaration = parsed.statements.find(
  node => ts.isFunctionDeclaration(node) && node.name?.text === 'createBrowserShellTerminalApi',
)
assert(retainDeclaration, 'production terminal subscription function must exist')
assert(retireDeclaration, 'production terminal replay cursor retirement function must exist')
assert(createApiDeclaration, 'production terminal API factory must exist')

function transpile(node) {
  return ts.transpileModule(node.getText(parsed), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText
}

const retainImplementation = transpile(retainDeclaration)
const retireImplementation = transpile(retireDeclaration)
const createApiImplementation = transpile(createApiDeclaration)

function fixture() {
  const sent = []
  const retain = new Function('ipcRenderer', `
    const terminalEventSubscriptionCounts = new Map();
    const TERMINAL_EVENT_SUBSCRIBE_CHANNEL = 'subscribe';
    const TERMINAL_EVENT_UNSUBSCRIBE_CHANNEL = 'unsubscribe';
    ${retainImplementation}
    return retainTerminalEventSubscription;
  `)({ send: (...args) => sent.push(args) })
  return { retain, sent }
}

function terminalApiFixture(invokeHandler) {
  const ipcEvents = new EventEmitter()
  const sent = []
  const subscriptions = new Map()
  const buffers = new Map()

  function ensureBuffer(terminalId) {
    let entry = buffers.get(terminalId)
    if (!entry) {
      entry = { data: '' }
      buffers.set(terminalId, entry)
    }
    return entry
  }

  function emitOutput(terminalId, chunk) {
    const buffer = ensureBuffer(terminalId)
    buffer.data += chunk
    const channel = `browser-shell:terminal:data:${terminalId}`
    if (subscriptions.get(channel)) {
      ipcEvents.emit(channel, {}, { terminalId, data: chunk })
    }
  }

  function snapshotFor(terminalId) {
    const buffer = ensureBuffer(terminalId)
    return {
      replayData: buffer.data,
      replayCursor: buffer.data.length,
    }
  }

  const ipcRenderer = {
    invoke: (channel, request) => Promise.resolve(invokeHandler(channel, request, { emitOutput, snapshotFor })),
    send: (channel, payload) => {
      sent.push([channel, payload])
      if (channel === 'subscribe') {
        subscriptions.set(payload.channel, true)
        if (payload.channel.startsWith('browser-shell:terminal:data:') && Number.isSafeInteger(payload.replayCursor)) {
          const terminalId = payload.channel.slice('browser-shell:terminal:data:'.length)
          const buffer = ensureBuffer(terminalId)
          const gap = buffer.data.slice(payload.replayCursor)
          if (gap) {
            ipcEvents.emit(payload.channel, {}, { terminalId, data: gap })
          }
        }
      } else if (channel === 'unsubscribe') {
        subscriptions.delete(payload.channel)
      }
    },
    on: (channel, handler) => ipcEvents.on(channel, handler),
    removeListener: (channel, handler) => ipcEvents.removeListener(channel, handler),
  }

  const built = new Function('ipcRenderer', `
    const terminalEventSubscriptionCounts = new Map();
    const terminalReplayCursors = new Map();
    const terminalReplayCursorEntries = new Map();
    let nextTerminalReplayCursorGeneration = 0;
    const TERMINAL_START_CHANNEL = 'start';
    const TERMINAL_WRITE_CHANNEL = 'write';
    const TERMINAL_RESIZE_CHANNEL = 'resize';
    const TERMINAL_OUTPUT_PAUSED_CHANNEL = 'output-paused';
    const TERMINAL_RUN_PROJECT_SCRIPT_CHANNEL = 'run-project-script';
    const TERMINAL_STOP_CHANNEL = 'stop';
    const TERMINAL_STOP_SESSION_CHANNEL = 'stop-session';
    const TERMINAL_LIST_CHANNEL = 'list';
    const TERMINAL_EVENT_SUBSCRIBE_CHANNEL = 'subscribe';
    const TERMINAL_EVENT_UNSUBSCRIBE_CHANNEL = 'unsubscribe';
    const terminalDataChannel = (terminalId) => 'browser-shell:terminal:data:' + terminalId;
    const terminalStateChannel = (terminalId) => 'browser-shell:terminal:state:' + terminalId;
    ${retireImplementation}
    ${retainImplementation}
    ${createApiImplementation}
    return {
      api: createBrowserShellTerminalApi(),
      terminalReplayCursors,
      terminalReplayCursorEntries,
      terminalEventSubscriptionCounts,
    };
  `)(ipcRenderer)

  return {
    ...built,
    emitOutput,
    sent,
    snapshotFor,
  }
}

test('repeated cleanup cannot disconnect another terminal subscriber', () => {
  const { retain, sent } = fixture()
  const first = retain('data:shared', 10)
  const second = retain('data:shared')
  first(); first()
  assert.deepEqual(sent, [['subscribe', { channel: 'data:shared', replayCursor: 10 }]])
  second(); second()
  assert.deepEqual(sent.at(-1), ['unsubscribe', { channel: 'data:shared' }])
  assert.equal(sent.length, 2)
})

test('an old cleanup cannot disconnect a newly mounted subscription generation', () => {
  const { retain, sent } = fixture()
  const old = retain('state:shared')
  old()
  const next = retain('state:shared')
  old()
  assert.equal(sent.length, 3, 'stale cleanup must not send an unsubscribe for the new mount')
  next()
  assert.equal(sent.length, 4)
})

test('stop and stopSession before subscription retire the pending replay cursor', async () => {
  const f = terminalApiFixture((channel, request, { snapshotFor }) => {
    if (channel === 'start') {
      const id = request.terminalInstanceId ?? 'term-1'
      return { success: true, snapshot: { id }, ...snapshotFor(id) }
    }
    if (channel === 'stop') return { success: true }
    if (channel === 'stop-session') return { success: true, snapshot: { id: request.terminalInstanceId ?? 'term-2' } }
    return { success: true }
  })

  await f.api.start({ ownerId: 'owner-1', conversationId: 'c1', scopeId: 's1', terminalInstanceId: 'term-1' })
  assert.equal(f.terminalReplayCursors.size, 1)
  await f.api.stop({ terminalId: 'term-1', ownerId: 'owner-1' })
  assert.equal(f.terminalReplayCursors.size, 0)
  assert.equal(f.terminalReplayCursorEntries.size, 0)

  await f.api.start({ ownerId: 'owner-2', conversationId: 'c1', scopeId: 's1', terminalInstanceId: 'term-2' })
  assert.equal(f.terminalReplayCursors.size, 1)
  await f.api.stopSession({ ownerId: 'owner-2', conversationId: 'c1', scopeId: 's1', terminalInstanceId: 'term-2' })
  assert.equal(f.terminalReplayCursors.size, 0)
  assert.equal(f.terminalReplayCursorEntries.size, 0)
})

test('superseded starts and late stops cannot clear a newer start replay cursor', async () => {
  const pending = []
  const f = terminalApiFixture((channel, request) => {
    return new Promise((resolve) => {
      pending.push({ channel, request, resolve })
    })
  })

  // Start 1 and Start 2 overlap; Start 2 resolves first, then Start 1 resolves late.
  const start1Promise = f.api.start({ ownerId: 'owner-1', conversationId: 'c1', scopeId: 's1' })
  const start2Promise = f.api.start({ ownerId: 'owner-2', conversationId: 'c1', scopeId: 's1' })
  assert.equal(pending.length, 2)

  pending[1].resolve({ success: true, snapshot: { id: 'shared' }, replayData: 'ab', replayCursor: 2 })
  const start2 = await start2Promise
  assert.equal(f.terminalReplayCursors.get('shared'), 2)

  // Older Start 1 resolving late must not overwrite Start 2's cursor.
  pending[0].resolve({ success: true, snapshot: { id: 'shared' }, replayData: 'a', replayCursor: 1 })
  const start1 = await start1Promise
  assert.equal(f.terminalReplayCursors.get('shared'), 2)

  // Retiring Start 1's token or sending Start 1's late stop must not clear Start 2's cursor.
  f.api.retireReplayCursor('shared', start1.replayCursorToken, 'owner-1')
  assert.equal(f.terminalReplayCursors.get('shared'), 2)
  const lateStopPromise = f.api.stop({ terminalId: 'shared', ownerId: 'owner-1' })
  pending[2].resolve({ success: true })
  await lateStopPromise
  assert.equal(f.terminalReplayCursors.get('shared'), 2)

  // A slow stop initiated before a newer same-owner start must not clear the newer start's cursor either.
  const slowStopPromise = f.api.stop({ terminalId: 'shared', ownerId: 'owner-2' })
  assert.equal(f.terminalReplayCursors.size, 0, 'immediate retirement clears the old cursor')
  const start3Promise = f.api.start({ ownerId: 'owner-2', conversationId: 'c1', scopeId: 's1' })
  pending[4].resolve({ success: true, snapshot: { id: 'shared' }, replayData: 'abc', replayCursor: 3 })
  await start3Promise
  assert.equal(f.terminalReplayCursors.get('shared'), 3)
  pending[3].resolve({ success: true })
  await slowStopPromise
  assert.equal(f.terminalReplayCursors.get('shared'), 3, 'late stop completion must not clear newer start cursor')

  // Abandoning Start 3 with its matching token clears it completely.
  f.api.retireReplayCursor('shared', 3, 'owner-2')
  assert.equal(f.terminalReplayCursors.size, 0)
  assert.equal(f.terminalReplayCursorEntries.size, 0)
  assert.equal(start2.success, true)
})

test('output arriving between start and subscribe is delivered once with no missing or repeated output', async () => {
  const f = terminalApiFixture((channel, _request, { snapshotFor }) => {
    if (channel === 'start') {
      return { success: true, snapshot: { id: 'pty-1' }, ...snapshotFor('pty-1') }
    }
    return { success: true }
  })

  f.emitOutput('pty-1', 'boot\r\n')
  const started = await f.api.start({ ownerId: 'owner-1', conversationId: 'c1', scopeId: 's1' })
  assert.equal(started.success, true)
  let rendered = started.replayData

  // Output arrives after start resolves but before onData attaches.
  f.emitOutput('pty-1', '$ ')
  f.emitOutput('pty-1', 'echo hi\r\n')

  const offData = f.api.onData('pty-1', (payload) => {
    rendered += payload.data
  })
  assert.equal(f.terminalReplayCursors.size, 0)

  // Live output after subscription.
  f.emitOutput('pty-1', 'hi\r\n')
  offData()

  assert.equal(rendered, 'boot\r\n$ echo hi\r\nhi\r\n')
})

test('reconnect after unsubscribe replays only missed gap output without duplication', async () => {
  const f = terminalApiFixture((channel, _request, { snapshotFor }) => {
    if (channel === 'start') {
      return { success: true, snapshot: { id: 'pty-reconn' }, ...snapshotFor('pty-reconn') }
    }
    return { success: true }
  })

  f.emitOutput('pty-reconn', 'line-1\n')
  const firstStart = await f.api.start({ ownerId: 'owner-1', conversationId: 'c1', scopeId: 's1' })
  let firstView = firstStart.replayData
  const offFirst = f.api.onData('pty-reconn', (payload) => { firstView += payload.data })
  f.emitOutput('pty-reconn', 'line-2\n')
  assert.equal(firstView, 'line-1\nline-2\n')
  offFirst()

  // Output occurs while disconnected.
  f.emitOutput('pty-reconn', 'line-3\n')

  // Reconnect: start returns replay up through line-3; line-4 arrives before onData; line-5 arrives live.
  const secondStart = await f.api.start({ ownerId: 'owner-1', conversationId: 'c1', scopeId: 's1' })
  let reconnectedView = secondStart.replayData
  f.emitOutput('pty-reconn', 'line-4\n')
  const offSecond = f.api.onData('pty-reconn', (payload) => { reconnectedView += payload.data })
  f.emitOutput('pty-reconn', 'line-5\n')
  offSecond()

  assert.equal(reconnectedView, 'line-1\nline-2\nline-3\nline-4\nline-5\n')
  assert.equal(f.terminalReplayCursors.size, 0)
  assert.equal(f.terminalReplayCursorEntries.size, 0)
})

test('multiple subscribers receive live output without duplicating existing subscriber replay', async () => {
  const f = terminalApiFixture((channel, _request, { snapshotFor }) => {
    if (channel === 'start') {
      return { success: true, snapshot: { id: 'pty-shared' }, ...snapshotFor('pty-shared') }
    }
    return { success: true }
  })

  f.emitOutput('pty-shared', 'A')
  const s1 = await f.api.start({ ownerId: 'owner-1', conversationId: 'c1', scopeId: 's1' })
  let view1 = s1.replayData
  const off1 = f.api.onData('pty-shared', (payload) => { view1 += payload.data })
  f.emitOutput('pty-shared', 'B')
  assert.equal(view1, 'AB')

  const s2 = await f.api.start({ ownerId: 'owner-2', conversationId: 'c1', scopeId: 's1' })
  let view2 = s2.replayData
  const off2 = f.api.onData('pty-shared', (payload) => { view2 += payload.data })
  assert.equal(f.terminalReplayCursors.size, 0)

  // Only one subscribe IPC should have been sent (on 0 -> 1), preventing duplicate replay into view1.
  const subscribeMessages = f.sent.filter(([channel]) => channel === 'subscribe')
  assert.equal(subscribeMessages.length, 1)

  f.emitOutput('pty-shared', 'C')
  assert.equal(view1, 'ABC')
  assert.equal(view2, 'ABC')

  off1()
  f.emitOutput('pty-shared', 'D')
  assert.equal(view1, 'ABC')
  assert.equal(view2, 'ABCD')

  off2()
  const unsubscribeMessages = f.sent.filter(([channel]) => channel === 'unsubscribe')
  assert.equal(unsubscribeMessages.length, 1)
  assert.equal(f.terminalReplayCursors.size, 0)
})

