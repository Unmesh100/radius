// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { PendingUserMessage } from '../../src/renderer/internal-pages/chat/pending-user-message-reconciliation'
import type { ChatMessage } from '@inspector/contracts'
import type { AgentRunEntry } from '@inspector/chat-core'
import { createChatBootstrapSnapshot } from '../../src/renderer/internal-pages/chat/bootstrap-snapshot'
import { useChatHistory, type ChatHistory } from '../../src/renderer/internal-pages/chat/use-chat-history'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
vi.mock('../../src/renderer/internal-pages/chat/use-surface-chat-turns', () => ({
  useSurfaceChatTurns: () => turns,
}))
vi.mock('../../src/renderer/features/chat/components/use-conversation-sources', () => ({
  useConversationSources: () => [],
}))
vi.mock('../../src/renderer/features/chat/input/browser-shell-image-attachments', () => ({
  useBrowserShellMessageAttachmentPreviews: () => new Map(),
}))

const turns = {
  ensureRichTurns: vi.fn(), preloadLayoutPlans: vi.fn(),
  endedTurnId: null as string | null, isStreaming: true, agentRuns: [] as AgentRunEntry[], planProgress: [],
  viewportProjectionUnavailableTurnIndexes: [] as number[],
  viewportRenderManifestsByTurnIndex: new Map(), viewportLayoutPlansByTurnIndex: new Map(),
}

function run(turnIndex: number, text: string, turnId: string): AgentRunEntry {
  return {
    turnIndex, turnId, key: turnId, runId: turnId,
    items: [{ kind: 'assistant', key: turnId, runId: turnId, segmentId: turnId, text, isFinal: false }],
  }
}

it('skips settled message work on deltas and reconciles projections, retries and steers', async () => {
  const root = createRoot(document.createElement('div'))
  const readParts = vi.fn(() => [{ type: 'text' as const, text: 'First' }])
  const confirmedMessages: ChatMessage[] = [
    { id: 'first', role: 'user', get parts() { return readParts() } },
    { id: 'reply', role: 'assistant', parts: [{ type: 'text', text: 'Durable' }] },
    { id: 'second', role: 'user', parts: [{ type: 'text', text: 'Second' }] },
  ]
  const session = { activeTurnIndex: 1, activeTurnId: 'live' }
  const bridge = {
    confirmedMessages, resolvedChatId: 'chat', snapshot: { session },
    firstChatSubmit: { finishStarting: vi.fn() }, chatCommandResultWaiter: { reconcile: vi.fn() },
    setPendingUserMessages: vi.fn(), pendingUserMessages: [] as PendingUserMessage[], isInternalChatPageVisible: true,
    pageContextBootstrap: {},
  }
  const composerState = { firstMessageSourceTopRef: { current: null }, setRecoveryRetryError: vi.fn() }
  let result: ChatHistory
  function Probe() {
    result = useChatHistory({ bridge, composerState } as unknown as Parameters<typeof useChatHistory>[0])
    return null
  }
  async function render(...runs: AgentRunEntry[]) {
    turns.agentRuns = runs
    await act(async () => root.render(<Probe />))
    return result
  }
  try {
    const first = await render(run(1, 'A', 'live'))
    expect(first.surfaceAgentRuns[0].items[0].kind).toBe('system')
    expect(readParts).toHaveBeenCalled()
    readParts.mockClear()
    const delta = await render(run(1, 'AB', 'live'))
    expect(readParts).not.toHaveBeenCalled()
    expect(delta.userMessageEntries).toBe(first.userMessageEntries)
    expect(delta.visibleTranscriptAgentRuns[0]).toBe(first.visibleTranscriptAgentRuns[0])
    expect(delta.visibleTranscriptAgentRuns[1].items[0]).toMatchObject({ text: 'AB' })

    const child = { ...run(0, 'Task', 'child'), origin: 'agent' as const, parentTurnIndex: 0 }
    const background = await render(run(1, 'AB', 'live'), child)
    const updated = await render(run(1, 'AB', 'live'), { ...child, items: run(0, 'Done', 'child').items })
    expect(updated.surfaceAgentRuns[0]).toBe(background.surfaceAgentRuns[0])
    expect(updated.surfaceAgentRuns[1].items[0]).toMatchObject({ text: 'Done' })

    turns.viewportProjectionUnavailableTurnIndexes = [0]
    const fallback = await render(run(1, 'ABC', 'live'))
    expect(fallback.surfaceAgentRuns[0].items[0]).toMatchObject({ text: 'Durable' })
    const rich = run(0, 'Rich', 'prior')
    const live = run(1, 'ABCD', 'live')
    const projected = await render(rich, live)
    expect(projected.surfaceAgentRuns).toEqual([rich, live])
    expect(projected.userMessageEntries[0].turnId).toBe('prior')

    session.activeTurnId = 'retry'
    expect((await render(rich, live)).surfaceAgentRuns).toEqual([rich])
    bridge.confirmedMessages = [...confirmedMessages, {
      id: 'steer', role: 'user', parts: [{ type: 'text', text: 'Follow up' }],
      metadata: { delivery: 'steer', turnId: 'prior' },
    }]
    // A durable answer can arrive before the final stream event. A retry
    // must replace it once, without losing its text if the event is truncated.
    bridge.confirmedMessages = [...bridge.confirmedMessages,
      { id: 'answer', role: 'assistant', parts: [{ type: 'text', text: 'Saved' }], metadata: { turnId: 'retry' } },
      { id: 'late', role: 'user', parts: [{ type: 'text', text: 'More' }], metadata: { delivery: 'steer', turnId: 'retry' } },
    ]
    const replacement = run(1, 'New', 'retry')
    const retry = await render(rich, replacement)
    expect(retry.surfaceAgentRuns).toEqual([rich, replacement])
    expect(retry.userMessageEntries.map(entry => entry.turnId)).toEqual(['prior', 'retry', 'prior', 'retry'])
    expect(retry.userMessageEntries[2].turnIndex).toBe(0)
    bridge.pendingUserMessages = [{
      clientMessageId: 'queue-steer-next', displayText: 'Next', delivery: 'steer', createdAt: 100, imageAttachments: [],
    }]
    const pending = await render(rich, replacement)
    expect(pending.userMessageEntries.at(-1)).toMatchObject({ turnIndex: 1, text: 'Next' })
    const final = run(1, '', 'retry')
    const item = final.items[0]
    if (item.kind === 'assistant') item.isFinal = true
    const recovered = await render(rich, final)
    expect(recovered.surfaceAgentRuns).toHaveLength(2)
    expect(recovered.surfaceAgentRuns[1].items[0]).toMatchObject({ text: 'Saved', isFinal: true })
  } finally {
    await act(async () => root.unmount())
  }
})

it('reuses settled rows on a final reply patch and invalidates them on viewport changes', async () => {
  const inbox = createChatBootstrapSnapshot()
  let receive!: (message: unknown) => void
  inbox.connect({
    onMessage(_channel, callback) { receive = callback; return () => {} },
    postMessage() {},
  }, 'chat', null)
  const route = { chatId: 'chat', exists: true }
  const reply = (text: string) => ({ id: 'last', role: 'assistant', parts: [{ type: 'text', text }] })
  const readFirst = vi.fn(() => [{ type: 'text', text: 'First' }])
  const messages = [
    { id: 'one', role: 'user', get parts() { return readFirst() } },
    { id: 'answer', role: 'assistant', parts: [{ type: 'text', text: 'Prior answer' }] },
    { id: 'two', role: 'user', parts: [{ type: 'text', text: 'Second' }] },
    reply('Original'),
  ]
  receive({ route, session: { messages, messageRevision: 'a', messageCount: 4 } })
  const saved = { ...turns }
  turns.isStreaming = false
  turns.agentRuns = []
  turns.viewportProjectionUnavailableTurnIndexes = [0, 1]
  const root = createRoot(document.createElement('div'))
  const pendingUserMessages: never[] = []
  let result: ChatHistory
  function Probe() {
    const snapshot = inbox.read('chat')!
    result = useChatHistory({
      bridge: {
        snapshot, confirmedMessages: snapshot.session!.messages, resolvedChatId: 'chat',
        firstChatSubmit: { finishStarting: vi.fn() }, chatCommandResultWaiter: { reconcile: vi.fn() },
        setPendingUserMessages: vi.fn(), pendingUserMessages, isInternalChatPageVisible: true,
        pageContextBootstrap: {},
      },
      composerState: { firstMessageSourceTopRef: { current: null }, setRecoveryRetryError: vi.fn() },
    } as unknown as Parameters<typeof useChatHistory>[0])
    return null
  }
  async function render() {
    await act(async () => root.render(<Probe />))
    return result
  }
  try {
    const initial = await render()
    const original = initial.visibleTranscriptAgentRuns
    expect(readFirst).toHaveBeenCalled()
    readFirst.mockClear()
    receive({ route, session: { messageRevision: 'b', messageCount: 4,
      messagePatch: { baseRevision: 'a', start: 3, messages: [reply('Final')] } } })
    const update = await render()
    const edited = update.visibleTranscriptAgentRuns
    expect(readFirst).not.toHaveBeenCalled()
    expect(update.userMessageEntries).toBe(initial.userMessageEntries)
    expect(update.promptHistoryEntries).toBe(initial.promptHistoryEntries)
    expect(update.modelChangeEvents).toBe(initial.modelChangeEvents)
    expect(edited[0]).toBe(original[0])
    expect(edited[1].items[0]).toMatchObject({ text: 'Final', isFinal: true })
    expect(original[1].items[0]).toMatchObject({ text: 'Original' })
    turns.viewportProjectionUnavailableTurnIndexes = [1]
    const pending = (await render()).visibleTranscriptAgentRuns
    expect(pending[0].items[0].kind).toBe('system')
    expect(pending[1].items[0]).toMatchObject({ text: 'Final' })
    receive({ route, session: { messageRevision: 'c', messageCount: 4,
      messagePatch: { baseRevision: 'b', start: 3, messages: [reply('')] } } })
    expect((await render()).visibleTranscriptAgentRuns).toHaveLength(1)
  } finally {
    await act(async () => root.unmount())
    Object.assign(turns, saved)
  }
})

it('releases the composer when the journal ends the turn named by a stale host snapshot', async () => {
  const root = createRoot(document.createElement('div'))
  const saved = { ...turns }
  const session = { isStreaming: true, activeTurnId: 'remote' as string | null }
  const bridge = {
    confirmedMessages: [], resolvedChatId: 'chat', snapshot: { session },
    firstChatSubmit: { finishStarting: vi.fn() }, chatCommandResultWaiter: { reconcile: vi.fn() },
    setPendingUserMessages: vi.fn(), pendingUserMessages: [], isInternalChatPageVisible: true,
    isStartingChat: false, pageContextBootstrap: {},
  }
  const composerState = { firstMessageSourceTopRef: { current: null }, setRecoveryRetryError: vi.fn() }
  let streaming: boolean | undefined
  function Probe() {
    streaming = useChatHistory({ bridge, composerState } as unknown as Parameters<typeof useChatHistory>[0]).isStreaming
    return null
  }
  const render = () => act(async () => root.render(<Probe />))
  try {
    turns.isStreaming = false
    turns.endedTurnId = 'remote'
    await render()
    expect(streaming).toBe(false)
    session.activeTurnId = null // The next send is accepted before it has a turn ID.
    await render()
    expect(streaming).toBe(true)
    session.activeTurnId = 'next'
    await render()
    expect(streaming).toBe(true)
  } finally {
    await act(async () => root.unmount())
    Object.assign(turns, saved)
  }
})
