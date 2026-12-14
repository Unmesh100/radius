import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { fork } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { SubagentStore, replyToSubagentPermission } from '../../src/main/lib/chat/subagent-store.ts'
import { sendCodexSubagentMessage, codexSubagentMessagingCapability, type ChildCodexClient } from '../../src/main/lib/codex/subagent-messaging.ts'
import { CodexAppServerClient, type CodexJsonRpcMessage } from '../../src/main/lib/codex/app-server-client.ts'

const request = { conversationId: 'chat', threadId: 'child', text: 'Follow up', clientMessageId: 'native-input-id' }
const tick = () => new Promise(resolve => setTimeout(resolve, 5))
async function until(check: () => boolean) { for (let i = 0; i < 400; i++) { if (check()) return; await tick() }; throw new Error('Timed out') }
class FakeClient extends EventEmitter {
  calls: Array<{ method: string; params: Record<string, unknown> }> = []
  handlers = new Map<string, (params: unknown, message: CodexJsonRpcMessage) => unknown>()
  turns: Array<{ id: string; status: string; items: unknown[] }> = []
  resumeId = 'child'
  resumeCwd?: string
  turnCwd?: string
  owner = true
  receipt = true
  closed = false
  async initialize() {}
  onServerRequest(method: string, handler: (params: unknown, message: CodexJsonRpcMessage) => unknown) { this.handlers.set(method, handler) }
  close() { this.closed = true }
  async request<T>(method: string, raw: unknown): Promise<T> {
    const params = raw as Record<string, unknown>
    this.calls.push({ method, params })
    if (method === 'thread/read') return { thread: params.threadId === 'parent'
      ? { id: 'parent', turns: [{ id: 'parent-turn', status: 'completed', items: this.owner ? [{ id: 'receipt', type: 'subAgentActivity', kind: 'completed', agentThreadId: 'child' }] : [] }] }
      : { id: 'child', parentThreadId: 'parent', turns: this.turns } } as T
    if (method === 'thread/resume') return { thread: { id: this.resumeId, parentThreadId: 'parent', cwd: this.resumeCwd, turns: this.turns } } as T
    if (method === 'turn/start') {
      this.turns.push({ id: 'followup', status: 'inProgress', items: this.receipt
        ? [{ id: 'user', type: 'userMessage', clientId: params.clientUserMessageId, content: params.input }] : [] })
      this.emit('notification', { method: 'turn/started', params: { threadId: 'child', turn: { id: 'followup', status: 'inProgress', cwd: this.turnCwd } } })
      return { turn: { id: 'followup' } } as T
    }
    if (method === 'turn/interrupt') { this.turns.forEach(turn => { turn.status = 'interrupted' }); return {} as T }
    throw new Error(`Unexpected native method: ${method}`)
  }
  finish() {
    this.turns.forEach(turn => { turn.status = 'completed' })
    this.emit('notification', { method: 'turn/completed', params: { threadId: 'child', turn: { id: 'followup', status: 'completed' } } })
  }
}
function setup(t: test.TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), 'codex-child-message-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const store = new SubagentStore(root)
  store.write('chat', 'parent-request', { threadId: 'child', agentPath: 'child', name: 'Child', status: 'completed', runs: [], updatedAt: 1 })
  store.writeCodexContext('chat', { parentThreadId: 'parent', cwd: '/tmp', homePath: '/tmp/native-codex', configMode: 'user', remote: false })
  const client = new FakeClient()
  const factory = () => client as unknown as ChildCodexClient
  return { root, store, client, factory }
}
const timing = { timeoutMs: 2000, receiptAttempts: 2, receiptPollMs: 1 }
function findPermission(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object') return undefined
  const object = value as Record<string, unknown>
  if (typeof object.permissionId === 'string' && typeof object.requestId === 'string') return object
  for (const child of Object.values(object)) { const result = findPermission(child); if (result) return result }
  return undefined
}

test('pinned 0.177.1 native protocol defines addressed resume/start and durable user clientId', () => {
  const metadata = JSON.parse(readFileSync(new URL('./protocol-snapshot/meta.json', import.meta.url), 'utf8'))
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
  const schema = JSON.parse(readFileSync(new URL('./protocol-snapshot/codex_app_server_protocol.v2.schemas.json', import.meta.url), 'utf8'))
  assert.equal(metadata.codexVersion, pkg.devDependencies['@openai/codex'])
  assert.ok(schema.definitions.TurnStartParams.properties.clientUserMessageId)
  assert.ok(schema.definitions.TurnStartParams.properties.threadId)
  assert.ok(schema.definitions.ThreadResumeParams.properties.threadId)
  const user = schema.definitions.ThreadItem.oneOf.find((entry: { properties: { type: { enum: string[] } } }) => entry.properties.type.enum.includes('userMessage'))
  assert.ok(user.properties.clientId)
})

test('exact child native resume/start, durable receipt, permissions policy preserved, idempotent retry', async t => {
  const s = setup(t)
  const result = await sendCodexSubagentMessage(request, 'parent', s.store, s.factory, timing)
  assert.deepEqual(result, { ok: true })
  const resume = s.client.calls.find(call => call.method === 'thread/resume')!
  assert.deepEqual(resume.params, { threadId: 'child' })
  const start = s.client.calls.find(call => call.method === 'turn/start')!
  assert.equal(start.params.threadId, 'child')
  assert.equal(start.params.approvalPolicy, undefined)
  assert.equal(start.params.sandboxPolicy, undefined)
  assert.ok(start.params.clientUserMessageId)
  assert.equal(s.store.read('chat', 'child').detail?.userMessages?.length, 1)
  assert.equal((await sendCodexSubagentMessage(request, 'parent', s.store, () => { throw new Error('No duplicate client') }, timing)).ok, true)
  assert.equal(s.client.calls.filter(call => call.method === 'turn/start').length, 1)
  s.client.finish(); await until(() => s.client.closed)
})

test('ownership failures and wrong resume identity never post input', async t => {
  for (const failure of ['owner', 'identity'] as const) {
    const s = setup(t)
    if (failure === 'owner') s.client.owner = false
    else s.client.resumeId = 'another-child'
    assert.equal((await sendCodexSubagentMessage(request, 'parent', s.store, s.factory, timing)).ok, false)
    assert.equal(s.client.calls.some(call => call.method === 'turn/start'), false)
    assert.equal(s.store.read('chat', 'child').detail?.userMessages, undefined)
  }
})

test('pre-accept missing native receipt interrupts exact turn, marks uncertainty, and reconciles retry without reposting', async t => {
  const s = setup(t)
  s.client.receipt = false
  const first = await sendCodexSubagentMessage(request, 'parent', s.store, s.factory, timing)
  assert.equal(first.ok, false)
  assert.equal(s.store.read('chat', 'child').detail?.status, 'interrupted')
  assert.equal(s.store.read('chat', 'child').detail?.userMessages, undefined)
  assert.deepEqual(s.client.calls.find(call => call.method === 'turn/interrupt')?.params, { threadId: 'child', turnId: 'followup' })
  await tick()
  const start = s.client.calls.find(call => call.method === 'turn/start')!
  s.client.turns[0].items.push({ id: 'late', type: 'userMessage', clientId: start.params.clientUserMessageId, content: start.params.input })
  const retry = new FakeClient(); retry.turns = s.client.turns
  assert.equal((await sendCodexSubagentMessage(request, 'parent', s.store, () => retry as unknown as ChildCodexClient, timing)).ok, true)
  assert.equal(retry.calls.some(call => call.method === 'turn/start'), false)
})

test('child approvals are visible and scoped, other-thread events cannot pollute child output', async t => {
  const s = setup(t)
  assert.equal((await sendCodexSubagentMessage(request, 'parent', s.store, s.factory, timing)).ok, true)
  s.client.emit('notification', { method: 'item/completed', params: { threadId: 'parent', turnId: 'parent-turn', item: { id: 'parent-answer', type: 'agentMessage', text: 'PARENT_SECRET' } } })
  const handler = s.client.handlers.get('item/commandExecution/requestApproval')!
  const approval = Promise.resolve(handler({ threadId: 'child', turnId: 'followup', itemId: 'command', command: 'pwd' }, {}))
  await until(() => !!findPermission(s.store.read('chat', 'child').detail))
  const prompt = findPermission(s.store.read('chat', 'child').detail)!
  const reply = { requestId: String(prompt.requestId), permissionId: String(prompt.permissionId), decision: 'deny' as const }
  assert.equal(replyToSubagentPermission({ ...reply, conversationId: 'other' })?.ok, false)
  assert.equal(replyToSubagentPermission({ ...reply, conversationId: 'chat' })?.ok, true)
  assert.deepEqual(await approval, { decision: 'decline' })
  assert.doesNotMatch(JSON.stringify(s.store.read('chat', 'child')), /PARENT_SECRET/)
  assert.throws(() => handler({ threadId: 'other', itemId: 'another' }, {}), /not for/)
  s.client.finish(); await until(() => s.client.closed)
})

test('bounded post-accept cancellation preserves receipt and exposes failure; lease released', async t => {
  const s = setup(t)
  assert.equal((await sendCodexSubagentMessage(request, 'parent', s.store, s.factory, { ...timing, timeoutMs: 100 })).ok, true)
  const approval = Promise.resolve(s.client.handlers.get('item/commandExecution/requestApproval')!({ threadId: 'child', turnId: 'followup', itemId: 'waiting', command: 'pwd' }, {}))
  await until(() => !!findPermission(s.store.read('chat', 'child').detail))
  const prompt = findPermission(s.store.read('chat', 'child').detail)!
  await until(() => s.store.read('chat', 'child').detail?.status === 'failed')
  assert.deepEqual(await approval, { decision: 'decline' })
  assert.equal(replyToSubagentPermission({ conversationId: 'chat', requestId: String(prompt.requestId), permissionId: String(prompt.permissionId), decision: 'deny' }), undefined)
  assert.doesNotMatch(JSON.stringify(s.store.read('chat', 'child').detail?.runs), /"status":"blocked"/)
  assert.equal(s.store.read('chat', 'child').detail?.userMessages?.length, 1)
  assert.ok(s.client.calls.some(call => call.method === 'turn/interrupt'))
  await tick(); s.store.acquireConversation('chat')()
})

test('incomplete or invalid native context is unsupported and cannot silently use the default home', async t => {
  const s = setup(t)
  for (const homePath of ['', 'relative-home']) {
    s.store.writeCodexContext('chat', { parentThreadId: 'parent', cwd: '/tmp', homePath, configMode: 'user', remote: false })
    assert.equal(codexSubagentMessagingCapability(s.store, 'chat', 'parent').supported, false)
    assert.equal((await sendCodexSubagentMessage(request, 'parent', s.store, () => assert.fail('No native client for invalid context'), timing)).ok, false)
    await tick()
    assert.equal(s.store.read('chat', 'child').detail?.userMessages, undefined)
  }
})

test('worker-produced native context reaches the main sender through storage, not a process-local map', async t => {
  const s = setup(t)
  const worker = fork(new URL('./fixtures/subagent-lease-worker.ts', import.meta.url), [s.root, 'context'], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
  const exit = once(worker, 'exit')
  await once(worker, 'message'); await exit
  assert.equal(codexSubagentMessagingCapability(new SubagentStore(s.root), 'chat', 'parent').supported, true)
  let home: string | undefined
  assert.equal((await sendCodexSubagentMessage(request, 'parent', s.store, options => { home = options?.env?.CODEX_HOME; return s.factory() }, timing)).ok, true)
  assert.equal(home, '/tmp/from-native-worker')
  s.client.finish(); await until(() => s.client.closed)
})

for (const mode of ['approval', 'missing-receipt']) {
  test(`real stdio native client consumes worker context and handles ${mode} without parent mutations`, async t => {
    const s = setup(t)
    const worker = fork(new URL('./fixtures/subagent-lease-worker.ts', import.meta.url), [s.root, 'context'], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
    const exit = once(worker, 'exit')
    await once(worker, 'message'); await exit
    let client: CodexAppServerClient | undefined
    const result = await sendCodexSubagentMessage(request, 'parent', new SubagentStore(s.root), options => {
      client = new CodexAppServerClient({ ...options,
        command: fileURLToPath(new URL('./fixtures/subagent-native-server.mjs', import.meta.url)),
        env: { ...options?.env, RADIUS_CHILD_WIRE_ROOT: s.root, RADIUS_CHILD_WIRE_MODE: mode },
      })
      t.after(() => client?.close())
      return client
    }, { ...timing, timeoutMs: 5000 })
    if (mode === 'approval') {
      assert.equal(result.ok, true)
      await until(() => !!findPermission(s.store.read('chat', 'child').detail))
      const permission = findPermission(s.store.read('chat', 'child').detail)!
      assert.equal(replyToSubagentPermission({ conversationId: 'chat', requestId: String(permission.requestId), permissionId: String(permission.permissionId), decision: 'deny' })?.ok, true)
      await until(() => JSON.stringify(s.store.read('chat', 'child').detail?.runs).includes('Native child completed'))
      await until(() => s.store.read('chat', 'child').detail?.status === 'completed')
      assert.equal(s.store.read('chat', 'child').detail?.userMessages?.length, 1)
      assert.equal((await sendCodexSubagentMessage(request, 'parent', s.store, () => assert.fail('No repeated wire client'))).ok, true)
    } else {
      assert.equal(result.ok, false)
      assert.equal(s.store.read('chat', 'child').detail?.userMessages, undefined)
      assert.equal(s.store.read('chat', 'child').detail?.status, 'interrupted')
    }
    const wire = readFileSync(path.join(s.root, 'native-wire.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
    assert.equal(wire.every(message => message.nativeHome === '/tmp/from-native-worker'), true)
    assert.equal(wire.filter(message => message.method === 'turn/start').length, 1)
    assert.equal(wire.some(message => message.method === 'thread/start' || message.method === 'thread/fork'), false)
    if (mode === 'missing-receipt') assert.equal(wire.some(message => message.method === 'turn/interrupt'), true)
  })
}

for (const turnOverride of [false, true]) {
  test(`follow-up file edits use the child's ${turnOverride ? 'turn' : 'resumed thread'} directory`, async t => {
    const s = setup(t)
    s.client.resumeCwd = path.join(s.root, 'child-worktree')
    s.client.turnCwd = turnOverride ? path.join(s.root, 'turn-worktree') : undefined
    assert.equal((await sendCodexSubagentMessage(request, 'parent', s.store, s.factory, timing)).ok, true)
    s.client.emit('notification', { method: 'item/completed', params: { threadId: 'child', turnId: 'followup',
      item: { id: 'edit', type: 'fileChange', status: 'completed', changes: [
        { path: 'logo.svg', kind: { type: 'add', content: '<svg/>' } },
      ] },
    } })
    s.client.finish()
    await until(() => s.client.closed)
    assert.deepEqual(s.store.read('chat', 'child').detail?.runs.at(-1)?.changedFiles?.map(file => file.path),
      [path.join(s.client.turnCwd ?? s.client.resumeCwd, 'logo.svg')])
  })
}
