import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import { isChatPageUrl, parseChatPageUrl } from '../../src/shared/chat/chat-url.ts'

// Exercise the production ready handler with controlled IPC completion. The
// Electron-dependent module cannot be imported into a Node unit-test process.
const source = readFileSync(new URL('../../src/renderer/features/tabs/hooks/chat-command-bridge.ts', import.meta.url), 'utf8')
const ast = ts.createSourceFile('bridge.ts', source, ts.ScriptTarget.Latest, true)
function declaration(name: string): string {
  let found: ts.Node | undefined
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === name) found = node
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) found = node
    ts.forEachChild(node, visit)
  }
  visit(ast)
  assert.ok(found, `Missing production declaration ${name}`)
  return ts.isVariableDeclaration(found) ? `const ${found.getText(ast)};` : found.getText(ast)
}
const executable = ts.transpileModule([
  declaration('resolveReadyChatIdForActiveTab'), declaration('getRequest'), declaration('handleReady'),
  'globalThis.ready = () => handleReady(null, true, "page");',
].join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText

function fixture() {
  let selected: { conversation: { id: string; label: string; lastMessageAt?: number } } | null = null
  let complete: (found: boolean) => void = () => {}
  let rejectLookup: (error: Error) => void = () => {}
  let lookups = 0
  let bindings = 0
  const snapshots: boolean[] = []
  const warnings: unknown[] = []
  const noop = () => {}
  const tab = { tabId: 7, url: 'radius://chat/?id=saved-chat' }
  const deps = { currentProfileId: 'default', getBrowserTabExtras: () => ({ activeConversationId: 'saved-chat' }) }
  const sandbox = {
    historyBindingGeneration: 0, disposed: false, pageReadyForDocument: false,
    pendingConversationLookups: new Map<string, Promise<void>>(), completedConversationLookups: new Set<string>(),
    deliveredSnapshot: {}, wc: { id: 77 },
    getTab: () => tab, getDeps: () => deps, getSurfaceBinding: () => undefined,
    parseChatPageUrl, isChatPageUrl, getBrowserTabChromeTitle: () => 'Saved chat',
    clearHostReadySnapshotFallback: noop, dispatchNewtabReady: noop,
    postAppearanceStateToInternalPage: noop, logChatSendDebug: noop,
    warnChatSendDebug: (...args: unknown[]) => warnings.push(args),
    selectConversationForSurface: () => selected,
    resolveSelectedChatContext: () => ({}), getPendingSeedForBrowserTab: noop,
    bindLiveSession: () => { bindings++ },
    sendChatSnapshot: (_id: string, exists: boolean) => snapshots.push(exists),
    rendererChatConversationService: {
      shouldRestoreRuntime: () => true,
      recoverConversationForTab: (_request: unknown, isCurrent: () => boolean) => {
        lookups++
        return new Promise(resolve => {
          rejectLookup = error => resolve(Promise.reject(error))
          complete = found => {
            if (found && isCurrent()) selected = { conversation: { id: 'saved-chat', label: 'Saved chat' } }
            resolve(selected)
          }
        })
      },
    },
    ready: noop,
  }
  vm.createContext(sandbox)
  vm.runInContext(executable, sandbox)
  return { sandbox, tab, deps, snapshots, warnings,
    lookups: () => lookups, bindings: () => bindings,
    selectLegacyChat: () => { selected = { conversation: { id: 'saved-chat', label: 'Saved chat', lastMessageAt: 100 } } },
    finish: async (found: boolean) => {
      complete(found)
      await Promise.all(sandbox.pendingConversationLookups.values())
    },
    fail: async () => {
      rejectLookup(new Error('temporary IPC failure'))
      await Promise.all(sandbox.pendingConversationLookups.values())
    },
  }
}

test('ready retries share a durable lookup and publish the recovered conversation without a missing-chat flash', async () => {
  const f = fixture()
  f.sandbox.ready()
  f.sandbox.ready()
  assert.equal(f.lookups(), 1)
  assert.deepEqual(f.snapshots, [], 'do not publish exists:false while durable identity is pending')
  await f.finish(true)
  assert.deepEqual(f.snapshots, [true])
  assert.equal(f.bindings(), 1)
})

test('a definitive durable miss publishes missing once and an IPC failure remains retryable', async () => {
  const f = fixture()
  f.sandbox.ready()
  await f.fail()
  assert.equal(f.warnings.length, 1)
  assert.deepEqual(f.snapshots, [])
  f.sandbox.ready()
  assert.equal(f.lookups(), 2)
  await f.finish(false)
  assert.deepEqual(f.snapshots, [false])
  f.sandbox.ready()
  assert.equal(f.lookups(), 2, 'a confirmed miss is cached for this document')
})

test('late durable lookups cannot publish or bind after navigation, reload, profile change or disposal', async () => {
  for (const change of ['route', 'chat', 'reload', 'profile', 'dispose'] as const) {
    const f = fixture()
    f.sandbox.ready()
    if (change === 'route') f.tab.url = 'https://example.com'
    if (change === 'chat') f.tab.url = 'radius://chat/?id=another-chat'
    if (change === 'reload') f.sandbox.historyBindingGeneration++
    if (change === 'profile') f.deps.currentProfileId = 'other-profile'
    if (change === 'dispose') f.sandbox.disposed = true
    await f.finish(true)
    assert.deepEqual(f.snapshots, [], change)
    assert.equal(f.bindings(), 0, change)
  }
})

test('a saved chat with missing runtime tries recovery and still opens when the lookup fails', async () => {
  const f = fixture()
  f.selectLegacyChat()
  f.sandbox.ready()
  assert.equal(f.lookups(), 1)
  assert.deepEqual(f.snapshots, [])
  await f.fail()
  assert.deepEqual(f.snapshots, [true])
  assert.equal(f.bindings(), 1)
})
