import { expect, it, vi } from 'vitest'
import type { ChatMessage } from '@inspector/contracts'
import { BrowserShellQueuedMessagesStore } from '../../src/renderer/features/chat/host/browser-shell-queued-messages-store'
import { browserShellPendingSteersStore as pending } from '../../src/renderer/features/chat/host/browser-shell-pending-steers-store'
import { webMessageBuilder } from '../../src/renderer/features/chat/transport/web-message-builder'

const service = vi.hoisted(() => ({
  isStreaming: vi.fn(() => true),
  subscribe: vi.fn(() => () => {}),
  sendMessage: vi.fn(),
}))
vi.mock('../../src/renderer/features/chat/host/browser-shell-streaming-session', () => ({
  BrowserShellStreamingSessionService: service,
}))

it.each(['accepted', 'failed'])('shows a draining message before session publication (%s)', async outcome => {
  const store = new BrowserShellQueuedMessagesStore()
  const session = outcome
  const send = Promise.withResolvers<void>()
  service.isStreaming.mockReturnValue(true)
  service.sendMessage.mockReturnValueOnce(send.promise)
  const queued = store.enqueue({
    scopeId: 'scope', sessionId: session, conversationId: 'chat',
    inputText: 'Next', text: 'Next', html: '', quoteAttachments: [],
    prepared: { text: 'Next', metadata: { clientMessageId: 'next' }, body: {} },
    chatContext: { identity: {}, runtime: { provider: 'codex-bridge', model: 'test' }, openBrowserTabs: [] },
  } as Parameters<typeof store.enqueue>[0])
  service.isStreaming.mockReturnValue(false)
  store.requestDrain('scope', 'chat')
  service.isStreaming.mockReturnValue(true)
  expect(store.getQueue('scope', 'chat')).toHaveLength(0)
  const project = (messages: ChatMessage[]) => pending.project('scope', session, messages)
  expect(project([])).toMatchObject([{ role: 'user', parts: [{ text: 'Next' }], metadata: { clientMessageId: 'next' } }])
  const confirmed = webMessageBuilder.createUserMessage(service.sendMessage.mock.lastCall![2])
  if (outcome === 'accepted') {
    expect(project([confirmed])).toEqual([confirmed])
    send.resolve()
  } else {
    send.reject(new Error('send failed'))
  }
  await vi.waitFor(() => expect(pending.getSnapshot('scope', session)).toHaveLength(0))
  expect(store.getQueue('scope', 'chat').map(message => message.id)).toEqual(outcome === 'failed' ? [queued.id] : [])
})
