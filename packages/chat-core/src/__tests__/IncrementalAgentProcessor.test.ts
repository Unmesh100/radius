import { describe, it, expect } from 'vitest'
import { IncrementalAgentProcessor } from '../IncrementalAgentProcessor'
import type { AgentThinkingEvent, AgentAssistantEvent, AgentToolCallEvent, AgentSystemEvent, AgentResultEvent, AgentErrorEvent, AgentEvent } from '../agent/types'
import type { AssistantItem, InterleavedExploreItem } from '../agent/output-types'

function processWithOpencode(events: AgentEvent[], opts?: { isStreaming?: boolean }) {
  const processor = new IncrementalAgentProcessor()
  return processor.processEvents(events, { adapterId: 'opencode', isStreaming: opts?.isStreaming ?? true })
}

function processWithCodex(events: AgentEvent[], opts?: { isStreaming?: boolean }) {
  const processor = new IncrementalAgentProcessor()
  return processor.processEvents(events, { adapterId: 'codex', isStreaming: opts?.isStreaming ?? true })
}

function processWithPi(events: AgentEvent[], opts?: { isStreaming?: boolean }) {
  const processor = new IncrementalAgentProcessor()
  return processor.processEvents(events, { adapterId: 'pi', isStreaming: opts?.isStreaming ?? true })
}

describe('IncrementalAgentProcessor', () => {
  // ==========================================================================
  // 1. promoteBeforeKey ordering fix (core bug)
  // ==========================================================================

  describe('promoteBeforeKey ordering fix', () => {
    it('text-before-thinking renders in correct order', () => {
      const events: AgentEvent[] = [
        { type: 'assistant', runId: 'run-1', text: '\n\n', isFinal: false } as AgentAssistantEvent,
        { type: 'thinking', subtype: 'started', runId: 'run-1', text: '' } as AgentThinkingEvent,
        { type: 'thinking', subtype: 'delta', runId: 'run-1', text: 'reasoning...' } as AgentThinkingEvent,
        { type: 'assistant', runId: 'run-1', text: 'Here is the response text that is long enough', isFinal: false } as AgentAssistantEvent,
      ]

      const result = processWithOpencode(events)
      const kinds = result.items.map(i => i.kind)

      expect(kinds[0]).toBe('interleaved-explore')
      expect(kinds[1]).toBe('assistant')
    })

    it('normal order (thinking first) still works', () => {
      const events: AgentEvent[] = [
        { type: 'thinking', subtype: 'started', runId: 'run-1', text: '' } as AgentThinkingEvent,
        { type: 'thinking', subtype: 'delta', runId: 'run-1', text: 'reasoning...' } as AgentThinkingEvent,
        { type: 'assistant', runId: 'run-1', text: 'Here is the response text that is long enough', isFinal: false } as AgentAssistantEvent,
      ]

      const result = processWithOpencode(events)
      const kinds = result.items.map(i => i.kind)

      expect(kinds[0]).toBe('interleaved-explore')
      expect(kinds[1]).toBe('assistant')
    })

    it('whitespace-only text before thinking', () => {
      const events: AgentEvent[] = [
        { type: 'assistant', runId: 'run-1', text: '  \t\n', isFinal: false } as AgentAssistantEvent,
        { type: 'thinking', subtype: 'started', runId: 'run-1', text: '' } as AgentThinkingEvent,
        { type: 'assistant', runId: 'run-1', text: 'This is the actual long response text', isFinal: false } as AgentAssistantEvent,
      ]

      const result = processWithOpencode(events)
      const kinds = result.items.map(i => i.kind)

      const exploreIdx = kinds.indexOf('interleaved-explore')
      const assistantIdx = kinds.indexOf('assistant')
      expect(exploreIdx).toBeGreaterThanOrEqual(0)
      expect(assistantIdx).toBeGreaterThan(exploreIdx)
    })

    it('substantive text before thinking', () => {
      const events: AgentEvent[] = [
        { type: 'assistant', runId: 'run-1', text: "I'll", isFinal: false } as AgentAssistantEvent,
        { type: 'thinking', subtype: 'started', runId: 'run-1', text: '' } as AgentThinkingEvent,
        { type: 'assistant', runId: 'run-1', text: ' help you with that request right away', isFinal: false } as AgentAssistantEvent,
      ]

      const result = processWithOpencode(events)
      const kinds = result.items.map(i => i.kind)

      const exploreIdx = kinds.indexOf('interleaved-explore')
      const assistantIdx = kinds.indexOf('assistant')
      expect(exploreIdx).toBeGreaterThanOrEqual(0)
      expect(assistantIdx).toBeGreaterThan(exploreIdx)
    })
  })

  // ==========================================================================
  // 2. Multi-batch correctness (regression guard)
  // ==========================================================================

  describe('multi-batch correctness', () => {
    it('multiple batches interleave correctly with assistant items', () => {
      const events: AgentEvent[] = [
        // Batch 0: thinking before first assistant
        { type: 'thinking', subtype: 'started', runId: 'run-1', text: '' } as AgentThinkingEvent,
        { type: 'thinking', subtype: 'delta', runId: 'run-1', text: 'first thought' } as AgentThinkingEvent,
        // Assistant 0: closes batch 0
        { type: 'assistant', runId: 'run-1', text: 'First response that is long enough to close the batch', modelCallId: 'call-1', isFinal: true } as AgentAssistantEvent,
        // Batch 1: thinking before second assistant
        { type: 'thinking', subtype: 'started', runId: 'run-1', text: '' } as AgentThinkingEvent,
        { type: 'thinking', subtype: 'delta', runId: 'run-1', text: 'second thought' } as AgentThinkingEvent,
        // Assistant 1: closes batch 1
        { type: 'assistant', runId: 'run-1', text: 'Second response that is also long enough to close the batch', modelCallId: 'call-2', isFinal: true } as AgentAssistantEvent,
      ]

      const result = processWithOpencode(events)
      const kinds = result.items.map(i => i.kind)

      // Expect ordering: batch-0, assistant-0, batch-1, assistant-1
      expect(kinds).toEqual([
        'interleaved-explore',
        'assistant',
        'interleaved-explore',
        'assistant',
      ])
    })

    it('batch from run A does not promote before assistant from run B', () => {
      const events: AgentEvent[] = [
        // Run A: text-before-thinking pattern
        { type: 'assistant', runId: 'run-a', text: '\n\n', isFinal: false } as AgentAssistantEvent,
        { type: 'thinking', subtype: 'started', runId: 'run-a', text: '' } as AgentThinkingEvent,
        { type: 'thinking', subtype: 'delta', runId: 'run-a', text: 'thinking A' } as AgentThinkingEvent,
        { type: 'assistant', runId: 'run-a', text: 'Response A is long enough to close the batch', isFinal: true } as AgentAssistantEvent,
        // Run B: text-before-thinking pattern
        { type: 'assistant', runId: 'run-b', text: '\n\n', isFinal: false } as AgentAssistantEvent,
        { type: 'thinking', subtype: 'started', runId: 'run-b', text: '' } as AgentThinkingEvent,
        { type: 'thinking', subtype: 'delta', runId: 'run-b', text: 'thinking B' } as AgentThinkingEvent,
        { type: 'assistant', runId: 'run-b', text: 'Response B is long enough to close the batch', isFinal: true } as AgentAssistantEvent,
      ]

      const result = processWithOpencode(events)

      const runAItems = result.items.filter(i => {
        if (i.kind === 'interleaved-explore') return (i as InterleavedExploreItem).runId === 'run-a'
        if (i.kind === 'assistant') return (i as AssistantItem).runId === 'run-a'
        return false
      })
      const runBItems = result.items.filter(i => {
        if (i.kind === 'interleaved-explore') return (i as InterleavedExploreItem).runId === 'run-b'
        if (i.kind === 'assistant') return (i as AssistantItem).runId === 'run-b'
        return false
      })

      // Each run should have its own batch + assistant pair
      expect(runAItems.map(i => i.kind)).toEqual(['interleaved-explore', 'assistant'])
      expect(runBItems.map(i => i.kind)).toEqual(['interleaved-explore', 'assistant'])
    })
  })

  // ==========================================================================
  // 3. Interleaved batch lifecycle
  // ==========================================================================

  describe('interleaved batch lifecycle', () => {
    it('thinking segments accumulate in batch', () => {
      const events: AgentEvent[] = [
        { type: 'thinking', subtype: 'started', runId: 'run-1', text: '' } as AgentThinkingEvent,
        { type: 'thinking', subtype: 'delta', runId: 'run-1', text: 'Hello ' } as AgentThinkingEvent,
        { type: 'thinking', subtype: 'delta', runId: 'run-1', text: 'world' } as AgentThinkingEvent,
      ]

      const result = processWithOpencode(events)

      const explore = result.items.find(i => i.kind === 'interleaved-explore') as InterleavedExploreItem
      expect(explore).toBeDefined()

      const thinkingSegments = explore.items.filter(i => i.kind === 'thinking-segment')
      expect(thinkingSegments).toHaveLength(1)
      expect(thinkingSegments[0].text).toBe('Hello world')
    })

    it('tool calls are absorbed into active batch', () => {
      const events: AgentEvent[] = [
        { type: 'thinking', subtype: 'started', runId: 'run-1', text: '' } as AgentThinkingEvent,
        {
          type: 'tool_call', subtype: 'started', runId: 'run-1',
          callId: 'read-1', toolName: 'Read', toolLabel: 'Reading file',
          args: { path: 'test.ts' },
        } as AgentToolCallEvent,
        {
          type: 'tool_call', subtype: 'completed', runId: 'run-1',
          callId: 'read-1', toolName: 'Read', toolLabel: 'Reading file',
          result: { success: { content: 'data' } },
        } as AgentToolCallEvent,
      ]

      const result = processWithOpencode(events)

      const explore = result.items.find(i => i.kind === 'interleaved-explore') as InterleavedExploreItem
      expect(explore).toBeDefined()

      expect(explore.items.some(i => i.kind === 'thinking-segment')).toBe(true)
      expect(explore.items.some(i => i.kind === 'tool')).toBe(true)
    })

    it('edit tools stay in the current batch and group with following commands', () => {
      const events: AgentEvent[] = [
        {
          type: 'tool_call', subtype: 'started', runId: 'run-1',
          callId: 'edit-1', toolName: 'Edit', toolLabel: 'Editing',
          args: { path: 'src/app.ts', old_string: 'old', new_string: 'new' },
          tool: { kind: 'edit', protocol: 'native', isExploreLike: false },
        } as AgentToolCallEvent,
        {
          type: 'tool_call', subtype: 'completed', runId: 'run-1',
          callId: 'edit-1', toolName: 'Edit', toolLabel: 'Editing',
          result: { success: { path: 'src/app.ts', diffString: '@@\n-old\n+new\n' } },
          tool: { kind: 'edit', protocol: 'native', isExploreLike: false },
        } as AgentToolCallEvent,
        {
          type: 'tool_call', subtype: 'completed', runId: 'run-1',
          callId: 'cmd-1', toolName: 'Bash', toolLabel: 'Ran command',
          args: { command: 'pnpm test' },
          result: { success: { stdout: 'ok', exitCode: 0 } },
        } as AgentToolCallEvent,
      ]

      const result = processWithOpencode(events)
      const exploreItems = result.items.filter(i => i.kind === 'interleaved-explore') as InterleavedExploreItem[]
      expect(exploreItems).toHaveLength(1)
      const batchedTools = exploreItems[0].items.filter((item) => item.kind === 'tool')

      expect(batchedTools.map((tool) => tool.callId)).toEqual(['edit-1', 'cmd-1'])
      expect(batchedTools.find((tool) => tool.callId === 'edit-1')).toMatchObject({ status: 'completed' })
      expect(result.items.some((item) => item.kind === 'tool' && item.callId === 'edit-1')).toBe(false)
    })

    it('Pi edit completions reuse started args and group with following commands', () => {
      const events: AgentEvent[] = [
        {
          type: 'tool_call', subtype: 'started', runId: 'pi-run-1',
          callId: 'pi-edit-1', toolName: 'edit', toolLabel: 'Editing src/app.ts',
          args: {
            path: 'src/app.ts',
            edits: [{ oldText: 'old', newText: 'new' }],
          },
          tool: { kind: 'edit', protocol: 'native', isExploreLike: false },
        } as AgentToolCallEvent,
        {
          type: 'tool_call', subtype: 'completed', runId: 'pi-run-1',
          callId: 'pi-edit-1', toolName: 'edit', toolLabel: 'edit',
          result: {
            success: {
              content: [{ type: 'text', text: 'Successfully replaced 1 block(s) in src/app.ts.' }],
              details: {
                diff: '@@\n-old\n+new\n',
                firstChangedLine: 12,
              },
            },
          },
          tool: { kind: 'edit', protocol: 'native', isExploreLike: false },
        } as AgentToolCallEvent,
        {
          type: 'tool_call', subtype: 'started', runId: 'pi-run-1',
          callId: 'pi-bash-1', toolName: 'bash', toolLabel: 'Running pnpm test',
          args: { command: 'pnpm test' },
          tool: { kind: 'terminal', protocol: 'bash', isExploreLike: false, command: 'pnpm test' },
        } as AgentToolCallEvent,
        {
          type: 'tool_call', subtype: 'completed', runId: 'pi-run-1',
          callId: 'pi-bash-1', toolName: 'bash', toolLabel: 'bash',
          result: {
            success: {
              content: [{ type: 'text', text: 'ok' }],
              details: { exitCode: 0, stdout: 'ok', stderr: '' },
            },
          },
          tool: { kind: 'terminal', protocol: 'bash', isExploreLike: false },
        } as AgentToolCallEvent,
      ]

      const result = processWithPi(events)
      const exploreItems = result.items.filter(i => i.kind === 'interleaved-explore') as InterleavedExploreItem[]
      expect(exploreItems).toHaveLength(1)

      const batchedTools = exploreItems[0].items.filter((item) => item.kind === 'tool')
      expect(batchedTools.map((tool) => tool.callId)).toEqual(['pi-edit-1', 'pi-bash-1'])
      expect(batchedTools.map((tool) => tool.status)).toEqual(['completed', 'completed'])

      const editPayload = batchedTools[0].payload as {
        args?: Record<string, unknown>
        result?: { success?: { details?: { firstChangedLine?: number } } }
      }
      expect(editPayload.args).toEqual({
        path: 'src/app.ts',
        edits: [{ oldText: 'old', newText: 'new' }],
      })
      expect(editPayload.result?.success?.details?.firstChangedLine).toBe(12)
      expect(result.items.some((item) => item.kind === 'tool' && item.callId === 'pi-edit-1')).toBe(false)
    })

    it('cancelled tool calls preserve args and structured errors for inspection', () => {
      const events: AgentEvent[] = [
        {
          type: 'tool_call', subtype: 'started', runId: 'run-1',
          callId: 'browser-run', toolName: 'browser_run', toolLabel: 'Running browser harness',
          args: { code: 'return document.title' },
          tool: { kind: 'unknown', protocol: 'native', isExploreLike: false },
        } as AgentToolCallEvent,
        {
          type: 'tool_call', subtype: 'cancelled', runId: 'run-1',
          callId: 'browser-run', toolName: 'browser_run', toolLabel: 'Running browser harness',
          args: { code: 'return document.title' },
          result: { error: { message: 'No active tab' } },
          tool: { kind: 'unknown', protocol: 'native', isExploreLike: false },
        } as AgentToolCallEvent,
      ]

      const result = processWithCodex(events)
      const explore = result.items.find(i => i.kind === 'interleaved-explore') as InterleavedExploreItem
      const browserRun = explore.items.find((i) => i.kind === 'tool' && i.callId === 'browser-run')

      expect(browserRun).toMatchObject({
        kind: 'tool',
        status: 'cancelled',
        payload: {
          args: { code: 'return document.title' },
          result: { error: { message: 'No active tab' } },
        },
      })
    })

    it('permission prompt lifecycle tools are not absorbed into codex batches', () => {
      const events: AgentEvent[] = [
        {
          type: 'tool_call', subtype: 'pending', runId: 'run-1',
          callId: 'codex-permission-perm-1', toolName: 'CodexCommandExec', toolLabel: 'Run command',
          args: {},
          permissionRequest: {
            permissionId: 'perm-1',
            requestId: 'request-1',
            provider: 'codex',
            summary: 'Run command?',
            decisions: [{ id: 'allow_once', label: 'Yes' }],
          },
        } as AgentToolCallEvent,
        {
          type: 'tool_call', subtype: 'started', runId: 'run-1',
          callId: 'codex-permission-perm-1', toolName: 'CodexCommandExec', toolLabel: 'Run command',
          args: {},
        } as AgentToolCallEvent,
        {
          type: 'tool_call', subtype: 'completed', runId: 'run-1',
          callId: 'cmd-1', toolName: 'CodexCommandExec', toolLabel: 'Ran command',
          args: { command: 'touch /tmp/example' },
          result: { success: { command: 'touch /tmp/example', exitCode: 0 } },
        } as AgentToolCallEvent,
      ]

      const result = processWithCodex(events, { isStreaming: false })
      const explore = result.items.find(i => i.kind === 'interleaved-explore') as InterleavedExploreItem

      expect(explore).toBeDefined()
      expect(explore.items.map(item => item.kind === 'tool' ? item.callId : item.key)).toEqual(['cmd-1'])
    })

    it('substantive assistant text closes the batch', () => {
      const events: AgentEvent[] = [
        { type: 'thinking', subtype: 'started', runId: 'run-1', text: '' } as AgentThinkingEvent,
        { type: 'thinking', subtype: 'delta', runId: 'run-1', text: 'reasoning' } as AgentThinkingEvent,
        { type: 'assistant', runId: 'run-1', text: 'This is a long enough response text to close the batch', isFinal: false } as AgentAssistantEvent,
      ]

      const result = processWithOpencode(events)

      const explore = result.items.find(i => i.kind === 'interleaved-explore') as InterleavedExploreItem
      expect(explore).toBeDefined()
      expect(explore.isActive).toBe(false)
    })

    it('short/whitespace text does NOT close the batch', () => {
      const events: AgentEvent[] = [
        { type: 'thinking', subtype: 'started', runId: 'run-1', text: '' } as AgentThinkingEvent,
        { type: 'thinking', subtype: 'delta', runId: 'run-1', text: 'reasoning' } as AgentThinkingEvent,
        { type: 'assistant', runId: 'run-1', text: '\n\n', isFinal: false } as AgentAssistantEvent,
      ]

      const result = processWithOpencode(events)

      const explore = result.items.find(i => i.kind === 'interleaved-explore') as InterleavedExploreItem
      expect(explore).toBeDefined()
      expect(explore.isActive).toBe(true)
    })
  })

  describe('steering status boundaries', () => {
    it('splits the active assistant at a steering marker while preserving the live segment', () => {
      const events: AgentEvent[] = [
        {
          type: 'assistant',
          runId: 'run-1',
          text: 'Before the steering instruction.',
          modelCallId: 'assistant-message-1',
          isFinal: false,
        } as AgentAssistantEvent,
        {
          type: 'system',
          runId: 'run-1',
          level: 'info',
          message: 'Steered conversation',
          display: 'status',
        } as AgentSystemEvent,
        {
          type: 'assistant',
          runId: 'run-1',
          text: ' After the steering instruction.',
          modelCallId: 'assistant-message-1',
          isFinal: false,
        } as AgentAssistantEvent,
      ]

      const result = processWithCodex(events)
      const visible = result.items.filter((item) => item.kind === 'assistant' || item.kind === 'system')

      expect(visible.map((item) => item.kind)).toEqual(['assistant', 'system', 'assistant'])
      expect(visible[0]).toMatchObject({ kind: 'assistant', text: 'Before the steering instruction.', isFinal: true })
      expect(visible[1]).toMatchObject({ kind: 'system', message: 'Steered conversation', display: 'status' })
      expect((visible[2] as AssistantItem).text).toBe(' After the steering instruction.')
    })

    it('strips pre-steer text from final reused assistant messages after the marker', () => {
      const events: AgentEvent[] = [
        {
          type: 'assistant',
          runId: 'run-1',
          text: 'Before steer.',
          modelCallId: 'assistant-message-1',
          isFinal: false,
        } as AgentAssistantEvent,
        {
          type: 'system',
          runId: 'run-1',
          level: 'info',
          message: 'Steered conversation',
          display: 'status',
        } as AgentSystemEvent,
        {
          type: 'assistant',
          runId: 'run-1',
          text: 'Before steer. After steer.',
          modelCallId: 'assistant-message-1',
          isFinal: true,
        } as AgentAssistantEvent,
      ]

      const result = processWithCodex(events)
      const visible = result.items.filter((item) => item.kind === 'assistant' || item.kind === 'system')

      expect(visible.map((item) => item.kind)).toEqual(['assistant', 'system', 'assistant'])
      expect(visible[0]).toMatchObject({ kind: 'assistant', text: 'Before steer.', isFinal: true })
      expect(visible[1]).toMatchObject({ kind: 'system', message: 'Steered conversation', display: 'status' })
      expect((visible[2] as AssistantItem).text).toBe(' After steer.')
      expect((visible[2] as AssistantItem).isFinal).toBe(true)
    })

    it('does not strip post-steer text deltas that happen to share the pre-steer prefix', () => {
      const events: AgentEvent[] = [
        {
          type: 'assistant',
          runId: 'run-1',
          text: 'Sure',
          modelCallId: 'assistant-message-1',
          isFinal: false,
        } as AgentAssistantEvent,
        {
          type: 'system',
          runId: 'run-1',
          level: 'info',
          message: 'Steered conversation',
          display: 'status',
        } as AgentSystemEvent,
        {
          type: 'assistant',
          runId: 'run-1',
          text: 'Sure, I can do that.',
          modelCallId: 'assistant-message-1',
          isFinal: false,
          raw: { type: 'message_update', assistantMessageEvent: { type: 'text_delta' } },
        } as AgentAssistantEvent,
      ]

      const result = processWithCodex(events)
      const visible = result.items.filter((item) => item.kind === 'assistant' || item.kind === 'system')

      expect(visible.map((item) => item.kind)).toEqual(['assistant', 'system', 'assistant'])
      expect((visible[2] as AssistantItem).text).toBe('Sure, I can do that.')
    })

    it('splits active interleaved thinking batches around a steering marker', () => {
      const events: AgentEvent[] = [
        { type: 'thinking', subtype: 'started', runId: 'run-1', text: '' } as AgentThinkingEvent,
        { type: 'thinking', subtype: 'delta', runId: 'run-1', text: 'Before steer.' } as AgentThinkingEvent,
        {
          type: 'system',
          runId: 'run-1',
          level: 'info',
          message: 'Steered conversation',
          display: 'status',
        } as AgentSystemEvent,
        { type: 'thinking', subtype: 'delta', runId: 'run-1', text: 'After steer.' } as AgentThinkingEvent,
      ]

      const result = processWithCodex(events)
      const visible = result.items.filter((item) => item.kind === 'interleaved-explore' || item.kind === 'system')

      expect(visible.map((item) => item.kind)).toEqual(['interleaved-explore', 'system', 'interleaved-explore'])
      expect(visible[0]).toMatchObject({ kind: 'interleaved-explore', isActive: false })
      expect(visible[1]).toMatchObject({ kind: 'system', message: 'Steered conversation', display: 'status' })
      expect((visible[0] as InterleavedExploreItem).items[0]).toMatchObject({ text: 'Before steer.' })
      expect((visible[2] as InterleavedExploreItem).items[0]).toMatchObject({ text: 'After steer.' })
    })

    it('does not count idle time before a steer as previous work duration on reload', () => {
      const workStartedAt = 1_000
      const lastPreSteerWorkAt = 9_000
      const steerAt = 72_420_000
      const postSteerWorkAt = steerAt + 1_000
      const turnCompletedAt = steerAt + 31_000
      const events: AgentEvent[] = [
        { type: 'thinking', subtype: 'started', runId: 'run-1', text: '', timestampMs: workStartedAt } as AgentThinkingEvent,
        { type: 'thinking', subtype: 'delta', runId: 'run-1', text: 'Before steer.', timestampMs: lastPreSteerWorkAt } as AgentThinkingEvent,
        {
          type: 'system',
          runId: 'run-1',
          level: 'info',
          message: 'Steered conversation',
          display: 'status',
          timestampMs: steerAt,
        } as AgentSystemEvent,
        { type: 'thinking', subtype: 'delta', runId: 'run-1', text: 'After steer.', timestampMs: postSteerWorkAt } as AgentThinkingEvent,
        { type: 'result', runId: 'run-1', exitCode: 0, timestampMs: turnCompletedAt } as AgentResultEvent,
      ]

      const result = processWithCodex(events, { isStreaming: false })
      const workItems = result.items.filter((item) => item.kind === 'interleaved-explore') as InterleavedExploreItem[]

      expect(workItems).toHaveLength(2)
      expect(workItems[0].startedAtMs).toBe(workStartedAt)
      expect(workItems[0].completedAtMs).toBe(lastPreSteerWorkAt)
      expect((workItems[0].completedAtMs ?? 0) - (workItems[0].startedAtMs ?? 0)).toBe(8_000)
      expect(workItems[1].startedAtMs).toBe(postSteerWorkAt)
      expect(workItems[1].completedAtMs).toBe(turnCompletedAt)
    })
  })

  describe('error event rendering model', () => {
    it('preserves generic runtime error details for disclosure', () => {
      const events: AgentEvent[] = [
        {
          type: 'error',
          runId: 'run-1',
          message: 'Provider request failed.',
          details: {
            status: 401,
            code: 'invalid_token',
          },
          __adapter: 'pi',
        } as AgentErrorEvent,
      ]

      const result = processWithPi(events)
      const [error] = result.items.filter((item) => item.kind === 'error')

      expect(error).toMatchObject({
        kind: 'error',
        message: 'Provider request failed.',
        source: 'pi',
        details: {
          status: 401,
          code: 'invalid_token',
        },
      })
    })

    it('deduplicates consecutive identical runtime errors within a run', () => {
      const message = "Agent is already processing. Specify streamingBehavior ('steer' or 'followUp') to queue the message."
      const events: AgentEvent[] = [
        {
          type: 'error',
          runId: 'run-1',
          message,
          __adapter: 'pi',
        } as AgentErrorEvent,
        {
          type: 'error',
          runId: 'run-1',
          message,
          __adapter: 'pi',
        } as AgentErrorEvent,
      ]

      const result = processWithPi(events)
      const errors = result.items.filter((item) => item.kind === 'error')

      expect(errors).toHaveLength(1)
      expect(errors[0]).toMatchObject({
        kind: 'error',
        message,
        source: 'pi',
      })
    })
  })

  // ==========================================================================
  // 4. Key uniqueness and stability
  // ==========================================================================

  describe('key uniqueness and stability', () => {
    it('assistant item keys are globally unique across runs', () => {
      const events: AgentEvent[] = [
        { type: 'assistant', runId: 'run-1', text: 'Response from run one is long enough', isFinal: true } as AgentAssistantEvent,
        { type: 'assistant', runId: 'run-2', text: 'Response from run two is also long enough', isFinal: true } as AgentAssistantEvent,
      ]

      const result = processWithOpencode(events)

      const assistantKeys = result.items
        .filter(i => i.kind === 'assistant')
        .map(i => i.key)
      const uniqueKeys = new Set(assistantKeys)
      expect(uniqueKeys.size).toBe(assistantKeys.length)
    })

    it('batch keys include runId for uniqueness', () => {
      const events: AgentEvent[] = [
        { type: 'thinking', subtype: 'started', runId: 'run-alpha', text: '' } as AgentThinkingEvent,
        { type: 'thinking', subtype: 'delta', runId: 'run-alpha', text: 'thought' } as AgentThinkingEvent,
        { type: 'assistant', runId: 'run-alpha', text: 'Long enough response to close the batch properly', isFinal: true } as AgentAssistantEvent,
      ]

      const result = processWithOpencode(events)

      const exploreItems = result.items.filter(i => i.kind === 'interleaved-explore')
      expect(exploreItems.length).toBeGreaterThan(0)
      for (const item of exploreItems) {
        expect(item.key).toContain('run-alpha')
      }
    })
  })

  // ==========================================================================
  // 5. Edge cases
  // ==========================================================================

  describe('edge cases', () => {
    it('empty text does not create an assistant item', () => {
      const events: AgentEvent[] = [
        { type: 'assistant', runId: 'run-1', text: '', isFinal: false } as AgentAssistantEvent,
      ]

      const result = processWithOpencode(events)

      const assistantItems = result.items.filter(i => i.kind === 'assistant')
      expect(assistantItems).toHaveLength(0)
    })

    it('finalized assistant items get new keys on new segments', () => {
      const events: AgentEvent[] = [
        { type: 'assistant', runId: 'run-1', text: 'First text segment is long', modelCallId: 'call-1', isFinal: true } as AgentAssistantEvent,
        { type: 'assistant', runId: 'run-1', text: 'Second text segment is long', modelCallId: 'call-2', isFinal: false } as AgentAssistantEvent,
      ]

      const result = processWithOpencode(events)

      const assistantItems = result.items.filter(i => i.kind === 'assistant') as AssistantItem[]
      expect(assistantItems).toHaveLength(2)
      expect(assistantItems[0].key).not.toBe(assistantItems[1].key)
    })

    it('preserves structured MCP metadata on tool items', () => {
      const events: AgentEvent[] = [
        {
          type: 'tool_call',
          subtype: 'pending',
          runId: 'run-mcp',
          callId: 'mcp-call-1',
          toolName: 'CodexMcpTool',
          toolLabel: 'list_issues:github',
          args: { server: 'github', name: 'list_issues', owner: 'inspector' },
          tool: {
            kind: 'unknown',
            protocol: 'mcp',
            isExploreLike: true,
            mcp: { serverId: 'github', toolName: 'list_issues' },
          },
        } as AgentToolCallEvent,
      ]

      const result = processWithCodex(events)
      const explore = result.items.find(i => i.kind === 'interleaved-explore') as InterleavedExploreItem
      const tool = explore.items.find(i => i.kind === 'tool')

      expect(tool?.tool).toMatchObject({
        protocol: 'mcp',
        mcp: { serverId: 'github', toolName: 'list_issues' },
      })
      expect(tool?.status).toBe('pending')
    })
  })

  describe('background task rows', () => {
    function processWithClaudeCode(events: AgentEvent[]) {
      const processor = new IncrementalAgentProcessor()
      return processor.processEvents(events, { adapterId: 'claude-code', isStreaming: true })
    }

    it('anchors a running background row in creation order instead of floating it below later text', () => {
      const events: AgentEvent[] = [
        { type: 'assistant', runId: 'run-1', modelCallId: 'msg-1', text: 'Launching a background agent.', isFinal: true } as AgentAssistantEvent,
        {
          type: 'tool_call', subtype: 'started', runId: 'run-1', callId: 'agent-1',
          toolName: 'Agent', toolLabel: 'Running subagent: survey repo',
          tool: { kind: 'unknown', protocol: 'native', isExploreLike: false, background: true },
        } as AgentToolCallEvent,
        { type: 'assistant', runId: 'run-1', modelCallId: 'msg-2', text: 'The subagent is exploring now.', isFinal: true } as AgentAssistantEvent,
      ]

      const result = processWithClaudeCode(events)
      const kinds = result.items.map((item) => `${item.kind}${item.kind === 'tool' ? `:${item.toolName}` : ''}`)
      expect(kinds).toEqual(['assistant', 'tool:Agent', 'assistant'])
    })

    it('still floats ordinary in-progress tools to the end', () => {
      const events: AgentEvent[] = [
        { type: 'assistant', runId: 'run-1', modelCallId: 'msg-1', text: 'Reading the file now.', isFinal: true } as AgentAssistantEvent,
        {
          type: 'tool_call', subtype: 'started', runId: 'run-1', callId: 'agent-fg',
          toolName: 'Agent', toolLabel: 'Running subagent: quick job',
          tool: { kind: 'unknown', protocol: 'native', isExploreLike: false },
        } as AgentToolCallEvent,
        { type: 'assistant', runId: 'run-1', modelCallId: 'msg-2', text: 'More text after.', isFinal: true } as AgentAssistantEvent,
      ]

      const result = processWithClaudeCode(events)
      const last = result.items[result.items.length - 1]
      expect(last.kind).toBe('tool')
    })

    it('applies re-emitted labels only when the adapter vouches for them', () => {
      const events: AgentEvent[] = [
        {
          type: 'tool_call', subtype: 'started', runId: 'run-1', callId: 'agent-1',
          toolName: 'Agent', toolLabel: 'Running subagent: survey repo',
        } as AgentToolCallEvent,
        // Plain re-emit (no flag): label must not change.
        {
          type: 'tool_call', subtype: 'started', runId: 'run-1', callId: 'agent-1',
          toolName: 'Agent', toolLabel: 'Running tool',
        } as AgentToolCallEvent,
        // Authoritative completion relabel (background task settled).
        {
          type: 'tool_call', subtype: 'completed', runId: 'run-1', callId: 'agent-1',
          toolName: 'Agent', toolLabel: 'Ran subagent: survey repo', labelAuthoritative: true,
        } as AgentToolCallEvent,
      ]

      const result = processWithClaudeCode(events)
      const tool = result.items.find((item) => item.kind === 'tool')
      expect(tool).toMatchObject({ label: 'Ran subagent: survey repo', status: 'completed' })
    })

    it('stamps assistant timing so the work header ticks from the opening text', () => {
      const events: AgentEvent[] = [
        { type: 'assistant', runId: 'run-1', modelCallId: 'msg-1', text: 'Launching agents now.', isFinal: false, timestampMs: 5_000 } as AgentAssistantEvent,
      ]
      const result = processWithClaudeCode(events)
      const assistant = result.items.find((item) => item.kind === 'assistant')
      expect(assistant).toMatchObject({ startedAtMs: 5_000 })
    })

    it('stamps tool timing so work headers can tick for tool-only blocks', () => {
      const events: AgentEvent[] = [
        {
          type: 'tool_call', subtype: 'started', runId: 'run-1', callId: 'agent-1',
          toolName: 'Agent', toolLabel: 'Running subagent: survey repo', timestampMs: 1_000,
          tool: { kind: 'unknown', protocol: 'native', isExploreLike: false, background: true },
        } as AgentToolCallEvent,
        {
          type: 'tool_call', subtype: 'completed', runId: 'run-1', callId: 'agent-1',
          toolName: 'Agent', toolLabel: 'Finished in background: survey repo', timestampMs: 61_000,
        } as AgentToolCallEvent,
      ]

      const result = processWithClaudeCode(events)
      const tool = result.items.find((item) => item.kind === 'tool')
      expect(tool).toMatchObject({ startedAtMs: 1_000, completedAtMs: 61_000 })
    })
  })

  // ==========================================================================
  // Abandoned-run settlement (cancelled turn followed by a new turn)
  // ==========================================================================

  describe('abandoned-run settlement', () => {
    // A cancelled Codex turn can leave a tool stuck on a live status: the
    // renderer detaches from the stream immediately on abort while
    // `turn/interrupt` resolves asynchronously, so the run's terminal `result`
    // event is never applied. The next run's first event must settle it —
    // otherwise the in-progress float pushes the stale tool below the new
    // run's items and splits the run grouping (the "Working/Worked flashing
    // after cancel + resend" bug).

    function permissionGatedCommand(runId: string, callId: string): AgentEvent[] {
      return [
        {
          type: 'tool_call', subtype: 'pending', runId, callId,
          toolName: 'CodexCommandExec', toolLabel: 'Run `npm install`',
          permissionRequest: { permissionId: `${callId}-perm`, summary: 'Run `npm install`' },
          tool: { kind: 'terminal', protocol: 'bash', isExploreLike: false },
        } as AgentToolCallEvent,
        {
          type: 'tool_call', subtype: 'started', runId, callId,
          toolName: 'CodexCommandExec', toolLabel: 'Run `npm install`',
          args: { command: 'npm install' },
        } as AgentToolCallEvent,
      ]
    }

    it('cancels a stale in-progress tool from a previous run when a new run starts', () => {
      const processor = new IncrementalAgentProcessor()
      const events: AgentEvent[] = [
        // Turn 1: approval-gated command still running when the turn was cancelled.
        // Permission-lifecycle tools stay standalone (never absorbed into batches).
        ...permissionGatedCommand('run-1', 'cmd-1'),
        // Turn 2 begins — run-1 never received its `result` event.
        { type: 'thinking', subtype: 'started', runId: 'run-2', text: '' } as AgentThinkingEvent,
        { type: 'thinking', subtype: 'delta', runId: 'run-2', text: 'planning' } as AgentThinkingEvent,
        {
          type: 'tool_call', subtype: 'started', runId: 'run-2', callId: 'cmd-2',
          toolName: 'commandExecution', toolLabel: 'pwd', args: { command: 'pwd' },
        } as AgentToolCallEvent,
        {
          type: 'tool_call', subtype: 'completed', runId: 'run-2', callId: 'cmd-2',
          toolName: 'commandExecution', toolLabel: 'pwd', result: { success: { output: '/tmp' } },
        } as AgentToolCallEvent,
        { type: 'assistant', runId: 'run-2', modelCallId: 'msg-1', text: 'Interim update.', isFinal: false } as AgentAssistantEvent,
      ]

      const result = processor.processEvents(events, { adapterId: 'codex', isStreaming: true })
      const staleTool = result.items.find(
        (item) => item.kind === 'tool' && item.toolName === 'CodexCommandExec',
      )
      expect(staleTool).toMatchObject({ status: 'cancelled' })
      expect((staleTool as { completedAtMs?: number }).completedAtMs).toBeDefined()
      expect((staleTool as { permissionRequest?: unknown }).permissionRequest).toBeUndefined()

      // With the stale tool settled, nothing floats past run-2's items: the run
      // grouping stays contiguous and the streaming run keeps the last-run slot.
      expect(result.runs.map((run) => run.runId)).toEqual(['run-1', 'run-2'])
    })

    it('keeps the last-run anchor on the streaming run across command completions', () => {
      // Incremental version of the flashing repro: the last run entry must stay
      // run-2 at every step (running / completed+text / next command running).
      const processor = new IncrementalAgentProcessor()
      const step1: AgentEvent[] = [
        ...permissionGatedCommand('run-1', 'cmd-1'),
        { type: 'thinking', subtype: 'started', runId: 'run-2', text: '' } as AgentThinkingEvent,
        {
          type: 'tool_call', subtype: 'started', runId: 'run-2', callId: 'cmd-2',
          toolName: 'commandExecution', toolLabel: 'pwd', args: { command: 'pwd' },
        } as AgentToolCallEvent,
      ]
      const step2: AgentEvent[] = [
        ...step1,
        {
          type: 'tool_call', subtype: 'completed', runId: 'run-2', callId: 'cmd-2',
          toolName: 'commandExecution', toolLabel: 'pwd', result: { success: { output: '/tmp' } },
        } as AgentToolCallEvent,
        { type: 'assistant', runId: 'run-2', modelCallId: 'msg-1', text: 'Interim update.', isFinal: false } as AgentAssistantEvent,
      ]
      const step3: AgentEvent[] = [
        ...step2,
        {
          type: 'tool_call', subtype: 'started', runId: 'run-2', callId: 'cmd-3',
          toolName: 'commandExecution', toolLabel: 'git status', args: { command: 'git status' },
        } as AgentToolCallEvent,
      ]

      for (const events of [step1, step2, step3]) {
        const result = processor.processEvents(events, { adapterId: 'codex', isStreaming: true })
        expect(result.runs[result.runs.length - 1].runId).toBe('run-2')
      }
    })

    it('leaves background rows from previous runs running', () => {
      const processor = new IncrementalAgentProcessor()
      const events: AgentEvent[] = [
        {
          type: 'tool_call', subtype: 'started', runId: 'run-1', callId: 'agent-bg',
          toolName: 'Agent', toolLabel: 'Running subagent: survey repo',
          tool: { kind: 'unknown', protocol: 'native', isExploreLike: false, background: true },
        } as AgentToolCallEvent,
        { type: 'assistant', runId: 'run-2', modelCallId: 'msg-1', text: 'Next turn.', isFinal: false } as AgentAssistantEvent,
      ]

      const result = processor.processEvents(events, { adapterId: 'claude-code', isStreaming: true })
      const backgroundTool = result.items
        .flatMap((item) => (item.kind === 'interleaved-explore' ? item.items : [item]))
        .find((item) => item.kind === 'tool' && item.toolName === 'Agent')
      expect(backgroundTool).toMatchObject({ status: 'started' })
    })

    it('lets a late completion overwrite the settled status with the real result', () => {
      const processor = new IncrementalAgentProcessor()
      processor.processEvents([
        ...permissionGatedCommand('run-1', 'cmd-1'),
        { type: 'assistant', runId: 'run-2', modelCallId: 'msg-1', text: 'Next turn.', isFinal: false } as AgentAssistantEvent,
      ], { adapterId: 'codex', isStreaming: true })

      const result = processor.processEvents([
        ...permissionGatedCommand('run-1', 'cmd-1'),
        { type: 'assistant', runId: 'run-2', modelCallId: 'msg-1', text: 'Next turn.', isFinal: false } as AgentAssistantEvent,
        {
          type: 'tool_call', subtype: 'completed', runId: 'run-1', callId: 'cmd-1',
          toolName: 'CodexCommandExec', toolLabel: 'Run `npm install`', result: { success: { output: 'done' } },
        } as AgentToolCallEvent,
      ], { adapterId: 'codex', isStreaming: true })

      const tool = result.items.find(
        (item) => item.kind === 'tool' && item.toolName === 'CodexCommandExec',
      )
      expect(tool).toMatchObject({ status: 'completed' })
    })

    it('completes stale thinking from a previous run when a new run starts', () => {
      // Non-interleaved adapter: thinking renders as a standalone item whose
      // shimmer is driven by `isComplete` (interleaved adapters route thinking
      // into batches, which finalizeBatchesForPreviousRuns already settles).
      const processor = new IncrementalAgentProcessor()
      const events: AgentEvent[] = [
        { type: 'thinking', subtype: 'started', runId: 'run-1', text: '' } as AgentThinkingEvent,
        { type: 'thinking', subtype: 'delta', runId: 'run-1', text: 'half a thought' } as AgentThinkingEvent,
        { type: 'assistant', runId: 'run-2', modelCallId: 'msg-1', text: 'Next turn.', isFinal: false } as AgentAssistantEvent,
      ]

      const result = processor.processEvents(events, { adapterId: 'gemini', isStreaming: true })
      const staleThinking = result.items.find((item) => item.kind === 'thinking')
      expect(staleThinking).toMatchObject({ isComplete: true })
    })
  })

  describe('run keys', () => {
    it('derives run keys from the run id so earlier runs cannot re-key later ones', () => {
      const laterRun: AgentEvent[] = [
        { type: 'assistant', runId: 'claude-run-b', text: 'Second run text', isFinal: true } as AgentAssistantEvent,
      ]
      const earlierRun: AgentEvent[] = [
        { type: 'assistant', runId: 'claude-run-a', text: 'First run text', isFinal: true } as AgentAssistantEvent,
      ]

      const alone = processWithOpencode(laterRun)
      const withEarlierRun = processWithOpencode([...earlierRun, ...laterRun])

      const laterAlone = alone.runs.find((run) => run.runId === 'claude-run-b')
      const laterAfterInsert = withEarlierRun.runs.find((run) => run.runId === 'claude-run-b')
      expect(laterAlone?.key).toBe('agent-run-claude-run-b')
      expect(laterAfterInsert?.key).toBe(laterAlone?.key)
      expect(withEarlierRun.runs.find((run) => run.runId === 'claude-run-a')?.key).toBe('agent-run-claude-run-a')
    })

    it('keeps keys unique when the same run id is interrupted by another run', () => {
      const events: AgentEvent[] = [
        { type: 'assistant', runId: 'run-1', text: 'Part one', isFinal: true } as AgentAssistantEvent,
        { type: 'assistant', runId: 'run-2', text: 'Interruption', isFinal: true } as AgentAssistantEvent,
        { type: 'assistant', runId: 'run-1', text: 'Part two', isFinal: true } as AgentAssistantEvent,
      ]
      const result = processWithOpencode(events)
      const keys = result.runs.map((run) => run.key)
      expect(new Set(keys).size).toBe(keys.length)
      expect(result.runs.map((run) => run.runId)).toEqual(['run-1', 'run-2', 'run-1'])
    })
  })

  describe('incremental streaming cache patching', () => {
    it('preserves untouched historical run and item references while cloning mutated streaming items', () => {
      const processor = new IncrementalAgentProcessor()
      const events: AgentEvent[] = [
        {
          type: 'tool_call', subtype: 'started', runId: 'run-1', callId: 'read-1',
          toolName: 'Read', toolLabel: 'Read a.ts', args: { file_path: '/a.ts' }, timestampMs: 100,
        } as AgentToolCallEvent,
        {
          type: 'tool_call', subtype: 'completed', runId: 'run-1', callId: 'read-1',
          toolName: 'Read', toolLabel: 'Read a.ts', result: { ok: true }, timestampMs: 110,
        } as AgentToolCallEvent,
        {
          type: 'assistant', runId: 'run-1', modelCallId: 'msg-1', text: 'Done with turn 1.', isFinal: true, timestampMs: 120,
        } as AgentAssistantEvent,
        { type: 'result', runId: 'run-1', timestampMs: 130 },
        {
          type: 'thinking', subtype: 'started', runId: 'run-2', text: '', timestampMs: 200,
        } as AgentThinkingEvent,
        {
          type: 'thinking', subtype: 'delta', runId: 'run-2', text: 'Plan ', timestampMs: 210,
        } as AgentThinkingEvent,
      ]

      const first = processor.processEvents(events, { adapterId: 'codex', isStreaming: true })
      const historicalRun = first.runs[0]
      const historicalExplore = first.items[0]
      const historicalAssistant = first.items[1]
      const initialLiveExplore = first.items[2]

      // Streaming a thinking delta inside run-2's existing interleaved batch
      // should clone run-2 and its explore batch (plus items array) without cloning run-1.
      const withThinkingDelta: AgentEvent[] = [
        ...events,
        { type: 'thinking', subtype: 'delta', runId: 'run-2', text: 'more.', timestampMs: 220 } as AgentThinkingEvent,
      ]
      const second = processor.processEvents(withThinkingDelta, { adapterId: 'codex', isStreaming: true })
      expect(second.runs[0]).toBe(historicalRun)
      expect(second.items[0]).toBe(historicalExplore)
      expect(second.items[1]).toBe(historicalAssistant)
      expect(second.runs[1]).not.toBe(first.runs[1])
      expect(second.items[2]).not.toBe(initialLiveExplore)
      expect(second.items[2].kind).toBe('interleaved-explore')
      if (second.items[2].kind === 'interleaved-explore' && initialLiveExplore.kind === 'interleaved-explore') {
        expect(second.items[2].items).not.toBe(initialLiveExplore.items)
        expect(second.items[2].items[0]).toMatchObject({ kind: 'thinking-segment', text: 'Plan more.' })
      }

      // Start assistant text (structural change), then stream a text delta (O(1) patch path).
      const withAssistantStart: AgentEvent[] = [
        ...withThinkingDelta,
        { type: 'assistant', runId: 'run-2', modelCallId: 'msg-2', text: 'Hello', isFinal: false, timestampMs: 230 } as AgentAssistantEvent,
      ]
      const third = processor.processEvents(withAssistantStart, { adapterId: 'codex', isStreaming: true })
      const thirdHistoricalRun = third.runs[0]
      const thirdLiveAssistant = third.items[third.items.length - 1]

      const withAssistantDelta: AgentEvent[] = [
        ...withAssistantStart,
        { type: 'assistant', runId: 'run-2', modelCallId: 'msg-2', text: ' world', isFinal: false, timestampMs: 240 } as AgentAssistantEvent,
      ]
      const fourth = processor.processEvents(withAssistantDelta, { adapterId: 'codex', isStreaming: true })
      expect(fourth.runs[0]).toBe(thirdHistoricalRun)
      expect(fourth.runs[1]).not.toBe(third.runs[1])
      expect(fourth.items[fourth.items.length - 1]).not.toBe(thirdLiveAssistant)
      expect(fourth.items[fourth.items.length - 1]).toMatchObject({ kind: 'assistant', text: 'Hello world' })

      // Must match a fresh one-shot build identically.
      const replay = new IncrementalAgentProcessor().processEvents(withAssistantDelta, { adapterId: 'codex', isStreaming: true })
      expect(fourth.items).toEqual(replay.items)
      expect(fourth.runs).toEqual(replay.runs)
    })

    it('falls back to full rebuild when a commandless Bash tool is retroactively absorbed into a batch', () => {
      const processor = new IncrementalAgentProcessor()
      const step1: AgentEvent[] = [
        {
          type: 'tool_call', subtype: 'started', runId: 'run-1', callId: 'bash-1',
          toolName: 'Bash', toolLabel: 'Running command', args: {}, timestampMs: 100,
        } as AgentToolCallEvent,
      ]
      const first = processor.processEvents(step1, { interleavedToolGrouping: 'explore-and-edits', isStreaming: true })
      expect(first.items).toHaveLength(0)

      const step2: AgentEvent[] = [
        ...step1,
        {
          type: 'tool_call', subtype: 'started', runId: 'run-1', callId: 'bash-1',
          toolName: 'Bash', toolLabel: 'ls -la', args: { command: 'ls -la' }, timestampMs: 110,
        } as AgentToolCallEvent,
      ]
      const second = processor.processEvents(step2, { interleavedToolGrouping: 'explore-and-edits', isStreaming: true })
      const replay = new IncrementalAgentProcessor().processEvents(step2, { interleavedToolGrouping: 'explore-and-edits', isStreaming: true })
      expect(second.items).toEqual(replay.items)
      expect(second.items).toHaveLength(1)
      expect(second.items[0].kind).toBe('interleaved-explore')
    })

    it('falls back to full rebuild when a generic tool is renamed to a commandless Bash tool', () => {
      const processor = new IncrementalAgentProcessor()
      const step1: AgentEvent[] = [
        {
          type: 'tool_call', subtype: 'started', runId: 'run-1', callId: 'call-1',
          toolName: 'tool', toolLabel: 'Running tool', args: {}, timestampMs: 100,
        } as AgentToolCallEvent,
      ]
      const first = processor.processEvents(step1, { interleavedToolGrouping: 'explore-and-edits', isStreaming: true })
      expect(first.items).toHaveLength(1)
      expect(first.items[0]).toMatchObject({ kind: 'tool', callId: 'call-1', toolName: 'tool' })

      // Renaming the generic tool to a commandless Bash tool hides it in full rebuilds;
      // the incremental fast path must detect the hidden-state transition and match.
      const step2: AgentEvent[] = [
        ...step1,
        {
          type: 'tool_call', subtype: 'started', runId: 'run-1', callId: 'call-1',
          toolName: 'Bash', toolLabel: 'Running command', args: {}, timestampMs: 110,
        } as AgentToolCallEvent,
      ]
      const second = processor.processEvents(step2, { interleavedToolGrouping: 'explore-and-edits', isStreaming: true })
      const replay2 = new IncrementalAgentProcessor().processEvents(step2, { interleavedToolGrouping: 'explore-and-edits', isStreaming: true })
      expect(second.items).toEqual(replay2.items)
      expect(second.runs).toEqual(replay2.runs)
      expect(second.items).toHaveLength(0)

      // Once a non-explore command arrives, the tool becomes visible again.
      const step3: AgentEvent[] = [
        ...step2,
        {
          type: 'tool_call', subtype: 'started', runId: 'run-1', callId: 'call-1',
          toolName: 'Bash', toolLabel: 'Running pnpm test', args: { command: 'pnpm test' }, timestampMs: 120,
        } as AgentToolCallEvent,
      ]
      const third = processor.processEvents(step3, { interleavedToolGrouping: 'explore-and-edits', isStreaming: true })
      const replay3 = new IncrementalAgentProcessor().processEvents(step3, { interleavedToolGrouping: 'explore-and-edits', isStreaming: true })
      expect(third.items).toEqual(replay3.items)
      expect(third.runs).toEqual(replay3.runs)
      expect(third.items).toHaveLength(1)
      expect(third.items[0]).toMatchObject({ kind: 'tool', callId: 'call-1', toolName: 'Bash' })
    })

    it('does not prematurely finalize active batches when only grouping options change with no new events', () => {
      const processor = new IncrementalAgentProcessor()
      const events: AgentEvent[] = [
        { type: 'thinking', subtype: 'started', runId: 'run-1', text: '', timestampMs: 100 } as AgentThinkingEvent,
        { type: 'thinking', subtype: 'delta', runId: 'run-1', text: 'working', timestampMs: 110 } as AgentThinkingEvent,
      ]

      const streaming = processor.processEvents(events, {
        isStreaming: true,
        interleavedToolGroupingByRunId: { 'run-1': 'all' },
      })
      expect(streaming.items[0]).toMatchObject({ kind: 'interleaved-explore', isActive: true })

      // Simulates `turn.started` for run-2 updating grouping options without producing AgentEvents.
      const unchanged = processor.processEvents(events, {
        isStreaming: false,
        interleavedToolGroupingByRunId: { 'run-1': 'all', 'run-2': 'all' },
      })
      expect(unchanged.items[0]).toMatchObject({ kind: 'interleaved-explore', isActive: true })
    })

    it('picks up in-place mutations to a caller-reused interleavedToolGroupingByRunId record', () => {
      const processor = new IncrementalAgentProcessor()
      const modes: Record<string, 'all' | 'explore-and-edits' | 'off'> = { 'run-1': 'all' }
      const step1: AgentEvent[] = [
        {
          type: 'tool_call', subtype: 'started', runId: 'run-1', callId: 'cmd-1',
          toolName: 'Bash', toolLabel: 'pnpm test', args: { command: 'pnpm test' }, timestampMs: 100,
        } as AgentToolCallEvent,
      ]
      const first = processor.processEvents(step1, {
        isStreaming: true,
        interleavedToolGroupingByRunId: modes,
      })
      expect(first.items).toHaveLength(1)
      expect(first.items[0].kind).toBe('interleaved-explore')

      // Mutate the same record object in place before a new run starts.
      modes['run-2'] = 'explore-and-edits'
      const step2: AgentEvent[] = [
        ...step1,
        {
          type: 'tool_call', subtype: 'started', runId: 'run-2', callId: 'cmd-2',
          toolName: 'Bash', toolLabel: 'pnpm build', args: { command: 'pnpm build' }, timestampMs: 200,
        } as AgentToolCallEvent,
      ]
      const second = processor.processEvents(step2, {
        isStreaming: true,
        interleavedToolGroupingByRunId: modes,
      })
      const run2 = second.runs.find((run) => run.runId === 'run-2')
      expect(run2?.items).toHaveLength(1)
      expect(run2?.items[0]).toMatchObject({ kind: 'tool', callId: 'cmd-2', toolName: 'Bash' })
    })
  })
})
