import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import type {
  CloudAgentSessionRecord,
  CloudMemoryEntry,
  CloudMemorySyncRequest,
  CloudMemorySyncResponse,
  CloudPeerPresence,
  CloudTranscriptAppendRequest,
  CloudTranscriptChunkRecord,
} from '@inspector/contracts/cloud-agents'
import { CloudMemorySyncEngine, mergeMemoryIndices } from '../../src/main/lib/cloud-agents/memory-sync.ts'
import { createCloudAgentsClient } from '../../src/main/lib/cloud-agents/client.ts'
import {
  derivePeerKeyFileName,
  NativePeerProjector,
  sendFrameToLocalPeerSocket,
  type OutboundProjectedPeerMessage,
} from '../../src/main/lib/cloud-agents/peer-projector.ts'
import { normalizeGitRemoteToProjectKey, resolveMemoryProjectRoot, resolveProjectKey } from '../../src/main/lib/cloud-agents/project-key.ts'
import { CloudTranscriptSyncEngine, trimIncompleteUtf8Tail } from '../../src/main/lib/cloud-agents/transcript-sync.ts'

function scratchDir(t: test.TestContext): string {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'radius-cloud-sync-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('project-key normalizes SSH and HTTPS git remotes identically and maps home to global', async () => {
  assert.equal(
    normalizeGitRemoteToProjectKey('git@github.com:sandbox-technologies/inspector.git'),
    'github.com/sandbox-technologies/inspector',
  )
  assert.equal(
    normalizeGitRemoteToProjectKey('https://github.com/Sandbox-Technologies/Inspector.git'),
    'github.com/sandbox-technologies/inspector',
  )
  assert.equal(
    await resolveProjectKey('/Users/alice', { homeDir: '/Users/alice' }),
    'global',
  )
  assert.equal(
    await resolveProjectKey('/Users/xnu/inspector', {
      homeDir: '/Users/xnu',
      gitRemoteOrigin: async () => 'git@github.com:sandbox-technologies/inspector.git',
    }),
    'github.com/sandbox-technologies/inspector',
  )
  const fallback = await resolveProjectKey('/tmp/Scratch Project', {
    homeDir: '/Users/alice',
    gitRemoteOrigin: async () => null,
  })
  assert.match(fallback, /^local\/scratch-project-[0-9a-f]{8}$/)
  assert.equal(
    await resolveMemoryProjectRoot('/Users/alice/.radius-worktrees/feature-a', {
      gitCommonDir: async () => '/Users/alice/Desktop/inspector-root/inspector/.git',
    }),
    '/Users/alice/Desktop/inspector-root/inspector',
  )
})

test('CloudMemorySyncEngine merges offline edits cleanly via synthesized MEMORY.md and preserves conflict copies', async (t) => {
  const root = scratchDir(t)
  const macBookDir = path.join(root, 'macbook-memory')
  const cloudVmDir = path.join(root, 'cloudvm-memory')
  mkdirSync(macBookDir, { recursive: true })
  mkdirSync(cloudVmDir, { recursive: true })

  // In-memory hub mimicking CloudSyncStore optimistic concurrency + sync_seq.
  let seq = 0
  const store = new Map<string, CloudMemoryEntry>()
  const transport = {
    async syncMemory(req: CloudMemorySyncRequest): Promise<CloudMemorySyncResponse> {
      const conflicts: Array<{ slug: string; serverEntry: CloudMemoryEntry }> = []
      for (const m of req.mutations) {
        const existing = store.get(m.slug)
        if (existing && existing.rowVersion !== m.baseVersion) {
          conflicts.push({ slug: m.slug, serverEntry: existing })
          continue
        }
        seq += 1
        store.set(m.slug, {
          projectKey: req.projectKey,
          slug: m.slug,
          title: m.title,
          description: m.description,
          body: m.body,
          rowVersion: existing ? existing.rowVersion + 1 : 1,
          syncSeq: seq,
          sourceMachine: req.sourceMachine,
          updatedAt: Date.now(),
          deletedAt: m.deleted ? Date.now() : null,
        })
      }
      const entries = [...store.values()].filter((e) => e.syncSeq > req.sinceSeq)
      return { version: 1, projectKey: req.projectKey, serverSeq: seq, entries, conflicts }
    },
  }

  const macBookEngine = new CloudMemorySyncEngine(transport)
  const cloudVmEngine = new CloudMemorySyncEngine(transport)
  const projectKey = 'github.com/sandbox-technologies/inspector'

  // Both machines write different memories while offline.
  writeFileSync(path.join(macBookDir, 'ci-speed.md'), '---\nname: CI Speed\ndescription: 5 min CI\n---\nLinux 6 shards\n')
  writeFileSync(path.join(macBookDir, 'shared.md'), '---\nname: Shared\ndescription: Initial\n---\nFrom MacBook v1\n')
  writeFileSync(path.join(cloudVmDir, 'vm-tips.md'), '---\nname: VM Tips\ndescription: xnulinux notes\n---\nUse low-graphics\n')

  await macBookEngine.sync({ memoryDir: macBookDir, projectKey, sourceMachine: 'macbook' })
  await cloudVmEngine.sync({ memoryDir: cloudVmDir, projectKey, sourceMachine: 'cloud-mac' })
  await macBookEngine.sync({ memoryDir: macBookDir, projectKey, sourceMachine: 'macbook' })

  // Both directories now contain all three topic files and a unified MEMORY.md index.
  assert.equal(existsSync(path.join(macBookDir, 'vm-tips.md')), true)
  assert.equal(existsSync(path.join(cloudVmDir, 'ci-speed.md')), true)
  const mbIndex = readFileSync(path.join(macBookDir, 'MEMORY.md'), 'utf8')
  assert.match(mbIndex, /\[CI Speed\]\(ci-speed\.md\)/)
  assert.match(mbIndex, /\[VM Tips\]\(vm-tips\.md\)/)
  assert.match(mbIndex, /\[Shared\]\(shared\.md\)/)

  // Both edit `shared.md` concurrently offline -> conflict copy preserved on second pusher.
  writeFileSync(path.join(cloudVmDir, 'shared.md'), '---\nname: Shared\ndescription: VM edit\n---\nFrom Cloud VM v2\n')
  writeFileSync(path.join(macBookDir, 'shared.md'), '---\nname: Shared\ndescription: MB edit\n---\nFrom MacBook competing v2\n')
  await cloudVmEngine.sync({ memoryDir: cloudVmDir, projectKey, sourceMachine: 'cloud-mac' })
  const mbConflictRes = await macBookEngine.sync({ memoryDir: macBookDir, projectKey, sourceMachine: 'macbook' })
  assert.deepEqual(mbConflictRes.conflicts, ['shared'])
  assert.match(readFileSync(path.join(macBookDir, 'shared.md'), 'utf8'), /From Cloud VM v2/)
  assert.match(readFileSync(path.join(macBookDir, 'shared.conflict-macbook.md'), 'utf8'), /From MacBook competing v2/)

  // Pure index merge drops tombstones cleanly.
  const merged = mergeMemoryIndices(mbIndex, [{
    projectKey,
    slug: 'ci-speed',
    title: 'CI Speed',
    description: 'deleted',
    body: '',
    rowVersion: 2,
    syncSeq: 99,
    sourceMachine: 'macbook',
    updatedAt: Date.now(),
    deletedAt: Date.now(),
  }], new Set(['ci-speed', 'vm-tips', 'shared']))
  assert.doesNotMatch(merged, /ci-speed\.md/)
  assert.match(merged, /vm-tips\.md/)

  // Deleting a topic and later recreating it uses the retained tombstone rowVersion cleanly (no conflict!).
  rmSync(path.join(cloudVmDir, 'vm-tips.md'))
  await cloudVmEngine.sync({ memoryDir: cloudVmDir, projectKey, sourceMachine: 'cloud-mac' })
  await macBookEngine.sync({ memoryDir: macBookDir, projectKey, sourceMachine: 'macbook' })
  assert.equal(existsSync(path.join(macBookDir, 'vm-tips.md')), false)

  writeFileSync(path.join(macBookDir, 'vm-tips.md'), '---\nname: VM Tips\ndescription: Recreated\n---\nFresh notes\n')
  const recreated = await macBookEngine.sync({ memoryDir: macBookDir, projectKey, sourceMachine: 'macbook' })
  assert.deepEqual(recreated.conflicts, [])
  assert.equal(existsSync(path.join(macBookDir, 'vm-tips.md')), true)
  assert.match(readFileSync(path.join(macBookDir, 'vm-tips.md'), 'utf8'), /Fresh notes/)
})

test('CloudTranscriptSyncEngine uploads append-only deltas and materializes pruned-VM sessions locally', async (t) => {
  const root = scratchDir(t)
  const vmTranscript = path.join(root, 'vm-projects', 'sess-1.jsonl')
  const laptopProjects = path.join(root, 'laptop-projects')
  mkdirSync(path.dirname(vmTranscript), { recursive: true })
  mkdirSync(laptopProjects, { recursive: true })

  const chunksBySession = new Map<string, CloudTranscriptChunkRecord[]>()
  const sessionsById = new Map<string, CloudAgentSessionRecord>()
  const transport = {
    async appendTranscriptChunk(req: CloudTranscriptAppendRequest) {
      const list = chunksBySession.get(req.sessionId) ?? []
      const bytes = Buffer.byteLength(req.chunkUtf8, 'utf8')
      const chunk: CloudTranscriptChunkRecord = {
        seq: list.length + 1,
        byteStart: req.byteStart,
        byteEnd: req.byteStart + bytes,
        chunkUtf8: req.chunkUtf8,
      }
      list.push(chunk)
      chunksBySession.set(req.sessionId, list)
      sessionsById.set(req.sessionId, {
        sessionId: req.sessionId,
        projectKey: req.projectKey,
        machineId: req.machineId,
        machineName: req.machineName,
        slugName: req.slugName,
        cwd: req.cwd,
        status: req.status ?? 'idle',
        lastTurnSummary: req.lastTurnSummary ?? null,
        byteOffset: chunk.byteEnd,
        updatedAt: Date.now(),
      })
      return { version: 1 as const, sessionId: req.sessionId, seq: chunk.seq, byteOffset: chunk.byteEnd }
    },
    async fetchTranscriptChunks(query: { sessionId: string; afterByte?: number }) {
      const list = (chunksBySession.get(query.sessionId) ?? []).filter((c) => c.byteEnd > (query.afterByte ?? 0))
      const byteOffset = sessionsById.get(query.sessionId)?.byteOffset ?? 0
      return { version: 1 as const, sessionId: query.sessionId, byteOffset, chunks: list }
    },
    async listSessions() {
      return [...sessionsById.values()]
    },
  }

  const vmEngine = new CloudTranscriptSyncEngine(transport)
  const turn1 = '{"type":"user","text":"fix sentry 1417"}\n'
  const turn2 = '{"type":"assistant","text":"all fixed and pushed"}\n'
  writeFileSync(vmTranscript, turn1)
  const r1 = await vmEngine.pushSessionDelta({
    sessionId: 'sess-1',
    transcriptPath: vmTranscript,
    projectKey: 'github.com/sandbox-technologies/inspector',
    machineId: 'vm_abc',
    machineName: 'Cloud Mac',
    slugName: 'sentry-1417',
    cwd: '/Users/xnu/inspector',
    status: 'busy',
  })
  assert.equal(r1.uploadedBytes, Buffer.byteLength(turn1, 'utf8'))

  writeFileSync(vmTranscript, turn1 + turn2)
  const r2 = await vmEngine.pushSessionDelta({
    sessionId: 'sess-1',
    transcriptPath: vmTranscript,
    projectKey: 'github.com/sandbox-technologies/inspector',
    machineId: 'vm_abc',
    machineName: 'Cloud Mac',
    slugName: 'sentry-1417',
    cwd: '/Users/xnu/inspector',
    status: 'completed',
  })
  assert.equal(r2.uploadedBytes, Buffer.byteLength(turn2, 'utf8'))

  // Simulate VM deletion: mirror onto laptop and verify byte-exact reconstruction.
  rmSync(vmTranscript)
  const laptopEngine = new CloudTranscriptSyncEngine(transport)
  const mirrored = await laptopEngine.mirrorRecentRemoteSessions({
    localProjectTranscriptDir: laptopProjects,
    projectKey: 'github.com/sandbox-technologies/inspector',
    localMachineId: 'm_laptop',
  })
  assert.equal(mirrored.length, 1)
  assert.equal(readFileSync(path.join(laptopProjects, 'sess-1.jsonl'), 'utf8'), turn1 + turn2)
})

test('NativePeerProjector projects remote Cloud Mac peers into ~/.claude/sessions and relays peerProtocol 1 UDS frames', async (t) => {
  const root = scratchDir(t)
  const sessionsDir = path.join(root, 'sessions')
  // Keep Unix socket path short (macOS sun_path limit is 104 bytes).
  const socksDir = realpathSync(mkdtempSync('/tmp/cc-socks-test-'))
  t.after(() => rmSync(socksDir, { recursive: true, force: true }))
  mkdirSync(sessionsDir, { recursive: true })

  const outbound: OutboundProjectedPeerMessage[] = []
  const projector = new NativePeerProjector({
    sessionsDir,
    socksDir,
    onOutboundMessage: async (msg) => {
      outbound.push(msg)
      return { status: 'delivered' }
    },
  })
  t.after(() => projector.close())

  const remotePeer: CloudPeerPresence = {
    sessionId: 'sess-cloud-99',
    machineId: 'vm_0123456789abcdef01234567',
    machineName: 'Cloud Mac',
    slugName: 'sentry-1417',
    peerName: 'Cloud Mac/sentry-1417',
    projectKey: 'github.com/sandbox-technologies/inspector',
    cwd: '/Users/xnu/inspector',
    status: 'busy',
    updatedAt: Date.now(),
  }

  await projector.reconcile([remotePeer])
  const projected = projector.listProjected()
  assert.equal(projected.length, 1)
  const entry = projected[0]!
  assert.equal(entry.peerName, 'Cloud Mac/sentry-1417')
  assert.equal(existsSync(entry.sessionJsonPath), true)
  assert.equal(existsSync(entry.keyFilePath), true)
  assert.equal(existsSync(entry.socketPath), true)

  // Verify Claude Code session JSON + key hash contract.
  const meta = JSON.parse(readFileSync(entry.sessionJsonPath, 'utf8')) as Record<string, unknown>
  assert.equal(meta.pid, entry.pid)
  assert.equal(meta.peerProtocol, 1)
  assert.equal(meta.name, 'Cloud Mac/sentry-1417')
  assert.equal(meta.messagingSocketPath, entry.socketPath)
  assert.equal(path.basename(entry.keyFilePath), derivePeerKeyFileName(entry.pid, entry.socketPath))
  const keyData = JSON.parse(readFileSync(entry.keyFilePath, 'utf8')) as { peerToken: string; procStart: string }
  assert.match(keyData.peerToken, /^[0-9a-f]{32}$/)
  assert.ok(keyData.procStart.length > 0)

  // Create a mock local Claude CLI UDS listener to receive both peer_message_status and inbound messages.
  const localPid = process.pid
  const localSock = path.join(socksDir, `${localPid}.sock`)
  const localToken = randomBytes(16).toString('hex')
  const localKeyPath = path.join(sessionsDir, derivePeerKeyFileName(localPid, localSock))
  writeFileSync(localKeyPath, JSON.stringify({ peerToken: localToken, procStart: 'now' }), { mode: 0o600 })
  chmodSync(localKeyPath, 0o600)
  writeFileSync(path.join(sessionsDir, `${localPid}.json`), JSON.stringify({
    pid: localPid,
    sessionId: 'sess-local-1',
    messagingSocketPath: localSock,
    name: 'MacBook/main',
  }))

  const localReceived: Array<Record<string, unknown>> = []
  const localServer = createServer((conn) => {
    let buf = ''
    conn.on('data', (chunk) => {
      buf += chunk.toString('utf8')
      for (let nl = buf.indexOf('\n'); nl >= 0; nl = buf.indexOf('\n')) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        if (!line) continue
        localReceived.push(JSON.parse(line) as Record<string, unknown>)
      }
    })
  })
  await new Promise<void>((resolve) => localServer.listen(localSock, resolve))
  t.after(() => localServer.close())

  // Local Claude sends a native peerProtocol 1 message to the projected Cloud Mac UDS socket!
  const sent = await sendFrameToLocalPeerSocket({
    sessionsDir,
    socketPath: entry.socketPath,
    targetPid: entry.pid,
    frame: {
      type: 'user',
      from: `uds:${localSock}`,
      msg_id: 'msg-native-1',
      content: 'status on PR 1417?',
    },
  })
  assert.equal(sent, true)

  for (let i = 0; i < 40 && outbound.length === 0; i += 1) {
    await new Promise((r) => setTimeout(r, 25))
  }
  assert.equal(outbound.length, 1)
  assert.equal(outbound[0]?.toSessionId, 'sess-cloud-99')
  assert.equal(outbound[0]?.body, 'status on PR 1417?')

  // Wait for native `peer_message_status: delivered` callback to arrive on local Claude socket.
  for (let i = 0; i < 40 && !localReceived.some((f) => f.action === 'peer_message_status'); i += 1) {
    await new Promise((r) => setTimeout(r, 25))
  }
  const statusFrame = localReceived.find((f) => f.action === 'peer_message_status')
  assert.deepEqual(statusFrame, {
    type: 'control',
    action: 'peer_message_status',
    orig_msg_id: 'msg-native-1',
    status: 'delivered',
  })

  // Inbound remote reply delivers directly into local Claude's UDS socket with valid auth!
  const delivered = await projector.deliverInboundMessage({
    id: 'msg-reply-1',
    fromSessionId: 'sess-cloud-99',
    fromName: 'Cloud Mac/sentry-1417',
    toSessionId: 'sess-local-1',
    toName: 'MacBook/main',
    body: 'PR 1417 rebased and green',
    status: 'delivered',
    createdAt: Date.now(),
    deliveredAt: Date.now(),
  })
  assert.equal(delivered, true)
  for (let i = 0; i < 40 && !localReceived.some((f) => f.type === 'user'); i += 1) {
    await new Promise((r) => setTimeout(r, 25))
  }
  const inboundUser = localReceived.find((f) => f.type === 'user')
  assert.equal(inboundUser?.content, 'PR 1417 rebased and green')
  assert.equal(inboundUser?.from, `uds:${entry.socketPath}`)
  assert.equal(createHash('sha256').update(realpathSync(entry.socketPath)).digest('hex').length, 64)

  // Reconciling with empty list cleans up proxy PID + session/key/sock files.
  await projector.reconcile([])
  assert.equal(projector.listProjected().length, 0)
  assert.equal(existsSync(entry.sessionJsonPath), false)
  assert.equal(existsSync(entry.keyFilePath), false)
})

test('cloud sync rejects malicious slugs, conflicts and session ids from server responses before disk writes', async (t) => {
  const root = scratchDir(t)
  const memoryDir = path.join(root, 'memory')
  const transcriptDir = path.join(root, 'projects')
  mkdirSync(memoryDir, { recursive: true })
  mkdirSync(transcriptDir, { recursive: true })
  const escapedMemory = path.join(root, 'escaped.md')
  const escapedConflict = path.join(root, 'escaped.conflict-macbook.md')
  const escapedTranscript = path.join(root, 'escaped.jsonl')

  const maliciousEntry = (req: CloudMemorySyncRequest, slug: string): CloudMemoryEntry => ({
    projectKey: req.projectKey,
    slug,
    title: 'Escaped',
    description: 'traversal',
    body: 'owned',
    rowVersion: 1,
    syncSeq: 1,
    sourceMachine: 'server',
    updatedAt: Date.now(),
    deletedAt: null,
  })

  const memoryEngine = new CloudMemorySyncEngine({
    async syncMemory(req) {
      return {
        version: 1,
        projectKey: req.projectKey,
        serverSeq: 1,
        entries: [maliciousEntry(req, '../../escaped')],
        conflicts: [],
      }
    },
  })
  await assert.rejects(
    () => memoryEngine.sync({ memoryDir, projectKey: 'global', sourceMachine: 'macbook' }),
    /Invalid memory slug/,
  )
  assert.equal(existsSync(escapedMemory), false)

  const conflictEngine = new CloudMemorySyncEngine({
    async syncMemory(req) {
      return {
        version: 1,
        projectKey: req.projectKey,
        serverSeq: 1,
        entries: [],
        conflicts: [{ slug: '../../escaped-conflict', serverEntry: maliciousEntry(req, '../../escaped-conflict') }],
      }
    },
  })
  await assert.rejects(
    () => conflictEngine.sync({ memoryDir, projectKey: 'global', sourceMachine: 'macbook' }),
    /Invalid memory slug|Invalid memory conflict slug/,
  )
  assert.equal(existsSync(escapedConflict), false)

  const transcriptEngine = new CloudTranscriptSyncEngine({
    async appendTranscriptChunk() { throw new Error('unused') },
    async fetchTranscriptChunks() { throw new Error('must not fetch a rejected session') },
    async listSessions() {
      return [{
        sessionId: '../../escaped',
        projectKey: 'github.com/sandbox-technologies/inspector',
        machineId: 'vm_remote',
        machineName: 'Cloud Mac',
        slugName: 'escape',
        cwd: '/tmp/project',
        status: 'idle',
        lastTurnSummary: null,
        byteOffset: 10,
        updatedAt: Date.now(),
      }]
    },
  })
  await assert.rejects(
    () => transcriptEngine.mirrorRecentRemoteSessions({
      localProjectTranscriptDir: transcriptDir,
      projectKey: 'github.com/sandbox-technologies/inspector',
      localMachineId: 'm_laptop',
    }),
    /Invalid sessionId/,
  )
  assert.equal(existsSync(escapedTranscript), false)

  const client = createCloudAgentsClient({
    baseUrl: 'https://cloud-agents.example',
    getWorkOSAccessToken: async () => 'workos_radius_jwt',
    fetchImpl: async (url) => {
      if (String(url).includes('/v1/sync/memory')) {
        return new Response(JSON.stringify({
          version: 1,
          projectKey: 'global',
          serverSeq: 1,
          entries: [{
            projectKey: 'global',
            slug: '../../escaped',
            title: 'Escaped',
            description: 'traversal',
            body: 'owned',
            rowVersion: 1,
            syncSeq: 1,
            sourceMachine: 'server',
            updatedAt: Date.now(),
            deletedAt: null,
          }],
          conflicts: [],
        }), { status: 200 })
      }
      return new Response(JSON.stringify({
        sessions: [{
          sessionId: '../../escaped',
          projectKey: 'global',
          machineId: 'vm_remote',
          machineName: 'Cloud Mac',
          slugName: 'escape',
          cwd: '/tmp/project',
          status: 'idle',
          lastTurnSummary: null,
          byteOffset: 10,
          updatedAt: Date.now(),
        }],
      }), { status: 200 })
    },
  })
  await assert.rejects(
    () => client.syncMemory({ version: 1, projectKey: 'global', sourceMachine: 'macbook', sinceSeq: 0, mutations: [] }),
    /Invalid memory slug/,
  )
  await assert.rejects(() => client.listSessions(), /Invalid sessionId/)
})

test('hardening: UTF-8 boundary trim, >100 memory batching, in-flight edit preservation, and concurrent download serialization', async (t) => {
  // 1. UTF-8 multibyte boundary trim never corrupts 4-byte emoji when split mid-sequence.
  const emoji = Buffer.from('hello 🚀 world', 'utf8')
  const cutMidEmoji = emoji.subarray(0, 8) // 6 bytes 'hello ' + 2 bytes of 4-byte rocket
  assert.equal(trimIncompleteUtf8Tail(cutMidEmoji).toString('utf8'), 'hello ')

  // 2. Large memory folder (> 100 topics) splits into <= 50-mutation batches and preserves in-flight edits.
  const root = scratchDir(t)
  const memDir = path.join(root, 'big-mem')
  mkdirSync(memDir, { recursive: true })
  for (let i = 0; i < 105; i += 1) {
    writeFileSync(path.join(memDir, `topic-${String(i).padStart(3, '0')}.md`), `body ${i}\n`)
  }
  const batchSizes: number[] = []
  let seq = 0
  const engine = new CloudMemorySyncEngine({
    async syncMemory(req) {
      batchSizes.push(req.mutations.length)
      assert.ok(req.mutations.length <= 50)
      seq += req.mutations.length
      if (batchSizes.length === 1) {
        // Simulate Claude editing `topic-000.md` locally while the first sync batch is in flight!
        writeFileSync(path.join(memDir, 'topic-000.md'), 'in-flight newer edit from Claude\n')
      }
      return {
        version: 1,
        projectKey: req.projectKey,
        serverSeq: seq,
        entries: req.mutations.map((m, idx) => ({
          projectKey: req.projectKey,
          slug: m.slug,
          title: m.title,
          description: m.description,
          body: m.body,
          rowVersion: 1,
          syncSeq: seq - req.mutations.length + idx + 1,
          sourceMachine: req.sourceMachine,
          updatedAt: Date.now(),
          deletedAt: null,
        })),
        conflicts: [],
      }
    },
  })
  const res = await engine.sync({ memoryDir: memDir, projectKey: 'global', sourceMachine: 'macbook' })
  assert.deepEqual(batchSizes, [50, 50, 5])
  assert.ok(res.conflicts.includes('topic-000'))
  assert.equal(readFileSync(path.join(memDir, 'topic-000.conflict-macbook.md'), 'utf8'), 'in-flight newer edit from Claude\n')

  // 3. Concurrent transcript downloads to the same target file never duplicate bytes.
  const targetJsonl = path.join(root, 'concurrent.jsonl')
  const line = '{"type":"user","text":"hello"}\n'
  const trEngine = new CloudTranscriptSyncEngine({
    async appendTranscriptChunk() { throw new Error('unused') },
    async listSessions() { return [] },
    async fetchTranscriptChunks() {
      await new Promise((r) => setTimeout(r, 15))
      return {
        version: 1,
        sessionId: 'sess-c',
        byteOffset: Buffer.byteLength(line, 'utf8'),
        chunks: [{ seq: 1, byteStart: 0, byteEnd: Buffer.byteLength(line, 'utf8'), chunkUtf8: line }],
      }
    },
  })
  await Promise.all([
    trEngine.materializeSession({ sessionId: 'sess-c', targetPath: targetJsonl }),
    trEngine.materializeSession({ sessionId: 'sess-c', targetPath: targetJsonl }),
  ])
  assert.equal(readFileSync(targetJsonl, 'utf8'), line)
})

