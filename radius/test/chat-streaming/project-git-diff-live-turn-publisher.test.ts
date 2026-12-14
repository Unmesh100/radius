import assert from 'node:assert/strict'
import test from 'node:test'

import type { CanonicalRadiusAgentEvent } from '@inspector/chat-core'

import {
  projectGitDiffLiveTurnUpdateFromCompletion,
  subscribeProjectGitDiffLiveTurnUpdates,
} from '../../src/renderer/features/chat/host/project-git-diff-live-turn-publisher.ts'
import {
  browserShellRadiusTurnStore,
  type BrowserShellRadiusTurnCompletion,
} from '../../src/renderer/features/chat/host/browser-shell-radius-turn-store.ts'

function fileChangingEvent(turnId: string): CanonicalRadiusAgentEvent {
  return {
    protocol: 'radius.agent.event',
    version: 1,
    eventId: `file:${turnId}`,
    conversationId: 'conversation-a',
    turnId,
    seq: 1,
    createdAt: 1,
    kind: 'file.patch.updated',
    status: 'completed',
    source: 'pi',
    runId: `run:${turnId}`,
    payload: {
      file: {
        path: 'src/app.ts',
        patch: '@@ -1 +1 @@\n-old\n+new',
      },
    },
  }
}

function completion(overrides: Partial<BrowserShellRadiusTurnCompletion> = {}): BrowserShellRadiusTurnCompletion {
  return {
    scopeId: 'scope-a',
    sessionId: 'session-a',
    conversationId: 'conversation-a',
    projectPath: '/repo/a',
    turnId: 'turn-2',
    turnIndex: 2,
    events: [fileChangingEvent('turn-2')],
    ...overrides,
  }
}

test('host completion publisher emits only turns with file changes', () => {
  assert.deepEqual(projectGitDiffLiveTurnUpdateFromCompletion(completion()), {
    conversationId: 'conversation-a',
    projectPath: '/repo/a',
    turnId: 'turn-2',
    turnIndex: 2,
  })
  assert.equal(
    projectGitDiffLiveTurnUpdateFromCompletion(completion({ turnId: 'turn-3', turnIndex: 3, events: [] })),
    null,
  )
})

test('turn store emits host completion metadata once when a turn ends', () => {
  const received: BrowserShellRadiusTurnCompletion[] = []
  const off = browserShellRadiusTurnStore.subscribeTurnCompleted((value) => received.push(value))
  try {
    browserShellRadiusTurnStore.beginTurn({
      scopeId: 'completion-test-scope',
      sessionId: 'completion-test-session',
      conversationId: 'completion-test-conversation',
      projectPath: '/repo/completion-test',
      turnId: 'completion-test-turn',
      requestId: 'completion-test-request',
      activeTurnIndex: 4,
    })
    browserShellRadiusTurnStore.endTurn({
      scopeId: 'completion-test-scope',
      sessionId: 'completion-test-session',
      turnId: 'completion-test-turn',
      end: { ok: true },
    })
    browserShellRadiusTurnStore.endTurn({
      scopeId: 'completion-test-scope',
      sessionId: 'completion-test-session',
      turnId: 'completion-test-turn',
      end: { ok: true },
    })
  } finally {
    off()
    browserShellRadiusTurnStore.resetSession('completion-test-scope', 'completion-test-session')
  }

  assert.equal(received.length, 1)
  assert.deepEqual(received[0], {
    scopeId: 'completion-test-scope',
    sessionId: 'completion-test-session',
    conversationId: 'completion-test-conversation',
    projectPath: '/repo/completion-test',
    turnId: 'completion-test-turn',
    turnIndex: 4,
    events: [],
  })
})

test('host publisher replays the latest completion when a diff surface mounts later', () => {
  const initialUpdates: Array<{ turnId: string }> = []
  const offInitial = subscribeProjectGitDiffLiveTurnUpdates((update) => {
    if (update.conversationId === 'replay-test-conversation') initialUpdates.push(update)
  })
  try {
    browserShellRadiusTurnStore.beginTurn({
      scopeId: 'replay-test-scope',
      sessionId: 'replay-test-session',
      conversationId: 'replay-test-conversation',
      projectPath: '/repo/replay-test',
      turnId: 'replay-test-turn',
      requestId: 'replay-test-request',
      activeTurnIndex: 5,
    })
    browserShellRadiusTurnStore.applyEvents({
      scopeId: 'replay-test-scope',
      sessionId: 'replay-test-session',
      turnId: 'replay-test-turn',
      events: [fileChangingEvent('replay-test-turn')],
    })
    browserShellRadiusTurnStore.endTurn({
      scopeId: 'replay-test-scope',
      sessionId: 'replay-test-session',
      turnId: 'replay-test-turn',
      end: { ok: true },
    })
  } finally {
    offInitial()
    browserShellRadiusTurnStore.resetSession('replay-test-scope', 'replay-test-session')
  }

  const replayedUpdates: Array<{ turnId: string }> = []
  const offReplay = subscribeProjectGitDiffLiveTurnUpdates((update) => {
    if (update.conversationId === 'replay-test-conversation') replayedUpdates.push(update)
  })
  offReplay()

  assert.deepEqual(initialUpdates.map((update) => update.turnId), ['replay-test-turn'])
  assert.deepEqual(replayedUpdates.map((update) => update.turnId), ['replay-test-turn'])
})
