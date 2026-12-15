import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import { mergeRestoredChatHistory } from '../../src/renderer/features/chat/transport/merge-restored-chat-history.ts'

const source = readFileSync(new URL('../../src/renderer/features/tabs/hooks/chat-command-bridge.ts', import.meta.url), 'utf8')
const ast = ts.createSourceFile('bridge.ts', source, ts.ScriptTarget.Latest, true)
function declaration(name: string): string {
  let found: ts.VariableDeclaration | undefined
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === name) found = node
    ts.forEachChild(node, visit)
  }
  visit(ast)
  assert.ok(found, `Missing production declaration ${name}`)
  return `const ${found.getText(ast)};`
}
const executable = ts.transpileModule([
  declaration('refreshSessionHistory'), declaration('handleBecameReady'),
  declaration('clearHostReadySnapshotFallback'), declaration('resetDocumentReadyState'),
  declaration('handleChatDocumentChanged'), declaration('handleChatDocumentReady'),
  declaration('cleanupChatStateObserver'),
  'globalThis.refresh = refreshSessionHistory;',
  'globalThis.documentChanged = handleChatDocumentChanged;',
  'globalThis.documentReady = handleChatDocumentReady;',
].join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText

test('bootstrap retries share history, completed ready replays reuse it, and reload reads again', async () => {
  let reads = 0
  let resolveLoad: (value: { messages: unknown[] }) => void = () => {}
  let observer: (state: { ready: boolean }) => void = () => {}
  let messages: unknown[] = []
  let snapshots = 0
  const noop = () => {}
  const context = { identity: { scopeId: 'scope', sessionId: 'chat', persistenceRootPath: '/test' } }
  const selected = { conversation: { id: 'chat', label: 'test' } }
  const sandbox = {
    completedConversationLookups: new Set(),
    deliveredSnapshot: { supportsMessageReferences: true, messageRevision: 'previous' },
    pendingHistoryLoads: new Map(), loadedHistorySessions: new Set(), initializingHistorySessions: new Set(['key']),
    historyBindingGeneration: 0, boundSessionKey: 'key', disposed: false,
    readyHandledForCurrentLoad: false, lastObservedReady: false,
    hasReadyChatDocument: false, pageReadyForDocument: true, hostReadySnapshotFallbackTimer: null,
    clearTimeout,
    getTab: () => ({ url: 'radius://chat/?id=chat' }), sessionKeyForContext: () => 'key',
    BrowserShellStreamingSessionService: { getMessages: () => messages, setMessages: (_scope: string, _session: string, value: unknown[]) => { messages = value } },
    browserShellRadiusTurnStore: { getSnapshot: () => ({ isStreaming: false }) },
    browserShellChatPersistence: { load: () => { reads++; return new Promise(resolve => { resolveLoad = resolve }) } },
    mergeRestoredChatHistory, getDeps: () => ({ markConversationMessageActivity: noop }),
    warnChatSendDebug: noop, latestSessionForSnapshot: () => ({ identity: selected, context }),
    sendChatSnapshot: () => { snapshots++ }, wc: { observeState: (listener: typeof observer) => { observer = listener; return noop } },
    runChatReadyForUrl: noop,
    refresh: undefined as unknown as (selected: unknown, context: unknown) => Promise<void>,
    documentChanged: noop, documentReady: noop,
  }
  vm.createContext(sandbox)
  vm.runInContext(executable, sandbox)
  const load = () => sandbox.refresh(selected, context)
  const first = load()
  assert.equal(load(), first, 'bootstrap and React ready share the pending load')
  assert.equal(reads, 1)
  resolveLoad({ messages: [{ id: 'one', role: 'assistant', parts: [] }] })
  await first
  await load()
  await load()
  assert.equal(reads, 1, 'ready retries after completion only replay the live snapshot')
  assert.equal(messages.length, 1)
  assert.equal(snapshots, 1)

  // The handle can stay ready while the native document identity changes.
  sandbox.documentChanged()
  await load()
  assert.equal(reads, 1, 'initial document commit preserves prefetched history')
  sandbox.documentReady()
  sandbox.documentChanged()
  assert.equal(sandbox.deliveredSnapshot.messageRevision, undefined)
  assert.equal(sandbox.deliveredSnapshot.supportsMessageReferences, false)
  const documentReload = load()
  assert.equal(reads, 2, 'committed document replacement invalidates even without ready=false')
  resolveLoad({ messages: [{ id: 'one', role: 'assistant', parts: [] }] })
  await documentReload
  sandbox.documentReady()

  observer({ ready: true })
  observer({ ready: false })
  const reload = load()
  assert.equal(reads, 3, 'a ready transition also refreshes durable history')
  // A navigation away while the load is pending must fence the stale result.
  sandbox.historyBindingGeneration++
  resolveLoad({ messages: [] })
  await reload
  assert.equal(messages.length, 1)
  assert.equal(snapshots, 2)
  assert.equal(sandbox.loadedHistorySessions.size, 0)
  const current = load()
  assert.equal(reads, 4)
  resolveLoad({ messages: [] })
  await current
  assert.equal(snapshots, 3)
})
