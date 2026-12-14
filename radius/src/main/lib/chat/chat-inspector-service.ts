import path from 'node:path'
import { realpath, stat } from 'node:fs/promises'
import { chatTabIndicators, parsePullRequestUrl, selectPrimaryPullRequest, type ChatInspectorRequest, type ChatInspectorSnapshot, type InspectorChangeSelection, type InspectorChangesPage, type InspectorAttachment, type InspectorPullRequest, type InspectorReviewSelection, type InspectorWorkspace, type PullRequestIdentity } from '@shared/chat/inspector'
import type { InspectorAttachmentState, InspectorOwedChange } from './inspector-attachments'
import { chatStorage } from './chat-storage-runtime'
import { getCodexBridgeThreadStore } from '../codex/thread-map'
import { CodexAttachmentHomeUnavailableError, CodexInspectorAttachments } from '../codex/inspector-attachments'
import { discoverBranchPullRequests, readInspectorPullRequest, readInspectorReviewStats, readInspectorWorkspace } from './inspector-git'

type CacheEntry<T> = { value?: T; expires: number; pending?: Promise<T>; failures: number; error?: unknown }
/** Cross-window, cross-card single-flight reads. Failures preserve data but remove readiness. */
export class InspectorReadCache<T> {
  private readonly entries = new Map<string, CacheEntry<T>>()
  constructor(private readonly ttl: number, private readonly onError?: (prior: T | undefined, error: unknown) => T, private readonly now = Date.now) {}
  async read(key: string, load: () => Promise<T>, force = false): Promise<T> {
    let entry = this.entries.get(key)
    if (entry?.pending) return entry.pending
    if (entry?.error && entry.value === undefined && entry.expires > this.now()) throw entry.error
    if (entry?.value !== undefined && entry.expires > this.now() && (!force || entry.failures > 0)) return entry.value
    if (!entry) {
      if (this.entries.size >= 512) {
        const idle = [...this.entries].find(([, value]) => !value.pending)
        if (idle) this.entries.delete(idle[0])
      }
      entry = { expires: 0, failures: 0 }; this.entries.set(key, entry)
    }
    const current = entry
    current.pending = load().then(value => {
      current.value = value; current.expires = this.now() + this.ttl; current.failures = 0; current.error = undefined
      return value
    }).catch(error => {
      current.failures++
      current.error = error
      current.expires = this.now() + Math.min(15 * 60_000, 30_000 * 2 ** Math.min(current.failures - 1, 5))
      if (!this.onError) throw error
      const value = this.onError(current.value, error)
      current.value = value
      return value
    }).finally(() => { current.pending = undefined })
    return current.pending
  }
}

/** Prefix of the synced-thread marker while that thread runs on another Mac. */
const AWAY_MARKER = 'away:'
const errorMessage = (error: unknown) => error instanceof Error ? error.message : 'Inspector data unavailable.'
export function unavailablePullRequest(identity: PullRequestIdentity, error: unknown): InspectorPullRequest {
  return { ...identity, title: `Pull request #${identity.number}`, state: 'open', checks: 'unknown', review: 'none', mergeability: 'unknown', mergeState: 'UNKNOWN', queued: false,
    headSha: '', baseSha: '', headBranch: '', baseBranch: '', headRepository: null, additions: 0, deletions: 0, changedFiles: 0, fetchedAt: 0, stale: true, error: errorMessage(error) }
}

interface InspectorPersistence {
  readState(conversationId: string): InspectorAttachmentState | Promise<InspectorAttachmentState>
  saveSnapshot(conversationId: string, attachments: InspectorAttachment[], threadId: string | null, owed?: InspectorOwedChange): void | Promise<void>
  setPreferences(conversationId: string, primary: string | null, dismissed: string[]): void | Promise<void>
  deleteConversation(conversationId: string): void | Promise<void>
}

export interface ChatInspectorDependencies {
  store: InspectorPersistence
  codex: Pick<CodexInspectorAttachments, 'add' | 'remove' | 'list' | 'close'>
  threadId: (conversationId: string) => string | null
  /** Whether the conversation's Codex thread runs on another Mac right now. */
  runsElsewhere: (conversationId: string) => boolean
  projectPath: (conversationId: string) => string | null | Promise<string | null>
  readChanges: (id: string, selection: InspectorChangeSelection) => Promise<InspectorChangesPage>
  readWorkspace: (cwd: string | null, identityOnly: boolean, conversationId: string) => Promise<InspectorWorkspace | null>
  revealFolder: (target: string) => Promise<void>
  readReviewStats: typeof readInspectorReviewStats
  discover: typeof discoverBranchPullRequests
  readPullRequest: typeof readInspectorPullRequest
}
export class ChatInspectorService {
  private readonly store: InspectorPersistence
  private readonly codex: ChatInspectorDependencies['codex']
  private readonly dependencies: ChatInspectorDependencies
  constructor(overrides: Partial<ChatInspectorDependencies> = {}) {
    this.store = overrides.store ?? {
      readState: chatStorage.readInspectorState,
      saveSnapshot: chatStorage.saveInspectorSnapshot,
      setPreferences: chatStorage.setInspectorPreferences,
      deleteConversation: chatStorage.deleteInspectorAttachments,
    }
    this.codex = overrides.codex ?? new CodexInspectorAttachments()
    this.dependencies = { store: this.store, codex: this.codex,
      threadId: id => getCodexBridgeThreadStore().getCodexThreadId(id),
      runsElsewhere: id => getCodexBridgeThreadStore().getLocation(id) !== null,
      projectPath: async id => (await chatStorage.lookupConversation(id))?.projectPath ?? null,
      readChanges: chatStorage.readInspectorChanges,
      revealFolder: async target => {
        const { shell } = await import('electron')
        shell.showItemInFolder(target)
      },
      readWorkspace: (cwd, identityOnly, id) => readInspectorWorkspace(cwd, identityOnly, () => chatStorage.inspectorWorkDirectories(id)),
      readReviewStats: readInspectorReviewStats, discover: discoverBranchPullRequests, readPullRequest: readInspectorPullRequest, ...overrides }
  }
  private readonly workspace = new InspectorReadCache<InspectorWorkspace | null>(10_000)
  private readonly discovery = new InspectorReadCache<PullRequestIdentity[]>(60_000)
  private readonly snapshots = new Map<string, { value: ChatInspectorSnapshot; expires: number; threadId: string | null }>()
  private readonly requests = new Map<string, Promise<unknown>>()
  private readonly prCache = new Map<string, InspectorReadCache<InspectorPullRequest>>()
  private reads = 0
  private readonly waiting: (() => void)[] = []
  private async bounded<T>(load: () => Promise<T>): Promise<T> {
    if (this.reads >= 4) await new Promise<void>(resolve => this.waiting.push(resolve))
    else this.reads++
    try { return await load() } finally { const next = this.waiting.shift(); if (next) next(); else this.reads-- }
  }

  async request(request: ChatInspectorRequest, { allowOpenWorktree = false } = {}): Promise<ChatInspectorSnapshot> {
    if (!request || typeof request.conversationId !== 'string' || !request.conversationId.trim() || request.conversationId.length > 512) throw new Error('Invalid chat identity.')
    if (request.action === 'changes') {
      const id = request.conversationId
      const selection = request.selection
      if (!selection || ![selection.folders, selection.files].every(list => Array.isArray(list) && list.every(p => typeof p === 'string'))) throw new Error('Invalid change selection.')
      const away = this.dependencies.threadId(id) !== null && this.dependencies.runsElsewhere(id)
      const changes = away ? { changedFolders: [] } : await this.dependencies.readChanges(id, selection)
      return { conversationId: id, ...changes, attachments: [], pullRequests: [], primaryPullRequestKey: null, workspace: null, updatedAt: Date.now() }
    }
    if (!['get', 'attach', 'detach', 'primary'].includes(request.action)
      && !(request.action === 'open-worktree' && allowOpenWorktree)) throw new Error('Invalid inspector action.')
    return this.serialize(request.conversationId, () => this.perform(request))
  }

  private async serialize<T>(id: string, operation: () => Promise<T>): Promise<T> {
    // A late fetch must not undo a detach or repopulate a deleted snapshot.
    const previous = this.requests.get(id)
    const task = Promise.resolve(previous).catch(() => undefined).then(operation)
    this.requests.set(id, task)
    try { return await task } finally { if (this.requests.get(id) === task) this.requests.delete(id) }
  }

  private async perform(request: ChatInspectorRequest): Promise<ChatInspectorSnapshot> {
    const id = request.conversationId
    const cwd = (await this.dependencies.projectPath(id)) ?? request.workspacePath ?? null
    if (cwd !== null && (typeof cwd !== 'string' || !path.isAbsolute(cwd))) throw new Error('Invalid workspace path.')
    const review = normalizeReviewSelection(request.review)
    const key = JSON.stringify([cwd, review, request.identityOnly === true])
    const snapshotKey = `${id}\0${key}`
    const prior = this.snapshots.get(snapshotKey)
    const conversationThreadId = this.dependencies.threadId(id)
    // A thread on another Mac keeps its native metadata there, out of reach of
    // this Mac's Codex home. Until it is back, the conversation's own copy is
    // what the inspector reads and changes.
    const away = conversationThreadId !== null && this.dependencies.runsElsewhere(id)
    let threadId = away ? null : conversationThreadId
    if (request.action === 'get' && !request.refresh && prior && prior.threadId === threadId && prior.expires > Date.now()) return prior.value
    const state = await this.store.readState(id)
    const prefs = state.preferences
    const synced = state.syncedThread
    let attachments = state.attachments
    // Changes made while the thread is away are owed to that same native thread:
    // the copy is replayed into it, and each removal made here is made there.
    // Nothing else is removed, so what the native client added meanwhile stays.
    const owed = `${AWAY_MARKER}${conversationThreadId}`
    let metadataError: string | undefined
    if (threadId) {
      try {
        // Replay only when the native thread changes, including context-limit recovery.
        // On the same thread native storage is authoritative (external detaches must
        // not be resurrected). Commit the recovery copy and thread marker together
        // only after the entire migration and read have succeeded.
        if (synced !== threadId) {
          for (const attachment of attachments) await this.codex.add(threadId, attachment)
        }
        let native = [...await this.codex.list(threadId)]
        if (synced === owed) {
          const removals = state.owedRemovals
          const gone = native.filter(a => removals.some(removal => removal.kind === a.kind && removal.key === a.key))
          for (const attachment of gone) await this.codex.remove(threadId, attachment)
          if (gone.length) native = [...await this.codex.list(threadId)]
        } else if (synced === threadId) {
          // Retain the native removal in the local preferences and clear its primary badge.
          const kept = new Set(native.flatMap(a => a.kind === 'pull_request' ? [parsePullRequestUrl(a.target)?.key] : []))
          const removed = attachments.flatMap(a => { const key = a.kind === 'pull_request' ? parsePullRequestUrl(a.target)?.key : undefined; return key && !kept.has(key) ? [key] : [] })
          if (removed.length) {
            prefs.dismissed = [...new Set([...prefs.dismissed, ...removed])]
            if (prefs.primary !== null && removed.includes(prefs.primary)) prefs.primary = null
            await this.store.setPreferences(id, prefs.primary, prefs.dismissed)
          }
        }
        if (synced !== threadId || JSON.stringify(native) !== JSON.stringify(attachments)) {
          await this.store.saveSnapshot(id, native, threadId)
        }
        attachments = native
      } catch (error) {
        if (error instanceof CodexAttachmentHomeUnavailableError) {
          threadId = null
        } else {
          if (request.action !== 'get') throw error
          metadataError = errorMessage(error)
        }
      }
    }
    const owing = !threadId && !!conversationThreadId && (synced === conversationThreadId || synced === owed)
    const marker = owing ? owed : threadId
    if (request.action === 'attach') {
      const attachment = await makeInspectorAttachment(request)
      if (!attachments.some(a => a.kind === attachment.kind && (a.key === attachment.key || a.target === attachment.target))) {
        if (threadId) await this.codex.add(threadId, attachment)
        attachments.push(attachment)
        await this.store.saveSnapshot(id, attachments, marker, owing ? { cancel: attachment } : undefined)
      }
      prefs.dismissed = prefs.dismissed.filter(key => key !== attachment.key)
    } else if (request.action === 'detach') {
      const attachment = attachments.find(a => a.kind === request.kind && a.key === request.key)
      if (!attachment) throw new Error('Attachment no longer exists.')
      if (threadId) await this.codex.remove(threadId, attachment)
      attachments = attachments.filter(a => a !== attachment)
      await this.store.saveSnapshot(id, attachments, marker, owing ? { owe: attachment } : undefined)
      const prKey = parsePullRequestUrl(attachment.target)?.key
      if (prKey) prefs.dismissed = [...new Set([...prefs.dismissed, prKey])]
      if (prefs.primary === prKey) prefs.primary = null
    } else if (request.action === 'primary') {
      if (request.key !== null && !attachments.some(a => a.kind === 'pull_request' && parsePullRequestUrl(a.target)?.key === request.key)) throw new Error('Attach this PR before making it primary.')
      prefs.primary = request.key
    }
    if (request.action === 'open-worktree') {
      const attachment = attachments.find(item => item.kind === 'worktree' && item.key === request.key)
      if (!attachment || !path.isAbsolute(attachment.target)) throw new Error('Worktree attachment no longer exists.')
      const folder = await stat(attachment.target).catch(() => null)
      if (!folder?.isDirectory()) throw new Error('Worktree folder is unavailable.')
      await this.dependencies.revealFolder(attachment.target)
    }
    if (request.action !== 'get' && request.action !== 'open-worktree') {
      await this.store.setPreferences(id, prefs.primary, prefs.dismissed)
      // Another surface may read this chat without the panel's workspace path.
      for (const other of this.snapshots.keys()) if (other !== snapshotKey && other.startsWith(`${id}\0`)) this.snapshots.delete(other)
    }
    const errors = metadataError ? [metadataError] : []
    let workspace: InspectorWorkspace | null = null
    if (!away) {
      const identityOnly = request.identityOnly === true
      try {
        workspace = await this.workspace.read(JSON.stringify([id, cwd, identityOnly]),
          () => this.bounded(() => this.dependencies.readWorkspace(cwd, identityOnly, id)),
          request.action === 'get' && request.refresh)
      } catch { errors.push('Local Git status unavailable.') }
    }
    const attachedIdentities = new Map(attachments.flatMap(attachment => {
      const pr = attachment.kind === 'pull_request' ? parsePullRequestUrl(attachment.target) : null
      return pr ? [[pr.key, pr] as const] : []
    }))
    let discovered: PullRequestIdentity[] = []
    if (workspace) {
      const currentWorkspace = workspace
      try {
        discovered = await this.discovery.read(`${workspace.path}\0${workspace.branch}\0${workspace.headSha}`,
          () => this.bounded(() => this.dependencies.discover(currentWorkspace)))
      } catch (error) { errors.push(errorMessage(error)) }
    }
    const identities = new Map([...discovered.map(pr => [pr.key, pr] as const), ...attachedIdentities])
    const reviewStats = review && workspace
      ? this.bounded(() => this.dependencies.readReviewStats(workspace.path, id, review)).catch(() => null)
      : null
    const allPullRequests = await Promise.all([...identities.values()].map(identity => {
      let cache = this.prCache.get(identity.key)
      if (!cache) {
        cache = new InspectorReadCache<InspectorPullRequest>(30_000, (prior, error) => ({ ...(prior ?? unavailablePullRequest(identity, error)), stale: true, error: errorMessage(error) }))
        const oldest = this.prCache.keys().next().value
        if (this.prCache.size >= 512 && oldest !== undefined) this.prCache.delete(oldest)
        this.prCache.set(identity.key, cache)
      }
      const headChanged = prior?.value.workspace?.headSha !== workspace?.headSha
      return cache.read(identity.key, () => this.bounded(() => this.dependencies.readPullRequest(identity)),
        (request.action === 'get' && request.refresh) || (headChanged && prior !== undefined))
    }))
    const pullRequests = allPullRequests.filter(pr => attachedIdentities.has(pr.key))
    const discoveredPullRequests = allPullRequests.filter(pr => !attachedIdentities.has(pr.key))
    const value: ChatInspectorSnapshot = { conversationId: id, workspace, attachments, pullRequests, discoveredPullRequests,
      ...(review ? { reviewStats: await reviewStats } : {}),
      primaryPullRequestKey: selectPrimaryPullRequest(pullRequests, workspace, prefs.primary), updatedAt: Date.now(),
      ...(errors.length ? { error: [...new Set(errors)].join(' ') } : {}) }
    const oldest = this.snapshots.keys().next().value
    if (this.snapshots.size >= 256 && oldest !== undefined) this.snapshots.delete(oldest)
    this.snapshots.set(snapshotKey, { value, expires: Date.now() + 10_000, threadId })
    return value
  }
  close(): void { this.codex.close() }
  deleteConversation(id: string): Promise<void> {
    return this.serialize(id, async () => {
      await this.store.deleteConversation(id)
      for (const key of this.snapshots.keys()) if (key.startsWith(`${id}\0`)) this.snapshots.delete(key)
    })
  }
}

function normalizeReviewSelection(review: InspectorReviewSelection | undefined): InspectorReviewSelection | null {
  switch (review?.mode) {
    case 'branch': return { mode: 'branch', baseBranch: typeof review.baseBranch === 'string' ? review.baseBranch.trim().slice(0, 512) || null : null }
    case 'staged': return { mode: 'staged' }
    case 'unstaged': return { mode: 'unstaged' }
    case 'last-turn': return { mode: 'last-turn', turnId: typeof review.turnId === 'string' ? review.turnId.trim().slice(0, 512) || null : null }
    default: return null
  }
}

export async function makeInspectorAttachment(request: Extract<ChatInspectorRequest, { action: 'attach' }>): Promise<InspectorAttachment> {
  if (!['pull_request', 'worktree', 'file', 'link'].includes(request.kind) || typeof request.target !== 'string' || request.target.length > 8192) throw new Error('Invalid attachment.')
  let target = request.target.trim(); let key = target
  if (request.kind === 'pull_request') {
    const pr = parsePullRequestUrl(target)
    if (!pr) throw new Error('Use a full HTTPS GitHub pull request URL.')
    target = pr.url; key = pr.key
  } else if (request.kind === 'link') {
    const url = URL.parse(target)
    if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('Use an HTTP or HTTPS link.')
    target = url.href; key = target
  } else {
    if (!path.isAbsolute(target)) throw new Error('Use an absolute file or worktree path.')
    target = await realpath(target); key = target
    if (request.kind === 'worktree' && !(await readInspectorWorkspace(target, true))?.isWorktree) throw new Error('This path is not a Git worktree.')
  }
  const label = typeof request.label === 'string' ? request.label.trim().slice(0, 240) : ''
  return { kind: request.kind, target, key, label: label || (request.kind === 'file' || request.kind === 'worktree' ? path.basename(target) : target), createdAt: Date.now() }
}

let service: ChatInspectorService | undefined
export function getChatInspectorService(): ChatInspectorService { return service ??= new ChatInspectorService() }
export { chatTabIndicators }
