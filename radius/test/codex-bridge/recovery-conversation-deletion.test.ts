import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import { CodexRecoveryHistoryStore, MAX_RECOVERY_SEED_CHARACTERS } from '../../src/main/lib/codex/recovery-history-store.ts'
import { CodexRecoveryImageStore } from '../../src/main/lib/codex/recovery-images.ts'

// Execute the real registered IPC handler with its Electron services stubbed.
// Replace dynamic imports with a test loader, retaining the production routing.
const source = readFileSync(new URL('../../src/main/features/browser-harness/rpc/agent-harness-ipc.ts', import.meta.url), 'utf8')
const ast = ts.createSourceFile('agent-harness-ipc.ts', source, ts.ScriptTarget.Latest, true)
const register = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'registerAgentHarnessIpcHandlers')
assert.ok(register)
const executable = ts.transpileModule(`${register.getText(ast).replace(/^export /, '')}\nregisterAgentHarnessIpcHandlers();`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  transformers: { before: [context => node => {
    const visit: ts.Visitor = current => ts.isCallExpression(current) && current.expression.kind === ts.SyntaxKind.ImportKeyword
      ? ts.factory.updateCallExpression(current, ts.factory.createIdentifier('loadModule'), undefined, current.arguments)
      : ts.visitEachChild(current, visit, context)
    return ts.visitNode(node, visit) as ts.SourceFile
  }] },
}).outputText

test('deleting a conversation removes all its recovery archives and images; closing preserves them', async t => {
  const root = mkdtempSync(join(tmpdir(), 'codex-recovery-delete-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  class HistoryStore extends CodexRecoveryHistoryStore { constructor() { super(join(root, 'history')) } }
  class ImageStore extends CodexRecoveryImageStore { constructor() { super(join(root, 'images')) } }
  const history = new HistoryStore()
  const images = new ImageStore()
  const save = (conversationId: string, suffix: string) => {
    const text = history.buildSeed([JSON.stringify({ type: 'agentMessage', text: 'x'.repeat(MAX_RECOVERY_SEED_CHARACTERS) + suffix })], conversationId, 'thread')
    return JSON.parse(text.split('\n')[0]).path as string
  }
  const deletedId = '../deleted-chat'
  const removed = [save(deletedId, 'one'), save(deletedId, 'two'), images.preserve('data:image/png;base64,YWJj', deletedId)]
  const kept = [save('keep', 'one'), images.preserve('data:image/png;base64,YWJj', 'keep')]
  type Payload = { conversationId: string; reason: string }
  let dispose!: (_event: object, payload: Payload) => void
  const sandbox = {
    ipcMain: { handle: () => {}, on: (_channel: string, callback: typeof dispose) => { dispose = callback } },
    AGENT_HARNESS_RECORDING_TRANSPORT_CHANNEL: 'recording',
    AGENT_HARNESS_CREATE_SESSION_CHANNEL: 'create', AGENT_HARNESS_RELEASE_SESSION_CHANNEL: 'release',
    BROWSER_HARNESS_CONVERSATION_DISPOSED_CHANNEL: 'dispose',
    browserSessions: { disposeByConversation: async () => {} },
    SubagentStore: class { deleteConversation() {} },
    loadModule: async (name: string) => {
      if (name.endsWith('/recovery-history-store.ts')) return { CodexRecoveryHistoryStore: HistoryStore }
      if (name.endsWith('/recovery-images.ts')) return { CodexRecoveryImageStore: ImageStore }
      if (name.endsWith('/command-output-store.ts')) return { CodexCommandOutputStore: class { deleteConversation() {} } }
      if (name.endsWith('/session-manager.ts')) return { stopClaudeCodeSessionForConversation: () => {} }
      throw new Error(`Unexpected import: ${name}`)
    },
  }
  vm.runInNewContext(executable, sandbox)
  dispose({}, { conversationId: deletedId, reason: 'closed' })
  await new Promise(resolve => setImmediate(resolve))
  assert.ok([...removed, ...kept].every(file => existsSync(file)), 'closing a tab retains recovery context')
  dispose({}, { conversationId: deletedId, reason: 'deleted' })
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(removed.every(file => !existsSync(file)), 'the actual deletion handler removes history and pixels')
  assert.ok(kept.every(file => existsSync(file)), 'conversation IDs cannot escape their hashed directory')
  dispose({}, { conversationId: deletedId, reason: 'deleted' })
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(kept.every(file => existsSync(file)), 'repeated deletion is harmless')
})
