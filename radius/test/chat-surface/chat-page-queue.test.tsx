// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { useChatQueue } from '../../src/renderer/internal-pages/chat/use-chat-queue'
import type { QueuedComposerMessage } from '../../src/renderer/internal-pages/chat/use-chat-composer-state'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

function message(text: string): QueuedComposerMessage {
  return { id: text, inputText: text, text, html: '', mentionContexts: [], quoteAttachments: [], imageAttachments: [] }
}

it('the local queue waits for a turn, wakes after a missing acknowledgement and retires its timer', async () => {
  vi.useFakeTimers()
  const sent: string[] = []
  const submitContent = async ({ text }: { text: string }) => {
    sent.push(text)
    return true
  }
  const root = createRoot(document.createElement('div'))
  function Page({ streaming }: { streaming: boolean }) {
    const [queuedMessages, setQueuedMessages] = React.useState(() => [message('first'), message('second'), message('third')])
    const drainingQueuedMessageRef = React.useRef<string | null>(null)
    useChatQueue({
      bridge: { resolvedChatId: 'chat', hostOwnsQueue: false },
      composerState: { queuedMessages, setQueuedMessages, drainingQueuedMessageRef, attachments: { attachments: [] } },
      selection: {}, attachmentState: {}, controls: {}, focus: {},
      history: { isStreaming: streaming },
      submission: { submitContent },
    } as unknown as Parameters<typeof useChatQueue>[0])
    return null
  }
  const render = (streaming: boolean) => act(async () => {
    root.render(<React.StrictMode><Page streaming={streaming} /></React.StrictMode>)
  })
  try {
    await render(false)
    expect(sent).toEqual(['first'])
    await act(async () => { vi.advanceTimersByTime(29_999) })
    expect(sent).toEqual(['first'])
    await act(async () => { vi.advanceTimersByTime(1) })
    expect(sent).toEqual(['first', 'second'])
    await render(true)
    await act(async () => { vi.advanceTimersByTime(30_000) })
    expect(sent).toEqual(['first', 'second'])
    await render(false)
    expect(sent).toEqual(['first', 'second', 'third'])
  } finally {
    await act(async () => root.unmount())
    const timers = vi.getTimerCount()
    vi.useRealTimers()
    expect(timers).toBe(0)
  }
})

it('shows a local queued steer with the posted ID before the host replies', async () => {
  const root = createRoot(document.createElement('div'))
  const postChatCommand = vi.fn()
  let queue!: ReturnType<typeof useChatQueue>['queueFeature']
  let pending: unknown[] = []
  function Page() {
    const [queuedMessages, setQueuedMessages] = React.useState(() => [message('Next')])
    const [pendingUserMessages, setPendingUserMessages] = React.useState([])
    pending = pendingUserMessages
    queue = useChatQueue({
      bridge: { resolvedChatId: 'chat', hostOwnsQueue: false, postChatCommand, pendingUserMessages, setPendingUserMessages },
      composerState: { queuedMessages, setQueuedMessages, drainingQueuedMessageRef: React.useRef(null), attachments: { attachments: [] } },
      selection: { runtimeForModelSelection: () => ({ provider: 'codex-bridge', model: 'test' }) },
      attachmentState: {}, controls: {}, focus: {}, submission: {},
      history: { isStreaming: true, canSteerActiveTurn: true },
    } as unknown as Parameters<typeof useChatQueue>[0]).queueFeature
    return null
  }
  try {
    await act(async () => root.render(<Page />))
    await act(async () => queue.onSteer?.('Next'))
    expect(queue.messages).toHaveLength(0)
    expect(postChatCommand).toHaveBeenCalledOnce()
    expect(pending).toMatchObject([{
      clientMessageId: postChatCommand.mock.calls[0][0].clientMessageId, displayText: 'Next', delivery: 'steer',
    }])
  } finally {
    await act(async () => root.unmount())
  }
})
