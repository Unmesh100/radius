// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { createHostQueueFeature } from '../../src/renderer/internal-pages/chat/host-queue-feature'
import { expect, it, vi } from 'vitest'
import type { ChatMessage } from '@inspector/contracts'
import { ChatScrollableTranscript } from '../../../packages/chat-ui/src/shells/ChatScrollableTranscript'
import { QueuedMessagesPanel } from '../../../packages/chat-ui/src/composer/QueuedMessagesPanel'
import { buildUserMessageEntryRecords } from '../../src/renderer/features/chat/components/chat-surface.helpers'
import { getConfirmedUserMessageIds, isPendingUserMessageConfirmed, pendingMessageToEntry, type PendingUserMessage } from '../../src/renderer/internal-pages/chat/pending-user-message-reconciliation'
import type { ChatPageQueuedMessageSnapshot } from '../../src/shared/internal-pages/contracts/chat'

vi.mock('@lobehub/icons', () => ({ Claude: () => null }))

it.each(['accepted', 'rejected'])('clicking Steer immediately replaces the queue chip and reconciles when %s', async result => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('requestAnimationFrame', () => 0)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const postChatCommand = vi.fn()
  let reject = () => {}
  const queued: ChatPageQueuedMessageSnapshot = { id: 'queued', text: 'Use the new approach', inputText: 'Use the new approach', html: '', imageAttachments: [], quoteAttachments: [] }
  const initial: ChatMessage = { id: 'original', role: 'user', parts: [{ type: 'text', text: 'Initial message' }] }
  function Harness({ messages, queue }: { messages: ChatMessage[]; queue: ChatPageQueuedMessageSnapshot[] }) {
    const [pending, setPending] = React.useState<PendingUserMessage[]>([])
    reject = () => setPending(current => current.filter(message => message.clientMessageId !== 'queue-steer-queued'))
    const confirmedIds = getConfirmedUserMessageIds(messages)
    React.useEffect(() => {
      setPending(current => current.filter(message => !isPendingUserMessageConfirmed(message, confirmedIds)))
    }, [messages]) // Same host-snapshot reconciliation as the page.
    const entries = buildUserMessageEntryRecords(messages).map(record => record.entry)
    const visible = [...entries, ...pending.filter(message => !isPendingUserMessageConfirmed(message, confirmedIds))
      .map((message, index) => pendingMessageToEntry(message, messages.length + index, entries.length))]
    const queueFeature = createHostQueueFeature({
      hostQueuedMessages: queue, pendingUserMessages: pending, setPendingUserMessages: setPending,
      isStreaming: true, canSteerActiveTurn: true, resolvedChatId: 'chat',
      restoreQueuedMessage: vi.fn(), postChatCommand,
    })
    return <>
      <ChatScrollableTranscript userMessageEntries={visible} agentRunEntries={[]}
        renderUserMessage={entry => <p data-user={entry.key}>{entry.text}</p>}
        renderAgentItem={() => null} isStreaming suppressEmptyState containOffscreenTurnGroups={false} />
      <QueuedMessagesPanel queueFeature={queueFeature} />
    </>
  }
  try {
    await act(async () => root.render(<Harness messages={[initial]} queue={[queued]} />))
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Steer with queued message"]')!.click())
    // No host reply or native turn ID exists yet.
    expect(postChatCommand).toHaveBeenCalledExactlyOnceWith({ type: 'queue-steer', chatId: 'chat', queuedMessageId: 'queued' })
    expect(container.querySelector('[data-chat-queued-message]')).toBeNull()
    expect(container.querySelectorAll('[data-user="queue-steer-queued"]')).toHaveLength(1)
    expect(container.querySelector('[data-user="queue-steer-queued"]')?.textContent).toBe(queued.text)
    expect(container.querySelector('[data-chat-steer-intent]')?.textContent).toBe('Steer')
    if (result === 'accepted') {
      const steer: ChatMessage = { id: 'confirmed', role: 'user', parts: [{ type: 'text', text: queued.text }], metadata: { clientMessageId: 'queue-steer-queued', delivery: 'steer' } }
      await act(async () => root.render(<Harness messages={[initial, steer]} queue={[]} />))
      expect(container.querySelectorAll('[data-user="queue-steer-queued"]')).toHaveLength(1)
      expect(container.querySelector('[data-chat-queued-message]')).toBeNull()
    } else {
      await act(async () => reject())
      expect(container.querySelector('[data-user="queue-steer-queued"]')).toBeNull()
      expect(container.querySelector('[data-chat-queued-message]')?.textContent).toContain(queued.text)
    }
  } finally {
    await act(async () => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
  }
})

it('edits only the newest queued message and restores the original snapshot once', () => {
  const postChatCommand = vi.fn()
  const restoreQueuedMessage = vi.fn()
  const older: ChatPageQueuedMessageSnapshot = {
    id: 'first', text: 'Earlier', inputText: 'Earlier', html: '', imageAttachments: [], quoteAttachments: [],
  }
  const latest = { ...older, id: 'last', text: 'Later', inputText: 'Later', html: '<p>Later</p>' }
  const feature = createHostQueueFeature({
    hostQueuedMessages: [older, latest], pendingUserMessages: [], setPendingUserMessages: vi.fn(),
    resolvedChatId: 'chat', postChatCommand, restoreQueuedMessage, isStreaming: true, canSteerActiveTurn: false,
  })
  feature.onEdit?.(older.id)
  feature.onSteer?.(latest.id)
  expect(postChatCommand).not.toHaveBeenCalled()
  expect(restoreQueuedMessage).not.toHaveBeenCalled()

  feature.onEdit?.(latest.id)
  expect(postChatCommand).toHaveBeenCalledExactlyOnceWith({
    type: 'queue-remove', chatId: 'chat', queuedMessageId: latest.id,
  })
  expect(restoreQueuedMessage).toHaveBeenCalledExactlyOnceWith(latest)
})
