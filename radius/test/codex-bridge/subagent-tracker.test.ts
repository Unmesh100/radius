import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CodexSubagentStore } from '../../src/main/lib/codex/subagent-store.ts'
import { CodexSubagentTracker, projectSubagentTurns, readExistingSubagent, readSubagentTurns } from '../../src/main/lib/codex/subagent-tracker.ts'

test('capture real native child turns separately, retain metadata, and isolate conversations', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'codex-children-'))
  try {
    const store = new CodexSubagentStore(root)
    const methods: string[] = []
    const client = { request: async <T>(method: string) => {
      methods.push(method)
      return { thread: { id: 'child', parentThreadId: 'parent', turns: [{ id: 't', status: 'completed', startedAt: 100, completedAt: 115,
        items: [{ type: 'agentMessage', id: 'a', text: 'CHILD_ONLY', phase: 'final_answer' }] }] } } as T
    } }
    const tracker = new CodexSubagentTracker(client, 'chat', 'run', () => 'parent', store)
    tracker.observe({ method: 'item/completed', params: { threadId: 'unrelated', item: { type: 'subAgentActivity', agentThreadId: 'secret', kind: 'started' } } })
    assert.equal(store.read('chat').agents.length, 0)
    tracker.observe({ method: 'item/completed', params: { threadId: 'parent', item: { type: 'subAgentActivity', agentThreadId: 'child', agentPath: '/root/output_check', kind: 'started', model: 'gpt-6-astra', reasoningEffort: 'low' } } })
    tracker.observe({ method: 'item/completed', params: { threadId: 'parent', item: {
      type: 'collabAgentToolCall', tool: 'spawnAgent', senderThreadId: 'parent', receiverThreadIds: ['child'], prompt: 'Review the layout.',
    } } })
    tracker.observe({ method: 'item/completed', params: { threadId: 'parent', item: { type: 'subAgentActivity', agentThreadId: 'child', kind: 'completed' } } })
    await tracker.finish()
    const result = store.read('chat', 'child')
    assert.equal(result.agents[0].name, 'Output check')
    assert.equal(result.detail?.initialPrompt, 'Review the layout.')
    assert.ok(!('initialPrompt' in result.agents[0]))
    assert.equal(result.detail?.model, 'gpt-6-astra')
    assert.equal(result.detail?.reasoningEffort, 'low')
    assert.equal(result.detail?.status, 'completed')
    assert.match(JSON.stringify(result.detail?.runs), /CHILD_ONLY/)
    assert.equal(store.read('another-chat', 'child').detail, undefined)
    assert.equal(methods.filter(method => method === 'thread/resume').length, 1)
    assert.ok(methods.every(method => method === 'thread/read' || method === 'thread/resume'))
    const before = methods.length
    await tracker.finish()
    assert.equal(methods.length, before, 'closing twice never fetches again')
    store.deleteRun('chat', new Set(['run']))
    assert.equal(store.read('chat').agents.length, 0)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('history lookup rejects a child owned by a different parent', async () => {
  const client = { request: async <T>() => ({ thread: { id: 'child', parentThreadId: 'other', turns: [] } }) as T }
  await assert.rejects(readSubagentTurns(client, 'child', 'parent'), /another conversation/)
})

test('older child history is read only after a parent receipt proves ownership', async () => {
  const ids: unknown[] = []
  const client = { request: async <T>(_method: string, params: unknown) => {
    const id = (params as { threadId: string }).threadId
    ids.push(id)
    return { thread: { id, ...(id === 'child' ? { parentThreadId: 'parent' } : {}), turns: [{ id: 't', status: 'completed', startedAt: 100, completedAt: 110, items: id === 'parent'
      ? [{ id: 'spawn', type: 'collabAgentToolCall', tool: 'spawnAgent', senderThreadId: 'parent', receiverThreadIds: ['child'], prompt: 'Original task' },
        { id: 'receipt', type: 'subAgentActivity', agentThreadId: 'child', agentPath: '/root/old_child', kind: 'completed', model: 'gpt-6-astra' }]
      : [{ id: 'answer', type: 'agentMessage', text: 'OLD_CHILD_OUTPUT', phase: 'final_answer' }] }] } } as T
  } }
  assert.equal(await readExistingSubagent(client, 'parent', 'unrelated'), undefined)
  assert.deepEqual(ids, ['parent'])
  const detail = await readExistingSubagent(client, 'parent', 'child')
  assert.equal(detail?.name, 'Old child')
  assert.equal(detail?.initialPrompt, 'Original task')
  assert.match(JSON.stringify(detail?.runs), /OLD_CHILD_OUTPUT/)
})

const suppressedAnswerDisplays = [
  { version: 1, mode: 'hide', replacement: { kind: 'wellbeingPromptHelpline' } },
  { version: 1, mode: 'block', reason: { kind: 'cyber', trustedAccess: false } },
]

for (const display of suppressedAnswerDisplays) {
  for (const paginated of [false, true]) test(`${display.mode} answers stay out of ${paginated ? 'paginated' : 'inline'} saved child history`, async () => {
    const items = [
      { id: 'restricted', type: 'agentMessage', text: 'RESTRICTED_ANSWER', phase: 'final_answer',
        delivery: 'async', questions: [{ title: 'RESTRICTED_QUESTION' }], moderation: { moderated: true, display } },
      { id: 'legacy', type: 'agentMessage', text: 'LEGACY_ANSWER' },
      { id: 'null-moderation', type: 'agentMessage', text: 'NULL_MODERATION_ANSWER', moderation: null },
      { id: 'null-display', type: 'agentMessage', text: 'NULL_DISPLAY_ANSWER', moderation: { moderated: false, display: null } },
      { id: 'show', type: 'agentMessage', text: 'SHOWN_ANSWER',
        moderation: { moderated: true, display: { version: 1, mode: 'show', trustedContacts: 'skip' } } },
    ]
    const turn = { id: 't', status: 'completed', items }
    const client = { request: async <T>(method: string, params: unknown) => {
      const { threadId } = params as { threadId: string }
      if (threadId === 'parent') return { thread: { id: 'parent', turns: [{ ...turn, items: [
        { id: 'receipt', type: 'subAgentActivity', agentThreadId: 'child', kind: 'completed' },
      ] }] } } as T
      if (method === 'thread/turns/list') return { data: [{ ...turn, itemsView: 'summary', items: [] }] } as T
      if (method === 'thread/items/list') return { data: items.map(item => ({ item })) } as T
      return { thread: { id: 'child', parentThreadId: 'parent',
        ...(paginated ? { historyMode: 'paginated', turns: [] } : { turns: [turn] }) } } as T
    } }
    const detail = await readExistingSubagent(client, 'parent', 'child')
    assert.ok(detail)
    const serialized = JSON.stringify(detail.runs)
    assert.doesNotMatch(serialized, /RESTRICTED_ANSWER|RESTRICTED_QUESTION/)
    for (const visible of ['LEGACY_ANSWER', 'NULL_MODERATION_ANSWER', 'NULL_DISPLAY_ANSWER', 'SHOWN_ANSWER']) {
      assert.ok(serialized.includes(visible), `${visible} remains visible`)
    }
  })

  test(`history repair honors ${display.mode} even when it retains longer live answer text`, async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'codex-child-moderation-'))
    const store = new CodexSubagentStore(root)
    const answer = { id: 'answer', type: 'agentMessage', text: 'RESTRICTED_LIVE_ANSWER', phase: 'final_answer' }
    let completed = false
    const client = { request: async <T>() => ({ thread: { id: 'child', parentThreadId: 'parent', turns: [
      { id: 't', status: completed ? 'completed' : 'inProgress', items: completed
        ? [{ ...answer, text: '', moderation: { moderated: true, display } }] : [] },
    ] } }) as T }
    const tracker = new CodexSubagentTracker(client, 'chat', 'request', () => 'parent', store)
    try {
      tracker.observe({ method: 'item/completed', params: { threadId: 'parent', item: {
        type: 'subAgentActivity', agentThreadId: 'child', kind: 'started',
      } } })
      await new Promise(resolve => setImmediate(resolve))
      tracker.observe({ method: 'item/completed', params: { threadId: 'child', turnId: 't', item: answer } })
      assert.match(JSON.stringify(store.read('chat', 'child').detail?.runs), /RESTRICTED_LIVE_ANSWER/)
      tracker.observe({ method: 'turn/completed', params: { threadId: 'child', turn: { id: 't', status: 'completed' } } })
      completed = true
      await tracker.finish()
      const detail = new CodexSubagentStore(root).read('chat', 'child').detail
      assert.ok(detail)
      assert.equal(detail.status, 'completed')
      assert.doesNotMatch(JSON.stringify(detail.runs), /RESTRICTED_LIVE_ANSWER/)
    } finally { await tracker.finish(); rmSync(root, { recursive: true, force: true }) }
  })
}

test('paginated child history loads every turn and item page', async () => {
  const calls: Array<{ method: string; params: unknown }> = []
  const client = { request: async <T>(method: string, params: unknown) => {
    calls.push({ method, params })
    if (method === 'thread/read') return { thread: { id: 'child', parentThreadId: 'parent', historyMode: 'paginated', turns: [] } } as T
    if (method === 'thread/turns/list') return { data: [{ id: 't', status: 'completed', itemsView: 'summary', items: [] }] } as T
    return { data: [{ item: { type: 'agentMessage', id: 'a', text: 'PAGED_CHILD' } }] } as T
  } }
  const turns = await readSubagentTurns(client, 'child', 'parent')
  assert.equal(turns[0].items[0].text, 'PAGED_CHILD')
  assert.deepEqual(calls.map(call => call.method), ['thread/read', 'thread/turns/list', 'thread/items/list'])
})

test('projection preserves child tool output and partial/final phases without replaying child input', () => {
  const runs = projectSubagentTurns('child', [{ id: 't', status: 'completed', startedAt: 100, completedAt: 105, items: [
    { type: 'userMessage', id: 'u', content: [{ type: 'text', text: 'PRIVATE_CHILD_TASK' }] },
    { type: 'agentMessage', id: 'p', text: 'Partial child answer', phase: 'partial_answer' },
    { type: 'commandExecution', id: 'c', status: 'completed', command: 'printf child', aggregatedOutput: 'child', exitCode: 0 },
    { type: 'agentMessage', id: 'a', text: 'Final child answer', phase: 'final_answer' },
  ] }], 100000)
  const serialized = JSON.stringify(runs)
  assert.match(serialized, /partial_answer/)
  assert.match(serialized, /Final child answer/)
  assert.match(serialized, /printf child/)
  assert.doesNotMatch(serialized, /PRIVATE_CHILD_TASK/)
  assert.match(serialized, /"completedAtMs":105000/)
})

test('a stale completed turn cannot finish a newly started follow-up', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'codex-followup-'))
  try {
    const store = new CodexSubagentStore(root)
    const client = { request: async <T>() => ({ thread: { id: 'child', parentThreadId: 'parent', turns: [{ id: 'old', status: 'completed', items: [] }] } }) as T }
    const tracker = new CodexSubagentTracker(client, 'chat', 'request', () => 'parent', store)
    tracker.observe({ method: 'item/completed', params: { threadId: 'parent', item: { type: 'subAgentActivity', agentThreadId: 'child', kind: 'started' } } })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(store.read('chat').agents[0].status, 'running')
    await tracker.finish()
    assert.equal(store.read('chat').agents[0].status, 'interrupted')
  } finally { rmSync(root, { recursive: true, force: true }) }
})


test('live child commands and deltas are visible before persisted history catches up', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'codex-live-child-'))
  const store = new CodexSubagentStore(root)
  const calls: Array<{ method: string; params: unknown }> = []
  const client = { request: async <T>(method: string, params: unknown) => {
    calls.push({ method, params })
    return { thread: { id: 'child', parentThreadId: 'parent', turns: method === 'thread/resume'
      ? [{ id: 't', status: 'inProgress', startedAt: 100, items: [{ id: 'p', type: 'agentMessage', text: 'Checking child', phase: 'commentary' }] }]
      : [] } } as T
  } }
  const tracker = new CodexSubagentTracker(client, 'chat', 'request', () => 'parent', store)
  try {
    tracker.observe({ method: 'item/completed', params: { threadId: 'parent', item: { type: 'subAgentActivity', agentThreadId: 'child', kind: 'started' } } })
    await new Promise(resolve => setImmediate(resolve))
    const notify = (method: string, extra: object) => tracker.observe({ method, params: { threadId: 'child', turnId: 't', ...extra } })
    notify('item/started', { item: { id: 'cmd', type: 'commandExecution', command: 'sleep 35', status: 'inProgress' } })
    const running = JSON.stringify(store.read('chat', 'child').detail?.runs)
    assert.match(running, /Checking child/)
    assert.match(running, /sleep 35/)
    assert.match(running, /"status":"started"/)
    assert.match(running, /"isActive":true/)
    notify('item/commandExecution/outputDelta', { itemId: 'cmd', delta: 'LIVE_OUTPUT' })
    notify('item/completed', { item: { id: 'cmd', type: 'commandExecution', command: 'sleep 35', status: 'completed', aggregatedOutput: 'LIVE_OUTPUT', exitCode: 0 } })
    notify('item/agentMessage/delta', { itemId: 'answer', delta: 'FINAL_CHILD' })
    notify('item/completed', { item: { id: 'answer', type: 'agentMessage', text: 'FINAL_CHILD', phase: 'final_answer' } })
    notify('turn/completed', { turn: { id: 't', status: 'completed' } })
    tracker.observe({ method: 'item/completed', params: { threadId: 'parent', item: { type: 'subAgentActivity', agentThreadId: 'child', kind: 'completed' } } })
    await tracker.finish()
    const completed = JSON.stringify(store.read('chat', 'child').detail?.runs)
    assert.match(completed, /LIVE_OUTPUT/)
    assert.match(completed, /FINAL_CHILD/)
    assert.deepEqual(calls.filter(call => call.method === 'thread/resume'), [{ method: 'thread/resume', params: { threadId: 'child' } }])
  } finally { await tracker.finish(); rmSync(root, { recursive: true, force: true }) }
})

for (const completeResume of [true, false]) test(`a child completing during ${completeResume ? 'full' : 'summary'} resume retains its transcript`, async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'codex-resume-race-'))
  const store = new CodexSubagentStore(root)
  const turn = { id: 't', status: 'completed', items: [
    { id: 'cmd', type: 'commandExecution', status: 'completed', command: 'printf captured', aggregatedOutput: 'CAPTURED_OUTPUT', exitCode: 0 },
    { id: 'answer', type: 'agentMessage', text: 'CAPTURED_ANSWER', phase: 'final_answer' },
  ] }
  let resume!: () => void
  const resumed = new Promise<void>(resolve => { resume = resolve })
  const client = { request: async <T>(method: string) => {
    if (method === 'thread/resume') await resumed
    return { thread: { id: 'child', parentThreadId: 'parent', turns: [method === 'thread/resume' && !completeResume
      ? { ...turn, items: [], itemsView: 'summary' } : turn] } } as T
  } }
  const tracker = new CodexSubagentTracker(client, 'chat', 'request', () => 'parent', store)
  try {
    tracker.observe({ method: 'item/completed', params: { threadId: 'parent', item: { type: 'subAgentActivity', agentThreadId: 'child', kind: 'started' } } })
    tracker.observe({ method: 'turn/completed', params: { threadId: 'child', turn } })
    resume()
    await new Promise(resolve => setImmediate(resolve))
    const detail = store.read('chat', 'child').detail
    assert.equal(detail?.status, 'completed')
    assert.match(JSON.stringify(detail?.runs), /CAPTURED_OUTPUT/)
    assert.match(JSON.stringify(detail?.runs), /CAPTURED_ANSWER/)
    await tracker.finish()
    assert.match(JSON.stringify(store.read('chat', 'child').detail?.runs), /CAPTURED_ANSWER/)
  } finally { resume(); await tracker.finish(); rmSync(root, { recursive: true, force: true }) }
})

for (const outputLength of [64 * 1024 + 1, 96 * 1024]) test(`history repair retains ${outputLength}-character live command output`, async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'codex-child-full-output-'))
  const store = new CodexSubagentStore(root)
  const output = 'x'.repeat(outputLength) + 'LIVE_OUTPUT_END'
  const command = { id: 'cmd', type: 'commandExecution', command: 'print large output', status: 'completed', aggregatedOutput: output, exitCode: 0 }
  let completed = false
  const client = { request: async <T>() => ({ thread: { id: 'child', parentThreadId: 'parent', turns: completed
    ? [{ id: 't', status: 'completed', items: [
      { ...command, aggregatedOutput: output.slice(0, 64 * 1024) + '\n... command output truncated for persistence ...' },
      { id: 'answer', type: 'agentMessage', text: 'HISTORY_ONLY_ANSWER', phase: 'final_answer' },
    ] }] : [{ id: 't', status: 'inProgress', items: [] }] } }) as T }
  const tracker = new CodexSubagentTracker(client, 'chat', 'request', () => 'parent', store)
  try {
    tracker.observe({ method: 'item/completed', params: { threadId: 'parent', item: { type: 'subAgentActivity', agentThreadId: 'child', kind: 'started' } } })
    await new Promise(resolve => setImmediate(resolve))
    tracker.observe({ method: 'item/completed', params: { threadId: 'child', turnId: 't', item: command } })
    tracker.observe({ method: 'turn/completed', params: { threadId: 'child', turn: { id: 't', status: 'completed' } } })
    completed = true
    await tracker.finish()
    const runs = JSON.stringify(store.read('chat', 'child').detail?.runs)
    assert.ok(runs.includes(output), 'all captured output remains available')
    assert.match(runs, /HISTORY_ONLY_ANSWER/)
    assert.doesNotMatch(runs, /truncated for persistence/)
  } finally { await tracker.finish(); rmSync(root, { recursive: true, force: true }) }
})

test('replacing a parent invalidates a pending capture before the old tracker finishes', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'codex-replace-race-'))
  const writer = new CodexSubagentStore(root)
  const reader = new CodexSubagentStore(root)
  let finishRead!: () => void
  const readPending = new Promise<void>(resolve => { finishRead = resolve })
  const client = { request: async <T>() => {
    await readPending
    return { thread: { id: 'child', parentThreadId: 'parent', turns: [] } } as T
  } }
  const tracker = new CodexSubagentTracker(client, 'chat', 'old-request', () => 'parent', writer)
  try {
    tracker.observe({ method: 'item/completed', params: { threadId: 'parent', item: { type: 'subAgentActivity', agentThreadId: 'child', kind: 'started' } } })
    const old = reader.read('chat', 'child').detail!
    reader.deleteRun('chat', new Set(['old-request']))
    assert.equal(reader.read('chat').agents.length, 0)
    // The replacement may use the same child while the old process winds down.
    reader.write('chat', 'new-request', { ...old, name: 'Replacement child', updatedAt: old.updatedAt + 1 })
    finishRead()
    await tracker.finish()
    assert.equal(reader.read('chat', 'child').detail?.name, 'Replacement child')
    reader.deleteRun('chat', new Set(['new-request']))
    assert.equal(reader.read('chat').agents.length, 0)
    assert.equal(readdirSync(root, { recursive: true }).some(name => String(name).endsWith('.json')), false)
  } finally { finishRead(); await tracker.finish(); rmSync(root, { recursive: true, force: true }) }
})
