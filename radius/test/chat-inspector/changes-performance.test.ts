import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { openAgentChatDatabase, type AgentChatDatabase } from '../../src/main/lib/chat/chat-sqlite'
import { openChatTurnJournal } from '../../src/main/lib/chat/chat-turn-journal'
import { readInspectorChanges } from '../../src/main/lib/chat/inspector-changes'
import { SubagentStore } from '../../src/main/lib/chat/subagent-store'

for (const external of [false, true]) {
  test(`overview query budget for 2,000 ${external ? 'external' : 'workspace'} edits`, async t => {
    const dir = await mkdtemp(path.join(tmpdir(), 'overview-perf-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const project = path.join(dir, 'project')
    const root = external ? path.join(dir, 'other') : project
    await mkdir(path.join(root, '.git'), { recursive: true })
    const db = openAgentChatDatabase({ dbPath: ':memory:' })
    const calls: string[] = []
    let trace = false
    const traced: AgentChatDatabase = {
      exec: sql => db.exec(sql), transaction: fn => db.transaction(fn),
      prepare(sql) {
        const stmt = db.prepare(sql)
        const call = (method: 'get' | 'run' | 'all', args: unknown[]) => {
          if (trace) calls.push(sql.trim())
          return stmt[method](...args)
        }
        return { get: (...args) => call('get', args), run: (...args) => call('run', args), all: (...args) => call('all', args) as unknown[] }
      },
    }
    const journal = openChatTurnJournal({ db: traced, blobDir: path.join(dir, 'blobs') })
    const children = new SubagentStore(path.join(dir, 'children'))
    for (let n = 0; n < 200; n++) {
      const turnId = 'turn-' + n
      journal.createTurn({ id: turnId, conversationId: 'chat', requestId: 'request-' + n, activeTurnIndex: n, createdAt: n, model: 'test', status: 'completed' })
      journal.appendEvents(Array.from({ length: 10 }, (_, i) => ({
        protocol: 'radius.agent.event', version: 1, conversationId: 'chat', turnId, eventId: turnId + '/' + i,
        runId: turnId, seq: i + 1, createdAt: n, kind: 'file.patch.updated', source: 'pi',
        payload: { projectPath: project, toolId: 'tool', file: { path: external ? path.join(root, 'file' + i) : 'file' + i,
          kind: 'modify', linesAdded: 1, linesRemoved: 1, patch: '@@ -1 +1 @@\n-old\n+' + 'x'.repeat(1024) } },
      })))
    }
    journal.flushAll()
    trace = true
    const start = performance.now()
    const cold = await readInspectorChanges('chat', journal, [], children)
    const coldMs = performance.now() - start
    assert.deepEqual(cold.changedFolders, [{ path: root, isGit: true, additions: 2000, deletions: 2000, outputOnly: false, files: [] }])
    assert.ok(!calls.some(sql => /\b(payload_json|patch|display_diff)\b/i.test(sql)), 'folder list never selects event or patch bytes')
    assert.ok(!calls.some(sql => sql.includes("GROUP BY target, turnId")), 'folder list does not query individual reviews')
    calls.length = 0
    const warmStart = performance.now()
    const idle = await readInspectorChanges('chat', journal, [], children, { folders: [], files: [], knownRevision: cold.changesRevision })
    const idleMs = performance.now() - warmStart
    assert.deepEqual(idle, { changesRevision: cold.changesRevision })
    assert.deepEqual(calls, ['SELECT version FROM chat_change_versions WHERE conversation_id = ?'])
    const expanded = await readInspectorChanges('chat', journal, [], children, { folders: [root], files: [] })
    assert.equal(expanded.changedFolders?.[0].files.length, 10)
    assert.ok(expanded.changedFolders?.[0].files.every(file => file.reviewCount === 200 && file.reviews.length === 0))
    const review = await readInspectorChanges('chat', journal, [], children, { folders: [], files: [], reviewPath: path.join(root, 'file1') })
    assert.equal(review.fileReviews?.length, 200)
    assert.equal(review.fileReviews?.at(-1)?.label, 'Turn 200')
    t.diagnostic(JSON.stringify({ coldMs, idleMs, folderBytes: Buffer.byteLength(JSON.stringify(cold)), filesBytes: Buffer.byteLength(JSON.stringify(expanded)), idleBytes: Buffer.byteLength(JSON.stringify(idle)) }))
  })
}
