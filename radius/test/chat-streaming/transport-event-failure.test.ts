import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'

// Execute the production transport, including its real async chunk queue.
// Only Electron IPC and the surrounding host services are substituted.
const compiled = ts.transpileModule(readFileSync(new URL(
  '../../src/renderer/features/chat/transport/browser-shell-chat-transport.ts', import.meta.url,
), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText

type Event = { eventId: string; seq: number; kind: string; payload: Record<string, unknown> }
type End = { reportedRunId?: string; ok: boolean; reason?: string; message?: string }

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

async function fixture(options: { onTurnAssigned?: (id: string, turn: string, index: number) => void; assigned?: number; failReduce?: boolean; failCancel?: boolean; failEnd?: boolean; duringContinue?: 'complete' | 'fail' } = {}) {
  let onEvents!: (payload: { events: Event[] }) => void
  let onEnd!: (end: End) => void
  let resumeTick!: () => void
  let replayCount = 0
  let cancels = 0
  let detached = 0
  let state = 'idle'
  const ends: End[] = []
  const accepted: Event[] = []
  const warnings: string[] = []
  const replay = deferred<{ ok: boolean; events: Event[]; end?: End }>()
  const context = {
    identity: { scopeId: 'scope', sessionId: 'session', conversationId: 'chat' },
    runtime: { provider: 'codex-bridge', model: 'test' }, openBrowserTabs: [],
  }
  const noop = () => {}
  const imports = {
    startChatSubmissionTrace: () => ({ trace: {}, finish: noop }),
    getBrowserShellChatContext: () => context,
    browserShellRadiusTurnStore: {
      beginTurn: () => { state = 'streaming' },
      applyEvents: ({ events }: { events: Event[] }) => {
        if (options.failReduce) throw new Error('Reducer failed')
        accepted.push(...events)
      },
      endTurn: ({ end }: { end: End }) => {
        state = 'ended'; ends.push(end)
        if (options.failEnd) throw new Error('Turn listener failed')
      },
    },
    scheduleCoalesced: queueMicrotask,
    setUnthrottledInterval: (callback: () => void) => {
      resumeTick = callback
      return () => { detached++ }
    },
    debugChatSend: noop, warnChatSend: (name: string) => warnings.push(name),
    debugHarnessSelection: noop, warnHarnessSelection: noop,
    runtimeSelectionForProviderExecution: (value: unknown) => value,
    resolveChatRequestActiveTurnIndex: () => 0,
    observeBrowserShellChatTurn: () => ({ release: noop }),
    radiusAgentEventObserverRegistry: { notify: noop },
  }
  const exports = {} as { browserShellChatTransport: {
    sendEvents: (request: unknown, options: { signal: AbortSignal; onTurnAssigned?: (id: string, turn: string, index: number) => void }) => Promise<AsyncIterable<unknown>>
  } }
  vm.runInNewContext(compiled, {
    exports, require: () => imports, Error, Date, Math, Promise, Set, Map,
    performance, TextEncoder, Response, ReadableStream,
    window: { browserShell: {
      chatTurnStart: async () => ({ ok: true, turnId: 'turn', requestId: 'request', activeTurnIndex: options.assigned, events: [] }),
      chatTurnContinue: async () => {
        if (options.duringContinue === 'complete') onEnd({ ok: true })
        if (options.duringContinue === 'fail') {
          onEvents({ events: [{ eventId: 'event-2', seq: 2, kind: 'turn.started', payload: {} }] })
          await setImmediate()
          replay.reject(new Error('Replay failed before continue ACK'))
          await setImmediate()
        }
        return { ok: true }
      },
      onChatTurnEvents: (_id: string, callback: typeof onEvents) => { onEvents = callback; return noop },
      onChatTurnEnd: (_id: string, callback: typeof onEnd) => { onEnd = callback; return noop },
      chatTurnResume: () => { replayCount++; return replay.promise },
      chatTurnCancel: () => { cancels++; if (options.failCancel) throw new Error('IPC closed') },
    } },
  })
  const controller = new AbortController()
  const user = Object.freeze({ id: 'question', role: 'user', metadata: { clientMessageId: 'client' } })
  const iterable = await exports.browserShellChatTransport.sendEvents({ id: 'session', scopeId: 'scope', messages: [user] }, { signal: controller.signal, onTurnAssigned: options.onTurnAssigned })
  const chunks: unknown[] = []
  let settled = false
  let failure: Error | null = null
  const consumed = (async () => {
    try { for await (const chunk of iterable) chunks.push(chunk) }
    catch (error) { failure = error as Error }
    finally { settled = true }
  })()
  return {
    emit: (seq: number) => onEvents({ events: [{ eventId: `event-${seq}`, seq, kind: 'turn.started', payload: {} }] }),
    end: (payload: End = { ok: true }) => onEnd(payload),
    poll: () => resumeTick(),
    controller, replay, consumed, chunks, ends, accepted, warnings,
    snapshot: () => ({ state, settled, failure, replayCount, cancels, detached }),
  }
}

test('a rejected gap replay terminates the consumer without waiting for a backend end', async () => {
  const f = await fixture()
  f.emit(2)
  await setImmediate()
  assert.equal(f.snapshot().replayCount, 1)
  f.replay.reject(new Error('Journal unavailable'))
  await setImmediate()
  assert.equal(f.snapshot().settled, true)
  assert.equal(f.snapshot().failure?.message, 'Journal unavailable')
  assert.equal(f.snapshot().state, 'ended')
  assert.equal(f.snapshot().cancels, 1)
  assert.equal(f.snapshot().detached, 1)
  assert.deepEqual(JSON.parse(JSON.stringify(f.ends)), [{ ok: false, reason: 'error', message: 'Journal unavailable' }])
  f.emit(3); f.end()
  await setImmediate()
  assert.equal(f.ends.length, 1, 'Late delivery cannot revive or successfully finish the failed run')
  assert.equal(f.accepted.length, 0)
})

test('backend completion racing a rejected final batch still ends as a failure', async () => {
  const f = await fixture()
  f.emit(2)
  await setImmediate()
  f.end()
  assert.equal(f.snapshot().detached, 1)
  f.replay.reject(new Error('Final replay failed'))
  await setImmediate()
  assert.equal(f.snapshot().settled, true)
  assert.equal(f.snapshot().failure?.message, 'Final replay failed')
  assert.equal(f.ends.length, 1)
  assert.equal(f.ends[0].ok, false)
  assert.equal(f.chunks.length, 0, 'No successful finish chunk after failure')
})

test('reducer exceptions and a failed cancellation IPC still settle the stream', async () => {
  const f = await fixture({ failReduce: true, failCancel: true })
  f.emit(1)
  await setImmediate()
  assert.equal(f.snapshot().settled, true)
  assert.equal(f.snapshot().failure?.message, 'Reducer failed')
  assert.equal(f.snapshot().state, 'ended')
  assert(f.warnings.includes('chat-transport:cancel-failed'))
})

test('normal completion flushes the final event and succeeds', async () => {
  const f = await fixture()
  f.emit(1)
  f.end()
  await setImmediate()
  assert.equal(f.snapshot().settled, true)
  assert.equal(f.snapshot().failure, null)
  assert.equal(f.accepted.length, 1)
  assert.equal(f.snapshot().cancels, 0)
  assert.equal(f.ends[0].ok, true)
  assert.deepEqual(JSON.parse(JSON.stringify(f.chunks)), [{ type: 'finish' }])
})

test('a replay rejection after explicit stop cannot settle a replacement turn', async () => {
  const f = await fixture()
  f.emit(2)
  await setImmediate()
  f.controller.abort()
  f.replay.reject(new Error('Late old-run failure'))
  await setImmediate()
  assert.equal(f.snapshot().settled, true)
  assert.equal(f.snapshot().failure?.name, 'AbortError')
  assert.equal(f.ends.length, 1)
  assert.equal(f.ends[0].reason, 'aborted')
  assert.equal(f.snapshot().cancels, 1)
})

test('a periodic recovery-poll failure stays retryable while live delivery succeeds', async () => {
  const f = await fixture()
  f.poll()
  f.replay.reject(new Error('Transient poll error'))
  await setImmediate()
  assert.equal(f.snapshot().settled, false)
  assert.equal(f.snapshot().cancels, 0)
  f.emit(1); f.end()
  await setImmediate()
  assert.equal(f.snapshot().failure, null)
  assert.equal(f.ends[0].ok, true)
})

test('completion before the continue ACK is consumed, not discarded as AbortError', async () => {
  const f = await fixture({ duringContinue: 'complete' })
  await setImmediate()
  assert.equal(f.snapshot().settled, true)
  assert.equal(f.snapshot().failure, null)
  assert.deepEqual(JSON.parse(JSON.stringify(f.chunks)), [{ type: 'finish' }])
})

test('a processing failure before the continue ACK retains its actual error', async () => {
  const f = await fixture({ duringContinue: 'fail' })
  await setImmediate()
  assert.equal(f.snapshot().settled, true)
  assert.equal(f.snapshot().failure?.message, 'Replay failed before continue ACK')
  assert.equal(f.snapshot().failure?.name, 'Error')
})

test('a failed completion listener cannot strand the transport consumer', async () => {
  const f = await fixture({ failReduce: true, failEnd: true })
  f.emit(1)
  await setImmediate()
  assert.equal(f.snapshot().settled, true)
  assert.equal(f.snapshot().failure?.message, 'Reducer failed')
  assert(f.warnings.includes('chat-transport:event-processing-cleanup-failed'))
})

test('a main-assigned index updates the session through a chunk without mutating published messages', async () => {
  const f = await fixture({ assigned: 5 })
  f.end()
  await f.consumed
  assert.deepEqual(structuredClone(f.chunks[0]), {
    type: 'update-message', message: { id: 'question', metadata: { clientMessageId: 'client', turnId: 'turn', activeTurnIndex: 5 } },
  })
})

test('the failed stream keeps the main report ID without changing the visible error', async () => {
  const f = await fixture()
  f.end({ ok: false, reason: 'error', message: 'Turn failed', reportedRunId: 'run-id' })
  await setImmediate()
  const error = f.snapshot().failure
  assert.equal(error?.message, 'Turn failed')
  assert.equal(Reflect.get(error!, 'reportedRunId'), 'run-id')
})

test('a session receives the assigned turn once before a failed continue completes', async () => {
  const assigned: unknown[] = []
  const f = await fixture({ assigned: 5, duringContinue: 'fail', onTurnAssigned: (...args) => assigned.push(args) })
  await f.consumed
  assert.deepEqual(assigned, [['question', 'turn', 5]])
  assert.equal(f.chunks.length, 0)
  assert.equal(f.snapshot().failure?.message, 'Replay failed before continue ACK')
})
