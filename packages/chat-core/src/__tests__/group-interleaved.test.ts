import { describe, it, expect } from 'vitest'
import { groupInterleavedBatches } from '../agent/group-interleaved'
import type { InterleavedBatch, AgentEventItem, AssistantItem, ThinkingItem, ToolItem } from '../agent/output-types'

function makeAssistant(key: string, runId = 'run-1'): AssistantItem {
  return { kind: 'assistant', key, runId, segmentId: 'seg-1', text: 'response', isFinal: false }
}

function makeThinking(key: string, runId = 'run-1'): ThinkingItem {
  return { kind: 'thinking', key, runId, text: 'thought', isComplete: true }
}

function makeTool(key: string, opts?: { toolName?: string; command?: string }): ToolItem {
  const payload = opts?.command != null
    ? { args: { command: opts.command } }
    : opts?.toolName === 'Bash' ? { args: {} } : undefined
  return {
    kind: 'tool', key, runId: 'run-1', callId: `call-${key}`,
    label: 'label', toolName: opts?.toolName, status: 'completed', payload,
  }
}

function makeBatch(overrides: Partial<InterleavedBatch> & { startKeyNum: number }): InterleavedBatch {
  return {
    items: [{ kind: 'thinking-segment', key: 'ts-0', text: 'thought' }],
    isComplete: true,
    ...overrides,
  }
}

describe('groupInterleavedBatches', () => {
  it('promoteBeforeKey places batch before assistant despite higher startKeyNum', () => {
    const batch = makeBatch({ startKeyNum: 5, promoteBeforeKey: 'assistant-0' })
    const batchesByRunId = new Map([['run-1', [batch]]])
    const items: AgentEventItem[] = [makeAssistant('assistant-0')]

    const result = groupInterleavedBatches(items, batchesByRunId, new Set())
    const kinds = result.map(i => i.kind)

    expect(kinds).toEqual(['interleaved-explore', 'assistant'])
  })

  it('startKeyNum ordering works without promoteBeforeKey', () => {
    const batch = makeBatch({ startKeyNum: 0 })
    const batchesByRunId = new Map([['run-1', [batch]]])
    const items: AgentEventItem[] = [makeAssistant('assistant-2')]

    const result = groupInterleavedBatches(items, batchesByRunId, new Set())
    const kinds = result.map(i => i.kind)

    expect(kinds).toEqual(['interleaved-explore', 'assistant'])
  })

  it('promoteBeforeKey only targets the correct assistant', () => {
    const batch = makeBatch({ startKeyNum: 5, promoteBeforeKey: 'assistant-0' })
    const batchesByRunId = new Map([['run-1', [batch]]])
    const items: AgentEventItem[] = [
      makeAssistant('assistant-3'),
      makeAssistant('assistant-0'),
    ]

    const result = groupInterleavedBatches(items, batchesByRunId, new Set())
    const keys = result.map(i => i.key)

    expect(keys[0]).toBe('assistant-3')
    expect(keys[1]).toContain('interleaved-explore')
    expect(keys[2]).toBe('assistant-0')
  })

  it('multiple batches promoted before the same assistant', () => {
    const batch0 = makeBatch({ startKeyNum: 5, promoteBeforeKey: 'assistant-0' })
    const batch1 = makeBatch({ startKeyNum: 6, promoteBeforeKey: 'assistant-0' })
    const batchesByRunId = new Map([['run-1', [batch0, batch1]]])
    const items: AgentEventItem[] = [makeAssistant('assistant-0')]

    const result = groupInterleavedBatches(items, batchesByRunId, new Set())
    const kinds = result.map(i => i.kind)

    expect(kinds).toEqual(['interleaved-explore', 'interleaved-explore', 'assistant'])
  })

  it('empty batches are excluded', () => {
    const batch = makeBatch({ startKeyNum: 0 })
    batch.items = []
    const batchesByRunId = new Map([['run-1', [batch]]])
    const items: AgentEventItem[] = [makeAssistant('assistant-0')]

    const result = groupInterleavedBatches(items, batchesByRunId, new Set())

    expect(result).toHaveLength(1)
    expect(result[0].kind).toBe('assistant')
  })

  it('skipBashWithoutCommand filters commandless Bash tools', () => {
    const bashNoCmd = makeTool('tool-1', { toolName: 'Bash' })
    const items: AgentEventItem[] = [bashNoCmd, makeAssistant('assistant-2')]

    const result = groupInterleavedBatches(items, new Map(), new Set(), { skipBashWithoutCommand: true })

    expect(result).toHaveLength(1)
    expect(result[0].kind).toBe('assistant')
  })

  it('Bash tool with command is NOT filtered by skipBashWithoutCommand', () => {
    const bashWithCmd = makeTool('tool-1', { toolName: 'Bash', command: 'ls' })
    const items: AgentEventItem[] = [bashWithCmd, makeAssistant('assistant-2')]

    const result = groupInterleavedBatches(items, new Map(), new Set(), { skipBashWithoutCommand: true })

    expect(result).toHaveLength(2)
    expect(result[0].kind).toBe('tool')
  })

  it('thinking items are always filtered out', () => {
    const items: AgentEventItem[] = [
      makeThinking('thinking-0'),
      makeAssistant('assistant-1'),
    ]

    const result = groupInterleavedBatches(items, new Map(), new Set())

    expect(result).toHaveLength(1)
    expect(result[0].kind).toBe('assistant')
  })

  it('tools in toolsInInterleaved are skipped from flat output', () => {
    const tool = makeTool('tool-0', { toolName: 'Read' })
    const items: AgentEventItem[] = [tool, makeAssistant('assistant-1')]

    const result = groupInterleavedBatches(items, new Map(), new Set(['tool-0']))

    expect(result).toHaveLength(1)
    expect(result[0].kind).toBe('assistant')
  })

  it('remaining unemitted batches appear at the end', () => {
    const batch = makeBatch({ startKeyNum: 999 })
    const batchesByRunId = new Map([['run-1', [batch]]])
    const items: AgentEventItem[] = [makeAssistant('assistant-0')]

    const result = groupInterleavedBatches(items, batchesByRunId, new Set())
    const kinds = result.map(i => i.kind)

    expect(kinds).toEqual(['assistant', 'interleaved-explore'])
  })

  it('preserves ordering with floating trailing tools, promotions, and keyNumByKey', () => {
    const batch0 = makeBatch({ startKeyNum: 0 })
    const batch1 = makeBatch({ startKeyNum: 6, promoteBeforeKey: 'assistant-3' })
    const batch2 = makeBatch({ startKeyNum: 8 })
    const batchesByRunId = new Map([['run-1', [batch0, batch1, batch2]]])
    // Trailing tool-2 simulates a floating in-progress tool with a lower keyNum
    // than earlier completed items.
    const items: AgentEventItem[] = [
      makeAssistant('assistant-3'),
      makeAssistant('assistant-9'),
      makeTool('tool-2', { toolName: 'Bash', command: 'pnpm test' }),
    ]
    const keyNumByKey = new Map<string, number>([
      ['assistant-3', 3],
      ['assistant-9', 9],
      ['tool-2', 2],
    ])

    const withoutMap = groupInterleavedBatches(items, batchesByRunId, new Set(), { skipBashWithoutCommand: true })
    const withMap = groupInterleavedBatches(items, batchesByRunId, new Set(), {
      skipBashWithoutCommand: true,
      keyNumByKey,
    })

    expect(withMap).toEqual(withoutMap)
    expect(withMap.map((item) => item.key)).toEqual([
      'interleaved-explore-run-1-0',
      'interleaved-explore-run-1-1',
      'assistant-3',
      'interleaved-explore-run-1-2',
      'assistant-9',
      'tool-2',
    ])
  })
})
