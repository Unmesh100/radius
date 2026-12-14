import { toChatPageCommand } from '../../src/renderer/features/tabs/hooks/chat-page-command.ts'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'
import { getCodexImageLimitRecoveryInput } from '../../src/renderer/features/chat/host/chat-error-recovery.ts'
import { ChatCommandResultWaiter } from '../../src/renderer/internal-pages/chat/chat-command-result-waiter.ts'
import type { ChatPageCommand, ChatPageCommandResult } from '../../src/shared/internal-pages/contracts/chat.ts'

// Execute the actual page handler, wire parser, and host send handler so a
// helper test cannot pass while the full-page surface still resubmits history.
function declaration(path: string, name: string): string {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8')
  const ast = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true)
  let found: ts.Node | undefined
  const visit = (node: ts.Node) => {
    if ((ts.isVariableDeclaration(node) || ts.isFunctionDeclaration(node)) && node.name?.getText(ast) === name) found = node
    ts.forEachChild(node, visit)
  }
  visit(ast)
  assert.ok(found, `Missing production declaration ${name}`)
  return `${ts.isVariableDeclaration(found) ? 'const ' : ''}${found.getText(ast)};`
}

const pagePath = '../../src/renderer/internal-pages/chat/use-chat-recovery.ts'
const bridgePath = '../../src/renderer/features/tabs/hooks/chat-command-bridge.ts'
const declarations = [
  ...['isDuplicateMessage', 'handleSendCommand'].map(name => declaration(bridgePath, name)),
  declaration(pagePath, 'handleErrorRetry'),
  'globalThis.retry = handleErrorRetry; globalThis.parse = toChatPageCommand;',
].join('\n')
const executable = ts.transpileModule(declarations, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
const errorText = 'Exceeded maximum number of images (50) allowed in the request.'

export function harness() {
  const waiter = new ChatCommandResultWaiter()
  const commands: Extract<ChatPageCommand, { type: 'send' }>[] = []
  const sends: Array<{ input: { text: string; metadata: { codexContextRecovery?: string } }; options: Record<string, unknown> }> = []
  const receipts: ChatPageCommandResult[] = []
  const resubmits: unknown[] = []
  const history = [{ role: 'user', parts: [{ text: 'Finish the task' }] },
    { role: 'assistant', parts: [{ text: 'Already changed the file' }] }]
  const noop = () => {}
  let accept!: () => void
  let reject!: (error: Error) => void
  let draftClears = 0
  let firstRetries = 0
  const runtime = { provider: 'codex-bridge', model: 'test' }
  const identity = { scopeId: 'worktree', sessionId: 'chat', conversation: { id: 'chat' } }
  const session = { identity, context: { identity, runtime } }
  const sandbox = {
    toChatPageCommand,
    React: { useCallback: (callback: unknown) => callback, useMemo: (callback: () => unknown) => callback() },
    Error, getCodexImageLimitRecoveryInput, startSubmitError: null as string | null,
    startSubmitPendingRef: { current: false }, recoveryInFlightRef: { current: null },
    recoveryRetryError: null as { chatId: string; message: string } | null,
    setRecoveryRetryError: (error: { chatId: string; message: string } | null) => { sandbox.recoveryRetryError = error },
    setDismissedErrorMessage: noop, setStartSubmitError: noop, setIsStartSubmitPending: noop,
    dismissedErrorMessage: null, firstChatSubmit: { retry: async () => { firstRetries++ } }, post: noop,
    snapshot: { session: { errorMessage: `[provider:codex-bridge] ${errorText}` } },
    runtime, resolvedChatId: 'chat', isStreaming: false, runtimeSelectionAuthoritative: true,
    createClientMessageId: () => `recovery-${commands.length}`, runtimeCommandSnapshot: (value: unknown) => value,
    chatCommandResultWaiter: waiter, confirmedMessages: history, userMessageEntries: [],
    findErrorRetryUserMessageEntry: () => ({ messageIndex: 0 }),
    getChatMessageText: () => 'Finish the task', submitText: async (...args: unknown[]) => { resubmits.push(args); return true },
    getDeps: () => ({ beginConversationTurn: noop, updateConversationInputState: () => { draftClears++ }, clearPendingSeedForBrowserTab: noop }),
    getTab: () => ({ tabId: 1 }), handledClientMessageIds: new Set(),
    ensureCommandSession: () => session, stripTransientAttachmentData: (value: unknown) => value,
    logChatSendDebug: noop, warnChatSendDebug: noop, summarizeChatPageCommand: noop,
    syncConversationFaviconStatus: noop, sendChatSnapshot: noop, wc: {},
    pageReferencesFromTabAttachments: () => [],
    fanOutInternalPageMessage: (_wc: unknown, _channel: string, receipt: ChatPageCommandResult) => {
      receipts.push(receipt)
      waiter.settle(receipt)
    },
    BrowserShellStreamingSessionService: {
      getMessages: () => { assert.fail('recovery must not read history for pruning') },
      sendMessage: () => { assert.fail('recovery requires a preflight receipt') },
      isStreaming: () => false,
      sendMessageWithPreflight: (_scope: unknown, _session: unknown, input: (typeof sends)[number]['input'], options: Record<string, unknown>) => {
        sends.push({ input, options })
        accept = options.onAccepted as () => void
        return new Promise<void>((_resolve, rejectSend) => { reject = rejectSend })
      },
    },
    postChatCommand: (command: Extract<ChatPageCommand, { type: 'send' }>) => {
      commands.push(command)
      vm.runInContext('handleSendCommand(toChatPageCommand(globalThis.command))', Object.assign(sandbox, { command }))
    },
    retry: undefined as unknown as () => void,
    parse: undefined as unknown as (command: unknown) => ChatPageCommand,
  }
  vm.createContext(sandbox)
  vm.runInContext(executable, sandbox)
  return { sandbox, waiter, commands, sends, history, receipts, resubmits,
    accept: () => accept(), reject: (error: Error) => reject(error),
    draftClears: () => draftClears, firstRetries: () => firstRetries,
    visibleError: () => vm.runInContext(`{ ${declaration('../../src/renderer/internal-pages/chat/use-chat-history.ts', 'visibleError')} visibleError }`, sandbox) as Error | null }
}
