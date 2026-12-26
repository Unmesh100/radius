import test from 'node:test'
import assert from 'node:assert/strict'

import type { BrowserShellChatStartRequest } from '../../src/shared/chat/contracts.ts'
import type {
  RuntimeAgentCanonicalEventInput,
  RuntimeAgentTurnSink,
} from '../../src/main/lib/agent-runtime/extensions/types.ts'
import { resolvePermissionReply } from '../../src/main/lib/agent-runtime/permission-router.ts'
import { ClaudeCodeSessionManager } from '../../src/main/lib/claude-code/session-manager.ts'
import { resolveClaudeCodePlanResponse } from '../../src/main/lib/claude-code/permissions.ts'
import type { ClaudeCodeCanUseToolOptions } from '../../src/main/lib/claude-code/permissions.ts'
import { FakeSdkClient } from './fake-sdk-client.ts'

interface SinkRecorder {
  sink: RuntimeAgentTurnSink
  events: RuntimeAgentCanonicalEventInput[]
  ends: Array<{ ok: boolean; reason?: string }>
}

function recordingSink(): SinkRecorder {
  const recorder: SinkRecorder = {
    events: [],
    ends: [],
    sink: {
      emitEvent: () => {},
      emitCanonicalEvents: (events) => {
        recorder.events.push(...events)
      },
      authFallback: () => {},
      end: (payload) => {
        recorder.ends.push({ ok: payload.ok, reason: payload.reason })
      },
    },
  }
  return recorder
}

function startRequest(args: {
  conversationId: string
  permissionMode?: string
  chatMode?: 'agent' | 'plan'
}): BrowserShellChatStartRequest {
  return {
    requestId: `req-${Math.random().toString(36).slice(2)}`,
    conversationId: args.conversationId,
    sessionId: `session-${args.conversationId}`,
    request: {
      messages: [{ role: 'user', parts: [{ type: 'text', text: 'hello' }] }],
    },
    context: {
      identity: {},
      runtime: {
        model: 'claude-code/opus-4-8',
        chatMode: args.chatMode ?? 'agent',
        permissionMode: args.permissionMode ?? 'ask',
        intelligenceLevel: 'high',
        speed: 'standard',
      },
    },
  } as unknown as BrowserShellChatStartRequest
}

interface CanUseTool {
  (
    toolName: string,
    input: Record<string, unknown>,
    options: ClaudeCodeCanUseToolOptions,
  ): Promise<{
    behavior: string
    message?: string
    updatedInput?: Record<string, unknown>
    updatedPermissions?: Array<Record<string, unknown>>
  }>
}

function promptingHarness(): {
  manager: ClaudeCodeSessionManager
  clients: FakeSdkClient[]
  capturedOptions: Array<Record<string, unknown>>
} {
  const clients: FakeSdkClient[] = []
  const capturedOptions: Array<Record<string, unknown>> = []
  const manager = new ClaudeCodeSessionManager({
    createClient: (clientOptions) => {
      capturedOptions.push(clientOptions as unknown as Record<string, unknown>)
      const client = new FakeSdkClient()
      clients.push(client)
      return client
    },
    resolveNativeConfig: async () => ({ connected: true, mode: 'claude-config', env: {} }) as never,
    sessionStore: () => ({
      getClaudeSessionId: () => null,
      setClaudeSessionId: () => {},
      commitRefusalRetry: () => {},
    }),
  })
  return { manager, clients, capturedOptions }
}

async function waitUntil(check: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > deadline) throw new Error('waitUntil timed out')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

function pendingPermission(recorder: SinkRecorder): { permissionId: string } | null {
  const event = recorder.events.find((entry) => entry.kind === 'permission.requested')
  if (!event) return null
  const permissionId = (event.payload as { permissionId?: unknown }).permissionId
  return typeof permissionId === 'string' ? { permissionId } : null
}

test('ExitPlanMode surfaces a blocking plan and resumes the same query after approval', async () => {
  const { manager, clients, capturedOptions } = promptingHarness()
  const human = recordingSink()
  const request = startRequest({ conversationId: 'conv-plan-approval', chatMode: 'plan' })
  const turn = manager.startTurn({
    requestId: request.requestId,
    chatId: request.sessionId,
    cwd: '/tmp',
    request,
    sink: human.sink,
  })
  await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)

  const canUseTool = (capturedOptions[0].sdkOptions as { canUseTool: CanUseTool }).canUseTool
  const blockedWrite = await canUseTool('Write', { file_path: '/tmp/app.ts' }, { toolUseID: 'write-before-plan' })
  assert.equal(blockedWrite.behavior, 'deny')
  assert.match(String(blockedWrite.message), /plan mode/i)

  const pendingDecision = canUseTool(
    'ExitPlanMode',
    { plan: '# Plan\n\n1. Update the implementation.' },
    { toolUseID: 'exit-plan-1' },
  )
  await waitUntil(() => human.events.some((event) => {
    const proposal = event.payload?.planProposal as { proposalId?: unknown } | undefined
    return typeof proposal?.proposalId === 'string'
  }))
  const proposed = human.events.find((event) => {
    const proposal = event.payload?.planProposal as { state?: unknown } | undefined
    return proposal?.state === 'awaiting-response'
  })
  assert.ok(proposed)
  const proposal = proposed.payload?.planProposal as { proposalId: string }

  const response = resolveClaudeCodePlanResponse({
    proposalId: proposal.proposalId,
    requestId: request.requestId,
    conversationId: request.conversationId,
    provider: 'claude-code',
    actionId: 'implement',
    markdown: '# Plan\n\n1. Update the implementation.',
  })
  assert.deepEqual(response.continuation, { kind: 'current-turn', chatMode: 'agent' })
  const decision = await pendingDecision
  assert.equal(decision.behavior, 'allow')
  assert.deepEqual(decision.updatedPermissions, [{
    type: 'setMode',
    mode: 'default',
    destination: 'session',
  }])
  assert.ok(human.events.some((event) => {
    const resolved = event.payload?.planProposal as { state?: unknown } | undefined
    return resolved?.state === 'accepted'
  }))

  const pendingRead = canUseTool(
    'Read',
    { file_path: '/tmp/app.ts' },
    { toolUseID: 'read-after-plan-ask' },
  )
  await waitUntil(() => pendingPermission(human) != null)
  const { permissionId } = pendingPermission(human)!
  resolvePermissionReply({
    requestId: request.requestId,
    permissionId,
    decision: 'allow_once',
  })
  assert.equal((await pendingRead).behavior, 'allow')

  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await turn
  await manager.closeAll()
})

test('ExitPlanMode preserves Radius auto-approve while returning Claude to default mode', async () => {
  const { manager, clients, capturedOptions } = promptingHarness()
  const human = recordingSink()
  const request = startRequest({
    conversationId: 'conv-plan-auto-approve',
    chatMode: 'plan',
    permissionMode: 'auto-approve',
  })
  const turn = manager.startTurn({
    requestId: request.requestId,
    chatId: request.sessionId,
    cwd: '/tmp',
    request,
    sink: human.sink,
  })
  await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)

  const canUseTool = (capturedOptions[0].sdkOptions as { canUseTool: CanUseTool }).canUseTool
  const pendingDecision = canUseTool(
    'ExitPlanMode',
    { plan: '# Plan\n\n1. Update the implementation.' },
    { toolUseID: 'exit-plan-auto-approve' },
  )
  await waitUntil(() => human.events.some((event) => {
    const proposal = event.payload?.planProposal as { proposalId?: unknown } | undefined
    return typeof proposal?.proposalId === 'string'
  }))
  const proposed = human.events.find((event) => {
    const proposal = event.payload?.planProposal as { state?: unknown } | undefined
    return proposal?.state === 'awaiting-response'
  })
  assert.ok(proposed)
  const proposal = proposed.payload?.planProposal as { proposalId: string }
  resolveClaudeCodePlanResponse({
    proposalId: proposal.proposalId,
    requestId: request.requestId,
    conversationId: request.conversationId,
    provider: 'claude-code',
    actionId: 'implement',
    markdown: '# Plan\n\n1. Update the implementation.',
  })

  const decision = await pendingDecision
  assert.deepEqual(decision.updatedPermissions, [{
    type: 'setMode',
    mode: 'default',
    destination: 'session',
  }])
  const readDecision = await canUseTool(
    'Read',
    { file_path: '/tmp/app.ts' },
    { toolUseID: 'read-after-plan-auto-approve' },
  )
  assert.equal(readDecision.behavior, 'allow')
  assert.equal(human.events.some((event) => event.kind === 'permission.requested'), false)

  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await turn
  await manager.closeAll()
})

test('ExitPlanMode restores bypass and does not prompt for the first implementation tool', async () => {
  const { manager, clients, capturedOptions } = promptingHarness()
  const human = recordingSink()
  const request = startRequest({
    conversationId: 'conv-plan-bypass',
    chatMode: 'plan',
    permissionMode: 'bypass',
  })
  const turn = manager.startTurn({
    requestId: request.requestId,
    chatId: request.sessionId,
    cwd: '/tmp',
    request,
    sink: human.sink,
  })
  await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)

  const sdkOptions = capturedOptions[0].sdkOptions as {
    permissionMode: string
    allowDangerouslySkipPermissions?: boolean
    canUseTool: CanUseTool
  }
  assert.equal(sdkOptions.permissionMode, 'plan')
  assert.equal(sdkOptions.allowDangerouslySkipPermissions, true)

  const pendingDecision = sdkOptions.canUseTool(
    'ExitPlanMode',
    { plan: '# Plan\n\n1. Update the implementation.' },
    { toolUseID: 'exit-plan-bypass' },
  )
  await waitUntil(() => human.events.some((event) => {
    const proposal = event.payload?.planProposal as { proposalId?: unknown } | undefined
    return typeof proposal?.proposalId === 'string'
  }))
  const proposed = human.events.find((event) => {
    const proposal = event.payload?.planProposal as { state?: unknown } | undefined
    return proposal?.state === 'awaiting-response'
  })
  assert.ok(proposed)
  const proposal = proposed.payload?.planProposal as { proposalId: string }

  const response = resolveClaudeCodePlanResponse({
    proposalId: proposal.proposalId,
    requestId: request.requestId,
    conversationId: request.conversationId,
    provider: 'claude-code',
    actionId: 'implement',
    markdown: '# Plan\n\n1. Update the implementation.',
  })
  assert.deepEqual(response.continuation, { kind: 'current-turn', chatMode: 'agent' })
  const decision = await pendingDecision
  assert.deepEqual(decision.updatedPermissions, [{
    type: 'setMode',
    mode: 'bypassPermissions',
    destination: 'session',
  }])

  const readDecision = await sdkOptions.canUseTool(
    'Read',
    { file_path: '/tmp/app.ts' },
    { toolUseID: 'read-after-plan-bypass' },
  )
  assert.equal(readDecision.behavior, 'allow')
  assert.equal(human.events.some((event) => event.kind === 'permission.requested'), false)

  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await turn
  await manager.closeAll()
})

test('withdrawing a Claude approval clears the prompt and rejects late replies', async () => {
  const { manager, clients, capturedOptions } = promptingHarness()
  const human = recordingSink()
  const request = startRequest({ conversationId: 'conv-withdraw-permission' })
  const turn = manager.startTurn({ requestId: request.requestId, chatId: request.sessionId, cwd: '/tmp', request, sink: human.sink })
  try {
    await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)
    const canUseTool = (capturedOptions[0].sdkOptions as { canUseTool: CanUseTool }).canUseTool
    const controller = new AbortController()
    const response = canUseTool('Bash', { command: 'pwd' }, {
      toolUseID: 'withdrawn-tool',
      signal: controller.signal,
    })
    await waitUntil(() => pendingPermission(human) !== null)
    const { permissionId } = pendingPermission(human)!

    controller.abort()
    assert.equal((await response).behavior, 'deny')
    assert.equal(resolvePermissionReply({ requestId: request.requestId, permissionId, decision: 'allow_once' }), false)
    assert.ok(human.events.some((item) => item.kind === 'permission.cancelled'
      && item.payload.permissionId === permissionId && item.payload.toolId === 'withdrawn-tool'))

    clients[0].push({ type: 'result', subtype: 'success', is_error: false })
    await turn
  } finally {
    await manager.closeAll()
  }
})

test('deny guidance from the approval card reaches the SDK deny message', async () => {
  const { manager, clients, capturedOptions } = promptingHarness()
  const human = recordingSink()
  const request = startRequest({ conversationId: 'conv-guidance' })
  const turn = manager.startTurn({
    requestId: request.requestId,
    chatId: request.sessionId,
    cwd: '/tmp',
    request,
    sink: human.sink,
  })
  await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)

  const canUseTool = (capturedOptions[0].sdkOptions as { canUseTool: CanUseTool }).canUseTool
  const pendingDecision = canUseTool('Bash', { command: 'npm install' }, { toolUseID: 'tool-guidance-1' })
  await waitUntil(() => pendingPermission(human) != null)
  const { permissionId } = pendingPermission(human)!

  resolvePermissionReply({
    requestId: request.requestId,
    permissionId,
    decision: 'deny',
    guidance: 'Use pnpm instead of npm',
  })
  const decision = await pendingDecision
  assert.equal(decision.behavior, 'deny')
  assert.match(String(decision.message), /denied this action and said: Use pnpm instead of npm/)

  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await turn
  await manager.closeAll()
})

test('deny without guidance keeps the plain denial message', async () => {
  const { manager, clients, capturedOptions } = promptingHarness()
  const human = recordingSink()
  const request = startRequest({ conversationId: 'conv-plain-deny' })
  const turn = manager.startTurn({
    requestId: request.requestId,
    chatId: request.sessionId,
    cwd: '/tmp',
    request,
    sink: human.sink,
  })
  await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)

  const canUseTool = (capturedOptions[0].sdkOptions as { canUseTool: CanUseTool }).canUseTool
  const pendingDecision = canUseTool('Bash', { command: 'rm -rf build' }, { toolUseID: 'tool-plain-1' })
  await waitUntil(() => pendingPermission(human) != null)
  const { permissionId } = pendingPermission(human)!

  resolvePermissionReply({
    requestId: request.requestId,
    permissionId,
    decision: 'deny',
  })
  const decision = await pendingDecision
  assert.equal(decision.behavior, 'deny')
  assert.equal(decision.message, 'The user denied this action.')

  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await turn
  await manager.closeAll()
})

test('Claude permission constraints reach the card and cannot be bypassed by host auto-approval', async () => {
  const { manager, clients, capturedOptions } = promptingHarness()
  const human = recordingSink()
  const request = startRequest({ conversationId: 'conv-guarded', permissionMode: 'bypass' })
  const turn = manager.startTurn({ requestId: request.requestId, chatId: request.sessionId, cwd: '/tmp', request, sink: human.sink })
  await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)
  const canUseTool = (capturedOptions[0].sdkOptions as { canUseTool: CanUseTool }).canUseTool
  try {
    for (const constraint of [
      { defaultToNo: true, suppressAlwaysAllowRule: true },
      { matchedAskRule: { source: 'user', toolName: 'Bash' } },
    ]) {
      human.events.length = 0
      const response = canUseTool('Bash', { command: 'echo permission-check' }, { toolUseID: `guarded-${human.events.length}`, ...constraint })
      await waitUntil(() => pendingPermission(human) !== null)
      const event = human.events.find((entry) => entry.kind === 'permission.requested')!
      const card = event.payload.request as { defaultToNo?: boolean; decisions: { id: string }[] }
      if ('defaultToNo' in constraint) {
        assert.equal(card.defaultToNo, true)
        assert.deepEqual(card.decisions.map((decision) => decision.id), ['allow_once', 'deny'])
      }
      resolvePermissionReply({ requestId: request.requestId, permissionId: pendingPermission(human)!.permissionId, decision: 'deny' })
      assert.equal((await response).behavior, 'deny')
    }
    clients[0].push({ type: 'result', subtype: 'success', is_error: false })
    await turn
  } finally { await manager.closeAll() }
})


for (const decision of ['allow_once', 'deny'] as const) {
  test(`Claude MCP Ask every time uses server approval details and resolves ${decision}`, async () => {
    const { manager, clients, capturedOptions } = promptingHarness()
    const human = recordingSink()
    const request = startRequest({ conversationId: `conv-mcp-${decision}`, permissionMode: 'ask' })
    const turn = manager.startTurn({ requestId: request.requestId, chatId: request.sessionId, cwd: '/tmp', request, sink: human.sink })
    try {
      await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)
      const canUseTool = (capturedOptions[0].sdkOptions as { canUseTool: CanUseTool }).canUseTool
      const input = { query: 'meeting notes' }
      const response = canUseTool('mcp__fixture__search_notes', input, {
        toolUseID: 'mcp-search',
        // Exercise SDK metadata as well as name-only fallback.
        ...(decision === 'allow_once' ? { mcpServer: { name: 'Notes', source: 'user' } } : {}),
      })
      await waitUntil(() => pendingPermission(human) !== null)
      const card = human.events.find((event) => event.kind === 'permission.requested')!.payload.request as {
        summary: string; details: { mcp: { serverName: string; arguments: unknown } }; decisions: { id: string }[]
      }
      assert.deepEqual(card.details.mcp, { serverName: decision === 'allow_once' ? 'Notes' : 'fixture', arguments: input })
      assert.match(card.summary, /MCP server to run tool "search_notes"/)
      assert.deepEqual(card.decisions.map((option) => option.id), ['allow_once', 'deny'])
      resolvePermissionReply({ requestId: request.requestId, permissionId: pendingPermission(human)!.permissionId, decision })
      const result = await response
      assert.equal(result.behavior, decision === 'allow_once' ? 'allow' : 'deny')
      if (decision === 'allow_once') {
        assert.deepEqual(result.updatedInput, input)
        assert.equal(result.updatedPermissions, undefined)
      }
      clients[0].push({ type: 'result', subtype: 'success', is_error: false })
      await turn
    } finally { await manager.closeAll() }
  })
}

test('Claude "Always allow" returns the SDK suggestions so the session stops prompting', async () => {
  const { manager, clients, capturedOptions } = promptingHarness()
  const human = recordingSink()
  const request = startRequest({ conversationId: 'conv-always-suggestions', permissionMode: 'ask' })
  const turn = manager.startTurn({ requestId: request.requestId, chatId: request.sessionId, cwd: '/tmp', request, sink: human.sink })
  try {
    await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)
    const canUseTool = (capturedOptions[0].sdkOptions as { canUseTool: CanUseTool }).canUseTool
    const input = { command: 'echo hello' }
    const suggestions = [{
      type: 'addRules' as const,
      rules: [{ toolName: 'Bash', ruleContent: 'echo hello' }],
      behavior: 'allow' as const,
      destination: 'session' as const,
    }]
    const response = canUseTool('Bash', input, { toolUseID: 'always-suggestions', suggestions })
    await waitUntil(() => pendingPermission(human) !== null)
    const card = human.events.find((event) => event.kind === 'permission.requested')!.payload.request as {
      decisions: { id: string }[]
    }
    assert.ok(card.decisions.some((option) => option.id === 'allow_always'))
    resolvePermissionReply({
      requestId: request.requestId,
      permissionId: pendingPermission(human)!.permissionId,
      decision: 'allow_always',
    })
    const decision = await response
    assert.equal(decision.behavior, 'allow')
    assert.deepEqual(decision.updatedInput, input)
    assert.deepEqual(decision.updatedPermissions, suggestions)
    clients[0].push({ type: 'result', subtype: 'success', is_error: false })
    await turn
  } finally { await manager.closeAll() }
})

test('Claude "Always allow" without SDK suggestions still remembers the tool for the session', async () => {
  const { manager, clients, capturedOptions } = promptingHarness()
  const human = recordingSink()
  const request = startRequest({ conversationId: 'conv-always-fallback', permissionMode: 'ask' })
  const turn = manager.startTurn({ requestId: request.requestId, chatId: request.sessionId, cwd: '/tmp', request, sink: human.sink })
  try {
    await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)
    const canUseTool = (capturedOptions[0].sdkOptions as { canUseTool: CanUseTool }).canUseTool
    const response = canUseTool('Write', { file_path: '/tmp/always.txt' }, { toolUseID: 'always-fallback' })
    await waitUntil(() => pendingPermission(human) !== null)
    resolvePermissionReply({
      requestId: request.requestId,
      permissionId: pendingPermission(human)!.permissionId,
      decision: 'allow_always',
    })
    const decision = await response
    assert.equal(decision.behavior, 'allow')
    assert.deepEqual(decision.updatedPermissions, [{
      type: 'addRules',
      rules: [{ toolName: 'Write' }],
      behavior: 'allow',
      destination: 'session',
    }])
    clients[0].push({ type: 'result', subtype: 'success', is_error: false })
    await turn
  } finally { await manager.closeAll() }
})

test('Claude background agent "Always allow" uses the suggestions for the calling tool', async () => {
  const { manager, clients, capturedOptions } = promptingHarness()
  const human = recordingSink()
  const request = startRequest({ conversationId: 'conv-always-subagent', permissionMode: 'ask' })
  const turn = manager.startTurn({ requestId: request.requestId, chatId: request.sessionId, cwd: '/tmp', request, sink: human.sink })
  try {
    await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)
    const canUseTool = (capturedOptions[0].sdkOptions as { canUseTool: CanUseTool }).canUseTool
    const suggestions = [{
      type: 'addRules' as const,
      rules: [{ toolName: 'Bash', ruleContent: 'git status' }],
      behavior: 'allow' as const,
      destination: 'session' as const,
    }]
    const response = canUseTool('Bash', { command: 'git status' }, {
      toolUseID: 'always-subagent',
      agentID: 'agent-1',
      suggestions,
    })
    await waitUntil(() => pendingPermission(human) !== null)
    resolvePermissionReply({
      requestId: request.requestId,
      permissionId: pendingPermission(human)!.permissionId,
      decision: 'allow_always',
    })
    const decision = await response
    assert.equal(decision.behavior, 'allow')
    assert.deepEqual(decision.updatedPermissions, suggestions)
    clients[0].push({ type: 'result', subtype: 'success', is_error: false })
    await turn
  } finally { await manager.closeAll() }
})
