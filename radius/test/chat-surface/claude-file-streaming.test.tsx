// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
vi.mock('@lobehub/icons', () => ({ Claude: () => null }))
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import { createCanonicalRadiusAgentEvent, RadiusAgentEventReducer } from '@inspector/chat-core'
import { SharedInterleavedExploreView } from '@inspector/chat-ui/agent-items'
import { ClaudeCodeCanonicalEventNormalizer } from '../../src/main/lib/claude-code/claude-code-canonical-events'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

it.each(['Write', 'Edit'])('updates a single Claude %s row before the body finishes', async (name) => {
  const adapter = new ClaudeCodeCanonicalEventNormalizer('run', true, '/project')
  const reducer = new RadiusAgentEventReducer()
  const container = document.createElement('div')
  const root = createRoot(container)
  let seq = 0
  const render = async (message: unknown) => {
    const events = adapter.normalize(message as SDKMessage)
    const state = reducer.apply(events.map(event => createCanonicalRadiusAgentEvent({
      ...event, conversationId: 'chat', turnId: 'turn', runId: 'run', seq: ++seq, createdAt: seq,
    })), { isStreaming: true })
    const group = state.agentRuns[0]?.items[0]
    if (!group && seq === 0) return events
    if (group?.kind !== 'interleaved-explore') throw new Error('Expected a live tool group')
    expect(group.items).toHaveLength(1)
    await act(async () => root.render(<SharedInterleavedExploreView item={group} isStreaming />))
    return events
  }
  const stream = (type: string, fields = {}) => render({ type: 'stream_event', event: { type, index: 0, ...fields } })
  const fragment = (partial_json: string) => stream('content_block_delta', { delta: { type: 'input_json_delta', partial_json } })
  const tool = { type: 'tool_use', name, id: 'write-1' }
  const field = name === 'Write' ? 'content' : 'new_string'
  const input = { file_path: '/project/new file.ts', [field]: 'new text', ...(name === 'Edit' ? { old_string: 'before' } : {}) }
  try {
    expect(await stream('content_block_start', { content_block: { ...tool, input: {} } })).toEqual([])
    expect(await fragment('{"file_path":"/project/new fi')).toEqual([])
    expect(container.childNodes).toHaveLength(0)
    const preview = await fragment('le.ts","' + field + '":"new ')
    expect(preview).toHaveLength(1)
    expect(preview[0]?.payload?.args).toEqual({ file_path: input.file_path })
    expect(preview[0]?.raw).toBeUndefined()
    expect(container.textContent).toContain(name === 'Write' ? 'Writing' : 'Editing')
    expect(container.textContent).toContain('new file.ts')
    expect(container.textContent).not.toContain('Created')
    expect(await fragment(name === 'Write' ? 'text"}' : 'text","old_string":"before"}')).toEqual([])
    const started = await stream('content_block_stop')
    expect(started[0]?.payload?.args).toEqual(input)
    expect(await render({ type: 'assistant', message: { id: 'message', content: [{ ...tool, input }] } })).toEqual([])
    const completed = await render({ type: 'user', message: { content: [
      { type: 'tool_result', tool_use_id: tool.id, content: 'done' },
    ] } })
    expect(completed.filter(e => e.kind === 'file.patch.updated')).toHaveLength(1)
    expect(container.textContent).toContain(name === 'Write' ? 'Created' : 'Edited')
    expect(container.textContent).toContain('new file.ts')
  } finally {
    await act(async () => root.unmount())
  }
})
