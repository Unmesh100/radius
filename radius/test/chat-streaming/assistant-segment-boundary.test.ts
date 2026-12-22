import test from 'node:test'
import assert from 'node:assert/strict'

import * as processorModule from '../../../packages/chat-core/src/IncrementalAgentProcessor.ts'
import type { AgentEvent } from '../../../packages/chat-core/src/agent/types.ts'
import type { AssistantItem } from '../../../packages/chat-core/src/agent/output-types.ts'

const { IncrementalAgentProcessor } = (
  processorModule as typeof processorModule & { default?: typeof processorModule }
).default ?? processorModule

test('a tool boundary splits assistant text that reuses the same modelCallId', () => {
  const processor = new IncrementalAgentProcessor()
  const events: AgentEvent[] = [
    {
      type: 'assistant',
      runId: 'run-1',
      modelCallId: 'msg-1',
      text: 'Before',
      delta: true,
      isFinal: false,
    } as AgentEvent,
    {
      type: 'tool_call',
      subtype: 'started',
      runId: 'run-1',
      callId: 'tool-1',
      toolName: 'Write',
      toolLabel: 'Writing file',
      args: { filePath: 'a.ts', content: 'x' },
    } as AgentEvent,
    {
      type: 'tool_call',
      subtype: 'completed',
      runId: 'run-1',
      callId: 'tool-1',
      toolName: 'Write',
      toolLabel: 'Writing file',
      result: { success: { wrote: true } },
    } as AgentEvent,
    {
      type: 'assistant',
      runId: 'run-1',
      modelCallId: 'msg-1',
      text: 'After',
      delta: true,
      isFinal: false,
    } as AgentEvent,
    {
      type: 'assistant',
      runId: 'run-1',
      modelCallId: 'msg-1',
      text: 'BeforeAfter',
      isFinal: true,
    } as AgentEvent,
  ]

  const { items } = processor.processEvents(events, { isStreaming: true, adapterId: 'opencode' })
  const assistants = items.filter((item) => item.kind === 'assistant') as AssistantItem[]

  assert.deepEqual(assistants.map((item) => item.text), ['Before', 'After'])
  assert.equal(assistants[0]?.isFinal, true)
  assert.equal(assistants[1]?.isFinal, true)
  const toolIndex = items.findIndex((item) => item.kind === 'tool' || item.kind === 'interleaved-explore')
  assert.ok(toolIndex > items.indexOf(assistants[0]))
  assert.ok(toolIndex < items.indexOf(assistants[1]))
})
