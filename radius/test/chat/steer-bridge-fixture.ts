import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'
import { chatSteerAttachments, chatSteerFileAttachments } from '../../src/shared/chat/steer-attachments'
import { chatSteerBlockReason } from '../../src/renderer/features/chat/host/chat-steer-policy'
import { isChatPageUrl, parseChatPageUrl } from '../../src/shared/chat/chat-url'
import { computeChatSnapshotSignature, sameChatSnapshot } from '../../src/shared/internal-pages/chat-snapshot-signature'
import type { ChatPageSnapshot } from '../../src/shared/internal-pages/contracts/chat'
import type { BrowserShellChatTurnSteerRequest, BrowserShellChatTurnSteerResponse } from '../../src/shared/chat/contracts'
import type { ChatMessage } from '@inspector/contracts'
import { webMessageBuilder } from '../../src/renderer/features/chat/transport/web-message-builder'
import type { BrowserShellPendingSteersStore } from '../../src/renderer/features/chat/host/browser-shell-pending-steers-store'
import type { BrowserShellQueuedMessagesStore } from '../../src/renderer/features/chat/host/browser-shell-queued-messages-store'

function parse(relative: string) {
  return ts.createSourceFile(relative, readFileSync(new URL(relative, import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true)
}
const bridge = parse('../../src/renderer/features/tabs/hooks/chat-command-bridge.ts')
const install = bridge.statements.find((node): node is ts.FunctionDeclaration =>
  ts.isFunctionDeclaration(node) && node.name?.text === 'installChatCommandBridge')!
const handlers = install.body!.statements.filter(node => ts.isVariableStatement(node)
  && node.declarationList.declarations.some(declaration => ['isDuplicateMessage', 'handleSteerCommand', 'handleQueueSteerCommand'].includes(declaration.name.getText(bridge))))
const snapshotFlow = install.body!.statements.filter(node => ts.isVariableStatement(node)
  && node.declarationList.declarations.some(declaration => [
    'deliveredSnapshot', 'sendChatSnapshot', 'handleReady',
    'runChatReadyForUrl', 'activeTabSnapshotRefreshTimer', 'scheduleActiveTabSnapshotRefresh',
    'pageReadyForDocument', 'hostReadySnapshotFallbackTimer', 'clearHostReadySnapshotFallback',
    'resetDocumentReadyState',
  ].includes(declaration.name.getText(bridge))))
const readyConstants = bridge.statements.filter(node => ts.isVariableStatement(node)
  && node.declarationList.declarations.some(declaration => ['HOST_READY_SNAPSHOT_FALLBACK_MS'].includes(declaration.name.getText(bridge))))
const queueSubscription = install.body!.statements.find(node => ts.isExpressionStatement(node)
  && node.getText(bridge).startsWith('commandCleanups.push(browserShellQueuedMessagesStore.subscribe('))!
const pendingSubscription = install.body!.statements.find(node => ts.isExpressionStatement(node)
  && node.getText(bridge).startsWith('commandCleanups.push(browserShellPendingSteersStore.subscribe('))!
const pendingSource = parse('../../src/renderer/features/chat/host/browser-shell-pending-steers-store.ts')
const pendingDeclarations = pendingSource.statements.filter(node => !ts.isImportDeclaration(node))
const toImage = bridge.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'toSteerImage')!
const store = parse('../../src/renderer/features/chat/host/browser-shell-queued-messages-store.ts')
const targetSource = parse('../../src/renderer/features/chat/host/browser-shell-steer-target.ts')
const target = targetSource.statements.find(node => ts.isFunctionDeclaration(node))!
const storeDeclarations = store.statements.filter(node =>
  ts.isClassDeclaration(node) && node.name?.text === 'BrowserShellQueuedMessagesStore'
  || ts.isFunctionDeclaration(node) && node.name?.text === 'queueKey'
  || ts.isVariableStatement(node) && node.declarationList.declarations.some(declaration => ['EMPTY_QUEUE', 'MAX_BACKGROUND_SEND_ATTEMPTS'].includes(declaration.name.getText(store))))
// Execute the production bridge handlers and queue, with only IPC/provider boundaries replaced.
const compiled = ts.transpileModule([
  ...storeDeclarations.map(node => node.getText(store)),
  ...pendingDeclarations.map(node => node.getText(pendingSource)),
  'const browserShellQueuedMessagesStore = new BrowserShellQueuedMessagesStore(probe)',
  'const handledClientMessageIds = new Set()',
  toImage.getText(bridge),
  target.getText(targetSource),
  ...handlers.map(node => node.getText(bridge)),
  ...readyConstants.map(node => node.getText(bridge)),
  ...snapshotFlow.map(node => node.getText(bridge)),
  `if (enableSnapshots) { const commandCleanups = []; ${queueSubscription.getText(bridge)} ${pendingSubscription.getText(bridge)} }`,
  'exports.store = browserShellQueuedMessagesStore; exports.steer = handleQueueSteerCommand; exports.direct = handleSteerCommand; exports.pending = browserShellPendingSteersStore',
  // Queue refreshes target a document whose page already confirmed `ready`;
  // before that the bridge defers snapshots until the page can receive them.
  'exports.markPageReady = () => { pageReadyForDocument = true }',
].join('\n'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText

export function fixture(enableSnapshots = false, starting = false) {
  const fallback: unknown[] = []
  const requests: BrowserShellChatTurnSteerRequest[] = []
  const injected: unknown[] = []
  const results: { queued?: boolean; error?: string }[] = []
  const snapshots: ChatPageSnapshot[] = []
  let reply!: (response: BrowserShellChatTurnSteerResponse) => void
  const exports = {} as { store: BrowserShellQueuedMessagesStore; pending: BrowserShellPendingSteersStore; direct: (command: unknown) => unknown; steer: (command: unknown) => unknown; markPageReady: () => void }
  const context = { identity: { scopeId: 'scope', sessionId: 'session', conversationId: 'chat' }, runtime: { provider: 'codex-bridge', model: 'test' }, openBrowserTabs: [] }
  const selected = { scopeId: 'scope', browserTabId: 1, conversation: { id: 'chat', label: 'Test', inputState: { inputValue: '' } } }
  const messages: ChatMessage[] = [{ id: 'initial', role: 'user', parts: [{ type: 'text', text: 'Initial message' }] }]
  const probe = {
    isStreaming: () => true,
    subscribe: () => () => {},
    send: async (): Promise<void> => assert.fail('Queue must not drain during the steer'),
  }
  let streaming = true
  let turnSnapshot = { activeTurnId: starting ? null : 'turn', activeRequestId: starting ? null : 'request', isStreaming: !starting }
  const turnListeners = new Set<() => void>()
  const sessionListeners = new Set<(state: { messages: ChatMessage[] }) => void>()
  vm.runInNewContext(compiled, {
    exports, Error, webMessageBuilder, chatSteerAttachments, chatSteerFileAttachments, chatSteerBlockReason,
    enableSnapshots, setTimeout, clearTimeout, computeChatSnapshotSignature, sameChatSnapshot, isChatPageUrl, parseChatPageUrl,
    disposed: false, pendingHistoryLoads: new Set(), initializingHistorySessions: new Set(),
    historyBindingGeneration: 0, getRequest: () => ({ profileId: 'profile' }),
    probe,
    logChatSendDebug() {}, warnChatSendDebug() {}, debugChatSend() {}, warnChatSend() {},
    wc: { id: 1, internalPages: { postMessage: (channel: string, payload: ChatPageSnapshot) => {
      assert.equal(channel, 'chat:snapshot')
      snapshots.push(payload)
    } } },
    enqueuePageChatMessage: (_context: unknown, message: unknown) => fallback.push(message),
    ensureCommandSession: () => ({ context, identity: { scopeId: 'scope', conversation: { id: 'chat' } } }),
    getDeps: () => ({ beginConversationTurn() {}, getBrowserTabExtras: () => null,
      conversationFaviconStatusById: { chat: 'streaming' }, setConversationHoverPreviewText() {},
    }),
    getTab: () => ({ tabId: 1, url: 'radius://chat/?id=chat' }),
    getSurfaceBinding: () => null,
    dispatchNewtabReady() {}, postAppearanceStateToInternalPage() {}, debugProjectGitBranchSync() {},
    selectConversationForSurface: () => selected, resolveSelectedChatContext: () => context,
    rendererChatConversationService: {
      // This fixture owns a selected, live runtime, not a restored model awaiting
      // persistence reconciliation. Queue refreshes must not recover it.
      shouldRestoreRuntime: (conversationId: string) => {
        assert.equal(conversationId, selected.conversation.id)
        return !context.runtime.model
      },
      recoverConversationForTab: () => assert.fail('The selected live conversation must not be recovered'),
    },
    getPendingSeedForBrowserTab: () => undefined, bindLiveSession() {}, refreshProjectGitSurfaceState() {},
    syncConversationFaviconStatus: () => 'streaming',
    buildProjectSnapshot: () => ({ projectPath: null }), bindProjectGitLiveStatus() {},
    buildGitSnapshot: () => ({ currentBranch: null, status: 'ready', branches: [] }),
    resolvePendingReplacementIndex: () => undefined, toConversationSnapshot: () => selected.conversation,
    queuedEditImageAttachments: () => [], setRadiusCoreSurfaceChatConversationScope() {},
    browserShellRadiusTurnStore: {
      getSnapshot: () => turnSnapshot,
      subscribe: (_scope: string, _session: string, listener: () => void) => {
        turnListeners.add(listener)
        return () => turnListeners.delete(listener)
      },
    },
    stripTransientAttachmentData: (files: unknown[]) => files,
    window: { browserShell: { chatTurnSteer: (request: BrowserShellChatTurnSteerRequest) => {
      requests.push(request)
      return new Promise<BrowserShellChatTurnSteerResponse>(resolve => { reply = resolve })
    } } },
    BrowserShellStreamingSessionService: {
      injectUserMessage: (scope: string, session: string, input: Parameters<typeof webMessageBuilder.createUserMessage>[0]) => {
        injected.push([scope, session, input])
        messages.push(webMessageBuilder.createUserMessage(input))
        for (const listener of sessionListeners) listener({ messages })
      }, getSession: () => ({ state: { messages } }), getMessages: () => messages,
      // sendChatSnapshot consults the live session for streaming state (32de949d17).
      isStreaming: () => streaming,
      subscribe: (_scope: string, _session: string, listener: (state: { messages: ChatMessage[] }) => void) => {
        sessionListeners.add(listener)
        listener({ messages })
        return () => sessionListeners.delete(listener)
      },
    },
    fanOutInternalPageMessage: (_wc: unknown, _channel: unknown, result: { queued?: boolean; error?: string }) => results.push(result),
  })
  if (enableSnapshots) exports.markPageReady()
  const file = { id: 'movie', originalName: 'screen.mov', absolutePath: '/tmp/screen.mov', mimeType: 'video/quicktime' }
  const image = { id: 'image', originalName: 'screen.png', mimeType: 'image/png', dataUrl: 'data:image/png;base64,aW1hZ2U=' }
  const queued = exports.store.enqueue({
    scopeId: 'scope', sessionId: 'session', conversationId: 'chat',
    text: 'Inspect the files', inputText: 'Inspect the files', html: '<p>Inspect the files</p>', quoteAttachments: [],
    prepared: { text: 'Inspect the files', body: { attachments: [file, image] }, metadata: {} },
    chatContext: context,
  })
  return { ...exports, probe, queued, file, requests, injected, results, snapshots, fallback,
    replace: () => { turnSnapshot = { ...turnSnapshot, activeTurnId: 'replacement', activeRequestId: 'other' } },
    start: () => {
      turnSnapshot = { ...turnSnapshot, activeTurnId: 'turn', activeRequestId: 'request', isStreaming: true }
      for (const listener of turnListeners) listener()
    },
    stop: () => { streaming = false; for (const listener of sessionListeners) listener({ messages }) },
    listenerCount: () => turnListeners.size + sessionListeners.size,
    click: () => exports.steer({ type: 'queue-steer', chatId: 'chat', queuedMessageId: queued.id }),
    reply: (response: BrowserShellChatTurnSteerResponse) => reply(response),
  }
}
