// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentEventItem, AgentRunEntry, SendSubagentMessage, SubagentDetail } from '@inspector/chat-core'
import type { ChatComposerController } from '../../src/renderer/features/chat/components/chat-surface'

type Entry = { key: string; text: string; turnIndex: number; messageIndex: number }
interface TranscriptProps {
  userMessageEntries: Entry[]
  agentRunEntries: AgentRunEntry[]
  renderUserMessage: (entry: Entry, args: { index: number }) => React.ReactNode
  renderAgentItem: (item: AgentEventItem, isLast: boolean) => React.ReactNode
}

const composer = vi.hoisted(() => ({ current: null as ChatComposerController | null }))
vi.mock('@renderer/features/chat/components/chat-surface', () => ({ ChatComposerCore: ({ controller: c }: { controller: ChatComposerController }) => {
  composer.current = c
  return (
  <div data-normal-composer>{c.activityContent}<textarea placeholder={c.placeholder} value={c.input} onChange={e => c.setInput(e.target.value)} />
    <button disabled={c.sendDisabled} onClick={() => c.editor?.onSendWithContent?.({ text: c.input, html: '' })}>Send</button>
    {c.questionContent}</div>) } }))
vi.mock('@renderer/features/chat/components/chat-surface-layout', () => ({ ChatSurfaceLayout: (p: { messagesContent: React.ReactNode; errorBanner: React.ReactNode; inputContent: React.ReactNode }) =>
  <div data-normal-surface>{p.messagesContent}{p.errorBanner}{p.inputContent}</div> }))
vi.mock('@renderer/features/chat/components/agent-item-renderer', () => ({ AgentItemRenderer: ({ item }: { item: AgentEventItem }) => <div data-normal-agent>{item.kind === 'assistant' ? item.text : item.kind}</div> }))
const permissions = vi.hoisted(() => ({ pending: null as AgentEventItem | null }))
vi.mock('@renderer/features/chat/components/chat-surface.helpers', () => ({ buildPendingPermissionSurface: (runs: AgentRunEntry[]) => ({ transcriptAgentRuns: runs, pendingPermissionItem: permissions.pending }) }))
vi.mock('@inspector/chat-ui/tools', () => ({ formatSubagentModel: (model?: string, effort?: string) => model ?? effort, PermissionApprovalCard: () => <div data-permission-approval-card />, QuestionPromptCard: () => null,
  ToolHostProvider: ({ children }: { children: React.ReactNode }) => children, useToolHostContext: () => ({}) }))
vi.mock('@inspector/chat-ui', () => ({
  UserMessage: ({ text }: { text: string }) => <div data-normal-user>{text}</div>,
  ChatScrollableTranscript: (p: TranscriptProps) => <div data-normal-transcript>
    {p.userMessageEntries.map((entry, index) => <React.Fragment key={entry.key}>{p.renderUserMessage(entry, { index })}</React.Fragment>)}
    {p.agentRunEntries.flatMap(run => run.items.map(item => <React.Fragment key={item.key}>{p.renderAgentItem(item, true)}</React.Fragment>))}
  </div>,
}))
import { SubagentChatSurface } from '../../src/renderer/internal-pages/chat/subagent-chat-surface'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const detail: SubagentDetail = { threadId: 'claude:session:child', agentPath: 'child', name: 'Layout review',
  status: 'completed', updatedAt: 1, messaging: { supported: true },
  runs: [{ key: 'run', runId: 'run', turnIndex: 0, items: [{ kind: 'assistant', key: 'answer', runId: 'run', segmentId: 'answer', text: 'Child answer', isFinal: true }] }] }
const container = document.createElement('div')
document.body.appendChild(container)
let root = createRoot(container)
afterEach(async () => { await act(async () => root.unmount()); root = createRoot(container); vi.restoreAllMocks(); sessionStorage.clear(); permissions.pending = null })
async function render(send = vi.fn<SendSubagentMessage>(async () => ({ ok: true })), child = detail) {
  await act(async () => root.render(<><input data-parent defaultValue="Parent draft" /><SubagentChatSurface
    key={child.threadId} conversationId="parent" detail={child} send={send} /></>))
  return send
}
async function type(text: string) {
  const editor = container.querySelector('textarea')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(editor, text)
    editor.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const click = () => act(async () => { container.querySelector<HTMLButtonElement>('button')!.click() })

it('renders the normal chat layout without repeating the pane title', async () => {
  await render()
  for (const part of ['surface', 'transcript', 'agent', 'composer']) expect(container.querySelector(`[data-normal-${part}]`)).not.toBeNull()
  expect(container.textContent).not.toContain(detail.name)
})

it('presents the assigned runtime in the shared toolbar and keeps child sends available', async () => {
  await render(undefined, { ...detail, model: 'claude-sonnet-4-5', reasoningEffort: 'high' })
  expect(composer.current?.models).toMatchObject({ value: 'claude-sonnet-4-5', disabled: true })
  expect(composer.current?.intelligence).toMatchObject({ value: 'high' })
  expect(composer.current?.permissions).toMatchObject({ value: 'inherited', disabled: true })
  expect(composer.current?.projectContext).toMatchObject({ picker: { disabled: true } })
  expect(composer.current?.focusHint).toBeUndefined()
  expect(composer.current?.sendDisabled).toBe(false)
})

it('shows the assignment as the opening user message and keeps follow-ups in order', async () => {
  await render(undefined, { ...detail, initialPrompt: 'Review the tab layout.',
    userMessages: [{ id: 'next', turnIndex: 1, text: 'Check the close button.' }] })
  expect([...container.querySelectorAll('[data-normal-user]')].map(row => row.textContent))
    .toEqual(['Review the tab layout.', 'Check the close button.'])
})

it('routes the native identity, clears only accepted input and never mutates the parent draft', async () => {
  const send = await render()
  await type('Follow up')
  await click()
  expect(send).toHaveBeenCalledWith({ conversationId: 'parent', threadId: detail.threadId, text: 'Follow up', clientMessageId: expect.any(String) })
  expect(container.querySelector('textarea')?.value).toBe('')
  expect(container.querySelector<HTMLInputElement>('[data-parent]')?.value).toBe('Parent draft')
  expect(container.querySelector<HTMLButtonElement>('button')?.disabled).toBe(true)
  const acceptedId = send.mock.calls[0][0].clientMessageId
  await render(send, { ...detail, userMessages: [{ id: acceptedId, text: 'Follow up', turnIndex: 1 }] })
  expect(container.querySelector('[data-normal-user]')?.textContent).toBe('Follow up')
})

it('keeps a rejected draft and reuses its id across ambiguous transport retries', async () => {
  const send = vi.fn().mockRejectedValueOnce(new Error('Connection lost')).mockResolvedValue({ ok: false, error: 'Parent is busy' })
  await render(send); await type('Retry safely'); await click()
  expect(container.querySelector('textarea')?.value).toBe('Retry safely')
  expect(container.querySelector('[role=alert]')?.textContent).toBe('Connection lost')
  await click()
  expect(send.mock.calls[1][0]).toEqual(send.mock.calls[0][0])
  expect(container.querySelector('textarea')?.value).toBe('Retry safely')
})

it('does not clear a newer draft typed during acceptance', async () => {
  let accept!: (value: { ok: boolean }) => void
  const send = vi.fn(() => new Promise<{ok: boolean}>(resolve => { accept = resolve }))
  await render(send); await type('Sent draft'); await click(); await type('Next draft')
  await act(async () => accept({ ok: true }))
  expect(container.querySelector('textarea')?.value).toBe('Next draft')
})

it('keeps an ambiguous delivery id through remount so reloading cannot duplicate a child turn', async () => {
  const send = vi.fn<SendSubagentMessage>().mockRejectedValue(new Error('Lost acknowledgement'))
  await render(send); await type('Only once'); await click()
  const request = send.mock.calls[0][0]
  await act(async () => root.unmount()); root = createRoot(container)
  await render(send)
  expect(container.querySelector('textarea')?.value).toBe('Only once')
  await click()
  expect(send.mock.calls[1][0]).toEqual(request)
  await type('A genuinely different message'); await click()
  expect(send.mock.calls[2][0].clientMessageId).not.toBe(request.clientMessageId)
})

it('reconciles a recovered draft from a durable child receipt without resending', async () => {
  const send = vi.fn<SendSubagentMessage>().mockRejectedValue(new Error('Lost acknowledgement'))
  await render(send); await type('Already delivered'); await click()
  const request = send.mock.calls[0][0]
  await act(async () => root.unmount()); root = createRoot(container)
  await render(send, { ...detail, userMessages: [{ id: request.clientMessageId, text: request.text, turnIndex: 1 }] })
  expect(container.querySelector('textarea')?.value).toBe('')
  expect(send).toHaveBeenCalledOnce()
})

it('preserves original Markdown wire text and retry id when the visible draft is plain text', async () => {
  const send = vi.fn<SendSubagentMessage>().mockRejectedValueOnce(new Error('Lost acknowledgement')).mockResolvedValue({ ok: true })
  await render(send); await type('Read the docs')
  await act(async () => composer.current?.editor?.onSendWithContent?.({ text: 'Read [the docs](https://example.org)', plainText: 'Read the docs', html: '' }))
  const request = send.mock.calls[0][0]
  await act(async () => root.unmount()); root = createRoot(container)
  await render(send); await click()
  expect(send.mock.calls[1][0]).toEqual(request)
  expect(container.querySelector('textarea')?.value).toBe('')
})

it('does not dispatch when the retry id cannot be persisted', async () => {
  const send = await render()
  await type('Keep this local')
  vi.spyOn(Object.getPrototypeOf(sessionStorage), 'setItem').mockImplementation(() => { throw new Error('Quota exceeded') })
  await click()
  expect(send).not.toHaveBeenCalled()
  expect(container.querySelector('textarea')?.value).toBe('Keep this local')
  expect(container.querySelector('[role=alert]')?.textContent).toContain('safe retry')
})

it.each([undefined, { supported: false, reason: 'Reconnect the original session' }])('never enables an unsupported transport %j', async messaging => {
  const send = await render(undefined, { ...detail, messaging })
  await type('Keep me'); await click()
  expect(send).not.toHaveBeenCalled()
  expect(container.querySelector('[role=status]')).not.toBeNull()
  expect(container.querySelector('textarea')?.value).toBe('Keep me')
})

it('keeps drafts isolated when switching children and restores only the matching draft', async () => {
  await render(); await type('First child draft')
  await render(undefined, { ...detail, threadId: 'claude:session:other' })
  expect(container.querySelector('textarea')?.value).toBe('')
  await type('Other draft'); await render()
  expect(container.querySelector('textarea')?.value).toBe('First child draft')
})

it('uses the shared composer stack for unavailable reasons, with a short narrow placeholder', async () => {
  await render(undefined, { ...detail, messaging: { supported: false, reason: 'Reconnect the original session' } })
  expect(container.querySelector('[data-normal-composer] [role=status]')?.textContent).toBe('Reconnect the original session')
  expect(container.querySelector('textarea')?.placeholder).toBe('Message…')
})

it('does not overlay a duplicate busy banner above a narrow child approval', async () => {
  permissions.pending = {
    kind: 'tool', key: 'approval', runId: 'run', callId: 'approval',
    label: 'Run typography check', toolName: 'Bash', status: 'pending',
    permissionRequest: { kind: 'permission', permissionId: 'approval', requestId: 'child-turn',
      provider: 'claude-code', summary: 'Run typography check', decisions: [] },
  }
  await render(undefined, { ...detail, status: 'running', messaging: { supported: false, reason: 'Wait for the parent and child turns to finish before sending.' } })
  expect(container.querySelector('[data-normal-composer] [data-permission-approval-card]')).not.toBeNull()
  expect(container.querySelector('[role=status]')).toBeNull()
  expect(container.querySelector<HTMLButtonElement>('button')?.disabled).toBe(true)
})
