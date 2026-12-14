import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { AgentRunEntry } from '@inspector/chat-core'
import type { CanonicalRadiusAgentEvent } from '@inspector/chat-core'
import type { ChatMessage } from '@inspector/contracts'
import * as manifestModule from '../../../packages/chat-core/src/agent/chat-turn-render-manifest.ts'
import { openAgentChatDatabase } from '../../src/main/lib/chat/chat-sqlite.ts'
import { SqliteChatHistoryStore, type SqliteChatHistoryMessage } from '../../src/main/lib/chat/chat-history-store.ts'
import { openChatTurnJournal } from '../../src/main/lib/chat/chat-turn-journal.ts'
import { CHAT_TURN_VIEWPORT_PROJECTION_SCHEMA_VERSION } from '../../src/main/lib/chat/chat-turn-viewport-projection.ts'
import { prepareChatTurnRestorationLayouts } from '../../src/main/lib/chat/chat-turn-restoration-preload.ts'
import { buildHistoricalMessageAgentRuns } from '../../src/renderer/internal-pages/chat/historical-agent-runs.ts'

const { buildChatTurnRenderManifest, isChatTurnRestorationSource } = (Reflect.get(manifestModule, 'default') ?? manifestModule) as typeof manifestModule

function restoredTurnSource(message: SqliteChatHistoryMessage | undefined) {
  const metadata = message?.metadata
  assert.ok(metadata && typeof metadata === 'object' && 'restoredTurnLayout' in metadata)
  const layout = metadata.restoredTurnLayout
  assert.ok(layout && typeof layout === 'object' && 'source' in layout)
  assert.ok(isChatTurnRestorationSource(layout.source))
  return layout.source
}
const answer = 'Fixed the placeholder.\n\n- Work stays collapsed.\n- Reconnects stay visible.'
const runs: AgentRunEntry[] = [{
  key: 'run', runId: 'run', turnId: 'turn', turnIndex: 0,
  items: [
    { kind: 'thinking', key: 'work', runId: 'run', text: 'Private tool output '.repeat(20_000), isComplete: true },
    ...Array.from({ length: 4 }, (_, index) => ({
      kind: 'system' as const, key: `reconnect-${index}`, runId: 'run',
      level: 'info' as const, display: 'status' as const, presentation: 'reconnecting' as const,
      message: `Reconnecting… ${index + 2}/5`,
    })),
    { kind: 'assistant', key: 'answer', segmentId: 'answer', runId: 'run', text: answer, isFinal: true },
    { kind: 'tool', key: 'files', callId: 'files', runId: 'run', toolName: 'TurnWorktreeDiff',
      payload: { result: { success: { snapshotScope: 'turn', files: Array.from({ length: 6 }, (_, index) => ({ path: `file-${index}.ts` })) } } } },
  ],
}]

test('cold history rebuilds schema-14 split compaction into one pinned work block', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'radius-compaction-restoration-'))
  try {
    const db = openAgentChatDatabase({ dbPath: join(dir, 'chat.sqlite') })
    const journal = openChatTurnJournal({ db, blobDir: join(dir, 'blobs') })
    const store = new SqliteChatHistoryStore(db)
    const request = { scopeId: 'scope', sessionId: 'conversation' }
    await store.save({ ...request, state: { messages: [
      { id: 'user', role: 'user', parts: [{ type: 'text', text: 'Continue through compaction' }] },
      { id: 'answer', role: 'assistant', parts: [{ type: 'text', text: answer }] },
    ] } })
    journal.createTurn({ id: 'turn', conversationId: 'conversation', requestId: 'request', status: 'running', model: 'fixture', activeTurnIndex: 0, createdAt: 1 })
    journal.appendEvents([
      ['tool.started', { toolId: 'before', toolName: 'Read' }],
      ['tool.completed', { toolId: 'before', toolName: 'Read' }],
      ['tool.started', { toolId: 'compact', toolName: 'CodexCompaction', tool: { kind: 'compaction' } }],
      ['tool.completed', { toolId: 'compact', toolName: 'CodexCompaction', tool: { kind: 'compaction' } }],
      ['tool.started', { toolId: 'after', toolName: 'Read' }],
      ['tool.completed', { toolId: 'after', toolName: 'Read' }],
      ['message.completed', { itemId: 'answer', phase: 'final_answer', text: answer }],
    ].map(([kind, payload], index) => ({
      protocol: 'radius.agent.event', version: 1, eventId: `turn:${index + 1}`,
      conversationId: 'conversation', turnId: 'turn', runId: 'run', source: 'codex',
      seq: index + 1, createdAt: index * 1000, kind, payload,
    } as CanonicalRadiusAgentEvent)))
    journal.completeTurn('turn', 'completed')
    journal.storeViewportProjection('turn', 14, JSON.stringify({ agentRuns: [], planProgress: [],
      renderManifest: { version: 2, workBlocks: [{}, {}] }, retainedBytesEstimate: 100 }))
    const loaded = await store.load(request)
    const source = restoredTurnSource(loaded.messages.at(-1))
    assert.equal(source.workBlocks.length, 1)
    assert.deepEqual(source.workBlocks[0].segments.map(segment => segment.kind), ['work', 'compaction-tool', 'work'])
    assert.equal(source.workBlocks[0].durationMs, 6_000)
    assert.ok(journal.getStoredViewportProjection('conversation', 0, CHAT_TURN_VIEWPORT_PROJECTION_SCHEMA_VERSION))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('cold history rebuilds schema-2 layout from canonical events before returning messages', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'radius-legacy-restoration-'))
  try {
    const db = openAgentChatDatabase({ dbPath: join(dir, 'chat.sqlite') })
    const journal = openChatTurnJournal({ db, blobDir: join(dir, 'blobs') })
    const store = new SqliteChatHistoryStore(db)
    const request = { scopeId: 'scope', sessionId: 'conversation' }
    await store.save({ ...request, state: { messages: [
      { id: 'user', role: 'user', parts: [{ type: 'text', text: 'Fix it' }] },
      { id: 'answer', role: 'assistant', parts: [{ type: 'text', text: answer }] },
    ] } })
    journal.createTurn({ id: 'turn', conversationId: 'conversation', requestId: 'request', status: 'running', model: 'test', activeTurnIndex: 0, createdAt: 1 })
    journal.appendEvents([
      ['turn.started', {}],
      ['message.completed', { itemId: 'answer', text: answer }],
      ['turn.completed', {}],
    ].map(([kind, payload], index) => ({
      protocol: 'radius.agent.event', version: 1, eventId: `turn:${index + 1}`,
      conversationId: 'conversation', turnId: 'turn', runId: 'run', source: 'pi',
      seq: index + 1, createdAt: index + 1, kind, payload,
    } as CanonicalRadiusAgentEvent)))
    journal.completeTurn('turn', 'completed')
    journal.storeViewportProjection('turn', 2, JSON.stringify({ agentRuns: [{ items: [{ kind: '' }] }] }))
    const loaded = await store.load(request)
    const layout = loaded.messages.at(-1)?.metadata?.restoredTurnLayout
    assert.ok(layout, 'first history response must have rebuilt geometry, not wait for rich hydration')
    assert.deepEqual(layout.source.finalAssistantBlocks, [answer])
    assert.ok(journal.getStoredViewportProjection('conversation', 0, CHAT_TURN_VIEWPORT_PROJECTION_SCHEMA_VERSION))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('cold history rebuilds a schema-13 blank answer after tool output exhausted the projection budget', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'radius-final-answer-restoration-'))
  const dbPath = join(dir, 'chat.sqlite')
  let db = openAgentChatDatabase({ dbPath })
  try {
    let journal = openChatTurnJournal({ db, blobDir: join(dir, 'blobs') })
    const request = { scopeId: 'scope', sessionId: 'conversation' }
    await new SqliteChatHistoryStore(db).save({ ...request, state: { messages: [
      { id: 'user', role: 'user', parts: [{ type: 'text', text: 'Review the logs' }] },
      { id: 'answer', role: 'assistant', parts: [{ type: 'text', text: answer }] },
    ] } })
    journal.createTurn({ id: 'turn', conversationId: 'conversation', requestId: 'request', status: 'running', model: 'test', activeTurnIndex: 0, createdAt: 1 })
    const events: CanonicalRadiusAgentEvent[] = []
    const append = (kind: CanonicalRadiusAgentEvent['kind'], payload: Record<string, unknown>) => {
      const seq = events.length + 1
      events.push({ protocol: 'radius.agent.event', version: 1, eventId: `turn:${seq}`,
        conversationId: 'conversation', turnId: 'turn', runId: 'run', source: 'pi', seq, createdAt: seq, kind, payload })
    }
    append('turn.started', {})
    for (let index = 0; index < 100; index += 1) {
      const tool = { toolId: `tool-${index}`, toolName: 'bash', label: 'Reading logs' }
      append('tool.started', { ...tool, args: { command: 'read logs' } })
      append('tool.completed', { ...tool, result: { output: 'x'.repeat(50_000) } })
    }
    append('message.completed', { itemId: 'answer', text: answer, phase: 'final_answer' })
    append('turn.completed', { exitCode: 0 })
    journal.appendEvents(events)
    journal.completeTurn('turn', 'completed')
    const blankRuns: AgentRunEntry[] = [{ ...runs[0], items: [
      { kind: 'assistant', key: 'answer', runId: 'run', segmentId: 'answer', text: '', isFinal: true, phase: 'final_answer' },
    ] }]
    journal.storeViewportProjection('turn', 13, JSON.stringify({ agentRuns: blankRuns,
      planProgress: [], renderManifest: buildChatTurnRenderManifest(blankRuns), retainedBytesEstimate: 1_000 }))
    db = openAgentChatDatabase({ dbPath })
    journal = openChatTurnJournal({ db, blobDir: join(dir, 'blobs') })
    const loaded = await new SqliteChatHistoryStore(db).load(request)
    assert.deepEqual(loaded.messages.at(-1)?.metadata?.restoredTurnLayout?.source.finalAssistantBlocks, [answer])
    const cached = journal.getStoredViewportProjection('conversation', 0, CHAT_TURN_VIEWPORT_PROJECTION_SCHEMA_VERSION)
    assert.ok(cached)
    assert.notEqual(cached.schemaVersion, 13)
    const projected = JSON.parse(cached.projectionJson).agentRuns as AgentRunEntry[]
    const final = projected.flatMap((run) => run.items).find((item) => item.kind === 'assistant' && item.phase === 'final_answer')
    assert.equal(final?.kind === 'assistant' && final.text, answer)
    assert.equal(journal.getEventsAfter('turn', 0).length, events.length, 'canonical events survive the cache upgrade')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('initial restored history carries collapsed work, four reconnects and six edited files before rich hydration', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'radius-restoration-layout-'))
  try {
    const db = openAgentChatDatabase({ dbPath: join(dir, 'chat.sqlite') })
    const journal = openChatTurnJournal({ db, blobDir: join(dir, 'blobs') })
    const store = new SqliteChatHistoryStore(db)
    const request = { scopeId: 'scope', sessionId: 'conversation' }
    const messages: ChatMessage[] = [
      { id: 'user', role: 'user', parts: [{ type: 'text', text: 'Fix it' }] },
      { id: 'steer', role: 'user', metadata: { delivery: 'steer' }, parts: [{ type: 'text', text: 'Please continue' }] },
      { id: 'answer', role: 'assistant', parts: [{ type: 'text', text: answer }] },
    ]
    await store.save({ ...request, state: { messages } })
    journal.createTurn({ id: 'turn', conversationId: 'conversation', requestId: 'request', status: 'completed', model: 'test', activeTurnIndex: 0, createdAt: 1 })
    const projection = { agentRuns: runs, planProgress: [], renderManifest: buildChatTurnRenderManifest(runs), retainedBytesEstimate: 900_000 }
    journal.storeViewportProjection('turn', CHAT_TURN_VIEWPORT_PROJECTION_SCHEMA_VERSION, JSON.stringify(projection))

    const loaded = await store.load(request)
    const restoredMessages = loaded.messages as ChatMessage[]
    const pending = buildHistoricalMessageAgentRuns(restoredMessages, false, { unmasked: new Set() })
    const item = pending[0].items[0]
    assert.equal(item.kind, 'system')
    if (item.kind !== 'system') return
    const source = item.details?.projectionPendingRenderSource as ReturnType<typeof manifestModule.buildChatTurnRenderSource>
    assert.ok(source, 'the first history response must carry compiler inputs without waiting for rich hydration')
    assert.deepEqual(source.fileSummaryCounts, [6])
    assert.equal(source.workBlocks[0].segments.filter((segment) => segment.kind === 'reconnecting').length, 4)
    assert.deepEqual(source.workBlocks[0].expandedTextBlocks, [])
    assert.deepEqual(source.finalAssistantBlocks, [answer])
    assert.ok(JSON.stringify(source).length < 4_000, 'collapsed tool output must not travel in history metadata')

    await store.save({ ...request, state: loaded })
    const persisted = db.prepare('SELECT message_json FROM chat_messages WHERE message_id = ?').get('answer') as { message_json: string }
    assert.equal(JSON.parse(persisted.message_json).metadata?.restoredTurnLayout, undefined, 'derived metadata is never saved as canonical message data')

    db.prepare('UPDATE turn_viewport_projections SET restoration_source_json = NULL WHERE turn_id = ?').run('turn')
    const legacy = await store.load(request)
    assert.ok((legacy.messages.at(-1)?.metadata as Record<string, unknown>).restoredTurnLayout, 'existing current-schema projections are backfilled on first restore')
    const cached = db.prepare('SELECT length(restoration_source_json) AS chars FROM turn_viewport_projections WHERE turn_id = ?').get('turn') as { chars: number }
    assert.ok(cached.chars > 0 && cached.chars < 4_000)

    db.prepare('UPDATE turn_viewport_projections SET event_count = 1 WHERE turn_id = ?').run('turn')
    assert.equal((await store.load(request)).messages.at(-1)?.metadata?.restoredTurnLayout, undefined, 'late events invalidate the derived geometry')
    journal.storeViewportProjection('turn', CHAT_TURN_VIEWPORT_PROJECTION_SCHEMA_VERSION, JSON.stringify(projection))
    journal.createTurn({ id: 'replacement', conversationId: 'conversation', requestId: 'replacement-request', status: 'running', model: 'test', activeTurnIndex: 0, createdAt: 2 })
    assert.equal((await store.load(request)).messages.at(-1)?.metadata?.restoredTurnLayout, undefined, 'a newer running retry invalidates the old completed geometry')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('legacy restoration rejects a partial replay when a late event arrives during a yield', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'radius-restoration-race-'))
  try {
    const db = openAgentChatDatabase({ dbPath: join(dir, 'chat.sqlite') })
    const journal = openChatTurnJournal({ db, blobDir: join(dir, 'blobs') })
    journal.createTurn({ id: 'turn', conversationId: 'conversation', requestId: 'request', status: 'completed', model: 'test', activeTurnIndex: 0, createdAt: 1 })
    const event = (seq: number): CanonicalRadiusAgentEvent => ({
      protocol: 'radius.agent.event', version: 1, eventId: `turn:${seq}`,
      conversationId: 'conversation', turnId: 'turn', runId: 'run', source: 'pi',
      seq, createdAt: seq, kind: 'message.completed', payload: { itemId: `message-${seq}`, text: `Answer ${seq}` },
    })
    journal.appendEvents(Array.from({ length: 40 }, (_, index) => event(index + 1)))
    journal.flushAll()
    journal.storeViewportProjection('turn', 2, '{}')
    setImmediate(() => { journal.appendEvents([event(41)]); journal.flushAll() })
    assert.equal((await prepareChatTurnRestorationLayouts(db, 'conversation')).size, 0)
    assert.equal(journal.getStoredViewportProjection('conversation', 0, CHAT_TURN_VIEWPORT_PROJECTION_SCHEMA_VERSION), null)
    assert.equal((await prepareChatTurnRestorationLayouts(db, 'conversation')).size, 1, 'a subsequent complete replay can publish current geometry')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})


test('restores geometry for a turn ending in work and verifies the latest durable progress message', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'radius-restoration-work-only-'))
  try {
    const db = openAgentChatDatabase({ dbPath: join(dir, 'chat.sqlite') })
    const journal = openChatTurnJournal({ db, blobDir: join(dir, 'blobs') })
    const store = new SqliteChatHistoryStore(db)
    const request = { scopeId: 'scope', sessionId: 'conversation' }
    const messages: ChatMessage[] = [
      { id: 'user', role: 'user', parts: [{ type: 'text', text: 'Continue' }] },
      { id: 'progress', role: 'assistant', parts: [{ type: 'text', text: 'Checking the regression.' }] },
    ]
    await store.save({ ...request, state: { messages } })
    journal.createTurn({ id: 'turn', conversationId: 'conversation', requestId: 'request', status: 'completed', model: 'test', activeTurnIndex: 0, createdAt: 1 })
    const workOnly: AgentRunEntry[] = [{ key: 'run', runId: 'run', turnIndex: 0, items: [
      { kind: 'assistant', key: 'progress', runId: 'run', segmentId: 'progress', text: 'Checking the regression.\n', isFinal: true },
      { kind: 'thinking', key: 'work', runId: 'run', text: 'More work after the progress message', isComplete: true },
    ] }]
    journal.storeViewportProjection('turn', CHAT_TURN_VIEWPORT_PROJECTION_SCHEMA_VERSION, JSON.stringify({ agentRuns: workOnly, planProgress: [], renderManifest: buildChatTurnRenderManifest(workOnly), retainedBytesEstimate: 1000 }))
    let loaded = await store.load(request)
    assert.ok(loaded.messages.at(-1)?.metadata?.restoredTurnLayout)
    assert.deepEqual(loaded.messages.at(-1)?.metadata?.restoredTurnLayout.source.finalAssistantBlocks, [])
    const cached = db.prepare('SELECT restoration_source_json FROM turn_viewport_projections WHERE turn_id = ?').get('turn') as { restoration_source_json: string }
    const legacySource = JSON.parse(cached.restoration_source_json)
    delete legacySource.assistantTextHash
    db.prepare('UPDATE turn_viewport_projections SET restoration_source_json = ? WHERE turn_id = ?').run(JSON.stringify(legacySource), 'turn')
    loaded = await store.load(request)
    assert.ok(loaded.messages.at(-1)?.metadata?.restoredTurnLayout, 'work-only sources from the prior cache are backfilled')
    await store.save({ ...request, state: { messages: [messages[0], { ...messages[1], parts: [{ type: 'text', text: 'A different attempt' }] }] } })
    assert.equal((await store.load(request)).messages.at(-1)?.metadata?.restoredTurnLayout, undefined, 'an unrelated retry cannot borrow the work-only geometry')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('restores a cached source whose UTF-8 size exceeds the character cap but whose characters fit', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'radius-restoration-multibyte-'))
  try {
    const db = openAgentChatDatabase({ dbPath: join(dir, 'chat.sqlite') })
    const journal = openChatTurnJournal({ db, blobDir: join(dir, 'blobs') })
    const store = new SqliteChatHistoryStore(db)
    const request = { scopeId: 'scope', sessionId: 'conversation' }
    // Three UTF-8 bytes per character: the cached source is ~24K characters
    // but ~72K bytes, above the 64K-character cap only when counted in bytes.
    const multibyteAnswer = '修'.repeat(24_000)
    await store.save({ ...request, state: { messages: [
      { id: 'user', role: 'user', parts: [{ type: 'text', text: 'Fix it' }] },
      { id: 'answer', role: 'assistant', parts: [{ type: 'text', text: multibyteAnswer }] },
    ] } })
    journal.createTurn({ id: 'turn', conversationId: 'conversation', requestId: 'request', status: 'completed', model: 'test', activeTurnIndex: 0, createdAt: 1 })
    const answerRuns: AgentRunEntry[] = [{ key: 'run', runId: 'run', turnIndex: 0, items: [
      { kind: 'assistant', key: 'answer', runId: 'run', segmentId: 'answer', text: multibyteAnswer, isFinal: true },
    ] }]
    journal.storeViewportProjection('turn', CHAT_TURN_VIEWPORT_PROJECTION_SCHEMA_VERSION, JSON.stringify({ agentRuns: answerRuns, planProgress: [], renderManifest: buildChatTurnRenderManifest(answerRuns), retainedBytesEstimate: 1000 }))
    assert.ok((await store.load(request)).messages.at(-1)?.metadata?.restoredTurnLayout, 'legacy projection backfills the source')
    const sizes = db.prepare('SELECT length(restoration_source_json) AS chars, octet_length(restoration_source_json) AS bytes FROM turn_viewport_projections WHERE turn_id = ?').get('turn') as { chars: number; bytes: number }
    assert.ok(sizes.chars <= 64_000 && sizes.bytes > 64_000, `fixture must straddle the cap (chars=${sizes.chars}, bytes=${sizes.bytes})`)
    const loaded = await store.load(request)
    assert.deepEqual(restoredTurnSource(loaded.messages.at(-1)).finalAssistantBlocks, [multibyteAnswer])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
