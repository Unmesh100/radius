import type { AgentEventItem, AgentRunEntry, ToolItem } from './output-types'

export type SubagentStatus = 'running' | 'completed' | 'interrupted' | 'failed'
export interface SubagentSummary {
  threadId: string
  name: string
  agentPath: string
  status: SubagentStatus
  provider?: 'codex' | 'claude-code'
  agentType?: string
  parentThreadId?: string
  model?: string
  reasoningEffort?: string
  updatedAt: number
}
export interface SubagentDetail extends SubagentSummary {
  /** Original assignment. Older captures omit this field. */
  initialPrompt?: string | null
  runs: AgentRunEntry[]
  error?: string
  userMessages?: Array<{ id: string; text: string; turnIndex: number }>
  messaging?: { supported: boolean; reason?: string }
}
export interface SubagentsResponse {
  ok: boolean
  agents: SubagentSummary[]
  detail?: SubagentDetail
  error?: string
}
export type ReadSubagents = (request: { conversationId: string; threadId?: string }) => Promise<SubagentsResponse>
export type SendSubagentMessage = (request: {
  conversationId: string; threadId: string; text: string; clientMessageId: string
}) => Promise<{ ok: boolean; error?: string }>

export function subagentDisplayName(path: string): string {
  const leaf = path.split('/').filter(Boolean).pop() || 'Subagent'
  const words = leaf.replace(/[_-]+/g, ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

export function subagentActivity(item: ToolItem): (SubagentSummary & { activity: string }) | null {
  if (item.toolName !== 'CodexSubagentActivity' && item.toolName !== 'ClaudeSubagentActivity') return null
  const args = (item.payload as { args?: Record<string, unknown> } | undefined)?.args
  if (!args || typeof args.agentThreadId !== 'string' || !args.agentThreadId) return null
  const path = typeof args.agentPath === 'string' ? args.agentPath : args.agentThreadId
  const activity = typeof args.activity === 'string' ? args.activity : 'started'
  return {
    threadId: args.agentThreadId, agentPath: path,
    name: typeof args.displayName === 'string' ? args.displayName : subagentDisplayName(path), activity,
    provider: item.toolName === 'ClaudeSubagentActivity' ? 'claude-code' : 'codex',
    agentType: typeof args.agentType === 'string' ? args.agentType : undefined,
    parentThreadId: typeof args.parentThreadId === 'string' ? args.parentThreadId : undefined,
    status: activity === 'completed' ? 'completed' : activity === 'interrupted' ? 'interrupted' : activity === 'failed' ? 'failed' : 'running',
    model: typeof args.resolvedModel === 'string' ? args.resolvedModel : undefined,
    reasoningEffort: typeof args.resolvedReasoningEffort === 'string' ? args.resolvedReasoningEffort : undefined,
    updatedAt: item.completedAtMs ?? item.startedAtMs ?? 0,
  }
}

/** Fold receipts across turns; a message to a finished agent does not restart it. */
export function collectSubagents(runs: readonly AgentRunEntry[]): SubagentSummary[] {
  const agents = new Map<string, SubagentSummary>()
  const visit = (item: AgentEventItem) => {
    if (item.kind === 'thinking') { item.children?.forEach(visit); return }
    if (item.kind === 'explore') { item.items.forEach(visit); return }
    if (item.kind === 'interleaved-explore') { item.items.forEach(child => { if (child.kind === 'tool') visit(child) }); return }
    if (item.kind !== 'tool') return
    const next = subagentActivity(item)
    if (!next) return
    const old = agents.get(next.threadId)
    agents.set(next.threadId, { ...old, ...next,
      status: next.activity === 'interacted' && old ? old.status : next.status,
      model: next.model ?? old?.model, reasoningEffort: next.reasoningEffort ?? old?.reasoningEffort,
    })
  }
  runs.forEach(run => run.items.forEach(visit))
  return [...agents.values()]
}

// Existing Codex consumers and saved receipts use the same provider-neutral shape.
export type CodexSubagentStatus = SubagentStatus
export type CodexSubagentSummary = SubagentSummary
export type CodexSubagentDetail = SubagentDetail
export type CodexSubagentsResponse = SubagentsResponse
export type ReadCodexSubagents = ReadSubagents
export const codexSubagentActivity = subagentActivity
export const collectCodexSubagents = collectSubagents
