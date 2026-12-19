import test, { mock } from 'node:test'
import assert from 'node:assert/strict'
import {
  createChatDeliveryReporter,
  setChatDeliveryReporter,
} from '../../src/shared/observability/chat-delivery-diagnostics'
import { CORONA_ERROR_CODES, CoronaApiError } from '../../src/shared/radius-core-surfaces/corona-api'

import type { CanonicalRadiusAgentEvent } from '@inspector/chat-core'
import {
  CHAT_TURN_HYDRATE_MAX_EVENT_COUNT,
  CHAT_TURN_HYDRATE_MAX_PAYLOAD_BYTES,
  CHAT_TURN_HYDRATE_MAX_RECENT_TURNS,
  CHAT_TURN_VIEWPORT_MAX_EVENT_COUNT,
  CHAT_TURN_VIEWPORT_MAX_PAYLOAD_BYTES,
  type BrowserShellChatEndPayload,
  type BrowserShellChatTurnActiveForConversationResponse,
  type BrowserShellChatTurnHydrateRequest,
  type BrowserShellChatTurnHydrateResponse,
  type BrowserShellChatTurnResumeResponse,
} from '../../src/shared/chat/contracts.ts'

import {
  SurfaceChatTurnRuntime,
  type RadiusCoreChatTurnApi,
} from '../../src/renderer/internal-pages/chat/surface-chat-turn-runtime.ts'
// Import the chat-core runtime value from its source module: tsx's ESM loader
// does not surface `export *`-re-exported values through the barrel (see
// surface-reducer-dedup.test.ts), so we go to the module directly.
import * as canonicalRadiusEventsModule from '../../../packages/chat-core/src/agent/canonical-radius-events.ts'

const canonicalRadiusEvents = (
  canonicalRadiusEventsModule as typeof canonicalRadiusEventsModule & {
    default?: typeof canonicalRadiusEventsModule
  }
).default ?? canonicalRadiusEventsModule
const { createCanonicalRadiusAgentEvent } = canonicalRadiusEvents

// The surface streaming runtime is where the nasty turn-lifecycle races land:
// attaching to a turn that started before mount, draining the last events before
// an end, and never resurrecting a stopped turn. Extracting it from React is
// precisely what lets us pin those races deterministically here, with a fake
// IPC api and no renderer.

function event(
  turnId: string,
  seq: number,
  kind: CanonicalRadiusAgentEvent['kind'],
  payload: Record<string, unknown> = {},
): CanonicalRadiusAgentEvent {
  return createCanonicalRadiusAgentEvent({
    conversationId: 'conversation-1',
    turnId,
    seq,
    kind,
    source: 'pi',
    runId: `run-${turnId}`,
    payload,
    createdAt: seq,
  })
}

const COMPLETED_END: BrowserShellChatEndPayload = { ok: true, reason: 'completed' }

test('received events waiting five seconds for publication report renderer delay and still render', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] })
  const delays: number[] = []
  const restore = setChatDeliveryReporter((stage, context) => {
    if (stage === 'stream.flush_delayed') delays.push(context.elapsedMs ?? 0)
  })
  const api = new FakeChatTurnApi()
  const runtime = new SurfaceChatTurnRuntime(() => api)
  t.after(() => { runtime.endConversation(); restore() })
  runtime.beginConversation('conversation-1')
  runtime.setVolatileInputs('turn-1', 'session-1')
  await flush()
  api.emitEvents('turn-1', [
    event('turn-1', 1, 'turn.started'),
    event('turn-1', 2, 'message.completed', { itemId: 'assistant-1', text: 'complete' }),
  ])
  t.mock.timers.tick(6_000)
  await flushCoalescedCommit()
  assert.deepEqual(delays, [6_000])
  assert.equal(runtime.getSnapshot().agentRuns.length, 1)
})

test('failed stream backfill is diagnosed while live events still complete the turn', async (t) => {
  const stages: string[] = []
  const restore = setChatDeliveryReporter(stage => stages.push(stage))
  const api = new FakeChatTurnApi()
  api.resumeTurn = async () => { throw new Error('private transport details') }
  const runtime = new SurfaceChatTurnRuntime(() => api)
  t.after(() => { runtime.endConversation(); restore() })
  runtime.beginConversation('conversation-1')
  runtime.setVolatileInputs('turn-1', 'session-1')
  await flush()
  assert.ok(stages.includes('stream.backfill_failed'))
  api.emitEvents('turn-1', [
    event('turn-1', 1, 'turn.started'),
    event('turn-1', 2, 'message.completed', { itemId: 'assistant-1', text: 'complete' }),
  ])
  api.emitEnd('turn-1', COMPLETED_END)
  await flush()
  assert.ok(stages.includes('stream.final_backfill_failed'))
  assert.ok(stages.includes('stream.ended'))
  assert.equal(runtime.getSnapshot().isStreaming, false)
  assert.equal(runtime.getSnapshot().agentRuns.length, 1)
})

test('failed hydration and backfill report the bridge error code and nothing from its message', async (t) => {
  const outputs: unknown[] = []
  const issues: Array<{ stage: unknown; reason: unknown }> = []
  // Hydration failures carry no turn, so they share one rate-limit slot per
  // minute; a clock that moves on between failures lets each one through.
  let now = 0
  const restore = setChatDeliveryReporter(createChatDeliveryReporter({
    captureMessage: (message, context) => {
      outputs.push({ sink: 'issue', message, ...context })
      issues.push({ stage: context.extra.stage, reason: context.extra.reason })
    },
    addBreadcrumb: breadcrumb => outputs.push({ sink: 'breadcrumb', ...breadcrumb }),
    logger: {
      info: (message, context) => outputs.push({ sink: 'info', message, context }),
      warn: (message, context) => outputs.push({ sink: 'warn', message, context }),
    },
  }, () => now))
  t.after(restore)
  const failures: Array<{ thrown: unknown; reason: string }> = [
    ...CORONA_ERROR_CODES.map(code => ({
      thrown: new CoronaApiError(code, 'private message for https://private.test', {
        path: '/private/path', requestId: 'private-request', response: 'private response',
      }),
      reason: code as string,
    })),
    { thrown: new Error('private transport details'), reason: 'exception' },
    { thrown: 'private string', reason: 'exception' },
  ]
  for (const [index, { thrown }] of failures.entries()) {
    const api = new FakeChatTurnApi()
    api.hydrateConversation = async () => { throw thrown }
    api.resumeTurn = async () => { throw thrown }
    const runtime = new SurfaceChatTurnRuntime(() => api)
    runtime.beginConversation(`conversation-${index}`)
    runtime.setVolatileInputs(`turn-${index}`, 'session-1')
    await flush()
    runtime.endConversation()
    now += 60_000
  }
  for (const stage of ['stream.hydrate_failed', 'stream.backfill_failed']) {
    assert.deepEqual(
      issues.filter(issue => issue.stage === stage).map(issue => issue.reason),
      failures.map(failure => failure.reason),
      stage,
    )
  }
  assert.doesNotMatch(JSON.stringify(outputs), /private/)
})

test('hidden tabs defer HOST_NOT_READY hydration until visible without emitting a failure, and tolerate one hidden backfill timeout', async (t) => {
  const issues: Array<{ stage: unknown; reason: unknown }> = []
  const now = 0
  const restore = setChatDeliveryReporter(createChatDeliveryReporter({
    captureMessage: (_message, context) => {
      issues.push({ stage: context.extra.stage, reason: context.extra.reason })
    },
    addBreadcrumb: () => {},
    logger: { info: () => {}, warn: () => {} },
  }, () => now))
  t.after(restore)

  const listeners = new Set<() => void>()
  let visibilityState: 'hidden' | 'visible' = 'hidden'
  const previousDocument = globalThis.document
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      get visibilityState() { return visibilityState },
      addEventListener: (event: string, listener: () => void) => { if (event === 'visibilitychange') listeners.add(listener) },
      removeEventListener: (event: string, listener: () => void) => { if (event === 'visibilitychange') listeners.delete(listener) },
    },
  })
  t.after(() => {
    if (previousDocument === undefined) {
      delete (globalThis as { document?: unknown }).document
    } else {
      Object.defineProperty(globalThis, 'document', { configurable: true, value: previousDocument })
    }
  })

  const api = new FakeChatTurnApi()
  let hydrateCalls = 0
  api.hydrateConversation = async () => {
    hydrateCalls++
    if (hydrateCalls === 1) throw new CoronaApiError('HOST_NOT_READY', 'not ready while hidden')
    return { ok: true, turns: [], hasEarlierTurns: false }
  }
  let resumeCalls = 0
  api.resumeTurn = async () => {
    resumeCalls++
    throw new CoronaApiError('REQUEST_TIMEOUT', 'backfill timeout while hidden')
  }
  const runtime = new SurfaceChatTurnRuntime(() => api)
  t.after(() => runtime.endConversation())

  runtime.beginConversation('conversation-hidden')
  runtime.setVolatileInputs('turn-hidden', 'session-1')
  await flush()

  assert.equal(hydrateCalls, 1)
  assert.equal(resumeCalls, 1)
  assert.equal(issues.length, 0, 'first hidden HOST_NOT_READY and single hidden REQUEST_TIMEOUT stay quiet')

  // Trigger a second consecutive hidden backfill timeout via a sequence gap.
  api.emitEvents('turn-hidden', [
    event('turn-hidden', 3, 'message.delta', { itemId: 'item-1', text: 'late' }),
  ])
  await flush()
  assert.equal(resumeCalls, 2)
  assert.deepEqual(
    issues.filter(issue => issue.stage === 'stream.backfill_failed'),
    [{ stage: 'stream.backfill_failed', reason: 'REQUEST_TIMEOUT' }],
  )

  // Becoming visible retries hydration and succeeds with no hydrate failure emitted.
  visibilityState = 'visible'
  for (const listener of [...listeners]) listener()
  await flush()
  assert.equal(hydrateCalls, 2)
  assert.equal(issues.filter(issue => issue.stage === 'stream.hydrate_failed').length, 0)
})

/**
 * Let the runtime's async hydrate/resume settle. Each pass crosses a macrotask
 * boundary (setImmediate fires only once the microtask queue is empty), which
 * drains an entire chain of awaited resolved promises regardless of its depth —
 * so adding an `await` to the hydrate/backfill paths can't silently make
 * assertions race the runtime, the way a fixed microtask-tick count would.
 */
async function flush(): Promise<void> {
  for (let i = 0; i < 3; i += 1) await new Promise<void>((resolve) => setImmediate(resolve))
}

async function flushCoalescedCommit(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 20))
  await flush()
}

class FakeChatTurnApi implements RadiusCoreChatTurnApi {
  hydrateResponse: BrowserShellChatTurnHydrateResponse = { ok: true, turns: [] }
  readonly projectionResponses = new Map<number, BrowserShellChatTurnHydrateResponse>()
  activeResponse: BrowserShellChatTurnActiveForConversationResponse = { ok: true, turnId: null }
  readonly resumeByTurn = new Map<string, BrowserShellChatTurnResumeResponse>()
  readonly resumeCalls: Array<{ turnId: string; afterSeq: number }> = []
  readonly hydrateCalls: BrowserShellChatTurnHydrateRequest[] = []

  private readonly eventListeners = new Map<string, (payload: unknown) => void>()
  private readonly endListeners = new Map<string, (payload: unknown) => void>()

  onTurnEvents(turnId: string, callback: (payload: unknown) => void): () => void {
    this.eventListeners.set(turnId, callback)
    return () => {
      if (this.eventListeners.get(turnId) === callback) this.eventListeners.delete(turnId)
    }
  }

  onTurnEnd(turnId: string, callback: (payload: unknown) => void): () => void {
    this.endListeners.set(turnId, callback)
    return () => {
      if (this.endListeners.get(turnId) === callback) this.endListeners.delete(turnId)
    }
  }

  async resumeTurn(request: { turnId: string; afterSeq: number }): Promise<unknown> {
    this.resumeCalls.push(request)
    return this.resumeByTurn.get(request.turnId) ?? { ok: true, events: [] }
  }

  async activeTurnForConversation(): Promise<unknown> {
    return this.activeResponse
  }

  async hydrateConversation(request: BrowserShellChatTurnHydrateRequest): Promise<unknown> {
    this.hydrateCalls.push(request)
    if (request.projectionOnly && request.turnIndex !== undefined) {
      return this.projectionResponses.get(request.turnIndex) ?? { ok: true, turns: [] }
    }
    return this.hydrateResponse
  }

  emitEvents(turnId: string, events: CanonicalRadiusAgentEvent[]): void {
    this.eventListeners.get(turnId)?.({ turnId, events })
  }

  emitEnd(turnId: string, end: BrowserShellChatEndPayload): void {
    this.endListeners.get(turnId)?.(end)
  }

  isSubscribed(turnId: string): boolean {
    return this.eventListeners.has(turnId)
  }
}

test('discovers the live turn from the session, streams it, then ends cleanly', async () => {
  const api = new FakeChatTurnApi()
  api.activeResponse = { ok: true, turnId: 'turn-1' }
  const runtime = new SurfaceChatTurnRuntime(() => api)

  runtime.beginConversation('conversation-1')
  runtime.setVolatileInputs(null, 'session-1')
  await flush()

  // Session-scoped discovery attached us to the live turn even with no hint.
  assert.equal(runtime.getSnapshot().isStreaming, true)
  assert.ok(api.isSubscribed('turn-1'))

  api.emitEvents('turn-1', [
    event('turn-1', 1, 'turn.started'),
    event('turn-1', 2, 'message.delta', { itemId: 'assistant-1', text: 'Hello' }),
  ])
  await flushCoalescedCommit()
  assert.equal(runtime.getSnapshot().agentRuns.length, 1)

  api.emitEnd('turn-1', COMPLETED_END)
  await flush()

  const snapshot = runtime.getSnapshot()
  assert.equal(snapshot.isStreaming, false)
  assert.deepEqual(snapshot.end, COMPLETED_END)
  // Ending tears the live subscription (and its poll) down.
  assert.equal(api.isSubscribed('turn-1'), false)
})

test('hydrates bounded recent history and projects only the missing older turn', async () => {
  const api = new FakeChatTurnApi()
  const hydratedTurn = (turnIndex: number) => ({
    turnId: `turn-${turnIndex}`,
    requestId: `request-${turnIndex}`,
    status: 'completed' as const,
    model: 'pi',
    activeTurnIndex: turnIndex,
    createdAt: turnIndex,
    events: [
      event(`turn-${turnIndex}`, 1, 'turn.started'),
      event(`turn-${turnIndex}`, 2, 'message.completed', {
        itemId: `assistant-${turnIndex}`,
        text: `answer-${turnIndex}`,
      }),
    ],
  })
  api.hydrateResponse = {
    ok: true,
    turns: [hydratedTurn(2), hydratedTurn(3)],
    hasEarlierTurns: true,
    oldestHydratedTurnIndex: 2,
  }
  const runtime = new SurfaceChatTurnRuntime(() => api)

  runtime.beginConversation('conversation-1')
  runtime.setVolatileInputs(null, 'session-1')
  await flush()

  assert.deepEqual(api.hydrateCalls[0], {
    conversationId: 'conversation-1',
    recentTurnLimit: CHAT_TURN_HYDRATE_MAX_RECENT_TURNS,
    maxEventCount: CHAT_TURN_HYDRATE_MAX_EVENT_COUNT,
    maxPayloadBytes: CHAT_TURN_HYDRATE_MAX_PAYLOAD_BYTES,
  })
  assert.deepEqual(runtime.getSnapshot().agentRuns.map(run => run.turnIndex), [2, 3])
  api.projectionResponses.set(1, {
    ok: true,
    turns: [{
      ...hydratedTurn(1), events: [],
      agentRuns: [{ key: 'run-1', runId: 'run-1', turnId: 'turn-1', turnIndex: 1, items: [] }],
    }],
  })
  await runtime.ensureRichTurns([1, 2, 3])
  assert.equal(api.hydrateCalls.length, 2)
  assert.equal(api.hydrateCalls[1].turnIndex, 1)
  assert.equal(api.hydrateCalls[1].projectionOnly, true)
  assert.deepEqual(runtime.getSnapshot().agentRuns.map(run => run.turnIndex), [1, 2, 3])
  runtime.endConversation()
})

test('hydrates viewport history as rich runs with tools, steering, and plan progress', async () => {
  const api = new FakeChatTurnApi()
  api.projectionResponses.set(4, {
    ok: true,
    turns: [{
      turnId: 'turn-4',
      requestId: 'request-4',
      status: 'completed',
      model: 'pi',
      activeTurnIndex: 4,
      createdAt: 4,
      events: [],
      agentRuns: [{
        key: 'run-4',
        runId: 'run-turn-4',
        turnId: 'turn-4',
        turnIndex: 4,
        items: [
          {
            kind: 'tool',
            key: 'tool-4',
            runId: 'run-turn-4',
            callId: 'tool-4',
            toolName: 'bash',
            label: 'Running command',
            status: 'completed',
          },
          {
            kind: 'system',
            key: 'steer-4',
            runId: 'run-turn-4',
            level: 'info',
            message: 'Steered conversation',
            display: 'status',
            presentation: 'steering',
          },
          {
            kind: 'assistant',
            key: 'assistant-4',
            runId: 'run-turn-4',
            segmentId: 'assistant-4',
            text: 'The rich historical answer.',
            isFinal: true,
          },
        ],
      }],
      planProgress: [{
        turnId: 'turn-4',
        key: 'plan:turn-4',
        contributingToolIds: ['tool-4'],
        steps: [{ id: '1', content: 'Inspect the logs', status: 'completed' }],
        totalCount: 1,
        completedCount: 1,
        currentStepIndex: -1,
        lastSeq: 5,
      }],
    }],
  })
  const runtime = new SurfaceChatTurnRuntime(() => api)

  runtime.beginConversation('conversation-1')
  runtime.setVolatileInputs(null, 'session-1')
  await flush()
  const projection = runtime.ensureRichTurns([4])
  assert.equal(await projection, 1)

  assert.deepEqual(api.hydrateCalls.at(-1), {
    conversationId: 'conversation-1',
    turnIndex: 4,
    projectionOnly: true,
    recentTurnLimit: 1,
    maxEventCount: CHAT_TURN_VIEWPORT_MAX_EVENT_COUNT,
    maxPayloadBytes: CHAT_TURN_VIEWPORT_MAX_PAYLOAD_BYTES,
  })
  const snapshot = runtime.getSnapshot()
  assert.deepEqual(snapshot.agentRuns[0]?.items.map((item) => item.kind), [
    'tool',
    'system',
    'assistant',
  ])
  assert.match(JSON.stringify(snapshot.agentRuns), /Steered conversation/)
  assert.deepEqual(snapshot.planProgress[0]?.steps, [
    { id: '1', content: 'Inspect the logs', status: 'completed' },
  ])
  runtime.endConversation()
})

test('treats projection responses without rich agent runs as unavailable', async () => {
  const api = new FakeChatTurnApi()
  api.projectionResponses.set(4, {
    ok: true,
    turns: [{
      turnId: 'turn-4',
      requestId: 'request-4',
      status: 'completed',
      model: 'pi',
      activeTurnIndex: 4,
      createdAt: 4,
      events: [],
    }],
  })
  const runtime = new SurfaceChatTurnRuntime(() => api)

  runtime.beginConversation('conversation-1')
  runtime.setVolatileInputs(null, 'session-1')
  await flush()

  assert.equal(await runtime.ensureRichTurns([4], { layoutWidth: 760 }), 0)
  assert.deepEqual(runtime.getSnapshot().agentRuns, [])
  assert.deepEqual(runtime.getSnapshot().viewportProjectionUnavailableTurnIndexes, [4])
  assert.equal(runtime.getSnapshot().viewportLayoutPlansByTurnIndex.size, 0)
  runtime.endConversation()
})

test('hydrates every visible rich turn, then evicts projections after they leave the viewport', async () => {
  const api = new FakeChatTurnApi()
  for (let turnIndex = 0; turnIndex < 6; turnIndex += 1) {
    api.projectionResponses.set(turnIndex, {
      ok: true,
      turns: [{
        turnId: `turn-${turnIndex}`,
        requestId: `request-${turnIndex}`,
        status: 'completed',
        model: 'pi',
        activeTurnIndex: turnIndex,
        createdAt: turnIndex,
        events: [],
        projectionRetainedBytesEstimate: 16 * 1024 * 1024,
        agentRuns: [{
          key: `run-${turnIndex}`,
          runId: `run-${turnIndex}`,
          turnId: `turn-${turnIndex}`,
          turnIndex,
          items: [{
            kind: 'assistant',
            key: `assistant-${turnIndex}`,
            runId: `run-${turnIndex}`,
            segmentId: `assistant-${turnIndex}`,
            text: `answer-${turnIndex}`,
            isFinal: true,
          }],
        }],
      }],
    })
  }
  const runtime = new SurfaceChatTurnRuntime(() => api)

  runtime.beginConversation('conversation-1')
  runtime.setVolatileInputs(null, 'session-1')
  await flush()

  assert.equal(await runtime.ensureRichTurns([0, 1, 2, 3, 4, 5], { layoutWidth: 760 }), 6)
  assert.deepEqual(runtime.getSnapshot().agentRuns.map((run) => run.turnIndex), [0, 1, 2, 3, 4, 5])
  assert.equal(runtime.getSnapshot().viewportLayoutPlansByTurnIndex.size, 6)

  await runtime.ensureRichTurns([5], { layoutWidth: 760 })
  assert.equal(runtime.getSnapshot().agentRuns.length, 4)
  assert.equal(runtime.getSnapshot().viewportLayoutPlansByTurnIndex.size, 6)

  assert.equal(await runtime.ensureRichTurns([0], { layoutWidth: 760 }), 1)
  assert.equal(api.hydrateCalls.filter((call) => call.turnIndex === 0).length, 2)
  assert.equal(runtime.getSnapshot().viewportLayoutPlansByTurnIndex.size, 6)
  runtime.endConversation()
})

test('preloads deterministic geometry for all historical turns without retaining rich rows', async () => {
  const api = new FakeChatTurnApi()
  for (let turnIndex = 0; turnIndex < 30; turnIndex += 1) {
    api.projectionResponses.set(turnIndex, {
      ok: true,
      turns: [{
        turnId: `turn-${turnIndex}`,
        requestId: `request-${turnIndex}`,
        status: 'completed',
        model: 'pi',
        activeTurnIndex: turnIndex,
        createdAt: turnIndex,
        events: [],
        projectionRetainedBytesEstimate: 4 * 1024 * 1024,
        agentRuns: [{
          key: `run-${turnIndex}`,
          runId: `run-${turnIndex}`,
          turnId: `turn-${turnIndex}`,
          turnIndex,
          items: [{
            kind: 'assistant',
            key: `assistant-${turnIndex}`,
            runId: `run-${turnIndex}`,
            segmentId: `assistant-${turnIndex}`,
            text: `deterministic answer ${turnIndex}`,
            isFinal: true,
          }],
        }],
      }],
    })
  }
  const runtime = new SurfaceChatTurnRuntime(() => api)

  runtime.beginConversation('conversation-1')
  runtime.setVolatileInputs(null, 'session-1')
  await flush()

  const allTurnIndexes = Array.from({ length: 30 }, (_, turnIndex) => turnIndex)
  assert.equal(await runtime.preloadLayoutPlans(allTurnIndexes, { layoutWidth: 760 }), 30)
  assert.equal(runtime.getSnapshot().agentRuns.length, 0)
  assert.equal(runtime.getSnapshot().viewportLayoutPlansByTurnIndex.size, 30)

  assert.equal(await runtime.ensureRichTurns([29], { layoutWidth: 760 }), 1)
  assert.deepEqual(runtime.getSnapshot().agentRuns.map((run) => run.turnIndex), [29])
  assert.equal(runtime.getSnapshot().viewportLayoutPlansByTurnIndex.size, 30)
  runtime.endConversation()
})

test('deduplicates overlapping rich and layout projection requests', async () => {
  const api = new FakeChatTurnApi()
  api.projectionResponses.set(12, {
    ok: true,
    turns: [{
      turnId: 'turn-12',
      requestId: 'request-12',
      status: 'completed',
      model: 'pi',
      activeTurnIndex: 12,
      createdAt: 12,
      events: [],
      projectionRetainedBytesEstimate: 128 * 1024,
      agentRuns: [{
        key: 'run-12',
        runId: 'run-12',
        turnId: 'turn-12',
        turnIndex: 12,
        items: [{
          kind: 'assistant',
          key: 'assistant-12',
          runId: 'run-12',
          segmentId: 'assistant-12',
          text: 'shared projection',
          isFinal: true,
        }],
      }],
    }],
  })
  const runtime = new SurfaceChatTurnRuntime(() => api)
  runtime.beginConversation('conversation-1')
  runtime.setVolatileInputs(null, 'session-1')
  await flush()

  const richProjection = runtime.ensureRichTurns([12], {
    deferPublication: true,
    layoutWidth: 760,
  })
  const layoutProjection = runtime.preloadLayoutPlans([12], { layoutWidth: 760 })
  await Promise.all([richProjection, layoutProjection])

  assert.equal(api.hydrateCalls.filter((call) => call.turnIndex === 12).length, 1)
  assert.deepEqual(runtime.getSnapshot().agentRuns, [])

  const snapshotBeforeRepeat = runtime.getSnapshot()
  await runtime.preloadLayoutPlans([12], { layoutWidth: 760 })
  assert.equal(runtime.getSnapshot(), snapshotBeforeRepeat)
  runtime.endConversation()
})

test('publishes each prepared rich turn atomically with its exact geometry after scroll settles', async () => {
  const api = new FakeChatTurnApi()
  for (const turnIndex of [7, 8, 9]) {
    api.projectionResponses.set(turnIndex, {
      ok: true,
      turns: [{
        turnId: `turn-${turnIndex}`,
        requestId: `request-${turnIndex}`,
        status: 'completed',
        model: 'pi',
        activeTurnIndex: turnIndex,
        createdAt: turnIndex,
        events: [],
        projectionRetainedBytesEstimate: 128 * 1024,
        renderManifest: {
          version: 2,
          finalAssistantBlocks: [{
            proseCharacterCount: 8,
            proseExplicitLineCount: 1,
            codeBlockLineCounts: [],
            imageCount: 0,
            blockBreakCount: 0,
            headingCount: 0,
            listItemCount: 0,
            tableRowCount: 0,
          }],
          topLevelStatusBlocks: [],
          planDocumentBlocks: [],
          workBlocks: [],
          contextCompactionCount: 0,
          compactionToolCount: 0,
          fileSummaryCounts: [],
          orderedBlocks: [{ kind: 'final-assistant', blockIndex: 0 }],
        },
        agentRuns: [{
          key: `run-${turnIndex}`,
          runId: `run-${turnIndex}`,
          turnId: `turn-${turnIndex}`,
          turnIndex,
          items: [{
            kind: 'assistant',
            key: `assistant-${turnIndex}`,
            runId: `run-${turnIndex}`,
            segmentId: `assistant-${turnIndex}`,
            text: `answer-${turnIndex}`,
            isFinal: true,
          }],
        }],
      }],
    })
  }
  const runtime = new SurfaceChatTurnRuntime(() => api)
  runtime.beginConversation('conversation-1')
  runtime.setVolatileInputs(null, 'session-1')
  await flush()

  assert.equal(await runtime.ensureRichTurns([7, 8], {
    visibleTurnIndexes: [7],
    deferPublication: true,
    incrementalPublication: true,
    layoutWidth: 760,
  }), 2)
  assert.deepEqual(runtime.getSnapshot().agentRuns, [])
  assert.deepEqual([...runtime.getSnapshot().viewportRenderManifestsByTurnIndex.keys()], [])
  assert.deepEqual([...runtime.getSnapshot().viewportLayoutPlansByTurnIndex.keys()], [])

  assert.equal(await runtime.preloadLayoutPlans([7, 8, 9], { layoutWidth: 760 }), 1)
  assert.deepEqual([...runtime.getSnapshot().viewportRenderManifestsByTurnIndex.keys()], [])
  assert.deepEqual([...runtime.getSnapshot().viewportLayoutPlansByTurnIndex.keys()], [])

  const publishedSnapshots: ReturnType<typeof runtime.getSnapshot>[] = []
  const unsubscribe = runtime.subscribe(() => publishedSnapshots.push(runtime.getSnapshot()))

  void runtime.ensureRichTurns([7, 8], {
    visibleTurnIndexes: [7],
    deferPublication: false,
    incrementalPublication: true,
    layoutWidth: 760,
  })
  await runtime.preloadLayoutPlans([7, 8, 9], { layoutWidth: 760 })
  assert.deepEqual(runtime.getSnapshot().agentRuns, [])
  assert.deepEqual(
    [...runtime.getSnapshot().viewportRenderManifestsByTurnIndex.keys()],
    [8, 9],
  )
  assert.deepEqual(
    [...runtime.getSnapshot().viewportLayoutPlansByTurnIndex.keys()],
    [8, 9],
  )

  await new Promise<void>((resolve) => setTimeout(resolve, 20))
  assert.equal(runtime.getSnapshot().agentRuns.length, 1)
  assert.deepEqual(
    [...runtime.getSnapshot().viewportRenderManifestsByTurnIndex.keys()].sort((a, b) => a - b),
    [7, 8, 9],
  )
  assert.deepEqual(
    [...runtime.getSnapshot().viewportLayoutPlansByTurnIndex.keys()].sort((a, b) => a - b),
    [7, 8, 9],
  )
  await new Promise<void>((resolve) => setTimeout(resolve, 20))
  assert.equal(runtime.getSnapshot().agentRuns.length, 2)
  assert.deepEqual(
    [...runtime.getSnapshot().viewportRenderManifestsByTurnIndex.keys()].sort((a, b) => a - b),
    [7, 8, 9],
  )
  assert.deepEqual(
    [...runtime.getSnapshot().viewportLayoutPlansByTurnIndex.keys()].sort((a, b) => a - b),
    [7, 8, 9],
  )
  for (const snapshot of publishedSnapshots) {
    for (const run of snapshot.agentRuns) {
      if (run.turnIndex !== 7 && run.turnIndex !== 8) continue
      assert.equal(snapshot.viewportRenderManifestsByTurnIndex.has(run.turnIndex), true)
      assert.equal(snapshot.viewportLayoutPlansByTurnIndex.has(run.turnIndex), true)
    }
  }
  unsubscribe()
  runtime.endConversation()
})

test('publishes reduced plan progress and clears it when the surface changes conversations', async () => {
  const api = new FakeChatTurnApi()
  api.activeResponse = { ok: true, turnId: 'turn-plan' }
  const runtime = new SurfaceChatTurnRuntime(() => api)

  runtime.beginConversation('conversation-1')
  runtime.setVolatileInputs(null, 'session-1')
  await flush()
  api.emitEvents('turn-plan', [
    event('turn-plan', 1, 'turn.started'),
    event('turn-plan', 2, 'tool.completed', {
      toolId: 'create-1',
      toolName: 'TaskCreate',
      planMutation: {
        operation: 'upsert',
        id: '1',
        content: 'Verify the Claude flow',
        status: 'in_progress',
      },
    }),
  ])
  await flushCoalescedCommit()

  assert.deepEqual(runtime.getSnapshot().planProgress, [{
    turnId: 'turn-plan',
    key: 'plan:turn-plan',
    contributingToolIds: ['create-1'],
    steps: [{ id: '1', content: 'Verify the Claude flow', status: 'in_progress' }],
    totalCount: 1,
    completedCount: 0,
    currentStepIndex: 0,
    lastSeq: 2,
  }])

  runtime.beginConversation('conversation-2')
  assert.deepEqual(runtime.getSnapshot().planProgress, [])
  runtime.endConversation()
})

test('immediately backfills skipped live patch sequences before a later event can hide them', async () => {
  const api = new FakeChatTurnApi()
  api.activeResponse = { ok: true, turnId: 'turn-patch-gap' }
  const runtime = new SurfaceChatTurnRuntime(() => api)

  runtime.beginConversation('conversation-1')
  runtime.setVolatileInputs(null, 'session-1')
  await flush()

  api.emitEvents('turn-patch-gap', [
    event('turn-patch-gap', 1, 'turn.started'),
    event('turn-patch-gap', 2, 'message.completed', {
      itemId: 'assistant-before-edit',
      text: 'Applying the edit now.',
    }),
  ])
  await flushCoalescedCommit()

  const patchEvent = event('turn-patch-gap', 3, 'file.patch.updated', {
    toolId: 'edit-call-1',
    snapshotScope: 'item',
    snapshotPaths: ['index.html'],
    file: {
      path: 'index.html',
      kind: 'modify',
      linesAdded: 17,
      linesRemoved: 7,
      patch: '@@ -1 +1 @@\n-old\n+new',
    },
  })
  api.resumeByTurn.set('turn-patch-gap', {
    ok: true,
    events: [patchEvent],
  })
  const resumeCallsBeforeGap = api.resumeCalls.length

  // Simulate the transport dropping seq 3 but delivering seq 4. A max-seq
  // cursor would resume after 4 forever and the live edit row would only appear
  // when completion metadata arrived. The contiguous cursor must notice the gap
  // and immediately resume after seq 2.
  api.emitEvents('turn-patch-gap', [
    event('turn-patch-gap', 4, 'turn.heartbeat', { message: 'Still working.' }),
  ])
  await flushCoalescedCommit()

  const gapResumeCalls = api.resumeCalls.slice(resumeCallsBeforeGap)
  assert.ok(
    gapResumeCalls.some((call) => call.turnId === 'turn-patch-gap' && call.afterSeq === 2),
    'sequence gap triggered an immediate resume from the last contiguous event',
  )
  const serializedRuns = JSON.stringify(runtime.getSnapshot().agentRuns)
  assert.equal(serializedRuns.includes('index.html'), true)
  assert.equal(serializedRuns.includes('"linesAdded":17'), true)
  assert.equal(serializedRuns.includes('"linesRemoved":7'), true)
  runtime.endConversation()
})

test('does not resurrect a stopped turn when a stale hint points back to it', async () => {
  const api = new FakeChatTurnApi()
  api.activeResponse = { ok: true, turnId: 'turn-1' }
  const runtime = new SurfaceChatTurnRuntime(() => api)

  runtime.beginConversation('conversation-1')
  runtime.setVolatileInputs(null, 'session-1')
  await flush()
  api.emitEnd('turn-1', COMPLETED_END)
  await flush()
  assert.equal(runtime.getSnapshot().isStreaming, false)

  // After a stop the host nulls activeTurnId; later it can re-surface the same,
  // now-ended id as a hint. It must stay detached.
  runtime.setVolatileInputs('turn-1', 'session-1')
  assert.equal(runtime.getSnapshot().isStreaming, false)
  assert.equal(api.isSubscribed('turn-1'), false)
})

test('switching conversations does not re-attach the previous turn via a stale hint', async () => {
  const api = new FakeChatTurnApi()
  api.activeResponse = { ok: true, turnId: null } // no discovery — attach via the host hint
  const runtime = new SurfaceChatTurnRuntime(() => api)

  // Conversation A, attached to turn-a via the host-pushed hint.
  runtime.beginConversation('conversation-a')
  runtime.setVolatileInputs('turn-a', 'session-1')
  await flush()
  assert.ok(api.isSubscribed('turn-a'))
  const resumesForABeforeSwitch = api.resumeCalls.filter((call) => call.turnId === 'turn-a').length

  // Switch to conversation B, replaying the hook's effect order within one
  // commit: beginConversation (effect 1) then setVolatileInputs (effect 2).
  // beginConversation must not reconcile against conversation A's stale hint.
  runtime.beginConversation('conversation-b')
  runtime.setVolatileInputs('turn-b', 'session-1')
  await flush()

  // No extra resume fired for the old turn (no spurious attach); the new turn
  // is the one now attached.
  assert.equal(
    api.resumeCalls.filter((call) => call.turnId === 'turn-a').length,
    resumesForABeforeSwitch,
  )
  assert.equal(api.isSubscribed('turn-a'), false)
  assert.ok(api.isSubscribed('turn-b'))

  // turn-b is still attached — clear its live resume poll so the test runner's
  // event loop can drain and the process exits (other tests end/detach their
  // turn, which tears the poll down for them).
  runtime.endConversation()
})

test('a live end supersedes an older resume and duplicate ends share one final drain', async (t) => {
  const api = new FakeChatTurnApi()
  const requests: Array<(value: BrowserShellChatTurnResumeResponse) => void> = []
  api.resumeTurn = () => new Promise(resolve => requests.push(resolve))
  const runtime = new SurfaceChatTurnRuntime(() => api)
  t.after(() => runtime.endConversation())
  runtime.beginConversation('conversation-1')
  runtime.setVolatileInputs('turn-final', 'session-1')
  await flush()
  assert.equal(requests.length, 1)
  api.emitEnd('turn-final', COMPLETED_END)
  api.emitEnd('turn-final', COMPLETED_END)
  assert.equal(requests.length, 2)
  requests[0]({ ok: true, events: [], end: { ok: false, reason: 'aborted' } })
  await flush()
  assert.equal(runtime.getSnapshot().isStreaming, true)
  requests[1]({ ok: true, events: [
    event('turn-final', 1, 'turn.started'),
    event('turn-final', 2, 'message.completed', { itemId: 'last', text: 'final reply' }),
  ] })
  await flush()
  assert.equal(runtime.getSnapshot().isStreaming, false)
  assert.deepEqual(runtime.getSnapshot().end, COMPLETED_END)
  assert.equal(runtime.getSnapshot().endedTurnId, 'turn-final')
  assert.equal(runtime.getSnapshot().agentRuns.length, 1)
  assert.equal(api.isSubscribed('turn-final'), false)
})

test('drains journaled events via resume before honoring an end', async () => {
  const api = new FakeChatTurnApi()
  api.activeResponse = { ok: true, turnId: 'turn-9' }
  const runtime = new SurfaceChatTurnRuntime(() => api)

  runtime.beginConversation('conversation-1')
  runtime.setVolatileInputs(null, 'session-1')
  await flush()

  // Surface saw the start + partial message live but missed turn.completed (it
  // lands in the journal); resume must backfill it when the end arrives.
  api.emitEvents('turn-9', [
    event('turn-9', 1, 'turn.started'),
    event('turn-9', 2, 'message.delta', { itemId: 'assistant-1', text: 'partial' }),
  ])
  api.resumeByTurn.set('turn-9', {
    ok: true,
    events: [event('turn-9', 3, 'turn.completed', { exitCode: 0 })],
  })
  const resumeCallsBeforeEnd = api.resumeCalls.length

  api.emitEnd('turn-9', COMPLETED_END)
  await flush()

  assert.ok(api.resumeCalls.filter((call) => call.turnId === 'turn-9').length > resumeCallsBeforeEnd)
  assert.equal(runtime.getSnapshot().isStreaming, false)
  assert.equal(runtime.getSnapshot().agentRuns.length, 1)
})

test('prunes stale reduced runs when a resubmit replacement starts at an earlier turn index', async () => {
  const api = new FakeChatTurnApi()
  api.hydrateResponse = {
    ok: true,
    turns: [
      {
        turnId: 'turn-1',
        requestId: 'req-1',
        status: 'completed',
        model: 'pi',
        activeTurnIndex: 0,
        createdAt: 1,
        events: [
          event('turn-1', 1, 'turn.started'),
          event('turn-1', 2, 'message.completed', { itemId: 'assistant-1', text: 'kept answer' }),
          event('turn-1', 3, 'turn.completed', { exitCode: 0 }),
        ],
      },
      {
        turnId: 'turn-stale',
        requestId: 'req-stale',
        status: 'completed',
        model: 'pi',
        activeTurnIndex: 1,
        createdAt: 2,
        events: [
          event('turn-stale', 1, 'turn.started'),
          event('turn-stale', 2, 'message.completed', { itemId: 'assistant-stale', text: 'stale answer' }),
          event('turn-stale', 3, 'turn.completed', { exitCode: 0 }),
        ],
      },
    ],
  }
  api.activeResponse = { ok: true, turnId: null }
  const runtime = new SurfaceChatTurnRuntime(() => api)

  runtime.beginConversation('conversation-1')
  runtime.setVolatileInputs(null, 'session-1')
  await flush()

  assert.equal(JSON.stringify(runtime.getSnapshot().agentRuns).includes('stale answer'), true)

  runtime.setVolatileInputs('turn-replacement', 'session-1', 1)
  assert.equal(JSON.stringify(runtime.getSnapshot().agentRuns).includes('stale answer'), false)
  assert.ok(api.isSubscribed('turn-replacement'))

  api.emitEvents('turn-replacement', [
    event('turn-replacement', 1, 'turn.started'),
    event('turn-replacement', 2, 'message.completed', { itemId: 'assistant-replacement', text: 'replacement answer' }),
  ])
  await flushCoalescedCommit()

  const snapshot = runtime.getSnapshot()
  const serializedRuns = JSON.stringify(snapshot.agentRuns)
  assert.equal(serializedRuns.includes('kept answer'), true)
  assert.equal(serializedRuns.includes('replacement answer'), true)
  assert.equal(serializedRuns.includes('stale answer'), false)
  assert.deepEqual(snapshot.agentRuns.map((run) => run.turnIndex), [0, 1])

  runtime.endConversation()
})

test('prunes stale reduced runs from an index-only pending resubmit boundary', async () => {
  const api = new FakeChatTurnApi()
  api.hydrateResponse = {
    ok: true,
    turns: [
      {
        turnId: 'turn-1',
        requestId: 'req-1',
        status: 'completed',
        model: 'pi',
        activeTurnIndex: 0,
        createdAt: 1,
        events: [
          event('turn-1', 1, 'turn.started'),
          event('turn-1', 2, 'message.completed', { itemId: 'assistant-1', text: 'kept answer' }),
          event('turn-1', 3, 'turn.completed', { exitCode: 0 }),
        ],
      },
      {
        turnId: 'turn-stale',
        requestId: 'req-stale',
        status: 'completed',
        model: 'pi',
        activeTurnIndex: 1,
        createdAt: 2,
        events: [
          event('turn-stale', 1, 'turn.started'),
          event('turn-stale', 2, 'message.completed', { itemId: 'assistant-stale', text: 'stale answer' }),
          event('turn-stale', 3, 'turn.completed', { exitCode: 0 }),
        ],
      },
    ],
  }
  api.activeResponse = { ok: true, turnId: null }
  const runtime = new SurfaceChatTurnRuntime(() => api)

  runtime.beginConversation('conversation-1')
  runtime.setVolatileInputs(null, 'session-1')
  await flush()

  assert.equal(JSON.stringify(runtime.getSnapshot().agentRuns).includes('stale answer'), true)

  // On retry/resubmit, the session snapshot becomes streaming before main has
  // allocated the replacement turn id. The pending activeTurnIndex alone must
  // be enough to hide the superseded failed run, otherwise the UI flashes the
  // stale run as an active "Working" block before switching to "Thinking".
  runtime.setVolatileInputs(null, 'session-1', 1)
  assert.equal(JSON.stringify(runtime.getSnapshot().agentRuns).includes('stale answer'), false)
  assert.equal(runtime.getSnapshot().isStreaming, false)
  assert.equal(api.isSubscribed('pending-replacement:1'), false)

  runtime.setVolatileInputs('turn-replacement', 'session-1', 1)
  assert.ok(api.isSubscribed('turn-replacement'))

  api.emitEvents('turn-replacement', [
    event('turn-replacement', 1, 'turn.started'),
    event('turn-replacement', 2, 'message.completed', { itemId: 'assistant-replacement', text: 'replacement answer' }),
  ])
  await flushCoalescedCommit()

  const serializedRuns = JSON.stringify(runtime.getSnapshot().agentRuns)
  assert.equal(serializedRuns.includes('kept answer'), true)
  assert.equal(serializedRuns.includes('replacement answer'), true)
  assert.equal(serializedRuns.includes('stale answer'), false)

  runtime.endConversation()
})

test('honors a replacement boundary recorded before hydrate resolves', async () => {
  // Production effect order: the hook forwards setVolatileInputs synchronously
  // right after beginConversation, BEFORE the async hydrate resolves. Here the
  // hint's prune runs against an empty reducer, so hydrate must not resurrect a
  // superseded turn whose row main hasn't dropped yet.
  const api = new FakeChatTurnApi()
  api.hydrateResponse = {
    ok: true,
    turns: [
      {
        turnId: 'turn-1',
        requestId: 'req-1',
        status: 'completed',
        model: 'pi',
        activeTurnIndex: 0,
        createdAt: 1,
        events: [
          event('turn-1', 1, 'turn.started'),
          event('turn-1', 2, 'message.completed', { itemId: 'assistant-1', text: 'kept answer' }),
          event('turn-1', 3, 'turn.completed', { exitCode: 0 }),
        ],
      },
      {
        turnId: 'turn-stale',
        requestId: 'req-stale',
        status: 'completed',
        model: 'pi',
        activeTurnIndex: 1,
        createdAt: 2,
        events: [
          event('turn-stale', 1, 'turn.started'),
          event('turn-stale', 2, 'message.completed', { itemId: 'assistant-stale', text: 'stale answer' }),
          event('turn-stale', 3, 'turn.completed', { exitCode: 0 }),
        ],
      },
    ],
  }
  api.activeResponse = { ok: true, turnId: null }
  const runtime = new SurfaceChatTurnRuntime(() => api)

  runtime.beginConversation('conversation-1')
  // Hint arrives before hydrate has a chance to resolve.
  runtime.setVolatileInputs('turn-replacement', 'session-1', 1)
  await flush()

  const serializedRuns = JSON.stringify(runtime.getSnapshot().agentRuns)
  assert.equal(serializedRuns.includes('kept answer'), true)
  assert.equal(serializedRuns.includes('stale answer'), false)

  runtime.endConversation()
})

test('honors an index-only replacement boundary recorded before hydrate resolves', async () => {
  // Resubmit snapshots can expose the replacement turn index before main has
  // allocated or published a concrete replacement turn id. Hydrate must still
  // honor that pending boundary; otherwise a stale journaled failed run can
  // reappear after the empty-reducer prune has already run.
  const api = new FakeChatTurnApi()
  api.hydrateResponse = {
    ok: true,
    turns: [
      {
        turnId: 'turn-1',
        requestId: 'req-1',
        status: 'completed',
        model: 'pi',
        activeTurnIndex: 0,
        createdAt: 1,
        events: [
          event('turn-1', 1, 'turn.started'),
          event('turn-1', 2, 'message.completed', { itemId: 'assistant-1', text: 'kept answer' }),
          event('turn-1', 3, 'turn.completed', { exitCode: 0 }),
        ],
      },
      {
        turnId: 'turn-stale',
        requestId: 'req-stale',
        status: 'completed',
        model: 'pi',
        activeTurnIndex: 1,
        createdAt: 2,
        events: [
          event('turn-stale', 1, 'turn.started'),
          event('turn-stale', 2, 'message.completed', { itemId: 'assistant-stale', text: 'stale answer' }),
          event('turn-stale', 3, 'turn.completed', { exitCode: 0 }),
        ],
      },
    ],
  }
  api.activeResponse = { ok: true, turnId: null }
  const runtime = new SurfaceChatTurnRuntime(() => api)

  runtime.beginConversation('conversation-1')
  // Pending index arrives before hydrate resolves, but activeTurnId is still null.
  runtime.setVolatileInputs(null, 'session-1', 1)
  await flush()

  const serializedRuns = JSON.stringify(runtime.getSnapshot().agentRuns)
  assert.equal(serializedRuns.includes('kept answer'), true)
  assert.equal(serializedRuns.includes('stale answer'), false)
  assert.equal(api.isSubscribed('pending-replacement:1'), false)

  runtime.endConversation()
})

test('reset on conversation change disposes the old reduction', async () => {
  const api = new FakeChatTurnApi()
  api.activeResponse = { ok: true, turnId: 'turn-1' }
  const runtime = new SurfaceChatTurnRuntime(() => api)

  runtime.beginConversation('conversation-1')
  runtime.setVolatileInputs(null, 'session-1')
  await flush()
  api.emitEvents('turn-1', [
    event('turn-1', 1, 'turn.started'),
    event('turn-1', 2, 'message.delta', { itemId: 'assistant-1', text: 'Hi' }),
  ])
  await flushCoalescedCommit()
  assert.equal(runtime.getSnapshot().agentRuns.length, 1)

  // Switching conversations rebuilds a fresh reducer and detaches.
  api.activeResponse = { ok: true, turnId: null }
  runtime.beginConversation('conversation-2')
  await flush()

  const snapshot = runtime.getSnapshot()
  assert.equal(snapshot.agentRuns.length, 0)
  assert.equal(snapshot.end, null)
  assert.equal(snapshot.isStreaming, false)
  assert.equal(api.isSubscribed('turn-1'), false)
})

test('polls resume on an interval while a turn is attached', async () => {
  mock.timers.enable({ apis: ['setInterval'] })
  try {
    const api = new FakeChatTurnApi()
    api.activeResponse = { ok: true, turnId: 'turn-1' }
    const runtime = new SurfaceChatTurnRuntime(() => api)

    runtime.beginConversation('conversation-1')
    runtime.setVolatileInputs(null, 'session-1')
    await flush()
    const callsAfterAttach = api.resumeCalls.length

    mock.timers.tick(2_000)
    await flush()
    assert.ok(api.resumeCalls.length > callsAfterAttach, 'poll issued another resume')

    // Ending stops the poll: further ticks produce no new resume calls.
    api.emitEnd('turn-1', COMPLETED_END)
    await flush()
    const callsAfterEnd = api.resumeCalls.length
    mock.timers.tick(2_000)
    await flush()
    assert.equal(api.resumeCalls.length, callsAfterEnd)
  } finally {
    mock.timers.reset()
  }
})

test('falls back to the hydrated end when there is no live turn', async () => {
  const api = new FakeChatTurnApi()
  api.hydrateResponse = {
    ok: true,
    turns: [
      {
        turnId: 'turn-old',
        requestId: 'req-1',
        status: 'completed',
        model: 'pi',
        activeTurnIndex: 0,
        createdAt: 1,
        events: [
          event('turn-old', 1, 'turn.started'),
          event('turn-old', 2, 'message.delta', { itemId: 'assistant-1', text: 'done' }),
          event('turn-old', 3, 'turn.completed', { exitCode: 0 }),
        ],
        end: COMPLETED_END,
      },
    ],
  }
  api.activeResponse = { ok: true, turnId: null }
  const runtime = new SurfaceChatTurnRuntime(() => api)

  runtime.beginConversation('conversation-1')
  runtime.setVolatileInputs(null, 'session-1')
  await flush()

  const snapshot = runtime.getSnapshot()
  assert.equal(snapshot.isStreaming, false)
  assert.deepEqual(snapshot.end, COMPLETED_END)
  assert.equal(snapshot.agentRuns.length, 1)
})

test('projects agent-initiated parent turn metadata into hydrated runs', async () => {
  const api = new FakeChatTurnApi()
  api.hydrateResponse = {
    ok: true,
    turns: [
      {
        turnId: 'turn-agent',
        requestId: 'req-agent',
        status: 'completed',
        model: 'pi',
        activeTurnIndex: 2,
        createdAt: 1,
        events: [
          event('turn-agent', 1, 'turn.started', { origin: 'agent', parentTurnIndex: 0 }),
          event('turn-agent', 2, 'message.completed', {
            itemId: 'assistant-agent',
            text: 'Background task finished: demo',
          }),
          event('turn-agent', 3, 'turn.completed', { exitCode: 0 }),
        ],
        end: COMPLETED_END,
      },
    ],
  }
  api.activeResponse = { ok: true, turnId: null }
  const runtime = new SurfaceChatTurnRuntime(() => api)

  runtime.beginConversation('conversation-1')
  runtime.setVolatileInputs(null, 'session-1')
  await flush()

  const run = runtime.getSnapshot().agentRuns[0]
  assert.equal(run?.turnIndex, 2)
  assert.equal(run?.origin, 'agent')
  assert.equal(run?.parentTurnIndex, 0)
})

function hydratedTurnZero() {
  return {
    turnId: 'turn-0',
    requestId: 'req-0',
    status: 'completed' as const,
    model: 'pi',
    activeTurnIndex: 0,
    createdAt: 1,
    events: [
      event('turn-0', 1, 'turn.started'),
      event('turn-0', 2, 'message.completed', { itemId: 'assistant-0', text: 'earlier answer' }),
      event('turn-0', 3, 'turn.completed', { exitCode: 0 }),
    ],
  }
}

async function streamAndEndLiveTurn(api: FakeChatTurnApi, runtime: SurfaceChatTurnRuntime): Promise<void> {
  runtime.beginConversation('conversation-1')
  runtime.setVolatileInputs(null, 'session-1')
  await flush()

  // The host snapshot names the live turn with its id AND index together (the
  // radius turn store publishes them atomically while a turn is active).
  runtime.setVolatileInputs('turn-live', 'session-1', 1)
  assert.ok(api.isSubscribed('turn-live'))

  api.emitEvents('turn-live', [
    event('turn-live', 1, 'turn.started'),
    event('turn-live', 2, 'message.completed', { itemId: 'assistant-live', text: 'streamed answer' }),
    event('turn-live', 3, 'turn.completed', { exitCode: 0 }),
  ])
  await flushCoalescedCommit()
  assert.equal(JSON.stringify(runtime.getSnapshot().agentRuns).includes('streamed answer'), true)

  api.emitEnd('turn-live', COMPLETED_END)
  await flush()
}

test('keeps the finished turn when the host clears both hints at turn end', async () => {
  // The snapshot sequence the (gated) host emits across an ordinary turn's
  // lifetime: (turn-live, 1) while streaming, then (null, null) once the radius
  // turn store ends the turn — the store derives its index atomically from its
  // id, and resolvePendingReplacementIndex never fills the index back in for a
  // send. The finished turn must survive the hint clearing.
  const api = new FakeChatTurnApi()
  api.hydrateResponse = { ok: true, turns: [hydratedTurnZero()] }
  api.activeResponse = { ok: true, turnId: null }
  const runtime = new SurfaceChatTurnRuntime(() => api)

  await streamAndEndLiveTurn(api, runtime)

  runtime.setVolatileInputs(null, 'session-1', null)
  const serializedRuns = JSON.stringify(runtime.getSnapshot().agentRuns)
  assert.equal(serializedRuns.includes('earlier answer'), true)
  assert.equal(serializedRuns.includes('streamed answer'), true)

  runtime.endConversation()
})

test('an index-only hint surviving past turn end destroys the finished turn', async () => {
  // Pins WHY the host gates the pending index (resolvePendingReplacementIndex):
  // `endTurn` nulls the store's activeTurnId while the legacy streaming-session
  // lifecycle can still read 'streaming', and its activeTurnIndex names the turn
  // that just finished. Un-gated, the snapshot emitted in that window was
  // {activeTurnId: null, activeTurnIndex: K} — which this runtime interprets as
  // a pending resubmit boundary and destructively prunes the finished turn (the
  // "streamed message goes blank" bug). When turn replacement becomes an
  // event-carried fact and this prune path is deleted, this hint must become
  // inert and the pruned assertions below flip to survival.
  const api = new FakeChatTurnApi()
  api.hydrateResponse = { ok: true, turns: [hydratedTurnZero()] }
  api.activeResponse = { ok: true, turnId: null }
  const runtime = new SurfaceChatTurnRuntime(() => api)

  await streamAndEndLiveTurn(api, runtime)

  runtime.setVolatileInputs(null, 'session-1', 1)
  const serializedRuns = JSON.stringify(runtime.getSnapshot().agentRuns)
  assert.equal(serializedRuns.includes('earlier answer'), true)
  assert.equal(serializedRuns.includes('streamed answer'), false)

  runtime.endConversation()
})

test('clearing layout interest drops queued projections after the in-flight turn', async () => {
  const api = new FakeChatTurnApi()
  const runtime = new SurfaceChatTurnRuntime(() => api)
  runtime.beginConversation('conversation-1')
  await flush()
  const work = runtime.preloadLayoutPlans([1, 2, 3], { layoutWidth: 760 })
  await runtime.preloadLayoutPlans([])
  await work
  assert.deepEqual(api.hydrateCalls.filter(call => call.projectionOnly).map(call => call.turnIndex), [1])
  runtime.endConversation()
})
