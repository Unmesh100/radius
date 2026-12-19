import { describe, expect, it } from 'vitest'
import {
  agentEventToCanonicalRadiusEvents,
  createCanonicalRadiusAgentEvent,
  isCanonicalRadiusAgentEvent,
  projectCanonicalRadiusEventsToAgentEvents,
  RadiusAgentEventReducer,
  withTurnFilePatchSnapshot,
  radiusAgentEventObserverRegistry,
  type CanonicalRadiusAgentEvent,
} from '../index'
import type { AgentToolCallEvent } from '../agent/types'
import type { AgentEventItem, InterleavedExploreItem, ToolItem } from '../agent/output-types'
function findToolItem(items: AgentEventItem[], callId: string): ToolItem | undefined {
  for (const item of items) {
    if (item.kind === 'tool' && item.callId === callId) return item
    if (item.kind === 'thinking' && item.children) {
      const match = findToolItem(item.children, callId)
      if (match) return match
    }
    if (item.kind === 'explore') {
      const match = findToolItem(item.items, callId)
      if (match) return match
    }
    if (item.kind === 'interleaved-explore') {
      const match = item.items.find((child): child is ToolItem => child.kind === 'tool' && child.callId === callId)
      if (match) return match
    }
  }
  return undefined
}

function event(
  seq: number,
  kind: CanonicalRadiusAgentEvent['kind'],
  payload: Record<string, unknown> = {},
  createdAt = seq,
): CanonicalRadiusAgentEvent {
  return createCanonicalRadiusAgentEvent({
    conversationId: 'conversation-1',
    turnId: 'turn-1',
    seq,
    kind,
    source: 'pi',
    runId: 'run-1',
    payload,
    createdAt,
  })
}

describe('canonical Radius agent events', () => {
  it.each([
    ['permission.resolved', 'allow_once', 'completed', 'Approved MCP request'],
    ['permission.resolved', 'deny', 'cancelled', 'Skipped MCP request'],
    ['permission.cancelled', undefined, 'cancelled', 'Skipped MCP request'],
  ] as const)('settles MCP prompts on %s / %s without leaving an orphan running row', (kind, decision, status, label) => {
    const request = {
      permissionId: 'mcp-permission', requestId: 'request', provider: 'codex', summary: 'Run search_notes?',
      details: { mcp: { serverName: 'fixture', arguments: { query: 'synthetic' } } },
      decisions: [{ id: 'allow_once', label: 'Run' }, { id: 'deny', label: 'Skip' }],
    }
    const events = [
      event(1, 'permission.requested', {
        permissionId: request.permissionId, toolId: 'mcp-permission', toolName: 'CodexMcpApproval', request,
        tool: { kind: 'unknown', protocol: 'mcp', isExploreLike: false, mcp: { serverId: 'fixture', toolName: 'approval' } },
      }),
      // Turn teardown only includes the request and toolId; metadata must survive.
      event(2, kind, { permissionId: request.permissionId, toolId: 'mcp-permission', request, decision }),
    ]
    const state = new RadiusAgentEventReducer().apply(events)
    const item = findToolItem(state.agentItems, 'mcp-permission')
    expect(item).toMatchObject({ status, label, tool: { protocol: 'mcp' } })
    expect(item?.permissionRequest).toBeUndefined()
    const replay = new RadiusAgentEventReducer().apply(JSON.parse(JSON.stringify(events)))
    expect(findToolItem(replay.agentItems, 'mcp-permission')).toMatchObject({ status, label })
  })

  it.each(['completed', 'failed', 'cancelled'] as const)('clears an unanswered approval when a replayed turn is %s', (status) => {
    const toolId = 'unanswered-edit'
    const request = { permissionId: 'unanswered', requestId: 'request', provider: 'claude-code', summary: 'Edit the file?' }
    const reducer = new RadiusAgentEventReducer()
    const pending = reducer.apply([event(1, 'permission.requested', {
      permissionId: request.permissionId, toolId, toolName: 'Edit', request,
    })])
    expect(findToolItem(pending.agentItems, toolId)?.permissionRequest).toEqual(request)

    const ended = reducer.apply([{ ...event(2, 'turn.completed'), status }])
    const item = findToolItem(ended.agentItems, toolId)
    expect(item?.status).toBe('cancelled')
    expect(item?.permissionRequest).toBeUndefined()
  })

  it('keeps an approved Claude MCP call running until its real result arrives', () => {
    const toolId = 'claude-tool-use-1'
    const toolName = 'mcp__fixture__search_notes'
    const tool = { kind: 'unknown', protocol: 'mcp', isExploreLike: false, mcp: { serverId: 'fixture', toolName: 'search_notes' } }
    const request = {
      permissionId: 'claude-permission-1', requestId: 'request', provider: 'claude-code',
      summary: 'Allow the fixture MCP server to run search_notes?',
      details: { mcp: { serverName: 'fixture', arguments: { query: 'synthetic' } } },
      decisions: [{ id: 'allow_once', label: 'Allow once' }, { id: 'deny', label: 'Deny' }],
    }
    const events = [
      event(1, 'tool.started', { toolId, toolName, label: 'Search notes', tool }),
      event(2, 'permission.requested', { toolId, toolName, tool, request }),
      event(3, 'permission.resolved', { toolId, toolName, tool, request, decision: 'allow_once' }),
      // Claude may re-emit the start after permission; this cannot finish or rename the call.
      event(4, 'tool.started', { toolId, toolName, label: 'Search notes', tool }),
    ]
    const reducer = new RadiusAgentEventReducer()
    const approved = findToolItem(reducer.apply(events.slice(0, 3)).agentItems, toolId)
    expect(approved).toMatchObject({ status: 'started', toolName })
    expect(approved?.label).not.toBe('Approved MCP request')
    const running = findToolItem(reducer.apply(events.slice(3)).agentItems, toolId)
    expect(running).toMatchObject({ status: 'started', toolName, label: 'Search notes' })
    expect(running?.permissionRequest).toBeUndefined()
    const completed = event(5, 'tool.completed', {
      toolId, toolName, label: 'Search notes', tool,
      result: { content: [{ type: 'text', text: 'Found notes' }] },
    })
    expect(findToolItem(reducer.apply([completed]).agentItems, toolId)).toMatchObject({ status: 'completed', toolName, label: 'Search notes' })
    const replay = new RadiusAgentEventReducer().apply(JSON.parse(JSON.stringify([...events, completed])))
    expect(findToolItem(replay.agentItems, toolId)).toMatchObject({ status: 'completed', toolName, label: 'Search notes' })
  })

  it('validates required million-user-grade stream fields', () => {
    const value = event(1, 'turn.started')
    expect(isCanonicalRadiusAgentEvent(value)).toBe(true)
    expect(value).toMatchObject({
      protocol: 'radius.agent.event',
      eventId: 'turn-1:1',
      conversationId: 'conversation-1',
      turnId: 'turn-1',
      seq: 1,
      kind: 'turn.started',
      source: 'pi',
    })
    expect(isCanonicalRadiusAgentEvent({ ...value, seq: Number.NaN })).toBe(false)
  })

  it('projects canonical events through the compatibility layer', () => {
    const projected = projectCanonicalRadiusEventsToAgentEvents([
      event(1, 'reasoning.started'),
      event(2, 'reasoning.delta', { text: 'Inspecting.' }),
      event(3, 'message.delta', { itemId: 'assistant-1', text: 'Done' }),
      event(4, 'turn.completed', { exitCode: 0 }),
    ])

    expect(projected.map((item) => item.type)).toEqual(['thinking', 'thinking', 'assistant', 'result'])
    expect(projected.every((item) => item.__adapter === 'pi')).toBe(true)
  })

  it('preserves final-answer timing through projection and replay without ending the turn', () => {
    const events = [
      event(1, 'turn.started', {}, 1_000),
      event(2, 'message.completed', { itemId: 'commentary', text: 'Checking.', phase: 'commentary' }, 2_000),
      event(3, 'message.completed', { itemId: 'question', text: 'Which?', phase: 'final_answer', delivery: 'async' }, 3_000),
      event(4, 'message.delta', { itemId: 'answer', text: 'Done.', phase: 'final_answer', startedAtMs: 4_000 }, 4_050),
      event(5, 'message.completed', { itemId: 'answer', text: 'Done.', phase: 'final_answer', startedAtMs: 4_000 }, 5_000),
    ]
    const reducer = new RadiusAgentEventReducer()
    const state = reducer.apply(events)
    expect(state.terminalStatus).toBe('running')
    expect(state.agentItems.filter((item) => item.kind === 'assistant')).toMatchObject([
      { phase: 'commentary', isFinal: true },
      { phase: 'final_answer', delivery: 'async' },
      { phase: 'final_answer', startedAtMs: 4_000, isFinal: true, text: 'Done.' },
    ])
    const replay = new RadiusAgentEventReducer().apply(JSON.parse(JSON.stringify(events)))
    expect(replay.agentItems).toEqual(state.agentItems)
    const [projected] = projectCanonicalRadiusEventsToAgentEvents([events[3]])
    const [roundTrip] = agentEventToCanonicalRadiusEvents(projected, {
      conversationId: 'conversation-1', turnId: 'turn-1', nextSeq: () => 4,
    })
    expect(roundTrip.payload).toMatchObject({ phase: 'final_answer', startedAtMs: 4_000 })
    expect(reducer.apply([event(6, 'turn.completed', {}, 26_000)]).terminalStatus).toBe('completed')
  })

  it('preserves partial answers through projection and replay without completing the turn', () => {
    const partial = event(2, 'message.completed', {
      itemId: 'partial', text: 'The first result.', phase: 'partial_answer', startedAtMs: 2_000,
    }, 3_000)
    const reducer = new RadiusAgentEventReducer()
    const state = reducer.apply([event(1, 'turn.started', {}, 1_000), partial])
    expect(state.terminalStatus).toBe('running')
    expect(state.agentItems.filter((item) => item.kind === 'assistant')).toMatchObject([
      { text: 'The first result.', phase: 'partial_answer', isFinal: true, startedAtMs: 2_000 },
    ])
    const projected = projectCanonicalRadiusEventsToAgentEvents([partial])[0]
    const [replayed] = agentEventToCanonicalRadiusEvents(projected, {
      conversationId: 'conversation-1', turnId: 'turn-1', nextSeq: () => 3,
    })
    expect(replayed.payload).toMatchObject({ phase: 'partial_answer', text: 'The first result.' })
  })

  it('settles answered questions as completed question rows instead of terminal commands', () => {
    const request = {
      kind: 'question' as const,
      permissionId: 'permission-question-1',
      requestId: 'request-1',
      provider: 'codex' as const,
      summary: 'Choose the product direction',
      decisions: [{ id: 'allow_once' as const, label: 'Submit answers' }],
      questions: [
        { question: 'Which layout?', answerKey: 'layout', options: [] },
        { question: 'Which audience?', answerKey: 'audience', options: [] },
      ],
    }
    const questionTool = { kind: 'question' as const, protocol: 'native' as const, isExploreLike: false }
    const events = [
      event(1, 'permission.requested', {
        permissionId: request.permissionId,
        toolId: 'question-tool-1',
        toolName: 'CodexRequestUserInput',
        request,
        tool: questionTool,
      }),
      event(2, 'permission.resolved', {
        permissionId: request.permissionId,
        toolId: 'question-tool-1',
        toolName: 'CodexRequestUserInput',
        decision: 'allow_once',
        request,
        tool: questionTool,
        answers: { layout: 'Editorial', audience: 'Teams' },
      }),
    ]

    const projected = projectCanonicalRadiusEventsToAgentEvents(events) as AgentToolCallEvent[]
    expect(projected).toMatchObject([
      {
        type: 'tool_call',
        subtype: 'pending',
        callId: 'question-tool-1',
        tool: { kind: 'question', protocol: 'native' },
      },
      {
        type: 'tool_call',
        subtype: 'completed',
        callId: 'question-tool-1',
        toolLabel: 'Asked 2 questions',
        labelAuthoritative: true,
        tool: { kind: 'question', protocol: 'native' },
      },
    ])

    const state = new RadiusAgentEventReducer().apply(events)
    const item = state.agentItems.find((candidate): candidate is ToolItem => candidate.kind === 'tool')
    expect(item).toMatchObject({
      callId: 'question-tool-1',
      label: 'Asked 2 questions',
      status: 'completed',
      tool: { kind: 'question', protocol: 'native' },
    })
    expect(item?.permissionRequest).toBeUndefined()
    expect(item?.questionResponse).toEqual({ questions: request.questions, answers: { layout: 'Editorial', audience: 'Teams' } })
    // Replaying persisted events reconstructs the same answer history.
    const replay = new RadiusAgentEventReducer().apply(JSON.parse(JSON.stringify(events)))
    expect(findToolItem(replay.agentItems, 'question-tool-1')?.questionResponse).toEqual(item?.questionResponse)
  })

  it('preserves project identity through canonical tool projection and reduction', () => {
    const toolCompleted = event(1, 'tool.completed', {
      projectPath: '/tmp/work',
      toolId: 'tool-1',
      toolName: 'CodexApplyPatch',
      label: 'Applying patch',
      args: { path: '/tmp/work/test.md' },
      result: { success: { path: '/tmp/work/test.md', linesAdded: 1, linesRemoved: 0 } },
      tool: { kind: 'edit', protocol: 'native', isExploreLike: false },
    })

    const [projected] = projectCanonicalRadiusEventsToAgentEvents([toolCompleted])
    expect(projected).toMatchObject({ type: 'tool_call', projectPath: '/tmp/work' })

    const reducer = new RadiusAgentEventReducer()
    const state = reducer.apply([toolCompleted])
    const toolItem = state.agentItems.flatMap<AgentEventItem>((item) => (
      item.kind === 'explore' || item.kind === 'interleaved-explore' ? item.items : [item]
    )).find((item): item is ToolItem => item.kind === 'tool')
    expect(toolItem?.payload).toMatchObject({ projectPath: '/tmp/work' })
  })

  it('preserves project identity through canonical file-patch snapshots', () => {
    const projectPath = '/Users/test/Documents/Radius/example-project'
    const filePatch = event(1, 'file.patch.updated', {
      projectPath,
      toolId: 'edit-1',
      toolName: 'CodexApplyPatch',
      snapshotScope: 'item',
      snapshotPaths: ['Documents/Radius/example-project/test.md'],
      file: {
        path: 'Documents/Radius/example-project/test.md',
        kind: 'add',
        linesAdded: 3,
        linesRemoved: 0,
      },
    })

    const [projected] = projectCanonicalRadiusEventsToAgentEvents([filePatch])
    expect(projected).toMatchObject({ type: 'tool_call', projectPath })

    const state = new RadiusAgentEventReducer().apply([filePatch], { isStreaming: true })
    const toolItem = findToolItem(state.agentItems, 'edit-1')
    expect(toolItem?.payload).toMatchObject({ projectPath })
  })

  it('preserves native plan proposals through canonical projection, reduction, and round-trip', () => {
    const planProposal = {
      proposalId: 'plan-1',
      requestId: 'request-1',
      provider: 'codex-bridge',
      interaction: 'after-turn' as const,
      state: 'awaiting-response' as const,
      actions: [
        { id: 'implement', label: 'Implement', intent: 'accept' as const, primary: true },
      ],
    }
    const planCompleted = event(1, 'tool.completed', {
      toolId: 'plan-1',
      toolName: 'CodexPlan',
      label: 'Plan',
      args: { markdown: '# Plan' },
      result: { success: { markdown: '# Plan' } },
      tool: { kind: 'plan', protocol: 'native', isExploreLike: false },
      planProposal,
    })

    const [projected] = projectCanonicalRadiusEventsToAgentEvents([planCompleted])
    expect(projected).toMatchObject({ type: 'tool_call', planProposal })

    const reducer = new RadiusAgentEventReducer()
    const state = reducer.apply([planCompleted])
    const toolItem = state.agentItems.flatMap<AgentEventItem>((item) => (
      item.kind === 'explore' || item.kind === 'interleaved-explore' ? item.items : [item]
    )).find((item): item is ToolItem => item.kind === 'tool')
    expect(toolItem?.planProposal).toEqual(planProposal)

    const [roundTripped] = agentEventToCanonicalRadiusEvents(projected, {
      conversationId: 'conversation-1',
      turnId: 'turn-1',
      nextSeq: () => 2,
    })
    expect(roundTripped.payload.planProposal).toEqual(planProposal)
  })

  it('keeps an explicit modify kind authoritative over streamed after-content', () => {
    const [projected] = projectCanonicalRadiusEventsToAgentEvents([
      event(1, 'file.patch.updated', {
        toolId: 'edit-1',
        toolName: 'CodexApplyPatch',
        snapshotScope: 'item',
        file: {
          path: '/tmp/index.html',
          kind: 'modify',
          afterFullFileContent: '<main>replacement</main>',
          linesAdded: 1,
          linesRemoved: 1,
        },
      }),
    ]) as AgentToolCallEvent[]

    expect(projected.result).toMatchObject({
      success: {
        kind: 'modify',
        newFile: false,
        files: [{ kind: 'modify', newFile: false }],
      },
    })
  })

  it('lets an explicit new-file signal override a legacy generic modify kind', () => {
    const [projected] = projectCanonicalRadiusEventsToAgentEvents([
      event(1, 'file.patch.updated', {
        toolId: 'edit-1',
        toolName: 'CodexApplyPatch',
        snapshotScope: 'item',
        file: {
          path: '/tmp/new.md',
          kind: 'modify',
          newFile: true,
          afterFullFileContent: '# New\n',
          linesAdded: 1,
          linesRemoved: 0,
        },
      }),
    ]) as AgentToolCallEvent[]

    expect(projected.result).toMatchObject({
      success: {
        kind: 'add',
        newFile: true,
        files: [{ kind: 'add', newFile: true }],
      },
    })
  })

  it('preserves generic error disclosure details through canonical projection', () => {
    const [projected] = projectCanonicalRadiusEventsToAgentEvents([
      event(1, 'turn.error', {
        message: 'Provider request failed.',
        details: {
          status: 401,
          code: 'invalid_token',
        },
      }),
    ])

    expect(projected).toMatchObject({
      type: 'error',
      message: 'Provider request failed.',
      details: {
        status: 401,
        code: 'invalid_token',
      },
    })

    const [canonical] = agentEventToCanonicalRadiusEvents(projected, {
      conversationId: 'conversation-1',
      turnId: 'turn-1',
      nextSeq: () => 1,
    })

    expect(canonical).toMatchObject({
      kind: 'turn.error',
      payload: {
        message: 'Provider request failed.',
        details: {
          status: 401,
          code: 'invalid_token',
        },
      },
    })
  })

  it('preserves transcript status display metadata on system notices', () => {
    const [projected] = projectCanonicalRadiusEventsToAgentEvents([
      event(1, 'system.notice', {
        level: 'info',
        message: 'You stopped after 9s',
        display: 'status',
        presentation: 'stopped',
      }),
    ])

    expect(projected).toMatchObject({
      type: 'system',
      level: 'info',
      message: 'You stopped after 9s',
      display: 'status',
      presentation: 'stopped',
    })

    const reducer = new RadiusAgentEventReducer()
    const state = reducer.apply([
      event(1, 'system.notice', {
        level: 'info',
        message: 'You stopped after 9s',
        display: 'status',
        presentation: 'stopped',
      }),
    ])

    expect(state.agentRuns[0]?.items[0]).toMatchObject({
      kind: 'system',
      message: 'You stopped after 9s',
      display: 'status',
      presentation: 'stopped',
    })
  })

  it('preserves provider backoff status metadata on system notices', () => {
    const details = {
      reason: 'rate_limit',
      key: 'openai/gpt-5.5',
      attempt: 1,
      maxRetries: 10,
      delayMs: 3368,
      pausedMs: 3368,
    }
    const [projected] = projectCanonicalRadiusEventsToAgentEvents([
      event(1, 'system.notice', {
        level: 'info',
        message: 'Waiting for model capacity; retrying in 3.4s (attempt 1/10).',
        display: 'status',
        presentation: 'provider-backoff',
        details,
      }),
    ])

    expect(projected).toMatchObject({
      type: 'system',
      level: 'info',
      message: 'Waiting for model capacity; retrying in 3.4s (attempt 1/10).',
      display: 'status',
      presentation: 'provider-backoff',
      details,
    })
  })

  it('preserves reconnecting status metadata on system notices', () => {
    const details = { attempt: 1, maxAttempts: 5 }
    const [projected] = projectCanonicalRadiusEventsToAgentEvents([
      event(1, 'system.notice', {
        level: 'info',
        message: 'Reconnecting... 1/5',
        display: 'status',
        presentation: 'reconnecting',
        details,
      }),
    ])

    expect(projected).toMatchObject({
      type: 'system',
      level: 'info',
      message: 'Reconnecting... 1/5',
      display: 'status',
      presentation: 'reconnecting',
      details,
    })
  })

  it('splits active assistant text around steering status events in canonical runs', () => {
    const reducer = new RadiusAgentEventReducer()
    const state = reducer.apply([
      event(1, 'turn.started'),
      event(2, 'message.delta', { itemId: 'assistant-1', text: 'Before steer.' }),
      event(3, 'system.notice', {
        level: 'info',
        message: 'Steered conversation',
        display: 'status',
        presentation: 'steering',
      }),
      event(4, 'message.delta', { itemId: 'assistant-1', text: ' After steer.' }),
      event(5, 'message.completed', { itemId: 'assistant-1', text: 'Before steer. After steer.' }),
    ], { isStreaming: true })

    expect(state.agentRuns[0]?.items.map((item) => item.kind)).toEqual(['assistant', 'system', 'assistant'])
    expect(state.agentRuns[0]?.items[0]).toMatchObject({ kind: 'assistant', text: 'Before steer.', isFinal: true })
    expect(state.agentRuns[0]?.items[1]).toMatchObject({
      kind: 'system',
      message: 'Steered conversation',
      presentation: 'steering',
    })
    expect(state.agentRuns[0]?.items[2]).toMatchObject({ kind: 'assistant', text: ' After steer.', isFinal: true })
  })

  it('splits canonical Pi work batches around steering status events', () => {
    const reducer = new RadiusAgentEventReducer()
    const state = reducer.apply([
      event(1, 'turn.started'),
      event(2, 'reasoning.started'),
      event(3, 'reasoning.delta', { text: 'Before steer.' }),
      event(4, 'system.notice', {
        level: 'info',
        message: 'Steered conversation',
        display: 'status',
        presentation: 'steering',
      }),
      event(5, 'reasoning.delta', { text: 'After steer.' }),
    ], { isStreaming: true })

    const visible = state.agentRuns[0]?.items.filter((item) => item.kind === 'interleaved-explore' || item.kind === 'system') ?? []

    expect(visible.map((item) => item.kind)).toEqual(['interleaved-explore', 'system', 'interleaved-explore'])
    expect(visible[0]).toMatchObject({ kind: 'interleaved-explore', isActive: false })
    expect(visible[1]).toMatchObject({
      kind: 'system',
      message: 'Steered conversation',
      display: 'status',
      presentation: 'steering',
    })
    expect((visible[0] as InterleavedExploreItem).items[0]).toMatchObject({ text: 'Before steer.' })
    expect((visible[2] as InterleavedExploreItem).items[0]).toMatchObject({ text: 'After steer.' })
  })

  it('hydrates steered Pi work without stretching the pre-steer duration across idle gaps', () => {
    const reducer = new RadiusAgentEventReducer()
    const workStartedAt = 1_000
    const lastPreSteerWorkAt = 9_000
    const steerAt = 72_420_000
    const postSteerWorkAt = steerAt + 1_000
    const turnCompletedAt = steerAt + 31_000

    const state = reducer.apply([
      event(1, 'turn.started', {}, workStartedAt),
      event(2, 'reasoning.started', {}, workStartedAt),
      event(3, 'reasoning.delta', { text: 'Before steer.' }, lastPreSteerWorkAt),
      event(4, 'system.notice', {
        level: 'info',
        message: 'Steered conversation',
        display: 'status',
        presentation: 'steering',
      }, steerAt),
      event(5, 'reasoning.delta', { text: 'After steer.' }, postSteerWorkAt),
      event(6, 'turn.completed', { exitCode: 0 }, turnCompletedAt),
    ], { isStreaming: false })

    const workItems = state.agentRuns[0]?.items.filter((item) => item.kind === 'interleaved-explore') as InterleavedExploreItem[]

    expect(workItems).toHaveLength(2)
    expect(workItems[0].startedAtMs).toBe(workStartedAt)
    expect(workItems[0].completedAtMs).toBe(lastPreSteerWorkAt)
    expect((workItems[0].completedAtMs ?? 0) - (workItems[0].startedAtMs ?? 0)).toBe(8_000)
    expect(workItems[1].startedAtMs).toBe(postSteerWorkAt)
    expect(workItems[1].completedAtMs).toBe(turnCompletedAt)
  })

  it('migrates legacy AgentEvents to canonical events with monotonic seq', () => {
    let seq = 0
    const canonical = agentEventToCanonicalRadiusEvents({
      type: 'tool_call',
      subtype: 'streaming',
      runId: 'run-1',
      callId: 'tool-1',
      toolName: 'bash',
      toolLabel: 'Running command',
      streamingOutput: 'stdout',
      tool: { kind: 'terminal', protocol: 'bash', isExploreLike: false },
      __adapter: 'pi',
    }, {
      conversationId: 'conversation-1',
      turnId: 'turn-1',
      nextSeq: () => ++seq,
    })

    expect(canonical).toHaveLength(1)
    expect(canonical[0]).toMatchObject({
      seq: 1,
      kind: 'tool.output.delta',
      parentId: 'tool-1',
      payload: {
        toolId: 'tool-1',
        text: 'stdout',
      },
    })
  })

  it('emits first-class file patch events from completed Pi edit tools', () => {
    let seq = 0
    const canonical = agentEventToCanonicalRadiusEvents({
      type: 'tool_call',
      subtype: 'completed',
      runId: 'run-1',
      callId: 'tool-1',
      toolName: 'CodexApplyPatch',
      toolLabel: 'Applying patch',
      result: {
        success: {
          files: [
            {
              path: 'src/app.ts',
              kind: 'modified',
              additions: 1,
              deletions: 1,
              patch: [
                'diff --git a/src/app.ts b/src/app.ts',
                '--- a/src/app.ts',
                '+++ b/src/app.ts',
                '@@ -1 +1 @@',
                '-old',
                '+new',
              ].join('\n'),
            },
            {
              path: '/src/removed.ts',
              beforeFullFileContent: 'gone\n',
            },
            {
              path: 'src/new.ts',
              beforeFullFileContent: '',
              afterFullFileContent: 'created\n',
            },
          ],
        },
      },
    } as AgentToolCallEvent, {
      conversationId: 'conversation-1',
      turnId: 'turn-1',
      nextSeq: () => ++seq,
    })

    expect(canonical.map((event) => event.kind)).toEqual([
      'tool.completed',
      'file.patch.updated',
      'file.patch.updated',
      'file.patch.updated',
    ])
    expect(canonical[1]).toMatchObject({
      seq: 2,
      parentId: 'tool-1',
      payload: {
        toolId: 'tool-1',
        toolName: 'CodexApplyPatch',
        file: {
          path: 'src/app.ts',
          kind: 'modify',
          linesAdded: 1,
          linesRemoved: 1,
        },
      },
    })
    expect(canonical[2]?.payload.file).toMatchObject({
      path: 'src/removed.ts',
      kind: 'delete',
      linesRemoved: 1,
      patch: expect.stringContaining('deleted file mode 100644'),
    })
    expect(canonical[3]?.payload.file).toMatchObject({
      path: 'src/new.ts',
      kind: 'add',
      linesAdded: 1,
      patch: expect.stringContaining('new file mode 100644'),
    })
  })

  it('preserves Pi edit patch metadata from result details and args', () => {
    let seq = 0
    const displayDiff = [
      '  19 const color = "purple"',
      '- 20 const className = "purple"',
      '+ 20 const className = "orange"',
    ].join('\n')
    const patch = [
      'diff --git a/src/button.tsx b/src/button.tsx',
      '--- a/src/button.tsx',
      '+++ b/src/button.tsx',
      '@@ -19,3 +19,3 @@',
      ' const color = "purple"',
      '-const className = "purple"',
      '+const className = "orange"',
    ].join('\n')
    const canonical = agentEventToCanonicalRadiusEvents({
      type: 'tool_call',
      subtype: 'completed',
      runId: 'run-1',
      callId: 'tool-1',
      toolName: 'edit',
      toolLabel: 'Editing src/button.tsx',
      args: {
        path: 'src/button.tsx',
        edits: [{ oldText: 'purple', newText: 'orange' }],
      },
      result: {
        success: {
          content: [{ type: 'text', text: 'Successfully replaced 1 block(s) in src/button.tsx.' }],
          details: {
            diff: displayDiff,
            patch,
            firstChangedLine: 20,
          },
        },
      },
      tool: { kind: 'edit', protocol: 'native', isExploreLike: false },
    } as AgentToolCallEvent, {
      conversationId: 'conversation-1',
      turnId: 'turn-1',
      nextSeq: () => ++seq,
    })

    expect(canonical.map((event) => event.kind)).toEqual(['tool.completed', 'file.patch.updated'])
    expect(canonical[1]?.payload.file).toMatchObject({
      path: 'src/button.tsx',
      kind: 'modify',
      patch,
      displayDiff,
      firstChangedLine: 20,
      linesAdded: 1,
      linesRemoved: 1,
    })
  })

  it('infers Pi edit file paths from patch metadata when tool args are absent', () => {
    let seq = 0
    const patch = [
      '--- src/renderer/features/agents/components/agent-send-button.tsx',
      '+++ src/renderer/features/agents/components/agent-send-button.tsx',
      '@@ -219,2 +219,2 @@',
      '-  // Mode-specific styling (agent=purple, plan=orange)',
      '+  // Mode-specific styling (agent=blue, plan=orange)',
    ].join('\n')
    const canonical = agentEventToCanonicalRadiusEvents({
      type: 'tool_call',
      subtype: 'completed',
      runId: 'run-1',
      callId: 'tool-1',
      toolName: 'edit',
      toolLabel: 'edit',
      result: {
        success: {
          content: [{
            type: 'text',
            text: 'Successfully replaced 1 block(s) in src/renderer/features/agents/components/agent-send-button.tsx.',
          }],
          details: {
            diff: '-219 old\n+219 new',
            patch,
            firstChangedLine: 219,
          },
        },
      },
      tool: { kind: 'edit', protocol: 'native', isExploreLike: false },
    } as AgentToolCallEvent, {
      conversationId: 'conversation-1',
      turnId: 'turn-1',
      nextSeq: () => ++seq,
    })

    expect(canonical.map((event) => event.kind)).toEqual(['tool.completed', 'file.patch.updated'])
    expect(canonical[1]?.payload.file).toMatchObject({
      path: 'src/renderer/features/agents/components/agent-send-button.tsx',
      kind: 'modify',
      patch,
      displayDiff: '-219 old\n+219 new',
      firstChangedLine: 219,
      linesAdded: 1,
      linesRemoved: 1,
    })
  })

  it('converts Pi line-numbered display diffs to unified patches when patch metadata is absent', () => {
    let seq = 0
    const displayDiff = [
      '-20   const className = "purple"',
      '+20   const className = "orange"',
    ].join('\n')
    const canonical = agentEventToCanonicalRadiusEvents({
      type: 'tool_call',
      subtype: 'completed',
      runId: 'run-1',
      callId: 'tool-1',
      toolName: 'edit',
      toolLabel: 'Editing src/button.tsx',
      args: {
        path: 'src/button.tsx',
      },
      result: {
        success: {
          content: [{ type: 'text', text: 'Successfully replaced 1 block(s) in src/button.tsx.' }],
          details: {
            diff: displayDiff,
            firstChangedLine: 20,
          },
        },
      },
      tool: { kind: 'edit', protocol: 'native', isExploreLike: false },
    } as AgentToolCallEvent, {
      conversationId: 'conversation-1',
      turnId: 'turn-1',
      nextSeq: () => ++seq,
    })

    expect(canonical.map((event) => event.kind)).toEqual(['tool.completed', 'file.patch.updated'])
    expect(canonical[1]?.payload.file).toMatchObject({
      path: 'src/button.tsx',
      kind: 'modify',
      displayDiff,
      firstChangedLine: 20,
      linesAdded: 1,
      linesRemoved: 1,
    })
    const patch = canonical[1]?.payload.file && typeof canonical[1].payload.file === 'object'
      ? (canonical[1].payload.file as { patch?: unknown }).patch
      : null
    const patchText = typeof patch === 'string' ? patch : ''
    expect(patchText).toContain('@@ -20,1 +20,1 @@')
    expect(patchText).toContain('-  const className = "purple"')
    expect(patchText).toContain('+  const className = "orange"')
    expect(patchText).not.toContain('-20   const className')
    expect(patchText).not.toContain('+20   const className')
  })

  it('reduces out-of-order and duplicate events deterministically', () => {
    const reducer = new RadiusAgentEventReducer()
    const state = reducer.apply([
      event(3, 'message.delta', { itemId: 'assistant-1', text: ' there' }),
      event(1, 'turn.started'),
      event(2, 'message.delta', { itemId: 'assistant-1', text: 'Hi' }),
      event(2, 'message.delta', { itemId: 'assistant-1', text: 'Hi' }),
      event(4, 'turn.completed', { exitCode: 0 }),
    ])

    expect(state.lastSeq).toBe(4)
    expect(state.events.map((item) => item.seq)).toEqual([1, 2, 3, 4])
    expect(state.assistantText).toBe('Hi there')
    expect(state.agentEvents.map((item) => item.type)).toEqual(['assistant', 'assistant', 'result'])
    expect(state.agentRuns).toHaveLength(1)
    expect(state.terminalStatus).toBe('completed')
  })

  it('uses completed message text as the canonical assistant segment without duplicating deltas', () => {
    const reducer = new RadiusAgentEventReducer()
    const state = reducer.apply([
      event(1, 'turn.started'),
      event(2, 'message.delta', { itemId: 'assistant-1', text: 'Hel' }),
      event(3, 'message.delta', { itemId: 'assistant-1', text: 'lo' }),
      event(4, 'message.completed', { itemId: 'assistant-1', text: 'Hello' }),
    ])

    expect(state.assistantText).toBe('Hello')
  })

  it('reports running status for the latest turn even when an earlier turn is completed', () => {
    const reducer = new RadiusAgentEventReducer()
    const state = reducer.apply([
      event(1, 'turn.started'),
      event(2, 'turn.completed', { exitCode: 0 }),
      {
        ...event(1, 'turn.started'),
        turnId: 'turn-2',
        eventId: 'turn-2:1',
        createdAt: 3,
      },
    ])

    expect(state.turnId).toBe('turn-2')
    expect(state.lastSeq).toBe(1)
    expect(state.terminalStatus).toBe('running')
  })

  it('derives first-class reducer state for tools, permissions, context, and files', () => {
    const reducer = new RadiusAgentEventReducer()
    const state = reducer.apply([
      event(1, 'turn.started'),
      event(2, 'tool.started', {
        toolId: 'tool-1',
        toolName: 'bash',
        label: 'Running command',
        args: { command: 'npm test' },
      }),
      event(3, 'tool.output.delta', {
        toolId: 'tool-1',
        toolName: 'bash',
        text: 'ok',
      }),
      event(4, 'permission.requested', {
        permissionId: 'permission-1',
        toolId: 'tool-1',
        request: { summary: 'Run command' },
      }),
      event(5, 'permission.resolved', {
        permissionId: 'permission-1',
        toolId: 'tool-1',
        decision: 'allow_once',
      }),
      event(6, 'context.updated', {
        usedTokens: 182_000,
        maxTokens: 258_000,
        inputTokens: 120,
      }),
      event(7, 'file.patch.updated', {
        toolId: 'tool-1',
        file: {
          path: 'src/app.ts',
          kind: 'modify',
          linesAdded: 9,
          linesRemoved: 2,
        },
      }),
    ])

    expect(state.tools).toMatchObject([
      {
        toolId: 'tool-1',
        name: 'bash',
        label: 'Running command',
        status: 'running',
        output: 'ok',
      },
    ])
    expect(state.permissions).toMatchObject([
      {
        permissionId: 'permission-1',
        toolId: 'tool-1',
        status: 'completed',
        decision: 'allow_once',
      },
    ])
    expect(state.pendingPermissionIds).toEqual([])
    expect(state.contextState).toMatchObject({
      tokensUsed: 182_000,
      tokenLimit: 258_000,
      inputTokens: 120,
    })
    expect(state.fileChanges).toMatchObject([
      {
        path: 'src/app.ts',
        kind: 'modify',
        linesAdded: 9,
        linesRemoved: 2,
      },
    ])
    expect(state.fileChangeSummary).toEqual({
      filesChanged: 1,
      linesAdded: 9,
      linesRemoved: 2,
    })
  })

  it('replaces live turn snapshots without overwriting the rendered tool call payload', () => {
    const reducer = new RadiusAgentEventReducer()
    reducer.apply([
      event(1, 'turn.started'),
      event(2, 'tool.started', {
        toolId: 'edit-1',
        toolName: 'CodexApplyPatch',
        label: 'Editing files',
        args: { path: 'src/app.ts' },
        tool: { kind: 'edit', protocol: 'native', isExploreLike: false },
      }),
      event(3, 'file.patch.updated', {
        toolId: 'edit-1',
        toolName: 'CodexApplyPatch',
        snapshotScope: 'item',
        snapshotPaths: ['src/app.ts', 'src/old.ts'],
        file: {
          path: 'src/app.ts',
          kind: 'modify',
          linesAdded: 8,
          linesRemoved: 3,
          patch: '@@ -1 +1 @@\n-old\n+new',
        },
      }),
      event(4, 'file.patch.updated', {
        toolId: 'edit-1',
        toolName: 'CodexApplyPatch',
        snapshotScope: 'item',
        snapshotPaths: ['src/app.ts', 'src/old.ts'],
        file: {
          path: 'src/old.ts',
          kind: 'delete',
          linesAdded: 0,
          linesRemoved: 5,
          patch: '@@ -1,5 +0,0 @@',
        },
      }),
    ], { isStreaming: true })

    const state = reducer.apply([
      event(5, 'file.patch.updated', {
        toolId: 'edit-1',
        toolName: 'CodexApplyPatch',
        snapshotScope: 'turn',
        snapshotPaths: ['src/app.ts'],
        file: {
          path: 'src/app.ts',
          kind: 'modify',
          linesAdded: 2,
          linesRemoved: 1,
          patch: '@@ -1 +1 @@\n-old\n+newer',
        },
      }),
      event(6, 'tool.completed', {
        toolId: 'edit-1',
        toolName: 'CodexApplyPatch',
        label: 'Edited src/app.ts',
        args: { path: 'src/app.ts' },
        result: {
          success: {
            path: 'src/app.ts',
            files: [{ path: 'src/app.ts', linesAdded: 99, linesRemoved: 99 }],
          },
        },
      }),
      event(7, 'file.patch.updated', {
        toolId: 'edit-1',
        toolName: 'CodexApplyPatch',
        snapshotScope: 'item',
        snapshotPaths: ['src/app.ts'],
        file: {
          path: 'src/app.ts',
          kind: 'modify',
          linesAdded: 99,
          linesRemoved: 99,
          patch: '@@ -1 +1 @@\n-old\n+final',
        },
      }),
    ], { isStreaming: true })

    expect(state.fileChanges).toMatchObject([
      {
        toolId: 'edit-1',
        path: 'src/app.ts',
        linesAdded: 2,
        linesRemoved: 1,
      },
    ])
    expect(state.fileChangeSummary).toEqual({
      filesChanged: 1,
      linesAdded: 2,
      linesRemoved: 1,
    })

    const tool = findToolItem(state.agentItems, 'edit-1')
    expect(tool?.payload).toMatchObject({
      result: { success: { linesAdded: 99, linesRemoved: 99, snapshotScope: 'item' } },
    })
    expect(tool).toBeDefined()
    if (!tool) return
    expect(withTurnFilePatchSnapshot(tool)).toMatchObject({
      status: 'completed',
      payload: {
        args: { path: 'src/app.ts' },
        result: {
          success: {
            files: [
              {
                path: 'src/app.ts',
                linesAdded: 2,
                linesRemoved: 1,
              },
            ],
            linesAdded: 2,
            linesRemoved: 1,
            snapshotScope: 'turn',
          },
        },
      },
    })

    const clearedState = reducer.apply([
      event(8, 'file.patch.updated', {
        toolId: 'edit-1',
        toolName: 'CodexApplyPatch',
        snapshotScope: 'turn',
        snapshotPaths: [],
        snapshotCleared: true,
      }),
    ], { isStreaming: true })
    expect(clearedState.fileChanges).toEqual([])
    expect(clearedState.fileChangeSummary).toEqual({
      filesChanged: 0,
      linesAdded: 0,
      linesRemoved: 0,
    })
    const clearedTool = findToolItem(clearedState.agentItems, 'edit-1')
    expect(clearedTool?.payload).toMatchObject({
      result: { success: { linesAdded: 99, linesRemoved: 99, snapshotScope: 'item' } },
    })
    expect(clearedTool).toBeDefined()
    if (!clearedTool) return
    expect(withTurnFilePatchSnapshot(clearedTool)).toMatchObject({
      status: 'completed',
      payload: {
        result: {
          success: {
            files: [],
            linesAdded: 0,
            linesRemoved: 0,
            snapshotScope: 'turn',
          },
        },
      },
    })
  })

  it('keeps a failed edit completion error over a prior turn snapshot', () => {
    const reducer = new RadiusAgentEventReducer()
    const state = reducer.apply([
      event(1, 'turn.started'),
      event(2, 'tool.started', {
        toolId: 'edit-failed',
        toolName: 'CodexApplyPatch',
        label: 'Editing src/app.ts',
        args: { path: 'src/app.ts' },
        tool: { kind: 'edit', protocol: 'native', isExploreLike: false },
      }),
      event(3, 'file.patch.updated', {
        toolId: 'edit-failed',
        toolName: 'CodexApplyPatch',
        snapshotScope: 'turn',
        snapshotPaths: ['src/app.ts'],
        file: {
          path: 'src/app.ts',
          kind: 'modify',
          linesAdded: 2,
          linesRemoved: 1,
          patch: '@@ -1 +1 @@\n-old\n+new',
        },
      }),
      event(4, 'tool.completed', {
        toolId: 'edit-failed',
        toolName: 'CodexApplyPatch',
        label: 'Editing src/app.ts',
        args: { path: 'src/app.ts' },
        result: { error: { message: 'Patch application failed.' } },
      }, 4),
    ], { isStreaming: false })

    expect(findToolItem(state.agentItems, 'edit-failed')).toMatchObject({
      status: 'completed',
      payload: {
        result: { error: { message: 'Patch application failed.' } },
      },
    })
  })

  it('supports read-only event observers without letting them mutate events', () => {
    const seen: string[] = []
    const dispose = radiusAgentEventObserverRegistry.register((observed) => {
      seen.push(observed.kind)
      expect(() => {
        ;(observed.payload as Record<string, unknown>).mutated = true
      }).toThrow()
    })
    try {
      radiusAgentEventObserverRegistry.notify(event(1, 'turn.started'), { source: 'renderer' })
      expect(seen).toEqual(['turn.started'])
    } finally {
      dispose()
    }
  })

  it('handles 50k events within a bounded reducer pass', () => {
    const reducer = new RadiusAgentEventReducer()
    const events = Array.from({ length: 50_000 }, (_, index) =>
      event(index + 1, 'message.delta', { itemId: 'assistant-1', text: 'x' }),
    )
    const startedAt = performance.now()
    const state = reducer.apply(events)
    const elapsed = performance.now() - startedAt

    expect(state.lastSeq).toBe(50_000)
    expect(state.assistantText.length).toBe(50_000)
    expect(elapsed).toBeLessThan(10_000)
  })

  it('reuses untouched state slices across text deltas and updates monotonic tail tool outputs cleanly', () => {
    const reducer = new RadiusAgentEventReducer()
    const base = reducer.applyRetained([
      event(1, 'turn.started', { transcript: { interleavedTools: 'all' } }, 1_000),
      event(2, 'tool.started', { toolId: 't-1', toolName: 'Read', label: 'Read a.ts', args: { file_path: '/a.ts' } }, 1_010),
      event(3, 'tool.completed', { toolId: 't-1', toolName: 'Read', label: 'Read a.ts', result: { ok: true } }, 1_020),
      event(4, 'tool.started', { toolId: 't-2', toolName: 'Bash', label: 'pnpm test', args: { command: 'pnpm test' } }, 1_030),
      event(5, 'file.patch.updated', { toolId: 'e-1', path: 'src/a.ts', linesAdded: 4, linesRemoved: 1 }, 1_040),
    ], { isStreaming: true })

    // Streaming tool output on the tail tool should update `tools` without invalidating unrelated slices.
    const afterToolDelta = reducer.applyRetained([
      event(6, 'tool.output.delta', { toolId: 't-2', toolName: 'Bash', text: 'pass 1\n' }, 1_050),
    ], { isStreaming: true })
    expect(afterToolDelta.tools).not.toBe(base.tools)
    expect(afterToolDelta.tools.at(-1)).toMatchObject({ toolId: 't-2', output: 'pass 1\n', lastSeq: 6 })
    expect(afterToolDelta.fileChanges).toBe(base.fileChanges)
    expect(afterToolDelta.permissions).toBe(base.permissions)
    expect(afterToolDelta.planProgress).toBe(base.planProgress)

    // Streaming assistant text deltas should preserve all unrelated reduced arrays.
    const afterTextStart = reducer.applyRetained([
      event(7, 'message.delta', { itemId: 'm-1', text: 'All ' }, 1_060),
    ], { isStreaming: true })
    const afterTextDelta = reducer.applyRetained([
      event(8, 'message.delta', { itemId: 'm-1', text: 'tests pass.' }, 1_070),
    ], { isStreaming: true })
    expect(afterTextDelta.tools).toBe(afterTextStart.tools)
    expect(afterTextDelta.fileChanges).toBe(afterTextStart.fileChanges)
    expect(afterTextDelta.planProgress).toBe(afterTextStart.planProgress)
    expect(afterTextDelta.permissions).toBe(afterTextStart.permissions)
    expect(afterTextDelta.assistantText).toBe('All tests pass.')
  })

  it('matches one-shot replay across seeded randomized multi-turn incremental streams', () => {
    const mulberry32 = (seed: number) => () => {
      let t = (seed += 0x6d2b79f5)
      t = Math.imul(t ^ (t >>> 15), t | 1)
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }

    for (let seed = 1; seed <= 40; seed++) {
      const rng = mulberry32(seed * 7919)
      const incremental = new RadiusAgentEventReducer()
      const allEvents: CanonicalRadiusAgentEvent[] = []
      let eid = 1
      let ts = 1_700_000_000_000
      const turnCount = 2 + Math.floor(rng() * 3)

      for (let t = 0; t < turnCount; t++) {
        const turnId = `turn-${t}`
        const runId = `run-${t}`
        let seq = 1
        const modes = ['all', 'explore-and-edits', undefined] as const
        const mode = modes[Math.floor(rng() * modes.length)]
        const makeEvt = (kind: CanonicalRadiusAgentEvent['kind'], payload: Record<string, unknown>, status?: CanonicalRadiusAgentEvent['status']) => {
          ts += 10
          return {
            eventId: `e-${seed}-${eid++}`,
            conversationId: 'conv-prop',
            turnId,
            runId,
            seq: seq++,
            kind,
            createdAt: ts,
            payload,
            ...(status ? { status } : {}),
          } as CanonicalRadiusAgentEvent
        }

        const turnEvents: CanonicalRadiusAgentEvent[] = [
          makeEvt('turn.started', {
            origin: 'user',
            ...(mode ? { transcript: { interleavedTools: mode } } : {}),
          }),
        ]
        const activeTools: Array<{ id: string; name: string; cmdlessBash: boolean }> = []
        let msgIdx = 0
        for (let op = 0; op < 12; op++) {
          const r = rng()
          if (r < 0.12) {
            turnEvents.push(makeEvt('reasoning.started', {}))
          } else if (r < 0.28) {
            turnEvents.push(makeEvt('reasoning.delta', { text: `r${op} ` }))
          } else if (r < 0.50) {
            turnEvents.push(makeEvt('message.delta', { itemId: `m-${t}-${msgIdx}`, text: `tok${op} ` }))
          } else if (r < 0.58) {
            turnEvents.push(makeEvt('message.completed', { itemId: `m-${t}-${msgIdx}`, text: `final-${op}` }))
            msgIdx++
          } else if (r < 0.75) {
            const choices = ['Read', 'Edit', 'Bash', 'TodoWrite', 'Task']
            const toolName = choices[Math.floor(rng() * choices.length)]
            const toolId = `tool-${t}-${op}`
            const cmdlessBash = toolName === 'Bash' && rng() < 0.5
            const args = toolName === 'Bash'
              ? (cmdlessBash ? {} : { command: rng() < 0.5 ? 'ls -la' : 'pnpm test' })
              : toolName === 'TodoWrite'
                ? { todos: [{ id: 's1', content: `step ${op}`, status: 'in_progress' }] }
                : { file_path: `/repo/f${op}.ts` }
            turnEvents.push(makeEvt('tool.started', {
              toolId,
              toolName,
              label: `${toolName} ${op}`,
              args,
              ...(rng() < 0.2 ? { tool: { kind: 'command', background: true } } : {}),
            }))
            activeTools.push({ id: toolId, name: toolName, cmdlessBash })
          } else if (r < 0.90 && activeTools.length > 0) {
            const target = activeTools[Math.floor(rng() * activeTools.length)]
            if (target.cmdlessBash) {
              target.cmdlessBash = false
              turnEvents.push(makeEvt('tool.started', { toolId: target.id, toolName: 'Bash', label: 'ls', args: { command: 'ls -la' } }))
            } else if (rng() < 0.55) {
              turnEvents.push(makeEvt('tool.output.delta', { toolId: target.id, toolName: target.name, text: `line-${op}\n` }))
            } else {
              turnEvents.push(makeEvt('tool.completed', { toolId: target.id, toolName: target.name, label: `${target.name} done`, result: { ok: true } }))
            }
          } else {
            turnEvents.push(makeEvt('file.patch.updated', {
              toolId: activeTools[0]?.id ?? `edit-${op}`,
              path: `src/f${op % 3}.ts`,
              linesAdded: 2,
              linesRemoved: 1,
            }))
          }
        }
        turnEvents.push(makeEvt('turn.completed', {}, 'completed'))

        // Feed incrementally while streaming, occasionally swapping two events to test out-of-order rebuild.
        const delivery = turnEvents.slice()
        if (seed % 4 === 0 && delivery.length > 4) {
          ;[delivery[2], delivery[3]] = [delivery[3], delivery[2]]
        }
        for (let i = 0; i < delivery.length; i++) {
          const isFinalStep = t === turnCount - 1 && i === delivery.length - 1
          allEvents.push(delivery[i])
          incremental.applyRetained([delivery[i]], { isStreaming: !isFinalStep })
        }
      }

      const incFinal = incremental.getState()
      const replayFinal = new RadiusAgentEventReducer().apply(allEvents, { isStreaming: false })
      expect(incFinal.agentItems).toEqual(replayFinal.agentItems)
      expect(incFinal.agentRuns).toEqual(replayFinal.agentRuns)
      expect(incFinal.tools).toEqual(replayFinal.tools)
      expect(incFinal.planProgress).toEqual(replayFinal.planProgress)
      expect(incFinal.permissions).toEqual(replayFinal.permissions)
      expect(incFinal.fileChanges).toEqual(replayFinal.fileChanges)
      expect(incFinal.fileChangeSummary).toEqual(replayFinal.fileChangeSummary)
      expect(incFinal.assistantText).toBe(replayFinal.assistantText)
      expect(incFinal.terminalStatus).toBe(replayFinal.terminalStatus)
    }
  })
})
