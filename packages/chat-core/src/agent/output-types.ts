/**
 * Agent Output Types - UI-ready items produced by IncrementalAgentProcessor
 * 
 * These types represent the processed, structured output that UI components
 * consume to render agent activity (thinking, assistant text, tool calls, etc.)
 */

import type { SystemNoticeLevel } from '@inspector/contracts'
import type { AgentMemoryCitation, ToolMetadata } from './types'

// ============================================================================
// Individual Item Types
// ============================================================================

/**
 * Items that can be nested within a ThinkingItem while thinking is active
 */
export type ThinkingChildItem = ToolItem | ExploreItem

/**
 * Represents the agent's thinking/reasoning process
 * While thinking is active (isComplete=false), tool calls and explore items
 * are grouped as children within the thinking item.
 */
export type ThinkingItem = {
  kind: 'thinking'
  key: string
  runId: string
  text: string
  isComplete: boolean
  startedAtMs?: number
  completedAtMs?: number
  /** 
   * Child items (tool calls, explore groups) that occurred during thinking.
   * These are displayed nested within the thinking UI while isComplete=false.
   */
  children?: ThinkingChildItem[]
}

/**
 * Represents assistant text output
 */
export type AssistantItem = {
  kind: 'assistant'
  key: string
  runId: string
  segmentId: string
  text: string
  isFinal: boolean
  /** A bounded historical projection shortened this text; durable messages may recover it. */
  textTruncated?: boolean
  phase?: 'commentary' | 'partial_answer' | 'final_answer'
  delivery?: 'async'
  /** Provider item start or first text arrival; anchors the work-header timing. */
  startedAtMs?: number
  memoryCitation?: AgentMemoryCitation
  asyncQuestions?: import('./types').AgentQuestion[]
  questionResolution?: 'answered' | 'dismissed'
}

/**
 * Represents a tool invocation (grep, read, edit, etc.)
 */
export type ToolItem = {
  kind: 'tool'
  key: string
  runId: string
  callId: string
  /** Human-readable label for display (e.g., "Reading", "Editing") */
  label: string
  /** Original tool name from the agent (e.g., "Read", "Bash", "WebFetch") */
  toolName?: string
  /** Structured semantic metadata preserved from the normalized agent event. */
  tool?: ToolMetadata
  status: 'pending' | 'started' | 'streaming' | 'completed' | 'skipped' | 'cancelled'
  /** When the tool call was first observed; lets work headers time tool-only blocks (e.g. background subagents). */
  startedAtMs?: number
  /** When the tool reached a terminal status. */
  completedAtMs?: number
  /**
   * When set, the tool is paused awaiting an explicit user decision on
   * a permission prompt the underlying agent emitted. Cleared once the
   * runner observes the user's reply and emits the next lifecycle event
   * (`started` / `cancelled`).
   */
  permissionRequest?: import('./types').AgentPermissionRequest
  questionResponse?: import('./types').AgentQuestionResponse
  /** Native plan review state declared by the originating harness. */
  planProposal?: import('./types').AgentPlanProposal
  /** Structured payload with args, result, and streaming output */
  payload?: {
    args?: Record<string, unknown>
    projectPath?: string
    result?: {
      success?: unknown
      error?: unknown
    }
    /** Accumulated streaming output (stdout/stderr for commands, etc.) */
    streamingOutput?: string
  } | unknown
  /** Streaming content for tools that emit intermediate updates (e.g., Task subagent activity) */
  streamingContent?: string
  /** Accumulated activity history for Task tools (tool call descriptions for subtitle) */
  activityHistory?: string[]
  /** Accumulated thinking/reasoning text from subagent for expanded view */
  thinkingHistory?: string
  /** Structured content history for expanded view (includes thinking, tools, text) */
  contentHistory?: Array<{ 
    type: 'thinking' | 'tool' | 'text'
    content: string
    startedAtMs?: number      // For thinking duration
    completedAtMs?: number    // For thinking duration
  }>
}

/**
 * Represents a group of exploration tools (grep, read, ls)
 * Grouped for UI rendering purposes
 */
export type ExploreItem = {
  kind: 'explore'
  key: string
  runId: string
  items: ToolItem[]
  optimisticActive: boolean
}

/**
 * A segment of thinking text within an interleaved explore sequence
 */
export type ThinkingSegment = {
  kind: 'thinking-segment'
  key: string
  text: string
}

/**
 * An item within an interleaved explore sequence (Codex-specific)
 * Can be either a thinking segment or a tool item
 */
export type InterleavedItem = ThinkingSegment | ToolItem

/**
 * Represents an interleaved sequence of thinking and exploration (Codex-specific)
 * Shows thinking text and tool calls in the order they occurred
 */
export type InterleavedExploreItem = {
  kind: 'interleaved-explore'
  key: string
  runId: string
  /** Interleaved thinking segments and tool items in chronological order */
  items: InterleavedItem[]
  isActive: boolean
  startedAtMs?: number
  completedAtMs?: number
}

/**
 * Represents a system notification
 */
export type SystemItem = {
  kind: 'system'
  key: string
  level: SystemNoticeLevel
  message: string
  display?: 'notice' | 'status'
  presentation?: 'stopped' | 'provider-backoff' | 'reconnecting' | 'steering'
  details?: Record<string, unknown>
  runId?: string
}

/**
 * Represents an error during agent execution
 */
export type ErrorItem = {
  kind: 'error'
  key: string
  /** Run ID for grouping with the correct turn */
  runId: string
  message: string
  /** Source adapter that produced this error (e.g., 'codex', 'claude-code', 'cursor') */
  source?: string
  /** Structured detail fields for the generic error disclosure. */
  details?: Record<string, unknown>
}

/**
 * Represents log output (stdout/stderr)
 */
export type LogItem = {
  kind: 'log'
  key: string
  /** Run ID for grouping with the correct turn */
  runId: string
  text: string
  source: string
}

// ============================================================================
// Batch Types (shared between processors)
// ============================================================================

/**
 * A batch of interleaved thinking/tool items between assistant text segments.
 * Produced by IncrementalAgentProcessor.
 */
export type InterleavedBatch = {
  items: InterleavedItem[]
  startedAtMs?: number
  /** Set when batch is closed by assistant text */
  completedAtMs?: number
  /** Last timestamp from actual agent work inside this batch. */
  lastActivityAtMs?: number
  /** Set to true when assistant text closes this batch */
  isComplete: boolean
  /** Key number when this batch started (for ordering) */
  startKeyNum: number
  /** When set, this batch renders before the assistant item with this key */
  promoteBeforeKey?: string
}

// ============================================================================
// Union & Container Types
// ============================================================================

/**
 * Union of all possible agent event items
 */
export type AgentEventItem =
  | ThinkingItem
  | AssistantItem
  | ToolItem
  | ExploreItem
  | InterleavedExploreItem
  | SystemItem
  | ErrorItem
  | LogItem

/**
 * Represents a single agent run (a group of related events)
 */
export type AgentRunEntry = {
  /** File edits reported by a local child, retaining its execution paths. */
  changedFiles?: Array<{ path: string; additions: number; deletions: number; kind?: string; patch?: string }>
  key: string
  turnIndex: number
  runId: string
  turnId?: string
  origin?: 'user' | 'agent'
  parentTurnIndex?: number
  items: AgentEventItem[]
}

/**
 * The complete processed output produced by IncrementalAgentProcessor
 */
export interface ProcessedAgentData {
  events: import('./types').AgentEvent[]
  items: AgentEventItem[]
  runs: AgentRunEntry[]
}

// ============================================================================
// Processing Options
// ============================================================================

/**
 * Options for controlling agent event processing
 */
export interface ProcessingOptions {
  /** Specific adapter to use (auto-detects if not provided) */
  adapter?: import('./adapter').AgentAdapter
  /** Adapter ID to use (looks up in registry) */
  adapterId?: string
  /** Whether streaming is currently in progress - prevents auto-completing active items */
  isStreaming?: boolean
}
