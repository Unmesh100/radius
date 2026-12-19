import test from 'node:test'
import assert from 'node:assert/strict'

import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import { ClaudeCodeCanonicalEventNormalizer } from '../../src/main/lib/claude-code/claude-code-canonical-events.ts'

function assistantToolUse(args: {
  toolId: string
  toolName: string
  input?: Record<string, unknown>
  parentToolUseId?: string | null
}): SDKMessage {
  return {
    type: 'assistant',
    parent_tool_use_id: args.parentToolUseId ?? null,
    message: {
      id: `msg-${args.toolId}`,
      content: [{ type: 'tool_use', id: args.toolId, name: args.toolName, input: args.input ?? {} }],
    },
  } as unknown as SDKMessage
}

function systemMessage(fields: Record<string, unknown>): SDKMessage {
  return { type: 'system', ...fields } as unknown as SDKMessage
}

for (const snapshotFirst of [false, true]) {
  test(`new task start survives an older empty snapshot (snapshotFirst=${snapshotFirst})`, () => {
    const normalizer = new ClaudeCodeCanonicalEventNormalizer('run')
    const task = { task_id: 'new-agent', task_type: 'local_agent', description: 'Audit' }
    const snapshot = systemMessage({ subtype: 'background_tasks_changed', tasks: [task] })
    normalizer.normalize(systemMessage({ subtype: 'background_tasks_changed', tasks: [] }))
    if (snapshotFirst) normalizer.normalize(snapshot)
    const started = normalizer.normalize(systemMessage({ subtype: 'task_started', ...task }))
    assert.ok(started.some((event) => event.kind === 'tool.started' && event.payload?.toolId === 'claude-task-new-agent'))
    if (!snapshotFirst) normalizer.normalize(snapshot)
    const progress = normalizer.normalize(systemMessage({ subtype: 'task_progress', ...task, summary: 'Reading files' }))
    assert.ok(progress.some((event) => event.payload?.label === 'Reading files'))
    normalizer.normalize(systemMessage({ subtype: 'background_tasks_changed', tasks: [] }))
    assert.deepEqual(normalizer.normalize(systemMessage({ subtype: 'task_started', ...task })), [], 'a duplicate start cannot undo a later empty snapshot')
  })
}

test('late starts cannot revive snapshot-only removed or ambient tasks', () => {
  for (const ambient of [false, true]) {
    const normalizer = new ClaudeCodeCanonicalEventNormalizer('run')
    const task = { task_id: 'known-agent', task_type: 'local_agent', description: 'Audit', ambient }
    normalizer.normalize(systemMessage({ subtype: 'background_tasks_changed', tasks: [task] }))
    if (!ambient) normalizer.normalize(systemMessage({ subtype: 'background_tasks_changed', tasks: [] }))
    assert.deepEqual(normalizer.normalize(systemMessage({ subtype: 'task_started', ...task, ambient: false })), [])
  }
})

test('normalizer maps refreshed tool names to non-generic labels', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')
  const cases: Array<[string, string]> = [
    ['Agent', 'Running subagent'],
    ['Monitor', 'Monitoring'],
    ['Workflow', 'Running workflow'],
    ['TaskStop', 'Stopping task'],
    ['TaskCreate', 'Updating tasks'],
    ['AskUserQuestion', 'Asking a question'],
    ['ExitPlanMode', 'Presenting plan'],
    ['EnterWorktree', 'Creating worktree'],
  ]
  for (const [toolName, label] of cases) {
    const events = normalizer.normalize(assistantToolUse({ toolId: `tool-${toolName}`, toolName, input: { x: 1 } }))
    assert.equal(events.length, 1, toolName)
    assert.equal(events[0].kind, 'tool.started')
    assert.equal(events[0].payload.label, label)
  }
})

test('Claude internal ToolSearch lifecycle stays out of the transcript', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')
  const started = normalizer.normalize(assistantToolUse({
    toolId: 'tool-search-1',
    toolName: 'ToolSearch',
    input: { query: 'select:mcp__radius_browser__browser_claim_tab' },
  }))
  assert.deepEqual(started, [])

  const completed = normalizer.normalize({
    type: 'user',
    message: {
      content: [{
        type: 'tool_result',
        tool_use_id: 'tool-search-1',
        content: '',
      }],
    },
  } as unknown as SDKMessage)
  assert.deepEqual(completed, [])
})

test('browser claim completion keeps structured target metadata when display text is externalized', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')
  normalizer.normalize(assistantToolUse({
    toolId: 'claim-reddit',
    toolName: 'mcp__radius_browser__browser_claim_tab',
    input: { tabId: 'tab_6' },
  }))

  const [completed] = normalizer.normalize({
    type: 'user',
    message: {
      content: [{
        type: 'tool_result',
        tool_use_id: 'claim-reddit',
        content: 'Error: result exceeds maximum allowed tokens. Output has been saved to disk.',
        structuredContent: {
          claimed: {
            tabId: '6',
            browserTabId: '8',
            targetId: 'wc:8',
            webContentsId: 6,
            url: 'https://www.reddit.com/',
            title: 'Reddit - The heart of the internet',
            favicon: 'https://www.redditstatic.com/shreddit/assets/favicon/192x192.png',
          },
          target: {
            id: 8,
            webContentsId: 8,
            browserTabId: '8',
            targetId: 'wc:8',
            url: 'https://www.reddit.com/',
            title: 'Reddit - The heart of the internet',
            favicon: 'https://www.redditstatic.com/shreddit/assets/favicon/192x192.png',
          },
        },
      }],
    },
  } as unknown as SDKMessage)

  const result = completed.payload.result as {
    success?: { details?: { claimed?: Record<string, unknown> } }
  }
  const claimed = result.success?.details?.claimed
  assert.equal(claimed?.tabId, '6')
  assert.equal(claimed?.browserTabId, '8')
  assert.equal(claimed?.targetId, 'wc:8')
  assert.equal(claimed?.url, 'https://www.reddit.com/')
  assert.equal(
    claimed?.favicon,
    'https://www.redditstatic.com/shreddit/assets/favicon/192x192.png',
  )
})

test('successful TaskCreate and TaskUpdate completions emit provider-neutral plan mutations', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')
  normalizer.normalize(assistantToolUse({
    toolId: 'create-1',
    toolName: 'TaskCreate',
    input: {
      subject: 'Inspect the current flow',
      description: 'Inspect the current flow',
      activeForm: 'Inspecting the current flow',
    },
  }))
  const created = normalizer.normalize({
    type: 'user',
    message: {
      content: [{
        type: 'tool_result',
        tool_use_id: 'create-1',
        content: 'Task #1 created successfully: Inspect the current flow',
      }],
    },
  } as unknown as SDKMessage)
  assert.deepEqual(created[0].payload.planMutation, {
    operation: 'upsert',
    id: '1',
    content: 'Inspect the current flow',
    status: 'pending',
  })

  const [updateStarted] = normalizer.normalize(assistantToolUse({
    toolId: 'update-1',
    toolName: 'TaskUpdate',
    input: { taskId: '1', status: 'in_progress' },
  }))
  assert.equal(updateStarted.payload.planMutation, undefined)

  const [updated] = normalizer.normalize({
    type: 'user',
    message: {
      content: [{
        type: 'tool_result',
        tool_use_id: 'update-1',
        content: 'Task #1 updated successfully',
      }],
    },
  } as unknown as SDKMessage)
  assert.deepEqual(updated.payload.planMutation, {
    operation: 'upsert',
    id: '1',
    status: 'in_progress',
  })
})

test('failed TaskUpdate completions do not emit plan mutations', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')
  const [started] = normalizer.normalize(assistantToolUse({
    toolId: 'update-failed',
    toolName: 'TaskUpdate',
    input: { taskId: '1', status: 'completed' },
  }))
  assert.equal(started.payload.planMutation, undefined)

  const [failed] = normalizer.normalize({
    type: 'user',
    message: {
      content: [{
        type: 'tool_result',
        tool_use_id: 'update-failed',
        content: 'Task update rejected',
        is_error: true,
      }],
    },
  } as unknown as SDKMessage)

  assert.equal(failed.status, 'failed')
  assert.equal(failed.payload.planMutation, undefined)
})

test('task_started flips the spawning tool row to a background label', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')
  normalizer.normalize(assistantToolUse({ toolId: 'bash-1', toolName: 'Bash', input: { command: 'sleep 90', run_in_background: true } }))
  const events = normalizer.normalize(systemMessage({
    subtype: 'task_started',
    task_id: 'task-1',
    tool_use_id: 'bash-1',
    description: 'sleep then report',
    task_type: 'local_bash',
  }))
  assert.equal(events.length, 1)
  assert.equal(events[0].kind, 'tool.started')
  assert.equal(events[0].payload.toolId, 'bash-1')
  assert.equal(events[0].payload.label, 'Running in background: sleep then report')
})

test('task_started without tool_use_id synthesizes a task row; skip_transcript stays silent', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')
  const events = normalizer.normalize(systemMessage({
    subtype: 'task_started',
    task_id: 'task-2',
    description: 'unbound watcher',
    task_type: 'local_bash',
  }))
  assert.equal(events.length, 1)
  assert.equal(events[0].payload.toolId, 'claude-task-task-2')

  const ambient = normalizer.normalize(systemMessage({
    subtype: 'task_started',
    task_id: 'task-ambient',
    description: 'housekeeping watcher',
    ambient: true,
  }))
  assert.deepEqual(ambient, [])

  const silent = normalizer.normalize(systemMessage({
    subtype: 'task_started',
    task_id: 'task-3',
    description: 'housekeeping',
    skip_transcript: true,
  }))
  assert.deepEqual(silent, [])
  // Later lifecycle messages for the skipped task stay silent too.
  const silentDone = normalizer.normalize(systemMessage({
    subtype: 'task_notification',
    task_id: 'task-3',
    status: 'completed',
    summary: 'done',
  }))
  assert.deepEqual(silentDone, [])
})

test('task_progress composes the one-line activity label', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')
  normalizer.normalize(assistantToolUse({
    toolId: 'agent-1',
    toolName: 'Agent',
    input: { description: 'explore auth module', prompt: '...', run_in_background: true },
  }))
  normalizer.normalize(systemMessage({
    subtype: 'task_started',
    task_id: 'task-4',
    tool_use_id: 'agent-1',
    description: 'explore auth module',
    task_type: 'local_agent',
    subagent_type: 'Explore',
  }))
  const events = normalizer.normalize(systemMessage({
    subtype: 'task_progress',
    task_id: 'task-4',
    tool_use_id: 'agent-1',
    description: 'explore auth module',
    summary: 'Reading token refresh code',
    last_tool_name: 'Grep',
    usage: { total_tokens: 1200, tool_uses: 7, duration_ms: 41_000 },
  }))
  assert.equal(events.length, 1)
  assert.equal(events[0].kind, 'tool.started')
  assert.equal(events[0].payload.label, 'Reading token refresh code · Grep · 7 tools · 41s')
})

test('task_notification completes the row with status and summary payload', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')
  normalizer.normalize(systemMessage({
    subtype: 'task_started',
    task_id: 'task-5',
    tool_use_id: 'bash-2',
    description: 'build the app',
  }))
  const completed = normalizer.normalize(systemMessage({
    subtype: 'task_notification',
    task_id: 'task-5',
    tool_use_id: 'bash-2',
    status: 'completed',
    summary: 'Build succeeded',
    output_file: '/tmp/task-5.log',
    usage: { total_tokens: 10, tool_uses: 1, duration_ms: 90_000 },
  }))
  assert.equal(completed.length, 1)
  assert.equal(completed[0].kind, 'tool.completed')
  assert.equal(completed[0].status, 'completed')
  const result = completed[0].payload.result as { success?: { text?: string; output_file?: string } }
  assert.equal(result.success?.text, 'Build succeeded')
  assert.equal(result.success?.output_file, '/tmp/task-5.log')

  const normalizer2 = new ClaudeCodeCanonicalEventNormalizer('run-1')
  normalizer2.normalize(systemMessage({ subtype: 'task_started', task_id: 'task-6', description: 'flaky job' }))
  const failed = normalizer2.normalize(systemMessage({
    subtype: 'task_notification', task_id: 'task-6', status: 'failed', summary: 'exit 1',
  }))
  assert.equal(failed[0].kind, 'tool.completed')
  assert.equal(failed[0].status, 'failed')

  const normalizer3 = new ClaudeCodeCanonicalEventNormalizer('run-1')
  normalizer3.normalize(systemMessage({ subtype: 'task_started', task_id: 'task-7', description: 'watcher' }))
  const stopped = normalizer3.normalize(systemMessage({
    subtype: 'task_notification', task_id: 'task-7', status: 'stopped', summary: 'killed',
  }))
  assert.equal(stopped[0].status, 'cancelled')
})

test('task_updated repaints only on is_backgrounded', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')
  normalizer.normalize(systemMessage({ subtype: 'task_started', task_id: 'task-8', description: 'long build' }))
  const noop = normalizer.normalize(systemMessage({
    subtype: 'task_updated', task_id: 'task-8', patch: { status: 'running' },
  }))
  assert.deepEqual(noop, [])
  const backgrounded = normalizer.normalize(systemMessage({
    subtype: 'task_updated', task_id: 'task-8', patch: { is_backgrounded: true },
  }))
  assert.equal(backgrounded.length, 1)
  assert.equal(backgrounded[0].payload.label, 'Running in background: long build')
})

test('subagent messages collapse into a live label on the parent Agent row', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')
  normalizer.normalize(assistantToolUse({
    toolId: 'agent-9',
    toolName: 'Agent',
    input: { description: 'map the reducer', prompt: '...' },
  }))

  // Subagent text/thinking/results are suppressed entirely.
  const text = normalizer.normalize({
    type: 'assistant',
    parent_tool_use_id: 'agent-9',
    message: { id: 'sub-msg-1', content: [{ type: 'text', text: 'working on it' }] },
  } as unknown as SDKMessage)
  assert.deepEqual(text, [])
  const toolResult = normalizer.normalize({
    type: 'user',
    parent_tool_use_id: 'agent-9',
    message: { content: [{ type: 'tool_result', tool_use_id: 'sub-tool-1', content: 'ok' }] },
  } as unknown as SDKMessage)
  assert.deepEqual(toolResult, [])

  // Subagent tool_use bumps counters and repaints the parent row only.
  const first = normalizer.normalize(assistantToolUse({
    toolId: 'sub-tool-1', toolName: 'Grep', input: { pattern: 'x' }, parentToolUseId: 'agent-9',
  }))
  assert.equal(first.length, 1)
  assert.equal(first[0].payload.toolId, 'agent-9')
  assert.match(String(first[0].payload.label), /^map the reducer · Grep · 1 tool · \d+s$/)

  const second = normalizer.normalize(assistantToolUse({
    toolId: 'sub-tool-2', toolName: 'Read', input: { file_path: '/x' }, parentToolUseId: 'agent-9',
  }))
  assert.match(String(second[0].payload.label), /^map the reducer · Read · 2 tools · \d+s$/)
})

test('subagent activity stops repainting after the parent row completed', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')
  normalizer.normalize(assistantToolUse({ toolId: 'agent-10', toolName: 'Agent', input: { description: 'quick job' } }))
  normalizer.normalize({
    type: 'user',
    parent_tool_use_id: null,
    message: { content: [{ type: 'tool_result', tool_use_id: 'agent-10', content: 'done' }] },
  } as unknown as SDKMessage)
  const stray = normalizer.normalize(assistantToolUse({
    toolId: 'sub-tool-3', toolName: 'Bash', parentToolUseId: 'agent-10',
  }))
  assert.deepEqual(stray, [])
})

test('tool_progress heartbeats repaint long-running top-level tools only', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')
  normalizer.normalize(assistantToolUse({ toolId: 'bash-3', toolName: 'Bash', input: { command: 'make build' } }))
  const early = normalizer.normalize({
    type: 'tool_progress', tool_use_id: 'bash-3', tool_name: 'Bash', parent_tool_use_id: null, elapsed_time_seconds: 3,
  } as unknown as SDKMessage)
  assert.deepEqual(early, [])
  const later = normalizer.normalize({
    type: 'tool_progress', tool_use_id: 'bash-3', tool_name: 'Bash', parent_tool_use_id: null, elapsed_time_seconds: 42,
  } as unknown as SDKMessage)
  assert.equal(later.length, 1)
  assert.equal(later[0].payload.label, 'Running command (42s)')
  const subagent = normalizer.normalize({
    type: 'tool_progress', tool_use_id: 'sub-tool-9', tool_name: 'Bash', parent_tool_use_id: 'agent-1', elapsed_time_seconds: 42,
  } as unknown as SDKMessage)
  assert.deepEqual(subagent, [])
})

test('a background launch keeps the tool row running until task_notification', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')
  normalizer.normalize(assistantToolUse({
    toolId: 'bash-bg',
    toolName: 'Bash',
    input: { command: 'sleep 90', run_in_background: true, description: 'sleep then report' },
  }))

  // The launch tool_result must NOT complete the row — the task is still running.
  const launch = normalizer.normalize({
    type: 'user',
    parent_tool_use_id: null,
    message: { content: [{ type: 'tool_result', tool_use_id: 'bash-bg', content: 'Command running in background with ID: task-9' }] },
    tool_use_result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'task-9' },
  } as unknown as SDKMessage)
  assert.equal(launch.length, 1)
  assert.equal(launch[0].kind, 'tool.started')
  assert.equal(launch[0].status, 'running')
  assert.equal(launch[0].payload.label, 'Running in background: sleep then report')

  // Progress keeps repainting the live row; notification finally completes it.
  const progress = normalizer.normalize(systemMessage({
    subtype: 'task_progress',
    task_id: 'task-9',
    tool_use_id: 'bash-bg',
    description: 'sleep then report',
    usage: { total_tokens: 0, tool_uses: 0, duration_ms: 30_000 },
  }))
  assert.equal(progress.length, 1)
  assert.equal(progress[0].kind, 'tool.started')

  const done = normalizer.normalize(systemMessage({
    subtype: 'task_notification',
    task_id: 'task-9',
    tool_use_id: 'bash-bg',
    status: 'completed',
    summary: 'done',
  }))
  assert.equal(done.length, 1)
  assert.equal(done[0].kind, 'tool.completed')
  assert.equal(done[0].status, 'completed')
})

test('an async_launched subagent row stays running and later task chatter never reopens completed rows', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')
  normalizer.normalize(assistantToolUse({
    toolId: 'agent-bg',
    toolName: 'Agent',
    input: { description: 'map the extension system', prompt: '...', run_in_background: true },
  }))
  const launch = normalizer.normalize({
    type: 'user',
    parent_tool_use_id: null,
    message: { content: [{ type: 'tool_result', tool_use_id: 'agent-bg', content: 'launched' }] },
    tool_use_result: { status: 'async_launched', agentId: 'a1', description: 'map the extension system', prompt: '...', outputFile: '/tmp/a1' },
  } as unknown as SDKMessage)
  assert.equal(launch[0].kind, 'tool.started')
  assert.equal(launch[0].payload.label, 'Running in background: map the extension system')

  // A FOREGROUND subagent that already completed must not be reopened by
  // late task_progress for its tool_use id.
  normalizer.normalize(assistantToolUse({ toolId: 'agent-fg', toolName: 'Agent', input: { description: 'quick job' } }))
  const completed = normalizer.normalize({
    type: 'user',
    parent_tool_use_id: null,
    message: { content: [{ type: 'tool_result', tool_use_id: 'agent-fg', content: 'all done' }] },
  } as unknown as SDKMessage)
  assert.equal(completed[0].kind, 'tool.completed')
  assert.equal(completed[0].payload.label, 'Ran subagent: quick job')
  const stale = normalizer.normalize(systemMessage({
    subtype: 'task_progress',
    task_id: 'task-late',
    tool_use_id: 'agent-fg',
    description: 'quick job',
    usage: { total_tokens: 1, tool_uses: 1, duration_ms: 1_000 },
  }))
  assert.deepEqual(stale, [], 'completed rows are never repainted by task events')
})

test('setRunId restamps raw provenance for later turns', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')
  const first = normalizer.normalize(assistantToolUse({ toolId: 'tool-a', toolName: 'Read', input: { file_path: '/a' } }))
  assert.equal((first[0].raw as { inspector_run_id?: string }).inspector_run_id, 'run-1')
  normalizer.setRunId('run-2')
  const second = normalizer.normalize(assistantToolUse({ toolId: 'tool-b', toolName: 'Read', input: { file_path: '/b' } }))
  assert.equal((second[0].raw as { inspector_run_id?: string }).inspector_run_id, 'run-2')
})

test('cancelRunningBackgroundTasks cancels rows and tombstones late notifications', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')
  normalizer.normalize(assistantToolUse({
    toolId: 'agent-bg',
    toolName: 'Agent',
    input: { description: 'survey repo', prompt: '...', run_in_background: true },
  }))
  normalizer.normalize(systemMessage({
    subtype: 'task_started',
    task_id: 'task-bg',
    tool_use_id: 'agent-bg',
    description: 'survey repo',
    task_type: 'local_agent',
  }))
  normalizer.normalize(systemMessage({
    subtype: 'task_started',
    task_id: 'task-silent',
    description: 'housekeeping',
    skip_transcript: true,
  }))

  const cancelled = normalizer.cancelRunningBackgroundTasks()
  assert.equal(cancelled.length, 1, 'skip_transcript tasks produce no row')
  assert.equal(cancelled[0].kind, 'tool.completed')
  assert.equal(cancelled[0].status, 'cancelled')
  assert.equal(cancelled[0].payload.toolId, 'agent-bg')
  assert.equal(cancelled[0].payload.label, 'Stopped background task: survey repo')

  // The SDK's own late stopped-notification is swallowed, not resurrected.
  const late = normalizer.normalize(systemMessage({
    subtype: 'task_notification',
    task_id: 'task-bg',
    tool_use_id: 'agent-bg',
    status: 'stopped',
  }))
  assert.deepEqual(late, [])
  const lateSilent = normalizer.normalize(systemMessage({
    subtype: 'task_notification',
    task_id: 'task-silent',
    status: 'stopped',
  }))
  assert.deepEqual(lateSilent, [])

  // A tombstone is consumed once: an unrelated NEW task with the same id later
  // would still render (fresh task_started recreates state).
  const events = normalizer.normalize(systemMessage({
    subtype: 'task_started',
    task_id: 'task-bg',
    tool_use_id: 'agent-bg2',
    description: 'second run',
    task_type: 'local_agent',
  }))
  assert.equal(events.length, 1)
  assert.equal(events[0].payload.toolId, 'agent-bg2')
})

test('task settlement emits a marker row only when text streamed past the launch', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')

  // No interim text: settlement only completes the anchored row in place.
  normalizer.normalize(assistantToolUse({ toolId: 'agent-a', toolName: 'Agent', input: { description: 'quiet task', run_in_background: true } }))
  normalizer.normalize(systemMessage({ subtype: 'task_started', task_id: 'task-a', tool_use_id: 'agent-a', description: 'quiet task', task_type: 'local_agent' }))
  const quiet = normalizer.normalize(systemMessage({ subtype: 'task_notification', task_id: 'task-a', tool_use_id: 'agent-a', status: 'completed', summary: 'done' }))
  assert.equal(quiet.length, 1)
  assert.equal(quiet[0].payload.toolId, 'agent-a')

  // Interim assistant text: the anchored row completes in place AND a fresh
  // marker row lands at the current stream position so that text demotes
  // into the work block.
  normalizer.normalize(assistantToolUse({ toolId: 'agent-b', toolName: 'Agent', input: { description: 'chatty task', run_in_background: true } }))
  normalizer.normalize(systemMessage({ subtype: 'task_started', task_id: 'task-b', tool_use_id: 'agent-b', description: 'chatty task', task_type: 'local_agent' }))
  normalizer.normalize({
    type: 'assistant',
    parent_tool_use_id: null,
    message: { id: 'msg-interim', content: [{ type: 'text', text: 'The agent is exploring — I will report back.' }] },
  } as unknown as SDKMessage)
  const settled = normalizer.normalize(systemMessage({ subtype: 'task_notification', task_id: 'task-b', tool_use_id: 'agent-b', status: 'completed', summary: 'done' }))
  assert.equal(settled.length, 2)
  assert.equal(settled[0].payload.toolId, 'agent-b')
  assert.equal(settled[0].kind, 'tool.completed')
  assert.equal(settled[1].payload.toolId, 'agent-b-settled')
  assert.equal(settled[1].kind, 'tool.completed')
  assert.equal(settled[1].status, 'completed')
  assert.equal(settled[1].payload.label, 'Finished in background: chatty task')
  const markerTool = settled[1].payload.tool as { background?: boolean }
  assert.equal(markerTool.background, true)
})

test('user stop emits a marker row for tasks whose launch text has scrolled past', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')
  normalizer.normalize(assistantToolUse({ toolId: 'agent-c', toolName: 'Agent', input: { description: 'doomed task', run_in_background: true } }))
  normalizer.normalize(systemMessage({ subtype: 'task_started', task_id: 'task-c', tool_use_id: 'agent-c', description: 'doomed task', task_type: 'local_agent' }))
  normalizer.normalize({
    type: 'assistant',
    parent_tool_use_id: null,
    message: { id: 'msg-interim-c', content: [{ type: 'text', text: 'Waiting on the background agent.' }] },
  } as unknown as SDKMessage)

  const cancelled = normalizer.cancelRunningBackgroundTasks()
  assert.equal(cancelled.length, 2)
  assert.equal(cancelled[0].payload.toolId, 'agent-c')
  assert.equal(cancelled[1].payload.toolId, 'agent-c-settled')
  assert.equal(cancelled[1].status, 'cancelled')
  assert.equal(cancelled[1].payload.label, 'Stopped background task: doomed task')
})

test('task_progress activity lines do not rename the task', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')
  normalizer.normalize(assistantToolUse({ toolId: 'agent-d', toolName: 'Agent', input: { description: 'repo overview', run_in_background: true } }))
  normalizer.normalize(systemMessage({ subtype: 'task_started', task_id: 'task-d', tool_use_id: 'agent-d', description: 'repo overview', task_type: 'local_agent' }))
  normalizer.normalize(systemMessage({
    subtype: 'task_progress',
    task_id: 'task-d',
    tool_use_id: 'agent-d',
    description: 'Reading package.json',
    usage: { total_tokens: 10, tool_uses: 1, duration_ms: 2_000 },
  }))
  const settled = normalizer.normalize(systemMessage({ subtype: 'task_notification', task_id: 'task-d', tool_use_id: 'agent-d', status: 'completed', summary: 'done' }))
  assert.equal(settled[0].payload.label, 'Ran subagent: repo overview')
})

test('anchored subagent rows flip to past tense and carry authoritative labels', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')
  normalizer.normalize(assistantToolUse({ toolId: 'agent-e', toolName: 'Agent', input: { description: 'survey repo', run_in_background: true } }))
  normalizer.normalize(systemMessage({ subtype: 'task_started', task_id: 'task-e', tool_use_id: 'agent-e', description: 'survey repo', task_type: 'local_agent' }))
  const settled = normalizer.normalize(systemMessage({ subtype: 'task_notification', task_id: 'task-e', tool_use_id: 'agent-e', status: 'completed', summary: 'done' }))
  assert.equal(settled.length, 1)
  assert.equal(settled[0].payload.label, 'Ran subagent: survey repo')
  // Without this flag the processor never applies re-emitted labels, so the
  // row would read "Running subagent: …" forever after completion.
  assert.equal(settled[0].payload.labelAuthoritative, true)
})

test('hook_started opens a tool row and hook_response completes it with the outcome', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')
  const started = normalizer.normalize(systemMessage({
    subtype: 'hook_started',
    hook_id: 'hook-1',
    hook_name: 'notify-team',
    hook_event: 'Stop',
  }))
  assert.equal(started.length, 1)
  assert.equal(started[0].kind, 'tool.started')
  assert.equal(started[0].payload.toolId, 'claude-hook-hook-1')
  assert.equal(started[0].payload.label, 'Running Stop hook: notify-team')

  // Progress frames keep the row live without repainting.
  const progress = normalizer.normalize(systemMessage({
    subtype: 'hook_progress',
    hook_id: 'hook-1',
    hook_name: 'notify-team',
    hook_event: 'Stop',
    stdout: 'posting…',
  }))
  assert.deepEqual(progress, [])

  const done = normalizer.normalize(systemMessage({
    subtype: 'hook_response',
    hook_id: 'hook-1',
    hook_name: 'notify-team',
    hook_event: 'Stop',
    outcome: 'success',
    output: 'posted',
    stdout: 'posted',
    stderr: '',
  }))
  assert.equal(done.length, 1)
  assert.equal(done[0].kind, 'tool.completed')
  assert.equal(done[0].status, 'completed')
  assert.equal(done[0].payload.toolId, 'claude-hook-hook-1')
  assert.equal(done[0].payload.label, 'Ran Stop hook: notify-team')
  const success = (done[0].payload.result as { success?: { text?: string } }).success
  assert.equal(success?.text, 'posted')
})

test('a failing hook_response completes the row as failed with stderr', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')
  normalizer.normalize(systemMessage({
    subtype: 'hook_started', hook_id: 'hook-2', hook_name: 'lint-gate', hook_event: 'PostToolUse',
  }))
  const failed = normalizer.normalize(systemMessage({
    subtype: 'hook_response',
    hook_id: 'hook-2',
    hook_name: 'lint-gate',
    hook_event: 'PostToolUse',
    outcome: 'error',
    output: '',
    stdout: '',
    stderr: 'lint failed',
    exit_code: 2,
  }))
  assert.equal(failed.length, 1)
  assert.equal(failed[0].status, 'failed')
  assert.equal(failed[0].payload.label, 'Hook failed: lint-gate')
  const error = (failed[0].payload.result as { error?: { message?: string } }).error
  assert.equal(error?.message, 'lint failed')
})

test('a session-start hook is named once, by its event and what started the session', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')
  const started = normalizer.normalize(systemMessage({
    subtype: 'hook_started', hook_id: 'start-1', hook_name: 'SessionStart:startup', hook_event: 'SessionStart',
  }))
  assert.equal(started[0].payload.label, 'Running SessionStart hook: startup')
  const done = normalizer.normalize(systemMessage({
    subtype: 'hook_response', hook_id: 'start-1', hook_name: 'SessionStart:startup', hook_event: 'SessionStart', outcome: 'success', output: 'ready',
  }))
  assert.equal(done[0].payload.label, 'Ran SessionStart hook: startup')

  normalizer.normalize(systemMessage({
    subtype: 'hook_started', hook_id: 'start-2', hook_name: 'SessionStart:resume', hook_event: 'SessionStart',
  }))
  const failed = normalizer.normalize(systemMessage({
    subtype: 'hook_response', hook_id: 'start-2', hook_name: 'SessionStart:resume', hook_event: 'SessionStart', outcome: 'error', stderr: 'no such file',
  }))
  assert.equal(failed[0].status, 'failed')
  assert.equal(failed[0].payload.label, 'Hook failed: SessionStart:resume')
})

test('a hook named after its event and matcher is not named twice', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')
  const started = normalizer.normalize(systemMessage({
    subtype: 'hook_started', hook_id: 'post-1', hook_name: 'PostToolUse:Edit', hook_event: 'PostToolUse',
  }))
  assert.equal(started[0].payload.label, 'Running PostToolUse hook: Edit')
  const done = normalizer.normalize(systemMessage({
    subtype: 'hook_response', hook_id: 'post-1', hook_name: 'PostToolUse:Edit', hook_event: 'PostToolUse', outcome: 'success', output: '',
  }))
  assert.equal(done[0].payload.label, 'Ran PostToolUse hook: Edit')
})

test('an MCP tool row is named after the tool and its server, not "Running tool"', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')
  const started = normalizer.normalize(assistantToolUse({
    toolId: 'move-1',
    toolName: 'mcp__radius_workspace__switch_workspace',
    input: { machine: 'mini' },
  }))
  const row = started.find((event) => event.kind === 'tool.started')
  assert.equal(row?.payload.toolName, 'mcp__radius_workspace__switch_workspace')
  assert.equal(row?.payload.label, 'switch_workspace')
  assert.deepEqual(row?.payload.tool, {
    kind: 'unknown',
    protocol: 'mcp',
    isExploreLike: false,
    mcp: { serverId: 'radius_workspace', toolName: 'switch_workspace' },
  })

  const completed = normalizer.normalize({
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: 'move-1', content: 'There is no folder /Users/me on mini.', is_error: true }] },
  } as unknown as SDKMessage)
  const done = completed.find((event) => event.kind === 'tool.completed')
  assert.equal(done?.status, 'failed')
  assert.equal(done?.payload.label, 'switch_workspace')
})

test('informational banners surface as notices except transcript-only info', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')
  const silent = normalizer.normalize(systemMessage({
    subtype: 'informational', content: 'ran 3 hooks', level: 'info',
  }))
  assert.deepEqual(silent, [])
  const notice = normalizer.normalize(systemMessage({
    subtype: 'informational', content: 'Stop hook prevented continuation', level: 'warning', prevent_continuation: true,
  }))
  assert.equal(notice.length, 1)
  assert.equal(notice[0].kind, 'system.notice')
  assert.equal(notice[0].payload.level, 'warning')
  assert.equal(notice[0].payload.message, 'Stop hook prevented continuation')
})

test('notifications and compaction status surface; per-request status stays silent', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')
  const notification = normalizer.normalize(systemMessage({
    subtype: 'notification', key: 'k', text: 'Session will compact soon', priority: 'high',
  }))
  assert.equal(notification.length, 1)
  assert.equal(notification[0].payload.level, 'warning')

  const requesting = normalizer.normalize(systemMessage({ subtype: 'status', status: 'requesting' }))
  assert.deepEqual(requesting, [])
  const compacting = normalizer.normalize(systemMessage({ subtype: 'status', status: 'compacting' }))
  assert.equal(compacting.length, 1)
  assert.equal(compacting[0].kind, 'tool.started')
  assert.equal(compacting[0].payload.toolName, 'Compaction')
  const compactFailed = normalizer.normalize(systemMessage({
    subtype: 'status', status: null, compact_result: 'failed', compact_error: 'too large',
  }))
  assert.equal(compactFailed.length, 1)
  assert.equal(compactFailed[0].kind, 'tool.completed')
  assert.equal(compactFailed[0].status, 'failed')
})

test('the background hold row names the tasks holding the turn open', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')
  normalizer.normalize(systemMessage({ subtype: 'task_started', task_id: 'task-h1', description: 'sleep then report' }))
  const single = normalizer.beginBackgroundHold()
  assert.equal(single.length, 1)
  assert.equal(single[0].kind, 'tool.started')
  assert.equal(single[0].payload.label, 'Waiting on background task: sleep then report')
  assert.equal((single[0].payload.tool as { background?: boolean }).background, true)

  normalizer.normalize(systemMessage({ subtype: 'task_started', task_id: 'task-h2', description: 'watch the log' }))
  const double = normalizer.beginBackgroundHold()
  assert.equal(double.length, 1)
  assert.equal(double[0].payload.label, 'Waiting on 2 background tasks')
  // Idempotent: the second emit repaints the SAME row id.
  assert.equal(double[0].payload.toolId, single[0].payload.toolId)
})

test('task settlement completes the wait row in place of the marker and re-arms for remaining tasks', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')
  normalizer.normalize(systemMessage({ subtype: 'task_started', task_id: 'task-w1', description: 'first job' }))
  normalizer.normalize(systemMessage({ subtype: 'task_started', task_id: 'task-w2', description: 'second job' }))
  // Interim text streamed, which would normally produce a settled marker row.
  normalizer.normalize({
    type: 'assistant',
    parent_tool_use_id: null,
    message: { id: 'msg-hold', content: [{ type: 'text', text: 'Both jobs are running; I will report back.' }] },
  } as unknown as SDKMessage)
  const holdRow = normalizer.beginBackgroundHold()
  const holdRowId = holdRow[0].payload.toolId

  const settledFirst = normalizer.normalize(systemMessage({
    subtype: 'task_notification', task_id: 'task-w1', status: 'completed', summary: 'first done',
  }))
  // Anchored row completes + wait row completes as the marker + a fresh wait
  // row re-arms for the remaining task. No separate '-settled' marker row.
  assert.equal(settledFirst.length, 3)
  assert.equal(settledFirst[0].payload.toolId, 'claude-task-task-w1')
  assert.equal(settledFirst[1].payload.toolId, holdRowId)
  assert.equal(settledFirst[1].kind, 'tool.completed')
  assert.equal(settledFirst[1].payload.label, 'Finished in background: first job')
  assert.equal(settledFirst[2].kind, 'tool.started')
  assert.equal(settledFirst[2].payload.label, 'Waiting on background task: second job')
  assert.notEqual(settledFirst[2].payload.toolId, holdRowId)
  assert.ok(!settledFirst.some((event) => String(event.payload.toolId).endsWith('-settled')))

  const settledSecond = normalizer.normalize(systemMessage({
    subtype: 'task_notification', task_id: 'task-w2', status: 'completed', summary: 'second done',
  }))
  assert.equal(settledSecond.length, 2)
  assert.equal(settledSecond[1].kind, 'tool.completed')
  assert.equal(settledSecond[1].payload.label, 'Finished in background: second job')

  // The hold released via settlement: nothing left to close.
  assert.deepEqual(normalizer.endBackgroundHold(), [])
})

test('endBackgroundHold closes a dangling wait row and user stop cancels it', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')
  normalizer.normalize(systemMessage({ subtype: 'task_started', task_id: 'task-e1', description: 'long job' }))
  normalizer.beginBackgroundHold()
  const released = normalizer.endBackgroundHold()
  assert.equal(released.length, 1)
  assert.equal(released[0].kind, 'tool.completed')
  assert.equal(released[0].status, 'completed')
  assert.equal(released[0].payload.label, 'Continuing in background')
  assert.deepEqual(normalizer.endBackgroundHold(), [])

  const normalizer2 = new ClaudeCodeCanonicalEventNormalizer('run-1')
  normalizer2.normalize(systemMessage({ subtype: 'task_started', task_id: 'task-e2', description: 'doomed job' }))
  normalizer2.beginBackgroundHold()
  const cancelled = normalizer2.cancelRunningBackgroundTasks()
  const waitRow = cancelled.find((event) => String(event.payload.toolId).startsWith('claude-bgwait-'))
  assert.ok(waitRow, 'user stop closes the wait row')
  assert.equal(waitRow?.status, 'cancelled')
  assert.equal(waitRow?.payload.label, 'Stopped background tasks')
})

test('task_progress mirrors live activity onto an active wait row', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')
  normalizer.normalize(systemMessage({ subtype: 'task_started', task_id: 'task-p1', description: 'explore repo', task_type: 'local_agent', subagent_type: 'Explore' }))
  normalizer.beginBackgroundHold()
  const progress = normalizer.normalize(systemMessage({
    subtype: 'task_progress',
    task_id: 'task-p1',
    description: 'explore repo',
    summary: 'Reading reducer',
    last_tool_name: 'Read',
    usage: { total_tokens: 5, tool_uses: 3, duration_ms: 12_000 },
  }))
  assert.equal(progress.length, 2)
  assert.equal(progress[1].payload.label, 'Waiting on: Reading reducer · Read · 3 tools · 12s')
  assert.ok(String(progress[1].payload.toolId).startsWith('claude-bgwait-'))
})

test('the wait row carries the waited-on task list for the expandable UI', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')
  normalizer.normalize(systemMessage({ subtype: 'task_started', task_id: 'task-x1', description: 'first job' }))
  normalizer.normalize(systemMessage({ subtype: 'task_started', task_id: 'task-x2', description: 'second job' }))

  const hold = normalizer.beginBackgroundHold()
  const holdArgs = hold[0].payload.args as { backgroundWait?: { tasks?: Array<{ id: string; description: string; activity?: string }> } }
  assert.deepEqual(holdArgs.backgroundWait?.tasks?.map((task) => task.description), ['first job', 'second job'])

  // Progress refreshes the activity on the carried task list.
  const progress = normalizer.normalize(systemMessage({
    subtype: 'task_progress',
    task_id: 'task-x1',
    description: 'first job',
    summary: 'Compiling',
    usage: { total_tokens: 1, tool_uses: 2, duration_ms: 8_000 },
  }))
  const mirror = progress.find((event) => String(event.payload.toolId).startsWith('claude-bgwait-'))
  const mirrorArgs = mirror?.payload.args as { backgroundWait?: { tasks?: Array<{ description: string; activity?: string }> } }
  assert.equal(mirrorArgs.backgroundWait?.tasks?.[0]?.activity, 'Compiling · 2 tools · 8s')

  // Settlement stamps the settled task on the completed wait row.
  const settled = normalizer.normalize(systemMessage({
    subtype: 'task_notification', task_id: 'task-x1', status: 'completed', summary: 'done',
  }))
  const completedWait = settled.find((event) =>
    event.kind === 'tool.completed' && String(event.payload.toolId).startsWith('claude-bgwait-'))
  const completedArgs = completedWait?.payload.args as { backgroundWait?: { tasks?: Array<{ description: string }> } }
  assert.deepEqual(completedArgs.backgroundWait?.tasks?.map((task) => task.description), ['first job'])
  // ...and the re-armed row lists only what is still running.
  const rearmed = settled.find((event) =>
    event.kind === 'tool.started' && String(event.payload.toolId).startsWith('claude-bgwait-'))
  const rearmedArgs = rearmed?.payload.args as { backgroundWait?: { tasks?: Array<{ description: string }> } }
  assert.deepEqual(rearmedArgs.backgroundWait?.tasks?.map((task) => task.description), ['second job'])
})

function userToolResult(args: {
  toolId: string
  content?: unknown
  toolUseResult?: unknown
}): SDKMessage {
  return {
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: args.toolId, content: args.content ?? 'ok' }] },
    ...(args.toolUseResult !== undefined ? { tool_use_result: args.toolUseResult } : {}),
  } as unknown as SDKMessage
}

test('Edit results with structuredPatch emit file.patch.updated with an exact unified patch', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')
  normalizer.normalize(assistantToolUse({
    toolId: 'edit-1',
    toolName: 'Edit',
    input: { file_path: '/repo/src/app.ts', old_string: 'const a = 1', new_string: 'const a = 2' },
  }))
  const events = normalizer.normalize(userToolResult({
    toolId: 'edit-1',
    content: 'The file /repo/src/app.ts has been updated.',
    toolUseResult: {
      filePath: '/repo/src/app.ts',
      oldString: 'const a = 1',
      newString: 'const a = 2',
      structuredPatch: [{
        oldStart: 10,
        oldLines: 3,
        newStart: 10,
        newLines: 3,
        lines: [' before', '-const a = 1', '+const a = 2', ' after'],
      }],
      userModified: false,
    },
  }))

  const completed = events.find((event) => event.kind === 'tool.completed')
  assert.ok(completed)
  const patchEvent = events.find((event) => event.kind === 'file.patch.updated')
  assert.ok(patchEvent, 'expected a file.patch.updated event alongside the tool completion')
  assert.equal(patchEvent.parentId, 'edit-1')
  const file = patchEvent.payload.file as Record<string, unknown>
  assert.equal(file.path, 'repo/src/app.ts')
  assert.equal(file.kind, 'modify')
  assert.equal(file.firstChangedLine, 11)
  assert.equal(file.linesAdded, 1)
  assert.equal(file.linesRemoved, 1)
  assert.equal(file.patch, [
    'diff --git a/repo/src/app.ts b/repo/src/app.ts',
    '--- a/repo/src/app.ts',
    '+++ b/repo/src/app.ts',
    '@@ -10,3 +10,3 @@',
    ' before',
    '-const a = 1',
    '+const a = 2',
    ' after',
    '',
  ].join('\n'))
})

test('Edit results without structuredPatch still emit a renderable synthesized patch', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')
  normalizer.normalize(assistantToolUse({
    toolId: 'edit-2',
    toolName: 'Edit',
    input: { file_path: '/repo/src/app.ts', old_string: 'old line', new_string: 'new line' },
  }))
  const events = normalizer.normalize(userToolResult({
    toolId: 'edit-2',
    content: 'The file /repo/src/app.ts has been updated.',
  }))

  const patchEvent = events.find((event) => event.kind === 'file.patch.updated')
  assert.ok(patchEvent)
  const file = patchEvent.payload.file as Record<string, unknown>
  assert.equal(file.kind, 'modify')
  // No line-number source, so the hunk anchors at line 1 — renderable, not exact.
  assert.equal(file.patch, [
    'diff --git a/repo/src/app.ts b/repo/src/app.ts',
    '--- a/repo/src/app.ts',
    '+++ b/repo/src/app.ts',
    '@@ -1,1 +1,1 @@',
    '-old line',
    '+new line',
    '',
  ].join('\n'))
})

test('Write results emit file.patch.updated with a new-file patch', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')
  normalizer.normalize(assistantToolUse({
    toolId: 'write-1',
    toolName: 'Write',
    input: { file_path: '/repo/src/new.ts', content: 'line one\nline two\n' },
  }))
  const events = normalizer.normalize(userToolResult({
    toolId: 'write-1',
    content: 'File created successfully at: /repo/src/new.ts',
  }))

  const patchEvent = events.find((event) => event.kind === 'file.patch.updated')
  assert.ok(patchEvent)
  const file = patchEvent.payload.file as Record<string, unknown>
  assert.equal(file.path, 'repo/src/new.ts')
  assert.equal(file.kind, 'add')
  assert.equal(file.linesAdded, 2)
  assert.equal(file.patch, [
    'diff --git a/repo/src/new.ts b/repo/src/new.ts',
    'new file mode 100644',
    '--- /dev/null',
    '+++ b/repo/src/new.ts',
    '@@ -0,0 +1,2 @@',
    '+line one',
    '+line two',
    '',
  ].join('\n'))
})

test('failed edit tool results do not emit file.patch.updated', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')
  normalizer.normalize(assistantToolUse({
    toolId: 'edit-3',
    toolName: 'Edit',
    input: { file_path: '/repo/src/app.ts', old_string: 'a', new_string: 'b' },
  }))
  const events = normalizer.normalize({
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: 'edit-3', content: 'String not found', is_error: true }] },
  } as unknown as SDKMessage)

  assert.equal(events.some((event) => event.kind === 'file.patch.updated'), false)
})

test('file paths inside the session cwd are reported relative', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1', false, '/repo')
  normalizer.normalize(assistantToolUse({
    toolId: 'edit-4',
    toolName: 'Edit',
    input: { file_path: '/repo/src/app.ts', old_string: 'a', new_string: 'b' },
  }))
  const events = normalizer.normalize(userToolResult({
    toolId: 'edit-4',
    content: 'The file /repo/src/app.ts has been updated.',
    toolUseResult: {
      filePath: '/repo/src/app.ts',
      oldString: 'a',
      newString: 'b',
      structuredPatch: [{ oldStart: 5, oldLines: 1, newStart: 5, newLines: 1, lines: ['-a', '+b'] }],
    },
  }))

  const completed = events.find((event) => event.kind === 'tool.completed')
  assert.ok(completed)
  const success = (completed.payload.result as { success: Record<string, unknown> }).success
  assert.equal(success.path, 'src/app.ts')
  const patchEvent = events.find((event) => event.kind === 'file.patch.updated')
  assert.ok(patchEvent)
  const file = patchEvent.payload.file as Record<string, unknown>
  assert.equal(file.path, 'src/app.ts')
  assert.match(String(file.patch), /^diff --git a\/src\/app\.ts b\/src\/app\.ts\n/)

  // Files outside the cwd keep their absolute path.
  normalizer.normalize(assistantToolUse({
    toolId: 'edit-5',
    toolName: 'Edit',
    input: { file_path: '/home/user/.claude/memory.md', old_string: 'x', new_string: 'y' },
  }))
  const outside = normalizer.normalize(userToolResult({ toolId: 'edit-5', content: 'updated' }))
  const outsideCompleted = outside.find((event) => event.kind === 'tool.completed')
  assert.ok(outsideCompleted)
  const outsideSuccess = (outsideCompleted.payload.result as { success: Record<string, unknown> }).success
  assert.equal(outsideSuccess.path, '/home/user/.claude/memory.md')
})

test('compaction status frames open and fail the Compaction tool row', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')

  const compacting = normalizer.normalize(systemMessage({ subtype: 'status', status: 'compacting' }))
  assert.equal(compacting.length, 1)
  assert.equal(compacting[0].kind, 'tool.started')
  assert.equal(compacting[0].payload.toolName, 'Compaction')
  assert.equal(compacting[0].payload.label, 'Compacting context')
  const toolId = compacting[0].payload.toolId

  const failed = normalizer.normalize(systemMessage({
    subtype: 'status', status: null, compact_result: 'failed', compact_error: 'Not enough messages to compact.',
  }))
  assert.equal(failed.length, 1)
  assert.equal(failed[0].kind, 'tool.completed')
  assert.equal(failed[0].status, 'failed')
  assert.equal(failed[0].payload.toolId, toolId)
  assert.equal(failed[0].payload.label, 'Context compaction failed')
  // CompactionTool reads `result.error` (a string) as the failure detail.
  assert.deepEqual(failed[0].payload.result, { error: 'Not enough messages to compact.' })

  // Success rides the compact_boundary that follows; the status frame is silent.
  const success = normalizer.normalize(systemMessage({ subtype: 'status', status: null, compact_result: 'success' }))
  assert.equal(success.length, 0)
})

test('the synthetic assistant echo of a compact error is swallowed once', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')
  normalizer.normalize(systemMessage({ subtype: 'status', status: 'compacting' }))
  normalizer.normalize(systemMessage({
    subtype: 'status', status: null, compact_result: 'failed', compact_error: 'Not enough messages to compact.',
  }))

  // The failed row already carries this text; the assistant bubble would duplicate it.
  const echo = normalizer.normalize({
    type: 'assistant',
    message: { id: 'msg-echo', content: [{ type: 'text', text: 'Not enough messages to compact.' }] },
  } as never)
  assert.deepEqual(echo, [])

  // Only a one-shot: identical wording later renders normally.
  const later = normalizer.normalize({
    type: 'assistant',
    message: { id: 'msg-later', content: [{ type: 'text', text: 'Not enough messages to compact.' }] },
  } as never)
  assert.equal(later.length, 1)
  assert.equal(later[0].kind, 'message.completed')
})

test('compact_boundary completes the compaction row with Pi-shaped token stats', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')
  const started = normalizer.normalize(systemMessage({ subtype: 'status', status: 'compacting' }))
  const events = normalizer.normalize(systemMessage({
    subtype: 'compact_boundary',
    compact_metadata: { trigger: 'manual', pre_tokens: 27346, post_tokens: 1452 },
  }))
  assert.equal(events.length, 1)
  assert.equal(events[0].kind, 'tool.completed')
  assert.equal(events[0].status, 'completed')
  assert.equal(events[0].payload.toolId, started[0].payload.toolId)
  assert.equal(events[0].payload.label, 'Compacted context')
  // Same success contract as Pi's PiCompaction: tokensBefore drives the
  // "summarized ~NK tokens" detail in chat-ui's CompactionTool renderer.
  assert.deepEqual(events[0].payload.result, {
    success: {
      markdown: 'Summarized ~27.3K tokens of earlier conversation to free up context.',
      title: 'Context compacted',
      tokensBefore: 27346,
    },
  })
})

test('compact_boundary promotes the token label to the next unit after rounding', () => {
  const summarized = (preTokens: number) => {
    const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')
    const events = normalizer.normalize(systemMessage({
      subtype: 'compact_boundary',
      compact_metadata: { trigger: 'auto', pre_tokens: preTokens },
    }))
    return (events[1].payload.result as { success: { markdown: string } }).success.markdown
  }
  assert.match(summarized(999949), /^Summarized ~999\.9K tokens /)
  assert.match(summarized(999950), /^Summarized ~1M tokens /)
  assert.match(summarized(1000000), /^Summarized ~1M tokens /)
})

test('a compaction interrupted by a turn change never completes the stale row', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')
  const started = normalizer.normalize(systemMessage({ subtype: 'status', status: 'compacting' }))

  // Turn ends without a boundary (e.g. user Stop); the next turn attaches.
  normalizer.setRunId('run-2')
  const events = normalizer.normalize(systemMessage({
    subtype: 'compact_boundary',
    compact_metadata: { trigger: 'auto', pre_tokens: 5000 },
  }))
  assert.equal(events.length, 2)
  assert.equal(events[0].kind, 'tool.started')
  assert.equal(events[1].kind, 'tool.completed')
  assert.notEqual(events[1].payload.toolId, started[0].payload.toolId)
})

test('a bare compact_boundary synthesizes its own start row', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')
  const events = normalizer.normalize(systemMessage({
    subtype: 'compact_boundary',
    compact_metadata: { trigger: 'auto', pre_tokens: 180000, post_tokens: 12000 },
  }))
  assert.equal(events.length, 2)
  assert.equal(events[0].kind, 'tool.started')
  assert.equal(events[1].kind, 'tool.completed')
  assert.equal(events[0].payload.toolId, events[1].payload.toolId)
  const success = (events[1].payload.result as { success: Record<string, unknown> }).success
  assert.equal(success.tokensBefore, 180000)

  // Missing token stats degrade to the generic summary line.
  const bare = normalizer.normalize(systemMessage({ subtype: 'compact_boundary' }))
  const bareSuccess = (bare[1].payload.result as { success: Record<string, unknown> }).success
  assert.deepEqual(bareSuccess, {
    markdown: 'Summarized earlier conversation to free up context.',
    title: 'Context compacted',
  })
})

test('browser tool rows fall back to the executor ledger when the stream carries only text', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-1')
  const tab = {
    id: 7,
    webContentsId: 7,
    targetId: 'wc:7',
    browserTabId: '10',
    url: 'https://www.reddit.com/',
    title: 'Reddit - The heart of the internet',
    favicon: 'https://www.redditstatic.com/shreddit/assets/favicon/192x192.png',
  }
  const claimArgs = { tabId: 'tab_8' }
  normalizer.normalize(assistantToolUse({ toolId: 'claim-1', toolName: 'mcp__radius_browser__browser_claim_tab', input: claimArgs }))
  normalizer.recordBrowserToolResult({ toolName: 'browser_claim_tab', args: claimArgs, details: { claimed: tab, target: tab } })
  const [claimed] = normalizer.normalize({
    type: 'user',
    message: {
      content: [{
        type: 'tool_result',
        tool_use_id: 'claim-1',
        // What the SDK forwards when Claude Code persists a large result.
        content: 'Error: result (91,555 characters across 2,401 lines) exceeds maximum allowed tokens. Output has been saved to /tmp/tool-results/x.txt.',
      }],
    },
  } as unknown as SDKMessage)
  assert.equal(claimed.kind, 'tool.completed')
  const claimedResult = claimed.payload.result as { success?: { text?: string; details?: { claimed?: { browserTabId?: string } } } }
  assert.match(claimedResult.success?.text ?? '', /exceeds maximum allowed tokens/)
  assert.equal(claimedResult.success?.details?.claimed?.browserTabId, '10')

  // A subsequent implicit-target tool inherits the last reported target while running.
  const runArgs = { title: 'Scan Reddit front page posts', code: 'return 1' }
  const [started] = normalizer.normalize(assistantToolUse({ toolId: 'run-1', toolName: 'mcp__radius_browser__browser_run', input: runArgs }))
  assert.equal(started.kind, 'tool.started')
  assert.equal((started.payload.args as { browserTarget?: { url?: string } }).browserTarget?.url, 'https://www.reddit.com/')

  // Results are matched to calls by name + args, oldest first.
  normalizer.recordBrowserToolResult({ toolName: 'browser_run', args: runArgs, details: { tab: { ...tab, url: 'https://www.reddit.com/r/memes/' } } })
  const [completed] = normalizer.normalize({
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: 'run-1', content: 'browser_run cell threw a non-error value of type object' }] },
  } as unknown as SDKMessage)
  const completedResult = completed.payload.result as { success?: { details?: { tab?: { url?: string } } } }
  assert.equal(completedResult.success?.details?.tab?.url, 'https://www.reddit.com/r/memes/')
})

test('suppresses successful SessionStart:resume hook noise during post-move continuation while keeping failures', () => {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer('run-move-hooks', true)
  normalizer.setSuppressSessionStartResumeHooks(true)

  assert.deepEqual(
    normalizer.normalize({
      type: 'system',
      subtype: 'hook_started',
      hook_id: 'h-resume-ok',
      hook_event: 'SessionStart',
      hook_name: 'SessionStart:resume',
    } as unknown as SDKMessage),
    [],
  )
  assert.deepEqual(
    normalizer.normalize({
      type: 'system',
      subtype: 'hook_response',
      hook_id: 'h-resume-ok',
      hook_event: 'SessionStart',
      hook_name: 'SessionStart:resume',
      outcome: 'success',
      output: 'You are running in a Rex terminal',
    } as unknown as SDKMessage),
    [],
  )

  // Failed resume hooks still surface so real breakage is never hidden.
  const failed = normalizer.normalize({
    type: 'system',
    subtype: 'hook_response',
    hook_id: 'h-resume-err',
    hook_event: 'SessionStart',
    hook_name: 'SessionStart:resume',
    outcome: 'error',
    stderr: 'hook crashed',
  } as unknown as SDKMessage)
  assert.equal(failed.length, 1)
  assert.equal(failed[0]?.kind, 'tool.completed')
  assert.equal(failed[0]?.status, 'failed')
})

test('file previews decode split escapes, ignore nested keys and isolate parallel tool calls', () => {
  const adapter = new ClaudeCodeCanonicalEventNormalizer('run', true)
  const stream = (event: object) => adapter.normalize({ type: 'stream_event', event } as SDKMessage)
  const open = (index: number, name: string) => stream({
    type: 'content_block_start', index, content_block: { type: 'tool_use', id: 'tool-' + index, name, input: {} },
  })
  const feed = (index: number, partial_json: string) => stream({
    type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json },
  })

  assert.deepEqual(open(0, 'Write'), [])
  assert.deepEqual(open(1, 'Edit'), [])
  assert.deepEqual(open(2, 'Bash'), [])
  assert.deepEqual(feed(2, '{"file_path":"ignore.txt","command":"ls"}'), [])
  const path = 'C:\\project\\quote " and ✨.ts'
  const input = { nested: [{ file_path: 'wrong' }], content: '{"file_path":"fake"}', file_path: path }
  const json = JSON.stringify(input)
  const firstHalf = json.slice(0, -5)
  for (const char of firstHalf) assert.deepEqual(feed(0, char), [])
  assert.deepEqual(feed(1, '{"pa'), [])
  const other = feed(1, 'th":"real.md",')
  assert.equal(other[0].kind, 'tool.started')
  assert.equal(other[0].payload?.toolId, 'tool-1')
  assert.deepEqual(other[0].payload?.args, { path: 'real.md' })
  const preview = [...json.slice(-5)].flatMap(char => feed(0, char))
  assert.equal(preview.length, 1)
  assert.equal(preview[0].kind, 'tool.started')
  assert.equal(preview[0].payload?.toolId, 'tool-0')
  assert.deepEqual(preview[0].payload?.args, { file_path: path })
  assert.deepEqual(stream({ type: 'content_block_stop', index: 0 })[0].payload?.args, input)
  assert.deepEqual(feed(1, '"old_string":"original"'), [])
  stream({ type: 'message_start', message: { id: 'next' } })
  assert.deepEqual(stream({ type: 'content_block_stop', index: 1 }), [])
})

test('file activity waits for a path even with other initial arguments, and shows an initial path immediately', () => {
  const adapter = new ClaudeCodeCanonicalEventNormalizer('run', true)
  const open = (index: number, input: Record<string, string>) => adapter.normalize({
    type: 'stream_event',
    event: {
      type: 'content_block_start', index,
      content_block: { type: 'tool_use', id: 'edit-' + index, name: 'Edit', input },
    },
  } as SDKMessage)
  assert.deepEqual(open(0, { old_string: 'before' }), [])
  const named = open(1, { file_path: 'known.ts' })
  assert.equal(named.length, 1)
  assert.equal(named[0].kind, 'tool.started')
  assert.deepEqual(named[0].payload?.args, { file_path: 'known.ts' })
})

test('aggregate arguments win over a provisional path and are not repeated on block stop', () => {
  const adapter = new ClaudeCodeCanonicalEventNormalizer('run', true)
  const stream = (event: object) => adapter.normalize({ type: 'stream_event', event } as SDKMessage)
  stream({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', name: 'Write', id: 'w', input: {} } })
  stream({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"file_path":"preview.ts","content":' } })
  const input = { file_path: 'actual.ts', content: 'complete' }
  const full = adapter.normalize(assistantToolUse({ toolId: 'w', toolName: 'Write', input }))
  assert.deepEqual(full[0].payload?.args, input)
  assert.deepEqual(stream({ type: 'content_block_stop', index: 0 }), [])
})
