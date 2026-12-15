import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'
import { parseAsyncQuestionReplies } from '../../src/shared/chat/async-question-replies'
import type { BrowserShellChatTurnSteerRequest, BrowserShellChatTurnSteerResponse } from '../../src/shared/chat/contracts'
import { prepareSteerFileAttachments } from '../../src/main/lib/chat/steer-file-attachments'

// Run the actual service methods, isolating Electron startup and the provider.
const source = ts.createSourceFile('chat-turn-service.ts', readFileSync(new URL(
  '../../src/main/lib/chat/chat-turn-service.ts', import.meta.url,
), 'utf8'), ts.ScriptTarget.Latest, true)
const service = source.statements.find((node): node is ts.ClassDeclaration =>
  ts.isClassDeclaration(node) && node.name?.text === 'ChatTurnService')!
const members = ['steerAttempts', 'steerTurn', 'deliverSteer', 'buildRuntimeExtensionSink', 'cancelActiveTurn', 'cancelActiveTurnForReplacement', 'disposeActiveTurn', 'runAgentTurn', 'endTurn'].map(name =>
  service.members.find(node => node.name?.getText(source) === name)!.getText(source))
const helpers = source.statements.filter(node => ts.isFunctionDeclaration(node)
  && ['isTurnSteerable', 'createSteerReadiness'].includes(node.name?.text ?? ''))
const compiled = ts.transpileModule(`${helpers.map(node => node.getText(source)).join('\n')}
  class Service { ${members.join('\n')} }; exports.Service = Service; exports.createSteerReadiness = createSteerReadiness`, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText

export function steerServiceFixture(options: {
  prepare?: typeof prepareSteerFileAttachments
  dispatch?: () => Promise<string | null>
  starting?: boolean
  worktreeBaseline?: Promise<null>
} = {}) {
  const notices: Record<string, unknown>[] = []
  const deliveries: { message: string; images: BrowserShellChatTurnSteerRequest['images'] }[] = []
  const exports = {} as { Service: new () => {
    steerTurn(request: BrowserShellChatTurnSteerRequest): Promise<BrowserShellChatTurnSteerResponse>
    buildRuntimeExtensionSink(active: unknown, extensionId: string): { readyForSteer(): void }
    cancelActiveTurn(active: unknown): void
    cancelActiveTurnForReplacement(active: unknown, replacementRequestId: string): void
    disposeActiveTurn(active: unknown): void
    runAgentTurn(active: unknown, request: unknown, cwd: string): Promise<void>
    endTurn(active: unknown, payload: { ok: boolean; reason: string }): void
  }; createSteerReadiness: () => { promise: Promise<void>; resolve: () => void } }
  vm.runInNewContext(compiled, {
    exports, Error, parseAsyncQuestionReplies, clearInterval, clearTimeout,
    logChatSendDebug() {}, warnChatSendDebug() {},
    blockedWorkspaceActivity: () => false,
    hideBrowserHarnessCursorForLease() {}, cancelPermissionsForRequest() {}, abortActiveRuntimeRun() {}, reportHarnessFailureToSentry() {},
    buildStoppedChatStatusNoticePayload: () => ({ presentation: 'stopped' }),
    getStoppedChatStatusEventId: () => 'stopped', activeTurnIndexForRequest: () => 0,
    endTurnStall() {}, turnStallContext: () => ({}), reportTurnStallToSentry() {},
    browserHarnessContextForTurn: () => ({}), agentTabsController: { releaseOwner: async () => {} },
    disposeTurnWorktreeSnapshot: async () => {}, unregisterBrowserHarnessCursorTurn() {}, releaseBrowserHarnessControlLease() {},
    chatTurnTelemetryRecorder: { abandonTurn() {} }, chatTurnSentryRecorder: { finish() {} },
    resolveSkillMentionPaths: () => { throw new Error('Disposed turn must not resume startup') },
    prepareSteerFileAttachments: options.prepare ?? prepareSteerFileAttachments,
    normalizeProviderImagesForPi: async (images: BrowserShellChatTurnSteerRequest['images']) => ({ sourceTextParts: [], images }),
  })
  const active = { requestId: 'request', turnId: 'turn', cwd: '/test', phase: options.starting ? 'starting' : 'running',
    request: { context: { runtime: { provider: 'codex-bridge', model: 'test' } } },
    startedAt: Date.now(), pendingPermissions: new Map(), subscribers: new Map(),
    observerAttachments: new Map(), controlAttachments: new Map(),
    worktreeBaselinePromise: options.worktreeBaseline ?? Promise.resolve(null),
    ...(options.starting ? { steerReadiness: exports.createSteerReadiness() } : {}),
  }
  const activeByTurnId = new Map([['turn', active]])
  const activeByRequestId = new Map([['request', active]])
  const instance = Object.assign(new exports.Service(), {
    activeByTurnId, activeByRequestId,
    journal: { completeTurn() {} }, hydration: { precomputeViewportProjection: async () => {} }, finishTurnTelemetry() {}, sendEnd() {},
    async releaseAgentControlledTabsAtTurnEnd() {}, stopDetachedBrowserControlHold() {},
    cancelPendingPermissions() {}, finalizeTurn() {},
    dispatchSteerToHarness: async (_active: unknown, message: string, images: BrowserShellChatTurnSteerRequest['images']) => {
      deliveries.push({ message, images })
      return options.dispatch ? options.dispatch() : null
    },
    appendServiceEvent: (_active: unknown, _kind: string, payload: Record<string, unknown>) => {
      if (payload.presentation === 'steering') notices.push(payload)
    },
  })
  return { active, activeByTurnId, activeByRequestId, notices, deliveries,
    ready: () => instance.buildRuntimeExtensionSink(active, 'codex').readyForSteer(),
    cancel: () => instance.cancelActiveTurn(active),
    replace: () => instance.cancelActiveTurnForReplacement(active, 'replacement-request'),
    dispose: () => instance.disposeActiveTurn(active),
    run: () => instance.runAgentTurn(active, active.request, active.cwd),
    fail: () => instance.endTurn(active, { ok: false, reason: 'error' }),
    steer: (request: Partial<BrowserShellChatTurnSteerRequest> = {}) => instance.steerTurn({
      turnId: 'turn', requestId: 'request', message: 'Read these attachments', ...request,
    }),
  }
}
