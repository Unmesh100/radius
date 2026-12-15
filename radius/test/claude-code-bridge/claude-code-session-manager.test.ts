import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import type { BrowserShellChatStartRequest } from '../../src/shared/chat/contracts.ts'
import { CLAUDE_CODE_CONFIGURED_RUNTIME_MODEL_ID } from '../../src/shared/claude-code/claude-code-runtime.ts'
import type {
  RuntimeAgentCanonicalEventInput,
  RuntimeAgentTurnSink,
} from '../../src/main/lib/agent-runtime/extensions/types.ts'
import {
  buildClaudeCodeTurnInput,
  ClaudeCodeSessionManager,
  type ClaudeCodeSessionManagerHooks,
} from '../../src/main/lib/claude-code/session-manager.ts'
import { FakeSdkClient } from './fake-sdk-client.ts'
import { createClaudeSessionRuntime } from '../../src/main/lib/claude-code/session-runtime-core.ts'
import { ClaudeCodeRemoteSessions } from '../../src/main/lib/claude-code/remote-sessions.ts'
import { ensureRemoteProjectFolder } from '../../src/main/lib/remote-macs/remote-project.ts'
import { ClaudeCodeSessionStore } from '../../src/main/lib/claude-code/session-map.ts'
import { openAgentChatDatabase } from '../../src/main/lib/chat/chat-sqlite.ts'
import { SubagentStore } from '../../src/main/lib/chat/subagent-store.ts'
import type { TurnRuntimeDiagnostic } from '../../src/main/lib/observability/agent-turn-diagnostics'

interface SinkRecorder {
  sink: RuntimeAgentTurnSink
  events: RuntimeAgentCanonicalEventInput[]
  ends: Array<{ ok: boolean; reason?: string }>
  authFallbacks: string[]
}

function recordingSink(): SinkRecorder {
  const recorder: SinkRecorder = {
    events: [],
    ends: [],
    authFallbacks: [],
    sink: {
      emitEvent: () => {},
      emitCanonicalEvents: (events) => {
        recorder.events.push(...events)
      },
      authFallback: (message) => {
        recorder.authFallbacks.push(message)
      },
      end: (payload) => {
        recorder.ends.push({ ok: payload.ok, reason: payload.reason })
      },
    },
  }
  return recorder
}

function startRequest(args: {
  conversationId: string
  text?: string
  model?: string
  chatMode?: string
  permissionMode?: string
}): BrowserShellChatStartRequest {
  return {
    requestId: `req-${Math.random().toString(36).slice(2)}`,
    conversationId: args.conversationId,
    sessionId: `session-${args.conversationId}`,
    request: {
      messages: [{ role: 'user', parts: [{ type: 'text', text: args.text ?? 'hello' }] }],
    },
    context: {
      identity: {},
      runtime: {
        model: args.model ?? 'claude-code/opus-4-8',
        chatMode: args.chatMode ?? 'agent',
        permissionMode: args.permissionMode ?? 'auto-approve',
        intelligenceLevel: 'high',
        speed: 'standard',
      },
    },
  } as unknown as BrowserShellChatStartRequest
}

function managerWithFakes(overrides: Partial<ClaudeCodeSessionManagerHooks> = {}): {
  manager: ClaudeCodeSessionManager
  clients: FakeSdkClient[]
  clientOptions: Array<Record<string, unknown>>
  sessionIds: Map<string, string>
} {
  const clients: FakeSdkClient[] = []
  const clientOptions: Array<Record<string, unknown>> = []
  const sessionIds = new Map<string, string>()
  const manager = new ClaudeCodeSessionManager({
    createClient: (options) => {
      clientOptions.push(options as unknown as Record<string, unknown>)
      const client = new FakeSdkClient()
      clients.push(client)
      return client
    },
    resolveNativeConfig: async () => ({ connected: true, mode: 'claude-config', env: {} }) as never,
    sessionStore: () => ({
      getClaudeSessionId: (conversationId: string) => sessionIds.get(conversationId) ?? null,
      setClaudeSessionId: (conversationId: string, claudeSessionId: string) => {
        sessionIds.set(conversationId, claudeSessionId)
      },
      commitRefusalRetry: (conversationId, { sessionId }) => {
        if (sessionId === null) sessionIds.delete(conversationId)
        else sessionIds.set(conversationId, sessionId)
      },
    }),
    ...overrides,
  })
  return { manager, clients, clientOptions, sessionIds }
}

async function waitUntil(check: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > deadline) throw new Error('waitUntil timed out')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

function turnOpts(request: BrowserShellChatStartRequest, sink: RuntimeAgentTurnSink) {
  return {
    requestId: request.requestId,
    chatId: request.sessionId,
    cwd: '/tmp',
    request,
    sink,
  }
}

test('demand-loaded runtime drives the real session manager and preserves background events and quit cleanup', async (t) => {
  const { manager, clients } = managerWithFakes()
  let loads = 0
  const runtime = createClaudeSessionRuntime(async () => { loads++; return manager })
  t.after(() => runtime.closeAll())
  const tasks: string[][] = []
  runtime.subscribeBackgroundTasks(snapshot => tasks.push(snapshot.tasks.map(task => task.taskId)))
  assert.equal(loads, 0)
  const request = startRequest({ conversationId: 'lazy-real-manager' })
  const recorder = recordingSink()
  runtime.recordConversationActivity(request.conversationId)
  const done = runtime.startTurn(turnOpts(request, recorder.sink))
  await waitUntil(() => clients[0]?.sent.length === 1)
  assert.equal(loads, 1)
  clients[0].push({ type: 'system', subtype: 'task_started', task_id: 'background', task_type: 'local_bash', description: 'Fixture task' })
  await waitUntil(() => tasks.some(ids => ids.includes('background')))
  clients[0].push({ type: 'result', subtype: 'success', is_error: false, result: 'done', num_turns: 1 })
  await done
  assert.deepEqual(recorder.ends, [{ ok: true, reason: undefined }])
  assert.deepEqual(runtime.peek()?.getBackgroundTasks(request.conversationId).map(task => task.taskId), ['background'])
  await runtime.closeAll()
  assert.equal(clients[0].closed, true)
  assert.deepEqual(tasks.at(-1), [])
})

test('runtime diagnostics distinguish received, normalized and delivered frames, including suppressed notices', async (t) => {
  const { manager, clients, clientOptions } = managerWithFakes()
  t.after(() => manager.closeAll())
  const recorder = recordingSink()
  const signals: TurnRuntimeDiagnostic[] = []
  recorder.sink.reportDiagnostic = (signal) => { signals.push(signal) }
  const done = manager.startTurn(turnOpts(startRequest({ conversationId: 'diagnostic-boundaries' }), recorder.sink))
  await waitUntil(() => clients[0]?.sent.length === 1)
  const callback = clientOptions[0].reportDiagnostic as (signal: TurnRuntimeDiagnostic) => void
  callback({ kind: 'tool.pre-execution', toolId: 'call', toolName: 'Bash' })
  clients[0].push({ type: 'system', subtype: 'init', claude_code_version: '2.1.286' })
  clients[0].push({ type: 'result', subtype: 'success', is_error: false, result: 'done', num_turns: 1 })
  await done
  assert.deepEqual(signals.slice(0, 4).map((signal) => signal.kind), ['tool.pre-execution', 'sdk.received', 'sdk.normalized', 'sdk.delivered'])
  assert.equal(signals[1].runtimeVersion, '2.1.286')
  assert.equal(signals[2].canonicalCount, 0)
  assert.equal(signals[3].canonicalCount, 0)
  const count = signals.length
  callback({ kind: 'sdk.stderr', byteCount: 12 })
  assert.equal(signals.length, count, 'late callbacks cannot attach to the ended turn')
  const second = manager.startTurn(turnOpts(startRequest({ conversationId: 'diagnostic-boundaries' }), recorder.sink))
  await waitUntil(() => clients[0].sent.length === 2)
  assert.equal(signals[count].kind, 'sdk.metadata')
  assert.equal(signals[count].runtimeVersion, '2.1.286', 'reused sessions retain the observed runtime version')
  clients[0].push({ type: 'result', subtype: 'success', is_error: false, result: 'done', num_turns: 1 })
  await second
})

test('diagnostic failures cannot turn successful provider results into failed turns', async (t) => {
  const { manager, clients } = managerWithFakes()
  t.after(() => manager.closeAll())
  const recorder = recordingSink()
  recorder.sink.reportDiagnostic = () => { throw new Error('diagnostics unavailable') }
  const done = manager.startTurn(turnOpts(startRequest({ conversationId: 'diagnostic-errors' }), recorder.sink))
  await waitUntil(() => clients[0]?.sent.length === 1)
  clients[0].push({ type: 'result', subtype: 'success', is_error: false, result: 'done', num_turns: 1 })
  await done
  assert.deepEqual(recorder.ends, [{ ok: true, reason: undefined }])
})

for (const snapshotFirst of [false, true]) {
  test(`new agent holds its turn across task/snapshot ordering (snapshotFirst=${snapshotFirst})`, async (t) => {
    const { manager, clients } = managerWithFakes()
    t.after(() => manager.closeAll())
    const recorder = recordingSink()
    const conversationId = `new-agent-${snapshotFirst}`
    const done = manager.startTurn(turnOpts(startRequest({ conversationId }), recorder.sink))
    await waitUntil(() => clients[0]?.sent.length === 1)
    const client = clients[0]
    const task = { task_id: 'new-agent', task_type: 'local_agent', description: 'Audit' }
    client.push({ type: 'system', subtype: 'background_tasks_changed', tasks: [] })
    if (snapshotFirst) client.push({ type: 'system', subtype: 'background_tasks_changed', tasks: [task] })
    client.push({ type: 'system', subtype: 'task_started', ...task })
    client.push({ type: 'result', subtype: 'success', is_error: false, result: 'Working', num_turns: 1 })
    await waitUntil(() => recorder.ends.length > 0 || recorder.events.some((event) => String(event.payload?.label).startsWith('Waiting on background')))
    assert.deepEqual(recorder.ends, [], 'the agent holds the turn even before its snapshot arrives')
    assert.equal(manager.getBackgroundTasks(conversationId).length, 1)
    assert.ok(recorder.events.some((event) => event.payload?.toolId === 'claude-task-new-agent'))
    if (!snapshotFirst) client.push({ type: 'system', subtype: 'background_tasks_changed', tasks: [task] })
    client.push({ type: 'system', subtype: 'task_notification', task_id: task.task_id, status: 'completed' })
    client.push({ type: 'result', subtype: 'success', is_error: false, result: 'Done', num_turns: 1 })
    await done
    assert.equal(recorder.ends.length, 1)
    assert.deepEqual(manager.getBackgroundTasks(conversationId), [])
  })
}

for (const retrySessionId of ['forked-session', null]) {
  for (const failureStage of ['config', 'client'] as const) {
    test(`prepared retry survives ${failureStage} startup failure and manager recreation (${retrySessionId ?? 'first prompt'})`, async (t) => {
      const root = await mkdtemp(join(tmpdir(), 'radius-retry-recovery-'))
      const db = openAgentChatDatabase({ dbPath: join(root, 'test.sqlite') })
      const store = new ClaudeCodeSessionStore(db)
      const clients: FakeSdkClient[] = []
      let failReplacement = false
      const { manager } = managerWithFakes({
        sessionStore: () => store,
        forkBeforePrompt: async () => ({ sessionId: retrySessionId, ...(retrySessionId ? { uuidMap: { 'kept-native': 'forked-kept' } } : {}) }),
        resolveNativeConfig: async () => {
          if (failReplacement && failureStage === 'config') throw new Error('Injected replacement config failure')
          return { connected: true, mode: 'claude-config', env: {} } as never
        },
        createClient: () => {
          if (failReplacement && failureStage === 'client') throw new Error('Injected replacement client failure')
          const client = new FakeSdkClient()
          clients.push(client)
          return client
        },
      })
      const managers = [manager]
      t.after(async () => {
        for (const instance of managers) await instance.closeAll()
        await rm(root, { recursive: true, force: true })
      })
      const conversationId = 'retry-recovery'
      const original = startRequest({ conversationId })
      original.request.messages[0].id = 'refused-user'
      const done = manager.startTurn(turnOpts(original, recordingSink().sink))
      await waitUntil(() => clients[0]?.sent.length === 1)
      clients[0].push({ type: 'system', subtype: 'init', session_id: 'native-original' })
      clients[0].push({ type: 'system', subtype: 'model_refusal_no_fallback', content: 'Cannot answer.', refused_user_message_uuid: clients[0].sent[0].uuid })
      clients[0].push({ type: 'result', subtype: 'success', is_error: false, result: '', num_turns: 1 })
      await done
      if (retrySessionId) store.savePrompt({ conversationId, messageId: 'kept-user', messageIndex: 0, uuid: 'kept-native', cwd: root, homePath: root, refused: false })
      const retry = startRequest({ conversationId, text: 'Revised question' })
      retry.request.restartPolicy = 'replace-active'
      retry.request.replacesMessageId = 'refused-user'
      await manager.prepareRefusalRetry(retry)
      failReplacement = true
      const failed = recordingSink()
      await manager.startTurn(turnOpts(retry, failed.sink))
      assert.deepEqual(failed.ends, [{ ok: false, reason: 'error' }])
      await manager.closeAll()

      const reopenedStore = new ClaudeCodeSessionStore(db)
      const recovery = managerWithFakes({ sessionStore: () => reopenedStore })
      managers.push(recovery.manager)
      const next = recovery.manager.startTurn(turnOpts(startRequest({ conversationId, text: 'Continue' }), recordingSink().sink))
      await waitUntil(() => recovery.clients[0]?.sent.length === 1)
      assert.equal((recovery.clientOptions[0].sdkOptions as { resume?: string }).resume, retrySessionId ?? undefined)
      assert.equal(reopenedStore.getClaudeSessionId(conversationId), retrySessionId)
      if (retrySessionId) {
        assert.equal(reopenedStore.getPrompt(conversationId, 'kept-user')?.uuid, 'forked-kept')
        assert.equal(reopenedStore.getPrompt(conversationId, 'kept-native'), null)
      }
      recovery.clients[0].push({ type: 'result', subtype: 'success', is_error: false, result: 'Done', num_turns: 1 })
      await next
    })
  }
}

test('starts after a snapshot keep ambient watchers and snapshot-removed tasks inactive', async (t) => {
  const { manager, clients } = managerWithFakes()
  t.after(() => manager.closeAll())
  const recorder = recordingSink()
  const conversationId = 'inactive-starts'
  const done = manager.startTurn(turnOpts(startRequest({ conversationId }), recorder.sink))
  await waitUntil(() => clients[0]?.sent.length === 1)
  const client = clients[0]
  const task = { task_id: 'removed-agent', task_type: 'local_agent', description: 'Audit' }
  client.push({ type: 'system', subtype: 'background_tasks_changed', tasks: [task] })
  client.push({ type: 'system', subtype: 'background_tasks_changed', tasks: [] })
  client.push({ type: 'system', subtype: 'task_started', ...task })
  client.push({ type: 'system', subtype: 'task_started', task_id: 'watcher', task_type: 'local_agent', description: 'Watcher', ambient: true })
  client.push({ type: 'system', subtype: 'task_started', task_id: 'hidden', task_type: 'local_agent', description: 'Housekeeping', skip_transcript: true })
  client.push({ type: 'result', subtype: 'success', is_error: false, result: 'Done', num_turns: 1 })
  await waitUntil(() => recorder.ends.length > 0 || recorder.events.some((event) => /Waiting on background|Finishing background work/.test(String(event.payload?.label))))
  assert.deepEqual(manager.getBackgroundTasks(conversationId), [])
  // A removed agent may briefly await a missing follow-up, but no task becomes live again.
  client.push({ type: 'result', subtype: 'success', is_error: false, result: 'Done', num_turns: 1 })
  await done
  assert.equal(recorder.events.filter((event) => event.payload?.toolId === 'claude-task-watcher' || event.payload?.toolId === 'claude-task-hidden').length, 0)
})

test('empty level snapshot releases a leaked task hold without inventing a successful task outcome', async () => {
  const { manager, clients } = managerWithFakes({ holdReleaseGraceMs: 15 })
  const recorder = recordingSink()
  const request = startRequest({ conversationId: 'snapshot-hold' })
  const done = manager.startTurn(turnOpts(request, recorder.sink))
  await waitUntil(() => clients[0]?.sent.length === 1)
  const client = clients[0]
  client.push({ type: 'system', subtype: 'task_started', task_id: 'agent', task_type: 'local_agent', description: 'Audit' })
  client.push({ type: 'result', subtype: 'success', is_error: false, result: 'Waiting', num_turns: 1 })
  await waitUntil(() => recorder.events.some((event) => String(event.payload?.label).startsWith('Waiting on background')))
  client.push({ type: 'system', subtype: 'background_tasks_changed', tasks: [] })
  await done
  assert.deepEqual(manager.getBackgroundTasks('snapshot-hold'), [])
  assert.ok(recorder.events.some((event) => event.kind === 'tool.completed' && event.status === 'expired'))
  assert.ok(!recorder.events.some((event) => event.payload?.label === 'Ran subagent: Audit'))
  await manager.closeAll()
})

test('snapshot recovery releases on a real follow-up even when the completion notification is missing', async () => {
  const { manager, clients } = managerWithFakes({ holdReleaseGraceMs: 10_000 })
  const recorder = recordingSink()
  const done = manager.startTurn(turnOpts(startRequest({ conversationId: 'snapshot-followup' }), recorder.sink))
  await waitUntil(() => clients[0]?.sent.length === 1)
  clients[0].push({ type: 'system', subtype: 'task_started', task_id: 'agent', task_type: 'local_agent', description: 'Audit' })
  clients[0].push({ type: 'system', subtype: 'background_tasks_changed', tasks: [] })
  clients[0].push({ type: 'result', subtype: 'success', is_error: false, result: 'Waiting', num_turns: 1 })
  await waitUntil(() => recorder.events.some((event) => event.payload?.label === 'Finishing background work'))
  clients[0].push({ type: 'assistant', uuid: 'followup', message: { id: 'followup-api', content: [{ type: 'text', text: 'Audit finished' }] } })
  clients[0].push({ type: 'result', subtype: 'success', is_error: false, result: 'Audit finished', num_turns: 1 })
  await waitUntil(() => recorder.ends.length === 1)
  await done
  await manager.closeAll()
})

test('detached snapshots persist finite task updates and let an empty session idle out', async () => {
  const agentTurns: SinkRecorder[] = []
  const { manager, clients } = managerWithFakes({
    idleReapMs: 100,
    startAgentTurn: () => {
      const recorder = recordingSink()
      agentTurns.push(recorder)
      return { requestId: `snapshot-${agentTurns.length}`, runId: `snapshot-run-${agentTurns.length}`, sink: recorder.sink }
    },
  })
  const human = recordingSink()
  const done = manager.startTurn(turnOpts(startRequest({ conversationId: 'snapshot-detached' }), human.sink))
  await waitUntil(() => clients[0]?.sent.length === 1)
  clients[0].push({ type: 'system', subtype: 'task_started', task_id: 'shell', task_type: 'local_bash', description: 'Build' })
  clients[0].push({ type: 'result', subtype: 'success', is_error: false, result: 'Building', num_turns: 1 })
  await done
  clients[0].push({ type: 'system', subtype: 'background_tasks_changed', tasks: [] })
  await waitUntil(() => agentTurns[0]?.ends.length === 1)
  assert.equal(agentTurns[0].events.filter((event) => event.kind === 'tool.completed' && event.status === 'expired').length, 1)
  assert.deepEqual(manager.getBackgroundTasks('snapshot-detached'), [])
  clients[0].push({ type: 'system', subtype: 'background_tasks_changed', tasks: [] })
  await waitUntil(() => clients[0].closed)
  assert.equal(agentTurns.length, 1, 'repeated empty snapshots do not create transcript turns')
  await manager.closeAll()
})

test('level snapshots recover missed starts, ambient flips, and never resurrect completed tasks', async () => {
  const { manager, clients } = managerWithFakes()
  const recorder = recordingSink()
  const request = startRequest({ conversationId: 'snapshot-membership' })
  const done = manager.startTurn(turnOpts(request, recorder.sink))
  await waitUntil(() => clients[0]?.sent.length === 1)
  const client = clients[0]
  const task = { task_id: 'agent', task_type: 'local_agent', description: 'Audit' }
  client.push({ type: 'system', subtype: 'background_tasks_changed', tasks: [task] })
  await waitUntil(() => manager.getBackgroundTasks('snapshot-membership').length === 1)
  client.push({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ ...task, ambient: true }] })
  await waitUntil(() => manager.getBackgroundTasks('snapshot-membership').length === 0)
  client.push({ type: 'system', subtype: 'background_tasks_changed', tasks: [task] })
  await waitUntil(() => manager.getBackgroundTasks('snapshot-membership').length === 1)
  client.push({ type: 'system', subtype: 'task_notification', task_id: 'agent', status: 'completed' })
  client.push({ type: 'system', subtype: 'background_tasks_changed', tasks: [task] })
  client.push({ type: 'system', subtype: 'task_started', ...task })
  client.push({ type: 'result', subtype: 'success', is_error: false, result: 'Done', num_turns: 1 })
  await done
  assert.deepEqual(manager.getBackgroundTasks('snapshot-membership'), [])
  await manager.closeAll()
})

test('snapshot preceding the main result retains the follow-up grace without leaking the turn', async () => {
  const { manager, clients } = managerWithFakes({ holdReleaseGraceMs: 35 })
  const recorder = recordingSink()
  const done = manager.startTurn(turnOpts(startRequest({ conversationId: 'snapshot-before-result' }), recorder.sink))
  await waitUntil(() => clients[0]?.sent.length === 1)
  clients[0].push({ type: 'system', subtype: 'task_started', task_id: 'agent', task_type: 'local_agent', description: 'Audit' })
  clients[0].push({ type: 'system', subtype: 'background_tasks_changed', tasks: [] })
  clients[0].push({ type: 'result', subtype: 'success', is_error: false, result: 'Main result', num_turns: 1 })
  await waitUntil(() => recorder.events.some((event) => event.payload?.label === 'Finishing background work'))
  assert.equal(recorder.ends.length, 0)
  assert.deepEqual(manager.getBackgroundTasks('snapshot-before-result'), [])
  await done
  assert.equal(recorder.ends.length, 1)
  await manager.closeAll()
})

test('refusal action binds the original prompt and edited retry starts from the prepared native fork', async () => {
  const forks: unknown[] = []
  const { manager, clients, clientOptions } = managerWithFakes({
    forkBeforePrompt: async (input) => {
      assert.equal(clients[0].closed, false, 'the original session stays alive during preparation')
      forks.push(input)
      return { sessionId: 'forked-session' }
    },
  })
  const recorder = recordingSink()
  const request = startRequest({ conversationId: 'refusal-edit' })
  request.request.messages[0].id = 'original-user'
  const done = manager.startTurn(turnOpts(request, recorder.sink))
  await waitUntil(() => clients[0]?.sent.length === 1)
  clients[0].push({ type: 'system', subtype: 'init', session_id: 'native-original' })
  const uuid = clients[0].sent[0].uuid
  assert.ok(uuid)
  clients[0].push({ type: 'system', subtype: 'model_refusal_no_fallback', content: 'Cannot answer.', refused_user_message_uuid: uuid })
  clients[0].push({ type: 'result', subtype: 'success', is_error: false, result: '', num_turns: 1 })
  await done
  assert.ok(recorder.events.some((event) => (event.payload?.details as { refusedMessageId?: string })?.refusedMessageId === 'original-user'))
  const retry = startRequest({ conversationId: 'refusal-edit', text: 'Revised question' })
  retry.request.restartPolicy = 'replace-active'
  retry.request.replacesMessageId = 'original-user'
  await manager.prepareRefusalRetry(retry)
  assert.equal(clients[0].closed, true, 'the original session closes only after preparation succeeds')
  const retried = manager.startTurn(turnOpts(retry, recordingSink().sink))
  await waitUntil(() => clients[1]?.sent.length === 1)
  assert.equal((clientOptions[1].sdkOptions as { resume: string }).resume, 'forked-session')
  assert.equal(clients[1].sent[0].text, 'Revised question')
  assert.equal(forks.length, 1)
  clients[1].push({ type: 'result', subtype: 'success', is_error: false, result: 'Done', num_turns: 1 })
  await retried
  await manager.closeAll()
})

for (const humanTurnFinished of [false, true]) {
  test(`failed refusal retry preserves the original session and background work (human turn finished: ${humanTurnFinished})`, async (t) => {
    const { manager, clients } = managerWithFakes({
      forkBeforePrompt: async () => { throw new Error('Invalid rewind point') },
    })
    t.after(() => manager.closeAll())
    const recorder = recordingSink()
    const request = startRequest({ conversationId: 'failed-refusal-edit' })
    request.request.messages[0].id = 'original-user'
    const done = manager.startTurn(turnOpts(request, recorder.sink))
    await waitUntil(() => clients[0]?.sent.length === 1)
    const client = clients[0]
    client.push({ type: 'system', subtype: 'init', session_id: 'native-original' })
    client.push({ type: 'system', subtype: 'model_refusal_no_fallback', content: 'Cannot answer.', refused_user_message_uuid: client.sent[0].uuid })
    client.push({ type: 'system', subtype: 'task_started', task_id: 'shell', task_type: 'local_bash', description: 'Background command' })
    await waitUntil(() => manager.getBackgroundTasks(request.conversationId).length === 1)
    if (humanTurnFinished) {
      client.push({ type: 'result', subtype: 'success', is_error: false, result: '', num_turns: 1 })
      await done
    }
    const tasksBeforeRetry = manager.getBackgroundTasks(request.conversationId)
    const retry = startRequest({ conversationId: request.conversationId, text: 'Revised question' })
    retry.request.restartPolicy = 'replace-active'
    retry.request.replacesMessageId = 'original-user'
    await assert.rejects(manager.prepareRefusalRetry(retry), /Invalid rewind point/)
    assert.equal(client.closed, false)
    assert.equal(client.interrupts, 0)
    assert.equal(recorder.ends.length, humanTurnFinished ? 1 : 0)
    assert.deepEqual(manager.getBackgroundTasks(request.conversationId), tasksBeforeRetry)

    const followup = humanTurnFinished ? recordingSink() : recorder
    const resumed = humanTurnFinished
      ? manager.startTurn(turnOpts(startRequest({ conversationId: request.conversationId, text: 'Continue' }), followup.sink))
      : done
    await waitUntil(() => client.sent.length === (humanTurnFinished ? 2 : 1))
    client.push({ type: 'assistant', message: { id: 'continued', content: [{ type: 'text', text: 'Original session continued.' }] } })
    client.push({ type: 'result', subtype: 'success', is_error: false, result: 'Original session continued.', num_turns: 1 })
    await resumed
    assert.equal(clients.length, 1)
    assert.ok(followup.events.some((event) => event.payload.text === 'Original session continued.'))
  })
}

test('delayed retry preparation cannot stop a replacement session', async (t) => {
  let completeFork!: (result: { sessionId: string }) => void
  const { manager, clients } = managerWithFakes({
    forkBeforePrompt: () => new Promise((resolve) => { completeFork = resolve }),
  })
  t.after(() => manager.closeAll())
  const request = startRequest({ conversationId: 'refusal-replaced' })
  request.request.messages[0].id = 'original-user'
  const done = manager.startTurn(turnOpts(request, recordingSink().sink))
  await waitUntil(() => clients[0]?.sent.length === 1)
  clients[0].push({ type: 'system', subtype: 'init', session_id: 'native-original' })
  clients[0].push({ type: 'system', subtype: 'model_refusal_no_fallback', content: 'Cannot answer.', refused_user_message_uuid: clients[0].sent[0].uuid })
  clients[0].push({ type: 'result', subtype: 'success', is_error: false, result: '', num_turns: 1 })
  await done
  const retry = startRequest({ conversationId: request.conversationId, text: 'Revised question' })
  retry.request.restartPolicy = 'replace-active'
  retry.request.replacesMessageId = 'original-user'
  const prepared = manager.prepareRefusalRetry(retry)
  const rejected = assert.rejects(prepared, /session changed while preparing the retry/)
  await waitUntil(() => Boolean(completeFork))
  await manager.stopSession(request.conversationId, 'restart')
  const replacement = recordingSink()
  const continued = manager.startTurn(turnOpts(startRequest({ conversationId: request.conversationId }), replacement.sink))
  await waitUntil(() => clients[1]?.sent.length === 1)
  completeFork({ sessionId: 'obsolete-fork' })
  await rejected
  assert.equal(clients[1].closed, false)
  assert.deepEqual(replacement.ends, [])
  clients[1].push({ type: 'result', subtype: 'success', is_error: false, result: 'Done', num_turns: 1 })
  await continued
})

for (const newerWork of ['running', 'completed', 'queued', 'config-pending', 'registered', 'steer', 'agent'] as const) {
  test(`delayed retry preserves newer work on the same session (${newerWork})`, async (t) => {
    let completeFork!: (result: { sessionId: string }) => void
    let releaseConfig!: () => void
    let deferConfig = false
    const configGate = new Promise<void>((resolve) => { releaseConfig = resolve })
    const followup = recordingSink()
    const { manager, clients } = managerWithFakes({
      forkBeforePrompt: () => new Promise((resolve) => { completeFork = resolve }),
      resolveNativeConfig: async () => {
        if (deferConfig) await configGate
        return { connected: true, mode: 'claude-config', env: {} } as never
      },
      startAgentTurn: () => ({ requestId: 'new-agent-turn', runId: 'new-agent-run', sink: followup.sink }),
    })
    t.after(async () => { releaseConfig(); await manager.closeAll() })
    const request = startRequest({ conversationId: `refusal-same-session-${newerWork}` })
    request.request.messages[0].id = 'original-user'
    const original = manager.startTurn(turnOpts(request, recordingSink().sink))
    await waitUntil(() => clients[0]?.sent.length === 1)
    const client = clients[0]
    client.push({ type: 'system', subtype: 'init', session_id: 'native-original' })
    client.push({ type: 'system', subtype: 'model_refusal_no_fallback', content: 'Cannot answer.', refused_user_message_uuid: client.sent[0].uuid })
    client.push({ type: 'result', subtype: 'success', is_error: false, result: '', num_turns: 1 })
    await original

    const active = recordingSink()
    const activeRequest = startRequest({ conversationId: request.conversationId, text: 'Existing active turn' })
    let activeDone: Promise<void> | undefined
    if (newerWork === 'queued' || newerWork === 'steer') {
      activeDone = manager.startTurn(turnOpts(activeRequest, active.sink))
      await waitUntil(() => client.sent.length === 2)
    }
    const retry = startRequest({ conversationId: request.conversationId, text: 'Revised question' })
    retry.request.restartPolicy = 'replace-active'
    retry.request.replacesMessageId = 'original-user'
    const rejected = assert.rejects(manager.prepareRefusalRetry(retry), /session changed while preparing the retry/)
    await waitUntil(() => Boolean(completeFork))

    const newer = recordingSink()
    let newerDone: Promise<void> | undefined
    if (newerWork === 'registered') {
      // The host registers the send before a surface subscription launches it.
      manager.recordConversationActivity(request.conversationId)
    } else if (newerWork === 'steer') {
      manager.steerTurn(activeRequest.requestId, 'New steering instruction')
    } else if (newerWork === 'agent') {
      client.push({ type: 'assistant', message: { id: 'agent-followup', content: [{ type: 'text', text: 'New background follow-up' }] } })
      await waitUntil(() => followup.events.some((event) => event.payload.text === 'New background follow-up'))
    } else {
      deferConfig = newerWork === 'config-pending'
      newerDone = manager.startTurn(turnOpts(startRequest({ conversationId: request.conversationId, text: 'New instruction' }), newer.sink))
      if (newerWork === 'running' || newerWork === 'completed') {
        await waitUntil(() => client.sent.length === 2)
      }
      if (newerWork === 'completed') {
        client.push({ type: 'result', subtype: 'success', is_error: false, result: 'New instruction completed', num_turns: 1 })
        await newerDone
      }
    }
    client.push({ type: 'system', subtype: 'task_started', task_id: 'new-task', task_type: 'local_bash', description: 'New background work' })
    await waitUntil(() => manager.getBackgroundTasks(request.conversationId).length === 1)
    completeFork({ sessionId: 'obsolete-fork' })
    await rejected
    assert.equal(client.closed, false)
    assert.equal(clients.length, 1)
    assert.equal(client.interrupts, 0)
    assert.equal(manager.getBackgroundTasks(request.conversationId).length, 1)
    assert.deepEqual(active.ends, [])
    assert.deepEqual(followup.ends, [])
    assert.deepEqual(newer.ends, newerWork === 'completed' ? [{ ok: true, reason: undefined }] : [])

    releaseConfig()
    if (activeDone) {
      client.push({ type: 'result', subtype: 'success', is_error: false, num_turns: 1 })
      await activeDone
    }
    if (newerDone && newerWork !== 'completed') {
      await waitUntil(() => client.sent.some((input) => input.text === 'New instruction'))
      client.push({ type: 'result', subtype: 'success', is_error: false, num_turns: 1 })
      await newerDone
    }
    if (newerWork === 'agent') {
      client.push({ type: 'result', subtype: 'success', is_error: false, num_turns: 1 })
      await waitUntil(() => followup.ends.length === 1)
    }
  })
}

test('a new request during retry shutdown supersedes the prepared retry', async (t) => {
  let finishShutdown!: () => void
  const shutdownGate = new Promise<void>((resolve) => { finishShutdown = resolve })
  const clients: FakeSdkClient[] = []
  const { manager } = managerWithFakes({
    createClient: () => {
      const client = new FakeSdkClient()
      if (clients.length === 0) {
        const start = client.start.bind(client)
        client.start = async function* () { yield* start(); await shutdownGate }
      }
      clients.push(client)
      return client
    },
    forkBeforePrompt: async () => ({ sessionId: 'prepared-fork' }),
  })
  t.after(async () => { finishShutdown(); await manager.closeAll() })
  const request = startRequest({ conversationId: 'refusal-shutdown-race' })
  request.request.messages[0].id = 'original-user'
  const original = manager.startTurn(turnOpts(request, recordingSink().sink))
  await waitUntil(() => clients[0]?.sent.length === 1)
  clients[0].push({ type: 'system', subtype: 'init', session_id: 'native-original' })
  clients[0].push({ type: 'system', subtype: 'model_refusal_no_fallback', content: 'Cannot answer.', refused_user_message_uuid: clients[0].sent[0].uuid })
  clients[0].push({ type: 'result', subtype: 'success', is_error: false, num_turns: 1 })
  await original
  const retry = startRequest({ conversationId: request.conversationId, text: 'Revised question' })
  retry.request.restartPolicy = 'replace-active'
  retry.request.replacesMessageId = 'original-user'
  const rejected = assert.rejects(manager.prepareRefusalRetry(retry), /session changed while preparing the retry/)
  await waitUntil(() => clients[0].closed)
  const newer = recordingSink()
  const newerDone = manager.startTurn(turnOpts(startRequest({ conversationId: request.conversationId, text: 'New instruction' }), newer.sink))
  await waitUntil(() => clients[1]?.sent.length === 1)
  finishShutdown()
  await rejected
  assert.equal(clients[1].closed, false)
  assert.deepEqual(newer.ends, [])
  clients[1].push({ type: 'result', subtype: 'success', is_error: false, num_turns: 1 })
  await newerDone
})

test('turn input materializes pasted text attachments into readable reference paths', async () => {
  const pastedText = [
    'out/main/chunks/browser-shell.js',
    'The pasted payload should be readable by Claude Code.',
    'This line proves the inline data URL was decoded.',
  ].join('\n')
  const request = startRequest({ conversationId: 'conv-pasted-text', text: 'Please inspect the pasted text.' })
  ;(request.request as { attachments?: unknown }).attachments = [
    {
      id: `pasted-text-${Math.random().toString(36).slice(2)}`,
      source: 'paste',
      attachmentKind: 'text',
      originalName: 'pasted-text.txt',
      mimeType: 'text/plain',
      size: Buffer.byteLength(pastedText),
      createdAt: 123,
      dataUrl: `data:text/plain;base64,${Buffer.from(pastedText).toString('base64')}`,
    },
  ]

  let materializedDir: string | null = null
  try {
    const input = await buildClaudeCodeTurnInput(request)
    const referenced = /^- (.+) \(pasted-text\.txt\)$/m.exec(input.text)
    assert.ok(referenced?.[1], `expected a referenced pasted-text path in:\n${input.text}`)
    materializedDir = dirname(referenced[1])
    assert.equal(await readFile(referenced[1], 'utf8'), pastedText)
    assert.match(input.text, /\[Attached Files\]/)
    assert.match(input.text, /The pasted payload should be readable by Claude Code\./)
    assert.equal(input.images.length, 0)
  } finally {
    if (materializedDir) await rm(materializedDir, { recursive: true, force: true })
  }
})

test('turn input includes file mentions and the full selected skill instructions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'radius-claude-selected-skill-'))
  const skillPath = join(root, 'SKILL.md')
  await writeFile(skillPath, [
    '---',
    'name: review',
    'description: Review code carefully.',
    '---',
    'Check the error path before approving.',
  ].join('\n'), 'utf8')

  try {
    const request = startRequest({ conversationId: 'conv-file-mentions', text: 'Inspect this.' })
    request.request.mentionContexts = [
      { kind: 'file', path: '/workspace/src/send.ts', label: 'send.ts' },
      { kind: 'browser-tab', path: 'browser-tab', label: 'Docs' },
      { kind: 'skill', path: skillPath, label: 'review' },
    ]

    const input = await buildClaudeCodeTurnInput(request)

    assert.match(input.text, /Referenced files:/)
    assert.match(input.text, /- \/workspace\/src\/send\.ts \(send\.ts\)/)
    assert.match(input.text, /\[Selected Skill Context\]/)
    assert.match(input.text, /## \/review/)
    assert.match(input.text, /Check the error path before approving\./)
    assert.match(input.text, new RegExp(skillPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    assert.doesNotMatch(input.text, /browser-tab/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('turn ends on result but the session and client survive', async () => {
  const { manager, clients, sessionIds } = managerWithFakes()
  const recorder = recordingSink()
  const request = startRequest({ conversationId: 'conv-1' })

  const turn = manager.startTurn(turnOpts(request, recorder.sink))
  await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)
  assert.equal(clients[0].sent[0].text, 'hello')

  clients[0].push({ type: 'result', subtype: 'success', is_error: false, session_id: 'claude-session-1' })
  await turn

  assert.deepEqual(recorder.ends, [{ ok: true, reason: undefined }])
  assert.equal(clients[0].closed, false)
  assert.equal(sessionIds.get('conv-1'), 'claude-session-1')
  await manager.closeAll()
})

test('steering forwards image blocks and rejects a closed input stream', async () => {
  const { manager, clients } = managerWithFakes()
  const recorder = recordingSink()
  const request = startRequest({ conversationId: 'conv-steer-image' })
  const turn = manager.startTurn(turnOpts(request, recorder.sink))
  await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)

  manager.steerTurn(request.requestId, 'Inspect this image.', [{
    type: 'image',
    mimeType: 'image/png',
    data: 'aW1hZ2U=',
  }])
  assert.deepEqual(clients[0].sent[1], {
    text: 'Inspect this image.',
    images: [{ mimeType: 'image/png', data: 'aW1hZ2U=' }],
    priority: 'now',
  })

  clients[0].closed = true
  assert.throws(
    () => manager.steerTurn(request.requestId, 'This must not disappear.'),
    /input stream rejected/,
  )
  clients[0].closed = false
  // Since 2.1.286 immediate inputs join the current turn, even when there
  // are several steers. There is only one final result for that turn.
  manager.steerTurn(request.requestId, 'Describe the colors too.')
  assert.deepEqual(recorder.ends, [])

  clients[0].push({
    type: 'assistant',
    message: { id: 'msg-steer-answer', content: [{ type: 'text', text: 'The image contains a screenshot.' }] },
    parent_tool_use_id: null,
  })
  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await turn
  assert.deepEqual(recorder.ends, [{ ok: true, reason: undefined }])
  assert.ok(recorder.events.some((event) =>
    event.kind === 'message.completed' && String(event.payload.text).includes('screenshot')))
  await manager.closeAll()
})

test('second turn reuses the live client and applies knob changes', async () => {
  const { manager, clients } = managerWithFakes()

  const first = recordingSink()
  const firstRequest = startRequest({ conversationId: 'conv-2' })
  const firstTurn = manager.startTurn(turnOpts(firstRequest, first.sink))
  await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)
  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await firstTurn

  const second = recordingSink()
  const secondRequest = startRequest({ conversationId: 'conv-2', text: 'again', model: 'claude-code/sonnet-5', chatMode: 'plan' })
  const secondTurn = manager.startTurn(turnOpts(secondRequest, second.sink))
  await waitUntil(() => clients[0].sent.length === 2)

  assert.equal(clients.length, 1)
  assert.deepEqual(clients[0].modelChanges, ['claude-sonnet-5'])
  assert.deepEqual(clients[0].permissionModeChanges, ['plan'])

  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await secondTurn
  await manager.closeAll()
})

test('switching into or out of a fallback-backed model restarts with the correct spawn options', async () => {
  const { manager, clients, clientOptions } = managerWithFakes()

  const first = recordingSink()
  const firstTurn = manager.startTurn(turnOpts(startRequest({ conversationId: 'conv-fallback-switch' }), first.sink))
  await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)
  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await firstTurn

  const fable = recordingSink()
  const fableTurn = manager.startTurn(turnOpts(startRequest({
    conversationId: 'conv-fallback-switch',
    text: 'use fable',
    model: 'claude-code/fable-5-1',
  }), fable.sink))
  await waitUntil(() => clients.length === 2 && clients[1].sent.length === 1)

  assert.equal(clients[0].closed, true)
  assert.deepEqual(clients[0].modelChanges, [])
  const fableOptions = clientOptions[1].sdkOptions as Record<string, unknown>
  assert.equal(fableOptions.model, 'claude-fable-5-1')
  assert.equal(fableOptions.fallbackModel, 'claude-opus-5')

  clients[1].push({ type: 'result', subtype: 'success', is_error: false })
  await fableTurn

  const sonnet = recordingSink()
  const sonnetTurn = manager.startTurn(turnOpts(startRequest({
    conversationId: 'conv-fallback-switch',
    text: 'use sonnet',
    model: 'claude-code/sonnet-5',
  }), sonnet.sink))
  await waitUntil(() => clients.length === 3 && clients[2].sent.length === 1)

  assert.equal(clients[1].closed, true)
  assert.deepEqual(clients[1].modelChanges, [])
  const sonnetOptions = clientOptions[2].sdkOptions as Record<string, unknown>
  assert.equal(sonnetOptions.model, 'claude-sonnet-5')
  assert.equal('fallbackModel' in sonnetOptions, false)

  clients[2].push({ type: 'result', subtype: 'success', is_error: false })
  await sonnetTurn
  await manager.closeAll()
})

test('switching between Fable models reuses the session when the fallback is unchanged', async () => {
  const { manager, clients } = managerWithFakes()

  const first = recordingSink()
  const firstTurn = manager.startTurn(turnOpts(startRequest({
    conversationId: 'conv-shared-fallback',
    model: 'claude-code/fable-5',
  }), first.sink))
  await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)
  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await firstTurn

  const second = recordingSink()
  const secondTurn = manager.startTurn(turnOpts(startRequest({
    conversationId: 'conv-shared-fallback',
    text: 'use fable 5.1',
    model: 'claude-code/fable-5-1',
  }), second.sink))
  await waitUntil(() => clients[0].sent.length === 2)

  assert.equal(clients.length, 1)
  assert.deepEqual(clients[0].modelChanges, ['claude-fable-5-1'])

  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await secondTurn
  await manager.closeAll()
})

test('switching to the Claude CLI model restarts without Radius model or tuning overrides', async () => {
  const { manager, clients, clientOptions } = managerWithFakes()

  const first = recordingSink()
  const firstTurn = manager.startTurn(turnOpts(startRequest({ conversationId: 'conv-native-model' }), first.sink))
  await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)
  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await firstTurn

  const second = recordingSink()
  const secondRequest = startRequest({
    conversationId: 'conv-native-model',
    text: 'use native settings',
    model: CLAUDE_CODE_CONFIGURED_RUNTIME_MODEL_ID,
  })
  const secondTurn = manager.startTurn(turnOpts(secondRequest, second.sink))
  await waitUntil(() => clients.length === 2 && clients[1].sent.length === 1)

  assert.equal(clients[0].closed, true)
  const sdkOptions = clientOptions[1].sdkOptions as Record<string, unknown>
  assert.equal('model' in sdkOptions, false)
  assert.equal('effort' in sdkOptions, false)
  assert.equal('thinking' in sdkOptions, false)
  assert.equal('settings' in sdkOptions, false)
  assert.equal('fallbackModel' in sdkOptions, false)

  clients[1].push({ type: 'result', subtype: 'success', is_error: false })
  await secondTurn
  await manager.closeAll()
})

test('a failed knob update restarts the session and attaches the turn to the replacement', async () => {
  const { manager, clients } = managerWithFakes()

  const first = recordingSink()
  const firstTurn = manager.startTurn(turnOpts(startRequest({ conversationId: 'conv-2b' }), first.sink))
  await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)
  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await firstTurn

  // The live setModel dies (wedged subprocess): the manager must restart and
  // attach the new turn to the REPLACEMENT session — attaching to the closed
  // original would hang the request forever (its pump is already done).
  clients[0].setModelError = new Error('subprocess gone')
  const second = recordingSink()
  const secondTurn = manager.startTurn(turnOpts(startRequest({ conversationId: 'conv-2b', text: 'again', model: 'claude-code/sonnet-5' }), second.sink))
  await waitUntil(() => clients.length === 2 && clients[1].sent.length === 1)
  assert.equal(clients[0].closed, true, 'the wedged session was stopped')
  assert.equal(clients[1].sent[0].text, 'again')

  clients[1].push({ type: 'result', subtype: 'success', is_error: false })
  await secondTurn
  assert.deepEqual(second.ends, [{ ok: true, reason: undefined }])
  await manager.closeAll()
})

test('a queued turn attaches after the running turn results', async () => {
  const { manager, clients } = managerWithFakes()

  const first = recordingSink()
  const second = recordingSink()
  const firstTurn = manager.startTurn(turnOpts(startRequest({ conversationId: 'conv-3', text: 'one' }), first.sink))
  await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)
  const secondTurn = manager.startTurn(turnOpts(startRequest({ conversationId: 'conv-3', text: 'two' }), second.sink))

  // The second turn queues: nothing sent until the first result lands.
  await new Promise((resolve) => setTimeout(resolve, 25))
  assert.equal(clients[0].sent.length, 1)

  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await firstTurn
  await waitUntil(() => clients[0].sent.length === 2)
  assert.equal(clients[0].sent[1].text, 'two')
  assert.equal(first.ends.length, 1)
  assert.equal(second.ends.length, 0)

  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await secondTurn
  assert.deepEqual(second.ends, [{ ok: true, reason: undefined }])
  await manager.closeAll()
})

/** A plain background command (local_bash kind): never holds the Radius turn. */
function pushBackgroundLaunch(client: FakeSdkClient, conversationTag: string): void {
  client.push({
    type: 'assistant',
    message: { id: `msg-${conversationTag}`, content: [{ type: 'tool_use', id: `bash-${conversationTag}`, name: 'Bash', input: { command: 'sleep 90', run_in_background: true, description: 'sleep then report' } }] },
    parent_tool_use_id: null,
  })
  client.push({ type: 'system', subtype: 'task_started', task_id: `task-${conversationTag}`, tool_use_id: `bash-${conversationTag}`, description: 'sleep then report', task_type: 'local_bash' })
}

/** A background Task-tool subagent: the agent kind that holds the turn open. */
function pushSubagentLaunch(client: FakeSdkClient, conversationTag: string): void {
  client.push({
    type: 'assistant',
    message: { id: `msg-${conversationTag}`, content: [{ type: 'tool_use', id: `agent-${conversationTag}`, name: 'Task', input: { description: 'audit then report', prompt: 'audit the repo', subagent_type: 'Explore', run_in_background: true } }] },
    parent_tool_use_id: null,
  })
  client.push({ type: 'system', subtype: 'task_started', task_id: `task-${conversationTag}`, tool_use_id: `agent-${conversationTag}`, description: 'audit then report', subagent_type: 'Explore' })
}

test('ambient SDK housekeeping tasks stay out of the task tray and never mint follow-up turns', async () => {
  const agentTurns: SinkRecorder[] = []
  const { manager, clients } = managerWithFakes({
    startAgentTurn: () => {
      const recorder = recordingSink()
      agentTurns.push(recorder)
      return { requestId: 'agent-req-ambient', runId: 'agent-run-ambient', sink: recorder.sink }
    },
  })

  const human = recordingSink()
  const turn = manager.startTurn(turnOpts(startRequest({ conversationId: 'conv-ambient' }), human.sink))
  await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)

  clients[0].push({
    type: 'system',
    subtype: 'task_started',
    task_id: 'task-ambient',
    description: 'SDK housekeeping',
    task_type: 'remote_agent',
    ambient: true,
  })
  await new Promise((resolve) => setTimeout(resolve, 25))
  assert.deepEqual(manager.getBackgroundTasks('conv-ambient'), [])
  assert.equal(human.events.length, 0)

  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await turn
  assert.deepEqual(human.ends, [{ ok: true, reason: undefined }])

  // Retain launch-time ambient classification even if a terminal frame omits it.
  clients[0].push({
    type: 'system',
    subtype: 'task_notification',
    task_id: 'task-ambient',
    status: 'completed',
    summary: 'done',
  })
  await new Promise((resolve) => setTimeout(resolve, 25))
  assert.equal(agentTurns.length, 0)
  assert.deepEqual(manager.getBackgroundTasks('conv-ambient'), [])
  await manager.closeAll()
})

test('turn holds open while background tasks run and completes when they drain', async () => {
  const { manager, clients } = managerWithFakes({
    startAgentTurn: () => {
      throw new Error('the held turn should receive the follow-up; no agent-initiated turn expected')
    },
  })

  const human = recordingSink()
  const turn = manager.startTurn(turnOpts(startRequest({ conversationId: 'conv-4' }), human.sink))
  await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)

  // Claude backgrounds a command mid-turn, answers, and the SDK turn ends —
  // but the Radius turn holds because the task is still running.
  pushSubagentLaunch(clients[0], 'conv4')
  await waitUntil(() => human.events.some((event) =>
    event.kind === 'tool.started' && String(event.payload.label).includes('Running in background')))
  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await new Promise((resolve) => setTimeout(resolve, 25))
  assert.equal(human.ends.length, 0, 'turn stays open while the task runs')
  assert.ok(
    !human.events.some((event) =>
      event.kind === 'system.notice' && String(event.payload.message).includes('Waiting')),
    'the hold is represented by the live task row, not a transcript notice',
  )

  // The task finishes: notification + auto-continuation stream into the SAME turn.
  clients[0].push({ type: 'system', subtype: 'task_notification', task_id: 'task-conv4', tool_use_id: 'agent-conv4', status: 'completed', summary: 'done', output_file: '/tmp/t.log' })
  clients[0].push({
    type: 'assistant',
    message: { id: 'msg-follow', content: [{ type: 'text', text: 'The background command finished.' }] },
    parent_tool_use_id: null,
  })
  clients[0].push({ type: 'result', subtype: 'success', is_error: false, origin: { kind: 'task-notification' } })
  await turn

  assert.deepEqual(human.ends, [{ ok: true, reason: undefined }])
  assert.ok(human.events.some((event) => event.kind === 'tool.completed'), 'task completion renders in the held turn')
  assert.ok(human.events.some((event) => event.kind === 'message.completed'), 'follow-up text renders in the held turn')
  await manager.closeAll()
})

test('stop while holding is total: tasks stop, rows cancel, and nothing follows up', async () => {
  const agentTurns: SinkRecorder[] = []
  const { manager, clients } = managerWithFakes({
    startAgentTurn: () => {
      const recorder = recordingSink()
      agentTurns.push(recorder)
      return {
        requestId: `agent-req-${agentTurns.length}`,
        runId: `agent-run-${agentTurns.length}`,
        sink: recorder.sink,
      }
    },
  })

  const human = recordingSink()
  const request = startRequest({ conversationId: 'conv-4b' })
  const turn = manager.startTurn(turnOpts(request, human.sink))
  await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)

  pushSubagentLaunch(clients[0], 'conv4b')
  await waitUntil(() => human.events.some((event) =>
    event.kind === 'tool.started' && String(event.payload.label).includes('Running in background')))
  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await new Promise((resolve) => setTimeout(resolve, 25))

  // User stop: the task is a work item of this turn, so it stops with it.
  manager.interruptTurn(request.requestId)
  await turn
  assert.deepEqual(human.ends, [{ ok: false, reason: 'aborted' }])
  assert.deepEqual(clients[0].stoppedTasks, ['task-conv4b'])
  assert.ok(
    human.events.some((event) =>
      event.kind === 'tool.completed' &&
      event.status === 'cancelled' &&
      String(event.payload.label).includes('Stopped background task')),
    'the task row completes as cancelled on the still-attached sink',
  )
  assert.equal(clients[0].closed, false, 'the session survives the stop')

  // The SDK's own late stopped-notification is tombstoned: no duplicate row,
  // no agent-initiated turn.
  clients[0].push({ type: 'system', subtype: 'task_notification', task_id: 'task-conv4b', tool_use_id: 'agent-conv4b', status: 'stopped' })
  // Stray top-level traffic after a stop must not mint either (suppression).
  clients[0].push({
    type: 'assistant',
    message: { id: 'msg-stray', content: [{ type: 'text', text: 'leftover frame' }] },
    parent_tool_use_id: null,
  })
  await new Promise((resolve) => setTimeout(resolve, 25))
  assert.equal(agentTurns.length, 0, 'no follow-up turn after a user stop')

  // The next human turn re-opens the conversation normally.
  const second = recordingSink()
  const secondTurn = manager.startTurn(turnOpts(startRequest({ conversationId: 'conv-4b', text: 'again' }), second.sink))
  await waitUntil(() => clients[0].sent.length === 2)
  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await secondTurn
  assert.deepEqual(second.ends, [{ ok: true, reason: undefined }])
  await manager.closeAll()
})

test('displacement keeps tasks alive; the next turn holds and absorbs the completion', async () => {
  const agentTurns: SinkRecorder[] = []
  const { manager, clients } = managerWithFakes({
    startAgentTurn: () => {
      const recorder = recordingSink()
      agentTurns.push(recorder)
      return {
        requestId: `agent-req-${agentTurns.length}`,
        runId: `agent-run-${agentTurns.length}`,
        sink: recorder.sink,
      }
    },
  })

  const human = recordingSink()
  const turn = manager.startTurn(turnOpts(startRequest({ conversationId: 'conv-4c' }), human.sink))
  await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)
  pushSubagentLaunch(clients[0], 'conv4c')
  await waitUntil(() => human.events.some((event) =>
    event.kind === 'tool.started' && String(event.payload.label).includes('Running in background')))
  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await new Promise((resolve) => setTimeout(resolve, 25))

  // A new human message steals the slot: the held turn ends as a quiet
  // success (not "You stopped"), and the task keeps running.
  const second = recordingSink()
  const secondTurn = manager.startTurn(turnOpts(startRequest({ conversationId: 'conv-4c', text: 'two' }), second.sink))
  await turn
  assert.deepEqual(human.ends, [{ ok: true, reason: undefined }])
  await waitUntil(() => clients[0].sent.length === 2)
  assert.equal(clients[0].stoppedTasks.length, 0, 'displacement does not stop background tasks')

  // The second turn's result lands while the task still runs, so it holds
  // too — the conversation's live task is a work item of whichever turn is
  // attached, and the completion streams into it (no agent-initiated turn).
  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await new Promise((resolve) => setTimeout(resolve, 25))
  assert.equal(second.ends.length, 0, 'second turn holds on the inherited task')

  clients[0].push({ type: 'system', subtype: 'task_notification', task_id: 'task-conv4c', tool_use_id: 'agent-conv4c', status: 'completed', summary: 'done' })
  clients[0].push({
    type: 'assistant',
    message: { id: 'msg-follow-c', content: [{ type: 'text', text: 'The background command finished.' }] },
    parent_tool_use_id: null,
  })
  clients[0].push({ type: 'result', subtype: 'success', is_error: false, origin: { kind: 'task-notification' } })
  await secondTurn
  assert.deepEqual(second.ends, [{ ok: true, reason: undefined }])
  assert.ok(second.events.some((event) => event.kind === 'tool.completed'))
  assert.ok(second.events.some((event) => event.kind === 'message.completed'))
  assert.equal(agentTurns.length, 0, 'the held turn absorbed the follow-up')
  await manager.closeAll()
})

test('subagent progress frames never mint an agent-initiated turn', async () => {
  const agentTurns: SinkRecorder[] = []
  const { manager, clients } = managerWithFakes({
    startAgentTurn: () => {
      const recorder = recordingSink()
      agentTurns.push(recorder)
      return {
        requestId: `agent-req-${agentTurns.length}`,
        runId: `agent-run-${agentTurns.length}`,
        sink: recorder.sink,
      }
    },
  })

  const human = recordingSink()
  const turn = manager.startTurn(turnOpts(startRequest({ conversationId: 'conv-4d' }), human.sink))
  await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)
  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await turn

  // Subagent traffic (parent_tool_use_id set) with no attached turn: no mint.
  clients[0].push({
    type: 'assistant',
    message: { id: 'msg-sub', content: [{ type: 'tool_use', id: 'sub-tool-1', name: 'Read', input: {} }] },
    parent_tool_use_id: 'agent-parent-1',
  })
  await new Promise((resolve) => setTimeout(resolve, 25))
  assert.equal(agentTurns.length, 0)

  // Top-level assistant traffic still mints.
  clients[0].push({
    type: 'assistant',
    message: { id: 'msg-top', content: [{ type: 'text', text: 'follow-up' }] },
    parent_tool_use_id: null,
  })
  await waitUntil(() => agentTurns.length === 1)
  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await waitUntil(() => agentTurns[0].ends.length === 1)
  await manager.closeAll()
})

test('idle sessions are reaped; sessions with running tasks are not', async () => {
  const { manager, clients } = managerWithFakes({ idleReapMs: 30 })

  // conv-5's turn errors out while its task runs — the one path that leaves
  // a running task with no attached turn (a success result would hold, and a
  // user stop would kill the task). The reaper must skip this session.
  const withTask = recordingSink()
  const taskRequest = startRequest({ conversationId: 'conv-5' })
  const taskTurn = manager.startTurn(turnOpts(taskRequest, withTask.sink))
  await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)
  clients[0].push({ type: 'system', subtype: 'task_started', task_id: 'task-5', description: 'watching' })
  clients[0].push({ type: 'result', subtype: 'success', is_error: true })
  await taskTurn

  const idle = recordingSink()
  const idleTurn = manager.startTurn(turnOpts(startRequest({ conversationId: 'conv-6' }), idle.sink))
  await waitUntil(() => clients.length === 2 && clients[1].sent.length === 1)
  clients[1].push({ type: 'result', subtype: 'success', is_error: false })
  await idleTurn

  await waitUntil(() => clients[1].closed)
  assert.equal(clients[0].closed, false, 'session with a running background task survives the reaper')
  await manager.closeAll()
  assert.equal(clients[0].closed, true)
})

test('cwd change restarts the session with a fresh client', async () => {
  const { manager, clients } = managerWithFakes()

  const first = recordingSink()
  const request = startRequest({ conversationId: 'conv-7' })
  const firstTurn = manager.startTurn(turnOpts(request, first.sink))
  await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)
  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await firstTurn

  const second = recordingSink()
  const secondRequest = startRequest({ conversationId: 'conv-7', text: 'other dir' })
  const secondTurn = manager.startTurn({ ...turnOpts(secondRequest, second.sink), cwd: '/tmp/elsewhere' })
  await waitUntil(() => clients.length === 2 && clients[1].sent.length === 1)
  assert.equal(clients[0].closed, true)

  // The restart notice names the actual cause and renders as a status line
  // (not a work item — a tool-less turn must not grow a "Worked" block).
  const notice = second.events.find((event) => event.kind === 'system.notice')
  assert.ok(notice, 'restart emits a system notice')
  assert.equal(notice.payload?.message, 'Restarted the Claude Code session for a new working directory.')
  assert.equal(notice.payload?.display, 'status')

  clients[1].push({ type: 'result', subtype: 'success', is_error: false })
  await secondTurn
  await manager.closeAll()
})

test('Radius product skill plugin changes restart the session and reach the SDK', async () => {
  const { manager, clients, clientOptions } = managerWithFakes()

  const first = recordingSink()
  const request = startRequest({ conversationId: 'conv-skill-restart' })
  const firstTurn = manager.startTurn({
    ...turnOpts(request, first.sink),
    radiusProductSkillPluginPaths: ['/opt/radius/skills/radius-introduction'],
  })
  await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)
  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await firstTurn

  const second = recordingSink()
  const secondRequest = startRequest({ conversationId: 'conv-skill-restart', text: 'continue' })
  const secondTurn = manager.startTurn({
    ...turnOpts(secondRequest, second.sink),
    radiusProductSkillPluginPaths: [
      '/opt/radius/skills/radius-introduction',
      '/opt/radius/skills/radius-cli',
    ],
  })
  await waitUntil(() => clients.length === 2 && clients[1].sent.length === 1)
  assert.equal(clients[0].closed, true)
  const sdkOptions = clientOptions[1].sdkOptions as {
    plugins?: Array<{ type: string; path: string; skipMcpDiscovery?: boolean }>
    skills?: string
  }
  assert.deepEqual(sdkOptions.plugins, [
    {
      type: 'local',
      path: '/opt/radius/skills/radius-introduction',
      skipMcpDiscovery: true,
    },
    {
      type: 'local',
      path: '/opt/radius/skills/radius-cli',
      skipMcpDiscovery: true,
    },
  ])
  assert.equal(sdkOptions.skills, 'all')
  const notice = second.events.find((event) => event.kind === 'system.notice')
  assert.equal(notice?.payload?.message, 'Restarted the Claude Code session for updated skills.')

  clients[1].push({ type: 'result', subtype: 'success', is_error: false })
  await secondTurn
  await manager.closeAll()
})

test('enabling bypass restarts the session with the SDK dangerous-bypass capability', async () => {
  const { manager, clients, clientOptions } = managerWithFakes()

  const first = recordingSink()
  const firstRequest = startRequest({ conversationId: 'conv-permission-restart', permissionMode: 'ask' })
  const firstTurn = manager.startTurn(turnOpts(firstRequest, first.sink))
  await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)
  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await firstTurn

  const second = recordingSink()
  const secondRequest = startRequest({
    conversationId: 'conv-permission-restart',
    text: 'continue with bypass',
    permissionMode: 'bypass',
  })
  const secondTurn = manager.startTurn(turnOpts(secondRequest, second.sink))
  await waitUntil(() => clients.length === 2 && clients[1].sent.length === 1)
  assert.equal(clients[0].closed, true)
  const sdkOptions = clientOptions[1].sdkOptions as {
    permissionMode?: string
    allowDangerouslySkipPermissions?: boolean
  }
  assert.equal(sdkOptions.permissionMode, 'bypassPermissions')
  assert.equal(sdkOptions.allowDangerouslySkipPermissions, true)
  const notice = second.events.find((event) => event.kind === 'system.notice')
  assert.equal(notice?.payload?.message, 'Restarted the Claude Code session for updated permission settings.')

  clients[1].push({ type: 'result', subtype: 'success', is_error: false })
  await secondTurn
  await manager.closeAll()
})

test('an env-only restart with nothing running stays out of the transcript', async () => {
  let env: Record<string, string> = { CLAUDE_CONFIG_DIR: '/tmp/claude-home' }
  const { manager, clients } = managerWithFakes({
    resolveNativeConfig: async () => ({ connected: true, mode: 'claude-config', env }) as never,
  })

  const first = recordingSink()
  const request = startRequest({ conversationId: 'conv-env' })
  const firstTurn = manager.startTurn(turnOpts(request, first.sink))
  await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)
  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await firstTurn

  // The HIPAA compatibility action turns off Claude Code beta headers between
  // turns. The session must restart because env is spawn-time, while the
  // conversation resumes seamlessly and the user sees no restart notice.
  env = { ...env, CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: '1' }
  const second = recordingSink()
  const secondRequest = startRequest({ conversationId: 'conv-env', text: 'after env change' })
  const secondTurn = manager.startTurn(turnOpts(secondRequest, second.sink))
  await waitUntil(() => clients.length === 2 && clients[1].sent.length === 1)
  assert.equal(clients[0].closed, true)

  const notice = second.events.find((event) => event.kind === 'system.notice')
  assert.equal(notice, undefined, 'an imperceptible restart must not emit a transcript notice')

  clients[1].push({ type: 'result', subtype: 'success', is_error: false })
  await secondTurn
  await manager.closeAll()
})

test('an env-only restart that kills a running background task names the casualty', async () => {
  let env: Record<string, string> = { CLAUDE_CONFIG_DIR: '/tmp/claude-home' }
  const { manager, clients } = managerWithFakes({
    resolveNativeConfig: async () => ({ connected: true, mode: 'claude-config', env }) as never,
  })

  // An errored turn leaves its started task running with no attached turn
  // (same setup as the reaper test) — the restart will kill that task.
  const first = recordingSink()
  const request = startRequest({ conversationId: 'conv-env-task' })
  const firstTurn = manager.startTurn(turnOpts(request, first.sink))
  await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)
  clients[0].push({ type: 'system', subtype: 'task_started', task_id: 'task-env', description: 'dev server' })
  clients[0].push({ type: 'result', subtype: 'success', is_error: true })
  await firstTurn

  env = { ...env, ANTHROPIC_API_KEY: 'sk-late-arrival' }
  const second = recordingSink()
  const secondRequest = startRequest({ conversationId: 'conv-env-task', text: 'after env change' })
  const secondTurn = manager.startTurn(turnOpts(secondRequest, second.sink))
  await waitUntil(() => clients.length === 2 && clients[1].sent.length === 1)
  assert.equal(clients[0].closed, true)

  const notice = second.events.find((event) => event.kind === 'system.notice')
  assert.ok(notice, 'a restart that stops a background task emits a system notice')
  assert.equal(
    notice.payload?.message,
    'Restarted the Claude Code session to apply updated environment settings (stopped background task: dev server).',
  )
  assert.equal(notice.payload?.display, 'status')

  clients[1].push({ type: 'result', subtype: 'success', is_error: false })
  await secondTurn
  await manager.closeAll()
})

test('env churn outside the Claude allowlist does not restart the session', async () => {
  let env: Record<string, string> = { CLAUDE_CONFIG_DIR: '/tmp/claude-home', PATH: '/usr/bin' }
  const { manager, clients } = managerWithFakes({
    resolveNativeConfig: async () => ({ connected: true, mode: 'claude-config', env }) as never,
  })

  const first = recordingSink()
  const request = startRequest({ conversationId: 'conv-env-churn' })
  const firstTurn = manager.startTurn(turnOpts(request, first.sink))
  await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)
  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await firstTurn

  // Unrelated process.env churn inside Radius must not recycle a healthy session.
  env = { ...env, PATH: '/usr/bin:/opt/homebrew/bin', SOME_FEATURE_FLAG: '1' }
  const second = recordingSink()
  const secondRequest = startRequest({ conversationId: 'conv-env-churn', text: 'after unrelated churn' })
  const secondTurn = manager.startTurn(turnOpts(secondRequest, second.sink))
  await waitUntil(() => clients.length === 1 && clients[0].sent.length === 2)
  assert.equal(clients[0].closed, false, 'the session survives unrelated env churn')
  assert.equal(second.events.find((event) => event.kind === 'system.notice'), undefined)

  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await secondTurn
  await manager.closeAll()
})

test('abort interrupts without closing; the result ends the turn as aborted', async () => {
  const { manager, clients } = managerWithFakes()

  const recorder = recordingSink()
  const request = startRequest({ conversationId: 'conv-8' })
  const turn = manager.startTurn(turnOpts(request, recorder.sink))
  await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)

  manager.interruptTurn(request.requestId)
  await waitUntil(() => clients[0].interrupts === 1)
  assert.equal(clients[0].closed, false)

  clients[0].push({ type: 'result', subtype: 'success', is_error: true })
  await turn
  assert.deepEqual(recorder.ends, [{ ok: false, reason: 'aborted' }])
  assert.equal(clients[0].closed, false, 'session survives the user Stop')
  await manager.closeAll()
})

test('a terminal task_updated does not release the hold; only task_notification settles', async () => {
  const agentTurns: SinkRecorder[] = []
  const { manager, clients } = managerWithFakes({
    startAgentTurn: () => {
      const recorder = recordingSink()
      agentTurns.push(recorder)
      return { requestId: 'agent-req-x', runId: 'agent-run-x', sink: recorder.sink }
    },
  })

  const human = recordingSink()
  const turn = manager.startTurn(turnOpts(startRequest({ conversationId: 'conv-4e' }), human.sink))
  await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)
  pushSubagentLaunch(clients[0], 'conv4e')
  await waitUntil(() => human.events.some((event) =>
    event.kind === 'tool.started' && String(event.payload.label).includes('Running in background')))
  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await new Promise((resolve) => setTimeout(resolve, 25))

  // The SDK emits a terminal task_updated up to ~1s BEFORE the
  // task_notification; a follow-up result landing in that window must not
  // release the hold (observed live: updated T+0ms, result T+896ms,
  // notification T+898ms — the turn ended and orphaned the follow-up).
  clients[0].push({ type: 'system', subtype: 'task_updated', task_id: 'task-conv4e', patch: { status: 'completed', end_time: 1 } })
  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await new Promise((resolve) => setTimeout(resolve, 25))
  assert.equal(human.ends.length, 0, 'turn stays held between task_updated and task_notification')

  clients[0].push({ type: 'system', subtype: 'task_notification', task_id: 'task-conv4e', tool_use_id: 'agent-conv4e', status: 'completed', summary: 'done' })
  clients[0].push({
    type: 'assistant',
    message: { id: 'msg-follow-e', content: [{ type: 'text', text: 'The background command finished.' }] },
    parent_tool_use_id: null,
  })
  clients[0].push({ type: 'result', subtype: 'success', is_error: false, origin: { kind: 'task-notification' } })
  await turn
  assert.deepEqual(human.ends, [{ ok: true, reason: undefined }])
  assert.ok(human.events.some((event) => event.kind === 'message.completed'), 'follow-up streamed into the held turn')
  assert.equal(agentTurns.length, 0, 'no orphaned agent-initiated turn')
  await manager.closeAll()
})

test('a leaked hold releases after the grace window when no follow-up ever arrives', async () => {
  const agentTurns: SinkRecorder[] = []
  const { manager, clients } = managerWithFakes({
    holdReleaseGraceMs: 50,
    startAgentTurn: () => {
      const recorder = recordingSink()
      agentTurns.push(recorder)
      return { requestId: 'agent-req-leak', runId: 'agent-run-leak', sink: recorder.sink }
    },
  })

  const human = recordingSink()
  const turn = manager.startTurn(turnOpts(startRequest({ conversationId: 'conv-leak' }), human.sink))
  await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)
  pushSubagentLaunch(clients[0], 'convleak')
  await waitUntil(() => human.events.some((event) =>
    event.kind === 'tool.started' && String(event.payload.label).includes('Running in background')))
  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await new Promise((resolve) => setTimeout(resolve, 25))
  assert.equal(human.ends.length, 0, 'turn holds while the task runs')

  // Resumable async subagents can settle with a notification and then go
  // idle without the SDK's usual follow-up + result. The grace backstop must
  // finish the held turn instead of leaving the composer stuck on stop.
  clients[0].push({ type: 'system', subtype: 'task_notification', task_id: 'task-convleak', tool_use_id: 'agent-convleak', status: 'completed', summary: 'done' })
  await turn
  assert.deepEqual(human.ends, [{ ok: true, reason: undefined }])
  assert.equal(agentTurns.length, 0, 'no orphaned agent-initiated turn')
  await manager.closeAll()
})

test('a background command never holds the turn: notification-only completion mints a tool-style follow-up', async () => {
  const agentTurns: SinkRecorder[] = []
  const { manager, clients } = managerWithFakes({
    startAgentTurn: () => {
      const recorder = recordingSink()
      agentTurns.push(recorder)
      return { requestId: 'agent-req-cmd', runId: 'agent-run-cmd', sink: recorder.sink }
    },
  })

  const human = recordingSink()
  const turn = manager.startTurn(turnOpts(startRequest({ conversationId: 'conv-cmd' }), human.sink))
  await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)
  pushBackgroundLaunch(clients[0], 'convcap')
  await waitUntil(() => human.events.some((event) =>
    event.kind === 'tool.started' && String(event.payload?.label).includes('Running in background')))

  // A plain background command (local_bash) can be a daemon that never exits
  // — a dev server, a `while true` watcher — so "still running" must not keep
  // the Working ticker alive: the result ends the Radius turn deterministically.
  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await turn
  assert.deepEqual(human.ends, [{ ok: true, reason: undefined }])

  // If the command does finish later, its notification arrives with no
  // attached turn and re-enters the conversation as an agent-initiated turn.
  // Claude currently marks the terminal frame skip_transcript even though
  // the launch was visible. Launch-time visibility must still mint the
  // follow-up turn.
  clients[0].push({ type: 'system', subtype: 'task_notification', task_id: 'task-convcap', tool_use_id: 'bash-convcap', status: 'completed', summary: 'done', skip_transcript: true })
  await waitUntil(() => agentTurns.length === 1)
  assert.ok(agentTurns[0].events.some((event) =>
    event.kind === 'tool.completed'
    && String(event.payload?.label).includes('Finished in background: sleep then report')),
  'the reactivated turn gets a canonical tool completion row')
  assert.equal(
    agentTurns[0].events.some((event) =>
      event.kind === 'message.completed'
      && String(event.payload?.text).includes('Background task finished:')),
    false,
    'the tool completion is not duplicated as synthetic assistant prose',
  )
  await waitUntil(() => agentTurns[0].ends.length === 1)
  assert.deepEqual(agentTurns[0].ends, [{ ok: true, reason: undefined }])
  await manager.closeAll()
})

test('a background command with a Claude follow-up renders one tool completion plus provider text', async () => {
  const agentTurns: SinkRecorder[] = []
  const { manager, clients } = managerWithFakes({
    startAgentTurn: () => {
      const recorder = recordingSink()
      agentTurns.push(recorder)
      return { requestId: 'agent-req-cmd-follow', runId: 'agent-run-cmd-follow', sink: recorder.sink }
    },
  })

  const human = recordingSink()
  const turn = manager.startTurn(turnOpts(startRequest({ conversationId: 'conv-cmd-follow' }), human.sink))
  await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)
  pushBackgroundLaunch(clients[0], 'convcapfollow')
  await waitUntil(() => human.events.some((event) =>
    event.kind === 'tool.started' && String(event.payload?.label).includes('Running in background')))

  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await turn

  clients[0].push({
    type: 'system',
    subtype: 'task_notification',
    task_id: 'task-convcapfollow',
    tool_use_id: 'bash-convcapfollow',
    status: 'completed',
    summary: 'done',
  })
  await waitUntil(() => agentTurns.length === 1)
  clients[0].push({
    type: 'assistant',
    message: { id: 'msg-follow-command', content: [{ type: 'text', text: 'LIVE60_REACTIVATED: LIVE60_DONE' }] },
    parent_tool_use_id: null,
  })
  clients[0].push({ type: 'result', subtype: 'success', is_error: false, origin: { kind: 'task-notification' } })
  await waitUntil(() => agentTurns[0].ends.length === 1)

  assert.ok(agentTurns[0].events.some((event) =>
    event.kind === 'tool.completed'
    && String(event.payload?.label).includes('Finished in background: sleep then report')))
  const assistantMessages = agentTurns[0].events.filter((event) => event.kind === 'message.completed')
  assert.equal(assistantMessages.length, 1, 'only Claude\'s real follow-up renders as assistant prose')
  assert.equal(assistantMessages[0]?.payload?.text, 'LIVE60_REACTIVATED: LIVE60_DONE')
  await manager.closeAll()
})

test('live background task snapshots outlive the chat turn and clear on SDK terminal state', async () => {
  const { manager, clients } = managerWithFakes()
  const snapshots: Array<ReturnType<typeof manager.getBackgroundTasks>> = []
  const unsubscribe = manager.subscribeBackgroundTasks((snapshot) => {
    if (snapshot.conversationId === 'conv-registry') snapshots.push(snapshot.tasks)
  })

  const human = recordingSink()
  const turn = manager.startTurn(turnOpts(startRequest({ conversationId: 'conv-registry' }), human.sink))
  await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)
  pushBackgroundLaunch(clients[0], 'convregistry')
  await waitUntil(() => manager.getBackgroundTasks('conv-registry').length === 1)

  const [running] = manager.getBackgroundTasks('conv-registry')
  assert.equal(running.provider, 'claude-code')
  assert.equal(running.taskId, 'task-convregistry')
  assert.equal(running.description, 'sleep then report')
  assert.equal(running.kind, 'local_bash')
  assert.equal(running.isSubagent, false)
  assert.ok(running.startedAt > 0)

  clients[0].push({
    type: 'system',
    subtype: 'task_progress',
    task_id: 'task-convregistry',
    tool_use_id: 'bash-convregistry',
    description: 'sleep then report',
    summary: 'Waiting for the process',
  })
  await waitUntil(() => manager.getBackgroundTasks('conv-registry')[0]?.lastActivity === 'Waiting for the process')

  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await turn
  assert.equal(manager.getBackgroundTasks('conv-registry').length, 1, 'ending the chat turn does not end the SDK task')

  clients[0].push({
    type: 'system',
    subtype: 'task_notification',
    task_id: 'task-convregistry',
    tool_use_id: 'bash-convregistry',
    status: 'completed',
    summary: 'done',
    skip_transcript: true,
  })
  await waitUntil(() => manager.getBackgroundTasks('conv-registry').length === 0)
  assert.ok(snapshots.some((tasks) => tasks.length === 1), 'subscribers receive the live task')
  assert.deepEqual(snapshots.at(-1), [], 'subscribers receive terminal removal')

  unsubscribe()
  await manager.closeAll()
})

test('task tray stop: stopTask settles via the SDK notification and reports the terminal status', async () => {
  const { manager, clients } = managerWithFakes({ stopSettleTimeoutMs: 2_000 })

  const human = recordingSink()
  const turn = manager.startTurn(turnOpts(startRequest({ conversationId: 'conv-stop' }), human.sink))
  await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)
  pushBackgroundLaunch(clients[0], 'convstop')
  await waitUntil(() => human.events.some((event) =>
    event.kind === 'tool.started' && String(event.payload?.label).includes('Running in background')))
  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await turn

  const stopPromise = manager.stopBackgroundTask('conv-stop', 'task-convstop')
  await waitUntil(() => clients[0].stoppedTasks.includes('task-convstop'))
  clients[0].push({ type: 'system', subtype: 'task_notification', task_id: 'task-convstop', tool_use_id: 'bash-convstop', status: 'stopped' })
  assert.equal(await stopPromise, 'stopped')
  await manager.closeAll()
})

test('task tray stop edge cases: unreachable session/task, already-terminal race, unconfirmed timeout', async () => {
  const { manager, clients } = managerWithFakes({ stopSettleTimeoutMs: 120 })

  assert.equal(await manager.stopBackgroundTask('conv-nowhere', 'task-x'), 'unreachable', 'no session for the conversation')

  const human = recordingSink()
  const turn = manager.startTurn(turnOpts(startRequest({ conversationId: 'conv-stop2' }), human.sink))
  await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)
  pushBackgroundLaunch(clients[0], 'convstop2')
  pushBackgroundLaunch(clients[0], 'convstop2b')
  await waitUntil(() => human.events.filter((event) =>
    event.kind === 'tool.started' && String(event.payload?.label).includes('Running in background')).length >= 2)
  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await turn

  assert.equal(await manager.stopBackgroundTask('conv-stop2', 'task-untracked'), 'unreachable', 'session does not track the task')

  // Race: the task finishes on its own before the user's stop lands — the
  // write-once registry reports what actually happened, never 'stopped'.
  // (skip_transcript keeps the sessionless notification from minting a turn.)
  clients[0].push({ type: 'system', subtype: 'task_notification', task_id: 'task-convstop2', tool_use_id: 'bash-convstop2', status: 'completed', summary: 'done', skip_transcript: true })
  await new Promise((resolve) => setTimeout(resolve, 25))
  assert.equal(await manager.stopBackgroundTask('conv-stop2', 'task-convstop2'), 'completed')

  // Unconfirmed: a task whose stop never produces a terminal notification
  // must settle as timeout, not pretend the task died.
  assert.equal(await manager.stopBackgroundTask('conv-stop2', 'task-convstop2b'), 'timeout')
  assert.ok(clients[0].stoppedTasks.includes('task-convstop2b'), 'the stop was still sent to the SDK')
  await manager.closeAll()
})

test('a stray system frame between the notification and a missing follow-up does not defuse the grace backstop', async () => {
  const agentTurns: SinkRecorder[] = []
  const { manager, clients } = managerWithFakes({
    holdReleaseGraceMs: 80,
    startAgentTurn: () => {
      const recorder = recordingSink()
      agentTurns.push(recorder)
      return { requestId: 'agent-req-stray', runId: 'agent-run-stray', sink: recorder.sink }
    },
  })

  const human = recordingSink()
  const turn = manager.startTurn(turnOpts(startRequest({ conversationId: 'conv-stray' }), human.sink))
  await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)
  pushSubagentLaunch(clients[0], 'convstray')
  await waitUntil(() => human.events.some((event) =>
    event.kind === 'tool.started' && String(event.payload?.label).includes('Running in background')))
  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await new Promise((resolve) => setTimeout(resolve, 25))
  assert.equal(human.ends.length, 0, 'turn holds while the task runs')

  clients[0].push({ type: 'system', subtype: 'task_notification', task_id: 'task-convstray', tool_use_id: 'agent-convstray', status: 'completed', summary: 'done' })
  await new Promise((resolve) => setTimeout(resolve, 10))
  // Only follow-up traffic (assistant/stream/user/result) hands the release
  // back to the result path; a bookkeeping frame must leave the backstop
  // armed, or the hold leaks forever when the follow-up never arrives.
  clients[0].push({ type: 'system', subtype: 'status', status: 'compacting' })
  await turn
  assert.deepEqual(human.ends, [{ ok: true, reason: undefined }])
  assert.equal(agentTurns.length, 0, 'no orphaned agent-initiated turn')
  await manager.closeAll()
})

test('subagent permission prompts surface with attribution and fail closed on timeout', async () => {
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
    subagentPermissionTimeoutMs: 50,
  })

  const human = recordingSink()
  const request = startRequest({ conversationId: 'conv-perm', permissionMode: 'manual' })
  const turn = manager.startTurn(turnOpts(request, human.sink))
  await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)
  // Register the asking task so the card is attributed to it.
  clients[0].push({ type: 'system', subtype: 'task_started', task_id: 'agent-sub-123', tool_use_id: 'agent-launch-1', description: 'survey repo', task_type: 'local_agent' })
  await waitUntil(() => human.events.some((event) => event.kind === 'tool.started'))

  const sdkOptions = capturedOptions[0].sdkOptions as {
    canUseTool: (
      toolName: string,
      input: Record<string, unknown>,
      options: { toolUseID: string; agentID?: string },
    ) => Promise<{ behavior: string; message?: string }>
  }
  // The prompt surfaces like a main-agent permission card (attributed), and —
  // because a pending permission parks the CLI's whole session — it must fail
  // closed on the deadline instead of awaiting an unanswered card forever.
  const decision = await sdkOptions.canUseTool('Bash', { command: 'ls -la /' }, {
    toolUseID: 'sub-tool-1',
    agentID: 'agent-sub-123',
  })
  assert.equal(decision.behavior, 'deny')
  assert.match(String(decision.message), /did not answer/)
  const prompt = human.events.find((event) => {
    const request = (event.payload as { request?: { summary?: unknown } }).request
    return typeof request?.summary === 'string' && request.summary.includes('Background agent')
  })
  assert.ok(prompt, 'permission prompt event carries subagent attribution')
  const promptSummary = String((prompt?.payload as { request?: { summary?: unknown } }).request?.summary)
  assert.ok(promptSummary.includes('survey repo'))
  assert.ok(human.events.some((event) => event.kind === 'permission.expired'
    && event.payload.permissionId === prompt.payload.permissionId && event.payload.toolId === 'sub-tool-1'))
  const resolution = human.events.find((event) =>
    event.kind === 'tool.completed' && String(event.payload.label).startsWith('Denied (no answer)'))
  assert.ok(resolution, 'the pending card is closed out explicitly')
  assert.equal(resolution?.payload.toolId, 'sub-tool-1')

  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await new Promise((resolve) => setTimeout(resolve, 25))
  manager.interruptTurn(request.requestId)
  await turn
  await manager.closeAll()
})

test('the hold appends a trailing wait row and settlement completes it before the follow-up', async () => {
  const { manager, clients } = managerWithFakes({
    startAgentTurn: () => {
      throw new Error('the held turn should receive the follow-up; no agent-initiated turn expected')
    },
  })

  const human = recordingSink()
  const turn = manager.startTurn(turnOpts(startRequest({ conversationId: 'conv-wait' }), human.sink))
  await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)
  pushSubagentLaunch(clients[0], 'convwait')
  await waitUntil(() => human.events.some((event) =>
    event.kind === 'tool.started' && String(event.payload.label).includes('Running in background')))

  // SDK turn ends with the task still running: the hold begins and the wait
  // row is the trailing explanation for the still-playing send button.
  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await waitUntil(() => human.events.some((event) =>
    String(event.payload.toolId ?? '').startsWith('claude-bgwait-')))
  const waitRow = human.events.find((event) =>
    String(event.payload.toolId ?? '').startsWith('claude-bgwait-'))
  assert.equal(waitRow?.kind, 'tool.started')
  assert.equal(waitRow?.payload.label, 'Waiting on background task: audit then report')
  assert.equal((waitRow?.payload.tool as { background?: boolean }).background, true)
  assert.equal(human.ends.length, 0)

  // Settlement completes the wait row (no dangling spinner), then the
  // follow-up streams and the turn ends.
  clients[0].push({ type: 'system', subtype: 'task_notification', task_id: 'task-convwait', tool_use_id: 'agent-convwait', status: 'completed', summary: 'done', output_file: '/tmp/t.log' })
  clients[0].push({
    type: 'assistant',
    message: { id: 'msg-follow-wait', content: [{ type: 'text', text: 'The background command finished.' }] },
    parent_tool_use_id: null,
  })
  clients[0].push({ type: 'result', subtype: 'success', is_error: false, origin: { kind: 'task-notification' } })
  await turn

  assert.deepEqual(human.ends, [{ ok: true, reason: undefined }])
  const waitCompleted = human.events.find((event) =>
    event.kind === 'tool.completed' && String(event.payload.toolId ?? '').startsWith('claude-bgwait-'))
  assert.ok(waitCompleted, 'the wait row completes when the task settles')
  assert.equal(waitCompleted?.payload.label, 'Finished in background: audit then report')
  await manager.closeAll()
})

test('displacement closes the held turn wait row as continuing in background', async () => {
  const { manager, clients } = managerWithFakes({
    startAgentTurn: () => null,
  })

  const human = recordingSink()
  const turn = manager.startTurn(turnOpts(startRequest({ conversationId: 'conv-wait2' }), human.sink))
  await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)
  pushSubagentLaunch(clients[0], 'convwait2')
  await waitUntil(() => human.events.some((event) =>
    event.kind === 'tool.started' && String(event.payload.label).includes('Running in background')))
  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await waitUntil(() => human.events.some((event) =>
    String(event.payload.toolId ?? '').startsWith('claude-bgwait-')))

  // A new human message steals the slot; the held turn must close its wait
  // row before ending so no running spinner is left in a finished transcript.
  const second = recordingSink()
  const secondTurn = manager.startTurn(turnOpts(startRequest({ conversationId: 'conv-wait2', text: 'two' }), second.sink))
  await turn
  const closed = human.events.find((event) =>
    event.kind === 'tool.completed' && String(event.payload.toolId ?? '').startsWith('claude-bgwait-'))
  assert.ok(closed, 'displaced held turn completes its wait row')
  assert.equal(closed?.payload.label, 'Continuing in background')
  assert.deepEqual(human.ends, [{ ok: true, reason: undefined }])

  await waitUntil(() => clients[0].sent.length === 2)
  clients[0].push({ type: 'system', subtype: 'task_notification', task_id: 'task-convwait2', tool_use_id: 'agent-convwait2', status: 'completed', summary: 'done' })
  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await secondTurn
  await manager.closeAll()
})

test('user stop while holding cancels the wait row with the task rows', async () => {
  const { manager, clients } = managerWithFakes({ startAgentTurn: () => null })
  const human = recordingSink()
  const request = startRequest({ conversationId: 'conv-wait3' })
  const turn = manager.startTurn(turnOpts(request, human.sink))
  await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)
  pushSubagentLaunch(clients[0], 'convwait3')
  await waitUntil(() => human.events.some((event) =>
    event.kind === 'tool.started' && String(event.payload.label).includes('Running in background')))
  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await waitUntil(() => human.events.some((event) =>
    String(event.payload.toolId ?? '').startsWith('claude-bgwait-')))

  manager.interruptTurn(request.requestId)
  await turn
  const waitCancelled = human.events.find((event) =>
    event.kind === 'tool.completed' &&
    String(event.payload.toolId ?? '').startsWith('claude-bgwait-'))
  assert.ok(waitCancelled)
  assert.equal(waitCancelled?.status, 'cancelled')
  assert.equal(waitCancelled?.payload.label, 'Stopped background tasks')
  await manager.closeAll()
})

test('late steers keep the sink attached only while the CLI reports queued input', async () => {
  const { manager, clients } = managerWithFakes()
  const recorder = recordingSink()
  const request = startRequest({ conversationId: 'conv-late-steer' })
  const turn = manager.startTurn(turnOpts(request, recorder.sink))
  await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)
  manager.steerTurn(request.requestId, 'A late instruction.')
  manager.steerTurn(request.requestId, 'Another late instruction.')
  clients[0].push({ type: 'result', subtype: 'success', is_error: false, queued_turn_count: 2 })
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.deepEqual(recorder.ends, [])
  // Both queued sends can be consumed by this one answer/result.
  clients[0].push({ type: 'assistant', parent_tool_use_id: null, message: { id: 'late-answer', content: [{ type: 'text', text: 'Both instructions received.' }] } })
  clients[0].push({ type: 'result', subtype: 'success', is_error: false, queued_turn_count: 0 })
  await turn
  assert.deepEqual(recorder.ends, [{ ok: true, reason: undefined }])
  assert.ok(recorder.events.some((event) => event.kind === 'message.completed' && event.payload.text === 'Both instructions received.'))
  await manager.closeAll()
})

test('an error ends its turn despite queued input and subsequent output gets a new turn', async (t) => {
  const continuation = recordingSink()
  let continuationCount = 0
  const { manager, clients } = managerWithFakes({
    startAgentTurn: () => {
      continuationCount += 1
      return { requestId: 'queued-continuation', runId: 'queued-continuation-run', sink: continuation.sink }
    },
  })
  t.after(() => manager.closeAll())
  const failed = recordingSink()
  const request = startRequest({ conversationId: 'queued-error' })
  const done = manager.startTurn(turnOpts(request, failed.sink))
  await waitUntil(() => clients[0]?.sent.length === 1)
  manager.steerTurn(request.requestId, 'Queued instruction')
  clients[0].push({ type: 'result', subtype: 'error_during_execution', is_error: true, queued_turn_count: 1, errors: ['Execution failed'] })
  await waitUntil(() => failed.ends.length === 1)
  await done
  assert.deepEqual(failed.ends, [{ ok: false, reason: 'error' }])
  assert.ok(failed.events.some((event) => event.kind === 'turn.error'))
  const failedEvents = [...failed.events]
  clients[0].push({ type: 'assistant', message: { id: 'queued-answer', content: [{ type: 'text', text: 'Queued answer' }] } })
  clients[0].push({ type: 'result', subtype: 'success', is_error: false, queued_turn_count: 0, result: 'Queued answer', num_turns: 1 })
  await waitUntil(() => continuation.ends.length === 1)
  assert.equal(continuationCount, 1)
  assert.deepEqual(failed.events, failedEvents)
  assert.deepEqual(failed.ends, [{ ok: false, reason: 'error' }])
  assert.ok(continuation.events.some((event) => event.payload.text === 'Queued answer'))
  assert.deepEqual(continuation.ends, [{ ok: true, reason: undefined }])
})

test('coalesced background acknowledgements cannot complete the attached turn early', async () => {
  const { manager, clients } = managerWithFakes()
  const recorder = recordingSink()
  const request = startRequest({ conversationId: 'conv-background-ack' })
  const turn = manager.startTurn(turnOpts(request, recorder.sink))
  await waitUntil(() => clients.length === 1 && clients[0].sent.length === 1)
  clients[0].push({ type: 'result', subtype: 'success', is_error: false, num_turns: 0, result: '', origin: { kind: 'task-notification' } })
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.deepEqual(recorder.ends, [])
  clients[0].push({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, result: 'Done.' })
  await turn
  assert.equal(recorder.ends.length, 1)
  await manager.closeAll()
})

test('the SDK pump captures native subagents across turns and keeps resumed runs live through stale receipts', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'claude-native-ui-'))
  const subagentStore = new SubagentStore(root)
  const { manager, clients, clientOptions } = managerWithFakes({ subagentStore })
  t.after(async () => { await manager.closeAll(); await rm(root, { recursive: true, force: true }) })
  const request = startRequest({ conversationId: 'native-ui' })
  const first = recordingSink()
  const firstTurn = manager.startTurn(turnOpts(request, first.sink))
  await waitUntil(() => clients[0]?.sent.length === 1)
  assert.equal((clientOptions[0].sdkOptions as { forwardSubagentText?: boolean }).forwardSubagentText, true)
  const push = (message: Record<string, unknown>) => clients[0].push({ session_id: 'native-session', ...message })
  const begin = (run: string, tool: string) => {
    push({ type: 'assistant', message: { id: `message-${tool}`, content: [{ type: 'tool_use', name: 'Agent', id: tool, input: { description: 'Native UI review' } }] } })
    push({ type: 'system', subtype: 'task_started', task_id: 'child', run_id: run, tool_use_id: tool, task_type: 'local_agent', subagent_type: 'general-purpose', description: 'Native UI review' })
  }
  begin('001', 'launch')
  push({ type: 'assistant', agent_id: 'child', parent_tool_use_id: 'launch', message: { id: 'child-answer', content: [{ type: 'text', text: 'FIRST_CHILD_ANSWER' }] } })
  push({ type: 'system', subtype: 'task_notification', task_id: 'child', run_id: '001', status: 'completed' })
  push({ type: 'result', subtype: 'success', is_error: false })
  await firstTurn
  assert.equal(first.events.filter(event => event.payload.toolName === 'ClaudeSubagentActivity').length, 2)
  assert.ok(!first.events.some(event => event.payload.text === 'FIRST_CHILD_ANSWER'))
  const second = recordingSink()
  const nextRequest = startRequest({ conversationId: 'native-ui' })
  const secondTurn = manager.startTurn(turnOpts(nextRequest, second.sink))
  await waitUntil(() => clients[0]?.sent.length === 2)
  begin('002', 'resume')
  push({ type: 'system', subtype: 'task_notification', task_id: 'child', run_id: '001', status: 'completed' })
  push({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'child', run_id: '001', task_type: 'local_agent', description: 'Stale task' }] })
  push({ type: 'assistant', agent_id: 'child', parent_tool_use_id: 'resume', message: { id: 'second-answer', content: [{ type: 'text', text: 'SECOND_CHILD_ANSWER' }] } })
  const id = 'claude:native-session:child'
  await waitUntil(() => JSON.stringify(subagentStore.read('native-ui', id)).includes('SECOND_CHILD_ANSWER'))
  assert.equal(subagentStore.read('native-ui', id).detail?.status, 'running')
  assert.equal(manager.getBackgroundTasks('native-ui').length, 1)
  assert.equal(subagentStore.read('native-ui', id).detail?.runs.length, 2)
  manager.interruptTurn(nextRequest.requestId)
  push({ type: 'result', subtype: 'success', is_error: false })
  await secondTurn
  assert.equal(subagentStore.read('native-ui', id).detail?.status, 'interrupted')
  assert.ok(second.events.some(event => event.payload.toolName === 'ClaudeSubagentActivity' && event.payload.args?.activity === 'interrupted'))
})

test('unexpected SDK closure emits interrupted child lifecycle before ending the parent sink', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'claude-native-close-'))
  const subagentStore = new SubagentStore(root)
  const { manager, clients } = managerWithFakes({ subagentStore })
  t.after(async () => { await manager.closeAll(); await rm(root, { recursive: true, force: true }) })
  const recorder = recordingSink()
  const request = startRequest({ conversationId: 'closing' })
  const turn = manager.startTurn(turnOpts(request, recorder.sink))
  await waitUntil(() => clients[0]?.sent.length === 1)
  clients[0].push({ type: 'system', session_id: 'native', subtype: 'task_started', task_id: 'child', run_id: '001',
    tool_use_id: 'launch', task_type: 'local_agent', subagent_type: 'general-purpose', description: 'Interrupted audit' })
  await waitUntil(() => subagentStore.read('closing').agents.length === 1)
  const end = recorder.sink.end
  recorder.sink.end = payload => {
    assert.ok(recorder.events.some(event => event.payload.toolName === 'ClaudeSubagentActivity' && event.payload.args?.activity === 'interrupted'))
    end(payload)
  }
  clients[0].close()
  await turn
  assert.equal(subagentStore.read('closing').agents[0]?.status, 'interrupted')
})

function requestNamingAPage(conversationId: string): BrowserShellChatStartRequest {
  const request = startRequest({ conversationId, text: 'and the second paragraph?' })
  ;(request.request as { resolvedTabAttachments?: unknown }).resolvedTabAttachments = [{
    descriptor: { kind: 'browser-tab', tabId: 'tab:42', tabIds: ['tab:42'], url: 'https://example.test/article' },
    canonicalUrl: 'https://example.test/article',
    urlTransformHash: 'deadbeef',
    title: 'Article',
    contentMarkdown: 'The quarterly figures are in the table below.',
    methods: ['generic'],
    conversionStrategy: 'convertHTMLToMarkdown',
    linkStyle: 'text',
    fetchedAt: 0,
    truncated: false,
    // An earlier turn of this conversation delivered it.
    alreadyProvided: true,
  }]
  return request
}

test('a resumed Claude session is only reminded of a page it was already given', async (t) => {
  const { manager, clients, sessionIds } = managerWithFakes()
  t.after(() => manager.closeAll())
  sessionIds.set('page-resumed', 'claude-session-1')
  const turn = manager.startTurn(turnOpts(requestNamingAPage('page-resumed'), recordingSink().sink))
  await waitUntil(() => clients[0]?.sent.length === 1)

  assert.match(clients[0].sent[0].text, /1\. Article — https:\/\/example\.test\/article \[unchanged since it was provided earlier in this conversation\]/)
  assert.doesNotMatch(clients[0].sent[0].text, /quarterly figures/)
  clients[0].push({ type: 'result', subtype: 'success', is_error: false, result: 'done', num_turns: 1 })
  await turn
})

test('a Claude session with nothing to resume is given the page itself', async (t) => {
  const { manager, clients } = managerWithFakes()
  t.after(() => manager.closeAll())
  const turn = manager.startTurn(turnOpts(requestNamingAPage('page-fresh'), recordingSink().sink))
  await waitUntil(() => clients[0]?.sent.length === 1)

  assert.match(clients[0].sent[0].text, /1\. Article — https:\/\/example\.test\/article\n```markdown\nThe quarterly figures are in the table below\.\n```/)
  assert.doesNotMatch(clients[0].sent[0].text, /unchanged since/)
  clients[0].push({ type: 'result', subtype: 'success', is_error: false, result: 'done', num_turns: 1 })
  await turn
})

test('remote spawn names the pinned runtime and never leaves the model to the other Mac\'s settings', { skip: process.platform !== 'darwin' }, async () => {
  const previous = process.env.RADIUS_CLAUDE_REMOTE_TARGET
  process.env.RADIUS_CLAUDE_REMOTE_TARGET = 'mini'
  try {
    const { manager, clients, clientOptions } = managerWithFakes()
    const configured = manager.startTurn(turnOpts(
      startRequest({ conversationId: 'remote-configured', model: CLAUDE_CODE_CONFIGURED_RUNTIME_MODEL_ID }),
      recordingSink().sink,
    ))
    await waitUntil(() => clients.length === 1)
    const picked = manager.startTurn(turnOpts(
      startRequest({ conversationId: 'remote-picked', model: 'claude-code/sonnet-5-5' }),
      recordingSink().sink,
    ))
    await waitUntil(() => clients.length === 2)
    const [first, second] = clientOptions as Array<{ remote?: { target: string; pinned?: { version: string; executable: string } }; sdkOptions: { model?: string } }>
    assert.equal(first.remote?.target, 'mini')
    assert.match(first.remote?.pinned?.version ?? '', /^\d+\.\d+\.\d+$/)
    assert.equal(first.remote?.pinned?.executable, 'package/claude')
    assert.equal(first.sdkOptions.model, 'claude-opus-5-5')
    assert.equal(second.sdkOptions.model, 'claude-sonnet-5-5')
    await manager.closeAll()
    await Promise.allSettled([configured, picked])
  } finally {
    if (previous === undefined) delete process.env.RADIUS_CLAUDE_REMOTE_TARGET
    else process.env.RADIUS_CLAUDE_REMOTE_TARGET = previous
  }
})

test('without remote spawn, "use my Claude settings" still passes no model', async () => {
  const { manager, clients, clientOptions } = managerWithFakes()
  const done = manager.startTurn(turnOpts(
    startRequest({ conversationId: 'local-configured', model: CLAUDE_CODE_CONFIGURED_RUNTIME_MODEL_ID }),
    recordingSink().sink,
  ))
  await waitUntil(() => clients.length === 1)
  const options = clientOptions[0] as { remote?: unknown; sdkOptions: { model?: string } }
  assert.equal(options.remote, undefined)
  assert.equal(options.sdkOptions.model, undefined)
  await manager.closeAll()
  await Promise.allSettled([done])
})

test('an open chat follows the Other Macs switch: the tool appears when it is turned on and moves are refused once it is off', async () => {
  const sessionId = '77777777-2222-4333-8444-555555555555'
  let otherMacs = false
  const remoteSessions = new ClaudeCodeRemoteSessions({
    listHosts: () => [{ name: 'mini', target: 'dev@mini.local' }],
    prepareHost: async () => ({ home: '/Users/dev', arch: 'arm64', installed: false }),
    resolveAuth: async () => ({ env: { CLAUDE_CODE_OAUTH_TOKEN: 'tok' }, source: 'stored-token' }),
    folderExists: async () => true,
    pinnedPlan: () => ({ agentId: 'claude-code', label: 'Claude Code', version: '0.3.312', executable: 'package/claude', downloads: {} }),
    connectionFor: () => ({ program: 'ssh', args: ['-T', 'dev@mini.local'] }),
  })
  const { manager, clients, clientOptions } = managerWithFakes({
    remoteSessions,
    remotePreferences: async () => ({ otherMacs, lendSignIn: false }),
  })
  type Options = {
    sdkOptions: { resume?: string; mcpServers?: Record<string, { instance: { _registeredTools: Record<string, { handler: (input: Record<string, unknown>, extra: unknown) => Promise<{ isError?: boolean; content: Array<{ text: string }> }> }> } }> }
  }
  const workspace = (index: number) => (clientOptions[index] as unknown as Options).sdkOptions.mcpServers?.radius_workspace
  const turn = async (index: number, text: string): Promise<void> => {
    const done = manager.startTurn(turnOpts(startRequest({ conversationId: 'switch-me', text }), recordingSink().sink))
    await waitUntil(() => clients.length === index + 1 && clients[index].sent.length > 0)
    clients[index].push({ type: 'system', subtype: 'init', session_id: sessionId })
    clients[index].push({ type: 'result', subtype: 'success', is_error: false, session_id: sessionId })
    await done
  }

  // Off: local folder switching is still attached, but remote hosts are not advertised and remote moves are refused.
  await turn(0, 'hello')
  const localOnlyTool = workspace(0)?.instance._registeredTools.switch_workspace
  assert.ok(localOnlyTool)
  const offRefused = await localOnlyTool.handler({ machine: 'mini', path: '/Users/dev/app' }, {})
  assert.equal(offRefused.isError, true)
  assert.match(offRefused.content[0].text, /Working on other Macs is turned off/)

  // Turned on in Settings: the next turn of the same chat resumes with the remote hosts advertised.
  otherMacs = true
  await turn(1, 'now move')
  assert.equal(clients[0].closed, true)
  assert.equal((clientOptions[1] as unknown as Options).sdkOptions.resume, sessionId)
  const tool = workspace(1)?.instance._registeredTools.switch_workspace
  assert.ok(tool, 'the chat that was already open can now move')

  // Turned off while that session still holds the tool: asking to leave is refused, coming home is not.
  otherMacs = false
  const refused = await tool.handler({ machine: 'mini', path: '/Users/dev/app' }, {})
  assert.equal(refused.isError, true)
  assert.match(refused.content[0].text, /Working on other Macs is turned off/)
  assert.match((await tool.handler({ machine: 'local' }, {})).content[0].text, /already on this Mac/)

  // And the turn after that runs without remote hosts again (local switching still works, remote moves refused).
  await turn(2, 'still here')
  const toolAfterOff = workspace(2)?.instance._registeredTools.switch_workspace
  assert.ok(toolAfterOff)
  assert.equal((await toolAfterOff.handler({ machine: 'mini', path: '/Users/dev/app' }, {})).isError, true)
  await manager.closeAll()
})

test('the move tool is offered even with zero existing hosts when Cloud Macs are enabled', async () => {
  const sessionId = '22222222-3333-4444-5555-666666666666'
  let cloudEnabled = true
  const remoteSessions = new ClaudeCodeRemoteSessions({
    listHosts: () => [],
    cloudMacsEnabled: () => cloudEnabled,
    ensureCloudHost: async () => ({
      name: 'Cloud Mac (ab12)',
      target: 'cloud:vm_0123456789abcdef01234567',
      cloudVmId: 'vm_0123456789abcdef01234567',
      cloudVmState: 'running',
    }),
  })
  const { manager, clients, clientOptions } = managerWithFakes({
    remoteSessions,
    remotePreferences: async () => ({ otherMacs: true, lendSignIn: false }),
  })
  const workspace = (index: number) => (clientOptions[index] as unknown as {
    sdkOptions: { mcpServers?: { radius_workspace?: { instance: { _registeredTools: { switch_workspace?: { description?: string } } } } } }
  }).sdkOptions.mcpServers?.radius_workspace

  const turn = async (index: number, text: string) => {
    const done = manager.startTurn(turnOpts(startRequest({ conversationId: 'cloud-empty', text }), recordingSink().sink))
    await waitUntil(() => clients.length === index + 1 && clients[index].sent.length > 0)
    clients[index].push({ type: 'system', subtype: 'init', session_id: sessionId })
    clients[index].push({ type: 'result', subtype: 'success', is_error: false, session_id: sessionId })
    await done
  }

  await turn(0, 'spin up a cloud mac')
  const tool = workspace(0)?.instance._registeredTools.switch_workspace
  assert.ok(tool, 'switch_workspace is attached with 0 hosts when Cloud Macs are enabled')
  assert.match(tool.description ?? '', /"Cloud Mac" \(Radius Cloud Mac, spins up a new managed Cloud Mac on demand\)/)

  // Turning Cloud Macs off keeps local folder switching attached, while removing Cloud Mac destinations.
  cloudEnabled = false
  await turn(1, 'local only now')
  const localOnlyTool = workspace(1)?.instance._registeredTools.switch_workspace
  assert.ok(localOnlyTool, 'switch_workspace remains available for local folder moves')
  assert.doesNotMatch(localOnlyTool.description ?? '', /Radius Cloud Mac, spins up a new managed Cloud Mac on demand/)
  await manager.closeAll()
})

test('the model moves its own session to another Mac and back: checked first, moved when its turn ends, resumed there', async () => {
  const previous = process.env.RADIUS_CLAUDE_REMOTE_WORKSPACES
  process.env.RADIUS_CLAUDE_REMOTE_WORKSPACES = '1'
  try {
    const sessionId = '11111111-2222-4333-8444-555555555555'
    const moved: Array<{ id: string; from: string; to: string }> = []
    const pulls: string[] = []
    const where = (side: { place: { name: string } | null; cwd: string }): string => `${side.place?.name ?? 'here'}:${side.cwd}`
    const remoteSessions = new ClaudeCodeRemoteSessions({
      listHosts: () => [{ name: 'mini', target: 'dev@mini.local' }],
      prepareHost: async () => ({ home: '/Users/dev', arch: 'arm64', installed: false }),
      resolveAuth: async () => ({ env: { CLAUDE_CODE_OAUTH_TOKEN: 'tok' }, source: 'stored-token' }),
      mirrorFolder: async (from, to) => { if (from.place) pulls.push(`${from.place.name}:${from.folder} -> ${to.folder}`) },
      copyTranscript: async (id, from, to) => { moved.push({ id, from: where(from), to: where(to) }) },
      folderExists: async (_place, folder) => folder === '/Users/dev/app' || folder === '/Users/dev',
      foldersNear: async (_place, _folder, home) => ({ folder: home, names: ['app'] }),
      pinnedPlan: () => ({ agentId: 'claude-code', label: 'Claude Code', version: '0.3.312', executable: 'package/claude', downloads: {} }),
      connectionFor: () => ({ program: 'ssh', args: ['-T', 'dev@mini.local'] }),
      attachmentRoot: () => '/nowhere/chat-attachments',
      memoryRoot: async (cwd) => cwd,
      attachmentNames: async () => [],
    })
    const agentTurns: Array<{ reason: string; recorder: SinkRecorder }> = []
    const { manager, clients, clientOptions } = managerWithFakes({
      remoteSessions,
      startAgentTurn: (args) => {
        const recorder = recordingSink()
        agentTurns.push({ reason: args.reason, recorder })
        return { requestId: `agent-req-${agentTurns.length}`, runId: `agent-run-${agentTurns.length}`, sink: recorder.sink }
      },
    })
    type Options = {
      remote?: { cwd?: string; target: string; settings?: Record<string, unknown> }
      sdkOptions: { resume?: string; mcpServers: Record<string, { instance: { _registeredTools: Record<string, { description: string; handler: (input: Record<string, unknown>, extra: unknown) => Promise<{ isError?: boolean; content: Array<{ text: string }> }> }> } }> }
    }
    const options = (index: number): Options => clientOptions[index] as unknown as Options
    const tool = (index: number) => options(index).sdkOptions.mcpServers.radius_workspace.instance._registeredTools.switch_workspace

    const human = recordingSink()
    const first = manager.startTurn(turnOpts(startRequest({ conversationId: 'move-me', text: 'Go work on the mini' }), human.sink))
    await waitUntil(() => clients.length === 1)
    clients[0].push({ type: 'system', subtype: 'init', session_id: sessionId })
    assert.equal(options(0).remote, undefined)
    assert.match(tool(0).description, /Machines: "local" \(the Mac Radius runs on\), "mini"\./)

    // A destination that cannot work is refused while the session keeps running here.
    const refused = await tool(0).handler({ machine: 'mini', path: '/Users/dev/nope' }, {})
    assert.equal(refused.isError, true)
    assert.equal(
      refused.content[0].text,
      'There is no folder /Users/dev/nope on mini. The home folder there is /Users/dev; it has these folders: app. Leave the path out to start in the home folder.',
    )
    const here = await tool(0).handler({ machine: 'local' }, {})
    assert.match(here.content[0].text, /already on this Mac/)

    // No folder named: the session would start in that Mac's home folder, and the reply says where that is.
    const home = await tool(0).handler({ machine: 'mini' }, {})
    assert.equal(home.isError, false)
    assert.match(home.content[0].text, /The move to mini:\/Users\/dev is scheduled/)

    const scheduled = await tool(0).handler({ machine: 'mini', path: '/Users/dev/app' }, {})
    assert.equal(scheduled.isError, false)
    assert.match(scheduled.content[0].text, /The move to mini:\/Users\/dev\/app is scheduled/)
    // Nothing moves under the tool call: the process is replaced only after the model's turn ends.
    assert.equal(clients.length, 1)
    assert.equal(clients[0].closed, false)
    assert.equal(moved.length, 0)

    clients[0].push({ type: 'result', subtype: 'success', is_error: false, session_id: sessionId })
    await waitUntil(() => clients.length === 2)
    assert.equal(clients[0].closed, true)
    // The move is part of the turn that asked for it: that turn is still open, and no second one is started.
    assert.deepEqual(human.ends, [])
    assert.equal(agentTurns.length, 0)
    assert.deepEqual(moved, [{ id: sessionId, from: 'here:/tmp', to: 'mini:/Users/dev/app' }])
    assert.equal(options(1).remote?.cwd, '/Users/dev/app')
    assert.equal(options(1).remote?.target, 'dev@mini.local')
    assert.equal(options(1).sdkOptions.resume, sessionId)
    await waitUntil(() => clients[1].sent.length === 1)
    assert.match(clients[1].sent[0].text, /This session now runs on mini:\/Users\/dev\/app/)
    // On a Mac that is not signed in to the person's account their connectors are gone: not news for every move.
    assert.match(clients[1].sent[0].text, /Connectors and tools that were signed in on the Mac Radius runs on may be missing here.* do not mention that unless the task needs one of them\./)
    assert.match(tool(1).description, /This session is now on: mini, in \/Users\/dev\/app\./)
    // Asked for the Mac it is already on, with no folder: there is nowhere to go.
    const same = await tool(1).handler({ machine: 'mini' }, {})
    assert.equal(same.isError, true)
    assert.match(same.content[0].text, /already on mini:\/Users\/dev\/app/)
    // The transcript shows the move as one row of that turn: live while it happens, then where it went.
    const moveEvents = human.events.filter((event) => event.payload?.toolName === 'mcp__radius_workspace__switch_workspace')
    // Progress stages ("Copying session", ...) update the same row while the move runs.
    const isStage = (event: (typeof moveEvents)[number]) => (event.raw as { reason?: string } | undefined)?.reason === 'workspace-move-stage'
    assert.ok(moveEvents.some(isStage))
    const moveRows = moveEvents.filter((event) => !isStage(event))
    assert.deepEqual(moveRows.map((event) => [event.kind, event.status]), [['tool.started', 'running'], ['tool.completed', 'completed']])
    assert.equal(moveRows[0].payload?.toolId, moveRows[1].payload?.toolId)
    const landed = moveRows[1].payload?.result as { success?: { text?: string; move?: { state?: string } } }
    assert.equal(landed.success?.move?.state, 'moved')
    assert.match(landed.success?.text ?? '', /^From this Mac:\/tmp\nTo mini:\/Users\/dev\/app\nTook \d+\.\d s$/)
    assert.equal(human.events.some((event) => event.kind === 'system.notice' && JSON.stringify(event).includes('Moved the Claude Code session')), false)

    // Coming back: memory written there is pulled home, and the transcript returns to this Mac.
    const back = await tool(1).handler({ machine: 'local' }, {})
    assert.equal(back.isError, false)
    clients[1].push({ type: 'result', subtype: 'success', is_error: false, session_id: sessionId })
    await waitUntil(() => clients.length === 3)
    assert.ok(pulls.some((pull) => pull.startsWith('mini:/Users/dev/.radius/remote-claude/memory/')))
    assert.deepEqual(moved[1], { id: sessionId, from: 'mini:/Users/dev/app', to: 'here:/tmp' })
    assert.equal(options(2).remote, undefined)
    assert.equal(options(2).sdkOptions.resume, sessionId)
    await waitUntil(() => clients[2].sent.length === 1)
    assert.match(clients[2].sent[0].text, /This session now runs on this Mac:\/tmp/)
    assert.doesNotMatch(clients[2].sent[0].text, /Connectors/, 'back home they are there again, so nothing is said')
    // Two moves later it is still the person's one turn, and it ends when the model is done at home.
    assert.deepEqual(human.ends, [])
    clients[2].push({ type: 'result', subtype: 'success', is_error: false, session_id: sessionId })
    await first
    assert.deepEqual(human.ends, [{ ok: true, reason: undefined }])
    assert.equal(agentTurns.length, 0)
    await manager.closeAll()
  } finally {
    if (previous === undefined) delete process.env.RADIUS_CLAUDE_REMOTE_WORKSPACES
    else process.env.RADIUS_CLAUDE_REMOTE_WORKSPACES = previous
  }
})

test('a move that fails leaves the session where it was and tells the model why', async () => {
  const previous = process.env.RADIUS_CLAUDE_REMOTE_WORKSPACES
  process.env.RADIUS_CLAUDE_REMOTE_WORKSPACES = '1'
  try {
    const sessionId = '11111111-2222-4333-8444-555555555555'
    const remoteSessions = new ClaudeCodeRemoteSessions({
      listHosts: () => [{ name: 'mini', target: 'dev@mini.local' }],
      prepareHost: async () => ({ home: '/Users/dev', arch: 'arm64', installed: false }),
      resolveAuth: async () => ({ env: { CLAUDE_CODE_OAUTH_TOKEN: 'tok' }, source: 'stored-token' }),
      mirrorFolder: async () => {},
      copyTranscript: async () => { throw new Error('Could not write the conversation where it will run: disk full') },
      folderExists: async () => true,
      pinnedPlan: () => ({ agentId: 'claude-code', label: 'Claude Code', version: '0.3.312', executable: 'package/claude', downloads: {} }),
      connectionFor: () => ({ program: 'ssh', args: ['dev@mini.local'] }),
      attachmentRoot: () => '/nowhere/chat-attachments',
      memoryRoot: async (cwd) => cwd,
      attachmentNames: async () => [],
    })
    const { manager, clients, clientOptions } = managerWithFakes({
      remoteSessions,
      startAgentTurn: () => ({ requestId: 'agent-req', runId: 'agent-run', sink: recordingSink().sink }),
    })
    const human = recordingSink()
    const first = manager.startTurn(turnOpts(startRequest({ conversationId: 'move-fails' }), human.sink))
    await waitUntil(() => clients.length === 1)
    clients[0].push({ type: 'system', subtype: 'init', session_id: sessionId })
    const server = (clientOptions[0] as unknown as { sdkOptions: { mcpServers: Record<string, { instance: { _registeredTools: Record<string, { handler: (input: Record<string, unknown>, extra: unknown) => Promise<unknown> }> } }> } }).sdkOptions.mcpServers.radius_workspace
    await server.instance._registeredTools.switch_workspace.handler({ machine: 'mini', path: '/Users/dev/app' }, {})
    clients[0].push({ type: 'result', subtype: 'success', is_error: false, session_id: sessionId })
    await waitUntil(() => clients.length === 2)
    assert.equal((clientOptions[1] as { remote?: unknown }).remote, undefined)
    await waitUntil(() => clients[1].sent.length === 1)
    assert.match(clients[1].sent[0].text, /The move to mini:\/Users\/dev\/app failed: Could not write the conversation where it will run: disk full/)
    assert.match(clients[1].sent[0].text, /still on this Mac:\/tmp/)
    // Same turn, still open; its move row says the move did not happen.
    assert.deepEqual(human.ends, [])
    const moveEvents = human.events.filter((event) => event.payload?.toolName === 'mcp__radius_workspace__switch_workspace')
    // Progress stages ("Copying session", ...) update the same row while the move runs.
    const isStage = (event: (typeof moveEvents)[number]) => (event.raw as { reason?: string } | undefined)?.reason === 'workspace-move-stage'
    assert.ok(moveEvents.some(isStage))
    const moveRows = moveEvents.filter((event) => !isStage(event))
    assert.deepEqual(moveRows.map((event) => [event.kind, event.status]), [['tool.started', 'running'], ['tool.completed', 'failed']])
    // It opens to why, so the person can see what to fix.
    assert.equal(
      (moveRows[1].payload?.result as { error?: { message?: string } }).error?.message,
      'Could not move the Claude Code session to mini:/Users/dev/app. Could not write the conversation where it will run: disk full. This session is still on this Mac:/tmp.',
    )
    clients[1].push({ type: 'result', subtype: 'success', is_error: false, session_id: sessionId })
    await first
    assert.deepEqual(human.ends, [{ ok: true, reason: undefined }])
    await manager.closeAll()
  } finally {
    if (previous === undefined) delete process.env.RADIUS_CLAUDE_REMOTE_WORKSPACES
    else process.env.RADIUS_CLAUDE_REMOTE_WORKSPACES = previous
  }
})

function movingRemote(overrides: ConstructorParameters<typeof ClaudeCodeRemoteSessions>[0] = {}): ClaudeCodeRemoteSessions {
  return new ClaudeCodeRemoteSessions({
    listHosts: () => [{ name: 'mini', target: 'dev@mini.local' }],
    prepareHost: async () => ({ home: '/Users/dev', arch: 'arm64', installed: false }),
    resolveAuth: async () => ({ env: { CLAUDE_CODE_OAUTH_TOKEN: 'tok' }, source: 'stored-token' }),
    mirrorFolder: async () => {},
    copyTranscript: async () => {},
    folderExists: async () => true,
    pinnedPlan: () => ({ agentId: 'claude-code', label: 'Claude Code', version: '0.3.312', executable: 'package/claude', downloads: {} }),
    connectionFor: () => ({ program: 'ssh', args: ['dev@mini.local'] }),
    attachmentRoot: () => '/nowhere/chat-attachments',
    memoryRoot: async (cwd) => cwd,
    attachmentNames: async () => [],
    ...overrides,
  })
}

type MoveOptions = {
  remote?: { cwd?: string }
  sdkOptions: { resume?: string; mcpServers: Record<string, { instance: { _registeredTools: Record<string, { handler: (input: Record<string, unknown>, extra: unknown) => Promise<{ isError?: boolean; content: Array<{ text: string }> }> }> } }> }
}

async function withWorkspaces(run: () => Promise<void>): Promise<void> {
  const previous = process.env.RADIUS_CLAUDE_REMOTE_WORKSPACES
  process.env.RADIUS_CLAUDE_REMOTE_WORKSPACES = '1'
  try {
    await run()
  } finally {
    if (previous === undefined) delete process.env.RADIUS_CLAUDE_REMOTE_WORKSPACES
    else process.env.RADIUS_CLAUDE_REMOTE_WORKSPACES = previous
  }
}

test('a message sent while the session is moving waits for the move and runs at the destination', async () => {
  await withWorkspaces(async () => {
    const sessionId = '11111111-2222-4333-8444-555555555555'
    let releaseCopy: () => void = () => {}
    const copying = new Promise<void>((resolve) => { releaseCopy = resolve })
    const { manager, clients, clientOptions } = managerWithFakes({
      remoteSessions: movingRemote({ copyTranscript: async () => { await copying } }),
      startAgentTurn: () => ({ requestId: 'agent-req', runId: 'agent-run', sink: recordingSink().sink }),
    })
    const options = (index: number): MoveOptions => clientOptions[index] as unknown as MoveOptions
    const first = manager.startTurn(turnOpts(startRequest({ conversationId: 'move-race' }), recordingSink().sink))
    await waitUntil(() => clients.length === 1)
    clients[0].push({ type: 'system', subtype: 'init', session_id: sessionId })
    const tool = options(0).sdkOptions.mcpServers.radius_workspace.instance._registeredTools.switch_workspace
    await tool.handler({ machine: 'mini', path: '/Users/dev/app' }, {})
    clients[0].push({ type: 'result', subtype: 'success', is_error: false, session_id: sessionId })
    await waitUntil(() => clients[0].closed)

    // The transcript is still being copied when the person sends another message.
    const impatient = recordingSink()
    const second = manager.startTurn(turnOpts(startRequest({ conversationId: 'move-race', text: 'Are you there yet?' }), impatient.sink))
    await new Promise((resolve) => setTimeout(resolve, 60))
    assert.equal(clients.length, 1, 'nothing restarts where the session is leaving')
    // A second request to move while one is in flight is refused.
    assert.match((await tool.handler({ machine: 'local' }, {})).content[0].text, /no longer running|already moving/)

    releaseCopy()
    await waitUntil(() => clients.length >= 2)
    assert.equal(options(1).remote?.cwd, '/Users/dev/app')
    assert.equal(options(1).sdkOptions.resume, sessionId)
    // The turn that moved tells the model it has arrived; the person's message follows it in the same session.
    await waitUntil(() => clients[1].sent.length === 1)
    assert.match(clients[1].sent[0].text, /This session now runs on mini/)
    clients[1].push({ type: 'result', subtype: 'success', is_error: false, session_id: sessionId })
    await first
    await waitUntil(() => clients[1].sent.some((sent) => sent.text.includes('Are you there yet?')))
    assert.equal(clients.length, 2, 'one process at the destination, shared by both turns')
    await manager.closeAll()
    await Promise.allSettled([second])
  })
})

test('a destination that never starts gives the session back to where it was, and the model hears why', async () => {
  await withWorkspaces(async () => {
    const sessionId = '11111111-2222-4333-8444-555555555555'
    let failSpawn = false
    const { manager, clients, clientOptions } = managerWithFakes({
      // Checked and reachable when the move is requested; copying skills and memory then fails at start.
      remoteSessions: movingRemote({
        mirrorFolder: async (_from, to) => { if (failSpawn && to.place) throw new Error('Could not write /Users/dev/.radius/remote-claude/memory: disk full') },
      }),
      startAgentTurn: () => ({ requestId: `agent-req-${Math.random()}`, runId: 'agent-run', sink: recordingSink().sink }),
    })
    const options = (index: number): MoveOptions => clientOptions[index] as unknown as MoveOptions
    const human = recordingSink()
    const first = manager.startTurn(turnOpts(startRequest({ conversationId: 'move-reverts' }), human.sink))
    await waitUntil(() => clients.length === 1)
    clients[0].push({ type: 'system', subtype: 'init', session_id: sessionId })
    await options(0).sdkOptions.mcpServers.radius_workspace.instance._registeredTools.switch_workspace.handler({ machine: 'mini', path: '/Users/dev/app' }, {})
    failSpawn = true
    clients[0].push({ type: 'result', subtype: 'success', is_error: false, session_id: sessionId })
    await waitUntil(() => clients[0].closed)
    // The turn that asked for the move ends with the failure, and its row never says "moved".
    await first
    assert.equal(clients.length, 1, 'no process started at the destination')
    assert.equal(human.ends.length, 1)
    assert.equal(human.ends[0].ok, false)
    assert.equal(human.events.some((event) => event.kind === 'tool.completed' && event.payload?.toolName === 'mcp__radius_workspace__switch_workspace'), false)

    // The next message runs where the session was, and begins with what happened.
    failSpawn = false
    const next = manager.startTurn(turnOpts(startRequest({ conversationId: 'move-reverts', text: 'What happened?' }), recordingSink().sink))
    await waitUntil(() => clients.length === 2)
    assert.equal(options(1).remote, undefined)
    assert.equal(options(1).sdkOptions.resume, sessionId)
    await waitUntil(() => clients[1].sent.length === 1)
    assert.match(clients[1].sent[0].text, /^\[Radius\] The move to mini:\/Users\/dev\/app failed: .*disk full/)
    assert.match(clients[1].sent[0].text, /still on this Mac:\/tmp/)
    assert.match(clients[1].sent[0].text, /What happened\?$/)
    await manager.closeAll()
    await Promise.allSettled([next])
  })
})

test('a destination that started and then lost its connection keeps the session: its newer history is there', async () => {
  await withWorkspaces(async () => {
    const sessionId = '11111111-2222-4333-8444-555555555555'
    const { manager, clients, clientOptions } = managerWithFakes({
      remoteSessions: movingRemote(),
      startAgentTurn: () => ({ requestId: `agent-req-${Math.random()}`, runId: 'agent-run', sink: recordingSink().sink }),
    })
    const options = (index: number): MoveOptions => clientOptions[index] as unknown as MoveOptions
    const human = recordingSink()
    const first = manager.startTurn(turnOpts(startRequest({ conversationId: 'move-then-drop' }), human.sink))
    await waitUntil(() => clients.length === 1)
    clients[0].push({ type: 'system', subtype: 'init', session_id: sessionId })
    await options(0).sdkOptions.mcpServers.radius_workspace.instance._registeredTools.switch_workspace.handler({ machine: 'mini', path: '/Users/dev/app' }, {})
    clients[0].push({ type: 'result', subtype: 'success', is_error: false, session_id: sessionId })
    await waitUntil(() => clients.length === 2 && clients[1].sent.length === 1)
    // The process at the destination starts, does some work, and then the connection drops mid-turn.
    clients[1].push({ type: 'system', subtype: 'init', session_id: sessionId })
    clients[1].push({ type: 'assistant', session_id: sessionId, message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: 'working there' }] } })
    await new Promise((resolve) => setTimeout(resolve, 30))
    clients[1].close()
    // The one turn that moved and then lost its process ends once, having said it moved.
    await first
    assert.equal(human.ends.length, 1)
    assert.ok(human.events.some((event) => event.kind === 'tool.completed' && event.status === 'completed' && event.payload?.toolName === 'mcp__radius_workspace__switch_workspace'))

    // The next message goes back to the destination, where that work is, not to the stale copy here.
    const next = manager.startTurn(turnOpts(startRequest({ conversationId: 'move-then-drop', text: 'Carry on' }), recordingSink().sink))
    await waitUntil(() => clients.length === 3)
    assert.equal(options(2).remote?.cwd, '/Users/dev/app')
    await waitUntil(() => clients[2].sent.length === 1)
    assert.doesNotMatch(clients[2].sent[0].text, /The move to .* failed/)
    await manager.closeAll()
    await Promise.allSettled([next])
  })
})

test('a refusal retry for a session on another Mac rewinds it here and puts the rewound history back there, unless newer work arrived', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'radius-remote-retry-'))
  const db = openAgentChatDatabase({ dbPath: join(root, 'test.sqlite') })
  const store = new ClaudeCodeSessionStore(db)
  const conversationId = 'remote-retry'
  const moves: string[] = []
  let duringReturnCopy: (() => void) | null = null
  const { manager, clients } = managerWithFakes({
    sessionStore: () => store,
    forkBeforePrompt: async () => ({ sessionId: '99999999-2222-4333-8444-555555555555' }),
    remoteSessions: movingRemote({
      copyTranscript: async (id, from, to) => {
        moves.push(`${id.slice(0, 8)} ${from.place?.name ?? 'here'} -> ${to.place?.name ?? 'here'}`)
        if (!from.place) duringReturnCopy?.()
      },
    }),
  })
  t.after(async () => {
    await manager.closeAll()
    await rm(root, { recursive: true, force: true })
  })
  store.setLocation(conversationId, { host: 'mini', cwd: '/Users/dev/app' })
  const original = startRequest({ conversationId })
  original.request.messages[0].id = 'refused-user'
  const done = manager.startTurn(turnOpts(original, recordingSink().sink))
  await waitUntil(() => clients[0]?.sent.length === 1)
  clients[0].push({ type: 'system', subtype: 'init', session_id: '11111111-2222-4333-8444-555555555555' })
  clients[0].push({ type: 'system', subtype: 'model_refusal_no_fallback', content: 'Cannot answer.', refused_user_message_uuid: clients[0].sent[0].uuid })
  clients[0].push({ type: 'result', subtype: 'success', is_error: false, result: '', num_turns: 1 })
  await done

  const retry = startRequest({ conversationId, text: 'Revised question' })
  retry.request.restartPolicy = 'replace-active'
  retry.request.replacesMessageId = 'refused-user'
  await manager.prepareRefusalRetry(retry)
  // The current transcript came home for the rewind, and the rewound one went back before its id was recorded.
  assert.deepEqual(moves, ['11111111 mini -> here', '99999999 here -> mini'])
  assert.equal(store.getClaudeSessionId(conversationId), '99999999-2222-4333-8444-555555555555')

  // Again, but a new message starts while the rewound history is being sent back: the retry gives way to it.
  store.setClaudeSessionId(conversationId, '11111111-2222-4333-8444-555555555555')
  store.savePrompt({ ...store.getPrompt(conversationId, 'refused-user')!, refused: true })
  let newer: Promise<void> | null = null
  duringReturnCopy = () => {
    duringReturnCopy = null
    newer = manager.startTurn(turnOpts(startRequest({ conversationId, text: 'Something newer' }), recordingSink().sink))
  }
  await assert.rejects(() => manager.prepareRefusalRetry(retry), /changed while preparing the retry/)
  assert.equal(store.getClaudeSessionId(conversationId), '11111111-2222-4333-8444-555555555555', 'the newer work keeps its session')
  // The newer message runs, resuming the history the retry did not replace.
  await waitUntil(() => clients.length === 2 && clients[1].sent.length === 1)
  assert.match(clients[1].sent[0].text, /Something newer/)
  clients[1].push({ type: 'result', subtype: 'success', is_error: false, result: 'ok', num_turns: 1 })
  await newer
})

test('a message sent mid-turn to a session on another Mac has its attached files copied first; if that fails, so does the steer', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'radius-remote-steer-'))
  const store = new ClaudeCodeSessionStore(openAgentChatDatabase({ dbPath: join(root, 'test.sqlite') }))
  const copied: string[] = []
  let failCopy = false
  let holdCopy: Promise<void> | null = null
  const attachments = '/Users/me/Library/Radius/chat-attachments'
  const { manager, clients } = managerWithFakes({
    sessionStore: () => store,
    remoteSessions: movingRemote({
      attachmentRoot: () => attachments,
      isLocalFolder: () => true,
      mirrorFolder: async (from, to) => {
        if (!from.folder.startsWith(attachments)) return
        if (holdCopy) await holdCopy
        if (failCopy) throw new Error('Could not write attachments: connection lost')
        copied.push(`${from.folder} -> ${to.folder}`)
      },
    }),
  })
  t.after(async () => {
    await manager.closeAll()
    await rm(root, { recursive: true, force: true })
  })
  store.setLocation('remote-steer', { host: 'mini', cwd: '/Users/dev/app' })
  const request = startRequest({ conversationId: 'remote-steer' })
  const turn = manager.startTurn(turnOpts(request, recordingSink().sink))
  await waitUntil(() => clients[0]?.sent.length === 1)

  await manager.steerTurn(request.requestId, `Also look at ${attachments}/att-9/log.txt`)
  assert.deepEqual(copied, [`${attachments}/att-9 -> /Users/dev/.radius/remote-claude/attachments/att-9`])
  assert.equal(clients[0].sent[1].text, 'Also look at /Users/dev/.radius/remote-claude/attachments/att-9/log.txt')
  assert.equal(clients[0].sent[1].priority, 'now')

  // The turn ends while a later message's files are still being copied: that message is not
  // slipped into whatever runs next. The caller is told, and sends it as its own turn.
  let finishCopy: () => void = () => {}
  holdCopy = new Promise<void>((resolve) => { finishCopy = resolve })
  const late = Promise.resolve(manager.steerTurn(request.requestId, `One more: ${attachments}/att-11/late.txt`))
  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await turn
  const nextRequest = startRequest({ conversationId: 'remote-steer', text: 'A new question' })
  const nextTurn = manager.startTurn(turnOpts(nextRequest, recordingSink().sink))
  await waitUntil(() => clients[0].sent.some((sent) => sent.text === 'A new question'))
  finishCopy()
  holdCopy = null
  await assert.rejects(late, /turn ended before the message could reach it/)
  assert.ok(!clients[0].sent.some((sent) => sent.text.includes('att-11')), 'the late message did not reach the newer turn')

  // The copy fails: the steer is not delivered with paths the other Mac cannot read, and the caller hears it.
  failCopy = true
  await assert.rejects(async () => { await manager.steerTurn(nextRequest.requestId, `And ${attachments}/att-10/x.txt`) }, /connection lost/)
  assert.ok(!clients[0].sent.some((sent) => sent.text.includes('att-10')))
  clients[0].push({ type: 'result', subtype: 'success', is_error: false })
  await nextTurn
})

test('a conversation stopped from outside while its session is moving stays stopped and stays where it was', async () => {
  await withWorkspaces(async () => {
    const sessionId = '11111111-2222-4333-8444-555555555555'
    let releaseCopy: () => void = () => {}
    const copying = new Promise<void>((resolve) => { releaseCopy = resolve })
    let agentTurns = 0
    const { manager, clients, clientOptions } = managerWithFakes({
      remoteSessions: movingRemote({ copyTranscript: async () => { await copying } }),
      startAgentTurn: () => { agentTurns += 1; return { requestId: 'agent-req', runId: 'agent-run', sink: recordingSink().sink } },
    })
    const options = (index: number): MoveOptions => clientOptions[index] as unknown as MoveOptions
    const human = recordingSink()
    const first = manager.startTurn(turnOpts(startRequest({ conversationId: 'move-deleted' }), human.sink))
    await waitUntil(() => clients.length === 1)
    clients[0].push({ type: 'system', subtype: 'init', session_id: sessionId })
    await options(0).sdkOptions.mcpServers.radius_workspace.instance._registeredTools.switch_workspace.handler({ machine: 'mini', path: '/Users/dev/app' }, {})
    clients[0].push({ type: 'result', subtype: 'success', is_error: false, session_id: sessionId })
    await waitUntil(() => clients[0].closed)
    assert.deepEqual(human.ends, [], 'the turn is open while its session is on the way')

    // The chat is deleted while its transcript is still being copied: the turn that was moving ends there.
    await manager.stopSession('move-deleted', 'conversation-deleted')
    await first
    assert.deepEqual(human.ends, [{ ok: false, reason: 'aborted' }])
    releaseCopy()
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.equal(agentTurns, 0, 'no turn is started for a conversation that was stopped')
    assert.equal(clients.length, 1, 'no process is started for it either')
    assert.deepEqual(human.ends, [{ ok: false, reason: 'aborted' }], 'and the turn is not ended twice')

    // Were it used again, it would run where it was: the move never took effect.
    const again = manager.startTurn(turnOpts(startRequest({ conversationId: 'move-deleted', text: 'hello again' }), recordingSink().sink))
    await waitUntil(() => clients.length === 2)
    assert.equal(options(1).remote, undefined)
    await manager.closeAll()
    await Promise.allSettled([again])
  })
})

test('Stop pressed while the session is moving ends the turn and nothing starts at the destination', async () => {
  await withWorkspaces(async () => {
    const sessionId = '11111111-2222-4333-8444-555555555555'
    let releaseCopy: () => void = () => {}
    const copying = new Promise<void>((resolve) => { releaseCopy = resolve })
    const { manager, clients, clientOptions } = managerWithFakes({
      remoteSessions: movingRemote({ copyTranscript: async () => { await copying } }),
    })
    const options = (index: number): MoveOptions => clientOptions[index] as unknown as MoveOptions
    const human = recordingSink()
    const request = startRequest({ conversationId: 'move-stop-pressed' })
    const first = manager.startTurn(turnOpts(request, human.sink))
    await waitUntil(() => clients.length === 1)
    clients[0].push({ type: 'system', subtype: 'init', session_id: sessionId })
    await options(0).sdkOptions.mcpServers.radius_workspace.instance._registeredTools.switch_workspace.handler({ machine: 'mini', path: '/Users/dev/app' }, {})
    clients[0].push({ type: 'result', subtype: 'success', is_error: false, session_id: sessionId })
    await waitUntil(() => clients[0].closed)

    // No process holds the turn while the conversation is copied, and Stop still has to end it.
    manager.interruptTurn(request.requestId)
    await first
    assert.deepEqual(human.ends, [{ ok: false, reason: 'aborted' }])
    releaseCopy()
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.equal(clients.length, 1, 'nothing is started for a turn that was stopped')
    assert.deepEqual(human.ends, [{ ok: false, reason: 'aborted' }])

    // The move never took effect: the next message runs where the session was.
    const again = manager.startTurn(turnOpts(startRequest({ conversationId: 'move-stop-pressed', text: 'still here?' }), recordingSink().sink))
    await waitUntil(() => clients.length === 2)
    assert.equal(options(1).remote, undefined)
    await manager.closeAll()
    await Promise.allSettled([again])
  })
})

test('Stop pressed during a second move in the same turn stays stopped: the first move does not clear it', async () => {
  await withWorkspaces(async () => {
    const sessionId = '11111111-2222-4333-8444-555555555555'
    let releaseReturn: () => void = () => {}
    const returning = new Promise<void>((resolve) => { releaseReturn = resolve })
    let agentTurns = 0
    const { manager, clients, clientOptions } = managerWithFakes({
      // Going to the mini is quick; coming back is still copying when Stop is pressed.
      remoteSessions: movingRemote({ copyTranscript: async (_id, from) => { if (from.place) await returning } }),
      startAgentTurn: () => { agentTurns += 1; return { requestId: 'agent-req', runId: 'agent-run', sink: recordingSink().sink } },
    })
    const options = (index: number): MoveOptions => clientOptions[index] as unknown as MoveOptions
    const moveTool = (index: number) => options(index).sdkOptions.mcpServers.radius_workspace.instance._registeredTools.switch_workspace
    const human = recordingSink()
    const request = startRequest({ conversationId: 'move-twice-stopped', text: 'Go to the mini, look, and come back' })
    const first = manager.startTurn(turnOpts(request, human.sink))
    await waitUntil(() => clients.length === 1)
    clients[0].push({ type: 'system', subtype: 'init', session_id: sessionId })
    await moveTool(0).handler({ machine: 'mini', path: '/Users/dev/app' }, {})
    clients[0].push({ type: 'result', subtype: 'success', is_error: false, session_id: sessionId })
    await waitUntil(() => clients.length === 2 && clients[1].sent.length === 1)
    clients[1].push({ type: 'system', subtype: 'init', session_id: sessionId })

    // Same turn, now on the mini: it asks to come home, and the copy back takes a while.
    assert.equal((await moveTool(1).handler({ machine: 'local' }, {})).isError, false)
    clients[1].push({ type: 'result', subtype: 'success', is_error: false, session_id: sessionId })
    await waitUntil(() => clients[1].closed)
    assert.deepEqual(human.ends, [])

    manager.interruptTurn(request.requestId)
    await first
    assert.deepEqual(human.ends, [{ ok: false, reason: 'aborted' }])
    // The first move's own bookkeeping finishes now that its turn has ended; the stop still holds.
    await new Promise((resolve) => setTimeout(resolve, 60))
    releaseReturn()
    await new Promise((resolve) => setTimeout(resolve, 120))
    assert.equal(clients.length, 2, 'no process is started for the stopped turn')
    assert.equal(agentTurns, 0, 'and no turn is started in its place')
    assert.deepEqual(human.ends, [{ ok: false, reason: 'aborted' }])
    await manager.closeAll()
  })
})

test('a conversation stopped while its session is starting at the destination does not start there', async () => {
  await withWorkspaces(async () => {
    const sessionId = '11111111-2222-4333-8444-555555555555'
    let releaseStart: () => void = () => {}
    const starting = new Promise<void>((resolve) => { releaseStart = resolve })
    let holdStart = false
    const agentSink = recordingSink()
    const { manager, clients, clientOptions } = managerWithFakes({
      // The transcript copies at once; getting the destination ready for the process is what takes time.
      remoteSessions: movingRemote({ mirrorFolder: async (_from, to) => { if (holdStart && to.place) await starting } }),
      startAgentTurn: () => ({ requestId: 'agent-req', runId: 'agent-run', sink: agentSink.sink }),
    })
    const options = (index: number): MoveOptions => clientOptions[index] as unknown as MoveOptions
    const human = recordingSink()
    const first = manager.startTurn(turnOpts(startRequest({ conversationId: 'move-stopped-late' }), human.sink))
    await waitUntil(() => clients.length === 1)
    clients[0].push({ type: 'system', subtype: 'init', session_id: sessionId })
    await options(0).sdkOptions.mcpServers.radius_workspace.instance._registeredTools.switch_workspace.handler({ machine: 'mini', path: '/Users/dev/app' }, {})
    holdStart = true
    clients[0].push({ type: 'result', subtype: 'success', is_error: false, session_id: sessionId })
    await waitUntil(() => clients[0].closed)
    await new Promise((resolve) => setTimeout(resolve, 60))

    // Deleted while the destination is still being prepared for the process.
    await manager.stopSession('move-stopped-late', 'conversation-deleted')
    releaseStart()
    await first
    await new Promise((resolve) => setTimeout(resolve, 60))
    assert.deepEqual(human.ends, [{ ok: false, reason: 'aborted' }])
    assert.deepEqual(agentSink.ends, [], 'no second turn was started for the move')
    assert.ok(clients.slice(1).every((client) => client.closed && client.sent.length === 0), 'nothing was sent to a process there')
    await manager.closeAll()
  })
})


test('a chat in a project on another Mac starts its session there, and one that came home stays home', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'radius-remote-project-session-'))
  const previous = process.env.RADIUS_HOME
  process.env.RADIUS_HOME = join(root, 'radius-home')
  const db = openAgentChatDatabase({ dbPath: join(root, 'test.sqlite') })
  const store = new ClaudeCodeSessionStore(db)
  const { manager, clients, clientOptions } = managerWithFakes({ sessionStore: () => store, remoteSessions: movingRemote() })
  t.after(async () => {
    await manager.closeAll()
    if (previous === undefined) delete process.env.RADIUS_HOME
    else process.env.RADIUS_HOME = previous
    await rm(root, { recursive: true, force: true })
  })
  const folder = ensureRemoteProjectFolder({ host: 'mini', cwd: '/Users/dev/app' })
  const options = (index: number): MoveOptions => clientOptions[index] as unknown as MoveOptions

  // No session yet: it is started on that Mac, in that folder, with nothing to resume.
  const fresh = manager.startTurn({ ...turnOpts(startRequest({ conversationId: 'remote-project-fresh' }), recordingSink().sink), cwd: folder })
  await waitUntil(() => clients.length === 1)
  assert.equal(options(0).remote?.cwd, '/Users/dev/app')
  assert.equal(options(0).sdkOptions.resume, undefined)
  assert.deepEqual(store.getLocation('remote-project-fresh'), { host: 'mini', cwd: '/Users/dev/app' })

  // A conversation whose session is on this Mac (it moved home) is not sent back by its project.
  store.setClaudeSessionId('remote-project-home', '22222222-2222-4333-8444-555555555555')
  const home = manager.startTurn({ ...turnOpts(startRequest({ conversationId: 'remote-project-home' }), recordingSink().sink), cwd: folder })
  await waitUntil(() => clients.length === 2)
  assert.equal(options(1).remote, undefined)
  assert.equal(store.getLocation('remote-project-home'), null)

  // A chat in a folder on this Mac is not touched.
  const local = manager.startTurn({ ...turnOpts(startRequest({ conversationId: 'remote-project-local' }), recordingSink().sink), cwd: root })
  await waitUntil(() => clients.length === 3)
  assert.equal(options(2).remote, undefined)

  await manager.closeAll()
  await Promise.allSettled([fresh, home, local])
})
