import { toChatPageCommand } from '../../src/renderer/features/tabs/hooks/chat-page-command.ts'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import { createChatBootstrapSnapshot } from '../../src/renderer/internal-pages/chat/bootstrap-snapshot'
import { CHAT_PAGE_SURFACE_OWNED_TURN_HYDRATION_VERSION, type ChatPageSnapshot } from '../../src/shared/internal-pages/contracts/chat'
import { computeChatSnapshotSignature, sameChatSnapshot } from '../../src/shared/internal-pages/chat-snapshot-signature'

// Run the real snapshot builder and favicon synchronizer, with the surrounding
// Electron/React services stubbed. This exercises delivery and deduplication,
// rather than restating the streaming expression in a separate test helper.
const source = readFileSync(new URL('../../src/renderer/features/tabs/hooks/chat-command-bridge.ts', import.meta.url), 'utf8')
const ast = ts.createSourceFile('bridge.ts', source, ts.ScriptTarget.Latest, true)
function declaration(name: string): string {
  let found: ts.VariableDeclaration | ts.FunctionDeclaration | undefined
  const visit = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) found = node
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === name) found = node
    ts.forEachChild(node, visit)
  }
  visit(ast)
  assert.ok(found, `Missing production declaration ${name}`)
  return ts.isVariableDeclaration(found) ? `const ${found.getText(ast)};` : found.getText(ast)
}
const executable = ts.transpileModule([
  declaration('syncConversationFaviconStatus'), declaration('sendChatSnapshot'),
  declaration('commandHandlers'),
  'globalThis.sendSnapshot = sendChatSnapshot;',
  'globalThis.ready = payload => commandHandlers.ready(toChatPageCommand(payload));',
].join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText

function fixture() {
  const messages = [{ id: 'user', role: 'user', parts: [{ type: 'text', text: 'hello' }] }]
  const context = { identity: { scopeId: '/test/worktree', sessionId: 'chat', conversationId: 'chat',
    cwdPath: '/test/worktree', projectPath: '/test/worktree' }, runtime: { provider: 'codex', model: 'test' } }
  const selected = { browserTabId: 1, conversation: { id: 'chat', label: 'Test' } }
  const turn = { isStreaming: false, activeTurnId: null as string | null, activeTurnIndex: null as number | null,
    end: null as null | { ok: boolean; message?: string } }
  const session = { isStreaming: false, messages, error: null, lifecycle: { phase: 'submitted', activeTurnIndex: 0 } }
  const favicon: Record<string, string | null> = {}
  const snapshots: ChatPageSnapshot[] = []
  const noop = () => {}
  let branch = 0
  const sandbox = {
    toChatPageCommand,
    crypto: globalThis.crypto, CHAT_PAGE_SURFACE_OWNED_TURN_HYDRATION_VERSION,
    handleReady: () => refresh(), ready: undefined as unknown as (payload: unknown) => void,
    handleQueueCommand: noop, handleQueueSteerCommand: noop, handleRuntimeSelectionCommand: noop,
    getDeps: () => ({ conversationFaviconStatusById: favicon, getBrowserTabExtras: () => ({ projectPath: '/test/worktree' }),
      setConversationHoverPreviewText: noop, setConversationFaviconStatus: (id: string, status: string | null) => { favicon[id] = status } }),
    getTab: () => ({ tabId: 1 }),
    BrowserShellStreamingSessionService: { getSession: () => ({ state: session }), isStreaming: () => session.isStreaming },
    browserShellRadiusTurnStore: { getSnapshot: () => turn },
    pendingHistoryLoads: new Set(), initializingHistorySessions: new Set(), sessionKeyForContext: () => 'worktree:chat',
    lastFaviconStatusByConversationId: new Map(),
    buildProjectSnapshot: () => ({ projectPath: '/test/worktree' }), bindProjectGitLiveStatus: noop,
    buildGitSnapshot: () => ({ currentBranch: `branch-${branch}`, status: 'ready' }),
    debugProjectGitBranchSync: noop, resolvePendingReplacementIndex: () => 0, getSurfaceBinding: () => null,
    toConversationSnapshot: (value: unknown) => value,
    browserShellPendingSteersStore: { project: (_scope: string, _session: string, rows: unknown) => rows },
    rendererChatRuntimeService: { getDraftSeededRuntimeForTab: noop },
    browserShellQueuedMessagesStore: { getQueue: () => [] },
    computeChatSnapshotSignature, sameChatSnapshot, deliveredSnapshot: {},
    logChatSendDebug: noop, setRadiusCoreSurfaceChatConversationScope: noop,
    wc: { id: 1, internalPages: { postMessage: (_channel: string, payload: (typeof snapshots)[number]) => snapshots.push(structuredClone(payload)) } },
    sendSnapshot: undefined as unknown as (...args: unknown[]) => void,
  }
  vm.createContext(sandbox)
  vm.runInContext(executable, sandbox)
  const push = (state?: typeof session, withContext = true) => {
    branch++ // Force a real Git update through snapshot deduplication.
    sandbox.sendSnapshot('chat', true, 'Test', selected, withContext ? context : undefined, undefined, state)
    return snapshots.at(-1)!.session!
  }
  const refresh = () => sandbox.sendSnapshot('chat', true, 'Test', selected, context, undefined, session)
  return { session, messages, snapshots, context, turn, favicon, push, refresh, ready: sandbox.ready }
}

for (const ending of ['completed', 'cancelled', 'failed'] as const) {
  test(`worktree refresh preserves submitted and agent turns, then settles after ${ending}`, () => {
    const { session, messages, snapshots, turn, favicon, push, refresh } = fixture()
    assert.equal(push().isStreaming, false, 'blank conversation remains idle')
    refresh()
    const beforeEdit = snapshots.length
    refresh()
    assert.equal(snapshots.length, beforeEdit, 'unchanged transcript is not posted twice')
    messages[0].parts[0].text = 'world'
    refresh()
    assert.equal(snapshots.length, beforeEdit + 1, 'equal-length edits must reach the page')
    session.isStreaming = true
    assert.equal(push(session).isStreaming, true)
    const submittingRefresh = push()
    assert.equal(submittingRefresh.isStreaming, true, 'Git refresh cannot overwrite the submitting session')
    assert.equal(submittingRefresh.activeTurnId, null, 'turn-start has not returned yet')
    assert.equal(submittingRefresh.faviconStatus, 'streaming')
    turn.isStreaming = true
    turn.activeTurnId = 'turn'
    turn.activeTurnIndex = 0
    assert.equal(push().isStreaming, true)
    session.isStreaming = false // Agent-initiated turns can have no host send.
    assert.equal(push(session).isStreaming, true, 'live main turn also keeps the page active')
    turn.isStreaming = false
    turn.activeTurnId = null
    turn.end = ending === 'completed' ? { ok: true } : { ok: false, message: ending }
    const terminal = push()
    assert.equal(terminal.isStreaming, false)
    assert.equal(terminal.faviconStatus, 'done')
    assert.equal(terminal.errorMessage, ending === 'completed' ? null : ending)
    assert.equal(push().isStreaming, false, 'later refresh must not resurrect streaming')
    favicon.chat = 'streaming'
    assert.equal(push().isStreaming, false, 'known idle session overrides a stale favicon')
    favicon.chat = 'streaming'
    const reconnecting = push(undefined, false)
    assert.equal(reconnecting.isStreaming, false, 'a cached tab spinner cannot keep Stop visible')
    assert.equal(reconnecting.faviconStatus, 'streaming', 'retain the tab status until rebind')
  })
}


test('metadata updates reuse this document’s messages and recover a dropped full delivery', () => {
  const { ready, snapshots, messages, context, push, refresh } = fixture()
  const page = createChatBootstrapSnapshot()
  let receive!: (value: unknown) => void
  const requests: unknown[] = []
  page.connect({
    onMessage(_channel, callback) { receive = callback; return () => {} },
    postMessage(_channel, command) { requests.push(command); ready(command) },
  }, 'chat', null)
  const first = snapshots.at(-1)!
  receive(first)
  assert.ok(first.session?.messageRevision)
  assert.equal(push().messages, undefined)
  receive(snapshots.at(-1))
  assert.equal(page.read('chat')?.session?.messages, first.session.messages)
  assert.equal(page.read('chat')?.surface?.git?.currentBranch, 'branch-1')

  messages[0].parts[0].text = 'world'
  refresh()
  const dropped = snapshots.at(-1)!
  assert.notEqual(dropped.session?.messageRevision, first.session.messageRevision)
  assert.deepEqual(dropped.session?.messages, messages)
  assert.equal(push().messages, undefined)
  receive(snapshots.at(-1))
  assert.equal(requests.length, 2)
  assert.equal(page.read('chat')?.session?.messages, first.session.messages, 'keep the old render until recovery')
  const replay = snapshots.at(-1)!
  assert.deepEqual(replay.session?.messages, messages)
  receive(replay)
  assert.equal(page.read('chat')?.session?.messages, replay.session?.messages)

  context.identity.sessionId = 'other'
  const switched = push()
  assert.deepEqual(switched.messages, messages)
  assert.notEqual(switched.messageRevision, replay.session?.messageRevision)
  messages.length = 0
  assert.deepEqual(push().messages, [], 'clearing history is explicit')
})

test('a ready message without capabilities gets full messages without host reduction', () => {
  const { ready, push, messages } = fixture()
  ready({ type: 'ready', chatId: 'chat' })
  const session = push()
  assert.deepEqual(session.messages, messages)
  assert.equal('agentRuns' in session, false)
  assert.equal(session.messagePatch, undefined)
  assert.equal(session.messageRevision, undefined)
})

test('pages without message reference support always receive complete snapshots', () => {
  const { ready, push, messages } = fixture()
  ready({ type: 'ready', chatId: 'chat', capabilities: { surfaceOwnedTurnHydration: 1 } })
  for (let i = 0; i < 2; i++) {
    const session = push()
    assert.deepEqual(session.messages, messages)
    assert.equal(session.messageRevision, undefined)
  }
})

test('the page reconstructs appends, edits, truncations and a gap in the patch sequence', () => {
  const { ready, snapshots, messages, refresh } = fixture()
  const page = createChatBootstrapSnapshot()
  let receive!: (value: unknown) => void
  page.connect({
    onMessage(_channel, callback) { receive = callback; return () => {} },
    postMessage(_channel, command) { ready(command) },
  }, 'chat', null)
  const deliver = () => {
    receive(snapshots.at(-1))
    const result = page.read('chat')!.session!
    assert.equal(result.messagePatch, undefined)
    assert.deepEqual(result.messages, messages)
    return result.messages!
  }
  const original = deliver()
  messages.push({ id: 'reply', role: 'assistant', parts: [{ type: 'text', text: 'answer' }] })
  refresh()
  const appended = snapshots.at(-1)!.session!
  assert.equal(appended.messages, undefined)
  assert.equal(appended.messagePatch?.start, 1)
  assert.deepEqual(appended.messagePatch?.messages, messages.slice(1))
  assert.equal(deliver()[0], original[0])

  messages[1].parts[0].text = 'edited'
  refresh()
  assert.equal(snapshots.at(-1)!.session!.messagePatch?.start, 1)
  const edited = deliver()
  messages.pop()
  refresh()
  assert.deepEqual(snapshots.at(-1)!.session!.messagePatch?.messages, [])
  assert.equal(deliver()[0], original[0])
  assert.equal(edited.length, 2, 'earlier snapshots remain immutable')

  messages.push({ id: 'retry', role: 'assistant', parts: [{ type: 'text', text: 'new' }] })
  refresh() // Drop the append before the next edit.
  messages[1].parts[0].text = 'final'
  refresh()
  const missed = snapshots.at(-1)!
  receive(missed)
  assert.equal(page.read('chat')!.session!.messages!.length, 1)
  assert.notEqual(snapshots.at(-1), missed)
  assert.deepEqual(snapshots.at(-1)!.session!.messages, messages)
  deliver()
})

test('tracked publications skip history, replay gaps and reject cross-session prefixes', () => {
  const { ready, session, messages, push, context } = fixture()
  const publish = (revision: number, previous: number, start: number) => {
    Object.assign(session, { messageChange: { revision, previous, start } })
  }
  messages.push({ id: 'a', role: 'assistant', parts: [{ type: 'text', text: 'first' }] })
  publish(1, 0, 0)
  ready({ type: 'ready', chatId: 'chat', capabilities: { surfaceOwnedTurnHydration: 1, messageReferences: true } })
  const user = messages[0]
  messages[0] = new Proxy(user, { get() { throw Error('read unchanged prefix') } })
  assert.equal(push().messagePatch?.start, 2)
  messages[1] = { ...messages[1], parts: [{ type: 'text', text: 'other' }] }
  publish(2, 1, 1)
  assert.deepEqual(push().messagePatch?.messages, [messages[1]])
  messages[0] = user
  publish(4, 3, 1)
  assert.deepEqual(push().messages, messages)
  context.identity.sessionId = 'another'
  assert.deepEqual(push().messages, messages)
})
