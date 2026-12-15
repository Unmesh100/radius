import assert from 'node:assert/strict'
import test from 'node:test'

import type { ChatPageSnapshot } from '../../src/shared/internal-pages/contracts/chat.ts'
import { computeChatSnapshotSignature } from '../../src/shared/internal-pages/chat-snapshot-signature.ts'

test('restoration geometry arrival and revision invalidate the snapshot signature without text changes', () => {
  const snapshot = base()
  const before = sig(snapshot)
  Object.assign(snapshot.session.messages[1], { metadata: { restoredTurnLayout: { revision: 'turn:5:5:1' } } })
  const restored = sig(snapshot)
  assert.notDeepEqual(restored, before)
  Object.assign(snapshot.session.messages[1], { metadata: { restoredTurnLayout: { revision: 'turn:6:6:1' } } })
  assert.notDeepEqual(sig(snapshot), restored)
})

// A fresh, fully-populated snapshot each call (new object identity, same content).
function base() {
  return {
    route: { chatId: 'chat:1', exists: true, label: 'Vex' },
    session: {
      isStreaming: false,
      faviconStatus: 'done',
      errorMessage: null as string | null,
      lastTurnEnd: null,
      messageCount: 2,
      messages: [
        { id: 'm0', role: 'user', parts: [{ type: 'text', text: 'hi' }] },
        { id: 'm1', role: 'assistant', parts: [{ type: 'text', text: 'hello there' }] },
      ],
      activeTurnId: null as string | null,
      activeTurnIndex: null as number | null,
    },
    surface: {
      project: { projectPath: '/x' },
      git: { currentBranch: 'main', status: 'clean', branches: ['main'] },
    },
    composer: { draft: '', pendingSeed: undefined as { prompt: string } | undefined },
    runtime: {
      provider: 'pi',
      model: 'gpt-5.5',
      intelligenceLevel: 'high',
      speed: 'balanced',
      agentExecutionMode: 'project',
      chatMode: 'agent',
      permissionMode: 'auto-approve',
    },
    context: {
      identity: { sessionId: 'chat:1' },
      currentBrowserTab: { tabId: 't1', title: 'T', url: 'https://a' },
      openBrowserTabs: [{ tabId: 't1', title: 'T', url: 'https://a' }],
    },
    conversation: { id: 'chat:1', label: 'Vex', createdAt: 1, lastUsedAt: 2, lastMessageAt: 3 },
  }
}

// The fixture intentionally contains only fields the bridge projects.
function sig(snapshot: ReturnType<typeof base>) {
  return computeChatSnapshotSignature(snapshot as unknown as ChatPageSnapshot)
}

test('identical content with different object identity yields the same signature', () => {
  // This is the core dedup property: the ready/hydrate cascade re-sends a fresh
  // (but content-identical) snapshot object many times; all must collapse to one.
  assert.deepEqual(sig(base()), sig(base()))
})

test('a new message changes the signature', () => {
  const b = base()
  b.session.messages.push({ id: 'm2', role: 'user', parts: [{ type: 'text', text: 'next' }] })
  b.session.messageCount = 3
  assert.notDeepEqual(sig(base()), sig(b))
})

test('streaming growth of the last message text changes the signature', () => {
  const b = base()
  b.session.messages[1].parts[0].text = 'hello there, here is much more streamed text'
  assert.notDeepEqual(sig(base()), sig(b))
})

test('toggling isStreaming changes the signature', () => {
  const b = base()
  b.session.isStreaming = true
  assert.notDeepEqual(sig(base()), sig(b))
})

test('activeTurnId / activeTurnIndex changes the signature', () => {
  const byId = base()
  byId.session.activeTurnId = 'turn-9'
  assert.notDeepEqual(sig(base()), sig(byId))

  const byIndex = base()
  byIndex.session.activeTurnIndex = 3
  assert.notDeepEqual(sig(base()), sig(byIndex))
})

test('snapshot signatures never traverse page-owned run data', () => {
  const b = base()
  Object.defineProperty(b.session, 'agentRuns', { get() { throw new Error('unexpected run traversal') } })
  assert.deepEqual(sig(base()), sig(b))
})

test('git status / branch changes change the signature', () => {
  const dirty = base()
  dirty.surface.git.status = 'dirty'
  assert.notDeepEqual(sig(base()), sig(dirty))

  const branch = base()
  branch.surface.git.currentBranch = 'feature'
  assert.notDeepEqual(sig(base()), sig(branch))
})

test('pendingSeed content (not just presence) changes the signature', () => {
  // Regression guard: a presence bit would dedup-skip a second, different seed
  // for the same conversation, so its auto-submit (main.tsx) would never fire.
  const seedA = base()
  seedA.composer.pendingSeed = { prompt: 'do A' }
  assert.notDeepEqual(sig(base()), sig(seedA), 'a new seed must flip the signature')

  const seedB = base()
  seedB.composer.pendingSeed = { prompt: 'do B' }
  assert.notDeepEqual(sig(seedA), sig(seedB), 'a different seed prompt must change the signature')

  for (const patch of [
    { prompt: 'do A', htmlContent: '<b>x</b>' },
    { prompt: 'do A', mentionContexts: [{}] },
    { prompt: 'do A', imageAttachments: [{}] },
  ]) {
    const b = base()
    b.composer.pendingSeed = patch
    assert.notDeepEqual(sig(seedA), sig(b), `seed field change must change the signature: ${Object.keys(patch).join(',')}`)
  }
})

test('composer draft and error changes change the signature', () => {
  const draft = base()
  draft.composer.draft = 'typing...'
  assert.notDeepEqual(sig(base()), sig(draft))

  const errored = base()
  errored.session.errorMessage = 'boom'
  assert.notDeepEqual(sig(base()), sig(errored))
})

test('label and exists changes change the signature', () => {
  const label = base()
  label.route.label = 'Renamed'
  assert.notDeepEqual(sig(base()), sig(label))

  const exists = base()
  exists.route.exists = false
  assert.notDeepEqual(sig(base()), sig(exists))
})

test('every runtime sub-field change changes the signature (plan/intelligence/speed/perm/exec)', () => {
  // Regression guard: each composer selector patches ONLY its sub-field; folding
  // runtime to provider|model alone dedup-skipped these and froze the controls.
  for (const [key, value] of [
    ['chatMode', 'plan'],
    ['intelligenceLevel', 'low'],
    ['speed', 'fast'],
    ['permissionMode', 'manual'],
    ['agentExecutionMode', 'no-project-browsing'],
    ['model', 'gpt-6'],
    ['provider', 'codex'],
  ] as const) {
    const b = base()
    b.runtime[key] = value
    assert.notDeepEqual(sig(base()), sig(b), `runtime.${key} change must change the signature`)
  }
})

test('open browser tab list / current tab / tab navigation change the signature', () => {
  const added = base()
  added.context.openBrowserTabs.push({ tabId: 't2', title: 'B', url: 'https://b' })
  assert.notDeepEqual(sig(base()), sig(added))

  const switched = base()
  switched.context.currentBrowserTab = { tabId: 't2', title: 'B', url: 'https://b' }
  assert.notDeepEqual(sig(base()), sig(switched))

  const navigated = base()
  navigated.context.openBrowserTabs[0].url = 'https://a/changed'
  assert.notDeepEqual(sig(base()), sig(navigated))
})

test('tab title change and same-LENGTH navigation change the signature', () => {
  // Regression guard for the length-only tab fold: the @-mention list renders
  // tab.title || tab.url, so a title change (length unchanged) or a navigation
  // to a different url of identical length must NOT dedup-skip.
  const titled = base()
  titled.context.openBrowserTabs[0].title = 'XX' // was 'T' -> 'XX' (also test plain title change)
  assert.notDeepEqual(sig(base()), sig(titled), 'tab title change must change the signature')

  const sameLenTitle = base()
  sameLenTitle.context.openBrowserTabs[0].title = 'X' // 'T' -> 'X', same length
  assert.notDeepEqual(sig(base()), sig(sameLenTitle), 'same-length tab title change must change the signature')

  const sameLenUrl = base()
  sameLenUrl.context.openBrowserTabs[0].url = 'https://b' // 'https://a' -> 'https://b', same length
  assert.notDeepEqual(sig(base()), sig(sameLenUrl), 'same-length tab navigation must change the signature')
})

test('tab favicon-only change updates the signature', () => {
  const changed = base()
  Object.assign(changed.context.openBrowserTabs[0], { favicon: 'data:image/png;base64,site' })
  assert.notDeepEqual(sig(base()), sig(changed), 'favicon-only update must change the signature')
})

test('tab native identity-only change updates the signature', () => {
  const changed = base()
  Object.assign(changed.context.openBrowserTabs[0], { browserTabId: 'native-2' })
  assert.notDeepEqual(sig(base()), sig(changed), 'native browser identity update must change the signature')
})

test('tab boundaries preserve individual titles and URLs', () => {
  // ['ab'+''] vs ['a'+'b'] across two tabs must not collide.
  const a = base()
  a.context.openBrowserTabs = [
    { tabId: 't1', title: 'ab', url: '' },
    { tabId: 't2', title: '', url: '' },
  ]
  const c = base()
  c.context.openBrowserTabs = [
    { tabId: 't1', title: 'a', url: '' },
    { tabId: 't2', title: 'b', url: '' },
  ]
  assert.notDeepEqual(sig(a), sig(c))
})

test('conversation label / lastUsedAt change the signature', () => {
  const relabeled = base()
  relabeled.conversation.label = 'Renamed'
  assert.notDeepEqual(sig(base()), sig(relabeled))

  const used = base()
  used.conversation.lastUsedAt = 999
  assert.notDeepEqual(sig(base()), sig(used))
})

test('signature keeps adjacent fields separate', () => {
  // "a" + "" vs "" + "a" must not collide.
  const a = base()
  a.route.label = 'a'
  a.session.faviconStatus = ''
  const c = base()
  c.route.label = ''
  c.session.faviconStatus = 'a'
  assert.notDeepEqual(sig(a), sig(c))
})

test('same-length edits change the signature even if the source object is reused', () => {
  const snapshot = base()
  const part = snapshot.session.messages[0].parts[0]
  assert.equal(part.type, 'text')
  const initial = sig(snapshot)
  part.text = 'yo'
  assert.notDeepEqual(initial, sig(snapshot))
  const composer = snapshot.composer
  composer.draft = 'one'
  const firstDraft = sig(snapshot)
  composer.draft = 'two'
  assert.notDeepEqual(firstDraft, sig(snapshot))
})

test('history reuse detects nested edits, steering changes and a different surface', () => {
  const attachment = { id: 'file', name: 'a.txt' }
  const metadata = { turnId: 'one', delivery: 'steer', attachments: [attachment] }
  const input = base()
  Object.assign(input.session.messages[0], { metadata })
  const snapshot = input as unknown as ChatPageSnapshot
  let previous = computeChatSnapshotSignature(snapshot)
  input.surface.git.currentBranch = 'feature'
  const branch = computeChatSnapshotSignature(snapshot, previous)
  assert.equal(branch.messages, previous.messages)
  for (const edit of [
    () => { attachment.name = 'b.txt' },
    () => { metadata.turnId = 'two' },
    () => { metadata.delivery = 'send' },
    () => { input.session.messages[0].parts[0].text = 'yo' },
    () => { snapshot.presentation = { surfaceId: 'new', browserTabId: 2, surfaceKind: 'chat-page' } },
  ]) {
    edit()
    const next = computeChatSnapshotSignature(snapshot, previous)
    assert.notEqual(next.messages, previous.messages)
    previous = next
  }
})
