import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { SDKMessage, SessionMessage } from '@anthropic-ai/claude-agent-sdk'
import { ClaudeSubagentTracker } from '../../src/main/lib/claude-code/subagent-tracker.ts'
import { ClaudeCodeSessionManager } from '../../src/main/lib/claude-code/session-manager.ts'
import { claudeChildHistory, claudeChildInput } from '../../src/main/lib/claude-code/subagent-messaging.ts'
import type { ClaudeCodeSdkClientOptions } from '../../src/main/lib/claude-code/sdk-client.ts'
import { SubagentStore, replyToSubagentPermission } from '../../src/main/lib/chat/subagent-store.ts'
import type { BrowserShellChatStartRequest } from '../../src/shared/chat/contracts.ts'
import type { RuntimeAgentCanonicalEventInput } from '../../src/main/lib/agent-runtime/extensions/types.ts'
import { FakeSdkClient } from './fake-sdk-client.ts'

const nativeId = '11111111-1111-4111-8111-111111111111'
const threadId = `claude:${nativeId}:child`
const request = { conversationId: 'chat', threadId, text: 'Continue this work', clientMessageId: 'receipt-one' }
const tick = () => new Promise(resolve => setTimeout(resolve, 5))
async function until(check: () => boolean) {
  for (let i = 0; i < 400; i++) { if (check()) return; await tick() }
  throw new Error('Timed out waiting for fake SDK event')
}

/** Packaged fixtures can use the same downstream seams; the send implementation is never replaced. */
async function setup(t: test.TestContext, timeoutMs = 5000) {
  const root = mkdtempSync(path.join(tmpdir(), 'claude-child-message-'))
  const store = new SubagentStore(root)
  const client = new FakeSdkClient()
  let options!: ClaudeCodeSdkClientOptions
  const history: SessionMessage[] = []
  const sessionIds = new Map<string, string>()
  const parentEvents: RuntimeAgentCanonicalEventInput[] = []
  const ends: unknown[] = []
  const manager = new ClaudeCodeSessionManager({
    subagentStore: store, subagentMessageTimeoutMs: timeoutMs,
    createClient: value => { options = value; return client },
    resolveNativeConfig: async () => ({ connected: true, env: {}, homePath: root }) as never,
    sessionStore: () => ({ getClaudeSessionId: id => sessionIds.get(id) ?? null,
      setClaudeSessionId: (id, native) => { sessionIds.set(id, native) }, commitRefusalRetry() {} }),
    subagentHistory: { listSubagents: async () => ['child'], getSubagentMessages: async (_parent, _child, page) => history.slice(page?.offset ?? 0, (page?.offset ?? 0) + (page?.limit ?? 100)) },
  })
  t.after(async () => { await manager.closeAll(); rmSync(root, { recursive: true, force: true }) })
  const parent = { requestId: 'parent-request', conversationId: 'chat', sessionId: 'radius-parent',
    request: { messages: [{ id: 'parent-input', role: 'user', parts: [{ type: 'text', text: 'Parent task' }] }] },
    context: { identity: {}, runtime: { model: 'claude-code/opus-4-8', chatMode: 'agent', permissionMode: 'default', intelligenceLevel: 'high', speed: 'standard' } },
  } as unknown as BrowserShellChatStartRequest
  const start = () => manager.startTurn({ requestId: parent.requestId, chatId: parent.sessionId, cwd: '/tmp', request: parent,
    sink: { emitEvent() {}, emitCanonicalEvents: events => parentEvents.push(...events), end: value => ends.push(value), authFallback() {} } })
  const parentDone = start()
  await until(() => client.sent.length === 1)
  client.push({ type: 'system', subtype: 'init', session_id: nativeId, claude_code_version: '2.1.330' })
  client.push({ type: 'result', subtype: 'success', session_id: nativeId, is_error: false, result: 'Parent complete', num_turns: 1 })
  await parentDone
  store.write('chat', 'parent-request', { threadId, name: 'Child', agentPath: 'child', provider: 'claude-code', status: 'completed', updatedAt: 1, runs: [] })
  const hook = options.sdkOptions.hooks!.PreToolUse!.at(-1)!.hooks[0]
  const call = (tool: string, input: Record<string, unknown>, agentId?: string) => hook({
    hook_event_name: 'PreToolUse', session_id: nativeId, cwd: '/tmp', transcript_path: '/tmp/unused',
    tool_name: tool, tool_use_id: 'followup-send', tool_input: input, ...(agentId ? { agent_id: agentId } : {}),
  }, 'followup-send', { signal: new AbortController().signal })
  const childFrame = (text: string) => client.push({ type: 'assistant', uuid: randomUUID(), session_id: nativeId,
    agent_id: 'child', parent_tool_use_id: 'followup-send', message: { id: randomUUID(), model: 'claude-sonnet', content: [{ type: 'text', text }] } })
  const commit = (text: string) => history.push({ type: 'user', uuid: randomUUID(), session_id: nativeId,
    parent_tool_use_id: 'followup-send', parent_agent_id: null, message: { role: 'user', content: [{ type: 'text', text }] } })
  const finish = () => {
    client.push({ type: 'system', subtype: 'task_notification', session_id: nativeId, task_id: 'child', run_id: '002', status: 'completed', summary: 'Done' })
    client.push({ type: 'result', subtype: 'success', session_id: nativeId, is_error: false, result: 'PARENT_ORCHESTRATION_NOT_VISIBLE', num_turns: 1 })
  }
  return { root, store, manager, options, client, history, parent, start, parentEvents, ends, call, childFrame, commit, finish }
}

test('SendMessage routes to exact existing native child and accepts only after persisted input; no parent pollution', async t => {
  const s = await setup(t)
  const beforeEvents = JSON.stringify(s.parentEvents)
  const internal = (s.manager as unknown as { sessions: Map<string, { currentTurn: unknown; lastStartRequest: unknown; harnessContext: unknown; normalizer: unknown }> }).sessions.get('chat')!
  const original = { ...internal }
  const send = s.manager.sendSubagentMessage(request)
  await until(() => s.client.sent.length === 2)
  assert.match(s.client.sent[1].text, /SendMessage/)
  assert.doesNotMatch(s.client.sent[1].text, /resume field/)
  const result = await s.call('SendMessage', { to: 'child', message: request.text }) as unknown as { hookSpecificOutput: { updatedInput: { to: string; message: string }; permissionDecision?: string } }
  assert.equal(result.hookSpecificOutput.updatedInput.to, 'child')
  assert.equal(result.hookSpecificOutput.permissionDecision, undefined, 'native policy is not auto-approved')
  assert.equal(s.store.read('chat', threadId).detail?.userMessages, undefined)
  s.commit(`<teammate-message teammate_id="main">\n${result.hookSpecificOutput.updatedInput.message}\n</teammate-message>`)
  s.client.push({ type: 'system', subtype: 'task_started', session_id: nativeId, task_id: 'child', run_id: '002', tool_use_id: 'followup-send', description: 'Resumed', subagent_type: 'general-purpose' })
  s.childFrame('CHILD_ANSWER')
  assert.deepEqual(await send, { ok: true })
  assert.equal(s.store.read('chat', threadId).detail?.status, 'running')
  assert.equal(s.store.read('chat', threadId).detail?.userMessages?.[0].text, request.text)
  assert.deepEqual(await s.manager.sendSubagentMessage(request), { ok: true })
  assert.equal(s.client.sent.length, 2, 'accepted retry never pushes another parent input')
  s.client.push({ type: 'result', subtype: 'success', session_id: nativeId, is_error: false, result: 'Parent idle', num_turns: 1 })
  await tick()
  assert.throws(() => s.store.acquireConversation('chat'), /Wait/, 'parent result is not child completion')
  s.client.push({ type: 'system', subtype: 'task_notification', session_id: nativeId, task_id: 'child', run_id: '001', status: 'completed', summary: 'Stale' })
  await tick()
  assert.throws(() => s.store.acquireConversation('chat'), /Wait/, 'old native run cannot finish new child')
  s.finish()
  await until(() => s.manager.subagentMessagingCapability('chat', threadId).supported)
  assert.equal(internal.currentTurn, null)
  assert.equal(internal.lastStartRequest, original.lastStartRequest)
  assert.equal(internal.harnessContext, original.harnessContext)
  assert.equal(internal.normalizer, original.normalizer)
  assert.equal(JSON.stringify(s.parentEvents), beforeEvents)
  assert.match(JSON.stringify(s.store.read('chat', threadId)), /CHILD_ANSWER/)
  assert.doesNotMatch(JSON.stringify(s.store.read('chat', threadId)), /PARENT_ORCHESTRATION_NOT_VISIBLE/)
})

test('gate denies Agent.resume, renamed recipients, sibling output and parent tools without accepting input', async t => {
  const s = await setup(t)
  const send = s.manager.sendSubagentMessage(request)
  await until(() => s.client.sent.length === 2)
  for (const [tool, args] of [['Agent', { resume: 'child', prompt: 'wrong' }], ['SendMessage', { to: 'friendly-name', message: 'wrong' }], ['Bash', { command: 'pwd' }]] as const) {
    const result = await s.call(tool, args) as { hookSpecificOutput: { permissionDecision: string } }
    assert.equal(result.hookSpecificOutput.permissionDecision, 'deny')
  }
  s.client.push({ type: 'result', subtype: 'success', session_id: nativeId, is_error: false, result: 'No delivery', num_turns: 1 })
  assert.equal((await send).ok, false)
  assert.equal(s.store.read('chat', threadId).detail?.userMessages, undefined)
  await tick()
  s.store.acquireConversation('chat')()
})

test('later Claude tracker capture of the same native child run reconciles once, preserving accepted input', async t => {
  const s = await setup(t)
  const send = s.manager.sendSubagentMessage(request)
  await until(() => s.client.sent.length === 2)
  await s.call('SendMessage', { to: 'child', message: request.text })
  s.commit(claudeChildInput(request))
  const started = { type: 'system', subtype: 'task_started', session_id: nativeId, task_id: 'child', run_id: '002', tool_use_id: 'followup-send', description: 'Resumed child', subagent_type: 'general-purpose' }
  s.client.push(started)
  s.childFrame('SAME_NATIVE_CHILD_ANSWER')
  assert.equal((await send).ok, true)
  s.finish()
  await until(() => s.manager.subagentMessagingCapability('chat', threadId).supported)
  const tracker = new ClaudeSubagentTracker('chat', '/tmp', new SubagentStore(s.root))
  tracker.observe(started as SDKMessage, [], 'later-parent-request')
  tracker.observe({ type: 'assistant', uuid: randomUUID(), session_id: nativeId, agent_id: 'child', parent_tool_use_id: 'followup-send',
    message: { id: randomUUID(), model: 'claude-sonnet', content: [{ type: 'text', text: 'SAME_NATIVE_CHILD_ANSWER' }] },
  } as unknown as SDKMessage, [], 'later-parent-request')
  tracker.observe({ type: 'system', subtype: 'task_notification', session_id: nativeId, task_id: 'child', run_id: '002', status: 'completed', summary: 'Done' } as SDKMessage, [], 'later-parent-request')
  const detail = new SubagentStore(s.root).read('chat', threadId).detail!
  assert.equal(detail.runs.length, 1)
  assert.equal(detail.runs[0].turnId, 'claude-child-native:002')
  assert.equal(detail.userMessages?.length, 1)
  assert.equal(detail.userMessages?.[0].turnIndex, 0)
  assert.equal(JSON.stringify(detail.runs).split('SAME_NATIVE_CHILD_ANSWER').length - 1, 1)
  tracker.close()
})

function findPermission(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object') return
  const object = value as Record<string, unknown>
  if (typeof object.permissionId === 'string' && typeof object.requestId === 'string') return object
  for (const child of Object.values(object)) { const result = findPermission(child); if (result) return result }
  return undefined
}

for (const agentID of ['child', 'unrelated-agent']) {
test(`child native permission is visible and scoped; exact child name only for ${agentID}`, async t => {
  const s = await setup(t)
  const before = JSON.stringify(s.parentEvents)
  const send = s.manager.sendSubagentMessage(request)
  await until(() => s.client.sent.length === 2)
  await s.call('SendMessage', { to: 'child', message: request.text })
  s.commit(claudeChildInput(request)); s.childFrame('Checking')
  assert.equal((await send).ok, true)
  const permission = s.options.sdkOptions.canUseTool!('Bash', { command: 'pwd' }, {
    toolUseID: 'child-command', signal: new AbortController().signal, agentID,
  } as never)
  await until(() => !!findPermission(s.store.read('chat', threadId).detail))
  const prompt = findPermission(s.store.read('chat', threadId).detail)!
  const summary = String(prompt.summary)
  assert.ok(summary.startsWith(`Background agent “${agentID === 'child' ? 'Child' : 'background task'}”:`))
  const reply = { conversationId: 'wrong-chat', requestId: String(prompt.requestId), permissionId: String(prompt.permissionId), decision: 'deny' as const }
  assert.equal(replyToSubagentPermission(reply)?.ok, false)
  assert.equal(replyToSubagentPermission({ ...reply, conversationId: 'chat' })?.ok, true)
  assert.equal((await permission)?.behavior, 'deny')
  assert.equal(JSON.stringify(s.parentEvents), before)
  s.finish(); await tick()
})
}

test('bounded pre-accept cancellation keeps draft unaccepted and frees parent lease without restart', async t => {
  const s = await setup(t, 40)
  // The child timeout is unref'd; without another handle Node may exit before it fires.
  const keepAlive = setInterval(() => {}, 1000)
  const result = await s.manager.sendSubagentMessage(request).finally(() => clearInterval(keepAlive))
  assert.equal(result.ok, false)
  assert.match(result.error!, /limit/)
  assert.equal(s.client.closed, true)
  assert.equal(s.store.read('chat', threadId).detail?.userMessages, undefined)
  assert.equal(s.store.read('chat', threadId).detail?.status, 'interrupted')
  await tick(); s.store.acquireConversation('chat')()
})

test('failure after acceptance stays visible and never retracts durable input', async t => {
  const s = await setup(t)
  const send = s.manager.sendSubagentMessage(request)
  await until(() => s.client.sent.length === 2)
  await s.call('SendMessage', { to: 'child', message: request.text })
  s.commit(claudeChildInput(request)); s.childFrame('Started')
  assert.equal((await send).ok, true)
  s.client.close()
  await until(() => s.store.read('chat', threadId).detail?.status === 'failed')
  assert.equal(s.store.read('chat', threadId).detail?.userMessages?.length, 1)
  assert.match(s.store.read('chat', threadId).detail?.error ?? '', /closed/)
})

test('simultaneous real parent start and child send use the same lease', async t => {
  const s = await setup(t)
  const child = s.manager.sendSubagentMessage(request)
  const parent = s.start()
  await parent
  assert.equal((s.ends.at(-1) as { ok: boolean }).ok, false)
  await until(() => s.client.sent.length === 2)
  await s.call('SendMessage', { to: 'child', message: request.text })
  s.commit(claudeChildInput(request)); s.childFrame('Child won')
  assert.equal((await child).ok, true)
  s.finish()
})

test('explicit native-home reader uses SDK chain parsing, rejects symlinks, and handles fresh missing history', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'claude-child-home-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const reader = claudeChildHistory(root)
  assert.deepEqual(await reader.listSubagents(nativeId, { dir: '/tmp' }), [])
  const dir = path.join(root, 'projects', realpathSync('/tmp').replace(/[^a-zA-Z0-9]/g, '-'), nativeId, 'subagents')
  mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'agent-child.jsonl')
  writeFileSync(file, JSON.stringify({ type: 'user', uuid: randomUUID(), parentUuid: null, sessionId: nativeId,
    message: { role: 'user', content: claudeChildInput(request) } }) + '\n')
  assert.deepEqual(await reader.listSubagents(nativeId, { dir: '/tmp' }), ['child'])
  assert.equal((await reader.getSubagentMessages(nativeId, 'child', { dir: '/tmp' })).length, 1)
  rmSync(file)
  assert.deepEqual(await reader.getSubagentMessages(nativeId, 'child', { dir: '/tmp' }), [])
  const outside = path.join(root, 'outside.jsonl')
  writeFileSync(outside, '{}\n'); symlinkSync(outside, file)
  assert.deepEqual(await reader.listSubagents(nativeId, { dir: '/tmp' }), [])
  assert.deepEqual(await reader.getSubagentMessages(nativeId, 'child', { dir: '/tmp' }), [])
})
