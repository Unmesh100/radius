import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'

import * as mcpModule from '@inspector/chat-core/agent/mcp'
import type {
  AgentPermissionDecisionOption,
  AgentPermissionRequest,
  AgentPlanProposal,
  AgentQuestion,
} from '@inspector/chat-core'
import {
  awaitPermissionDecision,
  type PermissionDecisionResult,
} from '@main/lib/agent-runtime/permission-router'
import {
  buildQuestionPermissionRequest,
  mapQuestionReply,
  parseAgentQuestions,
  QUESTION_PROMPT_DECISIONS,
} from '@main/lib/agent-runtime/user-questions'
import type { BrowserShellPermissionMode } from '@shared/chat/contracts'
import type {
  RuntimeAgentCanonicalEventInput,
  RuntimeAgentPlanResponseInput,
  RuntimeAgentPlanResponseResult,
  RuntimeAgentTurnSink,
} from '@main/lib/agent-runtime/extensions/types.ts'
import type { PermissionMode, PermissionUpdate } from '@anthropic-ai/claude-agent-sdk'
import type { ClaudeCodeCanonicalEventNormalizer } from './claude-code-canonical-events.ts'

// Match the canonical normalizer's CJS interop under the node:test tsx loader.
const { parseMcpToolIdentity } = (Reflect.get(mcpModule, 'default') ?? mcpModule) as typeof mcpModule

/**
 * Claude Code permission plumbing: the SDK `canUseTool` handler and the
 * prompt/decision round-trip behind it. Kept out of the session manager so the
 * turn-lifecycle code reads without ~200 lines of prompt mechanics inline.
 */

export const CLAUDE_CODE_PERMISSION_DECISIONS: AgentPermissionDecisionOption[] = [
  { id: 'allow_once', label: 'Allow once' },
  { id: 'allow_always', label: 'Always allow' },
  { id: 'deny', label: 'Deny' },
]

/**
 * A pending permission blocks the CLI's ENTIRE session (every subagent and the
 * main turn), so a subagent's prompt fails closed after this deadline instead
 * of freezing the conversation on a card the user may never notice.
 */
export const SUBAGENT_PERMISSION_TIMEOUT_MS = 2 * 60 * 1000

/** The slice of the attached turn a permission prompt needs. */
export interface ClaudeCodePermissionTurn {
  requestId: string
  runId: string
  modelId: string
  sink: RuntimeAgentTurnSink
  autoApprove: boolean
  planMode: boolean
  permissionMode: BrowserShellPermissionMode
}

export interface ClaudeCodeCanUseToolDeps {
  /** Radius browser MCP tools are always allowed (they carry their own gating). */
  browserToolNames: ReadonlySet<string>
  /** Read at call time so prompts always track the currently attached turn. */
  getTurn: () => ClaudeCodePermissionTurn | null
  /** Null until the owning session finishes construction. */
  getNormalizer: () => ClaudeCodeCanonicalEventNormalizer | null
  /** Keep Radius's plan-only tool gate aligned with the SDK's accepted mode. */
  leavePlanMode: (mode: ClaudeCodeImplementationPermissionMode, autoApprove: boolean) => void
  /** Names the asking background agent on subagent prompt cards. */
  getTaskDescription: (agentId: string) => string | undefined
  subagentPermissionTimeoutMs?: number
}

export type ClaudeCodeCanUseToolResult =
  | {
      behavior: 'allow'
      updatedInput: Record<string, unknown>
      updatedPermissions?: PermissionUpdate[]
    }
  | { behavior: 'deny'; message: string }

export interface ClaudeCodeCanUseToolOptions {
  title?: string
  description?: string
  decisionReason?: string
  defaultToNo?: boolean
  suppressAlwaysAllowRule?: boolean
  matchedAskRule?: { source: string; toolName: string; ruleContent?: string }
  mcpServer?: { name: string; source: string }
  /** SDK permission rules that persist the current tool approval. */
  suggestions?: PermissionUpdate[]
  toolUseID: string
  agentID?: string
  signal?: AbortSignal
}

type ClaudeCodeImplementationPermissionMode = Extract<
  PermissionMode,
  'default' | 'acceptEdits' | 'bypassPermissions'
>

type ClaudeCodePlanDecision =
  | {
      kind: 'accepted'
      mode: ClaudeCodeImplementationPermissionMode
      autoApprove: boolean
      editedMarkdown?: string
    }
  | { kind: 'revise'; guidance: string; editedMarkdown?: string }
  | { kind: 'cancelled' }

type PendingClaudeCodePlan = {
  requestId: string
  permissionMode: BrowserShellPermissionMode
  resolve: (decision: ClaudeCodePlanDecision) => void
}

const pendingClaudeCodePlans = new Map<string, PendingClaudeCodePlan>()

export const CLAUDE_CODE_PLAN_FILE_MAX_BYTES = 200_000

export async function readClaudeCodePlanFile(filePath: string): Promise<string | undefined> {
  let handle: Awaited<ReturnType<typeof open>> | undefined
  try {
    // O_NONBLOCK prevents a model-supplied FIFO/device path from hanging the
    // main process during open. Only regular files are accepted after opening.
    handle = await open(filePath, constants.O_RDONLY | constants.O_NONBLOCK)
    if (!(await handle.stat()).isFile()) return undefined
    const buffer = Buffer.alloc(CLAUDE_CODE_PLAN_FILE_MAX_BYTES)
    const { bytesRead } = await handle.read(
      buffer,
      0,
      CLAUDE_CODE_PLAN_FILE_MAX_BYTES,
      0,
    )
    const text = buffer.subarray(0, bytesRead).toString('utf8').trim()
    return text || undefined
  } catch {
    return undefined
  } finally {
    await handle?.close().catch(() => {})
  }
}

export function resolveClaudeCodePlanResponse(
  input: RuntimeAgentPlanResponseInput,
): RuntimeAgentPlanResponseResult {
  const pending = pendingClaudeCodePlans.get(input.proposalId)
  if (!pending || pending.requestId !== input.requestId) {
    throw new Error('This Claude Code plan is no longer awaiting a response.')
  }
  if (input.actionId === 'revise') {
    const guidance = input.guidance?.trim()
    if (!guidance) throw new Error('Plan revision requires guidance.')
    pendingClaudeCodePlans.delete(input.proposalId)
    pending.resolve({
      kind: 'revise',
      guidance,
      ...(input.editedMarkdown?.trim() ? { editedMarkdown: input.editedMarkdown.trim() } : {}),
    })
    return {
      ok: true,
      resolution: 'revision-requested',
      continuation: { kind: 'current-turn', chatMode: 'plan' },
    }
  }
  if (input.actionId !== 'implement' && input.actionId !== 'implement-auto') {
    throw new Error(`Unsupported Claude Code plan action: ${input.actionId}`)
  }
  const mode: ClaudeCodeImplementationPermissionMode = pending.permissionMode === 'bypass'
    ? 'bypassPermissions'
    : input.actionId === 'implement-auto'
      ? 'acceptEdits'
      : 'default'
  const autoApprove = pending.permissionMode === 'auto-approve' || pending.permissionMode === 'bypass'
  pendingClaudeCodePlans.delete(input.proposalId)
  pending.resolve({
    kind: 'accepted',
    mode,
    autoApprove,
    ...(input.editedMarkdown?.trim() ? { editedMarkdown: input.editedMarkdown.trim() } : {}),
  })
  return {
    ok: true,
    resolution: 'accepted',
    continuation: { kind: 'current-turn', chatMode: 'agent' },
  }
}

export function cancelClaudeCodePlanResponsesForRequest(requestId: string): void {
  for (const [proposalId, pending] of pendingClaudeCodePlans) {
    if (pending.requestId !== requestId) continue
    pendingClaudeCodePlans.delete(proposalId)
    pending.resolve({ kind: 'cancelled' })
  }
}

function nonEmptyPlanText(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim()) return value.trim()
  if (!value || typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  return nonEmptyPlanText(record.markdown) ?? nonEmptyPlanText(record.text) ?? nonEmptyPlanText(record.content)
}

async function planMarkdownFromExitInput(input: Record<string, unknown>): Promise<string> {
  const inline = nonEmptyPlanText(input.plan)
    ?? nonEmptyPlanText(input.markdown)
    ?? nonEmptyPlanText(input.content)
    ?? nonEmptyPlanText(input.text)
  if (inline) return inline
  const filePath = typeof input.filePath === 'string'
    ? input.filePath
    : typeof input.file_path === 'string'
      ? input.file_path
      : undefined
  if (filePath) {
    const text = await readClaudeCodePlanFile(filePath)
    if (text) return text
  }
  return '# Plan ready\n\nClaude Code has prepared a plan and is waiting for approval.'
}

async function promptForPlanApproval(
  deps: ClaudeCodeCanUseToolDeps,
  turn: ClaudeCodePermissionTurn,
  normalizer: ClaudeCodeCanonicalEventNormalizer,
  input: Record<string, unknown>,
  options: ClaudeCodeCanUseToolOptions,
): Promise<ClaudeCodeCanUseToolResult> {
  const proposalId = `claude-plan-${turn.runId}-${options.toolUseID}`
  const markdown = await planMarkdownFromExitInput(input)
  const proposal: AgentPlanProposal = {
    proposalId,
    requestId: turn.requestId,
    provider: 'claude-code',
    interaction: 'blocking-current-turn',
    state: 'awaiting-response',
    actions: [
      { id: 'implement', label: 'Approve and implement now', intent: 'accept', primary: true },
      { id: 'implement-auto', label: 'Approve and auto-accept edits', intent: 'accept' },
      { id: 'revise', label: 'Keep planning', intent: 'revise', requiresGuidance: true },
    ],
  }
  emitCanonicalEvents(turn.sink, [normalizer.planProposalRequested({
    toolId: options.toolUseID,
    markdown,
    proposal,
  })], turn.modelId)

  const decision = await new Promise<ClaudeCodePlanDecision>((resolve) => {
    pendingClaudeCodePlans.set(proposalId, {
      requestId: turn.requestId,
      permissionMode: turn.permissionMode,
      resolve,
    })
    if (options.signal?.aborted) {
      pendingClaudeCodePlans.delete(proposalId)
      resolve({ kind: 'cancelled' })
      return
    }
    options.signal?.addEventListener('abort', () => {
      const pending = pendingClaudeCodePlans.get(proposalId)
      if (!pending) return
      pendingClaudeCodePlans.delete(proposalId)
      resolve({ kind: 'cancelled' })
    }, { once: true })
  })
  const state: AgentPlanProposal['state'] = decision.kind === 'accepted'
    ? 'accepted'
    : decision.kind === 'revise'
      ? 'revision-requested'
      : 'cancelled'
  emitCanonicalEvents(turn.sink, [normalizer.planProposalResolved({
    toolId: options.toolUseID,
    markdown: decision.kind !== 'cancelled' && decision.editedMarkdown
      ? decision.editedMarkdown
      : markdown,
    proposal: { ...proposal, state },
  })], turn.modelId)

  if (decision.kind === 'cancelled') {
    return { behavior: 'deny', message: 'Plan review was cancelled.' }
  }
  if (decision.kind === 'revise') {
    const editedPlan = decision.editedMarkdown
      ? `\n\nThe user edited the plan to:\n\n${decision.editedMarkdown}`
      : ''
    return {
      behavior: 'deny',
      message: `The user wants you to keep planning. Their feedback: ${decision.guidance}${editedPlan}`,
    }
  }
  deps.leavePlanMode(decision.mode, decision.autoApprove)
  return {
    behavior: 'allow',
    updatedInput: decision.editedMarkdown ? { ...input, plan: decision.editedMarkdown } : input,
    updatedPermissions: [{ type: 'setMode', mode: decision.mode, destination: 'session' }],
  }
}

function emitCanonicalEvents(
  sink: RuntimeAgentTurnSink,
  events: RuntimeAgentCanonicalEventInput[],
  modelId: string,
): void {
  if (events.length === 0) return
  sink.emitCanonicalEvents?.(events, modelId)
}

function permissionSummary(toolName: string, input: Record<string, unknown>, title?: string): string {
  if (title?.trim()) return title.trim()
  if (toolName === 'Bash') {
    const command = typeof input.command === 'string' && input.command.trim() ? input.command.trim() : 'command'
    return `Run ${command}`
  }
  if (toolName === 'Edit' || toolName === 'Write' || toolName === 'NotebookEdit') {
    const path = typeof input.file_path === 'string' ? input.file_path : undefined
    return path ? `Edit ${path}` : 'Edit files'
  }
  return `Allow ${toolName}`
}

async function awaitClaudePermission(
  turn: ClaudeCodePermissionTurn,
  prompt: RuntimeAgentCanonicalEventInput,
  options: Parameters<typeof awaitPermissionDecision>[0],
): Promise<PermissionDecisionResult> {
  if (options.signal?.aborted) return { decision: 'deny', cancelled: true }

  const pending = awaitPermissionDecision(options)
  emitCanonicalEvents(turn.sink, [prompt], turn.modelId)
  const result = await pending
  // The host journals explicit replies. Provider withdrawals, deadlines, and
  // permission-mode changes also need a terminal event for the original prompt.
  const { payload, parentId, source } = prompt
  if (result.cancelled || result.timedOut) {
    emitCanonicalEvents(turn.sink, [{
      kind: result.timedOut ? 'permission.expired' : 'permission.cancelled',
      status: result.timedOut ? 'expired' : 'cancelled',
      payload,
      parentId,
      source,
    }], turn.modelId)
  } else if (result.autoResolved) {
    emitCanonicalEvents(turn.sink, [{
      kind: 'permission.resolved',
      status: 'completed',
      payload: { ...payload, decision: result.decision },
      parentId,
      source,
    }], turn.modelId)
  }
  return result
}

async function requestRadiusPermission(args: {
  toolName: string
  input: Record<string, unknown>
  title?: string
  turn: ClaudeCodePermissionTurn
  normalizer: ClaudeCodeCanonicalEventNormalizer
  /** The SDK's real `tool_use.id` for this call, so the permission prompt, the
   * approval resolution, and the tool lifecycle all key off one item. */
  toolUseId: string
  /** Precomputed card text (subagent prompts carry attribution). */
  summary?: string
  options: ClaudeCodeCanUseToolOptions
  timeoutMs?: number
}): Promise<PermissionDecisionResult> {
  // The permissionId only correlates the user's reply via awaitPermissionDecision;
  // the item key (toolId) must be the real tool_use.id so the prompt resolves in
  // place instead of spawning a separate "Running" row. (Subagent tool_uses have
  // no row — for those this same event CREATES the pending card row.)
  const permissionId = `claude-${randomUUID()}`
  const identity = parseMcpToolIdentity(args.toolName)
  const serverName = args.options.mcpServer?.name || identity?.serverId
  const summary = args.summary ?? (serverName
    ? `Allow the ${serverName} MCP server to run tool "${identity?.toolName ?? args.toolName}"?`
    : permissionSummary(args.toolName, args.input, args.title))
  // This adapter returns updatedInput only; it cannot persist an MCP allow rule.
  const decisions = serverName || args.options.suppressAlwaysAllowRule
    ? CLAUDE_CODE_PERMISSION_DECISIONS.filter((decision) => decision.id !== 'allow_always')
    : CLAUDE_CODE_PERMISSION_DECISIONS
  const request: AgentPermissionRequest = {
    permissionId,
    requestId: args.turn.requestId,
    provider: 'claude-code',
    summary,
    details: {
      command: typeof args.input.command === 'string' ? args.input.command : undefined,
      files: typeof args.input.file_path === 'string' ? [args.input.file_path] : undefined,
      reason: args.options.description ?? args.options.decisionReason,
      ...(serverName ? { mcp: { serverName, arguments: args.input } } : {}),
    },
    decisions,
    ...(args.options.defaultToNo ? { defaultToNo: true } : {}),
  }
  const prompt = args.normalizer.permissionRequested({
    toolName: args.toolName,
    input: args.input,
    request,
    toolId: args.toolUseId,
  })

  return awaitClaudePermission(args.turn, prompt, {
    requestId: args.turn.requestId,
    permissionId,
    decisions,
    signal: args.options.signal,
    timeoutMs: args.timeoutMs,
    kind: 'permission',
    toolName: args.toolName,
    autoApprovable: !args.options.defaultToNo && !args.options.matchedAskRule,
  })
}

/**
 * What "Always allow" sends back to the SDK. Claude's own suggestions carry
 * the exact rule for the call (for example a Bash command prefix) and are
 * saved for the session; without suggestions, remember the tool itself.
 */
function alwaysAllowPermissions(
  toolName: string,
  options: ClaudeCodeCanUseToolOptions,
): PermissionUpdate[] {
  if (options.suggestions && options.suggestions.length > 0) return options.suggestions
  return [{
    type: 'addRules',
    rules: [{ toolName }],
    behavior: 'allow',
    destination: 'session',
  }]
}

/** Deny message for the SDK; carries the user's typed guidance when present. */
function deniedMessage(guidance?: string): string {
  return guidance
    ? `The user denied this action and said: ${guidance}`
    : 'The user denied this action.'
}

/** Build the SDK `canUseTool` handler for one session. */
export function createClaudeCodeCanUseTool(deps: ClaudeCodeCanUseToolDeps) {
  return async (
    toolName: string,
    input: Record<string, unknown>,
    options: ClaudeCodeCanUseToolOptions,
  ): Promise<ClaudeCodeCanUseToolResult> => {
    const debugStarted = process.env.RADIUS_CLAUDE_CODE_DEBUG ? Date.now() : 0
    if (debugStarted) console.warn(`[claude-code:canUseTool] enter ${toolName} (${options.toolUseID})`)
    try {
      const turn = deps.getTurn()
      const normalizer = deps.getNormalizer()
      // AskUserQuestion is intercepted BEFORE the auto-approve branch: a
      // blind allow would run the tool with empty answers and the user
      // would never see the question. Malformed input falls through to
      // the generic permission path.
      if (toolName === 'AskUserQuestion') {
        const questions = parseAgentQuestions(input)
        if (questions) {
          if (!turn || !normalizer) {
            return { behavior: 'deny', message: 'The user is not available to answer questions right now.' }
          }
          return await promptForUserQuestion(deps, turn, normalizer, input, questions, options)
        }
      }
      if (toolName === 'ExitPlanMode') {
        if (!turn || !normalizer) {
          return { behavior: 'deny', message: 'The user is not available to review this plan.' }
        }
        return await promptForPlanApproval(deps, turn, normalizer, input, options)
      }
      if (turn?.planMode && !deps.browserToolNames.has(toolName) && toolName !== 'EnterPlanMode') {
        return {
          behavior: 'deny',
          message: 'Radius is in plan mode. Finish the plan and request approval before making changes.',
        }
      }
      const trustedBrowserTool = deps.browserToolNames.has(toolName) && (
        !options.mcpServer || (options.mcpServer.source === 'sdk' && options.mcpServer.name === 'radius_browser')
      )
      if ((trustedBrowserTool || turn?.autoApprove) && !options.defaultToNo && !options.matchedAskRule) {
        return { behavior: 'allow', updatedInput: input }
      }
      if (!turn || !normalizer) {
        // A background task asked for permission after its turn ended; there is
        // no live prompt surface, so deny rather than hang the task.
        return { behavior: 'deny', message: 'The user is not available to approve this background action.' }
      }
      if (typeof options.agentID === 'string' && options.agentID) {
        return await promptForSubagent(deps, turn, normalizer, toolName, input, options)
      }
      const result = await requestRadiusPermission({
        toolName,
        input,
        title: options.title,
        turn,
        normalizer,
        toolUseId: options.toolUseID,
        options,
      })
      if (result.decision === 'deny') {
        return { behavior: 'deny', message: deniedMessage(result.guidance) }
      }
      return {
        behavior: 'allow',
        updatedInput: input,
        ...(result.decision === 'allow_always'
          ? { updatedPermissions: alwaysAllowPermissions(toolName, options) }
          : {}),
      }
    } finally {
      if (debugStarted) {
        console.warn(`[claude-code:canUseTool] exit ${toolName} after ${Date.now() - debugStarted}ms`)
      }
    }
  }
}

/**
 * Subagent prompts surface like main-agent prompts — same card, keyed to the
 * subagent's tool_use id (which CREATES the row, since subagent traffic renders
 * no rows of its own) and attributed to the asking agent. Unlike foreground
 * prompts this one is deadline-bound and fails closed: a pending permission
 * parks the CLI's entire session, and later subagent traffic never resolves the
 * card, so both the timeout and the resolution row are Radius's responsibility.
 */
async function promptForSubagent(
  deps: ClaudeCodeCanUseToolDeps,
  turn: ClaudeCodePermissionTurn,
  normalizer: ClaudeCodeCanonicalEventNormalizer,
  toolName: string,
  input: Record<string, unknown>,
  options: ClaudeCodeCanUseToolOptions,
): Promise<ClaudeCodeCanUseToolResult> {
  const description = deps.getTaskDescription(options.agentID ?? '') ?? 'background task'
  const summary = `Background agent “${description}”: ${permissionSummary(toolName, input, options.title)}`
  const outcome = await requestRadiusPermission({
    toolName,
    input,
    title: options.title,
    turn,
    normalizer,
    toolUseId: options.toolUseID,
    summary,
    options,
    timeoutMs: deps.subagentPermissionTimeoutMs ?? SUBAGENT_PERMISSION_TIMEOUT_MS,
  })
  // The prompting turn may have ended while the card sat unanswered; the
  // resolution row goes to whichever turn is attached now.
  const resolutionTurn = deps.getTurn()
  if (resolutionTurn) {
    emitCanonicalEvents(resolutionTurn.sink, [normalizer.subagentPermissionResolved({
      toolName,
      toolId: options.toolUseID,
      summary,
      outcome: outcome.timedOut ? 'timeout' : outcome.decision === 'deny' ? 'deny' : 'allow',
    })], resolutionTurn.modelId)
  }
  if (outcome.timedOut) {
    return { behavior: 'deny', message: 'The user did not answer the permission prompt in time; the action was denied.' }
  }
  if (outcome.decision === 'deny') {
    return { behavior: 'deny', message: deniedMessage(outcome.guidance) }
  }
  return {
    behavior: 'allow',
    updatedInput: input,
    ...(outcome.decision === 'allow_always'
      ? { updatedPermissions: alwaysAllowPermissions(toolName, options) }
      : {}),
  }
}

/**
 * Surface an AskUserQuestion call as Radius's question card and answer the
 * SDK per its own contract: allow with `answers` merged into the input
 * (question text → chosen label, multi-select comma-joined), or deny
 * whose message carries the user's free-text reply / decline. Subagent
 * questions are deadline-bound like subagent permissions — a pending
 * prompt parks the CLI's entire session — and close out their card with
 * an explicit resolution row.
 */
async function promptForUserQuestion(
  deps: ClaudeCodeCanUseToolDeps,
  turn: ClaudeCodePermissionTurn,
  normalizer: ClaudeCodeCanonicalEventNormalizer,
  input: Record<string, unknown>,
  questions: AgentQuestion[],
  options: ClaudeCodeCanUseToolOptions,
): Promise<ClaudeCodeCanUseToolResult> {
  const permissionId = `claude-${randomUUID()}`
  const isSubagent = typeof options.agentID === 'string' && options.agentID.length > 0
  const firstQuestion = questions[0]?.question ?? 'Question'
  const summary = isSubagent
    ? `Background agent “${deps.getTaskDescription(options.agentID ?? '') ?? 'background task'}” asks: ${firstQuestion}`
    : firstQuestion
  const request = buildQuestionPermissionRequest({
    permissionId,
    requestId: turn.requestId,
    provider: 'claude-code',
    questions,
    summary,
  })
  const prompt = normalizer.permissionRequested({
    toolName: 'AskUserQuestion',
    input,
    request,
    toolId: options.toolUseID,
  })
  const outcome = await awaitClaudePermission(turn, prompt, {
    requestId: turn.requestId,
    permissionId,
    decisions: QUESTION_PROMPT_DECISIONS,
    signal: options.signal,
    timeoutMs: isSubagent ? deps.subagentPermissionTimeoutMs ?? SUBAGENT_PERMISSION_TIMEOUT_MS : undefined,
  })

  const reply = outcome.timedOut ? null : mapQuestionReply(outcome, questions)
  if (isSubagent) {
    const resolutionTurn = deps.getTurn()
    if (resolutionTurn) {
      emitCanonicalEvents(resolutionTurn.sink, [normalizer.subagentPermissionResolved({
        toolName: 'AskUserQuestion',
        toolId: options.toolUseID,
        summary,
        outcome: reply?.type === 'answered' ? 'allow' : outcome.timedOut ? 'timeout' : 'deny',
      })], resolutionTurn.modelId)
    }
  }
  if (reply == null) {
    return { behavior: 'deny', message: 'The user did not answer the question in time.' }
  }
  if (reply.type === 'answered') {
    return { behavior: 'allow', updatedInput: { ...input, answers: reply.answers } }
  }
  if (reply.type === 'chat') {
    return {
      behavior: 'deny',
      message: `Instead of selecting an option, the user replied: "${reply.text}". Respond to their message directly.`,
    }
  }
  return {
    behavior: 'deny',
    message: 'The user dismissed the questions to continue in chat. Do not repeat the questions as text; end your turn and wait for their next message.',
  }
}
