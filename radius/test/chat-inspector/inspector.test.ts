import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { parsePullRequestUrl, pullRequestIndicator, pullRequestStatusLabel, selectPrimaryPullRequest, chatTabIndicators, type InspectorPullRequest, type InspectorWorkspace } from '../../src/shared/chat/inspector'
import { normalizeGitHubPullRequest, repositoryIdentity, readInspectorWorkspace, readInspectorPullRequest } from '../../src/main/lib/chat/inspector-git'
import { ChatInspectorService, InspectorReadCache } from '../../src/main/lib/chat/chat-inspector-service'
import { InspectorAttachmentStore } from '../../src/main/lib/chat/inspector-attachments'
import { openAgentChatDatabase } from '../../src/main/lib/chat/chat-sqlite'
import { decodeCodexAttachment } from '../../src/main/lib/codex/inspector-attachments'
import { CodexBridgeThreadStore } from '../../src/main/lib/codex/thread-map'
import { requestChatInspectorOpen, subscribeChatInspectorOpen } from '../../src/renderer/features/chat/inspector/inspector-navigation'

test('Codex native home follows the thread, not the active account or process environment', () => {
  const db = openAgentChatDatabase({ dbPath: ':memory:' })
  const store = new CodexBridgeThreadStore(db)
  store.setCodexThreadId('chat-a', 'thread-a')
  store.setCodexThreadId('chat-b', 'thread-b')
  store.setCodexHome('thread-a', '/homes/chatgpt')
  store.setCodexHome('thread-b', '/homes/api-key')
  assert.equal(store.getCodexHome('thread-a'), '/homes/chatgpt')
  assert.equal(new CodexBridgeThreadStore(db).getCodexHome('thread-b'), '/homes/api-key')
  assert.equal(store.getCodexHome('legacy'), null)
})

test('native inspector click survives lazy page activation and stays conversation-scoped', () => {
  requestChatInspectorOpen('lazy', 'toggle')
  const targets: string[] = []
  let other = 0
  const releaseOther = subscribeChatInspectorOpen('other', () => other++)
  const release = subscribeChatInspectorOpen('lazy', target => targets.push(target))
  assert.deepEqual(targets, ['toggle'])
  assert.equal(other, 0)
  requestChatInspectorOpen('lazy')
  assert.deepEqual(targets, ['toggle', 'panel'])
  release()
  const releaseAgain = subscribeChatInspectorOpen('lazy', target => targets.push(target))
  assert.equal(targets.length, 2, 'consumed clicks do not replay')
  releaseAgain(); releaseOther()
})

test('opt-in live GitHub read uses the production authenticated provider', { skip: !process.env.RADIUS_INSPECTOR_LIVE_PR }, async () => {
  const identity = parsePullRequestUrl(process.env.RADIUS_INSPECTOR_LIVE_PR!)
  assert.ok(identity)
  const result = await readInspectorPullRequest(identity)
  assert.equal(result.stale, false)
  assert.ok(result.title); assert.ok(result.headSha); assert.ok(result.baseSha)
  console.log('Live PR result:', result.number, result.state, result.checks, result.mergeability)
})

const identity = parsePullRequestUrl('https://github.com/Example/Project/pull/42')!
const raw = { title: 'Ship inspector', state: 'OPEN', isDraft: false, headRefName: 'feature', baseRefName: 'main', headRefOid: 'head', baseRefOid: 'base',
  headRepository: { nameWithOwner: 'example/project' }, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', reviewDecision: 'APPROVED',
  additions: 12, deletions: 3, changedFiles: 2, commits: { nodes: [{ commit: { oid: 'head', statusCheckRollup: { contexts: { totalCount: 1, nodes: [{ __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'SUCCESS' }] } } } }] } }
const pr = (overrides: Partial<InspectorPullRequest> = {}): InspectorPullRequest => ({ ...normalizeGitHubPullRequest(identity, raw, 1000), ...overrides })
const workspace: InspectorWorkspace = { path: '/workspace', branch: 'feature', headSha: 'head', repository: 'github.com/example/project', isWorktree: true, changedFiles: 0, additions: 0, deletions: 0 }

test('PR identity canonicalizes case, strips query and rejects unsafe input', () => {
  assert.equal(identity.key, 'github.com/example/project#42')
  assert.equal(parsePullRequestUrl('https://github.com/Example/Project/pull/42/files?x=1#comment')?.url, identity.url)
  for (const url of ['http://github.com/a/b/pull/1', 'https://user:secret@github.com/a/b/pull/1', 'https://github.com/a/b/pull/0', 'file:///a/b', 'javascript:alert(1)', 'https://github.com/a/b/pull/9007199254740992']) assert.equal(parsePullRequestUrl(url), null)
  assert.equal(repositoryIdentity('git@github.com:Example/Project.git'), 'github.com/example/project')
})

for (const [name, fields, expected] of [
  ['clean approved', {}, 'ready'], ['draft', { state: 'draft' }, 'draft'], ['merged', { state: 'merged' }, 'merged'],
  ['closed', { state: 'closed' }, 'closed'], ['queue', { queued: true }, 'queued'], ['pending', { checks: 'pending' }, 'pending'],
  ['failure', { checks: 'failed' }, 'failed'], ['conflicts', { mergeability: 'conflicting' }, 'failed'],
  ['review required', { review: 'required' }, 'blocked'], ['changes requested', { review: 'changes-requested' }, 'blocked'],
  ['behind base', { mergeState: 'BEHIND' }, 'blocked'], ['rules blocked', { mergeState: 'BLOCKED' }, 'blocked'],
  ['unknown mergeability', { mergeability: 'unknown' }, 'unknown'], ['truncated checks', { checks: 'unknown' }, 'unknown'],
  ['no head revision', { headSha: '' }, 'unknown'], ['stale green', { stale: true }, 'unknown'],
] as [string, Partial<InspectorPullRequest>, string][]) {
  test(`PR presentation: ${name}`, () => assert.equal(pullRequestIndicator(pr(fields)), expected))
}

test('unknown check conclusion and revision mismatch cannot paint green', () => {
  const unknown = structuredClone(raw)
  unknown.commits.nodes[0].commit.statusCheckRollup.contexts.nodes[0].conclusion = 'NEW_CONCLUSION'
  assert.equal(normalizeGitHubPullRequest(identity, unknown).checks, 'unknown')
  unknown.commits.nodes[0].commit.oid = 'old-head'
  assert.equal(pullRequestIndicator(normalizeGitHubPullRequest(identity, unknown)), 'unknown')
  assert.equal(pullRequestStatusLabel(pr({ checks: 'passed', review: 'required' })), 'Review required')
})

test('primary PR matches head repository, not just branch name or reference order', () => {
  const other = pr({ key: 'other', headRepository: 'github.com/fork/project' })
  assert.equal(selectPrimaryPullRequest([other, pr()], workspace, null), identity.key)
  assert.equal(selectPrimaryPullRequest([other, pr()], workspace, 'other'), 'other')
  assert.equal(selectPrimaryPullRequest([other, pr({ key: 'third', headRepository: 'github.com/third/project' })], workspace, null), null)
  const badge = chatTabIndicators({ conversationId: 'c', workspace, attachments: [], pullRequests: [pr({ state: 'draft', stale: true })], primaryPullRequestKey: identity.key, updatedAt: 1 })
  assert.equal(badge.worktree, true); assert.equal(badge.pullRequest, 'unknown'); assert.equal(badge.pullRequestState, 'draft')
})

test('cache single-flight, freshness and rate-limit backoff', async () => {
  let now = 0; let reads = 0
  const cache = new InspectorReadCache<number>(100, prior => prior ?? -1, () => now)
  const load = async () => { reads++; return 4 }
  assert.deepEqual(await Promise.all(Array.from({ length: 20 }, () => cache.read('pr', load))), Array(20).fill(4))
  assert.equal(reads, 1)
  now = 101
  await cache.read('pr', async () => { reads++; throw new Error('rate limit') })
  await cache.read('pr', load, true)
  assert.equal(reads, 2, 'manual refresh still obeys backoff')
  now = 40_000; await cache.read('pr', load); assert.equal(reads, 3)
  const empty = new InspectorReadCache<number>(100, undefined, () => now)
  let errors = 0
  const fail = async () => { errors++; throw new Error('offline') }
  await assert.rejects(empty.read('x', fail)); await assert.rejects(empty.read('x', fail, true)); assert.equal(errors, 1)
})

test('native attachments retain server identity for detach, ignore unsupported content', () => {
  assert.deepEqual(decodeCodexAttachment({ attachmentType: 'pull_request', identityKey: 'server-key', payload: { url: identity.url, title: 'PR' } }), {
    kind: 'pull_request', key: 'server-key', target: identity.url, label: 'PR', createdAt: 0,
  })
  assert.equal(decodeCodexAttachment({ attachmentType: 'secret', identityKey: 'x', payload: {} }), null)
})

function serviceFixture(threadId: string | null = null, revealFolder?: (target: string) => Promise<void>) {
  const db = openAgentChatDatabase({ dbPath: ':memory:' })
  const store = new InspectorAttachmentStore(db)
  let requests = 0; let native = store.list('native'); let fail = false
  const service = new ChatInspectorService({ store, ...(revealFolder ? { revealFolder } : {}), threadId: () => threadId, projectPath: () => '/workspace', readWorkspace: async () => workspace,
    discover: async () => [identity], readPullRequest: async () => { requests++; if (fail) throw new Error('offline'); return pr() },
    codex: { list: async () => native, add: async (_id, value) => { if (!native.some(a => a.key === value.key)) native.push(value) },
      remove: async (_id, value) => { native = native.filter(a => a.key !== value.key) }, close() {} },
  })
  return { db, store, service, requests: () => requests, fail: () => { fail = true } }
}

test('revealing a worktree requires a trusted request and a directory attached to that chat', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'radius-inspector-open-worktree-'))
  const file = path.join(folder, 'notes.txt')
  await writeFile(file, '')
  const opened: string[] = []
  const f = serviceFixture(null, async target => { opened.push(target) })
  try {
    f.store.add('chat', { kind: 'worktree', key: folder, target: folder, label: 'Worktree', createdAt: 1 })
    f.store.add('chat', { kind: 'file', key: file, target: file, label: 'Notes', createdAt: 2 })
    f.store.add('chat', { kind: 'worktree', key: 'stale-folder', target: file, label: 'Stale', createdAt: 3 })
    const request = { action: 'open-worktree', conversationId: 'chat', key: folder } as const
    const trusted = { allowOpenWorktree: true }
    await assert.rejects(f.service.request(request), /Invalid inspector action/)
    await assert.rejects(f.service.request({ ...request, conversationId: 'second' }, trusted), /attachment no longer exists/)
    await assert.rejects(f.service.request({ ...request, key: file }, trusted), /attachment no longer exists/)
    await assert.rejects(f.service.request({ ...request, key: 'stale-folder' }, trusted), /folder is unavailable/)
    assert.deepEqual(opened, [])
    await f.service.request(request, trusted)
    assert.deepEqual(opened, [folder])
    assert.equal(f.store.list('chat').length, 3)
  } finally {
    f.service.close()
    await rm(folder, { recursive: true, force: true })
  }
})

test('end-to-end: discovery, primary badge, persistent detach, stale state and separate conversations', async () => {
  const f = serviceFixture()
  try {
    const first = await f.service.request({ action: 'get', conversationId: 'chat' })
    assert.equal(first.attachments.length, 0)
    assert.equal(first.discoveredPullRequests?.[0]?.key, identity.key)
    assert.equal(chatTabIndicators(first).pullRequest, 'ready')
    const attached = await f.service.request({ action: 'attach', conversationId: 'chat', kind: 'pull_request', target: identity.url })
    assert.deepEqual(attached.pullRequests.map(pr => pr.key), [identity.key])
    await f.service.request({ action: 'get', conversationId: 'second' })
    assert.equal(f.requests(), 1, 'both chats share one PR read')
    f.fail()
    const stale = await f.service.request({ action: 'get', conversationId: 'chat', refresh: true })
    assert.equal(chatTabIndicators(stale).pullRequest, 'unknown')
    const detached = await f.service.request({ action: 'detach', conversationId: 'chat', kind: 'pull_request', key: identity.key })
    assert.equal(detached.attachments.length, 0)
    const refreshed = await f.service.request({ action: 'get', conversationId: 'chat', refresh: true })
    assert.equal(refreshed.pullRequests.length, 0, 'discovery must not undo an explicit detach')
    assert.equal(f.store.list('second').length, 0)
    const reopenedStore = new InspectorAttachmentStore(f.db)
    assert.deepEqual(reopenedStore.preferences('chat').dismissed, [identity.key])
    await f.service.deleteConversation('chat'); assert.deepEqual(reopenedStore.preferences('chat').dismissed, [])
  } finally { f.service.close() }
})

test('native Codex migration retains a conversation recovery copy after acknowledgement', async () => {
  const f = serviceFixture('thread')
  try {
    f.store.add('chat', { kind: 'pull_request', key: identity.key, label: 'PR', target: identity.url, createdAt: 1 })
    const result = await f.service.request({ action: 'get', conversationId: 'chat' })
    assert.equal(result.attachments.length, 1); assert.equal(f.store.list('chat').length, 1)
    assert.equal(f.store.syncedThread('chat'), 'thread')
    const detached = await f.service.request({ action: 'detach', conversationId: 'chat', kind: 'pull_request', key: identity.key })
    assert.equal(detached.attachments.length, 0)
  } finally { f.service.close() }
})

test('real Git distinguishes a linked worktree and reports local file changes', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'radius-inspector-git-'))
  const git = (args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' })
  try {
    git(['init', '-b', 'main']); git(['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-m', 'initial'])
    const worktree = path.join(root, 'worktree')
    git(['worktree', 'add', '-b', 'feature', worktree])
    await writeFile(path.join(worktree, 'new.txt'), 'content')
    const result = await readInspectorWorkspace(worktree)
    assert.equal(result?.isWorktree, true); assert.equal(result?.branch, 'feature'); assert.equal(result?.changedFiles, 1)
    const identity = await readInspectorWorkspace(worktree, true)
    assert.equal(identity?.branch, 'feature')
    assert.equal(identity?.changedFiles, undefined)
    const baseline = path.join(root, 'baseline')
    git(['worktree', 'add', '--detach', baseline])
    const featureSubdir = path.join(worktree, 'src')
    await mkdir(featureSubdir)
    const review = await readInspectorWorkspace(root, true, async () => [root, baseline, featureSubdir])
    assert.equal(review?.path, await realpath(worktree))
    assert.equal(review?.branch, 'feature')
    assert.equal((await readInspectorWorkspace(root, true, async () => [baseline, root]))?.branch, 'main')
    assert.equal((await readInspectorWorkspace(root))?.isWorktree, false)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('opening the local change list completes during an outstanding GitHub request', async () => {
  const started = Promise.withResolvers<void>()
  const github = Promise.withResolvers<InspectorPullRequest>()
  const service = new ChatInspectorService({
    store: new InspectorAttachmentStore(openAgentChatDatabase({ dbPath: ':memory:' })),
    threadId: () => null, projectPath: () => '/workspace', readWorkspace: async () => workspace,
    discover: async () => [identity], readPullRequest: () => { started.resolve(); return github.promise },
    readChanges: async () => ({ changedFolders: [] }),
  })
  const status = service.request({ action: 'get', conversationId: 'chat', identityOnly: true })
  await started.promise
  try {
    const local = await service.request({ action: 'changes', conversationId: 'chat', selection: { folders: [], files: [] } })
    assert.deepEqual(local.changedFolders, [])
  } finally {
    github.resolve(pr())
    await status
    service.close()
  }
})
