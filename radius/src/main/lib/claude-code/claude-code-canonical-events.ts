import {
  type AgentPlanProposal,
  type AgentPermissionRequest,
  type ToolKind,
  type ToolMetadata,
} from '@inspector/chat-core'
// Namespace import + unwrap (mirrors pi-event-normalizer): chat-core value
// imports only link reliably via subpath + CJS default-interop unwrapping
// under the node:test tsx loader.
import * as canonicalRadiusEventsModule from '@inspector/chat-core/agent/canonical-radius-events'
import * as browserHarnessModule from '@inspector/chat-core/agent/browser-harness'
import type { BrowserToolTargetInfo } from '@inspector/chat-core/agent/browser-harness'
import type { ClaudeCodeBrowserToolResultMetadata } from './dynamic-tools.ts'
import type { RuntimeAgentCanonicalEventInput } from '@main/lib/agent-runtime/extensions/types.ts'
import { browserTranscriptDetails } from '@main/lib/browser-use/presentation-details.ts'
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import { claudeCodeNotices } from './claude-code-notices.ts'
import { StreamedFilePath } from './streamed-file-path.ts'
import { ClaudeTaskRuns } from './task-runs.ts'
import { CLAUDE_CODE_SWITCH_WORKSPACE_TOOL, CLAUDE_CODE_WORKSPACE_MCP_SERVER } from './workspace-tools.ts'

type CanonicalRadiusEventsModule = typeof import('@inspector/chat-core/agent/canonical-radius-events')
type BrowserHarnessModule = typeof import('@inspector/chat-core/agent/browser-harness')

function unwrapModuleNamespace<T extends object>(module: T): T {
  const defaultExport = Reflect.get(module, 'default')
  return defaultExport && typeof defaultExport === 'object' ? defaultExport as T : module
}

const { filePatchesFromToolCompletion } =
  unwrapModuleNamespace(canonicalRadiusEventsModule) as CanonicalRadiusEventsModule
const { getBrowserHarnessTarget } = unwrapModuleNamespace(browserHarnessModule) as BrowserHarnessModule

const CLAUDE_CODE_EVENT_SOURCE = 'claude-code' as const
/** Prefix the in-process Radius browser MCP server prepends to every tool name. */
const BROWSER_MCP_PREFIX = 'mcp__radius_browser__'
/** The tool a session moves itself between Macs with, as the SDK names it. */
const WORKSPACE_MOVE_TOOL_NAME = `mcp__${CLAUDE_CODE_WORKSPACE_MCP_SERVER}__${CLAUDE_CODE_SWITCH_WORKSPACE_TOOL}`
/**
 * Browser tools that act on the session's currently selected target without
 * naming it in their arguments. Their running rows inherit the last target the
 * harness reported so the transcript shows the page favicon while the call is
 * still in flight (mirrors Codex's DYNAMIC_TOOLS_USING_SELECTED_BROWSER_TARGET).
 */
const BROWSER_TOOLS_USING_SELECTED_TARGET = new Set([
  'browser_run',
  'browser_observe',
  'browser_screenshot',
  'browser_visible_dom',
  'figma_copy_svg',
])

function stableArgsJson(args: Record<string, unknown> | undefined): string {
  try {
    return JSON.stringify(args ?? {}, Object.keys(args ?? {}).sort())
  } catch {
    return ''
  }
}

type ClaudeContentBlock =
  | { type: 'text'; text?: string }
  | { type: 'thinking'; thinking?: string }
  | { type: 'tool_use'; id?: string; name?: string; input?: Record<string, unknown> }
  | { type: 'tool_result'; tool_use_id?: string; content?: unknown; structuredContent?: unknown; is_error?: boolean }
  | { type: string; [key: string]: unknown }

interface ClaudeAssistantLikeMessage {
  type: string
  uuid?: string
  message?: {
    id?: string
    content?: ClaudeContentBlock[]
    usage?: unknown
  }
  is_error?: boolean
  result?: string
  errors?: string[]
  session_id?: string
  /** Structured tool output (e.g. BashOutput/AgentOutput) on tool_result user messages. */
  tool_use_result?: unknown
}

type ClaudeRaw = Record<string, unknown> & {
  __adapter: typeof CLAUDE_CODE_EVENT_SOURCE
  inspector_run_id: string
}

/**
 * A background/subagent task lifecycle message (`type: 'system'`, subtypes
 * `task_started` / `task_progress` / `task_notification` / `task_updated`).
 */
interface ClaudeTaskMessage {
  type?: 'system'
  subtype?: string
  task_id?: string
  tool_use_id?: string
  description?: string
  subagent_type?: string
  task_type?: string
  status?: 'completed' | 'failed' | 'stopped' | string
  output_file?: string
  summary?: string
  skip_transcript?: boolean
  ambient?: boolean
  usage?: { total_tokens?: number; tool_uses?: number; duration_ms?: number }
  last_tool_name?: string
  patch?: {
    status?: string
    description?: string
    error?: string
    is_backgrounded?: boolean
  }
}

/**
 * Non-task system frames the normalizer surfaces: hook lifecycle
 * (`hook_started` / `hook_response`), loop banners (`informational`),
 * notifications, permission auto-denies, and compaction status.
 */
interface ClaudeSystemInfoMessage {
  type?: 'system'
  subtype?: string
  hook_id?: string
  hook_name?: string
  hook_event?: string
  output?: string
  stdout?: string
  stderr?: string
  outcome?: 'success' | 'error' | 'cancelled' | string
  content?: string
  level?: 'info' | 'notice' | 'suggestion' | 'warning' | string
  prevent_continuation?: boolean
  text?: string
  priority?: 'low' | 'medium' | 'high' | 'immediate' | string
  status?: string
  compact_result?: 'success' | 'failed' | string
  compact_error?: string
  tool_name?: string
}

/** Post-compaction marker (`subtype: 'compact_boundary'`) with token stats. */
interface ClaudeCompactBoundaryMessage {
  type?: 'system'
  subtype?: string
  compact_metadata?: {
    trigger?: 'manual' | 'auto' | string
    pre_tokens?: number
    post_tokens?: number
  }
}

/** Per-elapsed-time heartbeat for a running tool (`type: 'tool_progress'`). */
interface ClaudeToolProgressMessage {
  type?: 'tool_progress'
  tool_use_id?: string
  tool_name?: string
  parent_tool_use_id?: string | null
  elapsed_time_seconds?: number
}

/** Tracked state for one background task (keyed by `task_id`). */
interface ClaudeTaskInfo {
  toolId: string
  toolName: string
  description: string
  skipTranscript: boolean
  /**
   * Assistant text streamed after the task launched. When true, the task's
   * settlement additionally emits a fresh marker row at the current stream
   * position: the anchored launch row completes in place (it must not move),
   * but only a NEW work item after that text makes the transcript treat it as
   * interim work — the tool-call-boundary semantics Codex streams get for free.
   */
  textStreamedSinceStart?: boolean
  /**
   * Latest composed activity line from `task_progress` ("… · Read foo.ts ·
   * 3 tools · 12s"). Carried on the wait row's args so the expanded task list
   * shows live progress per task, not just the launch description.
   */
  lastActivity?: string
}

/** Aggregated activity for one running subagent (keyed by parent tool_use id). */
interface ClaudeSubagentActivity {
  toolUses: number
  lastToolName?: string
  startedAtMs: number
}

/** A Claude Agent SDK `stream_event` wrapping a raw Anthropic streaming event. */
interface ClaudeStreamEventMessage {
  type?: 'stream_event'
  event?: {
    type: string
    index?: number
    message?: { id?: string }
    content_block?: { type?: string; id?: string; name?: string; input?: Record<string, unknown> }
    delta?: { type?: string; text?: string; thinking?: string; partial_json?: string }
  }
}

/**
 * Map a Claude Code tool name to a Radius tool kind. Mirrors the mapping the
 * `ClaudeCodeAdapter` uses so the canonical events render with the same icons.
 */
const CLAUDE_CODE_TOOL_NAME_TO_KIND: Record<string, ToolKind> = {
  Read: 'read',
  Write: 'write',
  Edit: 'edit',
  Glob: 'ls',
  Grep: 'grep',
  Bash: 'terminal',
  BashOutput: 'terminal',
  KillBash: 'terminal',
  NotebookEdit: 'edit',
  WebFetch: 'browser',
  WebSearch: 'search',
  TodoWrite: 'todos',
  // `Task` is the legacy alias for `Agent` (SDK 0.3.x rename); both stay mapped.
  Task: 'subagent',
  Agent: 'subagent',
  Monitor: 'terminal',
  TaskStop: 'terminal',
  TaskOutput: 'terminal',
  TaskCreate: 'todos',
  TaskGet: 'todos',
  TaskList: 'todos',
  TaskUpdate: 'todos',
  Workflow: 'todos',
  AskUserQuestion: 'question',
  EnterPlanMode: 'plan',
  ExitPlanMode: 'plan',
  EnterWorktree: 'terminal',
  ExitWorktree: 'terminal',
  CronCreate: 'todos',
  CronDelete: 'todos',
  CronList: 'todos',
  SlashCommand: 'read',
  Skill: 'skill',
  ListMcpResources: 'ls',
  ReadMcpResource: 'read',
  // Synthetic row identities Radius mints (no matching Claude tool_use).
  Hook: 'terminal',
}

const CLAUDE_CODE_TOOL_LABELS: Record<string, string> = {
  Read: 'Reading',
  Write: 'Writing',
  Edit: 'Editing',
  Glob: 'Listing files',
  Grep: 'Searching',
  Bash: 'Running command',
  BashOutput: 'Getting output',
  KillBash: 'Killing process',
  NotebookEdit: 'Editing notebook',
  WebFetch: 'Fetching page',
  WebSearch: 'Searching web',
  TodoWrite: 'Updating tasks',
  Task: 'Running subtask',
  Agent: 'Running subagent',
  Monitor: 'Monitoring',
  TaskStop: 'Stopping task',
  TaskOutput: 'Getting task output',
  TaskCreate: 'Updating tasks',
  TaskGet: 'Reading task',
  TaskList: 'Listing tasks',
  TaskUpdate: 'Updating tasks',
  Workflow: 'Running workflow',
  AskUserQuestion: 'Asking a question',
  EnterPlanMode: 'Entering plan mode',
  ExitPlanMode: 'Presenting plan',
  EnterWorktree: 'Creating worktree',
  ExitWorktree: 'Leaving worktree',
  CronCreate: 'Scheduling task',
  CronDelete: 'Removing scheduled task',
  CronList: 'Listing scheduled tasks',
  SlashCommand: 'Running slash command',
  Skill: 'Reading skill',
  ListMcpResources: 'Listing resources',
  ReadMcpResource: 'Reading resource',
  Hook: 'Running hook',
}

const TOOL_KIND_LABELS: Record<ToolKind, string> = {
  grep: 'Searching',
  read: 'Reading',
  edit: 'Editing',
  write: 'Writing',
  ls: 'Listing',
  terminal: 'Running command',
  browser: 'Fetching',
  search: 'Searching',
  todos: 'Planning',
  subagent: 'Running subagent',
  compaction: 'Compacting context',
  skill: 'Loading skill',
  plan: 'Planning',
  question: 'Asking a question',
  unknown: 'Running tool',
}

// `skill` is here so Skill keeps the explore-like batching it had when it was
// classified as a plain `read`.
const EXPLORE_LIKE_KINDS = new Set<ToolKind>(['read', 'ls', 'grep', 'search', 'browser', 'skill'])

/**
 * Compaction renders through chat-ui's CompactionTool row (the same renderer
 * Pi's `PiCompaction` uses), keyed off `toolName` — see `isCompactionTool`.
 */
const COMPACTION_TOOL_NAME = 'Compaction'
const COMPACTION_TOOL_METADATA: ToolMetadata = {
  kind: 'compaction',
  protocol: 'native',
  isExploreLike: false,
}

/** Claude-internal bookkeeping tools that should never become transcript rows. */
function isHiddenInternalTool(toolName: string): boolean {
  return toolName === 'ToolSearch'
}

/** Strip the Radius browser MCP prefix so a tool reads as `browser_click`, not the raw MCP id. */
/** 27346 → "27.3K", 1452 → "1.5K", 980 → "980"; undefined/invalid → undefined. */
function tokenCountLabel(value: number | undefined): string | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
  if (value >= 1_000) return `${(value / 1_000).toFixed(1).replace(/\.0$/, '')}K`
  return String(Math.round(value))
}

function displayToolName(toolName: string): string {
  return toolName.startsWith(BROWSER_MCP_PREFIX) ? toolName.slice(BROWSER_MCP_PREFIX.length) : toolName
}

/** Claude Code names a hook `<event>:<matcher>` when it has no name of its own; the row already says the event. */
function hookDisplayName(name: string, eventName: string): string {
  const prefix = `${eventName}:`
  return eventName && name.startsWith(prefix) && name.length > prefix.length ? name.slice(prefix.length) : name
}

/** The server and tool in a Claude SDK MCP tool name (`mcp__<server>__<tool>`). */
function claudeMcpToolInfo(toolName: string): ToolMetadata['mcp'] | undefined {
  if (!toolName.startsWith('mcp__')) return undefined
  const rest = toolName.slice('mcp__'.length)
  const split = rest.indexOf('__')
  if (split <= 0 || split + 2 >= rest.length) return undefined
  return { serverId: rest.slice(0, split), toolName: rest.slice(split + 2) }
}

function isBrowserTool(toolName: string): boolean {
  if (toolName.startsWith(BROWSER_MCP_PREFIX)) return true
  const lower = toolName.toLowerCase()
  return lower.startsWith('browser_') || lower.includes('browser')
}

function claudeToolKind(toolName: string): ToolKind {
  if (isBrowserTool(toolName)) return 'browser'
  return CLAUDE_CODE_TOOL_NAME_TO_KIND[toolName] ?? 'unknown'
}

// Present-progressive → simple past for a completed step, mirroring codex
// labels. One anchored alternation replaces the old chain of per-verb
// replaces: those were all `^Verb\b`, at most one could match (no past form
// starts with another listed verb), and the multi-word entries ("Listing
// files", "Running command", …) produced the same text as the bare verb.
const CLAUDE_TOOL_LABEL_PAST_TENSE: Record<string, string> = {
  Reading: 'Read',
  Writing: 'Wrote',
  Editing: 'Edited',
  Listing: 'Listed',
  Searching: 'Searched',
  Running: 'Ran',
  Fetching: 'Fetched',
  Updating: 'Updated',
  Asking: 'Asked',
  Monitoring: 'Monitored',
  Stopping: 'Stopped',
  Getting: 'Got',
  Scheduling: 'Scheduled',
  Removing: 'Removed',
  Entering: 'Entered',
  Presenting: 'Presented',
  Creating: 'Created',
  Leaving: 'Left',
}
const CLAUDE_TOOL_LABEL_PROGRESSIVE_PATTERN = new RegExp(`^(?:${Object.keys(CLAUDE_TOOL_LABEL_PAST_TENSE).join('|')})\\b`)

function claudeToolLabel(toolName: string, kind: ToolKind, completed: boolean): string {
  // An MCP tool has no verb of its own: its row is named after the tool, not "Running tool".
  const mcpTool = kind === 'unknown' ? claudeMcpToolInfo(toolName)?.toolName : undefined
  const base = CLAUDE_CODE_TOOL_LABELS[toolName] ?? mcpTool ?? TOOL_KIND_LABELS[kind] ?? displayToolName(toolName) ?? 'Running tool'
  if (!completed) return base
  return base.replace(CLAUDE_TOOL_LABEL_PROGRESSIVE_PATTERN, (verb) => CLAUDE_TOOL_LABEL_PAST_TENSE[verb] ?? verb)
}

function claudeToolMetadata(toolName: string, args?: Record<string, unknown>): ToolMetadata {
  const kind = claudeToolKind(toolName)
  if (isBrowserTool(toolName)) {
    return {
      kind: 'browser',
      protocol: 'web',
      isExploreLike: true,
      browser: { action: displayToolName(toolName) },
    }
  }
  const mcp = kind === 'unknown' ? claudeMcpToolInfo(toolName) : undefined
  if (mcp) return { kind, protocol: 'mcp', isExploreLike: false, mcp }
  const isBash = toolName === 'Bash' || toolName === 'BashOutput' || toolName === 'KillBash'
  const command = isBash && typeof args?.command === 'string' && args.command.trim()
    ? args.command
    : undefined
  return {
    kind,
    protocol: isBash ? 'bash' : 'native',
    isExploreLike: EXPLORE_LIKE_KINDS.has(kind),
    ...(command !== undefined ? { command } : {}),
  }
}

/**
 * Parse the buffered `input_json_delta.partial_json` fragments accumulated over a
 * streamed `tool_use` block into the tool's arg object. Returns undefined if the
 * buffer is empty or not yet valid JSON (the aggregate assistant message will
 * gap-fill the args in that case).
 */
function parseStreamedToolArgs(json: string | undefined): Record<string, unknown> | undefined {
  if (!json || !json.trim()) return undefined
  try {
    const parsed = JSON.parse(json)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined
  } catch {
    return undefined
  }
}

/**
 * True if `incoming` args carry any key whose value differs from what's already
 * stored — i.e. this source revealed something new. Used to suppress redundant
 * same-id `tool.started` updates when a later source repeats already-known args
 * (the aggregate `assistant` and `content_block_stop` both carry the full input).
 */
function argsRevealNew(
  existing: Record<string, unknown> | undefined,
  incoming: Record<string, unknown>,
): boolean {
  return Object.keys(incoming).some(
    (key) => !existing || JSON.stringify(existing[key]) !== JSON.stringify(incoming[key]),
  )
}

/** Flatten a Claude tool_result `content` (string | block[]) into display text. */
function toolResultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((block) => {
        if (typeof block === 'string') return block
        if (block && typeof block === 'object' && (block as { type?: unknown }).type === 'text') {
          return typeof (block as { text?: unknown }).text === 'string' ? (block as { text: string }).text : ''
        }
        return ''
      })
      .filter(Boolean)
      .join('\n')
  }
  return ''
}

/** Count display lines in a file body, ignoring a single trailing newline. */
function countLines(text: string): number {
  if (!text) return 0
  const normalized = text.endsWith('\n') ? text.slice(0, -1) : text
  return normalized.length === 0 ? 0 : normalized.split('\n').length
}

interface ClaudeStructuredPatchHunk {
  oldStart: number
  oldLines: number
  newStart: number
  newLines: number
  lines: string[]
}

/**
 * Hunks from the SDK's `tool_use_result` on Edit/Write tool_result messages.
 * Returns [] when absent or malformed, so callers fall back to synthesizing a
 * patch from the captured args (which lacks real file line numbers).
 */
function structuredPatchHunks(toolUseResult: unknown): ClaudeStructuredPatchHunk[] {
  if (!toolUseResult || typeof toolUseResult !== 'object') return []
  const raw = (toolUseResult as { structuredPatch?: unknown }).structuredPatch
  if (!Array.isArray(raw) || raw.length === 0) return []
  const hunks: ClaudeStructuredPatchHunk[] = []
  for (const hunk of raw) {
    if (!hunk || typeof hunk !== 'object') return []
    const { oldStart, oldLines, newStart, newLines, lines } = hunk as Record<string, unknown>
    if (
      typeof oldStart !== 'number' || typeof oldLines !== 'number'
      || typeof newStart !== 'number' || typeof newLines !== 'number'
      || !Array.isArray(lines) || !lines.every((line): line is string => typeof line === 'string')
    ) return []
    hunks.push({ oldStart, oldLines, newStart, newLines, lines })
  }
  return hunks
}

/** Format Claude's structuredPatch hunks as a git-style unified patch. */
function unifiedPatchFromStructuredPatch(path: string, hunks: ClaudeStructuredPatchHunk[]): string {
  const label = path.replace(/\t/g, ' ').replace(/^\/+/, '')
  const body = hunks.flatMap((hunk) => [
    `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`,
    ...hunk.lines,
  ])
  return [
    `diff --git a/${label} b/${label}`,
    `--- a/${label}`,
    `+++ b/${label}`,
    ...body,
    '',
  ].join('\n')
}

function firstChangedLineFromStructuredPatch(hunks: ClaudeStructuredPatchHunk[]): number | undefined {
  const first = hunks[0]
  if (!first) return undefined
  let newLine = first.newStart
  for (const line of first.lines) {
    if (line.startsWith('+') || line.startsWith('-')) return newLine
    newLine += 1
  }
  return first.newStart
}

function countStructuredPatchLines(hunks: ClaudeStructuredPatchHunk[], prefix: '+' | '-'): number {
  return hunks.reduce(
    (total, hunk) => total + hunk.lines.filter((line) => line.startsWith(prefix)).length,
    0,
  )
}

/**
 * Report file paths relative to the session cwd (matching how pi's tools
 * report), so chat cards and Last-turn diffs show `src/app.ts` instead of the
 * absolute path. Files outside the cwd keep their absolute path — that is the
 * honest label for e.g. a memory file in the user's home directory.
 */
function cwdRelativePath(path: string | undefined, cwd: string | undefined): string | undefined {
  if (!path || !cwd) return path
  const prefix = cwd.endsWith('/') ? cwd : `${cwd}/`
  return path.startsWith(prefix) && path.length > prefix.length ? path.slice(prefix.length) : path
}

/**
 * Build the renderer-shaped `result.success` file metadata the interleaved file
 * card needs (`+N -M` counts and the diff disclosure) from the captured tool args
 * — Claude's tool_result text alone lacks path/diff/content. Field names mirror
 * what Codex emits and `SharedInterleavedExploreView` reads (path, newFile,
 * before/afterFullFileContent, linesAdded/linesRemoved). When the SDK's
 * tool_use_result carries structuredPatch hunks, an exact git-style `patch` is
 * included (with real line numbers) so the Last-turn diffs pipeline renders it;
 * otherwise Edit's before/after are the replaced span and `+N -M` reflects the
 * edited region.
 */
function fileResultMetadata(
  toolName: string,
  args: Record<string, unknown>,
  toolUseResult?: unknown,
  cwd?: string,
): Record<string, unknown> | undefined {
  const rawPath =
    typeof args.file_path === 'string'
      ? args.file_path
      : typeof args.notebook_path === 'string'
        ? args.notebook_path
        : undefined
  const path = cwdRelativePath(rawPath, cwd)
  const hunks = path ? structuredPatchHunks(toolUseResult) : []
  const patchMeta = path && hunks.length > 0
    ? {
        patch: unifiedPatchFromStructuredPatch(path, hunks),
        linesAdded: countStructuredPatchLines(hunks, '+'),
        linesRemoved: countStructuredPatchLines(hunks, '-'),
        ...(firstChangedLineFromStructuredPatch(hunks) !== undefined
          ? { firstChangedLine: firstChangedLineFromStructuredPatch(hunks) }
          : {}),
      }
    : undefined
  if (toolName === 'Write') {
    const after = typeof args.content === 'string' ? args.content : ''
    return {
      ...(path ? { path } : {}),
      newFile: true,
      beforeFullFileContent: '',
      afterFullFileContent: after,
      content: after,
      linesAdded: countLines(after),
      linesRemoved: 0,
      ...patchMeta,
    }
  }
  if (toolName === 'Edit') {
    const before = typeof args.old_string === 'string' ? args.old_string : ''
    const after = typeof args.new_string === 'string' ? args.new_string : ''
    return {
      ...(path ? { path } : {}),
      beforeFullFileContent: before,
      afterFullFileContent: after,
      linesAdded: countLines(after),
      linesRemoved: countLines(before),
      ...patchMeta,
    }
  }
  if (toolName === 'NotebookEdit') {
    const after = typeof args.new_source === 'string' ? args.new_source : ''
    return {
      ...(path ? { path } : {}),
      afterFullFileContent: after,
      linesAdded: countLines(after),
      linesRemoved: 0,
      ...patchMeta,
    }
  }
  return undefined
}

function parseToolResultPayload(content: unknown, isError: boolean): { success?: unknown; error?: unknown } {
  const text = toolResultText(content)
  let parsed: unknown = text
  try {
    parsed = JSON.parse(text)
  } catch {
    // Non-JSON tool output stays a plain string.
  }
  if (isError) {
    return { error: { message: text, raw: parsed } }
  }
  return { success: typeof parsed === 'string' ? { text: parsed } : parsed }
}

function browserPresentationFromClaudeToolResult(
  blockStructuredContent: unknown,
  toolUseResult: unknown,
): Record<string, unknown> | undefined {
  const toolUseRecord = toolUseResult && typeof toolUseResult === 'object' && !Array.isArray(toolUseResult)
    ? toolUseResult as Record<string, unknown>
    : undefined
  return browserTranscriptDetails(blockStructuredContent)
    ?? browserTranscriptDetails(toolUseRecord?.structuredContent)
    ?? browserTranscriptDetails(toolUseRecord)
}

interface ClaudePlanMutation {
  operation: 'upsert' | 'remove'
  id: string
  content?: string
  status?: string
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function createdTaskId(result: unknown): string | undefined {
  const resultRecord = result && typeof result === 'object' && !Array.isArray(result)
    ? result as Record<string, unknown>
    : undefined
  const success = resultRecord?.success
  const successRecord = success && typeof success === 'object' && !Array.isArray(success)
    ? success as Record<string, unknown>
    : undefined
  for (const candidate of [successRecord?.taskId, successRecord?.task_id, successRecord?.id]) {
    const id = nonEmptyString(candidate)
    if (id) return id
  }
  const text = nonEmptyString(successRecord?.text) ?? nonEmptyString(success)
  return text?.match(/Task #([^\s]+) created successfully/i)?.[1]
}

function claudePlanMutation(
  toolName: string,
  args: Record<string, unknown>,
  result?: unknown,
): ClaudePlanMutation | undefined {
  if (toolName === 'TaskCreate') {
    const id = result === undefined ? undefined : createdTaskId(result)
    const content = nonEmptyString(args.subject) ?? nonEmptyString(args.description)
    return id && content
      ? { operation: 'upsert', id, content, status: 'pending' }
      : undefined
  }
  if (toolName !== 'TaskUpdate') return undefined

  const id = nonEmptyString(args.taskId) ?? nonEmptyString(args.task_id)
  if (!id) return undefined
  const status = nonEmptyString(args.status)
  if (status === 'deleted') return { operation: 'remove', id }
  const content = nonEmptyString(args.subject) ?? nonEmptyString(args.description)
  return status || content
    ? { operation: 'upsert', id, ...(content ? { content } : {}), ...(status ? { status } : {}) }
    : undefined
}

function toolEvent(args: {
  kind: RuntimeAgentCanonicalEventInput['kind']
  status?: RuntimeAgentCanonicalEventInput['status']
  toolId: string
  toolName: string
  label: string
  labelAuthoritative?: boolean
  args?: Record<string, unknown>
  result?: unknown
  text?: string
  planMutation?: ClaudePlanMutation
  planProposal?: AgentPlanProposal
  tool: ToolMetadata
  raw: unknown
}): RuntimeAgentCanonicalEventInput {
  return {
    kind: args.kind,
    status: args.status,
    parentId: args.toolId,
    source: CLAUDE_CODE_EVENT_SOURCE,
    payload: {
      toolId: args.toolId,
      toolName: args.toolName,
      label: args.label,
      ...(args.labelAuthoritative ? { labelAuthoritative: true } : {}),
      ...(args.args ? { args: args.args } : {}),
      ...(args.result !== undefined ? { result: args.result } : {}),
      ...(args.text !== undefined ? { text: args.text } : {}),
      ...(args.planMutation ? { planMutation: args.planMutation } : {}),
      ...(args.planProposal ? { planProposal: args.planProposal } : {}),
      tool: args.tool,
      kind: args.tool.kind,
      protocol: args.tool.protocol,
    },
    raw: args.raw,
  }
}

/**
 * Normalizes Claude Agent SDK messages into canonical Radius agent events so the
 * Claude Code harness renders through the same "Pi agent" UI pipeline as Codex.
 * Mirrors {@link CodexCanonicalEventNormalizer}.
 */
export class ClaudeCodeCanonicalEventNormalizer {
  private readonly taskRuns = new ClaudeTaskRuns()
  private lastRateLimitNotice: string | undefined
  private readonly toolInfoByCallId = new Map<string, { name: string; args: Record<string, unknown> }>()
  /**
   * Structured browser results reported by the MCP executor, waiting for the
   * matching `tool_result` block. The SDK stream only reliably carries the
   * model-visible text of an MCP result (and swaps large outputs for a
   * persisted-file pointer), so the tab identity behind each row's title and
   * favicon rides this ledger as the fallback to `structuredContent`. Calls
   * are matched by tool name plus arguments, oldest first.
   */
  private readonly pendingBrowserToolResults: ClaudeCodeBrowserToolResultMetadata[] = []
  private lastBrowserTarget: BrowserToolTargetInfo | undefined
  /** Background-task state per `task_id`, learned from `task_started`. */
  private readonly taskInfoByTaskId = new Map<string, ClaudeTaskInfo>()
  /**
   * Tasks whose rows were already completed locally by a user stop
   * (cancelRunningBackgroundTasks). The SDK's own late `task_notification`
   * for these must be swallowed — ensureTaskInfo would otherwise resurrect
   * the id and emit a duplicate row, possibly into a fresh turn.
   */
  private readonly cancelledTaskIds = new Set<string>()
  private liveTaskIds: Set<string> | undefined
  private readonly snapshotKnownTaskIds = new Set<string>()
  private readonly snapshotSettledTaskIds = new Set<string>()
  private readonly terminalTaskIds = new Set<string>()
  /**
   * tool_use ids that launched a background task. Their rows are NOT completed
   * by the launch tool_result — they stay running (live labels) until
   * task_notification completes them, so a finished-looking group never gets
   * mutated by later task events.
   */
  private readonly backgroundToolUseIds = new Set<string>()
  /** Live activity counters per running subagent (parent Agent tool_use id). */
  private readonly subagentActivityByParentId = new Map<string, ClaudeSubagentActivity>()
  /** Hook rows keyed by `hook_id` (hook_started → hook_response). */
  private readonly hookInfoById = new Map<string, { name: string; event: string }>()
  /** Suppresses noisy `SessionStart:resume` hook rows during post-move auto-continuation turns. */
  private suppressSessionStartResumeHooks = false
  private readonly suppressedHookIds = new Set<string>()
  /** The newest call of the tool a session moves itself with: the row a move reports into. */
  private workspaceMoveCall: { toolId: string; args: Record<string, unknown> } | undefined
  /**
   * The trailing "Waiting on background tasks" row appended when the SDK turn
   * ends while tasks still run (the manager holds the Radius turn open). It is the
   * visible reason the send button keeps playing; task settlement completes it
   * in place of the settled marker while it is active.
   */
  private backgroundWaitRow: { toolId: string } | null = null
  private backgroundWaitSeq = 0
  private reasoningOpen = false
  /** Streaming (`stream_event`) state: the id of the message currently streaming. */
  private streamMessageId: string | undefined
  private readonly streamFinalizedBlocks = new Set<number>()
  private readonly messageTargets = new Map<string, Array<{ kind: string; id: string }>>()
  private readonly retractedMessageUuids = new Set<string>()
  /** Block kind per content-block index, learned from `content_block_start`. */
  private readonly streamBlockKindByIndex = new Map<number, string>()
  private readonly streamTools = new Map<number, {
    id: string
    json: string
    preview?: StreamedFilePath
  }>()
  /** Tool ids whose `tool.started` already streamed, so the aggregate dedupes. */
  private readonly streamStartedToolIds = new Set<string>()
  /** Compaction rows: `status: compacting` opens one, boundary/failure closes it. */
  private compactionCount = 0
  private activeCompactionToolId: string | undefined
  /**
   * A failed compaction is followed by a synthetic assistant message carrying
   * the same error text (e.g. "Not enough messages to compact."). The failed
   * row already shows it — swallow the one-shot echo so it doesn't render as
   * an assistant bubble too.
   */
  private pendingCompactErrorEcho: string | undefined

  /**
   * @param streamText when true the SDK is emitting `stream_event` partial
   *   messages, so assistant text/reasoning stream as deltas and the completed
   *   `assistant` message is used only to finalize (not re-emit) that text.
   */
  constructor(
    private runId: string,
    private readonly streamText = false,
    /** Session working directory; file paths inside it are reported relative. */
    private readonly cwd?: string,
  ) {}

  /**
   * The normalizer now lives as long as the SDK session (which spans many Radius
   * turns); the session pump restamps the run id at each turn attach so `raw`
   * provenance tracks the turn that rendered the event.
   */
  setRunId(runId: string): void {
    this.runId = runId
    // Deduplicate within a turn, but explain the same limit again on a new turn.
    this.lastRateLimitNotice = undefined
    // A new turn is attaching; any wait row belonged to the previous turn and
    // was completed on its way out (finishTurn / task settlement). Drop stale
    // state defensively so a leftover id can never repaint across turns.
    this.backgroundWaitRow = null
    // An unclaimed compact-error echo must not swallow a future assistant
    // message that merely repeats the same wording.
    this.pendingCompactErrorEcho = undefined
    // A compaction never spans turns: an id left open by an interrupted
    // compaction must not let a later turn's boundary complete the old row
    // (normalizeCompactBoundary synthesizes its own start when none is open).
    this.activeCompactionToolId = undefined
  }

  planProposalRequested(args: {
    toolId: string
    markdown: string
    proposal: AgentPlanProposal
  }): RuntimeAgentCanonicalEventInput {
    return toolEvent({
      kind: 'tool.started',
      status: 'blocked',
      toolId: args.toolId,
      toolName: 'ExitPlanMode',
      label: 'Plan ready for review',
      labelAuthoritative: true,
      args: { markdown: args.markdown },
      planProposal: args.proposal,
      tool: claudeToolMetadata('ExitPlanMode'),
      raw: {
        __adapter: CLAUDE_CODE_EVENT_SOURCE,
        inspector_run_id: this.runId,
        reason: 'plan-proposal',
      },
    })
  }

  planProposalResolved(args: {
    toolId: string
    markdown: string
    proposal: AgentPlanProposal
  }): RuntimeAgentCanonicalEventInput {
    return toolEvent({
      kind: 'tool.completed',
      status: args.proposal.state === 'accepted' ? 'completed' : 'cancelled',
      toolId: args.toolId,
      toolName: 'ExitPlanMode',
      label: args.proposal.state === 'accepted' ? 'Plan approved' : 'Plan revision requested',
      labelAuthoritative: true,
      args: { markdown: args.markdown },
      result: { success: { markdown: args.markdown, title: 'Plan' } },
      planProposal: args.proposal,
      tool: claudeToolMetadata('ExitPlanMode'),
      raw: {
        __adapter: CLAUDE_CODE_EVENT_SOURCE,
        inspector_run_id: this.runId,
        reason: 'plan-resolution',
        state: args.proposal.state,
      },
    })
  }

  normalize(message: SDKMessage): RuntimeAgentCanonicalEventInput[] {
    const run = this.taskRuns.accept(message)
    if (!run.accepted) return []
    for (const taskId of run.restarted) {
      const old = this.taskInfoByTaskId.get(taskId)
      if (old) {
        this.toolInfoByCallId.delete(old.toolId)
        this.backgroundToolUseIds.delete(old.toolId)
        this.subagentActivityByParentId.delete(old.toolId)
      }
      this.taskInfoByTaskId.delete(taskId)
      this.terminalTaskIds.delete(taskId)
      this.cancelledTaskIds.delete(taskId)
      this.snapshotKnownTaskIds.delete(taskId)
      this.snapshotSettledTaskIds.delete(taskId)
      this.liveTaskIds?.add(taskId)
    }
    if (message.type === 'system' && message.subtype === 'background_tasks_changed') {
      for (const task of message.tasks) this.snapshotKnownTaskIds.add(task.task_id)
      const ambientTaskIds = new Set(message.tasks.filter((task) => task.ambient).map((task) => task.task_id))
      this.liveTaskIds = new Set(message.tasks.filter((task) => !task.ambient && !this.terminalTaskIds.has(task.task_id)).map((task) => task.task_id))
      const events: RuntimeAgentCanonicalEventInput[] = []
      for (const [taskId, info] of this.taskInfoByTaskId) {
        if (this.liveTaskIds.has(taskId)) {
          const wasHidden = info.skipTranscript
          info.skipTranscript = false
          if (this.snapshotSettledTaskIds.delete(taskId) || wasHidden) {
            events.push(this.buildToolUpdate({ toolId: info.toolId, toolName: info.toolName,
              label: `Running in background: ${info.description}`, background: true,
              args: withBackgroundTaskId(undefined, taskId), raw: message }))
          }
          continue
        }
        if (info.skipTranscript || this.snapshotSettledTaskIds.has(taskId)) continue
        this.snapshotSettledTaskIds.add(taskId)
        info.skipTranscript = ambientTaskIds.has(taskId)
        events.push(this.buildToolUpdate({
          toolId: info.toolId, toolName: info.toolName,
          kind: 'tool.completed', status: 'expired',
          label: `${info.skipTranscript ? 'Continuing in background' : 'No longer running'}: ${info.description}`,
          result: { status: 'unknown' }, background: true,
          raw: { ...message, __adapter: CLAUDE_CODE_EVENT_SOURCE, inspector_run_id: this.runId },
        }))
      }
      if (!this.liveTaskIds.size) events.push(...this.endBackgroundHold('No active background tasks'))
      else if (this.backgroundWaitRow) events.push(...this.beginBackgroundHold())
      return events
    }
    if ((message.type === 'assistant' || message.type === 'user') && this.retractedMessageUuids.has(message.uuid ?? '')) return []
    const retractedUuids = message.type === 'assistant' ? message.supersedes
      : message.type === 'system' && message.subtype === 'model_refusal_fallback' ? message.retracted_message_uuids : undefined
    const targets = (retractedUuids ?? []).flatMap((uuid) => {
      if (this.retractedMessageUuids.has(uuid)) return []
      this.retractedMessageUuids.add(uuid)
      return this.messageTargets.get(uuid) ?? []
    })
    const events: RuntimeAgentCanonicalEventInput[] = [
      ...(targets.length ? [{ kind: 'transcript.retracted' as const, source: CLAUDE_CODE_EVENT_SOURCE, payload: { targets } }] : []),
      ...this.routeMessage(message),
    ]
    if ((message.type === 'assistant' || message.type === 'user') && message.uuid && !message.parent_tool_use_id) {
      const targets = events.flatMap((event) => {
        const kind = event.kind.startsWith('message.') ? 'message'
          : event.kind.startsWith('reasoning.') ? 'reasoning'
            : event.kind.startsWith('tool.') ? 'tool' : undefined
        const id = kind === 'tool' ? event.payload?.toolId : event.payload?.itemId
        return kind && typeof id === 'string' ? [{ kind, id }] : []
      })
      // Thinking aggregates do not repeat streamed deltas. Still retain their
      // native UUID association so withdrawing a thinking-only partial works.
      if (message.type === 'assistant' && this.streamText) {
        for (const block of message.message.content) {
          if (block.type !== 'thinking') continue
          const index = this.takeStreamBlockIndex(message.message.id, 'thinking', 0)
          targets.push({ kind: 'reasoning', id: this.blockItemId(message.message.id, index) })
        }
      }
      if (message.type === 'assistant') {
        for (const block of message.message.content) {
          if (block.type === 'tool_use' && !isHiddenInternalTool(block.name)) targets.push({ kind: 'tool', id: block.id })
        }
      } else if (Array.isArray(message.message.content)) {
        // A background launch result may not emit a completion yet. Its wire
        // UUID must still identify the row if fallback tombstones that result.
        for (const block of message.message.content) {
          if (block.type === 'tool_result') targets.push({ kind: 'tool', id: block.tool_use_id })
        }
      }
      this.messageTargets.set(message.uuid, targets)
    }
    return events
  }

  private blockItemId(messageId: string | undefined, index: number): string {
    return index === 0 ? messageId ?? `${this.runId}:message` : `${messageId ?? this.runId}:block:${index}`
  }

  private takeStreamBlockIndex(messageId: string | undefined, kind: string, fallback: number): number {
    if (messageId === this.streamMessageId) {
      for (const [index, blockKind] of this.streamBlockKindByIndex) {
        if (blockKind === kind && !this.streamFinalizedBlocks.has(index)) {
          this.streamFinalizedBlocks.add(index)
          return index
        }
      }
    }
    return fallback
  }

  private routeMessage(message: SDKMessage): RuntimeAgentCanonicalEventInput[] {
    // Boundary adapter: the SDK message union is viewed through the structural
    // interfaces above; a single widening cast keeps every narrowing single-step.
    const record = message as Record<string, unknown>
    const evt = message as ClaudeAssistantLikeMessage
    const raw: ClaudeRaw = {
      ...record,
      __adapter: CLAUDE_CODE_EVENT_SOURCE,
      inspector_run_id: this.runId,
    }
    // Subagent traffic (assistant/user/stream_event with parent_tool_use_id set)
    // never renders as top-level transcript items: it collapses into a live
    // one-line label update on the owning Agent tool row.
    const parentToolUseId = record.parent_tool_use_id
    if (typeof parentToolUseId === 'string' && parentToolUseId.trim()) {
      return this.normalizeSubagentMessage(parentToolUseId, evt, raw)
    }
    const notices = claudeCodeNotices(message)
    if (message.type === 'rate_limit_event') {
      const key = notices.map((notice) => notice.message).join('\n')
      if (key === this.lastRateLimitNotice) return []
      this.lastRateLimitNotice = key
    }
    if (notices.length > 0) {
      return notices.map((notice) => this.systemNotice(notice.message, raw, notice.level, notice.display))
    }
    switch (evt.type) {
      case 'stream_event':
        return this.normalizeStreamEvent(record as ClaudeStreamEventMessage, raw)
      case 'assistant':
        return this.normalizeAssistant(evt, raw)
      case 'user':
        return this.normalizeUser(evt, raw)
      case 'result':
        return this.normalizeResult(evt, raw)
      case 'tool_progress':
        return this.normalizeToolProgress(record as ClaudeToolProgressMessage, raw)
      case 'system':
        return this.normalizeSystem(record as ClaudeTaskMessage, raw)
      default:
        return []
    }
  }

  /**
   * Map a Claude Agent SDK `stream_event` (a raw Anthropic streaming event) into
   * incremental canonical deltas: `text_delta` → `message.delta`, `thinking_delta`
   * → `reasoning.delta`. The completed `assistant` message still finalizes the
   * text via `message.completed` (same itemId), which replaces the accumulated
   * deltas rather than appending — so nothing double-renders.
   */
  private normalizeStreamEvent(
    message: ClaudeStreamEventMessage,
    raw: ClaudeRaw,
  ): RuntimeAgentCanonicalEventInput[] {
    const event = message.event
    if (!event || typeof event !== 'object') return []

    switch (event.type) {
      case 'message_start': {
        const id = event.message?.id
        this.streamMessageId = typeof id === 'string' && id.trim() ? id : undefined
        this.streamFinalizedBlocks.clear()
        // A new assistant message begins; per-message stream tool state resets.
        // (The prior message's aggregate `assistant` was already processed.)
        this.streamBlockKindByIndex.clear()
        this.streamTools.clear()
        this.streamStartedToolIds.clear()
        return []
      }
      case 'content_block_start': {
        const block = event.content_block
        const blockType = block?.type ?? 'text'
        if (typeof event.index === 'number') {
          this.streamBlockKindByIndex.set(event.index, blockType)
        }
        // Track the call immediately, but wait for a displayable target before
        // opening a row. A Write or Edit can stream its path well before its body.
        if (this.streamText && blockType === 'tool_use' && typeof block?.id === 'string' && block.id.trim()) {
          const toolId = block.id
          const toolName = typeof block.name === 'string' ? block.name : 'tool'
          const initialArgs = (block.input && typeof block.input === 'object' ? block.input : {}) as Record<string, unknown>
          const fileChange = toolName === 'Write' || toolName === 'Edit'
          const preview = fileChange && !nonEmptyString(initialArgs.file_path) && !nonEmptyString(initialArgs.path)
            ? new StreamedFilePath()
            : undefined
          if (typeof event.index === 'number') this.streamTools.set(event.index, { id: toolId, json: '', preview })
          this.toolInfoByCallId.set(toolId, { name: toolName, args: initialArgs })
          this.noteWorkspaceMoveCall(toolName, toolId, initialArgs)
          this.seedSubagentActivity(toolName, toolId)
          if (!preview && Object.keys(initialArgs).length) {
            return this.emitToolStarted(toolName, toolId, initialArgs, raw)
          }
        }
        return []
      }
      case 'content_block_stop': {
        if (typeof event.index !== 'number') return []
        const tool = this.streamTools.get(event.index)
        if (!tool) return []
        this.streamTools.delete(event.index)
        const info = this.toolInfoByCallId.get(tool.id)
        if (!info) return []
        return this.emitToolStarted(info.name, tool.id, parseStreamedToolArgs(tool.json) ?? {}, raw)
      }
      case 'content_block_delta': {
        const delta = event.delta
        if (!delta) return []
        if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
          const tool = typeof event.index === 'number' ? this.streamTools.get(event.index) : undefined
          if (!tool) return []
          tool.json += delta.partial_json
          const path = tool.preview?.push(delta.partial_json)
          if (!path) return []
          tool.preview = undefined
          const info = this.toolInfoByCallId.get(tool.id)
          if (!info || this.streamStartedToolIds.has(tool.id)) return []
          // Never merge a preview into the authoritative args used for patches
          // or forward the raw fragment (it can include part of the file body).
          this.streamStartedToolIds.add(tool.id)
          return [this.buildToolStarted(info.name, tool.id, path, undefined)]
        }
        if (delta.type === 'text_delta' && typeof delta.text === 'string' && delta.text) {
          // Assistant text resumed → any active reasoning block is finished.
          this.reasoningOpen = false
          this.markAssistantTextForRunningTasks()
          return [{
            kind: 'message.delta',
            source: CLAUDE_CODE_EVENT_SOURCE,
            parentId: this.blockItemId(this.streamMessageId, event.index ?? 0),
            payload: { itemId: this.blockItemId(this.streamMessageId, event.index ?? 0), text: delta.text, role: 'assistant' },
            raw,
          }]
        }
        if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string' && delta.thinking) {
          const events: RuntimeAgentCanonicalEventInput[] = []
          if (!this.reasoningOpen) {
            this.reasoningOpen = true
            events.push({
              kind: 'reasoning.started',
              status: 'running',
              source: CLAUDE_CODE_EVENT_SOURCE,
              payload: { itemId: this.blockItemId(this.streamMessageId, event.index ?? 0), text: '' },
              raw,
            })
          }
          events.push({
            kind: 'reasoning.delta',
            source: CLAUDE_CODE_EVENT_SOURCE,
            payload: { itemId: this.blockItemId(this.streamMessageId, event.index ?? 0), text: delta.thinking },
            raw,
          })
          return events
        }
        return []
      }
      default:
        // message_delta / message_stop carry no display text.
        return []
    }
  }

  permissionRequested(args: {
    toolName: string
    input: Record<string, unknown>
    request: AgentPermissionRequest
    toolId: string
  }): RuntimeAgentCanonicalEventInput {
    return {
      kind: 'permission.requested',
      status: 'blocked',
      parentId: args.toolId,
      source: CLAUDE_CODE_EVENT_SOURCE,
      payload: {
        permissionId: args.request.permissionId,
        toolId: args.toolId,
        toolName: args.toolName,
        request: args.request,
        tool: claudeToolMetadata(args.toolName),
      },
      raw: {
        __adapter: CLAUDE_CODE_EVENT_SOURCE,
        toolName: args.toolName,
        input: args.input,
        inspector_run_id: this.runId,
      },
    }
  }

  private noteWorkspaceMoveCall(toolName: string, toolId: string, args: Record<string, unknown>): void {
    if (toolName === WORKSPACE_MOVE_TOOL_NAME) this.workspaceMoveCall = { toolId, args }
  }

  /**
   * The row of the call that asked for a move, kept in step with the move
   * itself: live while the session is on its way, then where it went or why it
   * did not go. The call's own answer only says the move was scheduled.
   */
  workspaceMoveRow(
    update: { state: 'moving'; stage?: string } | { state: 'moved' | 'failed'; text: string },
    machine: string,
    raw: unknown,
  ): RuntimeAgentCanonicalEventInput {
    // A move with no call seen by this normalizer (it ran in an earlier process) still gets one row.
    this.workspaceMoveCall ??= { toolId: `claude-workspace-move-${Date.now()}`, args: { machine } }
    const { toolId, args } = this.workspaceMoveCall
    const common = { toolName: WORKSPACE_MOVE_TOOL_NAME, toolId, label: CLAUDE_CODE_SWITCH_WORKSPACE_TOOL, args, raw }
    if (update.state === 'moving') {
      return this.buildToolUpdate({
        ...common,
        ...(update.stage ? { result: { progress: { stage: update.stage } } } : {}),
      })
    }
    this.workspaceMoveCall = undefined
    return this.buildToolUpdate({
      ...common,
      kind: 'tool.completed',
      status: update.state === 'moved' ? 'completed' : 'failed',
      result: update.state === 'moved'
        ? { success: { text: update.text, move: { state: 'moved' } } }
        : { error: { message: update.text } },
    })
  }

  systemNotice(
    message: string,
    raw: unknown,
    level: 'info' | 'warning' = 'warning',
    display: 'notice' | 'status' = 'notice',
  ): RuntimeAgentCanonicalEventInput {
    return {
      kind: 'system.notice',
      source: CLAUDE_CODE_EVENT_SOURCE,
      payload: { level, message, display },
      raw,
    }
  }

  /**
   * True when this tool_result reports a background launch (the task keeps
   * running): a Bash `backgroundTaskId`, an Agent `async_launched`, a
   * task_started already seen for this tool_use, or Bash's textual launch line.
   */
  private isBackgroundLaunch(
    evt: ClaudeAssistantLikeMessage,
    toolUseId: string,
    success: unknown,
  ): boolean {
    if (this.backgroundToolUseIds.has(toolUseId)) return true
    for (const candidate of [success, evt.tool_use_result]) {
      if (!candidate || typeof candidate !== 'object') continue
      const record = candidate as { backgroundTaskId?: unknown; status?: unknown }
      if (typeof record.backgroundTaskId === 'string' && record.backgroundTaskId.trim()) return true
      if (record.status === 'async_launched') return true
    }
    const text = success && typeof success === 'object' && typeof (success as { text?: unknown }).text === 'string'
      ? (success as { text: string }).text
      : ''
    return /running in background with id/i.test(text)
  }

  turnErrorFromMessage(message: string, raw: unknown = null): RuntimeAgentCanonicalEventInput {
    return {
      kind: 'turn.error',
      status: 'failed',
      source: CLAUDE_CODE_EVENT_SOURCE,
      payload: { message },
      raw: raw ?? {
        __adapter: CLAUDE_CODE_EVENT_SOURCE,
        inspector_run_id: this.runId,
        error: { message },
      },
    }
  }

  /**
   * Build a `tool.started` canonical event keyed by the Claude `tool_use.id`.
   * The canonical `toolName` is the display name (Radius browser MCP prefix stripped)
   * so the interleaved browser UI recognizes it; label/kind/metadata derive from
   * the raw name (they handle the prefix internally).
   */
  /** Record the structured outcome of a Radius browser tool call (see `pendingBrowserToolResults`). */
  recordBrowserToolResult(metadata: ClaudeCodeBrowserToolResultMetadata): void {
    this.pendingBrowserToolResults.push(metadata)
    // Bound the ledger: a result whose tool_result never arrives (cancelled
    // turn) must not pin memory or mis-match a much later call.
    while (this.pendingBrowserToolResults.length > 32) this.pendingBrowserToolResults.shift()
    const target = getBrowserHarnessTarget(metadata.toolName, metadata.args, { success: { details: metadata.details } })
    if (target?.url) this.lastBrowserTarget = target
  }

  private takeBrowserToolResult(
    toolName: string,
    args: Record<string, unknown> | undefined,
  ): ClaudeCodeBrowserToolResultMetadata | undefined {
    if (!toolName.startsWith(BROWSER_MCP_PREFIX)) return undefined
    const bareName = displayToolName(toolName)
    const argsJson = stableArgsJson(args)
    let index = this.pendingBrowserToolResults.findIndex((entry) => (
      entry.toolName === bareName && stableArgsJson(entry.args) === argsJson
    ))
    if (index < 0) index = this.pendingBrowserToolResults.findIndex((entry) => entry.toolName === bareName)
    if (index < 0) return undefined
    const [entry] = this.pendingBrowserToolResults.splice(index, 1)
    return entry
  }

  /**
   * Stamp the last reported browser target onto the args of a browser tool
   * that acts on the selected target implicitly, so its running row can show
   * the page favicon before the result arrives. The completed row re-reads the
   * target from the result, which wins over args in chat-core.
   */
  private withInheritedBrowserTarget(
    toolName: string,
    args: Record<string, unknown>,
  ): Record<string, unknown> {
    if (!toolName.startsWith(BROWSER_MCP_PREFIX) || !this.lastBrowserTarget) return args
    if (!BROWSER_TOOLS_USING_SELECTED_TARGET.has(displayToolName(toolName))) return args
    if (args.browserTarget !== undefined || args.target !== undefined) return args
    return { ...args, browserTarget: this.lastBrowserTarget }
  }

  private buildToolStarted(
    toolName: string,
    toolId: string,
    args: Record<string, unknown>,
    raw: unknown,
  ): RuntimeAgentCanonicalEventInput {
    const kind = claudeToolKind(toolName)
    return toolEvent({
      kind: 'tool.started',
      status: 'running',
      toolId,
      toolName: displayToolName(toolName),
      label: withSubagentDescription(claudeToolLabel(toolName, kind, false), toolName, args),
      ...(Object.keys(args).length ? { args } : {}),
      tool: claudeToolMetadata(toolName, args),
      raw,
    })
  }

  /**
   * Reconcile the initial row, block stop and aggregate assistant by tool id.
   * Only forward another update if the source reveals new arguments.
   */
  private emitToolStarted(
    toolName: string,
    toolId: string,
    args: Record<string, unknown>,
    raw: unknown,
  ): RuntimeAgentCanonicalEventInput[] {
    const existing = this.toolInfoByCallId.get(toolId)
    const merged = this.withInheritedBrowserTarget(toolName, { ...(existing?.args ?? {}), ...args })
    this.toolInfoByCallId.set(toolId, { name: toolName, args: merged })
    this.noteWorkspaceMoveCall(toolName, toolId, merged)
    if (isHiddenInternalTool(toolName)) return []
    this.seedSubagentActivity(toolName, toolId)
    if (!this.streamStartedToolIds.has(toolId)) {
      this.streamStartedToolIds.add(toolId)
      return [this.buildToolStarted(toolName, toolId, merged, raw)]
    }
    return argsRevealNew(existing?.args, args) ? [this.buildToolStarted(toolName, toolId, merged, raw)] : []
  }

  private normalizeAssistant(evt: ClaudeAssistantLikeMessage, raw: ClaudeRaw): RuntimeAgentCanonicalEventInput[] {
    const content = evt.message?.content
    if (!Array.isArray(content) || content.length === 0) return []
    // Must match the id used by the streamed message.delta events so the reducer
    // reconciles them into one item (the completed text then replaces the deltas).
    const messageId = evt.message?.id ?? this.streamMessageId ?? evt.uuid
    const events: RuntimeAgentCanonicalEventInput[] = []

    for (const [blockIndex, block] of content.entries()) {
      if (block.type === 'text') {
        const itemId = this.blockItemId(messageId, this.takeStreamBlockIndex(messageId, 'text', blockIndex))
        const text = typeof block.text === 'string' ? block.text : ''
        if (!text || text.trim().toLowerCase() === 'none') continue
        if (this.pendingCompactErrorEcho && text.trim() === this.pendingCompactErrorEcho) {
          this.pendingCompactErrorEcho = undefined
          continue
        }
        this.markAssistantTextForRunningTasks()
        events.push({
          kind: 'message.completed',
          source: CLAUDE_CODE_EVENT_SOURCE,
          parentId: itemId,
          payload: { itemId, text, role: 'assistant' },
          raw,
        })
      } else if (block.type === 'thinking') {
        // When partial streaming is on, thinking already arrived as
        // reasoning.delta stream events; re-emitting it here would double it.
        if (this.streamText) continue
        const itemId = this.blockItemId(messageId, blockIndex)
        const text = typeof block.thinking === 'string' ? block.thinking : ''
        if (!text) continue
        if (!this.reasoningOpen) {
          this.reasoningOpen = true
          events.push({
            kind: 'reasoning.started',
            status: 'running',
            source: CLAUDE_CODE_EVENT_SOURCE,
            payload: { itemId, text: '' },
            raw,
          })
        }
        events.push({
          kind: 'reasoning.delta',
          source: CLAUDE_CODE_EVENT_SOURCE,
          payload: { itemId, text },
          raw,
        })
      } else if (block.type === 'tool_use') {
        const toolName = typeof block.name === 'string' ? block.name : 'tool'
        const toolId = typeof block.id === 'string' && block.id.trim() ? block.id : `claude-tool-${Date.now()}`
        const input = (block.input && typeof block.input === 'object' ? block.input : {}) as Record<string, unknown>
        // Emits the first tool.started if the stream path hasn't yet (e.g. the
        // aggregate arrived before content_block_stop), else a gap-fill update.
        events.push(...this.emitToolStarted(toolName, toolId, input, raw))
      }
    }
    return events
  }

  private normalizeUser(evt: ClaudeAssistantLikeMessage, raw: ClaudeRaw): RuntimeAgentCanonicalEventInput[] {
    const content = evt.message?.content
    if (!Array.isArray(content) || content.length === 0) return []
    const events: RuntimeAgentCanonicalEventInput[] = []

    for (const block of content) {
      if (block.type !== 'tool_result') continue
      const toolUseId = typeof block.tool_use_id === 'string' ? block.tool_use_id : ''
      const info = this.toolInfoByCallId.get(toolUseId)
      const toolName = info?.name ?? 'tool'
      const toolId = toolUseId || `claude-tool-${Date.now()}`
      const isError = block.is_error === true
      if (isHiddenInternalTool(toolName)) {
        this.toolInfoByCallId.delete(toolUseId)
        this.streamStartedToolIds.delete(toolUseId)
        continue
      }
      const kind = claudeToolKind(toolName)
      // For file tools, enrich result.success with renderer-shaped metadata built
      // from the captured args so the completed card shows +N -M and a diff panel.
      const resultPayload = parseToolResultPayload(block.content, isError)

      // A background launch is not a completion: the task is still running, so
      // the row stays live and task_notification completes it later.
      if (!isError && toolUseId && this.isBackgroundLaunch(evt, toolUseId, resultPayload.success)) {
        this.backgroundToolUseIds.add(toolUseId)
        const description = descriptionFromArgs(info?.args)
        events.push(this.buildToolUpdate({
          toolName,
          toolId,
          label: `Running in background: ${description ?? claudeToolLabel(toolName, kind, false)}`,
          // Args updates replace the row's payload wholesale, so this emit
          // must re-stamp the task id or the strip loses its stop handle.
          args: withBackgroundTaskId(info?.args, this.taskIdForToolUseId(toolUseId)),
          background: true,
          raw,
        }))
        continue
      }

      this.toolInfoByCallId.delete(toolUseId)
      const fileMeta = isError ? undefined : fileResultMetadata(toolName, info?.args ?? {}, evt.tool_use_result, this.cwd)
      // Always consume the executor ledger entry so it stays in step with the
      // stream, then prefer whatever structured payload the SDK forwarded.
      const ledgerEntry = this.takeBrowserToolResult(toolName, info?.args)
      const browserDetails = !isError && kind === 'browser'
        ? (browserPresentationFromClaudeToolResult(block.structuredContent, evt.tool_use_result)
          ?? (ledgerEntry?.details && typeof ledgerEntry.details === 'object'
            ? ledgerEntry.details as Record<string, unknown>
            : undefined))
        : undefined
      const result = fileMeta
        ? {
            ...resultPayload,
            success: {
              ...(resultPayload.success && typeof resultPayload.success === 'object'
                ? (resultPayload.success as Record<string, unknown>)
                : {}),
              ...fileMeta,
            },
          }
        : browserDetails
          ? {
              ...resultPayload,
              success: {
                ...(resultPayload.success && typeof resultPayload.success === 'object'
                  ? (resultPayload.success as Record<string, unknown>)
                  : {}),
                details: browserDetails,
              },
            }
        : resultPayload
      const completedToolName = displayToolName(toolName)
      const completedLabel = withSubagentDescription(claudeToolLabel(toolName, kind, true), toolName, info?.args)
      const planMutation = isError
        ? undefined
        : claudePlanMutation(toolName, info?.args ?? {}, result)
      events.push(toolEvent({
        kind: 'tool.completed',
        status: isError ? 'failed' : 'completed',
        toolId,
        toolName: completedToolName,
        label: completedLabel,
        ...(info?.args ? { args: info.args } : {}),
        result,
        ...(planMutation ? { planMutation } : {}),
        tool: claudeToolMetadata(toolName, info?.args),
        raw,
      }))
      // File edits also emit the first-class file.patch.updated contract the
      // Last-turn diffs pipeline consumes (mirrors Codex/Cursor/pi), instead of
      // relying on the journal's legacy tool.completed payload scrape.
      if (fileMeta) {
        for (const file of filePatchesFromToolCompletion({
          toolName: completedToolName,
          toolLabel: completedLabel,
          toolKind: kind,
          args: info?.args,
          result,
        })) {
          events.push({
            kind: 'file.patch.updated',
            status: 'completed',
            parentId: toolId,
            source: CLAUDE_CODE_EVENT_SOURCE,
            payload: { toolId, toolName: completedToolName, file },
            raw,
          })
        }
      }
    }
    return events
  }

  private normalizeResult(evt: ClaudeAssistantLikeMessage, raw: ClaudeRaw): RuntimeAgentCanonicalEventInput[] {
    this.reasoningOpen = false
    // A successful result ends the turn; the runner owns turn completion. Only a
    // hard error needs to surface as a turn.error so the UI shows the message.
    // Suppress Claude Code CLI's internal `[ede_diagnostic]` empty-turn frames
    // emitted during mid-turn steering (they are not actionable user errors).
    if (evt.is_error) {
      const message = evt.result?.trim() || evt.errors?.filter((error) => error.trim()).join('\n')
      if (message && !/^\[ede_diagnostic\]/i.test(message)) {
        return [this.turnErrorFromMessage(message, raw)]
      }
    }
    return []
  }

  /**
   * Complete a subagent permission card row after the decision. The card was
   * created by permissionRequested (subagent tool_uses render no rows of their
   * own), and later subagent traffic is suppressed, so no SDK message will
   * ever resolve it — Radius closes it out explicitly.
   */
  subagentPermissionResolved(args: {
    toolName: string
    toolId: string
    summary: string
    outcome: 'allow' | 'deny' | 'timeout'
  }): RuntimeAgentCanonicalEventInput {
    return this.buildToolUpdate({
      toolName: args.toolName,
      toolId: args.toolId,
      kind: 'tool.completed',
      status: args.outcome === 'allow' ? 'completed' : 'cancelled',
      label: args.outcome === 'allow'
        ? `Approved: ${args.summary}`
        : args.outcome === 'timeout'
          ? `Denied (no answer): ${args.summary}`
          : `Denied: ${args.summary}`,
      raw: {
        __adapter: CLAUDE_CODE_EVENT_SOURCE,
        inspector_run_id: this.runId,
        reason: 'subagent-permission',
        outcome: args.outcome,
      },
    })
  }

  /** Same-id `tool.started`/`tool.completed` re-emit used for label/status updates. */
  private buildToolUpdate(args: {
    toolName: string
    toolId: string
    label: string
    kind?: 'tool.started' | 'tool.completed'
    status?: RuntimeAgentCanonicalEventInput['status']
    args?: Record<string, unknown>
    result?: unknown
    /** Task-backed rows anchor in creation order instead of floating like live spinners. */
    background?: boolean
    raw: unknown
  }): RuntimeAgentCanonicalEventInput {
    return toolEvent({
      kind: args.kind ?? 'tool.started',
      status: args.status ?? 'running',
      toolId: args.toolId,
      toolName: displayToolName(args.toolName),
      label: args.label,
      // Every buildToolUpdate call exists to change the row's text (live
      // activity, completion past-tense); plain re-emits never touch labels.
      labelAuthoritative: true,
      ...(args.args && Object.keys(args.args).length ? { args: args.args } : {}),
      ...(args.result !== undefined ? { result: args.result } : {}),
      tool: args.background
        ? { ...claudeToolMetadata(args.toolName, args.args), background: true }
        : claudeToolMetadata(args.toolName, args.args),
      raw: args.raw,
    })
  }

  /**
   * Collapse a subagent-originated message into a live one-line label on the
   * owning Agent tool row ("{description} · {last tool} · {n} tools · {s}s").
   * Only assistant tool_use blocks advance the counters; everything else from
   * the subagent (text, thinking, tool results, stream deltas) is suppressed.
   */
  /** Start a subagent's elapsed-time clock when its Agent tool_use registers. */
  private seedSubagentActivity(toolName: string, toolId: string): void {
    if (toolName !== 'Agent' && toolName !== 'Task') return
    if (this.subagentActivityByParentId.has(toolId)) return
    this.subagentActivityByParentId.set(toolId, { toolUses: 0, startedAtMs: Date.now() })
  }

  private normalizeSubagentMessage(
    parentToolUseId: string,
    evt: ClaudeAssistantLikeMessage,
    raw: ClaudeRaw,
  ): RuntimeAgentCanonicalEventInput[] {
    if (evt.type !== 'assistant') return []
    const content = evt.message?.content
    if (!Array.isArray(content)) return []
    const toolUses = content.filter(
      (block): block is Extract<ClaudeContentBlock, { type: 'tool_use' }> => block.type === 'tool_use',
    )
    if (toolUses.length === 0) return []

    let activity = this.subagentActivityByParentId.get(parentToolUseId)
    if (!activity) {
      // Fallback only: seedSubagentActivity normally created this at the
      // Agent tool_use, so elapsed time includes subagent startup latency.
      activity = { toolUses: 0, startedAtMs: Date.now() }
      this.subagentActivityByParentId.set(parentToolUseId, activity)
    }
    activity.toolUses += toolUses.length
    const lastName = toolUses[toolUses.length - 1]?.name
    if (typeof lastName === 'string' && lastName.trim()) activity.lastToolName = lastName

    // The parent Agent row must still be live; once it completed (tool_result
    // or task_notification) stray subagent frames stop updating it.
    const parent = this.toolInfoByCallId.get(parentToolUseId)
    if (!parent) return []
    const description = typeof parent.args.description === 'string' ? parent.args.description : undefined
    const elapsedSeconds = Math.max(1, Math.round((Date.now() - activity.startedAtMs) / 1000))
    return [this.buildToolUpdate({
      toolName: parent.name,
      toolId: parentToolUseId,
      label: composeActivityLabel(description ?? 'Subagent', {
        lastToolName: activity.lastToolName,
        toolUses: activity.toolUses,
        elapsedSeconds,
      }),
      args: parent.args,
      background: true,
      raw,
    })]
  }

  /** Elapsed-time heartbeat on a long-running top-level tool row. */
  private normalizeToolProgress(evt: ClaudeToolProgressMessage, raw: ClaudeRaw): RuntimeAgentCanonicalEventInput[] {
    if (evt.parent_tool_use_id) return []
    const toolId = typeof evt.tool_use_id === 'string' && evt.tool_use_id.trim() ? evt.tool_use_id : undefined
    if (!toolId) return []
    const info = this.toolInfoByCallId.get(toolId)
    if (!info) return []
    const elapsedSeconds = Math.round(evt.elapsed_time_seconds ?? 0)
    // Sub-5s heartbeats are churn; the plain label already covers that window.
    if (elapsedSeconds < 5) return []
    const kind = claudeToolKind(info.name)
    return [this.buildToolUpdate({
      toolName: info.name,
      toolId,
      label: `${claudeToolLabel(info.name, kind, false)} (${elapsedSeconds}s)`,
      args: info.args,
      raw,
    })]
  }

  private normalizeSystem(evt: ClaudeTaskMessage, raw: ClaudeRaw): RuntimeAgentCanonicalEventInput[] {
    switch (evt.subtype) {
      case 'task_started':
        return this.normalizeTaskStarted(evt, raw)
      case 'task_progress':
        return this.normalizeTaskProgress(evt, raw)
      case 'task_notification':
        return this.normalizeTaskNotification(evt, raw)
      case 'task_updated':
        return this.normalizeTaskUpdated(evt, raw)
      case 'hook_started':
      case 'hook_progress':
      case 'hook_response':
        return this.normalizeHookMessage(evt as ClaudeSystemInfoMessage, raw)
      case 'informational':
        return this.normalizeInformational(evt as ClaudeSystemInfoMessage, raw)
      case 'notification':
        return this.normalizeNotification(evt as ClaudeSystemInfoMessage, raw)
      case 'status':
        return this.normalizeStatus(evt as ClaudeSystemInfoMessage, raw)
      case 'compact_boundary':
        return this.normalizeCompactBoundary(evt as ClaudeCompactBoundaryMessage, raw)
      case 'permission_denied':
        return this.normalizePermissionDenied(evt as ClaudeSystemInfoMessage, raw)
      default:
        // init/thinking_tokens/etc. are UI noise; session handling stays in the manager.
        return []
    }
  }

  /**
   * Hooks render as tool rows so the transcript shows why the loop paused or
   * resumed (Stop hooks resuming the model, PostToolUse hooks blocking): the
   * `hook_started` frame opens a running row, `hook_response` completes it with
   * the outcome. `hook_progress` keeps the row live without repainting.
   */
  setSuppressSessionStartResumeHooks(enabled: boolean): void {
    this.suppressSessionStartResumeHooks = enabled
    if (!enabled) this.suppressedHookIds.clear()
  }

  private normalizeHookMessage(evt: ClaudeSystemInfoMessage, raw: ClaudeRaw): RuntimeAgentCanonicalEventInput[] {
    const hookId = typeof evt.hook_id === 'string' && evt.hook_id.trim() ? evt.hook_id : undefined
    if (!hookId) return []
    const toolId = `claude-hook-${hookId}`
    const eventName = evt.hook_event?.trim() ?? ''
    const name = evt.hook_name?.trim() || eventName || 'hook'
    const isSessionStartResume =
      eventName === 'SessionStart'
      && (name === 'SessionStart:resume' || name === 'resume')

    if (evt.subtype === 'hook_started') {
      if (this.suppressSessionStartResumeHooks && isSessionStartResume) {
        this.suppressedHookIds.add(hookId)
        return []
      }
      this.hookInfoById.set(hookId, { name, event: eventName })
      return [this.buildToolUpdate({
        toolName: 'Hook',
        toolId,
        label: eventName ? `Running ${eventName} hook: ${hookDisplayName(name, eventName)}` : `Running hook: ${name}`,
        args: { hook_name: name, ...(eventName ? { hook_event: eventName } : {}) },
        raw,
      })]
    }
    if (evt.subtype === 'hook_progress') return []

    // hook_response — complete the row (creating it if hook_started was missed).
    const wasSuppressed = this.suppressedHookIds.delete(hookId)
    const info = this.hookInfoById.get(hookId)
    this.hookInfoById.delete(hookId)
    const displayName = info?.name ?? name
    const displayEvent = info?.event || eventName
    const outcome = evt.outcome === 'error' ? 'failed' as const
      : evt.outcome === 'cancelled' ? 'cancelled' as const
        : 'completed' as const
    if (
      outcome !== 'failed'
      && (wasSuppressed || (this.suppressSessionStartResumeHooks && displayEvent === 'SessionStart' && (displayName === 'SessionStart:resume' || displayName === 'resume')))
    ) {
      return []
    }
    const output = (evt.output ?? evt.stdout ?? '').trim()
    const errorText = (evt.stderr ?? evt.output ?? '').trim()
    const label = outcome === 'failed'
      ? `Hook failed: ${displayName}`
      : outcome === 'cancelled'
        ? `Hook cancelled: ${displayName}`
        : displayEvent ? `Ran ${displayEvent} hook: ${hookDisplayName(displayName, displayEvent)}` : `Ran hook: ${displayName}`
    return [this.buildToolUpdate({
      toolName: 'Hook',
      toolId,
      kind: 'tool.completed',
      status: outcome,
      label,
      result: outcome === 'failed'
        ? { error: { message: errorText || label } }
        : { success: { text: output || label } },
      raw,
    })]
  }

  /**
   * Loop banners (hook feedback, Stop-hook block reasons, slash-command
   * output). `info` is transcript-only noise per the SDK contract; the rest
   * render as notices so a hook-forced continuation or block is explained.
   */
  private normalizeInformational(evt: ClaudeSystemInfoMessage, raw: ClaudeRaw): RuntimeAgentCanonicalEventInput[] {
    const content = evt.content?.trim()
    if (!content || evt.level === 'info') return []
    return [this.systemNotice(content, raw, evt.level === 'warning' ? 'warning' : 'info')]
  }

  private normalizeNotification(evt: ClaudeSystemInfoMessage, raw: ClaudeRaw): RuntimeAgentCanonicalEventInput[] {
    const text = evt.text?.trim()
    if (!text) return []
    const urgent = evt.priority === 'high' || evt.priority === 'immediate'
    return [this.systemNotice(text, raw, urgent ? 'warning' : 'info')]
  }

  private compactionToolEvent(args: {
    kind: 'tool.started' | 'tool.completed'
    status: RuntimeAgentCanonicalEventInput['status']
    toolId: string
    label: string
    result?: unknown
    raw: unknown
  }): RuntimeAgentCanonicalEventInput {
    return toolEvent({
      kind: args.kind,
      status: args.status,
      toolId: args.toolId,
      toolName: COMPACTION_TOOL_NAME,
      label: args.label,
      ...(args.result !== undefined ? { result: args.result } : {}),
      tool: COMPACTION_TOOL_METADATA,
      raw: args.raw,
    })
  }

  private openCompactionRow(raw: ClaudeRaw): RuntimeAgentCanonicalEventInput {
    const toolId = `claude-compaction-${this.runId}-${++this.compactionCount}`
    this.activeCompactionToolId = toolId
    return this.compactionToolEvent({
      kind: 'tool.started',
      status: 'running',
      toolId,
      label: 'Compacting context',
      raw,
    })
  }

  /** Only compaction is worth surfacing; `requesting` fires every API call. */
  private normalizeStatus(evt: ClaudeSystemInfoMessage, raw: ClaudeRaw): RuntimeAgentCanonicalEventInput[] {
    if (evt.status === 'compacting') {
      return [this.openCompactionRow(raw)]
    }
    if (evt.compact_result === 'failed') {
      const toolId = this.activeCompactionToolId
        ?? `claude-compaction-${this.runId}-${++this.compactionCount}`
      this.activeCompactionToolId = undefined
      const detail = evt.compact_error?.trim()
      this.pendingCompactErrorEcho = detail || undefined
      return [this.compactionToolEvent({
        kind: 'tool.completed',
        status: 'failed',
        toolId,
        label: 'Context compaction failed',
        // CompactionTool renders `result.error` (a string) as the failure detail.
        result: { error: detail || 'Compaction failed.' },
        raw,
      })]
    }
    // compact_result 'success' is deliberately silent: the compact_boundary
    // that follows completes the row with the token stats.
    return []
  }

  /**
   * Successful compaction marker (manual /compact and auto alike): completes
   * the row opened by `status: compacting`, mirroring Pi's `PiCompaction`
   * payload contract (`result.success.tokensBefore` drives the summary text).
   */
  private normalizeCompactBoundary(evt: ClaudeCompactBoundaryMessage, raw: ClaudeRaw): RuntimeAgentCanonicalEventInput[] {
    const events: RuntimeAgentCanonicalEventInput[] = []
    if (!this.activeCompactionToolId) events.push(this.openCompactionRow(raw))
    const toolId = this.activeCompactionToolId as string
    this.activeCompactionToolId = undefined

    const pre = evt.compact_metadata?.pre_tokens
    const tokensBefore = typeof pre === 'number' && Number.isFinite(pre) && pre > 0 ? pre : undefined
    const markdown = tokensBefore !== undefined
      ? `Summarized ~${tokenCountLabel(tokensBefore)} tokens of earlier conversation to free up context.`
      : 'Summarized earlier conversation to free up context.'
    events.push(this.compactionToolEvent({
      kind: 'tool.completed',
      status: 'completed',
      toolId,
      label: 'Compacted context',
      result: {
        success: {
          markdown,
          title: 'Context compacted',
          ...(tokensBefore !== undefined ? { tokensBefore } : {}),
        },
      },
      raw,
    }))
    return events
  }

  /** A tool call auto-denied without a prompt (deny rule, dontAsk) — say so. */
  private normalizePermissionDenied(evt: ClaudeSystemInfoMessage, raw: ClaudeRaw): RuntimeAgentCanonicalEventInput[] {
    const toolName = evt.tool_name?.trim()
    if (!toolName) return []
    return [this.systemNotice(`Permission rules denied a ${toolName} call.`, raw, 'warning')]
  }

  /**
   * Resolve (or create) the tracked task record for a task message. The tool row
   * is the spawning tool_use when the SDK provides it, otherwise a synthetic
   * `claude-task-<id>` row so ambient tasks still render.
   */
  private ensureTaskInfo(evt: ClaudeTaskMessage, opts?: { updateDescription?: boolean }): ClaudeTaskInfo | undefined {
    const taskId = evt.task_id
    if (!taskId) return undefined
    const existing = this.taskInfoByTaskId.get(taskId)
    if (existing) {
      if (opts?.updateDescription !== false && evt.description?.trim()) {
        existing.description = evt.description.trim()
      }
      return existing
    }
    const spawningTool = evt.tool_use_id ? this.toolInfoByCallId.get(evt.tool_use_id) : undefined
    const info: ClaudeTaskInfo = {
      toolId: evt.tool_use_id ?? `claude-task-${taskId}`,
      toolName: spawningTool?.name ?? taskToolNameForTaskType(evt.task_type, evt.subagent_type),
      description: evt.description?.trim() || 'background task',
      skipTranscript: evt.skip_transcript === true || evt.ambient === true,
    }
    this.taskInfoByTaskId.set(taskId, info)
    return info
  }

  private normalizeTaskStarted(evt: ClaudeTaskMessage, raw: ClaudeRaw): RuntimeAgentCanonicalEventInput[] {
    if (evt.task_id && (this.terminalTaskIds.has(evt.task_id) || this.cancelledTaskIds.has(evt.task_id))) return []
    if (evt.task_id && this.liveTaskIds && !this.liveTaskIds.has(evt.task_id)) {
      // A new start may precede its level update. An older snapshot cannot
      // veto it, but a late start for an already-known task must not undo a
      // snapshot that removed that task or classified it as ambient.
      if (this.snapshotKnownTaskIds.has(evt.task_id) || this.taskInfoByTaskId.has(evt.task_id)) return []
      if (!evt.ambient && !evt.skip_transcript) this.liveTaskIds.add(evt.task_id)
    }
    const info = this.ensureTaskInfo(evt)
    if (!info) return []
    // The spawning tool's launch result must not complete the row (see
    // isBackgroundLaunch); mark it before that result arrives.
    if (evt.tool_use_id) this.backgroundToolUseIds.add(evt.tool_use_id)
    if (info.skipTranscript) return []
    const spawningTool = evt.tool_use_id ? this.toolInfoByCallId.get(evt.tool_use_id) : undefined
    return [this.buildToolUpdate({
      toolName: info.toolName,
      toolId: info.toolId,
      label: `Running in background: ${info.description}`,
      // The task id rides the row args so the strip can address stopTask.
      args: withBackgroundTaskId(spawningTool?.args, evt.task_id),
      background: true,
      raw,
    })]
  }

  /** The task registered for a spawning tool call, for re-stamping row args. */
  private taskIdForToolUseId(toolUseId: string): string | undefined {
    for (const [taskId, info] of this.taskInfoByTaskId) {
      if (info.toolId === toolUseId) return taskId
    }
    return undefined
  }

  /**
   * A task row is still displayable while its spawning tool row is live (in
   * toolInfoByCallId) or it is a synthetic task-only row. Once a row has been
   * completed, later task chatter must not reopen or repaint it.
   */
  private taskRowIsLive(info: ClaudeTaskInfo): boolean {
    return info.toolId.startsWith('claude-task-') || this.toolInfoByCallId.has(info.toolId)
  }

  private normalizeTaskProgress(evt: ClaudeTaskMessage, raw: ClaudeRaw): RuntimeAgentCanonicalEventInput[] {
    if (evt.task_id && this.liveTaskIds && !this.liveTaskIds.has(evt.task_id)) return []
    // task_progress carries the live activity line ("Reading package.json") in
    // its description field — it must not overwrite the task's real
    // description, which names completion rows ("Finished in background: …").
    const info = this.ensureTaskInfo(evt, { updateDescription: false })
    if (!info || info.skipTranscript || !this.taskRowIsLive(info)) return []
    const durationMs = evt.usage?.duration_ms
    const activityLabel = composeActivityLabel(evt.summary?.trim() || info.description, {
      lastToolName: evt.last_tool_name,
      toolUses: evt.usage?.tool_uses,
      elapsedSeconds: typeof durationMs === 'number' ? Math.max(1, Math.round(durationMs / 1000)) : undefined,
    })
    info.lastActivity = activityLabel
    const events = [this.buildToolUpdate({
      toolName: info.toolName,
      toolId: info.toolId,
      label: activityLabel,
      background: true,
      raw,
    })]
    // While the turn holds on this task, mirror the live activity onto the
    // trailing wait row so the bottom of the transcript shows progress too.
    if (this.backgroundWaitRow) {
      events.push(this.buildToolUpdate({
        toolName: 'Agent',
        toolId: this.backgroundWaitRow.toolId,
        label: `Waiting on: ${activityLabel}`,
        args: this.backgroundWaitArgs(),
        background: true,
        raw,
      }))
    }
    return events
  }

  private normalizeTaskNotification(evt: ClaudeTaskMessage, raw: ClaudeRaw): RuntimeAgentCanonicalEventInput[] {
    if (evt.task_id && this.cancelledTaskIds.delete(evt.task_id)) return []
    if (evt.task_id) this.terminalTaskIds.add(evt.task_id)
    const info = this.ensureTaskInfo(evt)
    if (!info) return []
    if (evt.task_id) this.taskInfoByTaskId.delete(evt.task_id)
    this.toolInfoByCallId.delete(info.toolId)
    this.subagentActivityByParentId.delete(info.toolId)
    this.backgroundToolUseIds.delete(info.toolId)
    if (info.skipTranscript) return []

    const failed = evt.status === 'failed'
    const stopped = evt.status === 'stopped'
    const summary = evt.summary?.trim() || info.description
    const details: Record<string, unknown> = {
      ...(summary ? { text: summary } : {}),
      ...(evt.output_file ? { output_file: evt.output_file } : {}),
      ...(evt.usage ? { usage: evt.usage } : {}),
    }
    const status = failed ? 'failed' as const : stopped ? 'cancelled' as const : 'completed' as const
    const isSubagentRow = info.toolName === 'Agent' || info.toolName === 'Task'
    const label = failed
      ? `Background task failed: ${info.description}`
      : stopped
        ? `Stopped background task: ${info.description}`
        : isSubagentRow
          ? `Ran subagent: ${info.description}`
          : `Finished in background: ${info.description}`
    const events = [this.buildToolUpdate({
      toolName: info.toolName,
      toolId: info.toolId,
      kind: 'tool.completed',
      status,
      label,
      result: failed ? { error: { message: summary, ...details } } : { success: details },
      background: true,
      raw,
    })]
    // The marker announces the completion at the CURRENT stream position, so
    // it keeps the announcement phrasing even when the anchored row above
    // flipped to its past-tense identity ("Ran subagent: …").
    const markerLabel = status === 'completed' ? `Finished in background: ${info.description}` : label
    if (this.backgroundWaitRow) {
      // The trailing wait row is already at the current stream position, so it
      // plays the marker's role: complete it with this settlement, and re-arm
      // a fresh wait row when other visible tasks are still holding the turn.
      const row = this.backgroundWaitRow
      this.backgroundWaitRow = null
      events.push(this.buildToolUpdate({
        toolName: 'Agent',
        toolId: row.toolId,
        kind: 'tool.completed',
        status,
        label: markerLabel,
        // The settled task keeps the completed row routed to (and expandable
        // in) the background-wait presentation.
        args: { backgroundWait: { tasks: [{ id: info.toolId, description: info.description }] } },
        result: status === 'failed' ? { error: details } : { success: details },
        background: true,
        raw,
      }))
      if ([...this.taskInfoByTaskId.values()].some((task) => !task.skipTranscript)) {
        events.push(...this.beginBackgroundHold())
      }
      return events
    }
    const marker = this.buildSettledMarker(info, status, markerLabel, details, raw)
    if (marker) events.push(marker)
    return events
  }

  /**
   * The SDK turn ended while background tasks still run and the session
   * manager is holding the Radius turn open. Append the trailing wait row — the
   * visible reason the send button keeps playing — anchored after the final
   * text (background rows keep creation order). Safe to call while a row is
   * active: it re-emits the same row with a fresh label.
   */
  beginBackgroundHold(labelOverride?: string): RuntimeAgentCanonicalEventInput[] {
    const visible = this.visibleBackgroundTasks()
    const label = labelOverride ?? (visible.length === 1
      ? `Waiting on background task: ${visible[0].description}`
      : visible.length > 1
        ? `Waiting on ${visible.length} background tasks`
        : 'Waiting on background work')
    if (!this.backgroundWaitRow) {
      this.backgroundWaitRow = { toolId: `claude-bgwait-${++this.backgroundWaitSeq}` }
    }
    // 'Agent' keeps the row a standalone live line in the renderer: other
    // tool names are absorbed into collapsed interleaved batches (and Bash
    // rows without a command are hidden entirely), which would bury the one
    // row whose job is to trail the transcript. The backgroundWait args route
    // it to the expandable wait presentation instead of the subagent line.
    return [this.buildToolUpdate({
      toolName: 'Agent',
      toolId: this.backgroundWaitRow.toolId,
      label,
      args: this.backgroundWaitArgs(),
      background: true,
      raw: this.backgroundHoldRaw('background-hold'),
    })]
  }

  /**
   * Per-task detail carried on the wait row so the renderer can expand it
   * into a task list (description + live activity). Refreshed on every wait
   * row re-emit; task_progress keeps `lastActivity` current.
   */
  private backgroundWaitArgs(): Record<string, unknown> {
    const tasks = this.visibleBackgroundTasks()
      .map((info) => ({
        id: info.toolId,
        description: info.description,
        ...(info.lastActivity ? { activity: info.lastActivity } : {}),
      }))
    return { backgroundWait: { tasks } }
  }

  private visibleBackgroundTasks(): ClaudeTaskInfo[] {
    return [...this.taskInfoByTaskId.entries()]
      .filter(([id, info]) => !info.skipTranscript && (!this.liveTaskIds || this.liveTaskIds.has(id)))
      .map(([, info]) => info)
  }

  /**
   * The held turn is ending before its tasks settled (displaced by a new
   * human turn, or the session died): close the wait row so it never lingers
   * as a running spinner inside a finished transcript. No-op when task
   * settlement already completed it.
   */
  endBackgroundHold(label = 'Continuing in background'): RuntimeAgentCanonicalEventInput[] {
    const row = this.backgroundWaitRow
    if (!row) return []
    this.backgroundWaitRow = null
    return [this.buildToolUpdate({
      toolName: 'Agent',
      toolId: row.toolId,
      kind: 'tool.completed',
      status: 'completed',
      label,
      args: this.backgroundWaitArgs(),
      result: { success: { text: label } },
      background: true,
      raw: this.backgroundHoldRaw('background-hold-released'),
    })]
  }

  private backgroundHoldRaw(reason: string): ClaudeRaw {
    return {
      __adapter: CLAUDE_CODE_EVENT_SOURCE,
      inspector_run_id: this.runId,
      reason,
    }
  }

  /**
   * A fresh completed row at the CURRENT stream position when a task settles
   * after assistant text streamed past its anchored launch row. The anchored
   * row completes in place (it must not move), but only a new work item after
   * that text makes the transcript demote it into the work block — the
   * tool-call boundary Codex-style streams get for free. Without it, interim
   * "the agent is still working…" text renders as final, uncollapsed text.
   */
  private buildSettledMarker(
    info: ClaudeTaskInfo,
    status: 'completed' | 'failed' | 'cancelled',
    label: string,
    details: Record<string, unknown>,
    raw: unknown,
  ): RuntimeAgentCanonicalEventInput | null {
    if (!info.textStreamedSinceStart) return null
    // 'Agent' identity for the same reason as the wait row: the marker must
    // render as a standalone line — a Bash-named row with no command arg is
    // hidden by the renderer, and any other name is absorbed into a closed
    // interleaved group where the announcement is invisible.
    return this.buildToolUpdate({
      toolName: 'Agent',
      toolId: `${info.toolId}-settled`,
      kind: 'tool.completed',
      status,
      label,
      result: status === 'failed' ? { error: details } : { success: details },
      background: true,
      raw,
    })
  }

  /** Any top-level assistant text after launch means the task's settlement needs a marker row. */
  private markAssistantTextForRunningTasks(): void {
    for (const info of this.taskInfoByTaskId.values()) {
      info.textStreamedSinceStart = true
    }
  }

  /**
   * User stop: complete every tracked background-task row as cancelled while a
   * sink is still attached to receive the events, and tombstone the task ids so
   * the SDK's own late stopped-notifications are swallowed instead of
   * resurrecting the rows (ensureTaskInfo creates records for unseen ids).
   */
  cancelRunningBackgroundTasks(): RuntimeAgentCanonicalEventInput[] {
    const events: RuntimeAgentCanonicalEventInput[] = []
    const stoppedTasks: Array<{ id: string; description: string }> = []
    for (const [taskId, info] of this.taskInfoByTaskId) {
      this.cancelledTaskIds.add(taskId)
      this.toolInfoByCallId.delete(info.toolId)
      this.subagentActivityByParentId.delete(info.toolId)
      this.backgroundToolUseIds.delete(info.toolId)
      if (info.skipTranscript || this.snapshotSettledTaskIds.has(taskId)) continue
      stoppedTasks.push({ id: info.toolId, description: info.description })
      const label = `Stopped background task: ${info.description}`
      const raw = {
        __adapter: CLAUDE_CODE_EVENT_SOURCE,
        inspector_run_id: this.runId,
        reason: 'user-stop',
        task_id: taskId,
      }
      events.push(this.buildToolUpdate({
        toolName: info.toolName,
        toolId: info.toolId,
        kind: 'tool.completed',
        status: 'cancelled',
        label,
        result: { success: { text: label } },
        background: true,
        raw,
      }))
      const marker = this.buildSettledMarker(info, 'cancelled', label, { text: label }, raw)
      if (marker) events.push(marker)
    }
    this.taskInfoByTaskId.clear()
    if (this.backgroundWaitRow) {
      const row = this.backgroundWaitRow
      this.backgroundWaitRow = null
      const label = 'Stopped background tasks'
      events.push(this.buildToolUpdate({
        toolName: 'Agent',
        toolId: row.toolId,
        kind: 'tool.completed',
        status: 'cancelled',
        label,
        args: { backgroundWait: { tasks: stoppedTasks } },
        result: { success: { text: label } },
        background: true,
        raw: this.backgroundHoldRaw('user-stop'),
      }))
    }
    return events
  }

  private normalizeTaskUpdated(evt: ClaudeTaskMessage, raw: ClaudeRaw): RuntimeAgentCanonicalEventInput[] {
    if (evt.task_id && (this.terminalTaskIds.has(evt.task_id) || (this.liveTaskIds && !this.liveTaskIds.has(evt.task_id)))) return []
    const info = evt.task_id ? this.taskInfoByTaskId.get(evt.task_id) : undefined
    if (!info) return []
    if (evt.patch?.description?.trim()) info.description = evt.patch.description.trim()
    // Terminal transitions render via task_notification; the only mid-flight
    // change worth a repaint is a foreground task being backgrounded.
    if (info.skipTranscript || evt.patch?.is_backgrounded !== true || !this.taskRowIsLive(info)) return []
    return [this.buildToolUpdate({
      toolName: info.toolName,
      toolId: info.toolId,
      label: `Running in background: ${info.description}`,
      background: true,
      raw,
    })]
  }
}

/** The user-facing description arg both Bash and Agent carry, when present. */
function descriptionFromArgs(args: Record<string, unknown> | undefined): string | undefined {
  const description = args?.description
  return typeof description === 'string' && description.trim() ? description.trim() : undefined
}

/**
 * Stamp the SDK task id into a background row's args so the renderer's strip
 * can address `stopTask`. Row args are replaced wholesale by later updates,
 * so every emit that carries args for a background row must go through this.
 */
function withBackgroundTaskId(
  args: Record<string, unknown> | undefined,
  taskId: string | undefined,
): Record<string, unknown> | undefined {
  if (!taskId) return args
  return { ...(args ?? {}), backgroundTaskId: taskId }
}

/** Subagent rows read as "Running subagent: {description}" instead of the bare verb. */
function withSubagentDescription(
  label: string,
  toolName: string,
  args: Record<string, unknown> | undefined,
): string {
  if (toolName !== 'Agent' && toolName !== 'Task') return label
  const description = descriptionFromArgs(args)
  return description ? `${label}: ${description}` : label
}

/** Best-effort tool row identity for tasks whose spawning tool is unknown. */
function taskToolNameForTaskType(taskType: string | undefined, subagentType: string | undefined): string {
  if (subagentType || taskType === 'local_agent' || taskType === 'remote_agent') return 'Agent'
  if (taskType === 'local_workflow') return 'Workflow'
  return 'Bash'
}

/** "{base} · {last tool} · {n} tools · {s}s" — the one-line live activity label. */
function composeActivityLabel(base: string, activity: {
  lastToolName?: string
  toolUses?: number
  elapsedSeconds?: number
}): string {
  const parts = [base]
  if (activity.lastToolName?.trim()) parts.push(activity.lastToolName.trim())
  if (typeof activity.toolUses === 'number' && activity.toolUses > 0) {
    parts.push(`${activity.toolUses} ${activity.toolUses === 1 ? 'tool' : 'tools'}`)
  }
  if (typeof activity.elapsedSeconds === 'number' && activity.elapsedSeconds > 0) {
    parts.push(`${activity.elapsedSeconds}s`)
  }
  return parts.join(' · ')
}
