// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentRunEntry } from '@inspector/chat-core'
import { serializeAsyncQuestionReplies, asyncQuestionItemId } from '../../src/shared/chat/async-question-replies'
import { useAsyncQuestionFlow } from '../../src/renderer/features/chat/components/use-async-question-flow'
import { AsyncQuestionChip, AsyncQuestionProvider } from '../../../packages/chat-ui/src/tools/AsyncQuestionChip'
import { ChatCommandResultWaiter } from '../../src/renderer/internal-pages/chat/chat-command-result-waiter'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const runs: AgentRunEntry[] = [{ key: 'run', runId: 'run', turnId: 'turn', turnIndex: 0, items: [{ kind: 'assistant', key: 'q', runId: 'run', segmentId: 'q', text: 'Which format?', isFinal: true, asyncQuestions: [{ question: 'Which format?', header: 'Format', answerKey: '0', options: [{ label: 'Markdown' }] }] }] }]
const expectedReply = serializeAsyncQuestionReplies([{ questionItemId: asyncQuestionItemId('q', 0), question: 'Which format?', answer: 'Markdown' }])
const container = document.createElement('div')
let cleanup = () => {}
afterEach(() => { cleanup(); container.remove(); vi.restoreAllMocks(); vi.useRealTimers() })

function TranscriptHarness({ conversationId = 'chat', activeTurnId = 'turn', agentRuns = runs, isStreaming = true, send }: {
  conversationId?: string
  activeTurnId?: string | null
  agentRuns?: AgentRunEntry[]
  isStreaming?: boolean
  send: (text: string, expectedTurnId: string) => Promise<void>
}) {
  const flow = useAsyncQuestionFlow({ conversationId, agentRuns, activeTurnId, isStreaming, onSend: send })
  return <>
    <input aria-label="Composer draft" defaultValue="Keep this draft" />
    <AsyncQuestionProvider value={flow.controls}>
      {agentRuns.flatMap((run) => run.items).map((item) => item.kind === 'assistant' && item.asyncQuestions?.length
        ? <AsyncQuestionChip key={item.key} item={item} /> : null)}
    </AsyncQuestionProvider>
    {flow.content}
  </>
}

async function mountTranscript(props: React.ComponentProps<typeof TranscriptHarness>) {
  document.body.appendChild(container)
  const root = createRoot(container)
  cleanup = () => act(() => root.unmount())
  await act(async () => root.render(<TranscriptHarness {...props} />))
  return root
}
async function clickText(text: string) {
  const button = Array.from(container.querySelectorAll('button')).find((candidate) => candidate.textContent?.trim() === text)
  expect(button, `button ${text}`).toBeDefined()
  await act(async () => button!.click())
}
async function reopenQuestion() {
  const chip = container.querySelector<HTMLButtonElement>('button[data-async-question-chip]')
  expect(chip).not.toBeNull()
  await act(async () => chip!.click())
}

it('keeps question controls stable as unrelated text streams and refreshes them on resolution', async () => {
  const root = createRoot(container)
  cleanup = () => act(() => root.unmount())
  const send = vi.fn()
  const controls = vi.fn()
  function Probe({ agentRuns }: { agentRuns: AgentRunEntry[] }) {
    const flow = useAsyncQuestionFlow({ conversationId: 'chat', activeTurnId: 'turn', isStreaming: true, agentRuns, onSend: send })
    controls(flow.controls)
    return null
  }
  const update = async (agentRuns: AgentRunEntry[]) => {
    await act(async () => root.render(<Probe agentRuns={agentRuns} />))
    return controls.mock.lastCall?.[0]
  }
  const question = runs[0].items[0]
  if (question.kind !== 'assistant') throw new Error('Missing question fixture')
  const first = await update(runs)
  const next = await update([{ ...runs[0], items: [question, {
    kind: 'assistant', key: 'text', runId: 'run', segmentId: 'text', text: 'Streaming', isFinal: false,
  }] }])
  expect(next).toBe(first)
  const resolved = await update([{ ...runs[0], items: [{ ...question, questionResolution: 'answered' }] }])
  expect(resolved.state(question)).toBe('answered')
})

it('a matching host receipt completes Sending once and preserves the composer draft', async () => {
  const waiter = new ChatCommandResultWaiter()
  const resolve = vi.fn().mockResolvedValue({ ok: true })
  Object.defineProperty(window, 'browserShell', { configurable: true, value: { chatQuestionResolve: resolve } })
  await mountTranscript({ send: async () => {
    const result = await waiter.wait('answer-1', { operation: 'question-answer', conversationId: 'chat', turnId: 'turn' })
    if (!result.ok) throw new Error(result.error)
  } })
  await clickText('1Markdown')
  await clickText('Send')
  expect(container.textContent).toContain('Sending')
  expect(resolve).not.toHaveBeenCalled()
  await act(async () => { waiter.settle({ clientMessageId: 'unrelated', ok: true }) })
  expect(resolve).not.toHaveBeenCalled()
  await act(async () => { waiter.settle({ clientMessageId: 'answer-1', ok: true }) })
  expect(resolve).toHaveBeenCalledExactlyOnceWith({ conversationId: 'chat', turnId: 'turn', itemId: 'q', resolution: 'answered' })
  expect(container.querySelector('[data-async-question-state="answered"]')).not.toBeNull()
  expect(container.querySelector<HTMLInputElement>('[aria-label="Composer draft"]')?.value).toBe('Keep this draft')
  waiter.dispose()
})

it('reopens a collapsed question in the active turn with its draft, then answers the original item once', async () => {
  vi.useFakeTimers()
  const send = vi.fn().mockResolvedValue(undefined)
  const resolve = vi.fn().mockResolvedValue({ ok: true })
  Object.defineProperty(window, 'browserShell', { configurable: true, value: { chatQuestionResolve: resolve } })
  const root = await mountTranscript({ send })
  await clickText('1Markdown')
  await act(async () => vi.advanceTimersByTime(60_000))
  expect(container.querySelector('[data-question-prompt-card]')).not.toBeNull()
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Dismiss question"]')!.click())
  expect(container.querySelector('[data-question-prompt-card]')).toBeNull()
  expect(resolve).not.toHaveBeenCalled()
  await act(async () => root.render(<TranscriptHarness send={send} />))
  await reopenQuestion()
  expect(container.querySelector('[aria-pressed="true"]')?.textContent).toContain('Markdown')
  expect(document.activeElement).toBe(container.querySelector('[data-question-prompt-card]'))
  await clickText('Send')
  expect(send).toHaveBeenCalledExactlyOnceWith(expectedReply, 'turn')
  expect(resolve).toHaveBeenCalledExactlyOnceWith({ conversationId: 'chat', turnId: 'turn', itemId: 'q', resolution: 'answered' })
  expect(container.querySelector('button[data-async-question-chip]')).toBeNull()
  expect(container.querySelector('[data-async-question-state="answered"]')?.textContent).toBe('Which format?')
  expect(container.querySelector<HTMLInputElement>('[aria-label="Composer draft"]')?.value).toBe('Keep this draft')
})

it('does not restart the collapse timer on streaming snapshots and pins an explicitly reopened card', async () => {
  vi.useFakeTimers()
  const send = vi.fn()
  const root = await mountTranscript({ send })
  await act(async () => vi.advanceTimersByTime(20_000))
  await act(async () => root.render(<TranscriptHarness send={send} agentRuns={runs.map((run) => ({ ...run, items: [...run.items] }))} />))
  await act(async () => vi.advanceTimersByTime(10_000))
  expect(container.querySelector('[data-question-prompt-card]')).toBeNull()
  expect(container.querySelector('[data-async-question-chip="pending"]')).not.toBeNull()
  await reopenQuestion()
  await act(async () => vi.advanceTimersByTime(90_000))
  expect(container.querySelector('[data-question-prompt-card]')).not.toBeNull()
})

it('keeps a card open while its empty free-text field has focus', async () => {
  vi.useFakeTimers()
  await mountTranscript({ send: vi.fn() })
  await act(async () => container.querySelector<HTMLTextAreaElement>('[aria-label="Other answer"]')!.focus())
  await act(async () => vi.advanceTimersByTime(90_000))
  expect(document.activeElement).toBe(container.querySelector('[aria-label="Other answer"]'))
  expect(container.querySelector('[data-question-prompt-card]')).not.toBeNull()
})

it('refreshes the untouched card deadline on pointer entry without pinning it open', async () => {
  vi.useFakeTimers()
  await mountTranscript({ send: vi.fn() })
  await act(async () => vi.advanceTimersByTime(20_000))
  await act(async () => container.querySelector('[data-question-prompt-card]')!
    .dispatchEvent(new Event('pointerover', { bubbles: true })))
  await act(async () => vi.advanceTimersByTime(10_000))
  expect(container.querySelector('[data-question-prompt-card]')).not.toBeNull()
  await act(async () => vi.advanceTimersByTime(20_000))
  expect(container.querySelector('[data-question-prompt-card]')).toBeNull()
  expect(container.querySelector('[data-async-question-chip="pending"]')).not.toBeNull()
})

it('shows a recovery pill only after dismissal, then removes it when reopened', async () => {
  await mountTranscript({ send: vi.fn() })
  expect(container.querySelector('button[data-async-question-chip]')).toBeNull()
  expect(container.querySelector('[data-async-question-state="open"]')?.textContent).toBe('Which format?')
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Dismiss question"]')!.click())
  expect(container.querySelector('button[data-async-question-chip]')?.textContent).toBe('Answer question')
  await reopenQuestion()
  expect(container.querySelector('button[data-async-question-chip]')).toBeNull()
  expect(container.querySelector('[data-question-prompt-card]')).not.toBeNull()
})

it.each(['untouched', 'edited', 'reopened'])('expires an %s question when its turn ends', async (state) => {
  vi.useFakeTimers()
  const send = vi.fn()
  const root = await mountTranscript({ send })
  if (state === 'edited') await clickText('1Markdown')
  if (state === 'reopened') {
    await act(async () => vi.advanceTimersByTime(30_000))
    await reopenQuestion()
  }
  await act(async () => root.render(<TranscriptHarness send={send} isStreaming={false} />))
  expect(container.querySelector('[data-question-prompt-card]')).toBeNull()
  expect(container.querySelector('button[data-async-question-chip]')).toBeNull()
  expect(container.querySelector('[data-async-question-state="unavailable"]')).not.toBeNull()
  await act(async () => root.render(<TranscriptHarness send={send} activeTurnId="new-turn" />))
  expect(container.querySelector('[data-question-prompt-card]')).toBeNull()
  expect(container.querySelector('button[data-async-question-chip]')).toBeNull()
  expect(send).not.toHaveBeenCalled()
})

it('allows a previously dismissed journal question to be answered after reload', async () => {
  const send = vi.fn().mockResolvedValue(undefined)
  const resolve = vi.fn().mockResolvedValue({ ok: true })
  Object.defineProperty(window, 'browserShell', { configurable: true, value: { chatQuestionResolve: resolve } })
  const agentRuns = runs.map((run) => ({ ...run, items: run.items.map((item) => ({ ...item, questionResolution: 'dismissed' as const })) }))
  await mountTranscript({ send, agentRuns, activeTurnId: 'turn' })
  expect(container.querySelector('[data-question-prompt-card]')).toBeNull()
  await reopenQuestion()
  await clickText('1Markdown')
  await clickText('Send')
  expect(resolve).toHaveBeenLastCalledWith({ conversationId: 'chat', turnId: 'turn', itemId: 'q', resolution: 'answered' })
})

it('does not apply a late answer completion to another conversation with the same item IDs', async () => {
  let accept: () => void = () => {}
  const send = vi.fn().mockImplementationOnce(() => new Promise<void>((resolve) => { accept = resolve })).mockResolvedValue(undefined)
  const resolve = vi.fn().mockResolvedValue({ ok: true })
  Object.defineProperty(window, 'browserShell', { configurable: true, value: { chatQuestionResolve: resolve } })
  const root = await mountTranscript({ send, conversationId: 'a' })
  await clickText('1Markdown')
  await clickText('Send')
  await act(async () => root.render(<TranscriptHarness send={send} conversationId="b" />))
  expect(container.querySelector('[aria-pressed="true"]')).toBeNull()
  await act(async () => accept())
  expect(resolve).toHaveBeenLastCalledWith({ conversationId: 'a', turnId: 'turn', itemId: 'q', resolution: 'answered' })
  expect(container.querySelector('[data-question-prompt-card]')).not.toBeNull()
  expect(container.querySelector('[data-async-question-state="open"]')).not.toBeNull()
  await clickText('1Markdown')
  await clickText('Send')
  expect(send).toHaveBeenCalledTimes(2)
  expect(resolve).toHaveBeenLastCalledWith({ conversationId: 'b', turnId: 'turn', itemId: 'q', resolution: 'answered' })
})

it('collapses an untouched question after 30 seconds without resolving it', async () => {
  vi.useFakeTimers()
  const resolve = vi.fn().mockResolvedValue({ ok: true })
  Object.defineProperty(window, 'browserShell', { configurable: true, value: { chatQuestionResolve: resolve } })
  function Harness() {
    return useAsyncQuestionFlow({ conversationId: 'chat', agentRuns: runs, activeTurnId: 'turn', isStreaming: true, onSend: vi.fn() }).content
  }
  document.body.appendChild(container)
  const root = createRoot(container)
  cleanup = () => act(() => root.unmount())
  await act(async () => root.render(<Harness />))
  expect(container.querySelector('[data-question-prompt-card]')).not.toBeNull()
  await act(async () => vi.advanceTimersByTime(30_000))
  expect(container.querySelector('[data-question-prompt-card]')).toBeNull()
  expect(resolve).not.toHaveBeenCalled()
})

it('closing an async question hides the card without permanently resolving it', async () => {
  const resolve = vi.fn().mockResolvedValue({ ok: true })
  Object.defineProperty(window, 'browserShell', { configurable: true, value: { chatQuestionResolve: resolve } })
  function Harness() {
    return useAsyncQuestionFlow({ conversationId: 'chat', agentRuns: runs, activeTurnId: 'turn', isStreaming: true, onSend: vi.fn() }).content
  }
  document.body.appendChild(container)
  const root = createRoot(container)
  cleanup = () => act(() => root.unmount())
  await act(async () => root.render(<Harness />))
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Dismiss question"]')?.click())
  expect(container.querySelector('[data-question-prompt-card]')).toBeNull()
  expect(resolve).not.toHaveBeenCalled()
})

it('retains a failed answer and retries persistence without sending an accepted answer twice', async () => {
  const send = vi.fn().mockRejectedValueOnce(new Error('Turn is finishing')).mockResolvedValue(undefined)
  const resolve = vi.fn().mockResolvedValueOnce({ ok: false, error: 'Try saving again' }).mockResolvedValue({ ok: true })
  Object.defineProperty(window, 'browserShell', { configurable: true, value: { chatQuestionResolve: resolve } })
  function Harness() {
    return useAsyncQuestionFlow({ conversationId: 'chat', agentRuns: runs, activeTurnId: 'turn', isStreaming: true, onSend: send }).content
  }
  document.body.appendChild(container)
  const root = createRoot(container)
  cleanup = () => act(() => root.unmount())
  await act(async () => root.render(<Harness />))
  const click = async (text: string) => act(async () => Array.from(container.querySelectorAll('button')).find((button) => button.textContent?.includes(text))?.click())
  await click('Markdown')
  await click('Send')
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('Turn is finishing')
  expect(resolve).not.toHaveBeenCalled()
  await click('Send')
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('Try saving again')
  expect(send).toHaveBeenCalledTimes(2)
  await click('Send')
  expect(send).toHaveBeenCalledTimes(2)
  expect(send).toHaveBeenLastCalledWith(expectedReply, 'turn')
  expect(resolve).toHaveBeenLastCalledWith({ conversationId: 'chat', turnId: 'turn', itemId: 'q', resolution: 'answered' })
  expect(container.querySelector('[data-question-prompt-card]')).toBeNull()
})

it('removes a submitting card when completion wins and never resends it on a later turn', async () => {
  let rejectSend: (error: Error) => void = () => {}
  const send = vi.fn().mockImplementationOnce(() => new Promise<void>((_resolve, reject) => { rejectSend = reject }))
  const resolve = vi.fn().mockResolvedValue({ ok: true })
  Object.defineProperty(window, 'browserShell', { configurable: true, value: { chatQuestionResolve: resolve } })
  const root = await mountTranscript({ send })
  await clickText('1Markdown')
  await clickText('Send')
  await act(async () => root.render(<TranscriptHarness send={send} isStreaming={false} />))
  expect(container.querySelector('[data-question-prompt-card]')).toBeNull()
  await act(async () => rejectSend(new Error('Turn completed before acceptance')))
  await act(async () => root.render(<TranscriptHarness send={send} activeTurnId="later-turn" />))
  expect(container.querySelector('[data-question-prompt-card]')).toBeNull()
  expect(container.querySelector('button[data-async-question-chip]')).toBeNull()
  expect(send).toHaveBeenCalledExactlyOnceWith(expectedReply, 'turn')
  expect(resolve).not.toHaveBeenCalled()
})
