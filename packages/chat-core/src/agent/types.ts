/**
 * Agent Types - Normalized event types for multi-adapter support
 * 
 * These types provide a common interface that all agent adapters must normalize to,
 * enabling plug-and-play support for different agents (Cursor, Claude Code, Codex, etc.)
 */

import type { SystemNoticeLevel } from '@inspector/contracts'

// ============================================================================
// Normalized Agent Event Types
// ============================================================================

/**
 * Base fields present on all agent events
 */
export interface AgentEventBase {
  /** Event type identifier */
  type: AgentEventType
  /** Optional subtype for further classification */
  subtype?: string
  /** Unique run identifier for grouping events */
  runId: string
  /** Timestamp in milliseconds */
  timestampMs?: number
  /** Original raw event (for adapter-specific processing) */
  raw?: unknown
  /** Adapter that produced this event (for adapter-specific UI behavior) */
  __adapter?: string
}

/**
 * Known event types across all agent implementations
 */
export type AgentEventType =
  | 'question_resolved'
  | 'thinking'
  | 'assistant'
  | 'tool_call'
  | 'context'
  | 'result'
  | 'system'
  | 'error'
  | 'log'
  | 'unknown'

/**
 * Thinking event - agent's internal reasoning
 */
export interface AgentThinkingEvent extends AgentEventBase {
  type: 'thinking'
  subtype: 'started' | 'delta' | 'completed'
  text: string
}

/**
 * Assistant event - text output from the agent
 */
export interface AgentAssistantEvent extends AgentEventBase {
  type: 'assistant'
  text: string
  /** Unique identifier for this model call/segment */
  modelCallId?: string
  /** Whether this is the final output for this segment */
  isFinal: boolean
  /** Provider message purpose; segment completion alone does not end the work phase. */
  phase?: 'commentary' | 'partial_answer' | 'final_answer'
  delivery?: 'async'
  /** Provider item start, when available before the first text delta. */
  startedAtMs?: number
  /** Memory files that informed this assistant message, parsed from hidden citation tags. */
  memoryCitation?: AgentMemoryCitation
  /** Nonblocking questions delivered as assistant messages. */
  asyncQuestions?: AgentQuestion[]
}

export interface AgentMemoryCitationEntry {
  path: string
  lineStart: number
  lineEnd: number
  note: string
}

export interface AgentMemoryCitation {
  entries: AgentMemoryCitationEntry[]
  threadIds: string[]
  basePath?: string
}

/**
 * Provider-agnostic decision the user can take on a permission prompt.
 * Maps to: OpenCode's `'once' | 'always' | 'reject'`, Claude's
 * `PermissionResult` allow/deny, and Codex's `ReviewDecision`.
 */
export type AgentPermissionDecisionId = 'allow_once' | 'allow_always' | 'deny'

export interface AgentPermissionDecisionOption {
  id: AgentPermissionDecisionId
  /** Human-readable label, e.g. "Allow once" or "Always allow" */
  label: string
  /**
   * Optional supporting copy (e.g. "Adds `Edit` to allowlist for this
   * workspace"). Renderers may surface this as a tooltip.
   */
  description?: string
}

/** One choice offered for an {@link AgentQuestion}. */
export interface AgentQuestionOption {
  /** Display text, concise (1–5 words). */
  label: string
  /** What choosing this option means; renderers may show it as a tooltip. */
  description?: string
}

/**
 * One question in a blocking question prompt (e.g. Claude Code's
 * `AskUserQuestion` tool). Rendered by the question card variant of the
 * permission prompt.
 */
export interface AgentQuestion {
  /** Full question text. */
  question: string
  /** Stable provider key for replies; defaults to the exact question text. */
  answerKey?: string
  /** Very short chip/tab label (providers constrain it, e.g. ≤12 chars). */
  header: string
  /**
   * Provider-supplied choices (typically 2–4). Renderers append their
   * own free-text "Other" affordance; providers never include one.
   */
  options: AgentQuestionOption[]
  /** Allow choosing multiple options; answers are comma-joined. */
  multiSelect?: boolean
  /** Mask free-text entry and prevent the answer from being journaled. */
  isSecret?: boolean
}

/**
 * Permission prompt the agent is blocked on. Surfaced as part of a
 * pending `tool_call` so the existing tool-card renderer can light up
 * an approval affordance without introducing a new event type.
 */
export interface AgentPermissionRequest {
  /** Provider-supplied id used to reply to the prompt. */
  permissionId: string
  /**
   * Chat-start request id this prompt belongs to. Carried inline so
   * the renderer can echo it back on the reply IPC without consulting
   * external state (the router uses it as a guard against stale
   * replies arriving after a turn has been replaced).
   */
  requestId: string
  /** Adapter id of the agent that emitted the prompt. */
  provider: 'opencode' | 'claude-code' | 'codex' | 'cursor' | 'pi' | 'gemini-cli' | 'antigravity' | (string & {})
  /** One-line summary, e.g. "Run `npm install`" or "Edit `src/app.ts`". */
  summary: string
  /** Free-form details the renderer can show inline (cwd, command, etc.). */
  details?: {
    command?: string
    cwd?: string
    files?: string[]
    reason?: string
    /** Native MCP confirmation. Uses the shared permission reply channel. */
    mcp?: {
      serverName: string
      arguments?: Record<string, unknown>
    }
  }
  /** Available decisions, in display order. */
  decisions: AgentPermissionDecisionOption[]
  /** Default to decline and disable the global one-key approval shortcut. */
  defaultToNo?: boolean
  /**
   * Discriminates the blocking-interaction card. Absent or
   * `'permission'` renders the approval card (back-compat with
   * journaled events); `'question'` renders the question card and
   * expects `answers` on the reply payload.
   */
  kind?: 'permission' | 'question'
  /** The questions to ask; present when `kind === 'question'`. */
  questions?: AgentQuestion[]
}

/** How a native harness pauses (or does not pause) while a plan is reviewed. */
export type AgentPlanInteraction = 'blocking-current-turn' | 'after-turn'

/** Durable state carried by the plan tool row and updated when the user replies. */
export type AgentPlanProposalState =
  | 'awaiting-response'
  | 'accepted'
  | 'revision-requested'
  | 'dismissed'
  | 'cancelled'

export type AgentPlanActionIntent = 'accept' | 'revise' | 'dismiss'

/** A harness-declared action. The renderer treats the id as opaque. */
export interface AgentPlanAction {
  id: string
  label: string
  intent: AgentPlanActionIntent
  description?: string
  requiresGuidance?: boolean
  primary?: boolean
}

/**
 * Provider-neutral review contract attached to a `kind: 'plan'` tool row.
 * The originating harness owns the action semantics and continuation; Radius only
 * persists, renders, and relays the selected action.
 */
export interface AgentPlanProposal {
  proposalId: string
  requestId: string
  provider: string
  interaction: AgentPlanInteraction
  state: AgentPlanProposalState
  actions: AgentPlanAction[]
}

/** Completed blocking question history, retained after the live prompt closes. */
export interface AgentQuestionResponse {
  questions: AgentQuestion[]
  answers: Record<string, string>
}

/**
 * Tool call event - agent invoking a tool
 */
export interface AgentToolCallEvent extends AgentEventBase {
  type: 'tool_call'
  subtype: 'pending' | 'started' | 'streaming' | 'completed' | 'skipped' | 'cancelled' | 'label_update' | 'thinking_delta' | 'text_delta'
  /** Unique call identifier */
  callId: string
  /** Tool name/key (e.g., 'grep', 'read', 'edit') */
  toolName: string
  /** Human-readable label for the tool */
  toolLabel: string
  /**
   * The adapter deliberately re-labeled this call: apply `toolLabel` to the
   * existing item. Without this flag, started/completed re-emits never touch
   * labels — an event with a defaulted label must not stomp good text.
   */
  labelAuthoritative?: boolean
  questionResponse?: AgentQuestionResponse
  /** Tool arguments */
  args?: Record<string, unknown>
  /** Project root associated with this tool call, when the host provides one. */
  projectPath?: string
  /** Tool result (for completed events) */
  result?: unknown
  /** Streaming output delta (for streaming events) */
  streamingOutput?: string
  /** Thinking text delta (for thinking_delta events from child sessions) */
  thinkingDelta?: string
  /** Text delta (for text_delta events from child sessions) */
  textDelta?: string
  /** Whether this tool requires user approval before running (for pending events) */
  requiresApproval?: boolean
  /**
   * When set, the tool is paused awaiting an explicit user decision. The
   * runner emits a `subtype: 'started'` (or `'cancelled'`) event once
   * the user replies, dispelling this card.
   */
  permissionRequest?: AgentPermissionRequest
  /** Native plan review metadata, present only on authored plan rows. */
  planProposal?: AgentPlanProposal
  /**
   * Structured tool metadata - canonical source of truth for tool classification.
   * When present, UI should use this instead of regex-based detection.
   * Populated by adapters at normalization time.
   */
  tool?: ToolMetadata
}

/**
 * Context event - provider-authoritative context window telemetry.
 *
 * Local token counting is still useful as a fallback, but providers/agent
 * runtimes know the exact prompt envelope, tokenizer, hidden tool/system
 * overhead, cache behavior, and post-compaction state. When this event is
 * present, UI should prefer it for context-window display.
 */
export interface AgentContextEvent extends AgentEventBase {
  type: 'context'
  subtype: 'updated'
  /** Exact context tokens currently used, when reported by the runtime. */
  usedTokens?: number
  /** Exact model context-window limit, when reported by the runtime. */
  maxTokens?: number
  /** Prompt/input tokens for the provider call that produced this update. */
  inputTokens?: number
  /** Completion/output tokens for the provider call that produced this update. */
  outputTokens?: number
  /** Provider cache read/write tokens for the call, when available. */
  cachedTokens?: number
  /** Indicates whether used/max token counts came from the runtime/provider. */
  contextSource: 'provider'
}

/**
 * Result event - signals end of a run
 */
export interface AgentResultEvent extends AgentEventBase {
  type: 'result'
  /** Exit code if applicable */
  exitCode?: number
}

/**
 * System event - system-level notifications
 */
export interface AgentSystemEvent extends AgentEventBase {
  type: 'system'
  level: SystemNoticeLevel
  message: string
  display?: 'notice' | 'status'
  presentation?: 'stopped' | 'provider-backoff' | 'reconnecting' | 'steering'
  details?: Record<string, unknown>
}

/**
 * Error event - errors during agent execution
 */
export interface AgentErrorEvent extends AgentEventBase {
  type: 'error'
  message: string
  details?: Record<string, unknown>
}

/**
 * Log event - stdout/stderr output
 */
export interface AgentLogEvent extends AgentEventBase {
  type: 'log'
  text: string
  source: 'stdout' | 'stderr' | string
}

/**
 * Unknown event - for forward compatibility
 */
export interface AgentUnknownEvent extends AgentEventBase {
  type: 'unknown'
  originalType: string
}

/**
 * Union of all normalized agent events
 */
export interface AgentQuestionResolvedEvent extends AgentEventBase {
  type: 'question_resolved'
  itemId: string
  resolution: 'answered' | 'dismissed'
}

export type AgentEvent =
  | AgentQuestionResolvedEvent
  | AgentThinkingEvent
  | AgentAssistantEvent
  | AgentToolCallEvent
  | AgentContextEvent
  | AgentResultEvent
  | AgentSystemEvent
  | AgentErrorEvent
  | AgentLogEvent
  | AgentUnknownEvent

// ============================================================================
// Tool Types
// ============================================================================

/**
 * The semantic tool vocabulary — the harness ABI.
 *
 * This union (together with `ToolMetadata`) is the contract between agent
 * harness normalizers and the host chat pipeline. Normalizers classify each
 * harness-native tool into a kind ONCE at their boundary; the processor and
 * renderer branch only on kinds and metadata flags, never on harness tool
 * names. A harness added as an extension gets full transcript behavior by
 * declaring kinds — no host edits.
 *
 * The union is append-only: removing or repurposing a kind breaks journaled
 * transcripts and external harnesses.
 *
 * Work kinds classify what the tool does (grep/read/edit/write/ls/terminal/
 * browser/search/todos). Row-semantics kinds select dedicated transcript
 * behavior:
 * - `subagent`: one-line brand row; standalone (never absorbed into "Ran …"
 *   batches); anchors in creation order when `background` is set.
 * - `compaction`: context-compaction status row / divider.
 * - `skill`: skill-load row; explore-like.
 * - `plan`: plan lifecycle or plan-document row (enter/exit plan mode,
 *   authored plan documents); standalone.
 * - `question`: a question the agent asked the user; renders like a subagent
 *   row with the harness mark.
 */
export type ToolKind =
  | 'grep'
  | 'read'
  | 'edit'
  | 'write'
  | 'ls'
  | 'terminal'
  | 'browser'
  | 'search'
  | 'todos'
  | 'subagent'
  | 'compaction'
  | 'skill'
  | 'plan'
  | 'question'
  | 'unknown'

/**
 * Tool protocol - how the tool is invoked
 * 
 * - native: Built-in tool native to the agent (Read, Write, Grep, etc.)
 * - bash: Shell command execution via Bash/Shell tool
 * - mcp: Model Context Protocol external tool
 * - web: Web/browser operations (fetch, search)
 * - codex_wrapper: Codex SDK wrapper tool (e.g., CodexMcpTool, CodexCommandExec)
 * - opencode_wrapper: OpenCode SDK wrapper tool (e.g., CallMcpTool)
 */
export type ToolProtocol =
  | 'native'
  | 'bash'
  | 'mcp'
  | 'web'
  | 'codex_wrapper'
  | 'opencode_wrapper'

/**
 * MCP tool metadata - populated when protocol is 'mcp'
 */
export interface McpToolInfo {
  /** The MCP server identifier (e.g., 'vercel', 'github') */
  serverId: string
  /** The actual MCP tool name (e.g., 'list_teams', 'create_issue') */
  toolName: string
}

export interface BrowserToolTargetInfo {
  tabId?: string
  id?: number
  webContentsId?: number
  targetId?: string
  browserTabId?: string | null
  applicationId?: string
  applicationName?: string
  url?: string
  title?: string
  favicon?: string
  host?: string
  label?: string
}

export interface BrowserToolInfo {
  action?: string
  target?: BrowserToolTargetInfo
}

export interface CommandActionInfo {
  type: 'read' | 'listFiles' | 'search' | 'unknown'
  path?: string
  query?: string
  name?: string
}

/**
 * Structured tool metadata - canonical source of truth for tool classification
 * 
 * This replaces regex-based detection in the UI layer. Adapters populate these
 * fields at normalization time so the UI can route without pattern matching.
 */
export interface ToolMetadata {
  /** The semantic kind of tool operation (read, write, edit, grep, etc.) */
  kind: ToolKind
  /** How the tool is invoked/what protocol it uses */
  protocol: ToolProtocol
  /** Whether this is an exploration-like tool that should be grouped in interleaved batches */
  isExploreLike: boolean
  /** MCP-specific metadata, present when protocol is 'mcp' */
  mcp?: McpToolInfo
  /** Browser-specific metadata, present for browser harness tools when known. */
  browser?: BrowserToolInfo
  /** The shell command, present for bash/terminal tools */
  command?: string
  /** Provider-parsed command semantics, preferred over reparsing shell text in the UI. */
  commandAction?: CommandActionInfo
  /**
   * The tool runs as a background task (backgrounded subagent/command). Its
   * row stays "running" long after later text streams, so the transcript
   * anchors it in creation order instead of floating it to the end like a
   * short-lived in-progress spinner.
   */
  background?: boolean
  /**
   * Provenance: the harness provider id that emitted this tool (e.g.
   * 'claude-code', 'cursor'). Per-item because a conversation can switch
   * harnesses mid-chat. Backfilled from the canonical event `source` at the
   * hydration chokepoint, so normalizers emitting canonical events get it
   * for free; adapters outside that path must stamp it explicitly.
   */
  provider?: string
}

/**
 * Default labels for tool kinds
 */
export const DEFAULT_TOOL_LABELS: Record<ToolKind, string> = {
  grep: 'Searching',
  read: 'Reading',
  edit: 'Editing',
  write: 'Writing',
  ls: 'Listing',
  terminal: 'Running command',
  browser: 'Browsing',
  search: 'Searching',
  todos: 'Planning',
  subagent: 'Running subagent',
  compaction: 'Compacting context',
  skill: 'Loading skill',
  plan: 'Planning',
  question: 'Asking a question',
  unknown: 'Running tool',
}

// ============================================================================
// Adapter Identification
// ============================================================================

/**
 * Known agent adapter types
 */
export type AgentAdapterId =
  | 'cursor'
  | 'claude-code'
  | 'codex'
  | 'opencode'
  | 'pi'
  | 'custom'

/**
 * Metadata about an agent adapter
 */
export interface AgentAdapterMeta {
  id: AgentAdapterId
  name: string
  description?: string
  version?: string
}
