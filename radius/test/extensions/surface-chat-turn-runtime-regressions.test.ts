import test from 'node:test'
import assert from 'node:assert/strict'

import type { CanonicalRadiusAgentEvent } from '@inspector/chat-core'
import type {
  BrowserShellChatEndPayload,
  BrowserShellChatTurnActiveForConversationResponse,
  BrowserShellChatTurnHydrateRequest,
  BrowserShellChatTurnHydrateResponse,
  BrowserShellChatTurnHydratedTurn,
  BrowserShellChatTurnResumeResponse,
} from '../../src/shared/chat/contracts.ts'

import {
  SurfaceChatTurnRuntime,
  type RadiusCoreChatTurnApi,
} from '../../src/renderer/internal-pages/chat/surface-chat-turn-runtime.ts'
import * as canonicalRadiusEventsModule from '../../../packages/chat-core/src/agent/canonical-radius-events.ts'
import * as radiusEventReducerModule from '../../../packages/chat-core/src/agent/radius-event-reducer.ts'

const canonicalRadiusEvents = (
  canonicalRadiusEventsModule as typeof canonicalRadiusEventsModule & {
    default?: typeof canonicalRadiusEventsModule
  }
).default ?? canonicalRadiusEventsModule
const { createCanonicalRadiusAgentEvent } = canonicalRadiusEvents
const radiusEventReducer = (
  radiusEventReducerModule as typeof radiusEventReducerModule & {
    default?: typeof radiusEventReducerModule
  }
).default ?? radiusEventReducerModule
const { RadiusAgentEventReducer } = radiusEventReducer

// Regression contracts for the memory-bound history migration. Each test pins a
// behavior the measured-height virtualizer and the transcript's per-identity
// layout caches depend on. A failing test here means the corresponding
// regression is present, not that the test is wrong: see the assertion
// messages for the observable symptom.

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

async function flush(): Promise<void> {
  for (let i = 0; i < 3; i += 1) await new Promise<void>((resolve) => setImmediate(resolve))
}

async function flushCoalescedCommit(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 20))
  await flush()
}

function hydratedTurn(turnIndex: number): BrowserShellChatTurnHydratedTurn {
  return {
    turnId: `turn-${turnIndex}`,
    requestId: `request-${turnIndex}`,
    status: 'completed',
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
  }
}

function projectionResponse(turnIndex: number): BrowserShellChatTurnHydrateResponse {
  return {
    ok: true,
    turns: [{
      turnId: `turn-${turnIndex}`,
      requestId: `request-${turnIndex}`,
      status: 'completed',
      model: 'pi',
      activeTurnIndex: turnIndex,
      createdAt: turnIndex,
      events: [],
      projectionRetainedBytesEstimate: 64 * 1024,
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
          text: `Historical answer ${turnIndex} with enough prose to wrap across a couple of lines of transcript width.`,
          isFinal: true,
        }],
      }],
    }],
  }
}

class FakeChatTurnApi implements RadiusCoreChatTurnApi {
  hydrateResponse: BrowserShellChatTurnHydrateResponse = { ok: true, turns: [] }
  readonly projectionResponses = new Map<number, BrowserShellChatTurnHydrateResponse | Promise<BrowserShellChatTurnHydrateResponse>>()
  activeResponse: BrowserShellChatTurnActiveForConversationResponse = { ok: true, turnId: null }
  readonly resumeByTurn = new Map<string, BrowserShellChatTurnResumeResponse>()
  readonly hydrateCalls: BrowserShellChatTurnHydrateRequest[] = []
  /** Turn indexes whose next projection request rejects once (transient IPC failure). */
  readonly failOnceTurnIndexes = new Set<number>()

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
    return this.resumeByTurn.get(request.turnId) ?? { ok: true, events: [] }
  }

  async activeTurnForConversation(): Promise<unknown> {
    return this.activeResponse
  }

  async hydrateConversation(request: BrowserShellChatTurnHydrateRequest): Promise<unknown> {
    this.hydrateCalls.push(request)
    if (request.projectionOnly && request.turnIndex !== undefined) {
      if (this.failOnceTurnIndexes.delete(request.turnIndex)) {
        throw new Error(`transient IPC failure for turn ${request.turnIndex}`)
      }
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

  projectionCalls(): BrowserShellChatTurnHydrateRequest[] {
    return this.hydrateCalls.filter((call) => call.projectionOnly === true)
  }
}

/** End the conversation after the test, even if an assertion failed midway. */
function endAfter(t: { after: (fn: () => void) => void }, runtime: SurfaceChatTurnRuntime): SurfaceChatTurnRuntime {
  t.after(() => runtime.endConversation())
  return runtime
}

test('publishes a prepared visible response while another visible response is still loading', async (t) => {
  const api = new FakeChatTurnApi()
  api.projectionResponses.set(7, projectionResponse(7))
  let resolveSlow!: (response: BrowserShellChatTurnHydrateResponse) => void
  api.projectionResponses.set(8, new Promise((resolve) => { resolveSlow = resolve }))
  t.after(() => resolveSlow(projectionResponse(8)))
  const runtime = endAfter(t, new SurfaceChatTurnRuntime(() => api))
  runtime.beginConversation('conversation-1')
  await flush()
  const snapshots: ReturnType<typeof runtime.getSnapshot>[] = []
  const firstResponsePublished = new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('prepared response was blocked by the pending response')), 1000)
    t.after(() => clearTimeout(timeout))
    runtime.subscribe(() => {
      const snapshot = runtime.getSnapshot()
      snapshots.push(snapshot)
      if (snapshot.agentRuns.some((run) => run.turnIndex === 7)) {
        clearTimeout(timeout)
        resolve()
      }
    })
  })

  const hydration = runtime.ensureRichTurns([7, 8], {
    visibleTurnIndexes: [7, 8],
    layoutWidth: 760,
    incrementalPublication: true,
  })
  await firstResponsePublished

  assert.deepEqual(api.projectionCalls().map((call) => call.turnIndex), [7, 8])
  assert.deepEqual(runtime.getSnapshot().agentRuns.map((run) => run.turnIndex), [7],
    'a slow response must not hold an already prepared response behind a viewport barrier')
  assert.ok(runtime.getSnapshot().viewportLayoutPlansByTurnIndex.has(7))
  assert.equal(runtime.getSnapshot().viewportLayoutPlansByTurnIndex.has(8), false)

  resolveSlow(projectionResponse(8))
  await hydration
  await flushCoalescedCommit()
  assert.deepEqual(runtime.getSnapshot().agentRuns.map((run) => run.turnIndex), [7, 8])
  for (const snapshot of snapshots) {
    for (const run of snapshot.agentRuns) {
      assert.ok(snapshot.viewportLayoutPlansByTurnIndex.has(run.turnIndex!),
        'each response must publish atomically with its own prepared geometry')
    }
  }
})

test('a failed visible projection does not prevent another response from appearing', async (t) => {
  const api = new FakeChatTurnApi()
  api.failOnceTurnIndexes.add(7)
  api.projectionResponses.set(8, projectionResponse(8))
  const runtime = endAfter(t, new SurfaceChatTurnRuntime(() => api))
  runtime.beginConversation('conversation-1')
  await flush()
  await runtime.ensureRichTurns([7, 8], {
    layoutWidth: 760, incrementalPublication: true,
  })
  await flushCoalescedCommit()
  assert.deepEqual(runtime.getSnapshot().viewportProjectionUnavailableTurnIndexes, [7])
  assert.deepEqual(runtime.getSnapshot().agentRuns.map((run) => run.turnIndex), [8])
  assert.ok(runtime.getSnapshot().viewportLayoutPlansByTurnIndex.has(8))
})

test('bootstrap width does not compile one-pixel geometry or repeat hydration after measurement', async (t) => {
  const api = new FakeChatTurnApi()
  api.projectionResponses.set(7, projectionResponse(7))
  const runtime = endAfter(t, new SurfaceChatTurnRuntime(() => api))
  runtime.beginConversation('conversation-1')
  await flush()
  await runtime.ensureRichTurns([7], { layoutWidth: 0, incrementalPublication: true })
  await flushCoalescedCommit()
  assert.equal(runtime.getSnapshot().viewportLayoutPlansByTurnIndex.size, 0)
  assert.deepEqual(runtime.getSnapshot().agentRuns.map((run) => run.turnIndex), [7],
    'available content stays visible even before the viewport has been measured')

  await runtime.ensureRichTurns([7], { layoutWidth: 760, incrementalPublication: true })
  assert.equal(runtime.getSnapshot().viewportLayoutPlansByTurnIndex.get(7)?.width, 728) // 32px transcript padding
  await runtime.preloadLayoutPlans([7], { layoutWidth: 0 })
  assert.equal(runtime.getSnapshot().viewportLayoutPlansByTurnIndex.get(7)?.width, 728,
    'a transient zero-width preload must retain the last measured geometry')
  assert.equal(api.projectionCalls().length, 1)
})

/** Hydrate turns 0 and 1 as raw history, then attach a live turn 2. */
async function runtimeWithLiveTurn(api: FakeChatTurnApi): Promise<SurfaceChatTurnRuntime> {
  api.hydrateResponse = {
    ok: true,
    turns: [hydratedTurn(0), hydratedTurn(1)],
    hasEarlierTurns: false,
    oldestHydratedTurnIndex: 0,
  }
  api.activeResponse = { ok: true, turnId: 'turn-2' }
  const runtime = new SurfaceChatTurnRuntime(() => api)
  runtime.beginConversation('conversation-1')
  runtime.setVolatileInputs('turn-2', 'session-1', 2)
  await flush()
  api.emitEvents('turn-2', [
    event('turn-2', 1, 'turn.started'),
    event('turn-2', 2, 'message.delta', { itemId: 'assistant-2', text: 'Streaming ' }),
  ])
  await flushCoalescedCommit()
  return runtime
}

test('a streaming commit preserves the object identity of untouched historical runs', async (t) => {
  const api = new FakeChatTurnApi()
  const runtime = endAfter(t, await runtimeWithLiveTurn(api))

  const before = runtime.getSnapshot()
  const historicalBefore = before.agentRuns.find((run) => run.turnIndex === 0)
  assert.ok(historicalBefore, 'raw-hydrated turn 0 is present before the stream advances')
  assert.equal(before.isStreaming, true)

  api.emitEvents('turn-2', [
    event('turn-2', 3, 'message.delta', { itemId: 'assistant-2', text: 'more text' }),
  ])
  await flushCoalescedCommit()

  const after = runtime.getSnapshot()
  const historicalAfter = after.agentRuns.find((run) => run.turnIndex === 0)
  assert.notEqual(after.agentRuns, before.agentRuns, 'the live commit published a new snapshot')
  assert.ok(historicalAfter)
  // The transcript keys its deterministic layout plans (and the virtual rows'
  // measurement caches) on run identity. Recreating every historical run per
  // streaming commit forces a full markdown layout of up to 20 turns per frame.
  assert.equal(
    historicalAfter,
    historicalBefore,
    'historical run objects must be identity-stable across live-turn commits; a fresh object per commit defeats every identity-keyed layout cache in the transcript',
  )
})

test('the live turn is never requested as a viewport projection', async (t) => {
  const api = new FakeChatTurnApi()
  const runtime = endAfter(t, await runtimeWithLiveTurn(api))

  await runtime.ensureRichTurns([2, 1, 0], {
    visibleTurnIndexes: [2],
    layoutWidth: 760,
  })
  await flush()

  const liveProjectionCalls = api.projectionCalls().filter((call) => call.turnIndex === 2)
  // Turn 2 already has a reduced root run from the live stream. Requesting a
  // projection makes main re-reduce an in-flight turn and persist a partial
  // projection row that only gets overwritten when the turn completes.
  assert.deepEqual(
    liveProjectionCalls,
    [],
    'a turn with a reduced root run must not be re-projected over IPC while it streams',
  )
  assert.deepEqual(
    api.projectionCalls().map((call) => call.turnIndex),
    [],
    'raw-hydrated turns are never re-projected either',
  )
})

test('a temporary journal failure retries only after the turn re-enters the viewport', async (t) => {
  const api = new FakeChatTurnApi()
  api.projectionResponses.set(3, { ok: false, turns: [], error: 'Events still pending' })
  const runtime = endAfter(t, new SurfaceChatTurnRuntime(() => api))
  runtime.beginConversation('conversation-1')
  await flush()
  await runtime.ensureRichTurns([3])
  api.projectionResponses.set(3, projectionResponse(3))
  await runtime.ensureRichTurns([3])
  assert.equal(api.projectionCalls().length, 1)
  await runtime.ensureRichTurns([])
  await runtime.ensureRichTurns([3])
  assert.equal(api.projectionCalls().length, 2)
  assert.deepEqual(runtime.getSnapshot().agentRuns.map(run => run.turnIndex), [3])
})

test('a transient projection failure is retried on the next viewport intent', async (t) => {
  const api = new FakeChatTurnApi()
  api.projectionResponses.set(3, projectionResponse(3))
  api.failOnceTurnIndexes.add(3)
  const runtime = endAfter(t, new SurfaceChatTurnRuntime(() => api))
  runtime.beginConversation('conversation-1')
  runtime.setVolatileInputs(null, 'session-1')
  await flush()

  assert.equal(await runtime.ensureRichTurns([3], { layoutWidth: 760 }), 0)
  await flush()
  assert.deepEqual(runtime.getSnapshot().viewportProjectionUnavailableTurnIndexes, [3])

  // The row scrolls out and back in: the surface re-issues the same intent.
  await runtime.ensureRichTurns([], { layoutWidth: 760 })
  await runtime.ensureRichTurns([3], { layoutWidth: 760 })
  await flush()

  assert.equal(
    api.projectionCalls().filter((call) => call.turnIndex === 3).length,
    2,
    'a one-off IPC failure must not permanently pin the turn to its durable-text fallback',
  )
  assert.deepEqual(
    runtime.getSnapshot().agentRuns.map((run) => run.turnIndex),
    [3],
    'the retried projection is published',
  )
})

function overlayDepth(map: ReadonlyMap<number, unknown>): number {
  let depth = 0
  let current: unknown = map
  while (current && typeof current === 'object' && !(current instanceof Map)) {
    depth += 1
    current = (current as { base?: unknown }).base
  }
  return depth
}

test('publishing many rich turns keeps geometry lookups shallow', async (t) => {
  const api = new FakeChatTurnApi()
  const turnCount = 40
  for (let turnIndex = 0; turnIndex < turnCount; turnIndex += 1) {
    api.projectionResponses.set(turnIndex, projectionResponse(turnIndex))
  }
  const runtime = endAfter(t, new SurfaceChatTurnRuntime(() => api))
  runtime.beginConversation('conversation-1')
  runtime.setVolatileInputs(null, 'session-1')
  await flush()

  // One publication per turn, the way a slow upward scroll delivers them.
  for (let turnIndex = turnCount - 1; turnIndex >= 0; turnIndex -= 1) {
    await runtime.ensureRichTurns([turnIndex], { visibleTurnIndexes: [turnIndex], layoutWidth: 760 })
    await flush()
  }

  const plans = runtime.getSnapshot().viewportLayoutPlansByTurnIndex
  for (let turnIndex = 0; turnIndex < turnCount; turnIndex += 1) {
    assert.ok(plans.get(turnIndex), `layout plan for turn ${turnIndex} is retained for the conversation`)
  }
  // Each single-turn publication wraps the previous map in an overlay, so a
  // lookup walks one hop per published turn. Sixty published turns means sixty
  // hops per `get`, three gets per pending row, every render.
  const depth = overlayDepth(plans)
  assert.ok(
    depth <= 8,
    `layout-plan map lookups must stay O(1)-ish; found an overlay chain ${depth} deep after ${turnCount} publications`,
  )
})

test('changing the layout width does not re-fetch projections over IPC', async (t) => {
  const api = new FakeChatTurnApi()
  const turnCount = 8
  const allTurnIndexes = Array.from({ length: turnCount }, (_, turnIndex) => turnIndex)
  for (const turnIndex of allTurnIndexes) {
    api.projectionResponses.set(turnIndex, projectionResponse(turnIndex))
  }
  const runtime = endAfter(t, new SurfaceChatTurnRuntime(() => api))
  runtime.beginConversation('conversation-1')
  runtime.setVolatileInputs(null, 'session-1')
  await flush()

  await runtime.preloadLayoutPlans(allTurnIndexes, { layoutWidth: 760 })
  await flush()
  const fetchesAfterPreload = api.projectionCalls().length
  assert.equal(fetchesAfterPreload, turnCount, 'one projection fetch per historical turn')
  const plansBefore = runtime.getSnapshot().viewportLayoutPlansByTurnIndex
  assert.equal(plansBefore.size, turnCount)

  // A window resize: the same turns, a wider transcript.
  await runtime.preloadLayoutPlans(allTurnIndexes, { layoutWidth: 900 })
  await flush()

  const plansAfter = runtime.getSnapshot().viewportLayoutPlansByTurnIndex
  assert.equal(plansAfter.size, turnCount, 'every turn has a plan at the new width')
  assert.notEqual(plansAfter.get(0)?.width, plansBefore.get(0)?.width, 'plans were rebuilt for the new width')
  // Rebuilding geometry for a new width must be a local computation. Every
  // distinct width during a live resize otherwise costs one IPC round trip,
  // a main-side parse, and a structured clone per historical turn.
  assert.equal(
    api.projectionCalls().length - fetchesAfterPreload,
    0,
    'a width change re-fetched historical projections over IPC instead of rebuilding plans locally',
  )
})

test('a transient projection failure is retried while the full-transcript plan preload lane is active', async (t) => {
  const api = new FakeChatTurnApi()
  const allTurnIndexes = [0, 1, 2, 3, 4]
  for (const turnIndex of allTurnIndexes) {
    api.projectionResponses.set(turnIndex, projectionResponse(turnIndex))
  }
  api.failOnceTurnIndexes.add(3)
  const runtime = endAfter(t, new SurfaceChatTurnRuntime(() => api))
  runtime.beginConversation('conversation-1')
  runtime.setVolatileInputs(null, 'session-1')
  await flush()

  // The chat page issues both lanes on every viewport intent: the rich runway
  // and a geometry preload that always names every transcript turn.
  const intent = async (runway: number[]) => {
    await runtime.ensureRichTurns(runway, { visibleTurnIndexes: runway.slice(0, 1), layoutWidth: 760 })
    await runtime.preloadLayoutPlans(allTurnIndexes, { layoutWidth: 760 })
    await flush()
  }
  await intent([4, 3])
  assert.deepEqual(runtime.getSnapshot().viewportProjectionUnavailableTurnIndexes, [3])
  const failedFetches = api.projectionCalls().filter((call) => call.turnIndex === 3).length

  // Turn 3 scrolls out of the runway and back in.
  await intent([4])
  await intent([4, 3])

  assert.ok(
    api.projectionCalls().filter((call) => call.turnIndex === 3).length > failedFetches,
    'a turn that left and re-entered the runway must be re-fetched after a transient failure even though the geometry preload lane never stopped naming it',
  )
  assert.ok(
    runtime.getSnapshot().agentRuns.some((run) => run.turnIndex === 3),
    'the retried projection is published',
  )
})

test('font metric refresh rebuilds runtime-owned layout plans', async (t) => {
  const api = new FakeChatTurnApi()
  api.projectionResponses.set(0, projectionResponse(0))
  const runtime = endAfter(t, new SurfaceChatTurnRuntime(() => api))
  runtime.beginConversation('conversation-1')
  runtime.setVolatileInputs(null, 'session-1')
  await flush()

  await runtime.ensureRichTurns([0], { visibleTurnIndexes: [0], layoutWidth: 760 })
  await flush()
  const initialPlan = runtime.getSnapshot().viewportLayoutPlansByTurnIndex.get(0)
  assert.ok(initialPlan, 'the projected turn publishes deterministic geometry')

  runtime.refreshLayoutPlansForFontMetrics()
  await flush()
  const refreshedPlan = runtime.getSnapshot().viewportLayoutPlansByTurnIndex.get(0)
  assert.ok(refreshedPlan, 'font refresh keeps geometry available')
  assert.notStrictEqual(
    refreshedPlan,
    initialPlan,
    'the runtime must replace its retained plan instead of keeping geometry built with stale font metrics',
  )
})

test('live IPC callbacks are reduced once per presentation frame', async (t) => {
  const prototype = RadiusAgentEventReducer.prototype
  const originalApplyRetained = prototype.applyRetained
  let applyCount = 0
  prototype.applyRetained = function (...args) {
    applyCount += 1
    return originalApplyRetained.apply(this, args)
  }
  t.after(() => {
    prototype.applyRetained = originalApplyRetained
  })

  const api = new FakeChatTurnApi()
  api.activeResponse = { ok: true, turnId: 'turn-live' }
  const runtime = endAfter(t, new SurfaceChatTurnRuntime(() => api))
  runtime.beginConversation('conversation-1')
  runtime.setVolatileInputs('turn-live', 'session-1', 0)
  await flush()
  const initialApplyCount = applyCount

  api.emitEvents('turn-live', [event('turn-live', 1, 'turn.started')])
  api.emitEvents('turn-live', [
    event('turn-live', 2, 'message.delta', { itemId: 'assistant-live', text: 'one' }),
  ])
  api.emitEvents('turn-live', [
    event('turn-live', 3, 'message.delta', { itemId: 'assistant-live', text: ' two' }),
  ])
  await flushCoalescedCommit()

  assert.equal(
    applyCount - initialApplyCount,
    1,
    'multiple harness callbacks in one frame should share one reducer pass',
  )
  assert.equal(
    runtime.getSnapshot().agentRuns.at(-1)?.items.find((item) => item.kind === 'assistant')?.text,
    'one two',
  )
})

test('bounded history reduces once and an empty hydration leaves the initial snapshot alone', async (t) => {
  const api = new FakeChatTurnApi()
  const runtime = endAfter(t, new SurfaceChatTurnRuntime(() => api))
  const initial = runtime.getSnapshot()
  runtime.beginConversation('conversation-1')
  await flush()
  assert.equal(runtime.getSnapshot(), initial)

  const apply = t.mock.method(RadiusAgentEventReducer.prototype, 'applyRetained')
  api.hydrateResponse = { ok: true, turns: [hydratedTurn(0), hydratedTurn(1), hydratedTurn(2)] }
  runtime.beginConversation('conversation-1')
  await flush()
  assert.equal(apply.mock.callCount(), 1)
  assert.deepEqual(runtime.getSnapshot().agentRuns.map(run => run.turnId), ['turn-0', 'turn-1', 'turn-2'])
})

test('overlapping resume batches do not publish unchanged rows or plans', async (t) => {
  const api = new FakeChatTurnApi()
  const runtime = endAfter(t, new SurfaceChatTurnRuntime(() => api))
  runtime.beginConversation('conversation-1')
  runtime.setVolatileInputs('turn-live', 'session-1', 0)
  await flush()
  const initial = runtime.getSnapshot()
  const events = [
    event('turn-live', 1, 'turn.started'),
    event('turn-live', 2, 'message.delta', { itemId: 'answer', text: 'Start' }),
  ]
  api.emitEvents('turn-live', events)
  await flushCoalescedCommit()
  const live = runtime.getSnapshot()
  assert.notEqual(live.agentRuns, initial.agentRuns)
  assert.equal(live.planProgress, initial.planProgress)
  const notify = t.mock.fn()
  runtime.subscribe(notify)
  api.emitEvents('turn-live', events)
  await flushCoalescedCommit()
  assert.equal(notify.mock.callCount(), 0)
  assert.equal(runtime.getSnapshot(), live)
  api.emitEvents('turn-live', [event('turn-live', 3, 'message.delta', { itemId: 'answer', text: ' here' })])
  await flushCoalescedCommit()
  assert.equal(notify.mock.callCount(), 1)
  assert.equal(runtime.getSnapshot().agentRuns[0].items.find(item => item.kind === 'assistant')?.text, 'Start here')
})

test('a shared layout and viewport request stages the rich projection once', async (t) => {
  const api = new FakeChatTurnApi()
  api.projectionResponses.set(4, projectionResponse(4))
  const runtime = endAfter(t, new SurfaceChatTurnRuntime(() => api))
  runtime.beginConversation('conversation-1')
  await flush()
  const stage = t.mock.method(runtime as unknown as { stageViewportProjection: () => boolean }, 'stageViewportProjection')
  await Promise.all([
    runtime.preloadLayoutPlans([4], { layoutWidth: 760 }),
    runtime.ensureRichTurns([4], { layoutWidth: 760 }),
  ])
  assert.equal(stage.mock.callCount(), 1)
  assert.equal(runtime.getSnapshot().agentRuns[0].turnIndex, 4)
  assert.ok(runtime.getSnapshot().viewportLayoutPlansByTurnIndex.has(4))
})

test('a late turn index keeps the already streamed events for that very turn', async (t) => {
  const api = new FakeChatTurnApi()
  const runtime = endAfter(t, new SurfaceChatTurnRuntime(() => api))
  runtime.beginConversation('conversation-1')
  runtime.setVolatileInputs('turn-live', 'session-1')
  await flush()
  api.emitEvents('turn-live', [
    event('turn-live', 1, 'turn.started'),
    event('turn-live', 2, 'message.delta', { itemId: 'active', text: 'Already here' }),
  ])
  await flushCoalescedCommit()
  runtime.setVolatileInputs('turn-live', 'session-1', 4)
  const [live] = runtime.getSnapshot().agentRuns
  assert.equal(live?.turnIndex, 4)
  assert.equal(live.items.find(item => item.kind === 'assistant')?.text, 'Already here')
})

test('slow discovery cannot overwrite a newer live stream with a historical end', async (t) => {
  const api = new FakeChatTurnApi()
  api.hydrateResponse = { ok: true, turns: [{ ...hydratedTurn(0), end: { ok: true, reason: 'completed' } }] }
  let resolve!: (value: unknown) => void
  api.activeTurnForConversation = () => new Promise(done => { resolve = done })
  const runtime = endAfter(t, new SurfaceChatTurnRuntime(() => api))
  runtime.beginConversation('conversation-1')
  runtime.setVolatileInputs(null, 'session-1')
  await flush()
  runtime.setVolatileInputs('turn-live', 'session-1', 1)
  resolve({ ok: true, turnId: null })
  await flush()
  assert.equal(runtime.getSnapshot().end, null)
  assert.equal(runtime.getSnapshot().isStreaming, true)
})
