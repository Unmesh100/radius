import { chatTurnSentryRecorder } from '@main/lib/observability/chat-turn-sentry'
import { app, BrowserWindow, type WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import {
  agentEventToCanonicalRadiusEvents,
  createCanonicalRadiusAgentEvent,
  type AgentEvent,
  type CanonicalRadiusAgentEvent,
  type RadiusAgentEventKind,
} from '@inspector/chat-core'
import {
  CHAT_AUTH_FALLBACK_EVENT,
  CHAT_CONVERSATION_TITLE_UPDATED_EVENT,
  chatConversationTurnStartedChannel,
  chatTurnEndChannel,
  chatTurnEventsChannel,
  type BrowserShellChatAuthFallbackPayload,
  type BrowserShellChatConversationTitleReplacePolicy,
  type BrowserShellChatConversationTitleSource,
  type BrowserShellChatConversationTitleUpdatedPayload,
  type BrowserShellChatTurnStartedPayload,
  type BrowserShellChatEndPayload,
  type BrowserShellChatTurnContinueRequest,
  type BrowserShellChatTurnContinueResponse,
  type BrowserShellChatTurnCancelRequest,
  type BrowserShellChatTurnEventsPayload,
  type BrowserShellChatTurnHydrateRequest,
  type BrowserShellChatTurnHydrateResponse,
  type BrowserShellChatTurnResumeRequest,
  type BrowserShellChatTurnResumeResponse,
  type BrowserShellChatTurnSubscribeRequest,
  type BrowserShellChatTurnSubscribeResponse,
  type BrowserShellChatTurnControlAttachRequest,
  type BrowserShellChatTurnControlAttachResponse,
  type BrowserShellChatTurnControlDetachRequest,
  type BrowserShellChatTurnActiveForConversationRequest,
  type BrowserShellChatTurnActiveForConversationResponse,
  type BrowserShellChatTurnStartRequest,
  type BrowserShellChatTurnStartResponse,
  type BrowserShellChatTurnSteerRequest,
  type BrowserShellChatTurnSteerResponse,
  type BrowserShellPermissionReplyPayload,
  type BrowserShellPlanReplyPayload,
  type BrowserShellQuestionResolvePayload,
  type BrowserShellPlanReplyResponse,
  type BrowserShellRuntimeProvider,
  PI_RUNTIME_PROVIDER_ID,
} from '@shared/chat/contracts'
import {
  buildStoppedChatStatusNoticePayload,
  getStoppedChatStatusEventId,
} from '@shared/chat/stopped-turn'
import { parseAsyncQuestionReplies } from '@shared/chat/async-question-replies'
import { parsePiRuntimeModelForDefaultProvider } from '@shared/pi/codex-models'
import { PI_DEFAULT_INFERENCE_PROVIDER_ID } from '@shared/pi/inference-providers'
import { CODEX_BRIDGE_DEFAULT_RUNTIME_MODEL_ID } from '@shared/codex/codex-bridge-runtime'
import { CLAUDE_CODE_DEFAULT_RUNTIME_MODEL_ID } from '@shared/claude-code/claude-code-runtime'
import { CURSOR_AGENT_DEFAULT_RUNTIME_MODEL_ID } from '@shared/cursor/cursor-agent-runtime'
import { resolveRuntimeCwd } from './chat-turn-cwd'
import {
  getProjectSettingsEnvironment,
  getProjectSettingsSnapshot,
} from '@main/features/project-settings/project-settings-service'
import { resolveSourceProjectPathForWorkspace } from '@main/features/worktrees/worktree-service'
import {
  blockedWorkspaceActivity,
  isPathWithinWorkspace,
} from '@main/features/worktrees/workspace-activity-guard'
import { cancelPermissionsForRequest } from '@main/lib/agent-runtime/permission-router'
import {
  BROWSER_HARNESS_CONTROL_LEASE_GRACE_MS,
  createBrowserHarnessControlLease,
  isAgentHarnessMode,
  isBrowserHarnessControlLeaseActive,
  deactivateBrowserHarnessControlLease,
  reactivateBrowserHarnessControlLease,
  refreshBrowserHarnessControlLease,
  releaseBrowserHarnessControlLease,
  shouldHoldBrowserControlOnHeartbeatTimeout,
} from '@main/features/browser-harness/rpc/browser-harness-control-lease'
import { agentTabsController } from '@main/features/browser-harness/agent-tabs/agent-tabs-controller'
import { resolveBrowserControlDetachOutcome } from '@main/lib/chat/browser-control-detach-policy'
import { ensureBrowserHarnessRpcStarted } from '@main/features/browser-harness/rpc/browser-harness-runtime'
import { radiusAutomationEnvironment } from '@main/features/automation/automation-server.ts'
import { decodeTabId, encodeTabId, encodeWindowId } from '@sandbox-technologies/radius-cli/protocol'
import {
  hideBrowserHarnessCursorForLease,
  registerBrowserHarnessCursorTurn,
  unregisterBrowserHarnessCursorTurn,
  updateBrowserHarnessCursorEvents,
} from '@main/features/browser-harness/cursor/browser-harness-cursor'
import { browserSessions } from '@main/features/browser-harness/session'
import {
  finishBrowserTraceForTurn,
  recordBrowserTraceEvents,
  type BrowserTraceTurnMeta,
} from '@main/features/browser-harness/consolidation'
import { isPrivateBrowsingProfileId } from '@main/features/private-browsing/private-browsing'
import { abortPiRun, runPiChat, steerPiRun } from '@main/lib/pi/pi-runner'
import {
  attachTabContextForTurn,
  type TurnTabContext,
} from '@main/lib/content-fetch/resolve-tab-attachments'
import {
  loadRadiusProductSkillRuntimeContext,
  resolveSkillMentionPaths,
  type RadiusProductSkillRuntimeContext,
} from '@main/lib/skills/skills-service.ts'
import {
  getAgentHarnessTranscriptCapabilitiesForProvider,
  getRuntimeManagedAgentExtensionForProvider,
  getRuntimeManagedAgentSecretValuesForTurn,
} from '@main/lib/agent-runtime/extensions/service.ts'
import { firstTurnPhaseTimer } from '@main/lib/agent-runtime/first-turn-timing.ts'
import { ensureAgentRuntimeReadyForProvider } from '@main/lib/agent-runtime/runtime-provisioner.ts'
import type { AgentHarnessTranscriptCapabilities } from '@main/lib/agent-runtime/extensions/plugin-types.ts'
import { debugHarnessRuntime, warnHarnessRuntime } from '@main/lib/agent-runtime/harness-debug-log.ts'
import type {
  RuntimeAgentCanonicalEventInput,
  RuntimeAgentConversationTitleUpdate,
  RuntimeAgentTurnSink,
  RuntimeManagedAgentExtension,
} from '@main/lib/agent-runtime/extensions/types.ts'
import { normalizeProviderImagesForPi } from './image-normalization'
import { prepareSteerFileAttachments } from './steer-file-attachments'
import { chatSteerFileAttachments } from '@shared/chat/steer-attachments'
import {
  checkTurnStall,
  createTurnStallState,
  endTurnStall,
  noteTurnActivity,
  noteTurnDiagnostic,
  type TurnStallContext,
  type TurnStallState,
} from '@main/lib/observability/agent-turn-stall-monitor'
import { reportTurnStallToSentry } from '@main/lib/observability/agent-turn-stall-sentry'
import {
  countNonSteerUserMessages,
  proposedActiveTurnIndex,
  resolveAssignedActiveTurnIndex,
  resolveReplaceActiveTurnIndex,
  stampTurnOnLatestUserMessage,
  stampedActiveTurnIndex,
} from './chat-turn-index-assignment.ts'
import { reportHarnessFailureToSentry } from '@main/lib/observability/agent-harness-failure-sentry'
import { selectHarnessFailureDetails } from '@shared/chat/harness-failure'
import { initializeTurnStallHostHealth } from '@main/lib/observability/agent-turn-stall-host-health'
import { chatTurnTelemetryRecorder } from '@main/lib/observability/chat-telemetry/chat-turn-recorder'
import type {
  RadiusAgentHostBrowserHarnessContext,
  RadiusAgentHostBrowserHarnessControlLease,
  RadiusAgentHostImage,
} from '@shared/agent-runtime/agent-host-contracts'
import {
  openChatTurnJournal,
  type ChatTurnJournal,
  type ChatTurnRecord,
  type ChatTurnStatus,
  type ChatTurnFileChangeRecord,
  type ChatTurnFileChangeSummary,
} from './chat-turn-journal'
import { readConversationJournalPage } from './chat-conversation-journal-read.ts'
import { eventForRenderers } from './live-event-payload'
import { interceptTurn, stopReplayedTurn } from '@main/lib/agent-runtime/extensions/turn-recording'
import { replayNormalizerFactory } from '@main/lib/agent-runtime/extensions/turn-replay-normalizers'
import {
  persistChatTurnCompletedHistory,
  persistChatTurnStartedHistory,
} from './chat-turn-history-sync'
import { getClaudeCodeSessionStore } from '../claude-code/session-map'
import { claudeSessionRuntime } from '../claude-code/session-runtime'
import {
  captureTurnWorktreeSnapshot,
  diffTurnWorktreeSnapshots,
  disposeTurnWorktreeSnapshot,
  type TurnWorktreeSnapshot,
} from './turn-worktree-snapshot'
import { buildPostTurnPlanResolutionEvent } from './plan-reply-persistence'
import { getCodexBridgeThreadStore } from '../codex/thread-map'
import { remoteProjectOf } from '@main/lib/remote-macs/remote-project.ts'
import { journalSafePermissionAnswers } from './permission-reply-persistence'
import {
  harnessProviderForRuntimeModel,
  PlanContinuationRuntimeGate,
} from './plan-continuation-runtime'
import { ChatTurnHydration } from './chat-turn-hydration'

const CHAT_SEND_DEBUG_ENABLED =
  process.env.RADIUS_CHAT_DEBUG === '1' ||
  process.env.RADIUS_CHAT_SEND_DEBUG === '1'

const HEARTBEAT_INTERVAL_MS = 15_000
const MAX_HARNESS_CONVERSATION_TITLE_LENGTH = 120

function requestHasUserInput(request: BrowserShellChatTurnStartRequest): boolean {
  return (request.request.messages ?? []).some((message) => {
    if (message.role !== 'user') return false
    const parts = Array.isArray(message.parts) ? message.parts : []
    return parts.some((part) => {
      if (!part || typeof part !== 'object') return false
      const typed = part as { type?: unknown; text?: unknown }
      if (typeof typed.text === 'string') return typed.text.trim().length > 0
      return typeof typed.type === 'string'
    })
  })
}

function latestUserTextFromRequest(request: BrowserShellChatTurnStartRequest): string {
  const messages = request.request.messages ?? []
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message?.role !== 'user') continue
    const text = (message.parts ?? [])
      .map((part) => {
        if (!part || typeof part !== 'object') return ''
        const typed = part as { type?: unknown; text?: unknown }
        if (typed.type !== 'text' || typeof typed.text !== 'string') return ''
        return typed.text
      })
      .join('\n')
      .trim()
    if (text) return text
  }
  return ''
}

function steerImagesFromRequest(
  request: BrowserShellChatTurnStartRequest,
): NonNullable<BrowserShellChatTurnSteerRequest['images']> | undefined {
  const requestWithAttachments = request.request as { attachments?: unknown; imageAttachments?: unknown }
  const attachments = Array.isArray(requestWithAttachments.imageAttachments)
    ? requestWithAttachments.imageAttachments
    : requestWithAttachments.attachments
  if (!Array.isArray(attachments)) return undefined
  const images = attachments.flatMap((attachment) => {
    if (!attachment || typeof attachment !== 'object') return []
    const typed = attachment as { attachmentKind?: unknown; dataUrl?: unknown; mimeType?: unknown }
    const dataUrl = typeof typed.dataUrl === 'string' ? typed.dataUrl : ''
    const declaredMimeType = typeof typed.mimeType === 'string' ? typed.mimeType : ''
    const match = /^data:([^;,]+);base64,(.*)$/s.exec(dataUrl)
    if (!match) return []
    const mimeType = declaredMimeType || match[1]
    if (
      (typeof typed.attachmentKind === 'string' && typed.attachmentKind !== 'image') ||
      !/^image\//i.test(mimeType)
    ) {
      return []
    }
    return [{
      type: 'image' as const,
      mimeType,
      data: match[2],
    }]
  })
  return images.length > 0 ? images : undefined
}

/**
 * Browser-run traces feed the offline skill consolidation pass. Private
 * browsing turns never record traces — knowledge learned there must not
 * persist into the profile's skills.
 */
function browserTraceMetaForTurn(active: { turnId: string; conversationId: string; request: BrowserShellChatTurnStartRequest }): BrowserTraceTurnMeta | null {
  const profileId = active.request.context.identity.profileId
  if (profileId && isPrivateBrowsingProfileId(profileId)) return null
  return {
    turnId: active.turnId,
    conversationId: active.conversationId,
    profileId,
  }
}

function logChatSendDebug(stage: string, detail: Record<string, unknown> = {}): void {
  if (!CHAT_SEND_DEBUG_ENABLED) return
  console.info('[browser-shell:chat-send-debug]', stage, detail)
}

function warnChatSendDebug(stage: string, detail: Record<string, unknown> = {}): void {
  console.warn('[browser-shell:chat-send-debug]', stage, detail)
}

function logChatTitleDebug(_stage: string, _detail: Record<string, unknown> = {}): void {
  // Intentionally disabled so conversation titles are not printed to main logs.
}

function sanitizeHarnessConversationTitle(title: string): string | null {
  const normalized = title.replace(/\s+/g, ' ').trim()
  if (!normalized) return null
  return normalized.length > MAX_HARNESS_CONVERSATION_TITLE_LENGTH
    ? normalized.slice(0, MAX_HARNESS_CONVERSATION_TITLE_LENGTH).trim()
    : normalized
}

function normalizeHarnessConversationTitleSource(
  source: RuntimeAgentConversationTitleUpdate['source'],
): BrowserShellChatConversationTitleSource {
  const normalized = typeof source === 'string' ? source.trim() : ''
  return normalized || 'harness-native'
}

function normalizeHarnessConversationTitleReplacePolicy(
  policy: RuntimeAgentConversationTitleUpdate['replacePolicy'],
): BrowserShellChatConversationTitleReplacePolicy {
  return policy === 'if-generic' || policy === 'always' || policy === 'if-not-user'
    ? policy
    : 'if-not-user'
}

function summarizeStartRequest(request: BrowserShellChatTurnStartRequest): Record<string, unknown> {
  return {
    requestId: request.requestId,
    conversationId: request.conversationId,
    sessionId: request.sessionId,
    scopeId: request.context.identity.scopeId,
    cwdPath: request.context.identity.cwdPath ?? null,
    projectPath: request.context.identity.projectPath ?? null,
    provider: request.context.runtime.provider,
    model: request.context.runtime.model,
    credentialSource: request.context.runtime.credentialSource ?? null,
    intelligenceLevel: request.context.runtime.intelligenceLevel,
    speed: request.context.runtime.speed,
    agentExecutionMode: request.context.runtime.agentExecutionMode,
    restartPolicy: request.request.restartPolicy ?? null,
    hasUserInput: requestHasUserInput(request),
    latestUserTextLength: latestUserTextFromRequest(request).length,
    imageAttachmentCount: steerImagesFromRequest(request)?.length ?? 0,
  }
}

function activeTurnIndexForRequest(request: BrowserShellChatTurnStartRequest): number | undefined {
  const activeTurnIndex = request.request.activeTurnIndex
  return typeof activeTurnIndex === 'number' && Number.isFinite(activeTurnIndex)
    ? Math.max(0, Math.floor(activeTurnIndex))
    : undefined
}

function browserHarnessContextForTurn(
  request: BrowserShellChatTurnStartRequest,
  controlLease: RadiusAgentHostBrowserHarnessControlLease,
): RadiusAgentHostBrowserHarnessContext {
  const chatRequest = request.request
  return {
    identity: request.context.identity,
    currentBrowserTab: chatRequest.currentBrowserTab ?? request.context.currentBrowserTab,
    openBrowserTabs: chatRequest.openBrowserTabs?.length
      ? chatRequest.openBrowserTabs
      : request.context.openBrowserTabs,
    browserUrl: chatRequest.browserUrl ?? request.context.browserUrl,
    controlLease,
  }
}

interface ActiveTurn {
  requestId: string
  conversationId: string
  turnId: string
  runId: string
  modelId: string
  source: BrowserShellRuntimeProvider
  startedAt: number
  /**
   * The webContents that originated the turn (drives the browser-harness cursor
   * lease). Absent for agent-initiated turns, which have no renderer originator.
   */
  webContents?: WebContents
  /** The page content attached to this turn, once it has been read. */
  tabContext?: TurnTabContext
  /**
   * Every webContents currently observing this turn's event stream — the
   * originator plus any host that later subscribes on behalf of a surface
   * (e.g. a popout window, or a reloaded surface). Events/end/auth fan out to
   * all of them; main remains the source of truth via the journal.
   *
   * Reference-counted by webContents: one host renderer can hold several
   * logical subscriptions to the same turn (split view of one conversation, the
   * originator host whose own surface also subscribes, a StrictMode re-mount).
   * We must not drop a host from the fan-out until its LAST subscription is
   * released, so we count subscriptions per webContents.
   */
  subscribers: Map<WebContents, number>
  /** Exact event-observer subscriptions, separate from browser-control authority. */
  observerAttachments: Map<string, {
    webContents: WebContents
    onDestroyed: () => void
  }>
  /** Exact visible-surface attachments authorized to keep browser control live. */
  controlAttachments: Map<string, {
    webContents: WebContents
    surfaceId: string
    state: 'active' | 'stale'
    onDestroyed: () => void
  }>
  /**
   * Payloads (event batches + end) actually received by a live webContents.
   * Still zero at turn end means the turn ran headless — every subscriber was
   * gone (tab switch unmounted the surface, window closed) and nothing this
   * turn produced was ever rendered live. The journal still has the events,
   * but if hydration doesn't replay them the user sees their message with no
   * response — so sendEnd warns on this signature.
   */
  deliveredPayloadCount: number
  nextSeq: number
  emittedTerminalEventKinds: Set<ActiveTurnTerminalEventKind>
  cwd: string
  request: BrowserShellChatTurnStartRequest
  phase: ActiveTurnPhase
  steerReadiness?: ReturnType<typeof createSteerReadiness>
  controlLease: RadiusAgentHostBrowserHarnessControlLease
  controlLeaseExpiry: NodeJS.Timeout | null
  /**
   * Main-side lease refresher while every visible surface is detached but the
   * originating host window is alive (user closed the side chat mid-turn).
   * Null whenever a surface holds control or the lease is stale.
   */
  controlDetachedHold: NodeJS.Timeout | null
  pendingPermissions: Map<string, PendingPermission>
  worktreeBaselinePromise: Promise<TurnWorktreeSnapshot | null>
  heartbeat: NodeJS.Timeout
  /** Silence tracking: reports a turn with no events for the stall threshold to Sentry. */
  stall: TurnStallState
}

interface PendingPermission {
  toolId?: string
  toolName?: string
  tool?: unknown
  request?: unknown
}

function turnStallContext(active: ActiveTurn): TurnStallContext {
  return {
    requestId: active.requestId,
    turnId: active.turnId,
    runId: active.runId,
    conversationId: active.conversationId,
    provider: active.source,
    model: active.modelId,
    runtimePhase: active.phase,
    pendingPermissionCount: active.pendingPermissions.size,
    subscriberCount: [...active.subscribers.keys()].filter(contents => !contents.isDestroyed()).length,
    hostDestroyed: active.webContents?.isDestroyed(),
    browserControlActive: isBrowserHarnessControlLeaseActive(active.controlLease),
  }
}

function trackPendingPermissionEvent(active: ActiveTurn, event: CanonicalRadiusAgentEvent): void {
  const permissionIdValue = event.payload.permissionId
  const permissionId = typeof permissionIdValue === 'string' ? permissionIdValue : event.eventId
  if (event.kind === 'permission.requested') {
    const toolIdValue = event.payload.toolId
    active.pendingPermissions.set(permissionId, {
      toolId: typeof toolIdValue === 'string' ? toolIdValue : undefined,
      toolName: typeof event.payload.toolName === 'string' ? event.payload.toolName : undefined,
      tool: event.payload.tool,
      request: event.payload.request,
    })
    return
  }
  if (
    event.kind === 'permission.resolved'
    || event.kind === 'permission.expired'
    || event.kind === 'permission.cancelled'
  ) {
    active.pendingPermissions.delete(permissionId)
  }
}

function turnStatusFromEnd(payload: BrowserShellChatEndPayload): Exclude<ChatTurnStatus, 'running'> {
  if (payload.ok) return 'completed'
  if (payload.reason === 'aborted') return 'cancelled'
  return 'failed'
}

type ActiveTurnPhase = 'starting' | 'launching' | 'running' | 'canceling' | 'ended'
type ActiveTurnTerminalEventKind = Extract<RadiusAgentEventKind, 'turn.completed' | 'turn.error'>

function createSteerReadiness() {
  let resolve!: () => void
  const promise = new Promise<void>((accept) => { resolve = accept })
  return { promise, resolve }
}

function isTurnSteerable(active: { phase: ActiveTurnPhase }): boolean {
  return active.phase === 'running'
}

function isTerminalTurnEventKind(kind: RadiusAgentEventKind): kind is ActiveTurnTerminalEventKind {
  return kind === 'turn.completed' || kind === 'turn.error'
}

function remoteHostForTurn(source: BrowserShellRuntimeProvider, id: string, cwd: string): string | undefined {
  if (source === 'claude-code') return getClaudeCodeSessionStore().getTurnRemoteHost(id, cwd)
  if (source !== 'codex-bridge') return undefined
  const store = getCodexBridgeThreadStore()
  return store.getLocation(id)?.host ?? (store.getCodexThreadId(id) ? undefined : remoteProjectOf(cwd)?.host)
}

function eventUsesProjectWorktree(kind: RadiusAgentEventKind): boolean {
  return kind === 'file.patch.updated'
    || kind === 'tool.started'
    || kind === 'tool.output.delta'
    || kind === 'tool.completed'
}

/**
 * The harness provider that owns a runtime model id, or undefined for a plain Pi
 * model. The model id is authoritative: it is minted by the model catalog and
 * cannot disagree with itself, whereas `runtime.provider` is a separate piece of
 * state that a renderer surface can leave stale (see the newtab/chat "two sources
 * of truth" bug). When the two disagree we trust the model.
 */
function harnessProviderForModel(model?: string | null): BrowserShellRuntimeProvider | undefined {
  return harnessProviderForRuntimeModel(model)
}

/** Pi is first-party (not a harness extension), so its transcript mode is declared here. */
const PI_TRANSCRIPT_CAPABILITIES: AgentHarnessTranscriptCapabilities = { interleavedTools: 'all' }

/**
 * Transcript presentation capabilities stamped onto `turn.started` so the
 * journal replays each turn with the grouping mode it ran under. Unknown
 * providers get undefined; the transcript falls back to its legacy source map.
 */
function transcriptCapabilitiesForSource(source: string): AgentHarnessTranscriptCapabilities | undefined {
  if (source === PI_RUNTIME_PROVIDER_ID) return PI_TRANSCRIPT_CAPABILITIES
  return getAgentHarnessTranscriptCapabilitiesForProvider(source as BrowserShellRuntimeProvider)
}

function activeTurnSourceForRequest(request: BrowserShellChatTurnStartRequest): BrowserShellRuntimeProvider | null {
  const declaredProvider = request.context.runtime.provider
  const model = request.context.runtime.model?.trim() || request.request.model?.trim()
  // Backstop: reconcile the declared provider against the selected model so a
  // stale/mismatched provider can never route a turn to the wrong harness.
  const modelProvider = harnessProviderForModel(model)
  const provider = modelProvider && modelProvider !== declaredProvider ? modelProvider : declaredProvider
  if (provider === PI_RUNTIME_PROVIDER_ID) {
    debugHarnessRuntime('chat-turn-service:resolve-source', {
      requestId: request.requestId,
      conversationId: request.conversationId,
      provider,
      declaredProvider,
      model: request.context.runtime.model,
      source: provider,
      extensionFound: false,
    })
    return provider
  }
  const extension = getRuntimeManagedAgentExtensionForProvider(provider)
  debugHarnessRuntime('chat-turn-service:resolve-source', {
    requestId: request.requestId,
    conversationId: request.conversationId,
    provider,
    declaredProvider,
    model: request.context.runtime.model,
    source: extension ? provider : null,
    extensionFound: Boolean(extension),
    extensionId: extension?.id ?? null,
  })
  return extension ? provider : null
}

function runIdPrefixForSource(source: BrowserShellRuntimeProvider): string {
  if (source === 'codex-bridge') return 'codex-run'
  if (source === 'claude-code') return 'claude-run'
  if (source === 'cursor') return 'cursor-run'
  if (source === PI_RUNTIME_PROVIDER_ID) return 'pi-run'
  return `${source.replace(/[^a-z0-9-]+/gi, '-').replace(/^-+|-+$/g, '') || 'runtime'}-run`
}

function modelIdForRequest(request: BrowserShellChatTurnStartRequest, source: BrowserShellRuntimeProvider): string {
  if (source === 'codex-bridge') {
    return request.context.runtime.model?.trim() || request.request.model?.trim() || CODEX_BRIDGE_DEFAULT_RUNTIME_MODEL_ID
  }
  if (source === 'claude-code') {
    return request.context.runtime.model?.trim() || request.request.model?.trim() || CLAUDE_CODE_DEFAULT_RUNTIME_MODEL_ID
  }
  if (source === 'cursor') {
    return request.context.runtime.model?.trim() || request.request.model?.trim() || CURSOR_AGENT_DEFAULT_RUNTIME_MODEL_ID
  }
  if (source !== PI_RUNTIME_PROVIDER_ID) {
    return request.context.runtime.model?.trim() || request.request.model?.trim() || source
  }
  const selectedModel = parsePiRuntimeModelForDefaultProvider(
    request.context.runtime.model?.trim() || request.request.model?.trim(),
    PI_DEFAULT_INFERENCE_PROVIDER_ID,
  )
  return selectedModel.runtimeModelId
}

function abortActiveRuntimeRun(active: ActiveTurn): void {
  // A turn this process is replaying from a recording (turn-recording.ts) has
  // no harness run to abort: stop the replay, which ends the turn as aborted.
  if (stopReplayedTurn(active.requestId)) return
  const extension = getRuntimeManagedAgentExtensionForProvider(active.source)
  if (extension) {
    void extension.turn.abort({ requestId: active.requestId })
    return
  }
  if (active.source !== PI_RUNTIME_PROVIDER_ID) return
  abortPiRun(active.requestId)
}

export interface ChatConversationJournalPage {
  /** The turn still running in this conversation, if any. */
  activeTurnId: string | null
  events: CanonicalRadiusAgentEvent[]
  /** Permission prompts the agent is waiting on right now. */
  pendingPermissions: Array<{ permissionId: string; requestId: string; toolName?: string; turnId: string }>
  /** True when more events exist past `limit`: read again from the last cursor. */
  truncated: boolean
  turns: ChatTurnRecord[]
}

export class ChatTurnService {
  private readonly activeByRequestId = new Map<string, ActiveTurn>()
  private readonly activeByTurnId = new Map<string, ActiveTurn>()
  private readonly steerAttempts = new WeakMap<ActiveTurn, Map<string, Promise<BrowserShellChatTurnSteerResponse>>>()
  private readonly planContinuationRuntimeGate = new PlanContinuationRuntimeGate()
  /**
   * Highest activeTurnIndex minted for agent-initiated turns per conversation.
   * Deliberately process-lifetime (one small entry per conversation that ever
   * had an agent turn): dropping an entry while its conversation lives could
   * reissue an index and confuse replace-boundary pruning.
   */
  private readonly agentTurnIndexByConversation = new Map<string, number>()
  private readonly journal: ChatTurnJournal
  private readonly hydration: ChatTurnHydration

  constructor(journal: ChatTurnJournal = openChatTurnJournal()) {
    this.journal = journal
    this.hydration = new ChatTurnHydration(journal, id => this.activeByTurnId.has(id))
    initializeTurnStallHostHealth()
  }

  async startTurn(
    request: BrowserShellChatTurnStartRequest,
    webContents: WebContents,
  ): Promise<BrowserShellChatTurnStartResponse> {
    const consumedPlanContinuation = this.planContinuationRuntimeGate.consume(request)
    if (consumedPlanContinuation.continuation) {
      const continuedRequest = consumedPlanContinuation.request
      if (continuedRequest !== request) {
        logChatSendDebug('chat-turn-service:plan-continuation-runtime-applied', {
          requestId: request.requestId,
          conversationId: request.conversationId,
          provider: consumedPlanContinuation.continuation.provider,
          previousChatMode: request.context.runtime.chatMode ?? 'agent',
          nextChatMode: consumedPlanContinuation.continuation.chatMode,
        })
        request = continuedRequest
      }
    }
    logChatSendDebug('chat-turn-service:start-turn-received', summarizeStartRequest(request))
    const cwd = resolveRuntimeCwd(request)
    if (blockedWorkspaceActivity(cwd)) {
      return {
        ok: false,
        requestId: request.requestId,
        error: 'This workspace is being deleted and cannot start new activity.',
      }
    }
    const source = activeTurnSourceForRequest(request)
    if (!source) {
      const provider = request.context.runtime.provider
      warnChatSendDebug('chat-turn-service:start-turn-unsupported-runtime', {
        requestId: request.requestId,
        conversationId: request.conversationId,
        provider,
        model: request.context.runtime.model,
      })
      warnHarnessRuntime('chat-turn-service:start-turn-unsupported-runtime', {
        requestId: request.requestId,
        conversationId: request.conversationId,
        provider,
        model: request.context.runtime.model,
      })
      return {
        ok: false,
        requestId: request.requestId,
        error: `unsupported-runtime: Harness unavailable for provider "${provider}".`,
      }
    }
    const modelId = modelIdForRequest(request, source)
    if (source === 'claude-code') {
      // A newer host request supersedes an in-flight retry even before its
      // runtime is attached (for example, while the surface is subscribing).
      claudeSessionRuntime.recordConversationActivity(request.conversationId)
    }
    if (source === 'claude-code' && request.request.restartPolicy === 'replace-active') {
      try {
        await claudeSessionRuntime.run(value => value.prepareRefusalRetry(request))
      } catch (error) {
        return { ok: false, requestId: request.requestId, error: error instanceof Error ? error.message : String(error) }
      }
    }
    const existingActive = this.findActiveTurnForRequest(request, cwd, source, modelId)
    if (existingActive) {
      if (request.request.restartPolicy === 'replace-active') {
        this.cancelActiveTurnForReplacement(existingActive, request.requestId)
      } else {
        logChatSendDebug('chat-turn-service:start-turn-existing-active', {
          requestId: request.requestId,
          existingRequestId: existingActive.requestId,
          turnId: existingActive.turnId,
          phase: existingActive.phase,
          cwd,
          existingSource: existingActive.source,
          existingModelId: existingActive.modelId,
          requestedSource: source,
          requestedModelId: modelId,
          requestedProvider: request.context.runtime.provider,
          requestedModel: request.context.runtime.model,
        })
        const steerResponse = await this.steerActiveTurnFromStartRequest(existingActive, request)
        if (steerResponse.ok || this.activeByTurnId.has(existingActive.turnId)) {
          return steerResponse
        }
        // The existing turn ended while the steer was in flight and the
        // harness refused it (queue-less harnesses like Codex app-server
        // reject turn/steer after turn completion). Fall through and start a
        // fresh turn so the message is delivered instead of dropped.
        logChatSendDebug('chat-turn-service:start-turn-steer-fallback', {
          requestId: request.requestId,
          endedTurnId: existingActive.turnId,
          error: steerResponse.error ?? null,
        })
      }
    }

    const turnId = `turn-${randomUUID()}`
    const runId = `${runIdPrefixForSource(source)}-${randomUUID()}`
    const now = Date.now()
    const controlLease = createBrowserHarnessControlLease({
      requestId: request.requestId,
      turnId,
      now,
      provider: source,
    })
    // Main is the authority for the turn index. The renderer proposes the next
    // ordinal from its own user-message count, which cannot see agent-initiated
    // turns (background follow-ups) that took indexes in this conversation.
    const replaceActive = request.request.restartPolicy === 'replace-active'
    const proposedTurnIndex = proposedActiveTurnIndex(request) ?? activeTurnIndexForRequest(request) ?? 0
    const requestedTurnIndex = replaceActive
      ? resolveReplaceActiveTurnIndex({
        stamped: stampedActiveTurnIndex(request),
        requested: proposedTurnIndex,
        latestUserTurnIndex: this.journal.maxUserActiveTurnIndex(request.conversationId),
        userMessageCount: countNonSteerUserMessages(request),
        userTurnCount: this.journal.countUserTurnIndexes(request.conversationId),
      })
      : proposedTurnIndex
    const activeTurnIndex = resolveAssignedActiveTurnIndex({
      requested: requestedTurnIndex,
      maxExisting: Math.max(
        this.journal.maxActiveTurnIndex(request.conversationId) ?? -1,
        this.agentTurnIndexByConversation.get(request.conversationId) ?? -1,
      ),
      replaceActive,
    })
    if (activeTurnIndex !== requestedTurnIndex) {
      logChatSendDebug('chat-turn-service:active-turn-index-reassigned', {
        requestId: request.requestId,
        conversationId: request.conversationId,
        requestedTurnIndex,
        activeTurnIndex,
      })
    }
    request = stampTurnOnLatestUserMessage(request, turnId, activeTurnIndex)
    const remoteHost = remoteHostForTurn(source, request.conversationId, cwd)
    const active: ActiveTurn = {
      requestId: request.requestId,
      conversationId: request.conversationId,
      turnId,
      runId,
      modelId,
      source,
      startedAt: now,
      webContents,
      subscribers: new Map([[webContents, 1]]),
      observerAttachments: new Map(),
      controlAttachments: new Map(),
      deliveredPayloadCount: 0,
      nextSeq: 1,
      emittedTerminalEventKinds: new Set(),
      cwd,
      request,
      phase: 'starting',
      ...(source === 'codex-bridge' ? { steerReadiness: createSteerReadiness() } : {}),
      controlLease,
      controlLeaseExpiry: null,
      controlDetachedHold: null,
      pendingPermissions: new Map(),
      worktreeBaselinePromise: remoteHost ? Promise.resolve(null) : captureTurnWorktreeSnapshot(cwd).catch((error) => {
        warnChatSendDebug('chat-turn-service:worktree-baseline-failed', {
          requestId: request.requestId,
          turnId,
          projectPath: cwd,
          message: error instanceof Error ? error.message : String(error),
        })
        return null
      }),
      heartbeat: setInterval(() => {
        this.appendServiceEvent(active, 'turn.heartbeat', { message: 'The inference provider is still working.' })
        checkTurnStall(active.stall, turnStallContext(active), reportTurnStallToSentry)
      }, HEARTBEAT_INTERVAL_MS),
      stall: createTurnStallState(),
    }
    active.heartbeat.unref()

    this.journal.createTurn({
      remoteHost,
      id: turnId,
      conversationId: request.conversationId,
      requestId: request.requestId,
      status: 'running',
      model: modelId,
      activeTurnIndex,
      ...(request.request.restartPolicy === 'replace-active'
        ? { replaceFromTurnIndex: activeTurnIndex }
        : {}),
      createdAt: now,
    })
    void persistChatTurnStartedHistory(request).catch((error) => {
      console.warn('[chat-turn-service] failed to persist started chat history:', error instanceof Error ? error.message : String(error))
    })
    this.activeByRequestId.set(request.requestId, active)
    this.activeByTurnId.set(turnId, active)
    this.beginTurnTelemetry(active, 'user')
    logChatSendDebug('chat-turn-service:start-turn-created', {
      requestId: request.requestId,
      turnId,
      runId,
      conversationId: request.conversationId,
      cwd,
      modelId,
      source,
      requestedProvider: request.context.runtime.provider,
      requestedModel: request.context.runtime.model,
      webContentsId: webContents.id,
    })
    this.activateBrowserControl(active, webContents)

    const transcript = transcriptCapabilitiesForSource(source)
    const initial = this.appendServiceEvent(active, 'turn.started', {
      requestId: request.requestId,
      model: modelId,
      provider: source,
      ...(transcript ? { transcript } : {}),
    })

    return {
      ok: true,
      requestId: request.requestId,
      turnId,
      activeTurnIndex,
      events: initial,
    }
  }

  /**
   * Mint a turn with no renderer originator — used when a harness's background
   * task (backgrounded command, subagent, monitor) finishes after its spawning
   * turn ended and the follow-up needs a visible home in the conversation. The
   * caller drives the returned sink (events + end); the turn persists,
   * broadcasts, steers, and cancels like any runtime-extension turn. Returns
   * null when the base request is unusable.
   */
  startAgentInitiatedTurn(args: {
    conversationId: string
    source: BrowserShellRuntimeProvider
    modelId: string
    /** The conversation's last renderer start request, cloned minus user input. */
    baseRequest: BrowserShellChatTurnStartRequest
    reason: 'task-notification' | 'auto-continuation'
  }): {
    requestId: string
    turnId: string
    runId: string
    controlLease: RadiusAgentHostBrowserHarnessControlLease
    sink: RuntimeAgentTurnSink
  } | null {
    const base = args.baseRequest
    if (!base || base.conversationId !== args.conversationId) return null

    const requestId = `agent-init-${randomUUID()}`
    const turnId = `turn-${randomUUID()}`
    const runId = `${runIdPrefixForSource(args.source)}-${randomUUID()}`
    const now = Date.now()
    const cwd = resolveRuntimeCwd(base)
    if (blockedWorkspaceActivity(cwd)) return null
    // Slot the turn after the base turn, and after any agent turn already
    // minted from the same base, so replace-boundary pruning stays correct.
    const baseIndex = activeTurnIndexForRequest(base) ?? 0
    const lastIssued = this.agentTurnIndexByConversation.get(args.conversationId) ?? 0
    const activeTurnIndex = Math.max(
      baseIndex,
      lastIssued,
      this.journal.maxActiveTurnIndex(args.conversationId) ?? 0,
    ) + 1
    this.agentTurnIndexByConversation.set(args.conversationId, activeTurnIndex)
    // Empty messages: started-history sync no-ops.
    const request: BrowserShellChatTurnStartRequest = {
      ...base,
      requestId,
      request: { ...base.request, messages: [], activeTurnIndex },
    }
    const controlLease = createBrowserHarnessControlLease({ requestId, turnId, now, provider: args.source })
    const remoteHost = remoteHostForTurn(args.source, args.conversationId, cwd)
    const active: ActiveTurn = {
      requestId,
      conversationId: args.conversationId,
      turnId,
      runId,
      modelId: args.modelId,
      source: args.source,
      startedAt: now,
      subscribers: new Map(),
      observerAttachments: new Map(),
      controlAttachments: new Map(),
      deliveredPayloadCount: 0,
      nextSeq: 1,
      emittedTerminalEventKinds: new Set(),
      cwd,
      request,
      phase: 'running',
      controlLease,
      controlLeaseExpiry: null,
      controlDetachedHold: null,
      pendingPermissions: new Map(),
      worktreeBaselinePromise: remoteHost ? Promise.resolve(null) : captureTurnWorktreeSnapshot(cwd).catch(() => null),
      heartbeat: setInterval(() => {
        this.appendServiceEvent(active, 'turn.heartbeat', { message: 'The inference provider is still working.' })
        checkTurnStall(active.stall, turnStallContext(active), reportTurnStallToSentry)
      }, HEARTBEAT_INTERVAL_MS),
      stall: createTurnStallState(),
    }
    active.heartbeat.unref()

    this.journal.createTurn({
      remoteHost,
      id: turnId,
      conversationId: args.conversationId,
      requestId,
      status: 'running',
      model: args.modelId,
      activeTurnIndex,
      createdAt: now,
    })
    this.activeByRequestId.set(requestId, active)
    this.activeByTurnId.set(turnId, active)
    // No chat surface attaches to a background wake-up while the chat is not
    // on screen, so nothing would heartbeat the lease and every browser tool
    // call would fail with "requires an active visible chat connection" after
    // the 20 s grace period. Hold the lease like a detached surface instead:
    // a surface that later attaches takes over, and user takeover still wins.
    this.holdBrowserControlWhileDetached(active, 'agent-initiated')
    this.beginTurnTelemetry(active, 'agent')
    logChatSendDebug('chat-turn-service:agent-initiated-turn-created', {
      requestId,
      turnId,
      runId,
      conversationId: args.conversationId,
      source: args.source,
      modelId: args.modelId,
      reason: args.reason,
      activeTurnIndex,
    })

    const transcript = transcriptCapabilitiesForSource(args.source)
    this.appendServiceEvent(active, 'turn.started', {
      requestId,
      model: args.modelId,
      provider: args.source,
      origin: 'agent',
      reason: args.reason,
      parentTurnIndex: baseIndex,
      ...(transcript ? { transcript } : {}),
    })
    this.broadcastConversationTurnStarted(active, args.reason, activeTurnIndex)

    return { requestId, turnId, runId, controlLease, sink: this.buildRuntimeExtensionSink(active, args.source) }
  }

  /** Tell every window a turn it didn't start now exists in this conversation. */
  private broadcastConversationTurnStarted(
    active: ActiveTurn,
    reason: 'task-notification' | 'auto-continuation',
    activeTurnIndex: number,
  ): void {
    const payload: BrowserShellChatTurnStartedPayload = {
      conversationId: active.conversationId,
      sessionId: active.request.sessionId,
      turnId: active.turnId,
      requestId: active.requestId,
      activeTurnIndex,
      source: active.source,
      reason,
    }
    const channel = chatConversationTurnStartedChannel(active.conversationId)
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.webContents.isDestroyed()) {
        window.webContents.send(channel, payload)
      }
    }
  }

  private broadcastConversationTitleUpdated(
    active: ActiveTurn,
    update: RuntimeAgentConversationTitleUpdate,
    harnessId: string,
  ): void {
    const title = sanitizeHarnessConversationTitle(update.title)
    if (!title) {
      logChatTitleDebug('main:title-update-dropped-empty', {
        requestId: active.requestId,
        turnId: active.turnId,
        runId: active.runId,
        conversationId: active.conversationId,
        provider: active.source,
        harnessId,
        rawTitleType: typeof update.title,
      })
      return
    }
    const payload: BrowserShellChatConversationTitleUpdatedPayload = {
      conversationId: active.conversationId,
      title,
      source: normalizeHarnessConversationTitleSource(update.source),
      replacePolicy: normalizeHarnessConversationTitleReplacePolicy(update.replacePolicy),
      provider: active.source,
      harnessId,
      requestId: active.requestId,
    }
    logChatTitleDebug('main:title-broadcast-start', {
      requestId: active.requestId,
      turnId: active.turnId,
      runId: active.runId,
      conversationId: active.conversationId,
      provider: active.source,
      harnessId,
      source: payload.source,
      replacePolicy: payload.replacePolicy,
      titleLength: title.length,
      titlePreview: title.slice(0, 80),
      windowCount: BrowserWindow.getAllWindows().length,
    })
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.webContents.isDestroyed()) {
        window.webContents.send(CHAT_CONVERSATION_TITLE_UPDATED_EVENT, payload)
      }
    }
    logChatSendDebug('chat-turn-service:broadcast-conversation-title-updated', {
      requestId: active.requestId,
      turnId: active.turnId,
      runId: active.runId,
      provider: active.source,
      harnessId,
      source: payload.source,
      replacePolicy: payload.replacePolicy,
      titleLength: title.length,
    })
  }

  continueTurn(request: BrowserShellChatTurnContinueRequest): BrowserShellChatTurnContinueResponse {
    logChatSendDebug('chat-turn-service:continue-turn-received', {
      turnId: request.turnId,
	    })
	    const active = this.activeByTurnId.get(request.turnId)
	    if (!active) {
	      warnChatSendDebug('chat-turn-service:continue-turn-unknown', {
	        turnId: request.turnId,
	      })
	      return { ok: false, error: 'Unknown chat turn.' }
	    }
	    if (active.phase === 'launching' || active.phase === 'running') {
	      logChatSendDebug('chat-turn-service:continue-turn-already-started', {
	        requestId: active.requestId,
	        turnId: active.turnId,
	        phase: active.phase,
	      })
	      return { ok: true }
	    }
    if (active.phase !== 'starting') {
      warnChatSendDebug('chat-turn-service:continue-turn-not-starting', {
        requestId: active.requestId,
        turnId: active.turnId,
        phase: active.phase,
      })
      return { ok: false, error: 'Chat turn is no longer accepting work.' }
    }
    if (blockedWorkspaceActivity(active.cwd)) {
      this.cancelActiveTurn(active)
      return { ok: false, error: 'This workspace is being deleted and cannot start new activity.' }
    }
    this.refreshBrowserControl(active)
    active.phase = 'launching'

    logChatSendDebug('chat-turn-service:continue-turn-scheduling-run', {
      requestId: active.requestId,
      turnId: active.turnId,
      runId: active.runId,
      cwd: active.cwd,
      modelId: active.modelId,
    })
    setImmediate(() => {
      if (blockedWorkspaceActivity(active.cwd)) {
        this.cancelActiveTurn(active)
        return
      }
      if (active.phase === 'canceling') {
        this.endTurn(active, { ok: false, reason: 'aborted' })
        return
      }
      if (active.phase === 'ended') return
      active.phase = 'running'
      void this.runAgentTurn(active, active.request, active.cwd).catch((error) => {
        warnChatSendDebug('chat-turn-service:run-agent-turn-rejected', {
          requestId: active.requestId,
          turnId: active.turnId,
          runId: active.runId,
          source: active.source,
          message: error instanceof Error ? error.message : String(error),
        })
        this.endTurn(active, {
          ok: false,
          reason: 'error',
          message: error instanceof Error ? error.message : String(error),
        })
      })
    })
    return { ok: true }
  }

  resumeTurn(
    request: BrowserShellChatTurnResumeRequest,
    webContents?: WebContents,
  ): BrowserShellChatTurnResumeResponse {
    if (request.conversationId && !this.turnBelongsToConversation(request.turnId, request.conversationId)) {
      warnChatSendDebug('chat-turn-service:resume-turn-forbidden', {
        turnId: request.turnId,
        conversationId: request.conversationId,
      })
      return { ok: false, events: [], error: 'Turn does not belong to this conversation.' }
    }
    const active = this.activeByTurnId.get(request.turnId)
    if (active) this.refreshBrowserControl(active, webContents)
    const response: BrowserShellChatTurnResumeResponse = {
      ok: true,
      events: this.journal.getEventsAfter(request.turnId, request.afterSeq),
      end: this.journal.getEndPayload(request.turnId),
    }
    if (response.events.length > 0 || response.end || !active) {
      logChatSendDebug('chat-turn-service:resume-turn', {
        turnId: request.turnId,
        afterSeq: request.afterSeq,
        active: Boolean(active),
        eventCount: response.events.length,
        hasEnd: Boolean(response.end),
      })
    }
    return response
  }

  hydrateConversation(request: BrowserShellChatTurnHydrateRequest): Promise<BrowserShellChatTurnHydrateResponse> {
    return this.hydration.hydrateConversation(request)
  }

  listConversationTurns(conversationId: string) {
    return this.journal.listConversationTurns(conversationId)
  }

  getFileChangesForTurn(turnId: string, projectPath?: string | null): ChatTurnFileChangeRecord[] {
    return this.journal.getFileChangesForTurn(turnId, projectPath)
  }

  getFileChangeSummariesForTurn(turnId: string, projectPath?: string | null): ChatTurnFileChangeSummary[] {
    return this.journal.getFileChangeSummariesForTurn(turnId, projectPath)
  }

  getConversationIdForTurn(turnId: string): string | null {
    const normalizedTurnId = turnId.trim()
    if (!normalizedTurnId) return null
    return this.activeByTurnId.get(normalizedTurnId)?.conversationId
      ?? this.journal.getTurnConversationId(normalizedTurnId)
  }

  /** Resolve a stored image blob reference back to displayable bytes. */
  readChatBlob(refId: string): { mimeType: string; base64: string } | null {
    if (typeof refId !== 'string' || refId.length === 0) return null
    return this.journal.readBlob(refId)
  }

  cancelTurn(request: BrowserShellChatTurnCancelRequest): void {
    logChatSendDebug('chat-turn-service:cancel-turn-received', {
      turnId: request.turnId ?? null,
      requestId: request.requestId ?? null,
    })
    const active = request.turnId
      ? this.activeByTurnId.get(request.turnId)
      : request.requestId
        ? this.activeByRequestId.get(request.requestId)
        : undefined
    if (!active) {
      warnChatSendDebug('chat-turn-service:cancel-turn-missing-active', {
        turnId: request.turnId ?? null,
        requestId: request.requestId ?? null,
      })
      return
    }
    this.cancelActiveTurn(active)
  }

  /**
   * Cancel every running turn in a conversation, regardless of who minted it.
   * The composer's stop only knows the chat, and the live turn may be an
   * agent-initiated one the renderer never started (or may have been replaced
   * since the button was pressed) — user intent is "stop this conversation".
   */
  cancelConversation(conversationId: string): void {
    if (typeof conversationId !== 'string' || !conversationId) return
    const targets = [...this.activeByRequestId.values()].filter(
      (active) => active.conversationId === conversationId,
    )
    logChatSendDebug('chat-turn-service:cancel-conversation-received', {
      conversationId,
      activeTurns: targets.length,
    })
    for (const active of targets) {
      this.cancelActiveTurn(active)
    }
  }

  hasActiveProject(projectPath: string): boolean {
    return [...this.activeByRequestId.values()].some(
      (active) => isPathWithinWorkspace(active.cwd, projectPath),
    )
  }

  async stopProject(
    projectPath: string,
    timeoutMs = 4_500,
  ): Promise<{ stoppedCount: number; remainingCount: number }> {
    const targets = [...this.activeByRequestId.values()].filter(
      (active) => isPathWithinWorkspace(active.cwd, projectPath),
    )
    for (const active of targets) this.cancelActiveTurn(active)

    const deadline = Date.now() + timeoutMs
    while (
      Date.now() < deadline &&
      targets.some((active) => this.activeByTurnId.has(active.turnId))
    ) {
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    const remainingCount = targets.filter((active) => this.activeByTurnId.has(active.turnId)).length
    return { stoppedCount: targets.length - remainingCount, remainingCount }
  }

  private cancelActiveTurn(active: ActiveTurn): void {
    if (active.phase === 'canceling' || active.phase === 'ended') return
    const shouldEndWithoutRuntime = active.phase === 'starting' || active.phase === 'launching'
    active.phase = 'canceling'
    active.steerReadiness?.resolve()
    this.cancelPendingPermissions(active)
    hideBrowserHarnessCursorForLease(active.controlLease)
    cancelPermissionsForRequest(active.requestId)
    abortActiveRuntimeRun(active)
    if (shouldEndWithoutRuntime) {
      this.endTurn(active, { ok: false, reason: 'aborted' })
    }
  }

  async steerTurn(request: BrowserShellChatTurnSteerRequest): Promise<BrowserShellChatTurnSteerResponse> {
    logChatSendDebug('chat-turn-service:steer-turn-received', {
      turnId: request.turnId,
      requestId: request.requestId,
      messageLength: request.message.length,
      imageCount: request.images?.length ?? 0,
    })
    const active = this.activeByTurnId.get(request.turnId)
    if (!active || active.requestId !== request.requestId) {
      warnChatSendDebug('chat-turn-service:steer-turn-unknown', {
        turnId: request.turnId,
        requestId: request.requestId,
        activeRequestId: active?.requestId ?? null,
      })
      return { ok: false, error: 'Unknown active chat turn.' }
    }
    const clientMessageId = request.clientMessageId
    if (!clientMessageId) return this.deliverSteer(active, request)
    let attempts = this.steerAttempts.get(active)
    if (!attempts) {
      attempts = new Map()
      this.steerAttempts.set(active, attempts)
    }
    const existing = attempts.get(clientMessageId)
    if (existing) return existing
    const pending = this.deliverSteer(active, request).then((response) => {
      if (!response.ok) attempts.delete(clientMessageId)
      return response
    }, (error: unknown) => {
      attempts.delete(clientMessageId)
      throw error
    })
    attempts.set(clientMessageId, pending)
    return pending
  }

  private async deliverSteer(active: ActiveTurn, request: BrowserShellChatTurnSteerRequest): Promise<BrowserShellChatTurnSteerResponse> {
    // A visible running turn can still be preparing context or starting its
    // app-server. Retain this exact request until native turn/start succeeds;
    // cancellation and failure also release the wait, then fail the guard.
    if (active.steerReadiness && active.phase !== 'canceling' && active.phase !== 'ended') {
      await active.steerReadiness.promise
    }
    if (blockedWorkspaceActivity(active.cwd)) {
      return { ok: false, error: 'This workspace is being deleted and cannot accept new activity.' }
    }
    if (this.activeByTurnId.get(active.turnId) !== active || !isTurnSteerable(active)) {
      warnChatSendDebug('chat-turn-service:steer-turn-not-steerable', {
        turnId: request.turnId,
        requestId: request.requestId,
        phase: active.phase,
      })
      return { ok: false, error: 'Unknown active chat turn.' }
    }

    const message = request.message.trim()
    if (!message && !request.images?.length && !request.attachments?.length) {
      warnChatSendDebug('chat-turn-service:steer-turn-empty', {
        turnId: request.turnId,
        requestId: request.requestId,
      })
      return { ok: false, error: 'Cannot steer with an empty message.' }
    }

    let attachedFiles: string | undefined
    try {
      attachedFiles = await prepareSteerFileAttachments(request.attachments)
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'Unable to prepare attachments for steering.' }
    }
    const normalizedImages = await normalizeProviderImagesForPi(request.images)
    // Preparation can outlive the active turn. Never redirect these files to a
    // replacement turn or report a partial send as accepted.
    if (this.activeByTurnId.get(active.turnId) !== active || !isTurnSteerable(active)) {
      return { ok: false, error: 'The active turn ended while attachments were being prepared.' }
    }
    const steeredMessage = [message, attachedFiles, ...normalizedImages.sourceTextParts]
      .filter((part): part is string => Boolean(part?.trim()))
      .join('\n\n')
    if (!steeredMessage && !normalizedImages.images?.length) {
      warnChatSendDebug('chat-turn-service:steer-turn-no-supported-content', {
        turnId: request.turnId,
        requestId: request.requestId,
      })
      return { ok: false, error: 'Cannot steer without text or a supported image attachment.' }
    }
    const failure = await this.dispatchSteerToHarness(active, steeredMessage, normalizedImages.images)
    if (failure !== null) {
      warnChatSendDebug('chat-turn-service:steer-turn-not-delivered', {
        turnId: request.turnId,
        requestId: request.requestId,
        source: active.source,
        message: failure,
      })
      return { ok: false, error: `steer-not-delivered: ${failure}` }
    }
    // Both kinds of steer retain an ordering marker after acceptance. Question
    // replies show their answer bubble without the redundant steering label;
    // ordinary steers show both. Persist the source so hydration keeps that UI.
    this.appendServiceEvent(active, 'system.notice', {
      level: 'info',
      message: 'Steered conversation',
      display: 'status',
      presentation: 'steering',
      details: {
        steeringSource: parseAsyncQuestionReplies(message) ? 'question-answer' : 'user',
      },
    })
    logChatSendDebug('chat-turn-service:steer-turn-dispatched', {
      turnId: request.turnId,
      requestId: request.requestId,
      normalizedTextLength: steeredMessage.length,
      normalizedImageCount: normalizedImages.images?.length ?? 0,
    })
    return { ok: true }
  }

  /**
   * Hand a user message to the active turn's harness steer hook. Returns null
   * once the harness accepted the message, or the not-delivered detail.
   *
   * This is the one place steer delivery is decided, for every provider: a
   * harness with no steer hook, a missing runtime, and a rejected steer (per
   * the turn.steer contract, harnesses throw instead of dropping — some have
   * no native queue and refuse steers once their turn ends) all collapse into
   * the same not-delivered result, so callers re-deliver the message as the
   * next turn instead of losing it.
   */
  private async dispatchSteerToHarness(
    active: ActiveTurn,
    message: string,
    images: RadiusAgentHostImage[] | undefined,
  ): Promise<string | null> {
    try {
      const extension = getRuntimeManagedAgentExtensionForProvider(active.source)
      if (extension) {
        if (!extension.turn.steer) {
          throw new Error(`Provider "${active.source}" does not support steering an active turn.`)
        }
        await extension.turn.steer({
          requestId: active.requestId,
          message,
          images,
        })
      } else if (active.source === PI_RUNTIME_PROVIDER_ID) {
        await steerPiRun(active.requestId, message, images)
      } else {
        throw new Error(`Harness unavailable for provider "${active.source}".`)
      }
      return null
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  }

  pendingPermissionProvider(
    requestId: string,
    permissionId: string,
  ): BrowserShellRuntimeProvider | null {
    const active = this.activeByRequestId.get(requestId)
    if (!active?.pendingPermissions.has(permissionId)) return null
    return active.source
  }

  recordPermissionResolved(payload: BrowserShellPermissionReplyPayload): boolean {
    const active = this.activeByRequestId.get(payload.requestId)
    if (!active) {
      warnChatSendDebug('chat-turn-service:permission-reply-missing-active', {
        requestId: payload.requestId,
        permissionId: payload.permissionId,
        decision: payload.decision,
      })
      return false
    }
    const pending = active.pendingPermissions.get(payload.permissionId)
    if (!pending) {
      warnChatSendDebug('chat-turn-service:permission-reply-missing-pending', {
        requestId: payload.requestId,
        permissionId: payload.permissionId,
        decision: payload.decision,
      })
      return false
    }
    active.pendingPermissions.delete(payload.permissionId)
    const safeAnswers = journalSafePermissionAnswers(payload.answers, pending?.request)
    logChatSendDebug('chat-turn-service:permission-reply-resolved', {
      requestId: payload.requestId,
      turnId: active.turnId,
      permissionId: payload.permissionId,
      decision: payload.decision,
      hadPending: Boolean(pending),
    })
    this.appendServiceEvent(active, 'permission.resolved', {
      permissionId: payload.permissionId,
      decision: payload.decision,
      guidance: payload.guidance,
      answers: safeAnswers,
      toolId: pending.toolId,
      toolName: pending.toolName,
      tool: pending.tool,
      request: pending.request,
    }, 'completed')
    return true
  }

  /** Acceptance can race turn completion; persist an accepted answer even after execution ends. */
  resolveAsyncQuestion(payload: BrowserShellQuestionResolvePayload): boolean {
    if (!payload || typeof payload.conversationId !== 'string' || typeof payload.turnId !== 'string'
      || typeof payload.itemId !== 'string' || !['answered', 'dismissed'].includes(payload.resolution)) return false
    if (this.journal.getTurnConversationId(payload.turnId) !== payload.conversationId) return false
    const events = this.journal.getEventsAfter(payload.turnId, 0)
    const question = events.find((event) => event.kind === 'message.completed'
      && event.payload.itemId === payload.itemId && Array.isArray(event.payload.asyncQuestions)
      && event.payload.asyncQuestions.length > 0)
    if (!question) return false
    const resolution = events.findLast((event) => event.kind === 'question.resolved' && event.payload.itemId === payload.itemId)
    // Dismissal only hides the card; an answer accepted during that turn can replace it.
    // An accepted answer is final and must never be downgraded or duplicated.
    if (resolution?.payload.resolution === 'answered' || resolution?.payload.resolution === payload.resolution) return true
    const active = this.activeByTurnId.get(payload.turnId)
    const event = createCanonicalRadiusAgentEvent({
      conversationId: payload.conversationId,
      turnId: payload.turnId,
      seq: active ? active.nextSeq++ : events.reduce((last, entry) => Math.max(last, entry.seq), 0) + 1,
      kind: 'question.resolved',
      source: question.source,
      runId: question.runId,
      payload: { itemId: payload.itemId, resolution: payload.resolution },
    })
    if (active) this.persistAndBroadcast(active, [event])
    else this.journal.appendEvents([event])
    this.journal.flushTurn(payload.turnId)
    return true
  }

  /** Persist a post-turn plan decision so replay cannot reopen a resolved gate. */
  recordPlanResolved(
    payload: BrowserShellPlanReplyPayload,
    response: Extract<BrowserShellPlanReplyResponse, { ok: true }>,
  ): boolean {
    // Blocking-current-turn harnesses emit their own authoritative resolution
    // event through the still-live sink before resuming the native agent loop.
    if (response.continuation.kind === 'current-turn') return true
    const turn = this.journal.getTurnForRequest(payload.conversationId, payload.requestId)
    if (!turn) return false
    const event = buildPostTurnPlanResolutionEvent(turn, payload, response)
    if (!event) return false
    this.journal.appendEvents([event])
    this.journal.flushTurn(event.turnId)
    if (response.continuation.kind === 'next-turn') {
      this.planContinuationRuntimeGate.record(payload.conversationId, {
        provider: payload.provider,
        chatMode: response.continuation.chatMode,
        expectedUserText: response.continuation.message,
      })
    }
    return true
  }

  private async runAgentTurn(active: ActiveTurn, request: BrowserShellChatTurnStartRequest, cwd: string): Promise<void> {
    await active.worktreeBaselinePromise
    if (!this.activeByTurnId.has(active.turnId) || active.phase !== 'running') return
    const mentionContexts = await resolveSkillMentionPaths(request.request.mentionContexts)
    const resolvedRequest = mentionContexts
      ? {
          ...request,
          request: {
            ...request.request,
            mentionContexts,
          },
        }
      : request
    // The text of the pages attached to this message goes onto the request
    // here, once, so every agent runner sends the same thing.
    try {
      active.tabContext = await attachTabContextForTurn(resolvedRequest)
    } catch (error) {
      warnChatSendDebug('chat-turn-service:tab-context-unavailable', {
        requestId: active.requestId,
        turnId: active.turnId,
        error: error instanceof Error ? error.message : String(error),
      })
    }
    // Reading a page takes a moment, and the turn may have been stopped
    // meanwhile. No runner has started, so none will end it: end it here.
    if (active.phase === 'canceling') {
      this.endTurn(active, { ok: false, reason: 'aborted' })
      return
    }
    if (!this.activeByTurnId.has(active.turnId) || active.phase !== 'running') return
    const extension = getRuntimeManagedAgentExtensionForProvider(active.source)
    // A project on another Mac runs its chats there, and only some agents can: the others
    // would work in the empty folder that stands for it on this Mac.
    const elsewhere = remoteProjectOf(cwd)
    if (elsewhere && extension?.rawAdapter !== 'codex' && extension?.rawAdapter !== 'claude-code') {
      this.endTurn(active, {
        ok: false,
        reason: 'unsupported-runtime',
        message: `This project is on ${elsewhere.host}. Only Claude Code and Codex chats can work on another Mac: choose one of them for this chat.`,
      })
      return
    }
    if (extension) {
      await this.runRuntimeExtensionTurn(active, resolvedRequest, cwd, extension)
      return
    }
    if (active.source !== PI_RUNTIME_PROVIDER_ID) {
      this.endTurn(active, {
        ok: false,
        reason: 'unsupported-runtime',
        message: `Harness unavailable for provider "${active.source}".`,
      })
      return
    }
    await this.runPiTurn(active, resolvedRequest, cwd)
  }

  private async runPiTurn(active: ActiveTurn, request: BrowserShellChatTurnStartRequest, cwd: string): Promise<void> {
    logChatSendDebug('chat-turn-service:run-pi-turn-start', {
      requestId: active.requestId,
      turnId: active.turnId,
      runId: active.runId,
      cwd,
      modelId: active.modelId,
      latestUserTextLength: latestUserTextFromRequest(request).length,
    })
    await runPiChat({
      requestId: request.requestId,
      chatId: request.sessionId,
      cwd,
      environment: this.projectExecutionEnvironment(cwd, request, active),
      request,
      runId: active.runId,
      sink: {
        emitEvent: (event, eventModelId) => {
          logChatSendDebug('chat-turn-service:run-pi-event', {
            requestId: active.requestId,
            turnId: active.turnId,
            runId: active.runId,
            eventType: event.type,
            modelId: eventModelId,
          })
          active.modelId = eventModelId
          this.appendAgentEvent(active, event)
        },
        authFallback: (message) => {
          warnChatSendDebug('chat-turn-service:run-pi-auth-fallback', {
            requestId: active.requestId,
            turnId: active.turnId,
            runId: active.runId,
            message,
          })
          this.sendAuthFallback(active, message)
        },
        end: (payload) => {
          logChatSendDebug('chat-turn-service:run-pi-end', {
            requestId: active.requestId,
            turnId: active.turnId,
            runId: active.runId,
            ok: payload.ok,
            reason: payload.reason ?? null,
            message: payload.message ?? null,
            durationMs: payload.durationMs ?? null,
          })
          this.endTurn(active, payload)
        },
      },
      browserHarnessControlLease: active.controlLease,
    })
    logChatSendDebug('chat-turn-service:run-pi-turn-returned', {
      requestId: active.requestId,
      turnId: active.turnId,
      runId: active.runId,
      stillActive: this.activeByTurnId.has(active.turnId),
    })
  }

  private async runRuntimeExtensionTurn(
    active: ActiveTurn,
    request: BrowserShellChatTurnStartRequest,
    cwd: string,
    extension: RuntimeManagedAgentExtension,
  ): Promise<void> {
    logChatSendDebug('chat-turn-service:run-runtime-extension-turn-start', {
      requestId: active.requestId,
      turnId: active.turnId,
      runId: active.runId,
      extensionId: extension.id,
      provider: extension.provider,
      cwd,
      modelId: active.modelId,
      latestUserTextLength: latestUserTextFromRequest(request).length,
    })
    // Evaluation builds can record a turn, or play a recorded one in place of
    // the provider (turn-recording.ts). A harness hosted in a worker process
    // does that there; one that runs in this process (Claude Code) does it here.
    const runtimeSink = this.buildRuntimeExtensionSink(active, extension.id)
    const sink = 'shutdownExternalProcess' in extension
      ? runtimeSink
      : interceptTurn({
          extension, chatId: request.sessionId, requestId: request.requestId,
          modelId: active.modelId || null, userText: latestUserTextFromRequest(request),
          sink: runtimeSink,
          isActive: () => this.activeByTurnId.get(active.turnId) === active && active.phase !== 'canceling' && active.phase !== 'ended',
          normalizerFactory: replayNormalizerFactory, log: (message) => console.info(message),
        })
    if (!sink) return
    const mark = firstTurnPhaseTimer('chat-turn-service', {
      requestId: active.requestId,
      provider: extension.provider,
    })
    await ensureAgentRuntimeReadyForProvider(extension.provider)
    mark('runtime-ready')
    const secretValues = await getRuntimeManagedAgentSecretValuesForTurn(
      extension.provider,
      request.context.runtime.credentialSource,
    )
    mark('secrets-resolved')
    // External-process harnesses (codex, cursor) execute browser tools over the RPC
    // server; the in-process browser-harness service is unreachable from the worker.
    const browserHarnessRpc = await ensureBrowserHarnessRpcStarted()
    mark('rpc-started')
    let radiusProductSkills: RadiusProductSkillRuntimeContext | undefined
    if (extension.rawAdapter === 'codex' || extension.rawAdapter === 'claude-code') {
      try {
        radiusProductSkills = await loadRadiusProductSkillRuntimeContext()
      } catch (error) {
        warnHarnessRuntime('chat-turn-service:radius-product-skills-unavailable', {
          requestId: active.requestId,
          extensionId: extension.id,
          error,
        })
      }
    }
    mark('dispatching-turn-start', { skillPaths: radiusProductSkills?.skillPaths.length ?? 0 })
    await extension.turn.start({
      requestId: request.requestId,
      chatId: request.sessionId,
      cwd,
      environment: this.projectExecutionEnvironment(cwd, request, active),
      ...(Object.keys(secretValues).length > 0 ? { secretValues } : {}),
      request,
      runId: active.runId,
      sink,
      browserHarnessControlLease: active.controlLease,
      browserHarnessRpc,
      ...(radiusProductSkills?.skillPaths.length
        ? { radiusProductSkillPaths: radiusProductSkills.skillPaths }
        : {}),
      ...(radiusProductSkills?.claudePluginPaths.length
        ? { radiusProductSkillPluginPaths: radiusProductSkills.claudePluginPaths }
        : {}),
    })
    logChatSendDebug('chat-turn-service:run-runtime-extension-turn-returned', {
      requestId: active.requestId,
      turnId: active.turnId,
      runId: active.runId,
      extensionId: extension.id,
      stillActive: this.activeByTurnId.has(active.turnId),
    })
  }

  private projectExecutionEnvironment(
    cwd: string,
    request: BrowserShellChatTurnStartRequest,
    active: ActiveTurn,
  ): Record<string, string> {
    const sourceProjectPath = resolveSourceProjectPathForWorkspace(cwd)
    const settings = getProjectSettingsSnapshot(sourceProjectPath).effective
    const surfaceMode = request.request.surfaceMode ?? request.context.surfaceMode
    // RADIUS_TAB_ID names the browser tab the agent is working in. A chat page
    // is its own tab; a docked chat works in the current browser tab, whose
    // `browserTabId` is the same number the renderer and the CLI use for it.
    // There is no fallback through the renderer handle (`tabId`): if the
    // context has no current tab, the chat host's own tab is the target.
    const currentBrowserTab = request.request.currentBrowserTab ?? request.context.currentBrowserTab
    const rawTabId = surfaceMode === 'chat-page' || !currentBrowserTab?.browserTabId
      ? String(request.context.identity.browserTabId)
      : currentBrowserTab.browserTabId
    const nativeTabId = decodeTabId(rawTabId)
    const window = active.webContents ? BrowserWindow.fromWebContents(active.webContents) : null
    return {
      ...getProjectSettingsEnvironment(sourceProjectPath),
      ...radiusAutomationEnvironment({
        ...(nativeTabId !== null ? { tabId: encodeTabId(nativeTabId) } : {}),
        ...(window ? { windowId: encodeWindowId(window.id) } : {}),
      }, { access: 'agent' }),
      RADIUS_DEFAULT_BRANCH: settings.git.baseRef,
      RADIUS_PROJECT_ROOT: sourceProjectPath,
      RADIUS_WORKSPACE_NAME: path.basename(cwd),
      RADIUS_WORKSPACE_PATH: cwd,
    }
  }

  private findActiveTurnForRequest(
    request: BrowserShellChatTurnStartRequest,
    cwd: string,
    requestedSource: BrowserShellRuntimeProvider,
    requestedModelId: string,
  ): ActiveTurn | null {
    for (const active of this.activeByTurnId.values()) {
      if (!isTurnSteerable(active)) continue
      if (active.conversationId !== request.conversationId) continue
      if (active.cwd !== cwd) continue
      if (active.request.context.identity.sessionId !== request.context.identity.sessionId) continue
      if (active.source !== requestedSource || active.modelId !== requestedModelId) {
        logChatSendDebug('chat-turn-service:skip-active-runtime-mismatch', {
          requestId: request.requestId,
          existingRequestId: active.requestId,
          turnId: active.turnId,
          cwd,
          existingSource: active.source,
          existingModelId: active.modelId,
          requestedSource,
          requestedModelId,
          requestedProvider: request.context.runtime.provider,
          requestedModel: request.context.runtime.model,
        })
        continue
      }
      return active
    }
    return null
  }

  private async steerActiveTurnFromStartRequest(
    active: ActiveTurn,
    request: BrowserShellChatTurnStartRequest,
  ): Promise<BrowserShellChatTurnStartResponse> {
    const message = latestUserTextFromRequest(request)
    const images = steerImagesFromRequest(request)
    const attachments = chatSteerFileAttachments(request.request)
    logChatSendDebug('chat-turn-service:steer-existing-active-from-start', {
      requestId: request.requestId,
      existingRequestId: active.requestId,
      turnId: active.turnId,
      messageLength: message.length,
      imageCount: images?.length ?? 0,
    })
    if (message || images?.length || attachments.length) {
      const response = await this.steerTurn({
        turnId: active.turnId,
        requestId: active.requestId,
        message,
        clientMessageId: request.requestId,
        ...(images?.length ? { images } : {}),
        ...(attachments.length ? { attachments } : {}),
      })
      if (!response.ok) return { ok: false, error: response.error }
    }
    this.refreshBrowserControl(active)
    return {
      ok: true,
      requestId: active.requestId,
      turnId: active.turnId,
      events: this.journal.getEventsAfter(active.turnId, 0),
    }
  }

  private cancelActiveTurnForReplacement(active: ActiveTurn, replacementRequestId: string): void {
    if (!this.activeByTurnId.has(active.turnId)) return

    const completedAt = Date.now()
    const durationMs = Math.max(0, completedAt - active.startedAt)
    const endPayload: BrowserShellChatEndPayload = {
      ok: false,
      reason: 'aborted',
      durationMs,
    }
    logChatSendDebug('chat-turn-service:replace-active-turn', {
      requestId: active.requestId,
      replacementRequestId,
      turnId: active.turnId,
      runId: active.runId,
      durationMs,
    })

    this.cancelPendingPermissions(active)
    hideBrowserHarnessCursorForLease(active.controlLease)
    cancelPermissionsForRequest(active.requestId)
    abortActiveRuntimeRun(active)
    this.appendServiceEvent(
      active,
      'system.notice',
      { ...buildStoppedChatStatusNoticePayload(durationMs) },
      'cancelled',
      getStoppedChatStatusEventId(active.turnId),
    )
    this.appendServiceEvent(active, 'turn.completed', {
      exitCode: 130,
      reason: 'aborted',
    }, 'cancelled')
    this.journal.completeTurn(active.turnId, 'cancelled', undefined, completedAt)
    void this.hydration.precomputeViewportProjection(
      active.conversationId,
      active.turnId,
      activeTurnIndexForRequest(active.request) ?? 0,
    )
    this.finishTurnTelemetry(active, 'cancelled', undefined, completedAt)
    this.sendEnd(active, endPayload)
    this.disposeActiveTurn(active)
  }

  private appendCanonicalEventInputs(
    active: ActiveTurn,
    inputs: RuntimeAgentCanonicalEventInput[],
  ): CanonicalRadiusAgentEvent[] {
    if (!this.activeByTurnId.has(active.turnId)) {
      warnChatSendDebug('chat-turn-service:append-canonical-event-disposed', {
        requestId: active.requestId,
        turnId: active.turnId,
        inputCount: inputs.length,
      })
      return []
    }
    const projectPath = active.cwd
    const events = inputs.map((input) => createCanonicalRadiusAgentEvent({
      conversationId: active.conversationId,
      turnId: active.turnId,
      seq: active.nextSeq++,
      createdAt: input.createdAt,
      kind: input.kind,
      status: input.status,
      source: input.source ?? active.source,
      runId: input.runId ?? active.runId,
      payload: input.payload,
      parentId: input.parentId,
      eventId: input.eventId,
      raw: input.raw,
    })).map((radiusEvent) => eventUsesProjectWorktree(radiusEvent.kind)
      ? {
          ...radiusEvent,
          payload: {
            ...radiusEvent.payload,
            projectPath,
          },
        }
      : radiusEvent)
    for (const radiusEvent of events) {
      trackPendingPermissionEvent(active, radiusEvent)
      if (isTerminalTurnEventKind(radiusEvent.kind)) {
        active.emittedTerminalEventKinds.add(radiusEvent.kind)
      }
    }
    const canonicalTraceMeta = browserTraceMetaForTurn(active)
    if (canonicalTraceMeta) recordBrowserTraceEvents(canonicalTraceMeta, events)
    logChatSendDebug('chat-turn-service:append-canonical-events', {
      requestId: active.requestId,
      turnId: active.turnId,
      runId: active.runId,
      canonicalEventCount: events.length,
      firstSeq: events[0]?.seq ?? null,
      lastSeq: events[events.length - 1]?.seq ?? null,
      kinds: [...new Set(events.map((radiusEvent) => radiusEvent.kind))].slice(0, 8),
    })
    this.persistAndBroadcast(active, events)
    return events
  }

  private appendAgentEvent(active: ActiveTurn, event: AgentEvent): CanonicalRadiusAgentEvent[] {
    if (!this.activeByTurnId.has(active.turnId)) {
      warnChatSendDebug('chat-turn-service:append-agent-event-disposed', {
        requestId: active.requestId,
        turnId: active.turnId,
        sourceEventType: event.type,
      })
      return []
    }
    const projectPath = active.cwd
    const events = agentEventToCanonicalRadiusEvents(event, {
      conversationId: active.conversationId,
      turnId: active.turnId,
      runId: active.runId,
      source: active.source,
      nextSeq: () => active.nextSeq++,
    }).map((radiusEvent) => eventUsesProjectWorktree(radiusEvent.kind)
      ? {
          ...radiusEvent,
          payload: {
            ...radiusEvent.payload,
            projectPath,
          },
        }
      : radiusEvent)
    for (const radiusEvent of events) {
      trackPendingPermissionEvent(active, radiusEvent)
      if (isTerminalTurnEventKind(radiusEvent.kind)) {
        active.emittedTerminalEventKinds.add(radiusEvent.kind)
      }
    }
    const agentTraceMeta = browserTraceMetaForTurn(active)
    if (agentTraceMeta) recordBrowserTraceEvents(agentTraceMeta, events)
    logChatSendDebug('chat-turn-service:append-agent-event', {
      requestId: active.requestId,
      turnId: active.turnId,
      runId: active.runId,
      sourceEventType: event.type,
      canonicalEventCount: events.length,
      firstSeq: events[0]?.seq ?? null,
      lastSeq: events[events.length - 1]?.seq ?? null,
      kinds: [...new Set(events.map((radiusEvent) => radiusEvent.kind))].slice(0, 8),
    })
    this.persistAndBroadcast(active, events)
    return events
  }

  /** The sink a runtime-extension harness drives for one turn's lifetime. */
  private buildRuntimeExtensionSink(active: ActiveTurn, extensionId: string): RuntimeAgentTurnSink {
    return {
      readyForSteer: () => active.steerReadiness?.resolve(),
      reportDiagnostic: (signal) => {
        if (this.activeByTurnId.get(active.turnId) === active) noteTurnDiagnostic(active.stall, signal)
      },
      emitEvent: (event, eventModelId) => {
        logChatSendDebug('chat-turn-service:run-runtime-extension-event', {
          requestId: active.requestId,
          turnId: active.turnId,
          runId: active.runId,
          extensionId,
          eventType: event.type,
          modelId: eventModelId,
        })
        active.modelId = eventModelId
        this.appendAgentEvent(active, event)
      },
      emitCanonicalEvents: (events, eventModelId) => {
        logChatSendDebug('chat-turn-service:run-runtime-extension-canonical-events', {
          requestId: active.requestId,
          turnId: active.turnId,
          runId: active.runId,
          extensionId,
          eventCount: events.length,
          modelId: eventModelId,
          kinds: [...new Set(events.map((event) => event.kind))].slice(0, 8),
        })
        active.modelId = eventModelId
        this.appendCanonicalEventInputs(active, events)
      },
      updateConversationTitle: (update) => {
        logChatSendDebug('chat-turn-service:run-runtime-extension-title-update', {
          requestId: active.requestId,
          turnId: active.turnId,
          runId: active.runId,
          extensionId,
          source: update.source ?? null,
          replacePolicy: update.replacePolicy ?? null,
          titleLength: update.title.length,
        })
        logChatTitleDebug('main:title-update-received-from-harness', {
          requestId: active.requestId,
          turnId: active.turnId,
          runId: active.runId,
          conversationId: active.conversationId,
          extensionId,
          provider: active.source,
          source: update.source ?? null,
          replacePolicy: update.replacePolicy ?? null,
          titleLength: update.title.length,
          titlePreview: update.title.slice(0, 80),
        })
        this.broadcastConversationTitleUpdated(active, update, extensionId)
      },
      authFallback: (message) => {
        warnChatSendDebug('chat-turn-service:run-runtime-extension-auth-fallback', {
          requestId: active.requestId,
          turnId: active.turnId,
          runId: active.runId,
          extensionId,
          message,
        })
        this.sendAuthFallback(active, message)
      },
      end: (payload) => {
        logChatSendDebug('chat-turn-service:run-runtime-extension-end', {
          requestId: active.requestId,
          turnId: active.turnId,
          runId: active.runId,
          extensionId,
          ok: payload.ok,
          reason: payload.reason ?? null,
          message: payload.message ?? null,
          durationMs: payload.durationMs ?? null,
        })
        this.endTurn(active, payload)
      },
    }
  }

  private appendServiceEvent(
    active: ActiveTurn,
    kind: RadiusAgentEventKind,
    payload: Record<string, unknown> = {},
    status?: CanonicalRadiusAgentEvent['status'],
    eventId?: string,
  ): CanonicalRadiusAgentEvent[] {
    if (isTerminalTurnEventKind(kind) && active.emittedTerminalEventKinds.has(kind)) return []
    const event = createCanonicalRadiusAgentEvent({
      conversationId: active.conversationId,
      turnId: active.turnId,
      seq: active.nextSeq++,
      eventId,
      kind,
      status,
      source: active.source,
      runId: active.runId,
      payload,
    })
    if (isTerminalTurnEventKind(kind)) {
      active.emittedTerminalEventKinds.add(kind)
    }
    logChatSendDebug('chat-turn-service:append-service-event', {
      requestId: active.requestId,
      turnId: active.turnId,
      runId: active.runId,
      kind,
      status: status ?? null,
      seq: event.seq,
    })
    this.persistAndBroadcast(active, [event])
    return [event]
  }

  private endTurn(active: ActiveTurn, payload: BrowserShellChatEndPayload): void {
    if (!this.activeByTurnId.has(active.turnId) || active.phase === 'ended') {
      warnChatSendDebug('chat-turn-service:end-turn-already-disposed', {
        requestId: active.requestId,
        turnId: active.turnId,
        ok: payload.ok,
        reason: payload.reason ?? null,
      })
      return
    }
    active.phase = 'ended'
    active.steerReadiness?.resolve()
    active.tabContext?.end(payload.ok)
    // Report before asynchronous snapshot/history work, even with no renderer attached.
    const reportedRunId = reportHarnessFailureToSentry(payload, {
      requestId: active.requestId,
      turnId: active.turnId,
      runId: active.runId,
      conversationId: active.conversationId,
      provider: active.request.context.runtime.provider,
      model: active.request.context.runtime.model,
    }, active.source === 'claude-code' ? { sdk: active.stall.sdk, durationMs: Date.now() - active.startedAt } : undefined)
    void this.finalizeTurn(active, reportedRunId ? { ...payload, reportedRunId } : payload)
  }

  private async appendWorktreeSnapshotChanges(active: ActiveTurn): Promise<void> {
    const before = await active.worktreeBaselinePromise
    if (!before || !this.activeByTurnId.has(active.turnId)) return
    let after: TurnWorktreeSnapshot | null = null
    let snapshotDiff = { changes: [], complete: false } as Awaited<ReturnType<typeof diffTurnWorktreeSnapshots>>
    try {
      after = await captureTurnWorktreeSnapshot(before.projectPath)
      if (!after || !this.activeByTurnId.has(active.turnId)) return
      snapshotDiff = await diffTurnWorktreeSnapshots(before, after)
    } finally {
      await Promise.all([
        disposeTurnWorktreeSnapshot(before),
        disposeTurnWorktreeSnapshot(after),
      ])
    }
    if (!snapshotDiff.complete) {
      warnChatSendDebug('chat-turn-service:worktree-snapshot-incomplete', {
        requestId: active.requestId,
        turnId: active.turnId,
        projectPath: before.projectPath,
      })
      return
    }

    const toolId = `turn-worktree:${active.turnId}`
    const files = snapshotDiff.changes.map((change) => ({
      path: change.path,
      kind: change.kind,
      linesAdded: change.linesAdded,
      linesRemoved: change.linesRemoved,
      patch: change.patch,
      isBinary: change.isBinary,
    }))
    const snapshotPaths = files.map((file) => file.path)
    const snapshotMetadata = {
      snapshotScope: 'turn' as const,
      snapshotPaths,
      snapshotComplete: true,
      snapshotSource: 'worktree-final',
    }
    const inputs: RuntimeAgentCanonicalEventInput[] = [
      {
        kind: 'tool.completed',
        status: 'completed',
        parentId: toolId,
        payload: {
          toolId,
          toolName: 'TurnWorktreeDiff',
          label: files.length === 1 ? 'Edited 1 file' : `Edited ${files.length} files`,
          args: {},
          result: { success: { files, snapshotScope: snapshotMetadata.snapshotScope, snapshotSource: snapshotMetadata.snapshotSource } },
          tool: { kind: 'edit', protocol: 'native', isExploreLike: false },
        },
      },
      ...(files.length === 0
        ? [{
            kind: 'file.patch.updated' as const,
            status: 'completed' as const,
            parentId: toolId,
            payload: {
              toolId,
              toolName: 'TurnWorktreeDiff',
              snapshotCleared: true,
              ...snapshotMetadata,
            },
          }]
        : files.map((file, index): RuntimeAgentCanonicalEventInput => ({
            kind: 'file.patch.updated',
            status: 'completed',
            parentId: toolId,
            payload: {
              toolId,
              toolName: 'TurnWorktreeDiff',
              file,
              ...(index === 0 ? snapshotMetadata : { snapshotScope: snapshotMetadata.snapshotScope, snapshotSource: snapshotMetadata.snapshotSource }),
            },
          }))),
    ]
    this.appendCanonicalEventInputs(active, inputs)
    logChatSendDebug('chat-turn-service:worktree-snapshot-changes', {
      requestId: active.requestId,
      turnId: active.turnId,
      projectPath: before.projectPath,
      fileCount: files.length,
      paths: files.map((file) => file.path).slice(0, 25),
    })
  }

  private async finalizeTurn(active: ActiveTurn, payload: BrowserShellChatEndPayload): Promise<void> {
    try {
      await this.appendWorktreeSnapshotChanges(active)
    } catch (error) {
      warnChatSendDebug('chat-turn-service:worktree-snapshot-diff-failed', {
        requestId: active.requestId,
        turnId: active.turnId,
        projectPath: active.request.context.identity.projectPath ?? active.cwd,
        message: error instanceof Error ? error.message : String(error),
      })
    }
    const status = turnStatusFromEnd(payload)
    const completedAt = Date.now()
    logChatSendDebug('chat-turn-service:end-turn', {
      requestId: active.requestId,
      turnId: active.turnId,
      runId: active.runId,
      ok: payload.ok,
      status,
      reason: payload.reason ?? null,
      message: payload.message ?? null,
      durationMs: payload.durationMs ?? null,
      elapsedMs: completedAt - active.startedAt,
    })
    const endPayload: BrowserShellChatEndPayload = status === 'cancelled'
      ? {
          ...payload,
          durationMs: payload.durationMs ?? Math.max(0, completedAt - active.startedAt),
        }
      : payload
    if (status === 'cancelled') this.cancelPendingPermissions(active)
    if (status === 'cancelled') {
      this.appendServiceEvent(
        active,
        'system.notice',
        { ...buildStoppedChatStatusNoticePayload(endPayload.durationMs) },
        'cancelled',
        getStoppedChatStatusEventId(active.turnId),
      )
    }
    if (status === 'failed') {
      const harnessFailure = selectHarnessFailureDetails(endPayload.harnessFailure)
      this.appendServiceEvent(active, 'turn.error', {
        message: endPayload.message ?? 'Inference provider turn failed.',
        ...(harnessFailure ? { harnessFailure } : {}),
      }, 'failed')
    }
    this.appendServiceEvent(active, 'turn.completed', {
      exitCode: status === 'completed' ? 0 : status === 'cancelled' ? 130 : 1,
      reason: endPayload.reason,
    }, status === 'completed' ? 'completed' : status === 'cancelled' ? 'cancelled' : 'failed')
    this.journal.completeTurn(active.turnId, status, endPayload.message, completedAt, endPayload.reportedRunId)
    // Even reading the completed transcript can fail on an unhealthy disk.
    // The live subscriber still needs its end before the turn is disposed.
    try {
      const events = this.journal.getEventsAfter(active.turnId, 0)
      void persistChatTurnCompletedHistory(active.request, events, endPayload).catch((error) => {
        console.warn('[chat-turn-service] failed to persist completed chat history:', error instanceof Error ? error.message : String(error))
      })
    } catch (error) {
      console.warn('[chat-turn-service] failed to read completed chat history:', error instanceof Error ? error.message : String(error))
    }
    const completedTurnIndex = activeTurnIndexForRequest(active.request) ?? 0
    void this.hydration.precomputeViewportProjection(
      active.conversationId,
      active.turnId,
      completedTurnIndex,
    )
    this.finishTurnTelemetry(active, status, endPayload.message, completedAt)
    const traceMeta = browserTraceMetaForTurn(active)
    if (traceMeta) {
      finishBrowserTraceForTurn(active.turnId, traceMeta, {
        userDataPath: app.getPath('userData'),
        status,
        goal: latestUserTextFromRequest(active.request),
      })
    }
    this.sendEnd(active, endPayload)
    this.disposeActiveTurn(active)
  }

  private cancelPendingPermissions(active: ActiveTurn): void {
    for (const [permissionId, pending] of active.pendingPermissions) {
      this.appendServiceEvent(active, 'permission.cancelled', {
        permissionId,
        toolId: pending.toolId,
        request: pending.request,
      }, 'cancelled')
    }
    active.pendingPermissions.clear()
  }

  /**
   * Fan a payload out to every live subscriber of a turn, pruning any
   * destroyed webContents as we go. Returns the count of live recipients.
   */
  private broadcastToSubscribers(active: ActiveTurn, channel: string, payload: unknown): number {
    let delivered = 0
    for (const wc of active.subscribers.keys()) {
      if (wc.isDestroyed()) {
        active.subscribers.delete(wc)
        continue
      }
      wc.send(channel, payload)
      delivered += 1
    }
    return delivered
  }

  private scheduleBrowserControlExpiry(active: ActiveTurn): void {
    if (active.controlLeaseExpiry) clearTimeout(active.controlLeaseExpiry)
    const harnessMode = isAgentHarnessMode()
    const delayMs = harnessMode
      ? Math.max(1_000, Math.floor(BROWSER_HARNESS_CONTROL_LEASE_GRACE_MS / 2))
      : BROWSER_HARNESS_CONTROL_LEASE_GRACE_MS + 1
    active.controlLeaseExpiry = setTimeout(() => {
      active.controlLeaseExpiry = null
      if (
        this.activeByTurnId.has(active.turnId)
        && shouldHoldBrowserControlOnHeartbeatTimeout({
          harnessMode: isAgentHarnessMode(),
          hostAlive: this.isTurnHostAlive(active),
        })
        && reactivateBrowserHarnessControlLease(active.controlLease)
      ) {
        logChatSendDebug('chat-turn-service:browser-control-held-harness-timeout', {
          requestId: active.requestId,
          turnId: active.turnId,
          hostWebContentsId: active.webContents?.id ?? null,
        })
        this.scheduleBrowserControlExpiry(active)
        return
      }
      this.deactivateBrowserControl(active, 'heartbeat-timeout')
    }, delayMs)
    active.controlLeaseExpiry.unref()
  }

  private isTurnHostAlive(active: ActiveTurn): boolean {
    if (active.webContents) return !active.webContents.isDestroyed()
    // Agent-initiated turns have no originating renderer. Their host is the
    // conversation's window, which still exists while any browser window does.
    return BrowserWindow.getAllWindows().some((window) => !window.isDestroyed())
  }

  /**
   * Keep the browser-control lease alive after the last visible chat surface
   * detached (side chat closed, panel collapsed) while the turn is still
   * running and its host window exists. Closing the surface hides the run; it
   * must not strand the agent mid-action with "requires an active visible chat
   * connection". A surface re-attaching, the turn ending, a heartbeat timeout,
   * or the host window going away all end the hold.
   */
  private holdBrowserControlWhileDetached(active: ActiveTurn, reason: string): void {
    this.stopDetachedBrowserControlHold(active)
    const refresh = (): boolean => {
      if (!this.activeByTurnId.has(active.turnId) || !this.isTurnHostAlive(active)) {
        this.stopDetachedBrowserControlHold(active)
        this.deactivateBrowserControl(active, 'detached-host-gone')
        return false
      }
      if (!refreshBrowserHarnessControlLease(active.controlLease)) {
        // Lease already stale/expired (heartbeat timeout raced us): nothing to hold.
        this.stopDetachedBrowserControlHold(active)
        return false
      }
      this.scheduleBrowserControlExpiry(active)
      return true
    }
    if (!refresh()) return
    active.controlDetachedHold = setInterval(refresh, Math.max(1_000, Math.floor(BROWSER_HARNESS_CONTROL_LEASE_GRACE_MS / 2)))
    active.controlDetachedHold.unref()
    logChatSendDebug('chat-turn-service:browser-control-held-detached', {
      requestId: active.requestId,
      turnId: active.turnId,
      reason,
      hostWebContentsId: active.webContents?.id ?? null,
    })
  }

  private stopDetachedBrowserControlHold(active: ActiveTurn): void {
    if (!active.controlDetachedHold) return
    clearInterval(active.controlDetachedHold)
    active.controlDetachedHold = null
  }

  private refreshBrowserControl(active: ActiveTurn, webContents?: WebContents): boolean {
    if (webContents) {
      const matching = [...active.controlAttachments.values()].filter((attachment) => (
        attachment.webContents.id === webContents.id && !attachment.webContents.isDestroyed()
      ))
      if (matching.length === 0) return false
      if (matching.some((attachment) => attachment.state === 'stale')) {
        for (const attachment of matching) attachment.state = 'active'
        return this.activateBrowserControl(active, webContents)
      }
    }
    const refreshed = refreshBrowserHarnessControlLease(active.controlLease)
    if (refreshed) this.scheduleBrowserControlExpiry(active)
    return refreshed
  }

  private activateBrowserControl(active: ActiveTurn, webContents: WebContents): boolean {
    if (webContents.isDestroyed()) return false
    if (!reactivateBrowserHarnessControlLease(active.controlLease)) return false
    this.stopDetachedBrowserControlHold(active)
    hideBrowserHarnessCursorForLease(active.controlLease)
    registerBrowserHarnessCursorTurn(active.controlLease, webContents)
    this.scheduleBrowserControlExpiry(active)
    const context = browserHarnessContextForTurn(active.request, active.controlLease)
    void agentTabsController.setControlState(context, 'active').then((responses) => {
      logChatSendDebug('chat-turn-service:browser-control-active-dispatched', {
        requestId: active.requestId,
        turnId: active.turnId,
        webContentsId: webContents.id,
        attachmentCount: active.controlAttachments.size,
        rendererResponseCount: responses.length,
        rendererFailureCount: responses.filter((response) => !response.ok).length,
      })
    }).catch((error) => {
      warnChatSendDebug('chat-turn-service:browser-control-active-dispatch-failed', {
        requestId: active.requestId,
        turnId: active.turnId,
        message: error instanceof Error ? error.message : String(error),
      })
    })
    return true
  }

  private deactivateBrowserControl(active: ActiveTurn, reason: string): void {
    this.stopDetachedBrowserControlHold(active)
    if (active.controlLeaseExpiry) {
      clearTimeout(active.controlLeaseExpiry)
      active.controlLeaseExpiry = null
    }
    if (reason === 'heartbeat-timeout') {
      for (const attachment of active.controlAttachments.values()) attachment.state = 'stale'
    }
    const leaseChanged = deactivateBrowserHarnessControlLease(active.controlLease)
    logChatSendDebug('chat-turn-service:browser-control-deactivate', {
      requestId: active.requestId,
      turnId: active.turnId,
      reason,
      leaseChanged,
      attachments: [...active.controlAttachments.entries()].map(([attachmentId, attachment]) => ({
        attachmentId,
        surfaceId: attachment.surfaceId,
        webContentsId: attachment.webContents.id,
        destroyed: attachment.webContents.isDestroyed(),
        state: attachment.state,
      })),
    })
    if (!leaseChanged) return
    const context = browserHarnessContextForTurn(active.request, active.controlLease)
    void agentTabsController.setControlState(context, 'stale').then((responses) => {
      logChatSendDebug('chat-turn-service:browser-control-stale-dispatched', {
        requestId: active.requestId,
        turnId: active.turnId,
        reason,
        rendererResponseCount: responses.length,
        rendererFailureCount: responses.filter((response) => !response.ok).length,
      })
    }).catch((error) => {
      warnChatSendDebug('chat-turn-service:browser-control-stale-dispatch-failed', {
        requestId: active.requestId,
        turnId: active.turnId,
        reason,
        message: error instanceof Error ? error.message : String(error),
      })
    })
    unregisterBrowserHarnessCursorTurn(active.controlLease)
    logChatSendDebug('chat-turn-service:browser-control-stale', {
      requestId: active.requestId,
      turnId: active.turnId,
      reason,
      attachmentCount: active.controlAttachments.size,
    })
  }

  subscribeTurn(
    request: BrowserShellChatTurnSubscribeRequest,
    webContents: WebContents,
  ): BrowserShellChatTurnSubscribeResponse {
    if (request.conversationId && !this.turnBelongsToConversation(request.turnId, request.conversationId)) {
      warnChatSendDebug('chat-turn-service:subscribe-turn-forbidden', {
        turnId: request.turnId,
        conversationId: request.conversationId,
        webContentsId: webContents.id,
      })
      return { ok: false, active: false, error: 'Turn does not belong to this conversation.' }
    }
    const active = this.activeByTurnId.get(request.turnId)
    if (!active) {
      // The turn already ended; the subscriber backfills from the journal via
      // resumeTurn and reads the end payload there. Nothing live to attach to.
      return { ok: true, active: false }
    }
    if (webContents.isDestroyed()) {
      return { ok: false, active: false, error: 'Chat surface is no longer available.' }
    }
    const subscriptionId = `chat-sub-${randomUUID()}`
    const onDestroyed = () => {
      logChatSendDebug('chat-turn-service:observer-renderer-destroyed', {
        requestId: active.requestId,
        turnId: active.turnId,
        subscriptionId,
        webContentsId: webContents.id,
        observerAttachmentCount: active.observerAttachments.size,
      })
      this.detachTurnObserver(active, subscriptionId, webContents)
    }
    active.observerAttachments.set(subscriptionId, { webContents, onDestroyed })
    webContents.once('destroyed', onDestroyed)
    active.subscribers.set(webContents, (active.subscribers.get(webContents) ?? 0) + 1)
    logChatSendDebug('chat-turn-service:subscribe-turn', {
      turnId: request.turnId,
      webContentsId: webContents.id,
      refCount: active.subscribers.get(webContents) ?? 0,
      subscriberCount: active.subscribers.size,
      observerAttachmentCount: active.observerAttachments.size,
      controlAttachmentCount: active.controlAttachments.size,
    })
    return { ok: true, active: true, subscriptionId }
  }

  unsubscribeTurn(
    request: BrowserShellChatTurnSubscribeRequest,
    webContents: WebContents,
  ): void {
    const active = this.activeByTurnId.get(request.turnId)
    if (!active) return
    if (request.conversationId && active.conversationId !== request.conversationId) {
      // Symmetric with subscribeTurn: an unsubscribe carrying a different
      // conversation must not decrement this turn's refcount, or it could drop
      // a legitimate subscriber the host holds for its own conversation.
      warnChatSendDebug('chat-turn-service:unsubscribe-turn-forbidden', {
        turnId: request.turnId,
        conversationId: request.conversationId,
        webContentsId: webContents.id,
      })
      return
    }
    let subscriptionId = request.subscriptionId
    if (subscriptionId) {
      const attachment = active.observerAttachments.get(subscriptionId)
      if (!attachment || attachment.webContents.id !== webContents.id) {
        warnChatSendDebug('chat-turn-service:unsubscribe-turn-unknown-subscription', {
          turnId: request.turnId,
          subscriptionId,
          webContentsId: webContents.id,
        })
        return
      }
    } else {
      subscriptionId = [...active.observerAttachments.entries()].find(([, attachment]) => (
        attachment.webContents.id === webContents.id
      ))?.[0]
    }
    if (!subscriptionId) return
    this.detachTurnObserver(active, subscriptionId, webContents)
  }

  private detachTurnObserver(
    active: ActiveTurn,
    subscriptionId: string,
    webContents: WebContents,
  ): void {
    const attachment = active.observerAttachments.get(subscriptionId)
    if (!attachment || attachment.webContents.id !== webContents.id) return
    active.observerAttachments.delete(subscriptionId)
    if (!attachment.webContents.isDestroyed()) {
      attachment.webContents.removeListener('destroyed', attachment.onDestroyed)
    }
    const next = (active.subscribers.get(webContents) ?? 0) - 1
    if (next > 0) active.subscribers.set(webContents, next)
    else active.subscribers.delete(webContents)
    logChatSendDebug('chat-turn-service:observer-detached', {
      turnId: active.turnId,
      webContentsId: webContents.id,
      refCount: Math.max(next, 0),
      subscriberCount: active.subscribers.size,
      subscriptionId,
      observerAttachmentCount: active.observerAttachments.size,
      controlAttachmentCount: active.controlAttachments.size,
    })
  }

  attachBrowserControl(
    request: BrowserShellChatTurnControlAttachRequest,
    webContents: WebContents,
  ): BrowserShellChatTurnControlAttachResponse {
    if (!this.turnBelongsToConversation(request.turnId, request.conversationId)) {
      return { ok: false, active: false, error: 'Turn does not belong to this conversation.' }
    }
    const active = this.activeByTurnId.get(request.turnId)
    if (!active) return { ok: true, active: false }
    if (webContents.isDestroyed()) {
      return { ok: false, active: false, error: 'Chat surface is no longer available.' }
    }
    const surfaceId = typeof request.surfaceId === 'string' ? request.surfaceId.trim() : ''
    if (!surfaceId) {
      return { ok: false, active: false, error: 'Browser control attachment requires a surface id.' }
    }
    const attachmentId = `chat-control-${randomUUID()}`
    const onDestroyed = () => {
      logChatSendDebug('chat-turn-service:control-attachment-renderer-destroyed', {
        requestId: active.requestId,
        turnId: active.turnId,
        attachmentId,
        surfaceId,
        webContentsId: webContents.id,
        controlAttachmentCount: active.controlAttachments.size,
      })
      this.detachBrowserControlAttachment(active, attachmentId, webContents, 'renderer-destroyed')
    }
    active.controlAttachments.set(attachmentId, {
      webContents,
      surfaceId,
      state: 'active',
      onDestroyed,
    })
    webContents.once('destroyed', onDestroyed)
    if (!this.activateBrowserControl(active, webContents)) {
      webContents.removeListener('destroyed', onDestroyed)
      active.controlAttachments.delete(attachmentId)
      return { ok: false, active: false, error: 'Browser control lease is no longer available.' }
    }
    logChatSendDebug('chat-turn-service:control-attachment-attached', {
      requestId: active.requestId,
      turnId: active.turnId,
      attachmentId,
      surfaceId,
      webContentsId: webContents.id,
      controlAttachmentCount: active.controlAttachments.size,
    })
    return { ok: true, active: true, attachmentId }
  }

  detachBrowserControl(
    request: BrowserShellChatTurnControlDetachRequest,
    webContents: WebContents,
  ): void {
    const active = this.activeByTurnId.get(request.turnId)
    if (!active || active.conversationId !== request.conversationId) return
    const attachment = active.controlAttachments.get(request.attachmentId)
    if (
      !attachment ||
      attachment.webContents.id !== webContents.id ||
      attachment.surfaceId !== request.surfaceId
    ) {
      warnChatSendDebug('chat-turn-service:control-detach-unknown-attachment', {
        requestId: active.requestId,
        turnId: active.turnId,
        attachmentId: request.attachmentId,
        surfaceId: request.surfaceId,
        webContentsId: webContents.id,
      })
      return
    }
    this.detachBrowserControlAttachment(
      active,
      request.attachmentId,
      webContents,
      'last-control-surface-detached',
    )
  }

  private detachBrowserControlAttachment(
    active: ActiveTurn,
    attachmentId: string,
    webContents: WebContents,
    staleReason: string,
  ): void {
    const attachment = active.controlAttachments.get(attachmentId)
    if (!attachment || attachment.webContents.id !== webContents.id) {
      warnChatSendDebug('chat-turn-service:control-attachment-detach-ignored', {
        requestId: active.requestId,
        turnId: active.turnId,
        attachmentId,
        webContentsId: webContents.id,
        attachmentFound: Boolean(attachment),
        attachmentWebContentsId: attachment?.webContents.id ?? null,
        staleReason,
      })
      return
    }
    logChatSendDebug('chat-turn-service:control-attachment-detach', {
      requestId: active.requestId,
      turnId: active.turnId,
      attachmentId,
      surfaceId: attachment.surfaceId,
      webContentsId: webContents.id,
      staleReason,
      controlAttachmentCountBefore: active.controlAttachments.size,
    })
    active.controlAttachments.delete(attachmentId)
    if (!attachment.webContents.isDestroyed()) {
      attachment.webContents.removeListener('destroyed', attachment.onDestroyed)
    }
    const remaining = [...active.controlAttachments.values()].findLast((candidate) => (
      candidate.state === 'active' && !candidate.webContents.isDestroyed()
    ))
    const outcome = resolveBrowserControlDetachOutcome({
      staleReason,
      hasRemainingActiveAttachment: Boolean(remaining),
      hostAlive: this.isTurnHostAlive(active),
    })
    if (outcome === 'reactivate-remaining' && remaining) this.activateBrowserControl(active, remaining.webContents)
    else if (outcome === 'hold-detached') this.holdBrowserControlWhileDetached(active, staleReason)
    else this.deactivateBrowserControl(active, staleReason)
    logChatSendDebug('chat-turn-service:control-attachment-detached', {
      turnId: active.turnId,
      webContentsId: webContents.id,
      subscriberCount: active.subscribers.size,
      attachmentId,
      surfaceId: attachment.surfaceId,
      controlAttachmentCount: active.controlAttachments.size,
      staleReason,
    })
  }

  /**
   * Whether a turn is owned by a given conversation. The host stamps the
   * requesting surface's own conversation id onto resume/subscribe calls, so
   * this is the gate that stops one chat surface from reading or attaching to
   * another conversation's raw turn stream.
   *
   * A live turn is checked against its in-memory owner; an ended turn against
   * the journal. An *unknown* turn (no active entry, no journal row) is allowed
   * through — resume returns nothing and subscribe reports `active: false`, so
   * there is no data to leak, and we avoid rejecting a turn that is mid-create.
   */
  private turnBelongsToConversation(turnId: string, conversationId: string): boolean {
    const active = this.activeByTurnId.get(turnId)
    if (active) return active.conversationId === conversationId
    const journalConversationId = this.journal.getTurnConversationId(turnId)
    return journalConversationId === null || journalConversationId === conversationId
  }

  /**
   * A conversation as a client that is not a chat surface reads it (the Radius
   * CLI, and through it another Mac): its turns, and the journaled events after
   * a cursor. Reading is all it does. It takes no browser control and attaches
   * no subscriber, so a reader that disconnects leaves the turn untouched and
   * can pick up again from its last cursor.
   */
  readConversationJournal(
    conversationId: string,
    after: { turnId: string; seq: number } | null,
    limit: number,
  ): ChatConversationJournalPage | null {
    const read = readConversationJournalPage(
      this.journal,
      (turnId) => this.activeByTurnId.has(turnId),
      conversationId,
      after,
      limit,
    )
    if (!read) return null
    const { events, truncated, turns } = read
    const pendingPermissions: ChatConversationJournalPage['pendingPermissions'] = []
    let activeTurnId: string | null = null
    for (const active of this.activeByTurnId.values()) {
      if (active.conversationId !== conversationId) continue
      activeTurnId = active.turnId
      for (const [permissionId, pending] of active.pendingPermissions) {
        pendingPermissions.push({
          permissionId,
          requestId: active.requestId,
          turnId: active.turnId,
          ...(pending.toolName ? { toolName: pending.toolName } : {}),
        })
      }
    }
    return { activeTurnId, events, pendingPermissions, truncated, turns }
  }

  activeTurnForConversation(
    request: BrowserShellChatTurnActiveForConversationRequest,
  ): BrowserShellChatTurnActiveForConversationResponse {
    const conversationId = request.conversationId.trim()
    if (!conversationId) return { ok: false, turnId: null, error: 'Missing conversation id.' }
    for (const active of this.activeByTurnId.values()) {
      if (active.conversationId !== conversationId) continue
      if (request.sessionId && active.request.context.identity.sessionId !== request.sessionId) continue
      return {
        ok: true,
        turnId: active.turnId,
        requestId: active.requestId,
        // Mirror the index the journal persisted for this turn (createTurn
        // defaults to 0 when the request omits one). Returning null here would
        // leave a discovery-attached surface unable to record the turn's index,
        // so a later resubmit prune could never evict its run.
        activeTurnIndex: activeTurnIndexForRequest(active.request) ?? 0,
      }
    }
    return { ok: true, turnId: null }
  }

  /**
   * Chat telemetry is a host concern recorded here, at the one point every
   * harness's turns flow through, so Pi and every runtime extension are
   * covered by default (see chat-telemetry/chat-turn-recorder.ts).
   */
  private beginTurnTelemetry(active: ActiveTurn, origin: 'user' | 'agent'): void {
    chatTurnSentryRecorder.start({ turnId: active.turnId, conversationId: active.conversationId, requestId: active.requestId, provider: active.source, model: active.modelId, startedAt: active.startedAt, trace: active.request.trace })
    chatTurnTelemetryRecorder.beginTurn({
      turnId: active.turnId,
      chatSessionId: active.request.sessionId,
      conversationId: active.conversationId,
      runId: active.runId,
      provider: active.source,
      modelId: active.modelId,
      harnessLabel: getRuntimeManagedAgentExtensionForProvider(active.source)?.metadata?.label,
      chatMode: active.request.context.runtime.chatMode === 'plan' ? 'plan' : 'agent',
      reasoningEffort: active.request.context.runtime.intelligenceLevel,
      speed: active.request.context.runtime.speed,
      origin,
      userText: latestUserTextFromRequest(active.request),
      startedAt: active.startedAt,
    })
  }

  private finishTurnTelemetry(
    active: ActiveTurn,
    status: Exclude<ChatTurnStatus, 'running'>,
    message: string | undefined,
    completedAt: number,
  ): void {
    chatTurnSentryRecorder.finish(active.turnId, status, completedAt)
    void chatTurnTelemetryRecorder.finishTurn(active.turnId, {
      status,
      message,
      completedAt,
      // Both sinks stamp active.modelId with the model each harness reports
      // per event, so by turn end this is the model actually used.
      usedModelId: active.modelId,
    })
  }

  private persistAndBroadcast(active: ActiveTurn, events: CanonicalRadiusAgentEvent[]): void {
    if (events.length === 0) return
    active.tabContext?.observe(events)
    updateBrowserHarnessCursorEvents(active.controlLease, events)
    for (const event of events) {
      noteTurnActivity(active.stall, event as { kind: string; seq?: number; status?: string; payload?: Record<string, unknown> }, turnStallContext(active), reportTurnStallToSentry)
    }
    // File-back large inline image bytes ONCE here, at the single fan-out point,
    // so BOTH the journal and the live renderer stream carry small refs instead
    // of inline base64. Previously extraction ran only inside the journal insert
    // and the ref'd copy was discarded for the broadcast, so the renderer
    // received full base64 and the active conversation's reducer held
    // screenshots resident — a primary driver of the host-renderer 4GB V8 heap
    // OOM. Idempotent: the journal insert re-running this is a no-op on refs.
    const refEvents = events.map((event) => this.journal.fileBackEventImages(event))
    this.journal.appendEvents(refEvents)
    chatTurnTelemetryRecorder.recordEvents(active.turnId, refEvents)
    chatTurnSentryRecorder.record(active.turnId, refEvents)
    const payload: BrowserShellChatTurnEventsPayload = {
      turnId: active.turnId,
      events: refEvents.map(eventForRenderers),
    }
    const delivered = this.broadcastToSubscribers(active, chatTurnEventsChannel(active.turnId), payload)
    active.deliveredPayloadCount += delivered
    logChatSendDebug('chat-turn-service:broadcast-events', {
      requestId: active.requestId,
      turnId: active.turnId,
      runId: active.runId,
      eventCount: refEvents.length,
      firstSeq: refEvents[0]?.seq ?? null,
      lastSeq: refEvents[refEvents.length - 1]?.seq ?? null,
      subscriberCount: active.subscribers.size,
      delivered,
    })
  }

  private sendEnd(active: ActiveTurn, payload: BrowserShellChatEndPayload): void {
    const delivered = this.broadcastToSubscribers(active, chatTurnEndChannel(active.turnId), payload)
    active.deliveredPayloadCount += delivered
    logChatSendDebug('chat-turn-service:send-end', {
      requestId: active.requestId,
      turnId: active.turnId,
      runId: active.runId,
      ok: payload.ok,
      reason: payload.reason ?? null,
      message: payload.message ?? null,
      subscriberCount: active.subscribers.size,
      delivered,
    })
    if (active.deliveredPayloadCount === 0) {
      // The turn ran to completion but no live renderer ever received a single
      // event or the end — the field signature of "my message shows in chat
      // but nothing responded" (surface unmounted on tab switch and never
      // resumed, window closed, subscriber leak). The events are journaled,
      // so hydration CAN still recover them; this pinpoints when the live
      // delivery path failed and for which turn.
      warnChatSendDebug('chat-turn-service:turn-output-undelivered', {
        requestId: active.requestId,
        turnId: active.turnId,
        runId: active.runId,
        conversationId: active.conversationId,
        source: active.source,
        eventsAppended: active.nextSeq - 1,
        subscriberCount: active.subscribers.size,
        originatorDestroyed: active.webContents?.isDestroyed() ?? null,
        ok: payload.ok,
        reason: payload.reason ?? null,
        elapsedMs: Date.now() - active.startedAt,
      })
    }
  }

  private sendAuthFallback(active: ActiveTurn, message: string): void {
    const payload: BrowserShellChatAuthFallbackPayload = {
      sourceChatId: active.conversationId,
      reason: 'no-stored-tokens',
      message,
    }
    const delivered = this.broadcastToSubscribers(active, CHAT_AUTH_FALLBACK_EVENT, payload)
    warnChatSendDebug('chat-turn-service:send-auth-fallback', {
      requestId: active.requestId,
      turnId: active.turnId,
      runId: active.runId,
      message,
      subscriberCount: active.subscribers.size,
      delivered,
    })
  }

  private async releaseAgentControlledTabsAtTurnEnd(active: ActiveTurn): Promise<void> {
    const context = browserHarnessContextForTurn(active.request, active.controlLease)
    const session = browserSessions.peek(context)
    if (!session) return
    await session.releaseAgentControlledTabsAtTurnEnd(context).catch((error) => {
      warnChatSendDebug('chat-turn-service:release-claimed-tabs-failed', {
        requestId: active.requestId,
        turnId: active.turnId,
        message: error instanceof Error ? error.message : String(error),
      })
    })
  }

  private disposeActiveTurn(active: ActiveTurn): void {
    // Replacement can dispose a turn before its harness ever starts. Release
    // pending steers here too, so they reject instead of waiting for readiness
    // from a runtime that will never exist.
    active.phase = 'ended'
    active.steerReadiness?.resolve()
    endTurnStall(active.stall, turnStallContext(active), reportTurnStallToSentry, 'disposed')
    logChatSendDebug('chat-turn-service:dispose-active-turn', {
      requestId: active.requestId,
      turnId: active.turnId,
      runId: active.runId,
      pendingPermissionCount: active.pendingPermissions.size,
    })
    const context = browserHarnessContextForTurn(active.request, active.controlLease)
    void this.releaseAgentControlledTabsAtTurnEnd(active)
      .finally(() => agentTabsController.releaseOwner(context))
      .catch(() => undefined)
    void active.worktreeBaselinePromise
      .then((snapshot) => disposeTurnWorktreeSnapshot(snapshot))
      .catch(() => undefined)
    clearInterval(active.heartbeat)
    this.stopDetachedBrowserControlHold(active)
    if (active.controlLeaseExpiry) clearTimeout(active.controlLeaseExpiry)
    active.controlLeaseExpiry = null
    unregisterBrowserHarnessCursorTurn(active.controlLease)
    releaseBrowserHarnessControlLease(active.controlLease)
    active.subscribers.clear()
    for (const attachment of active.observerAttachments.values()) {
      if (!attachment.webContents.isDestroyed()) {
        attachment.webContents.removeListener('destroyed', attachment.onDestroyed)
      }
    }
    active.observerAttachments.clear()
    for (const attachment of active.controlAttachments.values()) {
      if (!attachment.webContents.isDestroyed()) {
        attachment.webContents.removeListener('destroyed', attachment.onDestroyed)
      }
    }
    active.controlAttachments.clear()
    this.activeByRequestId.delete(active.requestId)
    this.activeByTurnId.delete(active.turnId)
    // Safety net: finishTurnTelemetry already popped the record on the end
    // paths; this only drops a leftover record if a turn is disposed without
    // ever reaching an end payload.
    chatTurnTelemetryRecorder.abandonTurn(active.turnId)
    chatTurnSentryRecorder.finish(active.turnId, 'cancelled')
  }
}

export const chatTurnService = new ChatTurnService()
