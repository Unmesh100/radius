import test from 'node:test'
import assert from 'node:assert/strict'

import type { CanonicalRadiusAgentEvent } from '@inspector/chat-core'
// Import the runtime values from their source modules: tsx's ESM loader does
// not surface `export *`-re-exported values through the chat-core barrel
// (types resolve fine), so the barrel import works only for the type above.
import * as radiusEventReducerModule from '../../../packages/chat-core/src/agent/radius-event-reducer.ts'
import * as canonicalRadiusEventsModule from '../../../packages/chat-core/src/agent/canonical-radius-events.ts'

const radiusEventReducer = (
  radiusEventReducerModule as typeof radiusEventReducerModule & { default?: typeof radiusEventReducerModule }
).default ?? radiusEventReducerModule
const canonicalRadiusEvents = (
  canonicalRadiusEventsModule as typeof canonicalRadiusEventsModule & { default?: typeof canonicalRadiusEventsModule }
).default ?? canonicalRadiusEventsModule
const { RadiusAgentEventReducer } = radiusEventReducer
const { createCanonicalRadiusAgentEvent } = canonicalRadiusEvents

// The surface-owned streaming runtime relies on RadiusAgentEventReducer being
// idempotent (dedup by eventId) and order-independent: a surface receives the
// same logical event both live and again via resume backfill, and the two
// sources interleave arbitrarily. chat-core has its own coverage, but that
// suite has no runner wired up here, so we pin the load-bearing invariant in
// the suite that actually runs for the streaming surface.

function event(
  seq: number,
  kind: CanonicalRadiusAgentEvent['kind'],
  payload: Record<string, unknown> = {},
  createdAt = seq,
): CanonicalRadiusAgentEvent {
  return createCanonicalRadiusAgentEvent({
    conversationId: 'conversation-1',
    turnId: 'turn-1',
    seq,
    kind,
    source: 'pi',
    runId: 'run-1',
    payload,
    createdAt,
  })
}

const turnEvents: CanonicalRadiusAgentEvent[] = [
  event(1, 'turn.started'),
  event(2, 'message.delta', { itemId: 'assistant-1', text: 'Hello' }),
  event(3, 'message.delta', { itemId: 'assistant-1', text: ' world' }),
  event(4, 'turn.completed', { exitCode: 0 }),
]

test('the same event delivered live and again via resume does not duplicate output', () => {
  const reducer = new RadiusAgentEventReducer()
  // Live: subscribe caught events 1-2.
  reducer.apply(turnEvents.slice(0, 2), { isStreaming: true })
  // Resume backfill overlaps (re-delivers 2) and adds 3-4.
  const state = reducer.apply(turnEvents.slice(1), { isStreaming: false })

  assert.equal(state.assistantText, 'Hello world')
  assert.equal(state.agentRuns.length, 1)
  assert.deepEqual(state.events.map((item) => item.seq), [1, 2, 3, 4])
  assert.equal(state.terminalStatus, 'completed')
})

test('re-applying the full turn is a no-op (idempotent)', () => {
  const reducer = new RadiusAgentEventReducer()
  const first = reducer.apply(turnEvents, { isStreaming: false })
  const second = reducer.apply(turnEvents, { isStreaming: false })

  assert.deepEqual(second.events.map((item) => item.seq), first.events.map((item) => item.seq))
  assert.equal(second.assistantText, first.assistantText)
  assert.equal(second.agentRuns.length, first.agentRuns.length)
})

test('out-of-order, overlapping live/resume batches converge to the in-order state', () => {
  const reference = new RadiusAgentEventReducer().apply(turnEvents, { isStreaming: false })

  const scrambled = new RadiusAgentEventReducer()
  scrambled.apply([turnEvents[2], turnEvents[0]], { isStreaming: true }) // 3, 1
  scrambled.apply([turnEvents[3], turnEvents[1], turnEvents[2]], { isStreaming: false }) // 4, 2, dup 3
  const state = scrambled.apply(turnEvents.slice(0, 2), { isStreaming: false }) // dup 1, 2

  assert.deepEqual(state.events.map((item) => item.seq), reference.events.map((item) => item.seq))
  assert.equal(state.assistantText, reference.assistantText)
  assert.equal(state.agentRuns.length, reference.agentRuns.length)
  assert.equal(state.terminalStatus, reference.terminalStatus)
})

test('an end (turn.completed) seen before earlier deltas still resolves correctly', () => {
  const reducer = new RadiusAgentEventReducer()
  // End races ahead of the resume that carries the missing deltas.
  reducer.apply([event(4, 'turn.completed', { exitCode: 0 })], { isStreaming: false })
  const state = reducer.apply(turnEvents.slice(0, 3), { isStreaming: false })

  assert.deepEqual(state.events.map((item) => item.seq), [1, 2, 3, 4])
  assert.equal(state.assistantText, 'Hello world')
  assert.equal(state.terminalStatus, 'completed')
})

test('system notices survive the out-of-order rebuild exactly once', () => {
  // The rebuild path (out-of-order arrival) resets the incremental processor
  // and re-feeds every event. System/log items are append-only inside the
  // processor, so a reset that misses them duplicates each notice per rebuild
  // — observed live as 4x "Compacting conversation…" rows on a /compact turn.
  const compactEvents: CanonicalRadiusAgentEvent[] = [
    event(1, 'turn.started'),
    event(2, 'system.notice', { level: 'info', message: 'Compacting conversation…', display: 'status' }),
    event(3, 'system.notice', { level: 'warning', message: 'Compaction failed: Not enough messages to compact.', display: 'notice' }),
    event(4, 'message.completed', { itemId: 'assistant-1', text: 'Not enough messages to compact.' }),
    event(5, 'turn.completed', { exitCode: 0 }),
  ]

  const reducer = new RadiusAgentEventReducer()
  // Both notices land, then genuinely new lower-seq events arrive late
  // (resume backfill racing the live push) — each forces a full rebuild.
  reducer.apply([compactEvents[1], compactEvents[2], compactEvents[4]], { isStreaming: true })
  reducer.apply([compactEvents[0]], { isStreaming: true })
  reducer.apply([compactEvents[3]], { isStreaming: false })
  const state = reducer.getState()

  const systemMessages = state.agentRuns
    .flatMap((run) => run.items)
    .filter((item): item is { kind: 'system'; message: string } =>
      (item as { kind?: string }).kind === 'system')
    .map((item) => item.message)
  assert.deepEqual(systemMessages, [
    'Compacting conversation…',
    'Compaction failed: Not enough messages to compact.',
  ])
})

test('run metadata follows appends, duplicate delivery, backfill, late hints and reset', () => {
  const reducer = new RadiusAgentEventReducer()
  const hints = new Map<string, number>()
  reducer.applyRetained([turnEvents[2]])
  const first = reducer.getRunMetadata('run-1', hints)
  assert.equal(first?.turnId, 'turn-1')
  assert.equal(first?.turnIndex, undefined)
  assert.equal(first?.eventCount, 1)
  reducer.applyRetained([turnEvents[2], turnEvents[3]])
  assert.equal(reducer.getRunMetadata('run-1', hints)?.eventCount, 2)
  reducer.applyRetained([turnEvents[1], event(1, 'turn.started', { origin: 'agent', parentTurnIndex: 2 })])
  hints.set('turn-1', 5)
  assert.deepEqual(reducer.getRunMetadata('run-1', hints), {
    turnId: 'turn-1', turnIndex: 5, revision: 4, eventCount: 4, parentTurnIndex: 2,
  })
  hints.set('turn-1', 0)
  assert.equal(reducer.getRunMetadata('run-1', hints)?.turnIndex, 0)
  reducer.reset()
  assert.equal(reducer.getRunMetadata('run-1', hints), undefined)
  reducer.applyRetained([turnEvents[0]])
  assert.equal(reducer.getRunMetadata('run-1', hints)?.parentTurnIndex, undefined)
})
