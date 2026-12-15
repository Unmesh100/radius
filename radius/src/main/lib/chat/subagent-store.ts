import { capturedChildFiles } from './subagent-file-changes.ts'
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { SendSubagentMessage, SubagentDetail, SubagentsResponse } from '@inspector/chat-core'
import { radiusBrowserStatePath } from '../persistence/radius-browser-state.ts'
import type { BrowserShellPermissionReplyPayload } from '@shared/chat/contracts'

const childPermissionRoutes = new Map<string, { conversationId: string; reply: (payload: BrowserShellPermissionReplyPayload) => boolean }>()
export function registerSubagentPermissionRoute(requestId: string, conversationId: string,
  reply: (payload: BrowserShellPermissionReplyPayload) => boolean): () => void {
  const route = { conversationId, reply }
  childPermissionRoutes.set(requestId, route)
  return () => { if (childPermissionRoutes.get(requestId) === route) childPermissionRoutes.delete(requestId) }
}
export function replyToSubagentPermission(payload: BrowserShellPermissionReplyPayload): { ok: boolean; error?: string } | undefined {
  const route = childPermissionRoutes.get(payload.requestId)
  if (!route) return undefined
  if (payload.conversationId !== route.conversationId) return { ok: false, error: 'This permission belongs to another conversation.' }
  return route.reply(payload) ? { ok: true } : { ok: false, error: 'This child permission is no longer awaiting a response.' }
}

const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const captureName = /^[a-f0-9]{64}(?:-[a-f0-9]{64})?\.json$/
const messageCaptureName = /^[a-f0-9]{64}-[a-f0-9]{64}\.message$/
type StoredChild = {
  version: 1; ownerPid: number; conversationId: string; parentRequestId: string; detail: SubagentDetail
  runKeys?: string[]
  message?: { clientMessageId: string; baseRunCount: number }
}
const runIdentity = (run: SubagentDetail['runs'][number]) => run.turnId ?? run.key
type HistoryRead = {
  expiresAt: number
  detail: Promise<SubagentDetail | undefined>
  initialPrompt?: string
}
const fallbackReads = new Map<string, HistoryRead>()
const FALLBACK_CACHE_LIMIT = 16
const FALLBACK_CACHE_MS = 60_000

function writeAtomic(file: string, value: unknown, durable = false): void {
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporary, JSON.stringify(value), { mode: 0o600, flag: 'wx' })
    if (durable) {
      const fd = openSync(temporary, 'r')
      try { fsyncSync(fd) } finally { closeSync(fd) }
    }
    renameSync(temporary, file)
    if (durable) {
      const directory = openSync(path.dirname(file), 'r')
      try { fsyncSync(directory) } finally { closeSync(directory) }
    }
  } finally { rmSync(temporary, { force: true }) }
}

/** Separate from the parent event journal: child output never inflates its work log. */
export class SubagentStore {
  constructor(private readonly root = radiusBrowserStatePath('codex-subagents')) {}
  writeCodexContext(conversationId: string, context: CodexChildContext): void {
    const dir = path.join(this.root, '.contexts')
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeAtomic(path.join(dir, hash(conversationId)), context)
  }
  readCodexContext(conversationId: string): CodexChildContext | undefined {
    try {
      const value = JSON.parse(readFileSync(path.join(this.root, '.contexts', hash(conversationId)), 'utf8')) as CodexChildContext
      if (!value || typeof value.parentThreadId !== 'string' || !value.parentThreadId
        || typeof value.cwd !== 'string' || !path.isAbsolute(value.cwd)
        || typeof value.homePath !== 'string' || !path.isAbsolute(value.homePath)
        || !['user', 'radius-chatgpt', 'radius-api-key'].includes(value.configMode)
        || typeof value.remote !== 'boolean') return undefined
      return value
    } catch { return undefined }
  }
  private dir(conversationId: string) { return path.join(this.root, hash(conversationId)) }
  /** Shared by the main process and harness workers; no check-then-launch race. */
  acquireConversation(conversationId: string): () => void {
    const dir = path.join(this.root, '.leases', hash(conversationId))
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    // Each contender has an immutable unique path. Removing a dead contender
    // cannot unlink a newer owner's lease (unlike read-pid/unlink on one path).
    const name = `${process.pid}-${randomUUID()}`
    const file = path.join(dir, name)
    writeFileSync(file, '', { flag: 'wx', mode: 0o600 })
    try {
      for (const other of readdirSync(dir)) {
        if (other === name) continue
        const pid = Number(/^(\d+)-/.exec(other)?.[1])
        if (Number.isSafeInteger(pid) && pid > 0) {
          try { process.kill(pid, 0) } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ESRCH') { rmSync(path.join(dir, other), { force: true }); continue }
          }
        }
        throw new Error('Wait for the parent or subagent turn to finish before sending.')
      }
    } catch (error) {
      rmSync(file, { force: true })
      throw error
    }
    return () => rmSync(file, { force: true })
  }

  captureOwner(conversationId: string, threadId: string): string | undefined {
    if (this.isDeleted(conversationId)) return undefined
    let latest: StoredChild | undefined
    try {
      for (const name of readdirSync(this.dir(conversationId))) {
        if (!captureName.test(name)) continue
        try {
          const file = path.join(this.dir(conversationId), name)
          const saved = JSON.parse(readFileSync(existsSync(`${file}.summary`) ? `${file}.summary` : file, 'utf8')) as StoredChild
          if (saved.conversationId === conversationId && saved.detail.threadId === threadId
            && !this.isDeleted(conversationId, saved.parentRequestId)
            && (!latest || saved.detail.updatedAt >= latest.detail.updatedAt)) latest = saved
        } catch { /* Corrupt captures are not authority. */ }
      }
    } catch { /* No captured owner. */ }
    return latest?.parentRequestId
  }

  private attemptFile(request: SubagentMessageRequest) {
    return path.join(this.dir(request.conversationId), `${hash(request.threadId)}-${hash(request.clientMessageId)}.input`)
  }
  messageBaseRunCount(request: SubagentMessageRequest, fallback: number): number {
    try {
      const saved = JSON.parse(readFileSync(path.join(this.dir(request.conversationId), `${hash(request.threadId)}-${hash(request.clientMessageId)}.message`), 'utf8')) as StoredChild
      return saved.message?.baseRunCount ?? fallback
    } catch { return fallback }
  }
  readAttempt(request: SubagentMessageRequest): { text: string; parentRequestId: string } | undefined {
    try { return JSON.parse(readFileSync(this.attemptFile(request), 'utf8')) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      return undefined
    }
  }
  recordAttempt(request: SubagentMessageRequest, parentRequestId: string): void {
    if (this.isDeleted(request.conversationId, parentRequestId)) throw new Error('The child conversation was removed.')
    mkdirSync(this.dir(request.conversationId), { recursive: true, mode: 0o700 })
    writeAtomic(this.attemptFile(request), { text: request.text, parentRequestId }, true)
  }
  private invalidationDir(conversationId: string) { return path.join(this.root, '.invalidated', hash(conversationId)) }
  changeVersion(conversationId: string): string {
    return [this.dir(conversationId), this.invalidationDir(conversationId)].map(dir => {
      const info = statSync(dir, { bigint: true, throwIfNoEntry: false })
      return info ? `${info.ino}/${info.mtimeNs}` : ''
    }).join(':')
  }
  private fallbackKeyPrefix(conversationId: string) { return `${this.root}\0${conversationId}\0` }
  private invalidationVersion(conversationId: string): string {
    try { return readdirSync(this.invalidationDir(conversationId)).sort().join(',') } catch { return '' }
  }
  private isChildRemoved(conversationId: string, threadId: string): boolean {
    return existsSync(path.join(this.invalidationDir(conversationId), `child-${hash(threadId)}`))
  }
  private isDeleted(conversationId: string, parentRequestId?: string): boolean {
    const dir = this.invalidationDir(conversationId)
    return existsSync(path.join(dir, 'conversation')) || !!parentRequestId && existsSync(path.join(dir, hash(parentRequestId)))
  }

  private invalidate(conversationId: string, names: string[]): void {
    const dir = this.invalidationDir(conversationId)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    // Empty markers contain no transcript data. They also reach writers in
    // external workers, including ones still awaiting their first history read.
    for (const name of names) writeFileSync(path.join(dir, name), '', { mode: 0o600 })
    for (const key of fallbackReads.keys()) {
      if (key.startsWith(this.fallbackKeyPrefix(conversationId))) fallbackReads.delete(key)
    }
  }

  write(conversationId: string, parentRequestId: string, detail: SubagentDetail, durable = false, message?: StoredChild['message']): void {
    if (this.isDeleted(conversationId, parentRequestId)) {
      // A receipt may reach the worker after the parent was already pruned.
      this.invalidate(conversationId, [`child-${hash(detail.threadId)}`])
      if (durable) throw new Error('The child conversation was removed before acceptance.')
      return
    }
    const dir = this.dir(conversationId)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    // Separate request files prevent an old worker's cleanup or late write from
    // replacing a newer parent's capture of the same native child.
    // Follow-ups have their own files. A delayed parent tracker in another
    // process can never overwrite durable input or its scoped output projection.
    const file = path.join(dir, message
      ? `${hash(detail.threadId)}-${hash(message.clientMessageId)}.message`
      : `${hash(detail.threadId)}-${hash(parentRequestId)}.json`)
    const saved = { version: 1, ownerPid: process.pid, conversationId, parentRequestId, detail,
      runKeys: detail.runs.map(runIdentity), ...(message ? { message } : {}),
    } satisfies StoredChild
    try {
      writeAtomic(file, saved, durable)
      // The main process polls lightweight summaries, not every child's output.
      try {
        const runs = detail.runs.map(run => ({
          key: run.key, turnId: run.turnId, runId: run.runId, turnIndex: run.turnIndex, items: [],
          changedFiles: capturedChildFiles(run).map(({ path, additions, deletions }) => ({ path, additions, deletions })),
        }))
        writeAtomic(`${file}.summary`, { ...saved, detail: { ...detail, runs, error: undefined, userMessages: undefined, initialPrompt: undefined } })
      } catch (error) {
        // Once the authoritative acceptance is durable, a lightweight summary
        // failure must not turn it into a failed send or erase that receipt.
        if (!durable) throw error
      }
    } finally {
      // Deletion can race a synchronous write in another process. Readers also
      // check the marker, and the writer removes any files it just published.
      if (this.isDeleted(conversationId, parentRequestId)) {
        this.invalidate(conversationId, [`child-${hash(detail.threadId)}`])
        rmSync(file, { force: true })
        rmSync(`${file}.summary`, { force: true })
      }
    }
    if (durable && this.isDeleted(conversationId, parentRequestId)) throw new Error('The child conversation was removed before acceptance.')
  }

  read(conversationId: string, threadId?: string, visitSummary?: (detail: SubagentDetail, parentRequestId: string, followups: ReadonlySet<string>) => void): SubagentsResponse {
    const agents: SubagentsResponse['agents'] = []
    if (this.isDeleted(conversationId)) return { ok: true, agents }
    const byThread = new Map<string, StoredChild>()
    const followups: StoredChild[] = []
    let detail: SubagentDetail | undefined
    let names: string[]
    try { names = readdirSync(this.dir(conversationId)) } catch { return { ok: true, agents } }
    for (const name of names) {
      if (!captureName.test(name) && !messageCaptureName.test(name)) continue
      try {
        const file = path.join(this.dir(conversationId), name)
        const selected = threadId && (name === `${hash(threadId)}.json` || name.startsWith(`${hash(threadId)}-`))
        let saved = JSON.parse(readFileSync(selected ? file : `${file}.summary`, 'utf8')) as StoredChild
        if (visitSummary && !selected) {
          const runs = saved.detail?.runs ?? []
          if (!runs.length && saved.runKeys?.length) {
            saved = JSON.parse(readFileSync(file, 'utf8')) as StoredChild
          } else if (runs.some(run => run.changedFiles === undefined)) {
            // Older writers kept run identities but stripped the only edit receipts.
            // Recover just the missing runs. A concurrent write may have added others.
            try {
              const full = JSON.parse(readFileSync(file, 'utf8')) as StoredChild
              const byRun = new Map(full.detail.runs.map(run => [runIdentity(run), run]))
              for (const run of runs) {
                const source = run.changedFiles === undefined && byRun.get(runIdentity(run))
                if (source) run.changedFiles = capturedChildFiles(source)
              }
            } catch { /* The remaining compact runs are still usable. */ }
          }
        }
        if (saved.version !== 1 || saved.conversationId !== conversationId || !saved.detail?.threadId) continue
        if (this.isDeleted(conversationId, saved.parentRequestId)) continue
        const child = saved.detail
        // A crashed worker cannot keep a persisted child spinning forever.
        if (child.status === 'running') {
          try { process.kill(saved.ownerPid, 0) } catch { child.status = 'interrupted' }
        }
        if (saved.message) { followups.push(saved); continue }
        const prior = byThread.get(child.threadId)
        if (!prior || child.updatedAt >= prior.detail.updatedAt) byThread.set(child.threadId, saved)
      } catch { /* One incomplete/corrupt child does not hide the others. */ }
    }
    const byChild = Map.groupBy(followups, entry => entry.detail.threadId)
    for (const capture of byThread.values()) {
      const followupRuns = new Set<string>()
      const child = capture.detail
      for (const followup of (byChild.get(child.threadId) ?? []).sort((a, b) => a.detail.updatedAt - b.detail.updatedAt)) {
        const scoped = followup.detail
        // Name/model/owner and genuinely newer native turns remain authoritative.
        // Only the scoped turn's lifecycle wins over its original stale capture.
        if (capture.parentRequestId === followup.parentRequestId
          && (capture.runKeys ?? child.runs.map(runIdentity)).every(key => followup.runKeys?.includes(key))) {
          child.status = scoped.status
          child.error = scoped.error
        }
        child.updatedAt = Math.max(child.updatedAt, scoped.updatedAt)
        if ((!visitSummary && child.threadId !== threadId) || !followup.message) continue
        for (const run of scoped.runs.slice(followup.message.baseRunCount)) {
          followupRuns.add(run.turnId ?? run.key)
          const index = child.runs.findIndex(existing => runIdentity(existing) === runIdentity(run))
          if (index >= 0) child.runs[index] = { ...run, turnIndex: index }
          else child.runs.push({ ...run, turnIndex: child.runs.length })
        }
        const input = scoped.userMessages?.find(entry => entry.id === followup.message?.clientMessageId)
        if (input && !child.userMessages?.some(entry => entry.id === input.id)) {
          const target = scoped.runs[input.turnIndex]
          const index = target ? child.runs.findIndex(run => runIdentity(run) === runIdentity(target)) : child.runs.length
          child.userMessages = [...(child.userMessages ?? []), { ...input, turnIndex: index < 0 ? child.runs.length : index }]
        }
      }
      const { runs: _runs, initialPrompt: _prompt, error: _error, userMessages: _messages, messaging: _messaging, ...summary } = child
      visitSummary?.(child, capture.parentRequestId, followupRuns)
      agents.push(summary)
      if (child.threadId === threadId) detail = child
    }
    return { ok: true, agents: agents.sort((a, b) => b.updatedAt - a.updatedAt), ...(detail ? { detail } : {}) }
  }

  async readWithFallback(conversationId: string, threadId: string | undefined,
    readHistory: (threadId: string) => Promise<SubagentDetail | undefined>): Promise<SubagentsResponse> {
    const result = this.read(conversationId, threadId)
    if (!threadId || this.isDeleted(conversationId) || this.isChildRemoved(conversationId, threadId)) return result
    if (result.detail?.initialPrompt !== undefined || result.detail?.status === 'running') return result
    const version = this.invalidationVersion(conversationId)
    // IPC creates a fresh store per read. Share a bounded cache (including
    // in-flight reads) so idle split tabs do not spawn a Codex process each second.
    // Local captures above always win, so a new parent turn updates immediately.
    const key = this.fallbackKeyPrefix(conversationId) + threadId + '\0' + version
    let cached = fallbackReads.get(key)
    if (result.detail && cached?.initialPrompt) {
      result.detail.initialPrompt = cached.initialPrompt
      return result
    }
    if (!cached || cached.expiresAt <= Date.now()) {
      fallbackReads.delete(key)
      while (fallbackReads.size >= FALLBACK_CACHE_LIMIT) {
        const oldest = fallbackReads.keys().next().value
        if (oldest === undefined) break
        fallbackReads.delete(oldest)
      }
      cached = { expiresAt: Date.now() + FALLBACK_CACHE_MS, detail: Promise.resolve().then(() =>
        version === this.invalidationVersion(conversationId) ? readHistory(threadId) : undefined) }
      const entry = cached
      // A local transcript needs only the assignment from this background read.
      // The child page polls, so its next read can pick up the resolved prompt.
      void entry.detail.then(detail => { entry.initialPrompt = detail?.initialPrompt ?? undefined },
        () => { entry.expiresAt = Date.now() + 5_000 })
      fallbackReads.set(key, entry)
    }
    if (result.detail) return result
    const detail = await cached.detail
    // Pruning during an RPC invalidates that response, but later reads of an
    // unrelated retained child remain eligible for native history.
    const current = this.read(conversationId, threadId)
    if (version !== this.invalidationVersion(conversationId)
      || this.isDeleted(conversationId) || this.isChildRemoved(conversationId, threadId)) return current
    if (current.detail) {
      if (current.detail.initialPrompt === undefined && detail?.initialPrompt) current.detail.initialPrompt = detail.initialPrompt
      return current
    }
    if (!detail) return current
    const { runs: _runs, initialPrompt: _prompt, userMessages: _messages, messaging: _messaging, error: _error, ...summary } = detail
    return { ...result, detail, agents: [...result.agents.filter(agent => agent.threadId !== threadId), summary] }
  }

  deleteRun(conversationId: string, requestIds: ReadonlySet<string>, childThreadIds: ReadonlySet<string> = new Set()): void {
    if (!requestIds.size) return
    this.invalidate(conversationId, [...[...requestIds].map(hash), ...[...childThreadIds].map(id => `child-${hash(id)}`)])
    try {
      for (const name of readdirSync(this.dir(conversationId))) {
        if (name.endsWith('.input')) {
          const file = path.join(this.dir(conversationId), name)
          try {
            if (requestIds.has(JSON.parse(readFileSync(file, 'utf8')).parentRequestId)) rmSync(file, { force: true })
          } catch { /* Best-effort retention cleanup. */ }
          continue
        }
        if (!captureName.test(name) && !messageCaptureName.test(name)) continue
        const file = path.join(this.dir(conversationId), name)
        try {
          const saved = JSON.parse(readFileSync(file, 'utf8')) as StoredChild
          if (requestIds.has(saved.parentRequestId)) {
            this.invalidate(conversationId, [`child-${hash(saved.detail.threadId)}`])
            rmSync(file, { force: true })
            rmSync(`${file}.summary`, { force: true })
          }
        } catch { /* Best-effort retention cleanup. */ }
      }
    } catch { /* No captured children. */ }
  }

  deleteConversation(conversationId: string): void {
    this.invalidate(conversationId, ['conversation'])
    rmSync(this.dir(conversationId), { recursive: true, force: true })
    rmSync(path.join(this.root, '.contexts', hash(conversationId)), { force: true })
  }
}

export type CodexChildContext = { parentThreadId: string; cwd: string; homePath: string; configMode: string; remote: boolean }

export type SubagentMessageRequest = Parameters<SendSubagentMessage>[0]
export type SubagentMessageRun = {
  detail: SubagentDetail
  parentRequestId: string
  /** A previous uncertain delivery must be reconciled, never blindly replayed. */
  attempted: boolean
  dispatch(): void
  accept(turnIndex: number): void
  save(): void
}

/** Accept only after the provider proves durable child input, then retain the lease through completion. */
export async function sendStoredSubagentMessage(request: SubagentMessageRequest, store: SubagentStore,
  execute: (run: SubagentMessageRun) => Promise<void>): ReturnType<SendSubagentMessage> {
  if (!request || ['conversationId', 'threadId', 'clientMessageId', 'text'].some(key =>
    typeof request[key as keyof SubagentMessageRequest] !== 'string' || !request[key as keyof SubagentMessageRequest].trim())
    || request.text.length > 200_000 || request.clientMessageId.length > 200) return { ok: false, error: 'Invalid subagent message.' }
  let release: (() => void) | undefined
  try {
    let detail = store.read(request.conversationId, request.threadId).detail
    const existing = detail?.userMessages?.find(message => message.id === request.clientMessageId)
    if (existing) return existing.text === request.text ? { ok: true } : { ok: false, error: 'This message id was already used for different text.' }
    release = store.acquireConversation(request.conversationId)
    detail = store.read(request.conversationId, request.threadId).detail
    const committed = detail?.userMessages?.find(message => message.id === request.clientMessageId)
    if (committed) return committed.text === request.text ? { ok: true } : { ok: false, error: 'This message id was already used for different text.' }
    const parentRequestId = store.captureOwner(request.conversationId, request.threadId)
    if (!detail || !parentRequestId) throw new Error('Reopen the parent conversation to reconnect this child before sending.')
    const attempt = store.readAttempt(request)
    if (attempt && attempt.text !== request.text) throw new Error('This message id was already used for different text.')
    if (detail.status === 'running') throw new Error('Wait for this subagent to finish before sending.')
    const baseRunCount = store.messageBaseRunCount(request, detail.runs.length)
    const unlock = release
    release = undefined
    return await new Promise(resolve => {
      let accepted = false
      const save = (durable = false) => {
        detail.updatedAt = Date.now()
        store.write(request.conversationId, parentRequestId, detail, durable, { clientMessageId: request.clientMessageId, baseRunCount })
      }
      const run: SubagentMessageRun = { detail, parentRequestId, attempted: !!attempt,
        dispatch() {
          if (run.attempted) throw new Error('Delivery is unconfirmed. Retry this same message to check its native receipt; it will not be sent twice.')
          store.recordAttempt(request, parentRequestId)
          run.attempted = true
        },
        accept(turnIndex) {
          if (accepted) return
          detail.userMessages = [...(detail.userMessages ?? []), { id: request.clientMessageId, text: request.text, turnIndex: Math.min(turnIndex, baseRunCount) }]
          try { save(true) } catch (error) { detail.userMessages.pop(); throw error }
          accepted = true
          resolve({ ok: true })
        }, save,
      }
      void Promise.resolve().then(() => execute(run)).then(() => {
        if (!accepted) throw new Error('The provider did not confirm input in this child. Your draft has been retained.')
      }).catch(error => {
        const message = error instanceof Error ? error.message : String(error)
        detail.status = accepted ? 'failed' : 'interrupted'; detail.error = message
        try { save() } catch { /* Do not resurrect deleted captures. */ }
        resolve({ ok: false, error: message })
      }).finally(unlock)
    })
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  } finally { release?.() }
}
