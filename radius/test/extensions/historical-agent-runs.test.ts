import assert from 'node:assert/strict'
import test from 'node:test'

import type { AgentRunEntry, ChatTurnRenderManifest } from '@inspector/chat-core'
import type { ChatMessage } from '@inspector/contracts'
import type { ChatTurnLayoutPlan } from '../../../packages/chat-ui/src/shells/chatTurnDeterministicLayout.ts'
import * as layoutModule from '../../../packages/chat-ui/src/shells/chatTurnDeterministicLayout.ts'

import {
  buildHistoricalMessageAgentRuns,
  updateHistoricalReply,
  mergeHistoricalAndLiveAgentRuns,
  prioritizeLayoutPlanTurnIndexes,
} from '../../src/renderer/internal-pages/chat/historical-agent-runs'

const { CHAT_TURN_LAYOUT_PLAN_VERSION } = (Reflect.get(layoutModule, 'default') ?? layoutModule) as typeof layoutModule

function message(id: string, role: 'user' | 'assistant', text: string): ChatMessage {
  return {
    id,
    role,
    parts: [{ type: 'text', text }],
  }
}

function liveRun(turnIndex: number, text: string, origin?: 'agent'): AgentRunEntry {
  return {
    key: `live-${turnIndex}`,
    runId: `live-${turnIndex}`,
    turnIndex,
    ...(origin ? { origin, parentTurnIndex: turnIndex - 1 } : {}),
    items: [{
      kind: 'assistant',
      key: `assistant-${turnIndex}`,
      runId: `live-${turnIndex}`,
      segmentId: `segment-${turnIndex}`,
      text,
      isFinal: true,
    }],
  }
}

test('settled fallback places saved steering boundaries before the final answer', () => {
  const messages = [
    { ...message('user', 'user', 'Question'), metadata: { turnId: 'turn', activeTurnIndex: 7 } },
    message('answer', 'assistant', 'Final answer after all four follow-ups'),
    ...Array.from({ length: 4 }, (_, index) => ({ ...message(`steer-${index}`, 'user', `Follow-up ${index}`),
      metadata: { delivery: 'steer' as const, turnId: 'turn' } })),
  ]
  const [run] = buildHistoricalMessageAgentRuns(messages, false)
  assert.equal(run.turnIndex, 7)
  assert.deepEqual(run.items.map(item => item.kind), ['system', 'system', 'system', 'system', 'assistant'])
  assert.ok(run.items.slice(0, 4).every(item => item.kind === 'system' && item.presentation === 'steering'))
  const final = run.items.at(-1)
  assert.equal(final?.kind === 'assistant' && final.text, 'Final answer after all four follow-ups')
  assert.deepEqual(buildHistoricalMessageAgentRuns(messages, true)[0].items.map(item => item.kind), ['assistant'],
    'live optimistic follow-ups retain their existing placement')
  const continued = buildHistoricalMessageAgentRuns([...messages,
    { ...message('next-user', 'user', 'Continue the chat'), metadata: { activeTurnIndex: 8 } },
  ], true)
  assert.deepEqual(continued[0].items.map(item => item.kind), ['system', 'system', 'system', 'system', 'assistant'],
    'starting a new turn must not move follow-ups in earlier settled turns')
  const rich = { ...liveRun(7, 'Rich final answer'), turnId: 'turn' }
  assert.equal(mergeHistoricalAndLiveAgentRuns([run], [rich])[0], rich, 'rich projection replaces synthetic markers')
})

test('prioritizes deterministic plans inside the rich viewport runway first', () => {
  const allTurnIndexes = Array.from({ length: 10 }, (_, turnIndex) => turnIndex)

  assert.deepEqual(
    prioritizeLayoutPlanTurnIndexes(allTurnIndexes, [7, 8, 9], 'up'),
    [7, 8, 9, 6, 5, 4, 3, 2, 1, 0],
  )
  assert.deepEqual(
    prioritizeLayoutPlanTurnIndexes(allTurnIndexes, [4, 3], 'down'),
    [4, 3, 5, 2, 6, 1, 7, 0, 8, 9],
  )
  assert.deepEqual(
    prioritizeLayoutPlanTurnIndexes([3, 1, 3, -1, Number.NaN], [], 'idle'),
    [],
  )
})

test('layout prefetch follows the viewport with at most twelve extra turns', () => {
  const turns = Array.from({ length: 1000 }, (_, i) => i * 2)
  const end = prioritizeLayoutPlanTurnIndexes(turns, [1998, 1996], 'idle')
  assert.deepEqual(end, turns.slice(-14).reverse())
  const middle = prioritizeLayoutPlanTurnIndexes(turns, [600, 602], 'down')
  assert.equal(middle.length, 14)
  assert.deepEqual(middle.slice(0, 6), [600, 602, 604, 598, 606, 596])
  assert.deepEqual(prioritizeLayoutPlanTurnIndexes(turns, [], 'idle'), [])
})

test('keeps historical assistant replies for turns outside bounded live hydration', () => {
  const historical = buildHistoricalMessageAgentRuns([
    message('user-0', 'user', 'question zero'),
    message('assistant-0', 'assistant', 'historical zero'),
    message('user-1', 'user', 'question one'),
    message('assistant-1', 'assistant', 'historical one'),
    message('user-2', 'user', 'question two'),
    message('assistant-2', 'assistant', 'historical two'),
  ], false)

  const merged = mergeHistoricalAndLiveAgentRuns(historical, [liveRun(2, 'rich live two')])

  assert.deepEqual(merged.map((run) => run.turnIndex), [0, 1, 2])
  assert.deepEqual(merged.map((run) => run.items[0]?.kind === 'assistant' && run.items[0].text), [
    'historical zero',
    'historical one',
    'rich live two',
  ])
})

test('agent-initiated child runs augment rather than replace the parent historical reply', () => {
  const historical = buildHistoricalMessageAgentRuns([
    message('user-0', 'user', 'question'),
    message('assistant-0', 'assistant', 'parent reply'),
  ], false)
  const child = liveRun(1, 'child follow-up', 'agent')

  const merged = mergeHistoricalAndLiveAgentRuns(historical, [child])

  assert.equal(merged.length, 2)
  assert.equal(merged[0].items[0]?.kind === 'assistant' && merged[0].items[0].text, 'parent reply')
  assert.equal(merged[1], child)
})

test('restores empty and truncated final text only for the same durable turn, without duplicating work', () => {
  const historical = buildHistoricalMessageAgentRuns([
    { ...message('user', 'user', 'Question'), metadata: { turnId: 'turn' } },
    message('answer', 'assistant', 'The complete final answer.'),
  ], false)
  assert.equal(historical[0].turnId, 'turn')
  for (const text of ['', 'The complete\n… chat snapshot budget reached …']) {
    const rich = { ...liveRun(0, text), turnId: 'turn' }
    const assistant = rich.items[0]
    assert.equal(assistant.kind, 'assistant')
    if (assistant.kind !== 'assistant') continue
    assistant.phase = 'final_answer'
    if (text) assistant.textTruncated = true
    const tool = { kind: 'tool' as const, key: 'tool', callId: 'tool', runId: rich.runId, label: 'Read', status: 'completed' as const }
    rich.items.unshift(tool)
    const restored = mergeHistoricalAndLiveAgentRuns(historical, [rich])
    assert.equal(restored.length, 1)
    assert.equal(restored[0].items.length, 2)
    assert.equal(restored[0].items[0], tool)
    const final = restored[0].items[1]
    assert.equal(final.kind === 'assistant' && final.text, 'The complete final answer.')
    assert.equal(assistant.text, text, 'the cached run remains unchanged')
    assert.deepEqual(mergeHistoricalAndLiveAgentRuns(historical, restored), restored)
  }
})

test('fallback recovery rejects retries, ambiguous identity, streaming and non-final text', () => {
  const historical = buildHistoricalMessageAgentRuns([
    { ...message('user', 'user', 'Question'), metadata: { turnId: 'old-turn' } },
    message('answer', 'assistant', 'Old answer.'),
  ], false)
  for (const rich of [
    { ...liveRun(0, ''), turnId: 'new-turn' },
    liveRun(0, ''),
    { ...liveRun(0, ''), turnId: 'old-turn', items: [{ ...liveRun(0, '').items[0], isFinal: false }] },
    { ...liveRun(0, ''), turnId: 'old-turn', items: [{ ...liveRun(0, '').items[0], phase: 'commentary' as const }] },
    { ...liveRun(0, ''), turnId: 'old-turn', items: [{ ...liveRun(0, '').items[0], phase: 'partial_answer' as const }] },
    { ...liveRun(0, 'New complete answer.'), turnId: 'old-turn' },
  ]) {
    assert.equal(mergeHistoricalAndLiveAgentRuns(historical, [rich])[0], rich)
  }
  const withRunId = [{ ...historical[0], runId: 'old-run' }]
  const rich = { ...liveRun(0, ''), turnId: 'old-turn' }
  assert.equal(mergeHistoricalAndLiveAgentRuns(withRunId, [rich])[0], rich, 'known run identity must match too')
  const sameRun = { ...rich, runId: 'old-run' }
  const restored = mergeHistoricalAndLiveAgentRuns(withRunId, [sameRun])[0].items[0]
  assert.equal(restored.kind === 'assistant' && restored.text, 'Old answer.')
})

test('uses only the latest durable assistant reply as the lightweight turn fallback', () => {
  const historical = buildHistoricalMessageAgentRuns([
    message('user-0', 'user', 'question'),
    message('assistant-0-preamble', 'assistant', 'I will inspect that now.'),
    message('assistant-0-progress', 'assistant', 'The first check completed.'),
    message('assistant-0-final', 'assistant', 'The final answer.'),
  ], false)

  assert.equal(historical.length, 1)
  assert.equal(historical[0]?.items.length, 1)
  assert.equal(
    historical[0]?.items[0]?.kind === 'assistant' && historical[0].items[0].text,
    'The final answer.',
  )
})

test('uses only the final text part from a persisted assistant message', () => {
  const messages: ChatMessage[] = [
    message('user-0', 'user', 'question'),
    {
      id: 'assistant-0',
      role: 'assistant',
      parts: [
        { type: 'text', text: 'First progress update.' },
        { type: 'data-tool', data: { command: 'test' } },
        { type: 'text', text: 'Second progress update.' },
        { type: 'text', text: 'The final answer.' },
      ],
    },
  ]

  const historical = buildHistoricalMessageAgentRuns(messages, false)

  assert.equal(historical.length, 1)
  assert.equal(
    historical[0]?.items[0]?.kind === 'assistant' && historical[0].items[0].text,
    'The final answer.',
  )
})

test('masks a pending rich projection with a bounded status row', () => {
  const messages = [
    message('user-0', 'user', 'question'),
    message('assistant-0', 'assistant', 'interim '.repeat(10_000)),
  ]

  const renderManifest = {
    version: 1 as const,
    finalAssistantBlocks: [],
    topLevelStatusBlocks: [],
    planDocumentBlocks: [],
    workBlocks: [],
    contextCompactionCount: 1,
    compactionToolCount: 0,
    fileSummaryCounts: [],
  }
  const masked = buildHistoricalMessageAgentRuns(messages, false, {
    unmasked: new Set(), manifests: new Map([[0, renderManifest]]),
  })

  assert.equal(masked[0]?.items.length, 1)
  assert.equal(masked[0]?.items[0]?.kind, 'system')
  assert.equal(
    masked[0]?.items[0]?.kind === 'system' && masked[0].items[0].message,
    'Loading earlier response…',
  )
  assert.deepEqual(
    masked[0]?.items[0]?.kind === 'system' && masked[0].items[0].details,
    {
      projectionPending: true,
      projectionPendingCharacterCount: 79_999,
      projectionPendingLineCount: 1,
      projectionPendingRenderManifest: renderManifest,
    },
  )
})

test('attaches deterministic layout geometry to a pending projection', () => {
  const messages = [
    message('user-0', 'user', 'question'),
    message('assistant-0', 'assistant', 'answer'),
  ]
  const layoutPlan: ChatTurnLayoutPlan = {
    version: CHAT_TURN_LAYOUT_PLAN_VERSION,
    width: 760,
    includeAgentRunActions: true,
    height: 144,
    blocks: [{ kind: 'final-assistant', blockIndex: 0, height: 104 }],
  }
  const masked = buildHistoricalMessageAgentRuns(messages, false, {
    unmasked: new Set(), layouts: new Map([[0, layoutPlan]]),
  })
  const pending = masked[0]?.items[0]
  assert.equal(pending?.kind, 'system')
  if (pending?.kind !== 'system') throw new Error('Expected pending historical projection')
  assert.equal(pending.details?.projectionPendingLayoutPlan, layoutPlan)
})

test('uses durable steer metadata to preserve Worked ordering before rich projection loads', () => {
  const turnId = 'turn-0'
  const messages: ChatMessage[] = [
    message('user-0', 'user', 'start the work'),
    message('assistant-0', 'assistant', 'Final response after steering.'),
    {
      ...message('steer-0', 'user', 'change direction'),
      metadata: { delivery: 'steer', turnId },
    },
    {
      ...message('steer-1', 'user', 'one more adjustment'),
      metadata: { delivery: 'steer', turnId },
    },
  ]
  const historical = buildHistoricalMessageAgentRuns(messages, false)
  const masked = buildHistoricalMessageAgentRuns(messages, false, { unmasked: new Set() })

  assert.equal(historical[0]?.turnId, turnId)
  const pending = masked[0]?.items[0]
  assert.equal(pending?.kind, 'system')
  if (pending?.kind !== 'system') throw new Error('Expected pending historical projection')
  const manifest = pending.details?.projectionPendingRenderManifest as ChatTurnRenderManifest
  assert.deepEqual(manifest.orderedBlocks, [
    { kind: 'work', blockIndex: 0 },
    { kind: 'final-assistant', blockIndex: 0 },
  ])
  assert.deepEqual(manifest.workBlocks[0]?.segments.map((segment) => (
    segment.kind === 'steering' ? segment.steerOrdinal : segment.kind
  )), [0, 1])
})

test('sizes a steering fallback from the final assistant part instead of progress text', () => {
  const turnId = 'turn-0'
  const messages: ChatMessage[] = [
    message('user-0', 'user', 'start the work'),
    {
      id: 'assistant-0',
      role: 'assistant',
      parts: [
        { type: 'text', text: 'progress '.repeat(2_000) },
        { type: 'text', text: 'Concise final answer.' },
      ],
    },
    {
      ...message('steer-0', 'user', 'change direction'),
      metadata: { delivery: 'steer', turnId },
    },
  ]
  const masked = buildHistoricalMessageAgentRuns(messages, false, { unmasked: new Set() })
  const pending = masked[0]?.items[0]

  assert.equal(pending?.kind, 'system')
  if (pending?.kind !== 'system') throw new Error('Expected pending historical projection')
  assert.equal(pending.details?.projectionPendingCharacterCount, 'Concise final answer.'.length)
  const manifest = pending.details?.projectionPendingRenderManifest as ChatTurnRenderManifest
  assert.equal(manifest.finalAssistantBlocks[0]?.proseCharacterCount, 'Concise final answer.'.length)
})

test('a last-reply update matches a full projection, preserving earlier rows and steer markers', () => {
  const before = message('last', 'assistant', 'Answer A')
  const after = message('last', 'assistant', 'Answer B')
  const prefix = [message('q1', 'user', 'Q1'), message('a1', 'assistant', 'A1'), message('q2', 'user', 'Q2'),
    { ...message('steer', 'user', 'Wait'), metadata: { delivery: 'steer' as const } }]
  for (const streaming of [true, false]) {
    const runs = buildHistoricalMessageAgentRuns([...prefix, before], streaming)
    const updated = updateHistoricalReply(runs, before, after)
    assert.deepEqual(updated, buildHistoricalMessageAgentRuns([...prefix, after], streaming))
    assert.equal(updated?.[0], runs[0])
    assert.deepEqual(runs, buildHistoricalMessageAgentRuns([...prefix, before], streaming))
    assert.equal(updateHistoricalReply(runs, before, { ...after, metadata: { turnId: 'replacement' } }), undefined)
    assert.equal(updateHistoricalReply(runs, before, { ...after, parts: [] }), undefined)
    const pending = buildHistoricalMessageAgentRuns([...prefix, before], streaming, { unmasked: new Set([0]) })
    assert.deepEqual(pending[0], runs[0])
    assert.equal(updateHistoricalReply(pending, before, after), undefined)
  }
})
