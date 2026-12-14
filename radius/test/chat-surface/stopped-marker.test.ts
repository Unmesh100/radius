import assert from 'node:assert/strict'
import { browserShellRadiusTurnStore as store } from '../../src/renderer/features/chat/host/browser-shell-radius-turn-store.ts'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'

import {
  buildStoppedChatStatusMessage,
  buildStoppedChatStatusNoticePayload,
  getStoppedChatStatusEventId,
} from '../../src/shared/chat/stopped-turn.ts'
import * as canonicalRadiusEventsModule from '../../../packages/chat-core/src/agent/canonical-radius-events.ts'
import * as radiusEventReducerModule from '../../../packages/chat-core/src/agent/radius-event-reducer.ts'

const radiusRoot = join(import.meta.dirname, '../..')
const canonicalRadiusEvents = (
  canonicalRadiusEventsModule as typeof canonicalRadiusEventsModule & { default?: typeof canonicalRadiusEventsModule }
).default ?? canonicalRadiusEventsModule
const radiusEventReducer = (
  radiusEventReducerModule as typeof radiusEventReducerModule & { default?: typeof radiusEventReducerModule }
).default ?? radiusEventReducerModule
const { createCanonicalRadiusAgentEvent } = canonicalRadiusEvents
const { RadiusAgentEventReducer } = radiusEventReducer

test('stopped chat status message uses compact transcript duration copy', () => {
  assert.equal(buildStoppedChatStatusMessage(272_000), 'You stopped after 4m 32s')
  assert.equal(buildStoppedChatStatusMessage(undefined), 'You stopped')
  assert.deepEqual(buildStoppedChatStatusNoticePayload(9_000), {
    level: 'info',
    message: 'You stopped after 9s',
    display: 'status',
    presentation: 'stopped',
  })
  assert.equal(getStoppedChatStatusEventId('turn-1'), 'turn-1:stopped-status')
})

test('stopped marker remains in transcript reducer state after the next turn starts', () => {
  const conversationId = `conversation-${Date.now()}`
  const reducer = new RadiusAgentEventReducer()

  reducer.apply(
    [
      createCanonicalRadiusAgentEvent({
        conversationId,
        turnId: 'turn-1',
        seq: 1,
        kind: 'turn.started',
        runId: 'run-1',
      }),
      createCanonicalRadiusAgentEvent({
        conversationId,
        turnId: 'turn-1',
        seq: 2,
        kind: 'system.notice',
        status: 'cancelled',
        runId: 'run-1',
        payload: {
          level: 'info',
          message: buildStoppedChatStatusMessage(9_000),
          display: 'status',
          presentation: 'stopped',
        },
      }),
    ],
    { isStreaming: false },
  )

  const stoppedSnapshot = reducer.getState()
  const stoppedItem = stoppedSnapshot.agentRuns[0]?.items.find((item) => item.kind === 'system')
  assert.equal(stoppedItem?.kind, 'system')
  if (stoppedItem?.kind === 'system') {
    assert.equal(stoppedItem.message, 'You stopped after 9s')
    assert.equal(stoppedItem.presentation, 'stopped')
  }

  reducer.apply([
    createCanonicalRadiusAgentEvent({
      conversationId,
      turnId: 'turn-2',
      seq: 1,
      kind: 'turn.started',
      runId: 'run-2',
    }),
  ])

  const nextTurnSnapshot = reducer.getState()
  const retainedStoppedItem = nextTurnSnapshot.agentRuns[0]?.items.find((item) => item.kind === 'system')
  assert.equal(retainedStoppedItem?.kind, 'system')
  if (retainedStoppedItem?.kind === 'system') {
    assert.equal(retainedStoppedItem.message, 'You stopped after 9s')
    assert.equal(retainedStoppedItem.presentation, 'stopped')
  }
})

for (const stop of [false, true]) {
  test(`host publishes lifecycle only and clears the active turn on ${stop ? 'stop' : 'completion'}`, () => {
    const scopeId = 'scope'
    const sessionId = stop ? 'stop' : 'end'
    const ref = { scopeId, sessionId, turnId: 'active' }
    const snapshots: Array<ReturnType<typeof store.getSnapshot>> = []
    const off = store.subscribe(scopeId, sessionId, () => snapshots.push(store.getSnapshot(scopeId, sessionId)))
    const events: string[] = []
    const done = store.subscribeTurnCompleted(turn => events.push(...turn.events.map(event => event.eventId)))
    try {
      store.beginTurn({ ...ref, requestId: 'req', conversationId: 'chat', projectPath: null, activeTurnIndex: 2 })
      const event = createCanonicalRadiusAgentEvent({
        conversationId: 'chat', turnId: 'active', seq: 1, kind: 'turn.started', runId: 'run',
      })
      store.applyEvents({ ...ref, events: [event, event] })
      assert.equal(snapshots.length, 1)
      assert.equal(snapshots[0].activeTurnId, 'active')
      assert.equal('agentRuns' in snapshots[0], false)
      assert.equal('state' in snapshots[0], false)
      if (stop) store.markActiveTurnStopped(scopeId, sessionId)
      else store.endTurn({ ...ref, end: { ok: true } })
      store.applyEvents({ ...ref, events: [event] })
      assert.deepEqual(events, stop ? [event.eventId, getStoppedChatStatusEventId('active')] : [event.eventId])
      assert.equal(snapshots.length, 2)
      assert.equal(snapshots[1].activeTurnId, null)
      assert.equal(snapshots[1].activeRequestId, null)
      assert.equal(snapshots[1].isStreaming, false)
      assert.equal(snapshots[1].end?.ok, !stop)
      store.endTurn({ ...ref, end: { ok: true } })
      assert.equal(snapshots.length, 2, 'a late end cannot republish the turn')
    } finally { off(); done() }
  })
}

test('detached turns retain only their own events across replacement and reentrant completion', () => {
  const ref = { scopeId: 'scope', sessionId: 'replace' }
  const begin = (turnId: string) => store.beginTurn({
    ...ref, turnId, requestId: turnId, conversationId: 'chat', projectPath: null, activeTurnIndex: 3,
  })
  const apply = (turnId: string, seq: number) => store.applyEvents({
    ...ref, turnId, events: [createCanonicalRadiusAgentEvent({
      conversationId: 'chat', turnId, seq, kind: 'turn.started', runId: turnId,
    })],
  })
  const complete = (turnId: string) => store.endTurn({ ...ref, turnId, end: { ok: true } })
  const received: number[][] = []
  const done = store.subscribeTurnCompleted(turn => received.push(turn.events.map(event => event.seq)))
  const detach = store.subscribe(ref.scopeId, ref.sessionId, () => {})
  begin('superseded')
  detach()
  apply('superseded', 4)
  begin('current')
  complete('superseded')
  apply('current', 2)
  apply('superseded', 3)
  apply('current', 1)
  const off = store.subscribe(ref.scopeId, ref.sessionId, () => {
    if (store.getSnapshot(ref.scopeId, ref.sessionId).end) begin('next')
  })
  try {
    complete('current')
    off()
    apply('next', 7)
    complete('next')
    assert.deepEqual(received, [[1, 2], [7]])
    assert.equal(store.getSnapshot(ref.scopeId, ref.sessionId).version, 0)
  } finally { off(); done(); store.resetSession(ref.scopeId, ref.sessionId) }
})

test('chat turn service persists stopped status before completed history is collected', async () => {
  const source = await readFile(join(radiusRoot, 'src/main/lib/chat/chat-turn-service.ts'), 'utf8')
  const stoppedStatusIndex = source.indexOf("appendServiceEvent(active, 'system.notice'")
  const stoppedPayloadIndex = source.indexOf('buildStoppedChatStatusNoticePayload(endPayload.durationMs)')
  const eventIdIndex = source.indexOf('getStoppedChatStatusEventId(active.turnId)', stoppedPayloadIndex)
  const completedHistoryEventsIndex = source.indexOf('const events = this.journal.getEventsAfter(active.turnId, 0)')

  assert.ok(stoppedStatusIndex > 0)
  assert.ok(stoppedPayloadIndex > stoppedStatusIndex)
  assert.ok(eventIdIndex > stoppedPayloadIndex)
  assert.ok(completedHistoryEventsIndex > eventIdIndex)
})

test('chat turn service gates all steering through explicit active-turn lifecycle', async () => {
  const source = await readFile(join(radiusRoot, 'src/main/lib/chat/chat-turn-service.ts'), 'utf8')
  const activeTurnInterfaceIndex = source.indexOf('interface ActiveTurn')
  const phaseTypeIndex = source.indexOf("type ActiveTurnPhase = 'starting' | 'launching' | 'running' | 'canceling' | 'ended'")
  const steerableHelperIndex = source.indexOf('function isTurnSteerable')
  const runningOnlySteerableIndex = source.indexOf("return active.phase === 'running'", steerableHelperIndex)
  const phaseFieldIndex = source.indexOf('phase: ActiveTurnPhase', activeTurnInterfaceIndex)
  const initialPhaseIndex = source.indexOf("phase: 'starting'")
  const launchingPhaseIndex = source.indexOf("active.phase = 'launching'")
  const runningPhaseIndex = source.indexOf("active.phase = 'running'")
  const cancelTurnIndex = source.indexOf('cancelTurn(request: BrowserShellChatTurnCancelRequest)')
  const cancelingPhaseIndex = source.indexOf("active.phase = 'canceling'", cancelTurnIndex)
  const shouldEndWithoutRuntimeIndex = source.indexOf('const shouldEndWithoutRuntime = active.phase ===', cancelTurnIndex)
  const findActiveTurnIndex = source.indexOf('private findActiveTurnForRequest')
  const skipNonSteerableIndex = source.indexOf('if (!isTurnSteerable(active)) continue', findActiveTurnIndex)
  const steerTurnIndex = source.indexOf('async steerTurn(request: BrowserShellChatTurnSteerRequest)')
  const directSteerGuardIndex = source.indexOf('!isTurnSteerable(active)', steerTurnIndex)
  const steerShortcutIndex = source.indexOf('steerActiveTurnFromStartRequest(existingActive, request)')
  const scheduledRunIndex = source.indexOf('setImmediate(() =>')
  const cancelingBeforeRunIndex = source.indexOf("if (active.phase === 'canceling')", scheduledRunIndex)
  const endAbortedBeforeRunIndex = source.indexOf("this.endTurn(active, { ok: false, reason: 'aborted' })", cancelingBeforeRunIndex)
  const runPiTurnIndex = source.indexOf('this.runPiTurn(active', scheduledRunIndex)

  assert.ok(phaseTypeIndex > 0)
  assert.ok(steerableHelperIndex > phaseTypeIndex)
  assert.ok(runningOnlySteerableIndex > steerableHelperIndex)
  assert.ok(phaseFieldIndex > activeTurnInterfaceIndex)
  assert.ok(initialPhaseIndex > activeTurnInterfaceIndex)
  assert.ok(launchingPhaseIndex > initialPhaseIndex)
  assert.ok(runningPhaseIndex > launchingPhaseIndex)
  assert.ok(shouldEndWithoutRuntimeIndex > cancelTurnIndex)
  assert.ok(cancelingPhaseIndex > shouldEndWithoutRuntimeIndex)
  assert.ok(findActiveTurnIndex > steerShortcutIndex)
  assert.ok(skipNonSteerableIndex > findActiveTurnIndex)
  assert.ok(directSteerGuardIndex > steerTurnIndex)
  assert.ok(cancelingBeforeRunIndex > scheduledRunIndex)
  assert.ok(endAbortedBeforeRunIndex > cancelingBeforeRunIndex)
  assert.ok(runPiTurnIndex > endAbortedBeforeRunIndex)
  assert.doesNotMatch(source, /cancelRequested/)
  assert.doesNotMatch(source, /runStarted/)
})

test('chat turn service replaces active turns for edit resubmits instead of steering them', async () => {
  const source = await readFile(join(radiusRoot, 'src/main/lib/chat/chat-turn-service.ts'), 'utf8')
  const activeTurnBranchIndex = source.indexOf('if (existingActive) {')
  const replacementPolicyIndex = source.indexOf("request.request.restartPolicy === 'replace-active'", activeTurnBranchIndex)
  const replacementCancelIndex = source.indexOf('this.cancelActiveTurnForReplacement(existingActive, request.requestId)', replacementPolicyIndex)
  const steerIndex = source.indexOf('await this.steerActiveTurnFromStartRequest(existingActive, request)', replacementPolicyIndex)
  const staleEventGuardIndex = source.indexOf("warnChatSendDebug('chat-turn-service:append-agent-event-disposed'")

  assert.ok(activeTurnBranchIndex > 0)
  assert.ok(replacementPolicyIndex > activeTurnBranchIndex)
  assert.ok(replacementCancelIndex > replacementPolicyIndex)
  assert.ok(steerIndex > replacementCancelIndex)
  assert.ok(staleEventGuardIndex > 0)
})
