import assert from 'node:assert/strict'
import test from 'node:test'

import type { CanonicalRadiusAgentEvent } from '@inspector/chat-core'
import { buildPostTurnPlanResolutionEvent } from '../../src/main/lib/chat/plan-reply-persistence.ts'

test('post-turn plan resolution is persisted once and rejects duplicate replies', () => {
  const events: CanonicalRadiusAgentEvent[] = [{
    protocol: 'radius.agent.event',
    version: 1,
    eventId: 'turn-1:1',
    conversationId: 'conversation-1',
    turnId: 'turn-1',
    seq: 1,
    createdAt: 1,
    kind: 'tool.completed',
    status: 'completed',
    source: 'codex-bridge',
    runId: 'run-1',
    parentId: 'plan-1',
    payload: {
      toolId: 'plan-1',
      toolName: 'CodexPlan',
      args: { markdown: '# Plan' },
      result: { success: { markdown: '# Plan' } },
      tool: { kind: 'plan', protocol: 'native', isExploreLike: false },
      planProposal: {
        proposalId: 'plan-1',
        requestId: 'request-1',
        provider: 'codex-bridge',
        interaction: 'after-turn',
        state: 'awaiting-response',
        actions: [{ id: 'implement', label: 'Implement', intent: 'accept' }],
      },
    },
  }]
  const turn = {
    id: 'turn-1',
    conversationId: 'conversation-1',
    requestId: 'request-1',
    events,
  }
  const payload = {
    proposalId: 'plan-1',
    requestId: 'request-1',
    conversationId: 'conversation-1',
    provider: 'codex-bridge',
    actionId: 'implement',
    markdown: '# Plan',
  } as const
  const response = {
    ok: true,
    resolution: 'accepted',
    continuation: { kind: 'next-turn', chatMode: 'agent', message: 'Implement.' },
  } as const

  assert.equal(buildPostTurnPlanResolutionEvent(turn, { ...payload, conversationId: 'other' }, response), null)
  assert.equal(buildPostTurnPlanResolutionEvent(turn, { ...payload, requestId: 'other' }, response), null)
  const resolution = buildPostTurnPlanResolutionEvent(turn, payload, response)
  assert.ok(resolution)
  events.push(resolution)
  assert.equal(buildPostTurnPlanResolutionEvent(turn, payload, response), null)
  assert.equal(events.length, 2)
  assert.equal((events[1]?.payload.planProposal as { state?: unknown }).state, 'accepted')
})
