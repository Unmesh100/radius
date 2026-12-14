import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import { SubagentStore } from '../../src/main/lib/chat/subagent-store.ts'
import { ClaudeSubagentTracker, claudeSubagentId } from '../../src/main/lib/claude-code/subagent-tracker.ts'
import { ClaudeCodeCanonicalEventNormalizer } from '../../src/main/lib/claude-code/claude-code-canonical-events.ts'
import { readExistingClaudeSubagent } from '../../src/main/lib/claude-code/subagent-history.ts'

function setup() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'claude-subagents-'))
  const store = new SubagentStore(root)
  const tracker = new ClaudeSubagentTracker('chat', root, store)
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('parent', false, root)
  let seq = 0
  return { root, store, tracker, send: (value: Record<string, unknown>, request = 'request') => {
    const message = { session_id: 'native', uuid: `uuid-${++seq}`, ...value } as SDKMessage
    return tracker.observe(message, normalizer.normalize(message), request)
  }, close: () => { tracker.close(); rmSync(root, { recursive: true, force: true }) } }
}
const launch = (tool = 'launch', name = 'UI probe') => ({ type: 'assistant', parent_tool_use_id: null,
  message: { id: `msg-${tool}`, content: [{ type: 'tool_use', id: tool, name: 'Agent', input: { description: name, prompt: 'Review this layout.', subagent_type: 'general-purpose' } }] } })
const start = (run = '001', tool = 'launch', id = 'child') => ({ type: 'system', subtype: 'task_started', task_id: id,
  run_id: run, tool_use_id: tool, task_type: 'local_agent', subagent_type: 'general-purpose', description: 'UI probe', is_backgrounded: false })
const childText = (text: string, tool = 'launch', id = 'child', uuid?: string) => ({ type: 'assistant', agent_id: id,
  parent_tool_use_id: tool, ...(uuid ? { uuid } : {}), message: { id: `msg-${text}`, model: 'claude-haiku-5-5', content: [{ type: 'text', text }] } })
const finish = (run = '001', status = 'completed', id = 'child') => ({ type: 'system', subtype: 'task_notification', task_id: id, run_id: run, status, summary: 'Done' })

test('native foreground child captures tools, output, text and model without duplicating the parent Agent row', () => {
  const s = setup()
  try {
    assert.deepEqual(s.send(launch()), [])
    const started = s.send(start())
    assert.equal(started[0]?.payload?.toolName, 'ClaudeSubagentActivity')
    assert.equal(started[0]?.payload?.args?.activity, 'started')
    s.send({ type: 'user', agent_id: 'child', parent_tool_use_id: 'launch', message: { content: [{ type: 'text', text: 'PRIVATE_CHILD_PROMPT' }] } })
    s.send({ type: 'assistant', agent_id: 'child', parent_tool_use_id: 'launch', message: { id: 'tool-message', model: 'claude-haiku-5-5', content: [
      { type: 'tool_use', name: 'Bash', id: 'command', input: { command: 'printf CHILD_OUTPUT' } },
    ] } })
    s.send({ type: 'user', agent_id: 'child', parent_tool_use_id: 'launch', message: { content: [{ type: 'tool_result', tool_use_id: 'command', content: 'CHILD_OUTPUT' }] } })
    assert.deepEqual(s.send(childText('CHILD_FINAL')), [])
    // A terminal patch is not the notification that owns completion.
    s.send({ type: 'system', subtype: 'task_updated', task_id: 'child', run_id: '001', patch: { status: 'completed' } })
    assert.equal(s.store.read('chat').agents[0]?.status, 'running')
    assert.equal(s.send(finish()).at(-1)?.payload?.args?.activity, 'completed')
    assert.deepEqual(s.send({ type: 'user', parent_tool_use_id: null, tool_use_result: { agentId: 'child', resolvedModel: 'claude-haiku-5-5' },
      message: { content: [{ type: 'tool_result', tool_use_id: 'launch', content: 'CHILD_FINAL' }] } }), [])
    const detail = s.store.read('chat', claudeSubagentId('native', 'child')).detail!
    assert.equal(detail.name, 'UI probe')
    assert.equal(detail.initialPrompt, 'Review this layout.')
    assert.equal(detail.agentType, 'general-purpose')
    assert.equal(detail.model, 'claude-haiku-5-5')
    assert.equal(detail.status, 'completed')
    assert.match(JSON.stringify(detail.runs), /CHILD_OUTPUT/)
    assert.match(JSON.stringify(detail.runs), /CHILD_FINAL/)
    assert.doesNotMatch(JSON.stringify(detail.runs), /PRIVATE_CHILD_PROMPT/)
    assert.equal(s.store.read('another-chat', detail.threadId).detail, undefined)
    assert.deepEqual(new SubagentStore(s.root).read('chat', detail.threadId).detail, detail, 'reload reads the same captured transcript')
  } finally { s.close() }
})

test('resumed task reuses identity, retains history, and rejects old runs and spawning-tool frames', () => {
  const s = setup()
  try {
    s.send(launch()); s.send(start()); s.send(childText('FIRST')); s.send(finish())
    s.send(launch('resume'))
    s.send(start('002', 'resume'), 'second-request')
    s.send(finish('001'))
    s.send(start('001'))
    s.send(childText('STALE_CHILD', 'launch'))
    s.send(childText('SECOND', 'resume', 'child', 'repeat-uuid'))
    s.send(childText('SECOND', 'resume', 'child', 'repeat-uuid'))
    let detail = s.store.read('chat', claudeSubagentId('native', 'child')).detail!
    assert.equal(detail.status, 'running')
    assert.equal(detail.runs.length, 2)
    assert.match(JSON.stringify(detail.runs), /FIRST/)
    assert.match(JSON.stringify(detail.runs), /SECOND/)
    assert.doesNotMatch(JSON.stringify(detail.runs), /STALE_CHILD/)
    s.send(finish('002', 'failed'))
    detail = s.store.read('chat', detail.threadId).detail!
    assert.equal(detail.status, 'failed')
    assert.equal(s.store.read('chat').agents.length, 1)
  } finally { s.close() }
})

test('resubmitting a parent turn cannot restore its pruned child output from memory', () => {
  const s = setup()
  try {
    s.send(launch()); s.send(start()); s.send(childText('RETAINED_FIRST')); s.send(finish())
    s.send(launch('resume'), 'removed-request'); s.send(start('002', 'resume'), 'removed-request')
    s.send(childText('REMOVED_SECOND', 'resume'), 'removed-request'); s.send(finish('002'), 'removed-request')
    s.store.deleteRun('chat', new Set(['removed-request']))
    s.send(launch('replacement'), 'replacement-request'); s.send(start('003', 'replacement'), 'replacement-request')
    s.send(childText('REPLACEMENT_THIRD', 'replacement'), 'replacement-request')
    const runs = JSON.stringify(s.store.read('chat', claudeSubagentId('native', 'child')).detail?.runs)
    assert.match(runs, /RETAINED_FIRST/)
    assert.match(runs, /REPLACEMENT_THIRD/)
    assert.doesNotMatch(runs, /REMOVED_SECOND/)
  } finally { s.close() }
})

test('membership recovery stops an expired child and accepts a later terminal outcome', () => {
  const s = setup()
  try {
    s.send(launch()); s.send({ ...start(), is_backgrounded: true })
    s.send({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'child', run_id: '001', task_type: 'local_agent', description: 'UI probe' }] })
    const expired = s.send({ type: 'system', subtype: 'background_tasks_changed', tasks: [] })
    assert.equal(s.store.read('chat').agents[0]?.status, 'interrupted')
    assert.ok(expired.some(event => event.payload?.args?.activity === 'interrupted'))
    const completed = s.send(finish())
    assert.equal(s.store.read('chat').agents[0]?.status, 'completed')
    assert.ok(completed.some(event => event.payload?.args?.activity === 'completed'))
  } finally { s.close() }
})

test('snapshots preserve foreground work and recover the same background run without losing trailing text', () => {
  const s = setup()
  const empty = { type: 'system', subtype: 'background_tasks_changed', tasks: [] }
  const live = { ...empty, tasks: [{ task_id: 'child', run_id: '001', task_type: 'local_agent', description: 'UI probe' }] }
  try {
    s.send(launch()); s.send(start()); s.send(empty)
    assert.equal(s.store.read('chat').agents[0]?.status, 'running', 'foreground children do not belong to background membership')
    s.send({ type: 'system', subtype: 'task_updated', task_id: 'child', run_id: '001', patch: { is_backgrounded: true } })
    s.send(live); s.send(empty)
    assert.deepEqual(s.send(empty), [], 'repeated empty levels do not repeat lifecycle rows')
    s.send(childText('TRAILING_BLOCK'))
    s.send(live)
    const detail = s.store.read('chat', claudeSubagentId('native', 'child')).detail!
    assert.equal(detail.status, 'running')
    assert.equal(detail.runs.length, 1)
    assert.match(JSON.stringify(detail.runs), /TRAILING_BLOCK/)
    s.send(empty); s.tracker.stop(); s.send(finish()); s.send(live)
    assert.equal(s.store.read('chat').agents[0]?.status, 'interrupted', 'explicit stop remains terminal')
  } finally { s.close() }
})

test('resuming after membership loss settles unfinished tools in the retained run', () => {
  const s = setup()
  try {
    s.send(launch()); s.send({ ...start(), is_backgrounded: true })
    s.send({ type: 'assistant', agent_id: 'child', parent_tool_use_id: 'launch', message: { id: 'unfinished-command', content: [
      { type: 'tool_use', name: 'Bash', id: 'old-command', input: { command: 'sleep 10' } },
    ] } })
    s.send({ type: 'system', subtype: 'background_tasks_changed', tasks: [] })
    s.send(launch('resume')); s.send(start('002', 'resume'), 'resumed-request')
    s.send(childText('RESUMED_OUTPUT', 'resume'), 'resumed-request')
    const detail = s.store.read('chat', claudeSubagentId('native', 'child')).detail!
    assert.equal(detail.status, 'running')
    assert.equal(detail.runs.length, 2)
    const oldGroup = detail.runs[0].items.find(item => item.kind === 'interleaved-explore')
    assert.ok(oldGroup?.kind === 'interleaved-explore')
    const oldTool = oldGroup.items.find(item => item.kind === 'tool' && item.callId === 'old-command')
    assert.ok(oldTool?.kind === 'tool')
    assert.ok(['completed', 'cancelled', 'skipped'].includes(oldTool.status), 'the prior command must not appear active during the resumed run')
    assert.ok(oldTool.completedAtMs)
    assert.equal(oldGroup.isActive, false)
    assert.match(JSON.stringify(detail.runs[1]), /RESUMED_OUTPUT/)
    s.send(finish('001'))
    assert.equal(s.store.read('chat').agents[0]?.status, 'running', 'late old completion cannot finish the resumed run')
  } finally { s.close() }
})

test('failed launches stay visible and ambient tasks never become subagents', () => {
  const s = setup()
  try {
    s.send(launch())
    const events = s.send({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'launch', is_error: true, content: 'Could not start' }] } })
    assert.equal(events[0]?.status, 'failed')
    s.send({ ...start(), ambient: true })
    s.send(childText('HIDDEN'))
    assert.equal(s.store.read('chat').agents.length, 0)
  } finally { s.close() }
})

test('child blocks before task_started adopt the native run without losing or duplicating history', () => {
  const s = setup()
  try {
    s.send(launch())
    assert.equal(s.send(childText('EARLY')).length, 1)
    assert.deepEqual(s.send(start()), [])
    s.send(childText('LATER'))
    s.send(finish())
    const detail = s.store.read('chat', claudeSubagentId('native', 'child')).detail!
    assert.equal(detail.runs.length, 1)
    assert.equal(detail.status, 'completed')
    assert.match(JSON.stringify(detail.runs), /EARLY/)
    assert.match(JSON.stringify(detail.runs), /LATER/)
  } finally { s.close() }
})

test('nested native lifecycle rows belong to the launching child transcript', () => {
  const s = setup()
  try {
    s.send(launch()); s.send(start())
    s.send({ ...launch('nested', 'Nested audit'), agent_id: 'child', parent_tool_use_id: 'launch' })
    assert.deepEqual(s.send({ ...start('002', 'nested', 'grandchild'), parent_task_id: 'child' }), [])
    s.send(childText('NESTED_ANSWER', 'nested', 'grandchild'))
    assert.deepEqual(s.send(finish('002', 'completed', 'grandchild')), [])
    const detail = s.store.read('chat', claudeSubagentId('native', 'child')).detail!
    assert.match(JSON.stringify(detail.runs), /ClaudeSubagentActivity/)
    assert.match(JSON.stringify(detail.runs), /claude:native:grandchild/)
    assert.doesNotMatch(JSON.stringify(detail.runs), /NESTED_ANSWER/)
    assert.equal(s.store.read('chat').agents.length, 2)
  } finally { s.close() }
})

test('stop settles child output once and late activity cannot revive deleted history', () => {
  const s = setup()
  try {
    s.send(launch()); s.send(start()); s.send(childText('PARTIAL'))
    assert.equal(s.tracker.stop()[0]?.payload?.args?.activity, 'interrupted')
    assert.deepEqual(s.tracker.stop(), [])
    s.send(childText('LATE'))
    assert.doesNotMatch(JSON.stringify(s.store.read('chat', claudeSubagentId('native', 'child'))), /LATE/)
    s.store.deleteConversation('chat')
    s.send(launch('resume')); s.send(start('002', 'resume')); s.send(childText('DELETED', 'resume'))
    s.tracker.close()
    assert.deepEqual(s.store.read('chat').agents, [])
  } finally { s.close() }
})

test('history recovery proves native ownership and does not start or resume an SDK query', async () => {
  const calls: string[] = []
  const sdk = { listSubagents: async () => { calls.push('list'); return ['owned'] }, getSubagentMessages: async () => {
    calls.push('read')
    return [{ type: 'user', uuid: 'input', message: { content: 'Recovered assignment' } },
      { type: 'assistant', uuid: 'm', session_id: 'native', parent_tool_use_id: null, parent_agent_id: null,
      message: { id: 'm', model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'RECOVERED' }] } }] as never
  } }
  assert.equal(await readExistingClaudeSubagent('native', claudeSubagentId('foreign', 'owned'), sdk), undefined)
  assert.deepEqual(calls, [])
  assert.equal(await readExistingClaudeSubagent('native', claudeSubagentId('native', 'unrelated'), sdk), undefined)
  assert.deepEqual(calls, ['list'])
  const result = await readExistingClaudeSubagent('native', claudeSubagentId('native', 'owned'), sdk)
  assert.match(JSON.stringify(result?.runs), /RECOVERED/)
  assert.equal(result?.initialPrompt, 'Recovered assignment')
  assert.equal(result?.model, 'claude-haiku-5-5')
})
