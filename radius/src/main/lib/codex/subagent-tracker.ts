import { childFileChanges } from '../chat/subagent-file-changes.ts'
import type { AgentRunEntry, CodexSubagentDetail } from '@inspector/chat-core'
import * as chatCoreModule from '@inspector/chat-core'
import * as canonicalEventsModule from '@inspector/chat-core/agent/canonical-radius-events'
import type { CodexAppServerClient, CodexJsonRpcMessage } from './app-server-client.ts'
import { CodexCanonicalEventNormalizer } from './codex-canonical-events.ts'
import { CodexSubagentStore } from './subagent-store.ts'

type NativeItem = { id: string; type: string; status?: string; [key: string]: unknown }
type NativeTurn = { cwd?: string; id: string; status: string; startedAt?: number; completedAt?: number; durationMs?: number; items: NativeItem[]; itemsView?: string }
type NativeThread = { cwd?: string; id: string; parentThreadId?: string; turns: NativeTurn[]; historyMode?: string }
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' ? value as Record<string, unknown> : {}
const text = (value: unknown) => typeof value === 'string' ? value : undefined

// Match the journal's CJS interop under node:test/tsx and the bundled worker.
function unwrapModuleNamespace<T extends object>(module: T): T {
  const defaultExport = Reflect.get(module, 'default')
  return defaultExport && typeof defaultExport === 'object' ? defaultExport as T : module
}
const { RadiusAgentEventReducer, subagentDisplayName } = unwrapModuleNamespace(chatCoreModule)
const { createCanonicalRadiusAgentEvent } = unwrapModuleNamespace(canonicalEventsModule)

async function boundedRequest<T>(client: Pick<CodexAppServerClient, 'request'>, method: string, params: unknown): Promise<T> {
  // Expire the pending RPC itself when falling back to history polling. A child
  // subscription shares the parent's transport and must never close it.
  return client.request<T>(method, params, { timeoutMs: 3000, closeOnTimeout: false })
}

export async function readSubagentTurns(client: Pick<CodexAppServerClient, 'request'>, threadId: string, parentId: string): Promise<NativeTurn[]> {
  const deadline = Date.now() + 10_000
  let bytes = 0
  async function read<T>(method: string, params: unknown): Promise<T> {
    if (Date.now() >= deadline) throw new Error('Subagent history is temporarily unavailable.')
    const result = await boundedRequest<T>(client, method, params)
    bytes += JSON.stringify(result).length
    if (bytes > 4_000_000) throw new Error('Subagent history exceeds the display limit.')
    return result
  }
  const { thread } = await read<{ thread: NativeThread }>('thread/read', { threadId, includeTurns: true })
  if (thread.id !== threadId || (thread.parentThreadId && thread.parentThreadId !== parentId)) throw new Error('Subagent belongs to another conversation.')
  let turns = thread.turns
  if (thread.historyMode === 'paginated') {
    turns = []
    let cursor: string | undefined
    const seen = new Set<string>()
    do {
      const page = await read<{ data: NativeTurn[]; nextCursor?: string }>('thread/turns/list', {
        threadId, itemsView: 'full', sortDirection: 'asc', limit: 100, ...(cursor ? { cursor } : {}),
      })
      turns.push(...page.data)
      cursor = page.nextCursor || undefined
      if (cursor && (seen.has(cursor) || seen.size >= 100)) throw new Error('Subagent history exceeds the display limit.')
      if (cursor) seen.add(cursor)
    } while (cursor)
  }
  for (const turn of turns) {
    if (!turn.itemsView || turn.itemsView === 'full') continue
    turn.items = []
    let cursor: string | undefined
    const seen = new Set<string>()
    do {
      const page = await read<{ data: Array<{ item: NativeItem }>; nextCursor?: string }>('thread/items/list', {
        threadId, turnId: turn.id, sortDirection: 'asc', limit: 100, ...(cursor ? { cursor } : {}),
      })
      turn.items.push(...page.data.map(entry => entry.item))
      cursor = page.nextCursor || undefined
      if (cursor && (seen.has(cursor) || seen.size >= 100)) throw new Error('Subagent history exceeds the display limit.')
      if (cursor) seen.add(cursor)
    } while (cursor)
  }
  return turns.map(turn => ({ ...turn, cwd: turn.cwd ?? thread.cwd }))
}

// Match the parent spawn call to its receiver. Forked child history can also
// contain user messages inherited from the parent.
function spawnAssignment(item: Record<string, unknown>, parentId: string | undefined) {
  if (item.type !== 'collabAgentToolCall' || item.tool !== 'spawnAgent' || item.status === 'failed'
    || item.senderThreadId !== parentId || !Array.isArray(item.receiverThreadIds)
    || typeof item.prompt !== 'string' || !item.prompt.trim()) return undefined
  return { receivers: item.receiverThreadIds.filter((id): id is string => typeof id === 'string'), prompt: item.prompt }
}

type TurnProjection = {
  ingest: (message: CodexJsonRpcMessage, createdAt: number) => void
  run: (index: number) => AgentRunEntry
  repairCompleted: (turn: NativeTurn) => TurnProjection
}

function createTurnProjection(threadId: string, turn: NativeTurn, fallbackStartedAt: number): TurnProjection {
  const normalizer = new CodexCanonicalEventNormalizer(turn.id)
  const reducer = new RadiusAgentEventReducer()
  const completedItems = new Map<string, NativeItem>()
  let seq = 0
  let isStreaming = turn.status === 'inProgress'
  const start = turn.startedAt ? turn.startedAt * 1000 : fallbackStartedAt
  const end = turn.durationMs ? start + turn.durationMs : turn.completedAt ? turn.completedAt * 1000 : start
  const ingest = (message: CodexJsonRpcMessage, createdAt: number) => {
    const item = record(record(message.params).item)
    if (item.type === 'userMessage' || item.type === 'hookPrompt') return
    if (message.method === 'item/completed' && typeof item.id === 'string' && typeof item.type === 'string') {
      completedItems.set(item.id, item as NativeItem)
    }
    if (message.method === 'turn/completed') isStreaming = false
    reducer.apply(normalizer.normalize(message).map(event => createCanonicalRadiusAgentEvent({
      ...event, raw: undefined, conversationId: threadId, turnId: turn.id, runId: turn.id, seq: ++seq, createdAt,
    })), { isStreaming })
  }
  ingest({ method: 'turn/started', params: { threadId, turn } }, start)
  for (const item of turn.items) {
    const params = { threadId, turnId: turn.id, item }
    if (item.type === 'commandExecution' && item.status !== 'inProgress') {
      const duration = typeof item.durationMs === 'number' ? item.durationMs : end - start
      ingest({ method: 'item/started', params: { ...params, item: { ...item, status: 'inProgress' } } }, Math.max(start, end - duration))
    }
    const timestamp = item.status === 'inProgress' || (item.type === 'agentMessage' && item.phase !== 'final_answer') ? start : end
    ingest({ method: item.status === 'inProgress' ? 'item/started' : 'item/completed', params }, timestamp)
  }
  if (turn.status !== 'inProgress') ingest({ method: 'turn/completed', params: { threadId, turn } }, end)
  return { ingest,
    run: (index: number): AgentRunEntry => {
      const { agentItems, fileChanges } = reducer.getState()
      return { key: turn.id, runId: turn.id, turnId: turn.id, turnIndex: index, items: agentItems, ...childFileChanges(fileChanges, turn.cwd) }
    },
    repairCompleted: (history: NativeTurn) => {
      const merged = new Map(history.items.map(item => {
        const captured = completedItems.get(item.id)
        const complete = { ...captured, ...item }
        // Saved command output is capped by Codex. Filling holes in a resume
        // snapshot must not discard the full output/text already seen live.
        for (const key of ['aggregatedOutput', 'text'] as const) {
          const liveText = captured?.[key]
          const historyText = item[key]
          if (typeof liveText !== 'string') continue
          const marker = '... command output truncated for persistence ...'
          const liveTruncated = key === 'aggregatedOutput' && liveText.includes(marker)
          const historyTruncated = key === 'aggregatedOutput' && typeof historyText === 'string' && historyText.includes(marker)
          if (typeof historyText !== 'string' || (historyTruncated && !liveTruncated)
            || (liveTruncated === historyTruncated && liveText.length > historyText.length)) complete[key] = liveText
        }
        return [item.id, complete] as const
      }))
      for (const [id, item] of completedItems) if (!merged.has(id)) merged.set(id, item)
      return createTurnProjection(threadId, { ...history, items: [...merged.values()] }, fallbackStartedAt)
    },
  }
}

export function projectSubagentTurns(threadId: string, turns: NativeTurn[], fallbackStartedAt: number): AgentRunEntry[] {
  return turns.map((turn, index) => createTurnProjection(threadId, turn, fallbackStartedAt).run(index))
}

type LiveChild = {
  cwd?: string
  bootstrapping: boolean
  buffered: CodexJsonRpcMessage[]
  turns: Map<string, ReturnType<typeof createTurnProjection>>
  lastSavedAt: number
}

/** Read older children on demand, after proving ownership from the parent history. */
export async function readExistingSubagent(client: Pick<CodexAppServerClient, 'request'>, parentId: string, childId: string): Promise<CodexSubagentDetail | undefined> {
  const parentTurns = await readSubagentTurns(client, parentId, parentId)
  let detail: CodexSubagentDetail | undefined
  let initialPrompt: string | null = null
  for (const turn of parentTurns) {
    for (const item of turn.items) {
      const assignment = spawnAssignment(item, parentId)
      if (assignment?.receivers.includes(childId)) initialPrompt = assignment.prompt
      if (item.type !== 'subAgentActivity' || item.agentThreadId !== childId) continue
      const agentPath = text(item.agentPath) ?? detail?.agentPath ?? childId
      detail = { threadId: childId, agentPath, name: subagentDisplayName(agentPath), runs: [],
        status: item.kind === 'completed' ? 'completed' : item.kind === 'interrupted' ? 'interrupted'
          : item.kind === 'interacted' && detail ? detail.status : 'running',
        model: text(item.model) ?? detail?.model, reasoningEffort: text(item.reasoningEffort) ?? detail?.reasoningEffort,
        updatedAt: (turn.completedAt ?? turn.startedAt ?? 0) * 1000,
      }
    }
  }
  if (!detail) return undefined
  const turns = await readSubagentTurns(client, childId, parentId)
  return { ...detail, initialPrompt, runs: projectSubagentTurns(childId, turns, detail.updatedAt),
    status: turns.at(-1)?.status === 'failed' ? 'failed' : detail.status }
}

/** Observe only children named by a native parent receipt. Rejoin their existing live stream without starting a turn. */
export class CodexSubagentTracker {
  private children = new Map<string, CodexSubagentDetail>()
  private assignments = new Map<string, string>()
  private dirty = new Set<string>()
  private live = new Map<string, LiveChild>()
  private timer: ReturnType<typeof setInterval> | undefined
  private pending: Promise<void> | undefined
  private closed = false
  constructor(private readonly client: Pick<CodexAppServerClient, 'request'>,
    private readonly conversationId: string, private readonly parentRequestId: string,
    private readonly parentThreadId: () => string | undefined,
    private readonly store = new CodexSubagentStore()) {}

  observe(message: CodexJsonRpcMessage): void {
    if (this.closed) return
    const params = record(message.params)
    if (params.threadId && params.threadId !== this.parentThreadId()) {
      if (typeof params.threadId === 'string' && this.children.has(params.threadId)) this.observeLive(params.threadId, message)
      return
    }
    if (message.method !== 'item/completed') return
    const item = record(params.item)
    const assignment = spawnAssignment(item, this.parentThreadId())
    if (assignment) {
      for (const id of assignment.receivers) {
        this.assignments.set(id, assignment.prompt)
        const child = this.children.get(id)
        if (child) {
          child.initialPrompt = assignment.prompt
          this.save(child)
        }
      }
      return
    }
    if (item.type !== 'subAgentActivity' || typeof item.agentThreadId !== 'string') return
    const id = item.agentThreadId
    const prior = this.children.get(id) ?? this.store.read(this.conversationId, id).detail
    const path = text(item.agentPath) ?? prior?.agentPath ?? id
    const detail: CodexSubagentDetail = { ...prior, threadId: id, agentPath: path, name: subagentDisplayName(path),
      status: item.kind === 'completed' ? 'completed' : item.kind === 'interrupted' ? 'interrupted'
        : item.kind === 'interacted' && prior ? prior.status : 'running',
      model: text(item.model) ?? prior?.model, reasoningEffort: text(item.reasoningEffort) ?? prior?.reasoningEffort,
      initialPrompt: this.assignments.get(id) ?? prior?.initialPrompt,
      updatedAt: Date.now(), runs: prior?.runs ?? [],
    }
    this.children.set(id, detail)
    this.save(detail)
    this.dirty.add(id)
    this.timer ??= setInterval(() => void this.refresh(), 1000)
    this.timer.unref?.()
    void this.refresh()
  }

  private mergeLiveRuns(id: string, runs: AgentRunEntry[]): AgentRunEntry[] {
    const merged = new Map(runs.map(run => [run.key, run]))
    for (const [turnId, projection] of this.live.get(id)?.turns ?? []) {
      merged.set(turnId, projection.run(merged.get(turnId)?.turnIndex ?? merged.size))
    }
    return [...merged.values()]
  }

  private observeLive(id: string, message: CodexJsonRpcMessage): void {
    const live = this.live.get(id)
    const child = this.children.get(id)
    if (!live || !child) return
    if (live.bootstrapping) { live.buffered.push(message); return }
    const params = record(message.params)
    const turn = record(params.turn)
    const turnId = text(params.turnId) ?? text(turn.id)
    if (!turnId) return
    let projection = live.turns.get(turnId)
    if (!projection) {
      projection = createTurnProjection(id, { id: turnId, cwd: live.cwd, status: 'inProgress', startedAt: typeof turn.startedAt === 'number' ? turn.startedAt : undefined, items: [] }, Date.now())
      live.turns.set(turnId, projection)
    }
    projection.ingest(message, Date.now())
    if (message.method === 'turn/completed') {
      child.status = turn.status === 'failed' ? 'failed' : turn.status === 'interrupted' ? 'interrupted' : 'completed'
      child.updatedAt = Date.now()
    }
    child.runs = this.mergeLiveRuns(id, child.runs)
    // Coalesce text deltas independently of UI animation timing. Lifecycle and
    // tool boundaries are persisted immediately, so a running command is visible.
    if (!/delta$/i.test(message.method ?? '') || Date.now() - live.lastSavedAt >= 250) {
      this.save(child)
      live.lastSavedAt = Date.now()
    }
  }

  private async subscribe(id: string): Promise<void> {
    if (this.live.has(id) || this.closed || this.children.get(id)?.status !== 'running') return
    const live: LiveChild = { bootstrapping: true, buffered: [], turns: new Map(), lastSavedAt: 0 }
    this.live.set(id, live)
    try {
      // On this same app-server connection, resume rejoins the child created by
      // the parent. No model, permissions, instructions, or turn input is changed.
      const result = await boundedRequest<{ thread: NativeThread }>(this.client, 'thread/resume', { threadId: id })
      if (result.thread.id !== id || (result.thread.parentThreadId && result.thread.parentThreadId !== this.parentThreadId())) throw new Error('Subagent belongs to another conversation.')
      live.cwd = result.thread.cwd
      for (const turn of result.thread.turns) {
        // A child may finish while resume is pending. Its buffered completion
        // does not replay items, so completed turns need the same snapshot seed.
        live.turns.set(turn.id, createTurnProjection(id, { ...turn, cwd: turn.cwd ?? live.cwd }, this.children.get(id)?.updatedAt ?? Date.now()))
      }
      live.bootstrapping = false
      for (const message of live.buffered) this.observeLive(id, message)
      live.buffered = []
    } catch {
      // Older/unavailable live streams retain read-only history polling.
      live.bootstrapping = false
      live.buffered = []
    }
  }

  private save(detail: CodexSubagentDetail) {
    try { this.store.write(this.conversationId, this.parentRequestId, detail) } catch { /* A disk failure must not fail the parent turn. */ }
  }

  private refresh(): Promise<void> {
    if (this.pending) return this.pending
    this.pending = (async () => {
      const parentId = this.parentThreadId()
      if (!parentId) return
      const candidates = [...this.children].filter(([id, child]) => this.dirty.has(id) || child.status === 'running')
      let cursor = 0
      const deadline = Date.now() + 10_000
      const capture = async () => {
        while (cursor < candidates.length && Date.now() < deadline) {
          const [id, child] = candidates[cursor++]
          this.dirty.delete(id)
          try {
            await this.subscribe(id)
            const turns = await readSubagentTurns(this.client, id, parentId)
            const current = this.children.get(id)
            if (!current) continue
            // Full completed history repairs missing startup events or a
            // paginated resume snapshot. Keep live projections for active turns,
            // whose persisted history can still lag behind received deltas.
            const live = this.live.get(id)
            for (const turn of turns) {
              if (live && turn.status !== 'inProgress') live.turns.set(turn.id,
                live.turns.get(turn.id)?.repairCompleted(turn) ?? createTurnProjection(id, turn, child.updatedAt))
            }
            const next: CodexSubagentDetail = { ...current, runs: this.mergeLiveRuns(id, projectSubagentTurns(id, turns, child.updatedAt)), error: undefined,
              // A read can still contain the previous completed turn immediately
              // after a follow-up starts. Native receipts own live status.
              status: current.status === 'completed' && turns.at(-1)?.status === 'failed' ? 'failed' : current.status }
            this.children.set(id, next)
            this.save(next)
          } catch (error) {
            const current = this.children.get(id)
            if (!current) continue
            this.save({ ...current, error: error instanceof Error ? error.message : 'Could not load subagent.' })
            this.dirty.add(id)
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(4, candidates.length) }, capture))
    })().finally(() => { this.pending = undefined })
    return this.pending
  }

  async finish(): Promise<void> {
    if (this.closed) return
    this.closed = true
    clearInterval(this.timer)
    await this.pending
    for (const id of this.children.keys()) this.dirty.add(id)
    await this.refresh()
    for (const child of this.children.values()) {
      if (child.status === 'running') { child.status = 'interrupted'; this.save(child) }
    }
  }
}
