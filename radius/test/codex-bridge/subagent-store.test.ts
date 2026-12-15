import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { CodexSubagentDetail } from '@inspector/chat-core'
import { CodexSubagentStore } from '../../src/main/lib/codex/subagent-store.ts'

const child: CodexSubagentDetail = {
  threadId: 'child', agentPath: '/root/child', name: 'Child', status: 'completed', updatedAt: 1000,
  runs: [{ key: 'turn', runId: 'turn', turnIndex: 0, items: [
    { kind: 'assistant', key: 'answer', segmentId: 'answer', runId: 'turn', text: 'CHILD_TRANSCRIPT', isFinal: true },
  ] }],
}
const hash = (value: string) => createHash('sha256').update(value).digest('hex')

test('deletion erases child files and blocks late writes and history fallback across store instances', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'codex-child-delete-'))
  try {
    const writer = new CodexSubagentStore(root)
    const reader = new CodexSubagentStore(root)
    writer.write('chat', 'request', child)
    writer.write('other-chat', 'request', child)
    reader.deleteConversation('chat')
    writer.write('chat', 'request', child)
    writer.write('chat', 'late-request', child)
    assert.equal(existsSync(path.join(root, hash('chat'))), false)
    assert.deepEqual(reader.read('chat', 'child'), { ok: true, agents: [] })
    const result = await reader.readWithFallback('chat', 'child', async () => { assert.fail('Deleted history must not be fetched') })
    assert.deepEqual(result, { ok: true, agents: [] })
    assert.equal(reader.read('other-chat', 'child').detail?.runs.length, 1)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

for (const action of ['delete', 'replace'] as const) {
  test(`${action} suppresses history already in flight, including a run with no captured child yet`, async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'codex-child-history-race-'))
    try {
      const writer = new CodexSubagentStore(root)
      const reader = new CodexSubagentStore(root)
      let finishHistory!: (detail: CodexSubagentDetail) => void
      const pending = reader.readWithFallback('chat', 'child', () => new Promise(resolve => { finishHistory = resolve }))
      await Promise.resolve()
      if (action === 'delete') writer.deleteConversation('chat')
      else writer.deleteRun('chat', new Set(['request']))
      finishHistory(child)
      assert.deepEqual(await pending, { ok: true, agents: [] })
      reader.write('chat', 'request', child)
      assert.deepEqual(reader.read('chat', 'child'), { ok: true, agents: [] })
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
}

test('newest capture wins, and pruning it retains the earlier parent capture', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'codex-child-retention-'))
  try {
    const store = new CodexSubagentStore(root)
    store.write('chat', 'earlier', child)
    store.write('chat', 'later', { ...child, name: 'Follow-up', updatedAt: 2000 })
    assert.equal(store.read('chat').agents.length, 1)
    assert.equal(store.read('chat', 'child').detail?.name, 'Follow-up')
    store.deleteRun('chat', new Set(['later']))
    assert.equal(store.read('chat', 'child').detail?.name, 'Child')
    store.deleteRun('chat', new Set(['earlier']))
    assert.equal(readdirSync(path.join(root, hash('chat'))).length, 0)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('legacy child captures remain readable and are removed on replacement', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'codex-child-legacy-'))
  try {
    const dir = path.join(root, hash('chat'))
    mkdirSync(dir)
    const file = path.join(dir, `${hash('child')}.json`)
    const saved = { version: 1, ownerPid: process.pid, conversationId: 'chat', parentRequestId: 'old', detail: child }
    writeFileSync(file, JSON.stringify(saved))
    writeFileSync(`${file}.summary`, JSON.stringify({ ...saved, detail: { ...child, runs: [] } }))
    const store = new CodexSubagentStore(root)
    assert.equal(store.read('chat', 'child').detail?.runs.length, 1)
    store.deleteRun('chat', new Set(['old']))
    assert.equal(readdirSync(dir).length, 0)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('replacing a later parent only blocks fallback for its children', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'codex-child-fallback-retention-'))
  try {
    const store = new CodexSubagentStore(root)
    store.write('chat', 'later', { ...child, threadId: 'removed-child' })
    store.deleteRun('chat', new Set(['later']))
    const earlier = await store.readWithFallback('chat', 'child', async () => child)
    assert.equal(earlier.detail?.name, 'Child', 'an earlier uncaptured child remains readable')
    const removed = await store.readWithFallback('chat', 'removed-child', async () => { assert.fail('Removed child history must not load') })
    assert.equal(removed.detail, undefined)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('polling and concurrent readers reuse fallback history while new local captures take priority', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'codex-child-fallback-cache-'))
  try {
    let reads = 0
    let finishHistory!: (detail: CodexSubagentDetail) => void
    const history = new Promise<CodexSubagentDetail>(resolve => { finishHistory = resolve })
    const readHistory = async () => { reads++; return history }
    const first = new CodexSubagentStore(root).readWithFallback('chat', 'child', readHistory)
    const second = new CodexSubagentStore(root).readWithFallback('chat', 'child', readHistory)
    finishHistory(child)
    await Promise.all([first, second])
    for (let index = 0; index < 5; index++) await new CodexSubagentStore(root).readWithFallback('chat', 'child', readHistory)
    assert.equal(reads, 1)
    const store = new CodexSubagentStore(root)
    store.write('chat', 'followup', { ...child, status: 'running', name: 'Follow-up', updatedAt: 2000 })
    const live = await store.readWithFallback('chat', 'child', readHistory)
    assert.equal(live.detail?.status, 'running')
    assert.equal(live.detail?.name, 'Follow-up')
    assert.equal(reads, 1)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('opens a legacy capture before history resolves and adds only the recovered assignment on a later read', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'child-assignment-'))
  try {
    const store = new CodexSubagentStore(root)
    store.write('chat', 'request', child)
    let resolveHistory!: (value: CodexSubagentDetail) => void
    const history = new Promise<CodexSubagentDetail>(resolve => { resolveHistory = resolve })
    const opening = store.readWithFallback('chat', 'child', () => history)
    const first = await Promise.race([opening, new Promise<undefined>(resolve => setImmediate(resolve))])
    assert.deepEqual(first?.detail, child, 'local transcript must open while the provider is still pending')
    resolveHistory({ ...child, initialPrompt: 'Inspect layout', runs: [] })
    await new Promise(resolve => setImmediate(resolve))
    const recovered = await store.readWithFallback('chat', 'child', async () => assert.fail('reuse the in-flight lookup'))
    assert.deepEqual(recovered.detail, { ...child, initialPrompt: 'Inspect layout' })
    assert.ok(!('initialPrompt' in recovered.agents[0]))
    store.write('offline', 'request', child)
    const offline = await store.readWithFallback('offline', 'child', async () => { throw new Error('Offline') })
    assert.deepEqual(offline.detail, child)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('fallback cache expires and failed reads back off before retrying', async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'codex-child-fallback-expiry-'))
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  try {
    const store = new CodexSubagentStore(root)
    let reads = 0
    const readHistory = async () => { reads++; if (reads === 1) throw new Error('Temporary failure'); return child }
    await assert.rejects(store.readWithFallback('chat', 'child', readHistory), /Temporary failure/)
    await assert.rejects(store.readWithFallback('chat', 'child', readHistory), /Temporary failure/)
    assert.equal(reads, 1)
    now += 5001
    assert.equal((await store.readWithFallback('chat', 'child', readHistory)).detail?.name, 'Child')
    assert.equal(reads, 2)
    now += 60_001
    await store.readWithFallback('chat', 'child', readHistory)
    assert.equal(reads, 3)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('legacy edits survive summary compaction and an already compacted run missing its file list', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'codex-child-edits-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const store = new CodexSubagentStore(root)
  const target = path.join(root, 'logo.svg')
  const run = child.runs[0]
  store.write('chat', 'owner', { ...child, runs: [{ ...run, items: [{
    kind: 'tool', key: 'edit', callId: 'edit', runId: run.runId, status: 'completed', toolName: 'CodexApplyPatch',
    label: 'Applying patch', payload: { result: { success: { files: [{ path: target, kind: 'add', linesAdded: 2, linesRemoved: 0 }] } } },
  }] }] })
  const summaryPath = path.join(root, hash('chat'), hash('child') + '-' + hash('owner') + '.json.summary')
  const summary = JSON.parse(readFileSync(summaryPath, 'utf8'))
  assert.deepEqual(summary.detail.runs[0].items, [])
  assert.deepEqual(summary.detail.runs[0].changedFiles, [{ path: target, additions: 2, deletions: 0 }])
  delete summary.detail.runs[0].changedFiles
  writeFileSync(summaryPath, JSON.stringify(summary))
  const paths: string[] = []
  store.read('chat', undefined, detail => paths.push(...(detail.runs[0].changedFiles ?? []).map(file => file.path)))
  assert.deepEqual(paths, [target])
})
