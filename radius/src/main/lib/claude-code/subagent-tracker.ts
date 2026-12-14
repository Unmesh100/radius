import { childFileChanges } from '../chat/subagent-file-changes.ts'
import { randomUUID } from 'node:crypto'
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import type { AgentRunEntry, SubagentDetail, SubagentStatus } from '@inspector/chat-core'
import * as chatCoreModule from '@inspector/chat-core'
import * as canonicalEventsModule from '@inspector/chat-core/agent/canonical-radius-events'
import type { RuntimeAgentCanonicalEventInput } from '../agent-runtime/extensions/types.ts'
import { SubagentStore } from '../chat/subagent-store.ts'
import { ClaudeCodeCanonicalEventNormalizer } from './claude-code-canonical-events.ts'
import { ClaudeTaskRuns } from './task-runs.ts'

function unwrap<T extends object>(module: T): T {
  const value = Reflect.get(module, 'default')
  return value && typeof value === 'object' ? value as T : module
}
const { RadiusAgentEventReducer } = unwrap(chatCoreModule)
const { createCanonicalRadiusAgentEvent } = unwrap(canonicalEventsModule)
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' ? value as Record<string, unknown> : {}
const text = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? value : undefined

export const claudeSubagentId = (sessionId: string, agentId: string) => `claude:${sessionId}:${agentId}`
export const claudeSubagentRunIdentity = (nativeRunId?: string, toolUseId?: string) => nativeRunId
  ? `claude-child-native:${nativeRunId}` : toolUseId ? `claude-child-tool:${toolUseId}` : undefined
export function parseClaudeSubagentId(id: string): { sessionId: string; agentId: string } | null {
  const match = /^claude:([^:]+):([^:]+)$/.exec(id)
  return match ? { sessionId: match[1], agentId: match[2] } : null
}

/** Full child messages use their own normalizer; they never enter the parent reducer. */
export function createClaudeSubagentProjection(threadId: string, runId: string, cwd?: string) {
  const normalizer = new ClaudeCodeCanonicalEventNormalizer(runId, false, cwd)
  const reducer = new RadiusAgentEventReducer()
  let seq = 0
  let running = true
  let initialPrompt: string | null | undefined
  const apply = (events: RuntimeAgentCanonicalEventInput[]) => {
    reducer.applyRetained(events.map(event => createCanonicalRadiusAgentEvent({
      ...event, raw: undefined, conversationId: threadId, turnId: runId, runId, seq: ++seq, createdAt: Date.now(),
    })), { isStreaming: running })
  }
  return {
    apply,
    get initialPrompt() { return initialPrompt },
    ingest(message: SDKMessage, transform = (events: RuntimeAgentCanonicalEventInput[]) => events) {
      // forwardSubagentText forwards completed blocks, not token deltas. The
      // aggregate path also preserves thinking when no stream_event is sent.
      if (message.type === 'stream_event') return
      if (initialPrompt === undefined && (message.type === 'user' || message.type === 'assistant')) {
        // Only the opening user message can be the assignment. Later user
        // frames also carry tool results and follow-ups.
        initialPrompt = null
        if (message.type === 'user') {
          const content = message.message.content
          if (typeof content === 'string') initialPrompt = text(content) ?? null
          else if (Array.isArray(content)) {
            initialPrompt = text(content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')) ?? null
          }
        }
      }
      const child = { ...message, parent_tool_use_id: null } as SDKMessage
      apply(transform(normalizer.normalize(child)))
    },
    finish(status: SubagentStatus) {
      running = false
      apply([{ kind: 'turn.completed', source: 'claude-code', status: status === 'failed' ? 'failed' : status === 'interrupted' ? 'cancelled' : 'completed', payload: {} }])
    },
    run(index: number, nativeIdentity?: string): AgentRunEntry {
      const { fileChanges, agentItems } = reducer.getState()
      return { key: runId, runId, turnId: nativeIdentity ?? runId, turnIndex: index, items: agentItems, ...childFileChanges(fileChanges, cwd) }
    },
  }
}

type Child = {
  detail: SubagentDetail
  taskId: string
  nativeRunId?: string
  toolUseId?: string
  parentRequestId: string
  backgrounded?: boolean
  seenInSnapshot: boolean
  snapshotMissing: boolean
  priorRuns: AgentRunEntry[]
  projection: ReturnType<typeof createClaudeSubagentProjection>
  seen: Set<string>
}

/** Session-scoped capture: foreground, background, and resumed native agents share one identity. */
export class ClaudeSubagentTracker {
  private readonly taskRuns = new ClaudeTaskRuns()
  private readonly children = new Map<string, Child>()
  private readonly calls = new Map<string, Record<string, unknown>>()
  private readonly childByTool = new Map<string, string>()
  private readonly ignored = new Set<string>()
  private closed = false

  constructor(private readonly conversationId: string, private readonly cwd: string,
    private readonly store = new SubagentStore()) {}

  observe(message: SDKMessage, parentEvents: RuntimeAgentCanonicalEventInput[], requestId: string): RuntimeAgentCanonicalEventInput[] {
    if (this.closed) return parentEvents
    if (!this.taskRuns.accept(message).accepted) return []
    const m = record(message)
    const sessionId = text(m.session_id)
    if (!sessionId) return parentEvents
    const receipts: RuntimeAgentCanonicalEventInput[] = []
    for (const event of parentEvents) {
      const p = event.payload
      if (event.kind === 'tool.started' && (p?.toolName === 'Agent' || p?.toolName === 'Task')
        && typeof p.toolId === 'string' && !record(p.args).backgroundWait) this.calls.set(p.toolId, record(p.args))
    }
    if (message.type === 'system' && message.subtype === 'task_started' && sessionId) {
      if (message.ambient || message.skip_transcript) this.ignored.add(message.task_id)
      else if (message.subagent_type || message.task_type === 'local_agent' || message.task_type === 'remote_agent') {
        this.ignored.delete(message.task_id)
        const old = this.children.get(message.task_id)
        const isNewRun = !old || !!message.run_id && !!old.nativeRunId && message.run_id !== old.nativeRunId
          || !!old && !!message.tool_use_id && old.toolUseId !== message.tool_use_id
        const child = this.ensureChild(sessionId, message.task_id, message.tool_use_id, requestId, {
          name: message.description, agentType: message.subagent_type,
          parentThreadId: message.parent_task_id ? claudeSubagentId(sessionId, message.parent_task_id) : undefined,
          backgrounded: message.is_backgrounded,
        }, message.run_id)
        if (isNewRun) receipts.push(this.receipt(child, 'started'))
      }
    }

    if (message.type === 'system' && message.subtype === 'task_updated') {
      const child = this.children.get(message.task_id)
      if (child && typeof message.patch.is_backgrounded === 'boolean') child.backgrounded = message.patch.is_backgrounded
    }
    if (message.type === 'system' && message.subtype === 'background_tasks_changed') {
      const live = new Map(message.tasks.filter(task => !task.ambient).map(task => [task.task_id, task]))
      for (const child of this.children.values()) {
        const task = live.get(child.taskId)
        if (task) {
          if (task.run_id && child.nativeRunId && task.run_id !== child.nativeRunId) continue
          child.seenInSnapshot = true
          if (child.snapshotMissing) {
            child.snapshotMissing = false
            child.detail.status = 'running'
            this.save(child)
          }
        } else if (child.detail.status === 'running' && (child.seenInSnapshot || child.backgrounded !== false)) {
          // Membership is authoritative for liveness, not the outcome. Keep
          // accepting trailing child blocks and a late terminal notification.
          // Foreground agents are absent from this background-only snapshot.
          child.snapshotMissing = true
          child.detail.status = 'interrupted'
          this.save(child)
          receipts.push(this.receipt(child, 'interrupted'))
        }
      }
    }

    const parentToolId = text(m.parent_tool_use_id)
    const agentId = text(m.agent_id) ?? (parentToolId ? this.childByTool.get(parentToolId) : undefined)
    if (parentToolId && agentId && sessionId && !this.ignored.has(agentId)) {
      let child = this.children.get(agentId)
      if (!child) {
        child = this.ensureChild(sessionId, agentId, parentToolId, requestId, {
          name: text(m.task_description), agentType: text(m.subagent_type),
        })
        receipts.push(this.receipt(child, 'started'))
      }
      // A resumed task has a new spawning tool. Old frames cannot extend it.
      if ((child.detail.status === 'running' || child.snapshotMissing) && (!child.toolUseId || child.toolUseId === parentToolId)) {
        const uuid = text(m.uuid)
        if (!uuid || !child.seen.has(uuid)) {
          if (uuid) child.seen.add(uuid)
          child.detail.model = text(record(m.message).model) ?? child.detail.model
          child.projection.ingest(message, events => {
            for (const event of events) {
              const p = event.payload
              if (event.kind === 'tool.started' && (p?.toolName === 'Agent' || p?.toolName === 'Task')
                && typeof p.toolId === 'string' && !record(p.args).backgroundWait) this.calls.set(p.toolId, record(p.args))
            }
            return this.filterAgentEvents(events)
          })
          this.save(child)
        }
      }
    }

    if (message.type === 'system' && message.subtype === 'task_notification') {
      const child = this.children.get(message.task_id)
      if (child && (child.detail.status === 'running' || child.snapshotMissing) && (!message.run_id || !child.nativeRunId || message.run_id === child.nativeRunId)) {
        const status = message.status === 'failed' ? 'failed' : message.status === 'stopped' ? 'interrupted' : 'completed'
        receipts.push(...this.finishChild(child, status))
      }
    }
    // Foreground tool results supply the resolved model even after the task
    // notification. They are metadata, never a second copy of the child's answer.
    if (message.type === 'user' && !parentToolId) {
      const result = record(m.tool_use_result)
      const child = this.children.get(text(result.agentId) ?? '')
      const content = record(m.message).content
      const currentCall = Array.isArray(content) && content.some(block => record(block).type === 'tool_result'
        && record(block).tool_use_id === child?.toolUseId)
      if (child && currentCall) {
        child.detail.model = text(result.resolvedModel) ?? child.detail.model
        child.detail.agentType = text(result.agentType) ?? child.detail.agentType
        this.save(child)
      }
    }

    // Replace Agent call/progress/hand-back rows with the same lifecycle rows
    // used by Codex. Failed launches without a native child remain visible.
    return [...this.filterAgentEvents(parentEvents), ...this.routeReceipts(receipts)]
  }

  private filterAgentEvents(events: RuntimeAgentCanonicalEventInput[]): RuntimeAgentCanonicalEventInput[] {
    return events.filter(event => {
      const id = text(event.payload?.toolId)
      if (!id || !this.calls.has(id.replace(/-settled$/, ''))) return true
      return event.kind === 'tool.completed' && event.status === 'failed' && !this.childByTool.has(id)
    })
  }

  private routeReceipts(receipts: RuntimeAgentCanonicalEventInput[]): RuntimeAgentCanonicalEventInput[] {
    return receipts.filter(event => {
      const parentId = text(record(event.payload?.args).parentThreadId)
      const parent = parentId ? this.children.get(parseClaudeSubagentId(parentId)?.agentId ?? '') : undefined
      if (!parent) return true
      parent.projection.apply([event])
      this.save(parent)
      return false
    })
  }

  private ensureChild(sessionId: string, taskId: string, toolUseId: string | undefined, requestId: string,
    metadata: { name?: string; agentType?: string; parentThreadId?: string; backgrounded?: boolean }, nativeRunId?: string): Child {
    const existing = this.children.get(taskId)
    if (existing && (!nativeRunId || nativeRunId === existing.nativeRunId
      || !existing.nativeRunId && (!toolUseId || toolUseId === existing.toolUseId))) {
      // Child text may precede task_started. Adopt its run metadata without
      // interrupting the provisional capture or adding a duplicate run.
      existing.nativeRunId ??= nativeRunId
      existing.toolUseId ??= toolUseId
      existing.backgrounded ??= metadata.backgrounded
      existing.detail.agentType ??= metadata.agentType
      existing.detail.parentThreadId ??= metadata.parentThreadId
      if (metadata.name) existing.detail.name = text(this.calls.get(toolUseId ?? '')?.name) ?? metadata.name
      if (toolUseId) this.childByTool.set(toolUseId, taskId)
      this.save(existing)
      return existing
    }
    const threadId = claudeSubagentId(sessionId, taskId)
    // Membership loss keeps the projection open for trailing output. A new
    // native run must settle that projection before retaining its old tools.
    if (existing && (existing.detail.status === 'running' || existing.snapshotMissing)) this.finishChild(existing, 'interrupted')
    // Resubmission can prune captures while this session remains alive. Only
    // retained storage may supply previous runs to a replacement parent turn.
    const prior = this.store.read(this.conversationId, threadId).detail
    const args = this.calls.get(toolUseId ?? '')
    const detail: SubagentDetail = {
      ...prior, threadId, provider: 'claude-code', agentPath: taskId,
      name: text(args?.name) ?? metadata.name ?? text(args?.description) ?? prior?.name ?? metadata.agentType ?? 'Subagent',
      agentType: metadata.agentType ?? prior?.agentType, parentThreadId: metadata.parentThreadId ?? prior?.parentThreadId,
      status: 'running', updatedAt: Date.now(), runs: prior?.runs ?? [], error: undefined,
    }
    const child: Child = { detail, taskId, nativeRunId, toolUseId, parentRequestId: requestId,
      backgrounded: metadata.backgrounded, seenInSnapshot: false, snapshotMissing: false,
      priorRuns: detail.runs, projection: createClaudeSubagentProjection(threadId, `claude-child-${nativeRunId ?? 'run'}-${randomUUID()}`, this.cwd), seen: new Set() }
    this.children.set(taskId, child)
    if (toolUseId) this.childByTool.set(toolUseId, taskId)
    this.save(child)
    return child
  }

  private receipt(child: Child, activity: SubagentStatus | 'started'): RuntimeAgentCanonicalEventInput {
    const detail = child.detail
    return { kind: 'tool.completed', source: 'claude-code', status: 'completed', payload: {
      toolId: `${detail.threadId}:${child.nativeRunId ?? child.projection.run(0).key}:${activity}`,
      toolName: 'ClaudeSubagentActivity', label: `${detail.name} ${activity === 'started' ? 'started working' : activity === 'completed' ? 'finished' : activity}`,
      args: { activity, agentThreadId: detail.threadId, agentPath: detail.agentPath, displayName: detail.name,
        agentType: detail.agentType, parentThreadId: detail.parentThreadId, resolvedModel: detail.model },
      tool: { kind: 'subagent', protocol: 'native', isExploreLike: false },
    } }
  }

  private finishChild(child: Child, status: SubagentStatus): RuntimeAgentCanonicalEventInput[] {
    if (child.detail.status !== 'running' && !child.snapshotMissing) return []
    child.snapshotMissing = false
    child.detail.status = status
    child.projection.finish(status)
    this.save(child)
    return [this.receipt(child, status)]
  }

  private save(child: Child): void {
    if (!child.priorRuns.length) {
      child.detail.initialPrompt = text(this.calls.get(child.toolUseId ?? '')?.prompt) ?? child.projection.initialPrompt ?? child.detail.initialPrompt
    }
    child.detail.updatedAt = Date.now()
    const projected = child.projection.run(child.priorRuns.length, claudeSubagentRunIdentity(child.nativeRunId, child.toolUseId))
    const prior = child.priorRuns.filter(run => run.turnId !== projected.turnId)
    child.detail.runs = [...prior, { ...projected, turnIndex: prior.length }]
    try { this.store.write(this.conversationId, child.parentRequestId, child.detail) }
    catch { /* Capturing a child must not terminate the parent session. */ }
  }

  stop(): RuntimeAgentCanonicalEventInput[] {
    return this.routeReceipts([...this.children.values()].flatMap(child => this.finishChild(child, 'interrupted')))
  }

  close(): void { this.stop(); this.closed = true }
}
