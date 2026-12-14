import type {
  BrowserPageAttachmentDescriptor,
  BrowserShellSurfaceMode as ContractBrowserShellSurfaceMode,
  BrowserTabContext,
  ChatAttachment,
  ChatQuoteAttachment,
  ChatMessage,
  ChatRequest,
} from '@inspector/contracts'
import type {
  AgentRunEntry,
  AgentPermissionDecisionId,
  AgentPlanProposalState,
  CanonicalRadiusAgentEvent,
  ChatTurnRenderManifest,
  RadiusReducedPlanProgress,
} from '@inspector/chat-core'
import type {
  PiCodexIntelligenceLevel,
  PiCodexSpeed,
} from '@shared/pi/codex-runtime-settings'
import type { BrowserShellWorkspaceKind } from '@shared/worktrees/contracts'
import type { HarnessFailureDetails } from './harness-failure'

export const CHAT_PREWARM_CHANNEL = 'browser-shell:agent-chat:prewarm'
export const CHAT_PICK_PROJECT_DIRECTORY_CHANNEL = 'browser-shell:agent-chat:pick-project-directory'
export const CHAT_PICK_FILES_CHANNEL = 'browser-shell:agent-chat:pick-files'
export const CHAT_PERMISSION_REPLY_CHANNEL = 'browser-shell:agent-chat:permission-reply'
export const CHAT_SET_PERMISSION_MODE_CHANNEL = 'browser-shell:agent-chat:set-permission-mode'
export const CHAT_QUESTION_RESOLVE_CHANNEL = 'browser-shell:agent-chat:question-resolve'
export const CHAT_PLAN_REPLY_CHANNEL = 'browser-shell:agent-chat:plan-reply'
export const CHAT_AUTH_FALLBACK_EVENT = 'browser-shell:agent-chat:auth-fallback'
export const BROWSER_SHELL_CLIPBOARD_READ_TEXT_CHANNEL = 'browser-shell:clipboard:read-text'
export const BROWSER_SHELL_CLIPBOARD_WRITE_TEXT_CHANNEL = 'browser-shell:clipboard:write-text'
export const BROWSER_SHELL_SAVE_TEXT_FILE_CHANNEL = 'browser-shell:file:save-text'

export const CHAT_TURN_START_CHANNEL = 'browser-shell:chat.turn.start'
export const CHAT_TURN_CONTINUE_CHANNEL = 'browser-shell:chat.turn.continue'
export const CHAT_TURN_RESUME_CHANNEL = 'browser-shell:chat.turn.resume'
export const CHAT_TURN_HYDRATE_CHANNEL = 'browser-shell:chat.turn.hydrate'
export const CHAT_BLOB_GET_CHANNEL = 'browser-shell:chat.blob.get'
export const CHAT_TURN_CANCEL_CHANNEL = 'browser-shell:chat.turn.cancel'
export const CHAT_CONVERSATION_CANCEL_CHANNEL = 'browser-shell:chat.conversation.cancel'
export const CHAT_TURN_STEER_CHANNEL = 'browser-shell:chat.turn.steer'
export const CHAT_TURN_SUBSCRIBE_CHANNEL = 'browser-shell:chat.turn.subscribe'
export const CHAT_TURN_UNSUBSCRIBE_CHANNEL = 'browser-shell:chat.turn.unsubscribe'
export const CHAT_TURN_CONTROL_ATTACH_CHANNEL = 'browser-shell:chat.turn.control-attach'
export const CHAT_TURN_CONTROL_DETACH_CHANNEL = 'browser-shell:chat.turn.control-detach'
export const CHAT_TURN_ACTIVE_FOR_CONVERSATION_CHANNEL = 'browser-shell:chat.turn.active-for-conversation'
export const CHAT_TURN_RESUME_ADVICE_CHANNEL = 'browser-shell:chat.turn.resume-advice'
export const CHAT_TURN_RESUME_WARNING_DISMISS_CHANNEL = 'browser-shell:chat.turn.resume-warning-dismiss'
export const CHAT_CONVERSATION_TITLE_UPDATED_EVENT = 'browser-shell:chat.conversation.title-updated'
export const CHAT_SUBAGENTS_GET_CHANNEL = 'browser-shell:chat.codex-subagents.get'
export const CHAT_SUBAGENT_MESSAGE_SEND_CHANNEL = 'browser-shell:chat.subagent-message.send'
export type { SendSubagentMessage } from '@inspector/chat-core'
export type BrowserShellSubagentMessageRequest = Parameters<import('@inspector/chat-core').SendSubagentMessage>[0]
export type { SubagentsResponse, SubagentSummary, SubagentDetail } from '@inspector/chat-core'
export type BrowserShellChatSubagentsGetRequest = { conversationId: string; threadId?: string }

export const CHAT_BACKGROUND_TASKS_GET_CHANNEL = 'browser-shell:chat.background-tasks.get'
export const CHAT_BACKGROUND_TASKS_CHANGED_EVENT = 'browser-shell:chat.background-tasks.changed'
export const CHAT_BACKGROUND_TASK_STOP_CHANNEL = 'browser-shell:chat.background-task.stop'

export const chatTurnEventsChannel = (turnId: string): string =>
  `browser-shell:chat.turn.events:${turnId}`
export const chatTurnEndChannel = (turnId: string): string =>
  `browser-shell:chat.turn.end:${turnId}`
/**
 * Push channel for turns the renderer did not start — today only agent-initiated
 * turns (a Claude Code background task finished and its follow-up is streaming).
 * Broadcast to every window; surfaces filter by conversation id and attach via
 * the normal subscribe path.
 */
export const chatConversationTurnStartedChannel = (conversationId: string): string =>
  `browser-shell:chat.conversation.turn-started:${conversationId}`

export interface BrowserShellChatTurnStartedPayload {
  conversationId: string
  sessionId: string
  turnId: string
  requestId: string
  activeTurnIndex: number
  source: string
  /** Why the turn exists without a user message. */
  reason: 'task-notification' | 'auto-continuation'
}

export type BrowserShellChatConversationTitleSource =
  | 'harness-native'
  | 'harness-generated'
  | 'harness-preview'
  | (string & {})

export type BrowserShellChatConversationTitleReplacePolicy =
  | 'if-generic'
  | 'if-not-user'
  | 'always'

export interface BrowserShellChatConversationTitleUpdatedPayload {
  conversationId: string
  title: string
  source: BrowserShellChatConversationTitleSource
  replacePolicy: BrowserShellChatConversationTitleReplacePolicy
  provider: BrowserShellRuntimeProvider
  harnessId: string
  requestId: string
}

export const PI_RUNTIME_PROVIDER_ID = 'pi' as const
export const CODEX_BRIDGE_RUNTIME_PROVIDER_ID = 'codex-bridge' as const
export const CLAUDE_CODE_RUNTIME_PROVIDER_ID = 'claude-code' as const
export const CURSOR_RUNTIME_PROVIDER_ID = 'cursor' as const

export type BrowserShellRuntimeProvider =
  | typeof PI_RUNTIME_PROVIDER_ID
  | typeof CODEX_BRIDGE_RUNTIME_PROVIDER_ID
  | typeof CLAUDE_CODE_RUNTIME_PROVIDER_ID
  | typeof CURSOR_RUNTIME_PROVIDER_ID
  | (string & {})
export type BrowserShellChatMode = 'agent' | 'plan'

export type BrowserShellChatQuoteAttachment = ChatQuoteAttachment
export type BrowserShellSurfaceMode = ContractBrowserShellSurfaceMode

/**
 * Coarse permission policy chosen by the user for the conversation.
 *
 * - `auto-approve`: approval requests are handled automatically when the
 *   underlying harness supports it (for example, Codex native auto-review).
 * - `ask`: every write/exec tool that the underlying agent gates is
 *   surfaced to the renderer and waits for an explicit allow/deny.
 * - `default`: the Pi harness chooses its default permission behavior.
 * - `bypass`: stronger than `auto-approve` — the harness's own permission
 *   layer is disabled too (Claude Code `bypassPermissions`, Codex
 *   `approvalPolicy: never` + `sandbox: danger-full-access`).
 */
export type BrowserShellPermissionMode = 'auto-approve' | 'auto-accept-edits' | 'ask' | 'default' | 'bypass'

/**
 * User reply to a single permission prompt. Provider-agnostic.
 *
 * Aliased to `AgentPermissionDecisionId` so the renderer's tool card
 * (which already uses the chat-core type) and the IPC payload share a
 * single source of truth. The router asserts the equivalence at
 * `permission-router.ts`.
 */
export type BrowserShellPermissionDecision = AgentPermissionDecisionId

export interface BrowserShellPermissionReplyPayload {
  /** Host-stamped for scoped child permission replies. */
  conversationId?: string
  /** Original chat-start request id; lets main route to the right runner. */
  requestId: string
  /** Provider-supplied permission identifier from the prompt event. */
  permissionId: string
  decision: BrowserShellPermissionDecision
  /** Optional user guidance for deny flows, when the provider supports it. */
  guidance?: string
  /**
   * Question-card replies (`AgentPermissionRequest.kind === 'question'`):
   * exact question text → chosen answer. Multi-select answers are joined
   * with `', '`, matching the Claude Code SDK's answers contract.
   */
  answers?: Record<string, string>
}

/** Acknowledges that a permission/question reply reached its owning harness. */
export type BrowserShellPermissionReplyResponse =
  | { ok: true }
  | { ok: false; error: string }

/** Resolves a nonblocking assistant question after native input delivery or dismissal. */
export interface BrowserShellQuestionResolvePayload {
  conversationId: string
  turnId: string
  itemId: string
  resolution: 'answered' | 'dismissed'
}

/** Provider-neutral plan reply relayed to the proposal's originating harness. */
export interface BrowserShellPlanReplyPayload {
  proposalId: string
  requestId: string
  conversationId: string
  provider: BrowserShellRuntimeProvider
  actionId: string
  markdown: string
  guidance?: string
  editedMarkdown?: string
}

export type BrowserShellPlanReplyContinuation =
  | {
      kind: 'current-turn'
      chatMode: BrowserShellChatMode
    }
  | {
      kind: 'next-turn'
      chatMode: BrowserShellChatMode
      message: string
    }
  | { kind: 'none' }

export type BrowserShellPlanReplyResponse =
  | {
      ok: true
      resolution: Exclude<AgentPlanProposalState, 'awaiting-response' | 'cancelled'>
      continuation: BrowserShellPlanReplyContinuation
    }
  | { ok: false; error: string }

export interface BrowserShellSaveTextFileRequest {
  defaultPath?: string
  content: string
}

export type BrowserShellSaveTextFileResponse =
  | { success: true; path: string }
  | { success: false; canceled?: boolean; error?: string }

export interface BrowserShellRuntimeSelection {
  provider: BrowserShellRuntimeProvider
  model: string
  /**
   * Optional auth/config lane used by full harnesses. Codex currently uses its
   * native config lane (`codex-config`) while the runtime provider remains
   * `codex-bridge`.
   */
  credentialSource?: string
  intelligenceLevel: PiCodexIntelligenceLevel
  speed: PiCodexSpeed
  agentExecutionMode: 'project' | 'no-project-browsing'
  /**
   * Radius chat surface mode. Defaults to `'agent'`; `'plan'` is honored by
   * the Pi runtime.
   */
  chatMode?: BrowserShellChatMode
  /**
   * Optional. Defaults to `'auto-approve'` for backwards compatibility
   * with conversations created before the dropdown shipped.
   */
  permissionMode?: BrowserShellPermissionMode
  /**
   * Monotonic conversation-local version for runtime selection changes.
   * Host surfaces use this to distinguish a real selection refresh from
   * unrelated context snapshots.
   */
  revision?: number
}

export interface BrowserShellChatIdentity {
  browserTabId: number
  conversationId: string
  sessionId: string
  scopeId: string
  profileId?: string | null
  projectPath?: string | null
  projectLabel?: string | null
  workspaceKind?: BrowserShellWorkspaceKind | null
  workspaceId?: string | null
  sourceProjectPath?: string | null
  browsingSessionId?: string | null
  workspaceRootPath?: string | null
  persistenceRootPath: string
  cwdPath?: string
}

export interface BrowserShellBrowserViewContext {
  /** Stable id for the current browser view. Currently derived from the active TabSlot. */
  id: string
  /** Renderer TabSlot id that owns the visible browser view. */
  slotId: string
  /** Focused/primary tab within this browser view. */
  focusedBrowserTabId?: number | null
  /** All browser tabs currently visible in this browser view, e.g. every split pane. */
  visibleBrowserTabIds: number[]
}

export interface BrowserShellChatContextPayload {
  identity: BrowserShellChatIdentity
  runtime: BrowserShellRuntimeSelection
  surfaceMode?: BrowserShellSurfaceMode
  currentBrowserTab?: BrowserTabContext
  /** Browser tabs currently visible to the user in the active browser view/split. */
  visibleBrowserTabs?: BrowserTabContext[]
  browserViewContext?: BrowserShellBrowserViewContext
  openBrowserTabs: BrowserTabContext[]
  attachedPages?: BrowserPageAttachmentDescriptor[]
  browserUrl?: string
  capabilities?: {
    images?: boolean
    attachments?: boolean
    pdfs?: boolean
    mcp?: boolean
    skills?: boolean
    checkpoints?: boolean
  }
}

export interface BrowserShellChatStartRequest {
  /** Validated trace context; never provider credentials or user content. */
  trace?: { sentryTrace?: string; baggage?: string }
  requestId: string
  conversationId: string
  sessionId: string
  chatTitle?: string
  context: BrowserShellChatContextPayload
  request: ChatRequest<ChatMessage>
}

export type BrowserShellChatTurnStartRequest = BrowserShellChatStartRequest

export interface BrowserShellChatTurnStartResponse {
  ok: boolean
  turnId?: string
  requestId?: string
  /** Index main assigned to the turn; may exceed the renderer's proposal. */
  activeTurnIndex?: number
  events?: CanonicalRadiusAgentEvent[]
  error?: string
}

export interface BrowserShellChatTurnEventsPayload {
  turnId: string
  events: CanonicalRadiusAgentEvent[]
}

export interface BrowserShellChatTurnResumeRequest {
  turnId: string
  afterSeq: number
  /**
   * The conversation the requesting surface is bound to. Stamped by the host
   * bridge from the surface's own URL (never trusted from the surface itself).
   * When present, main refuses to return events for a turn that belongs to a
   * different conversation, so one surface cannot read another's raw stream.
   */
  conversationId?: string
}

export interface BrowserShellChatTurnResumeResponse {
  ok: boolean
  events: CanonicalRadiusAgentEvent[]
  end?: BrowserShellChatEndPayload
  error?: string
}

export interface BrowserShellChatTurnSubscribeRequest {
  turnId: string
  /**
   * The conversation the requesting surface is bound to (host-stamped, see
   * {@link BrowserShellChatTurnResumeRequest}). When present, main only attaches
   * the subscriber if the turn belongs to that conversation.
   */
  conversationId?: string
  /** Exact attachment granted by main; required when releasing that attachment. */
  subscriptionId?: string
}

export interface BrowserShellChatTurnSubscribeResponse {
  ok: boolean
  /** True when the turn is still live in main; false when it already ended (resume from journal to backfill). */
  active: boolean
  /** Opaque attachment id returned for an active subscription. */
  subscriptionId?: string
  error?: string
}

export interface BrowserShellChatTurnControlAttachRequest {
  turnId: string
  /** Host-stamped conversation identity used to authorize the attachment. */
  conversationId: string
  /** Stable identity of the mounted chat surface requesting browser control. */
  surfaceId: string
}

export interface BrowserShellChatTurnControlDetachRequest extends BrowserShellChatTurnControlAttachRequest {
  /** Exact control attachment granted by main. */
  attachmentId: string
}

export interface BrowserShellChatTurnControlAttachResponse {
  ok: boolean
  /** True when the turn is still live in main; false when it already ended. */
  active: boolean
  attachmentId?: string
  error?: string
}

export interface BrowserShellChatTurnActiveForConversationRequest {
  conversationId: string
  sessionId?: string
}

export interface BrowserShellChatTurnActiveForConversationResponse {
  ok: boolean
  turnId: string | null
  requestId?: string | null
  activeTurnIndex?: number | null
  error?: string
}

export interface BrowserShellChatTurnHydrateRequest {
  conversationId: string
  /**
   * Requested recent-turn page size. Main clamps this to its hard maximum;
   * omitting it uses the default bounded page rather than loading everything.
   */
  recentTurnLimit?: number
  /** Only hydrate turns whose transcript index is lower than this cursor. */
  beforeTurnIndex?: number
  /** Select one exact turn instead of walking an older-page cursor. */
  turnIndex?: number
  /** Return a reduced rich transcript projection instead of its raw events. */
  projectionOnly?: boolean
  /** Hard ceiling on event rows admitted to this hydration page. */
  maxEventCount?: number
  /** Hard ceiling on UTF-8 bytes admitted from persisted event JSON. */
  maxPayloadBytes?: number
}

/**
 * Every renderer hydration path uses these bounds. Main clamps requests to
 * them as well, so a stale or compromised surface cannot accidentally request
 * an unbounded historical object graph.
 */
export const CHAT_TURN_HYDRATE_MAX_RECENT_TURNS = 20
export const CHAT_TURN_HYDRATE_MAX_EVENT_COUNT = 10_000
export const CHAT_TURN_HYDRATE_MAX_PAYLOAD_BYTES = 8 * 1024 * 1024
/** Larger one-turn ceiling used only for random-access viewport projection. */
export const CHAT_TURN_VIEWPORT_MAX_EVENT_COUNT = 20_000
// This is an I/O/CPU admission budget, not a retained-memory budget: viewport
// projection parses one SQLite row at a time in main and never builds a raw
// event array. It intentionally covers the largest observed pathological turn
// (~47 MB) while keeping a hard ceiling on corrupted/runaway journals.
export const CHAT_TURN_VIEWPORT_MAX_PAYLOAD_BYTES = 64 * 1024 * 1024
export const CHAT_TURN_VIEWPORT_PROJECTION_MAX_RUNS = 32
export const CHAT_TURN_VIEWPORT_PROJECTION_MAX_ITEMS = 2_000
export const CHAT_TURN_VIEWPORT_PROJECTION_MAX_STRING_CHARS = 4_000_000

export interface BrowserShellChatTurnHydratedTurn {
  turnId: string
  requestId: string
  status: 'running' | 'completed' | 'failed' | 'cancelled'
  model: string
  activeTurnIndex: number
  createdAt: number
  completedAt?: number
  error?: string
  events: CanonicalRadiusAgentEvent[]
  /** Present for projection-only viewport requests. */
  agentRuns?: AgentRunEntry[]
  /** Present for projection-only viewport requests. */
  planProgress?: RadiusReducedPlanProgress[]
  /** String-free structural geometry for a pending historical render. */
  renderManifest?: ChatTurnRenderManifest
  /** Approximate renderer-retained bytes for byte-budgeted projection caching. */
  projectionRetainedBytesEstimate?: number
  end?: BrowserShellChatEndPayload
}

export interface BrowserShellChatTurnHydrateResponse {
  ok: boolean
  turns: BrowserShellChatTurnHydratedTurn[]
  /** Total turns that exist on disk (>= turns.length when hydration was capped). */
  totalTurns?: number
  /** Number of event JSON rows admitted and parsed for this page. */
  hydratedEventCount?: number
  /** UTF-8 bytes admitted and parsed for this page. */
  hydratedPayloadBytes?: number
  /** True when an older turn page remains on disk. */
  hasEarlierTurns?: boolean
  /** Cursor for the next older page. */
  oldestHydratedTurnIndex?: number
  /** Rows observed but excluded by event/byte limits or invalid JSON. */
  omittedEventCount?: number
  error?: string
}

export interface BrowserShellChatResumeAdviceRequest {
  conversationId: string
  /** Runtime provider the send would use (e.g. 'claude-code'). */
  provider: BrowserShellRuntimeProvider
}

/** Live Claude Agent SDK task state. This is runtime truth, not transcript history. */
export interface BrowserShellChatBackgroundTask {
  taskId: string
  provider: 'claude-code'
  description: string
  kind?: string
  isSubagent: boolean
  startedAt: number
  lastActivity?: string
}

export interface BrowserShellChatBackgroundTasksGetRequest {
  conversationId: string
}

export interface BrowserShellChatBackgroundTasksSnapshot {
  conversationId: string
  tasks: BrowserShellChatBackgroundTask[]
}

export interface BrowserShellChatBackgroundTasksGetResponse extends BrowserShellChatBackgroundTasksSnapshot {
  ok: boolean
  error?: string
}

export interface BrowserShellChatBackgroundTaskStopRequest {
  conversationId: string
  /** SDK task id (the row's `backgroundTaskId` arg), not the tool_use id. */
  taskId: string
}

/**
 * Outcome of a per-task stop from the live background-tasks tray.
 * 'stopped'/'completed'/'failed' are the registry's terminal truth (a task
 * finishing on its own while the stop was in flight reports what actually
 * happened); 'unreachable' means no live session tracks the task (restarted
 * since launch); 'timeout' means the stop was sent but never confirmed.
 */
export interface BrowserShellChatBackgroundTaskStopResponse {
  status: 'stopped' | 'completed' | 'failed' | 'unreachable' | 'timeout'
  error?: string
}

/**
 * Pre-send advice for resuming a stale conversation. Mirrors the Claude Code
 * CLI's stale-session warning: `warn` is true when the conversation has been
 * idle past the harness's staleness threshold, the estimated transcript size
 * crosses the token threshold, and the harness would bill the resume against
 * subscription usage limits.
 */
export interface BrowserShellChatResumeAdviceResponse {
  warn: boolean
  /** Minutes since the conversation's last message; present when `warn`. */
  idleMinutes?: number
  /** Rough transcript token estimate; present when `warn`. */
  estimatedTokens?: number
  /**
   * Slash command that compacts the session before resuming (e.g. '/compact').
   * Absent when the harness has no summarize-first affordance.
   */
  summarizeCommand?: string
  error?: string
}

export interface BrowserShellChatResumeWarningDismissRequest {
  provider: BrowserShellRuntimeProvider
}

export interface BrowserShellChatResumeWarningDismissResponse {
  ok: boolean
  error?: string
}

export interface BrowserShellChatBlobGetRequest {
  refId: string
}

export interface BrowserShellChatBlobGetResponse {
  ok: boolean
  mimeType?: string
  /** Base64-encoded image bytes when `ok`. */
  base64?: string
  error?: string
}

export interface BrowserShellChatTurnContinueRequest {
  turnId: string
}

export interface BrowserShellChatTurnContinueResponse {
  ok: boolean
  error?: string
}

export interface BrowserShellChatTurnCancelRequest {
  turnId?: string
  requestId?: string
}

/**
 * Stop everything running in a conversation. The composer's stop button only
 * knows the chat, and the live turn may be agent-initiated (never started by
 * the renderer) or replaced since the press — cancel by conversation, not turn.
 */
export interface BrowserShellChatConversationCancelRequest {
  conversationId: string
}

export interface BrowserShellChatTurnSteerRequest {
  turnId: string
  requestId: string
  message: string
  /** Stable user-message identity for concurrent/retried delivery to this turn. */
  clientMessageId?: string
  images?: Array<{ type: 'image'; data: string; mimeType: string }>
  /** Non-image files are prepared as readable references before harness delivery. */
  attachments?: ChatAttachment[]
}

export interface BrowserShellChatTurnSteerResponse {
  ok: boolean
  error?: string
}

export interface BrowserShellChatPrewarmRequest {
  conversationId: string
  sessionId: string
  chatTitle?: string
  identity: BrowserShellChatIdentity
  runtime: BrowserShellRuntimeSelection
}

export interface BrowserShellChatPrewarmResponse {
  success: boolean
  alreadyWarmed: boolean
  error?: string
}

export type BrowserShellPickProjectDirectoryResponse =
  | { success: true; path: string }
  | { success: false; path: null }

export type BrowserShellPickFilesResponse =
  | { success: true; paths: string[]; attachments?: ChatAttachment[]; imageAttachments?: ChatAttachment[] }
  | { success: false; paths: [] }

export interface BrowserShellChatEndPayload {
  /** Set by main after capturing the terminal failure, never an SDK message. */
  reportedRunId?: string
  ok: boolean
  reason?: 'completed' | 'aborted' | 'error' | 'unsupported-runtime'
  message?: string
  durationMs?: number
  harnessFailure?: HarnessFailureDetails
}

export interface BrowserShellChatAuthFallbackPayload {
  sourceChatId: string
  reason:
    | 'no-stored-tokens'
    | 'token-store-unreadable'
    | 'refresh-token-missing'
    | 'refresh-failed'
    | 'refresh-expired'
    | 'token-lookup-failed'
    | 'anonymous-limit-exhausted'
  message: string
}
