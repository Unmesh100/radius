import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'

import {
  parseCloudMemorySyncResponse,
  type CloudMemoryEntry,
  type CloudMemorySyncMutation,
  type CloudMemorySyncRequest,
  type CloudMemorySyncResponse,
} from '@inspector/contracts/cloud-agents'

import { writeUtf8Atomic } from '@main/lib/encoding/safe-utf8'

export interface MemoryIndexItem {
  slug: string
  title: string
  description: string
}

export interface CloudMemorySyncTransport {
  syncMemory(request: CloudMemorySyncRequest): Promise<CloudMemorySyncResponse>
}

interface LocalSyncStateFile {
  version: 1
  serverSeq: number
  slugs: Record<string, { rowVersion: number; sha256: string; title: string; description: string; deleted?: boolean }>
}

const SYNC_STATE_FILENAME = '.cloud-memory-sync.json'
const PROJECT_KEY_MARKER_FILENAME = '.cloud-project-key'
const MEMORY_INDEX_FILENAME = 'MEMORY.md'
const SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,127}$/
const INDEX_LINE_RE = /^-\s+\[([^\]]+)\]\(([^)\s]+?\.md)\)\s*(?:[—–-]\s*(.*))?$/u
const MAX_SINGLE_TOPIC_BYTES = 256 * 1024
const MAX_MUTATIONS_PER_BATCH = 50
const MAX_BATCH_PAYLOAD_BYTES = 1_200_000

function partitionMutationBatches(mutations: readonly CloudMemorySyncMutation[]): {
  batches: CloudMemorySyncMutation[][]
  skippedOversized: Set<string>
} {
  const skippedOversized = new Set<string>()
  if (mutations.length === 0) return { batches: [[]], skippedOversized }
  const batches: CloudMemorySyncMutation[][] = []
  let current: CloudMemorySyncMutation[] = []
  let currentBytes = 0
  for (const m of mutations) {
    const itemBytes = Buffer.byteLength(m.body, 'utf8') + Buffer.byteLength(m.title, 'utf8') + Buffer.byteLength(m.description, 'utf8') + 256
    if (Buffer.byteLength(m.body, 'utf8') > MAX_SINGLE_TOPIC_BYTES) {
      // Skip oversized topic so it never blocks other files, and mark it so remote
      // updates/tombstones leave the local oversized file untouched.
      skippedOversized.add(m.slug)
      continue
    }
    if (
      current.length > 0
      && (current.length >= MAX_MUTATIONS_PER_BATCH || currentBytes + itemBytes > MAX_BATCH_PAYLOAD_BYTES)
    ) {
      batches.push(current)
      current = []
      currentBytes = 0
    }
    current.push(m)
    currentBytes += itemBytes
  }
  if (current.length > 0 || batches.length === 0) batches.push(current)
  return { batches, skippedOversized }
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** Parses `- [Title](slug.md) — description` bullets from a `MEMORY.md` index. */
export function parseMemoryIndex(markdown: string): {
  preamble: string[]
  items: Map<string, MemoryIndexItem>
} {
  const preamble: string[] = []
  const items = new Map<string, MemoryIndexItem>()
  for (const rawLine of markdown.split(/\r?\n/u)) {
    const match = rawLine.trim().match(INDEX_LINE_RE)
    if (match) {
      const title = (match[1] ?? '').trim()
      const file = (match[2] ?? '').trim()
      const slug = file.replace(/\.md$/iu, '').toLowerCase()
      const description = (match[3] ?? '').trim()
      if (SLUG_RE.test(slug) && title) {
        items.set(slug, { slug, title, description })
        continue
      }
    }
    if (rawLine.trim().length > 0 || preamble.length > 0) {
      preamble.push(rawLine)
    }
  }
  while (preamble.length > 0 && preamble[preamble.length - 1]?.trim() === '') {
    preamble.pop()
  }
  return { preamble, items }
}

/** Extracts `name` and `description` from YAML frontmatter of a topic `.md` file. */
export function parseMemoryTopicMetadata(markdown: string, slug: string): { title: string; description: string } {
  const fm = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---/u)
  let name = ''
  let description = ''
  if (fm?.[1]) {
    for (const line of fm[1].split(/\r?\n/u)) {
      const mName = line.match(/^name:\s*(.+)$/u)
      if (mName?.[1]) name = mName[1].trim().replace(/^["']|["']$/gu, '')
      const mDesc = line.match(/^description:\s*(.+)$/u)
      if (mDesc?.[1]) description = mDesc[1].trim().replace(/^["']|["']$/gu, '')
    }
  }
  const title = (name || slug.replace(/[-_]+/gu, ' ')).slice(0, 200)
  return { title, description: description.slice(0, 500) }
}

/**
 * Deterministically synthesizes `MEMORY.md` by unioning any surviving local index
 * entries with cloud entries (removing tombstones), preventing concurrent offline
 * edits from clobbering each other's index rows.
 */
export function mergeMemoryIndices(
  localMarkdown: string,
  remoteEntries: readonly CloudMemoryEntry[],
  existingLocalSlugs: ReadonlySet<string>,
): string {
  const { preamble, items } = parseMemoryIndex(localMarkdown)
  // Keep only local bullets whose files still exist on disk.
  for (const slug of [...items.keys()]) {
    if (!existingLocalSlugs.has(slug)) items.delete(slug)
  }
  for (const entry of remoteEntries) {
    if (entry.deletedAt !== null) {
      items.delete(entry.slug)
    } else {
      items.set(entry.slug, {
        slug: entry.slug,
        title: entry.title,
        description: entry.description,
      })
    }
  }
  const lines = [...items.values()]
    .sort((a, b) => a.slug.localeCompare(b.slug))
    .map((item) => (
      item.description
        ? `- [${item.title}](${item.slug}.md) — ${item.description}`
        : `- [${item.title}](${item.slug}.md)`
    ))
  const parts: string[] = []
  if (preamble.length > 0) parts.push(preamble.join('\n'))
  if (lines.length > 0) parts.push(lines.join('\n'))
  return parts.length > 0 ? `${parts.join('\n\n')}\n` : ''
}

export interface MemorySyncResult {
  serverSeq: number
  pushed: number
  pulled: number
  conflicts: string[]
}

/**
 * Bidirectional delta sync engine between a local Claude `memory/` directory and
 * the GCP Cloud Agents memory store (`cloud_agent_memory_entries`).
 *
 * Works identically on intermittently online home Macs (over HTTPS `/v1/sync/memory`)
 * and ephemeral Cloud Macs (over `sync.rpc.request` on the Cloud Relay WSS).
 */
export class CloudMemorySyncEngine {
  private readonly syncLocks = new Map<string, Promise<void>>()

  constructor(private readonly transport: CloudMemorySyncTransport) {}

  private readState(memoryDir: string): LocalSyncStateFile {
    try {
      const raw = readFileSync(path.join(memoryDir, SYNC_STATE_FILENAME), 'utf8')
      const parsed = JSON.parse(raw) as Partial<LocalSyncStateFile>
      if (parsed.version === 1 && typeof parsed.serverSeq === 'number' && parsed.slugs && typeof parsed.slugs === 'object') {
        return {
          version: 1,
          serverSeq: parsed.serverSeq,
          slugs: parsed.slugs,
        }
      }
    } catch {
      // Fresh sync state.
    }
    return { version: 1, serverSeq: 0, slugs: {} }
  }

  private writeState(memoryDir: string, state: LocalSyncStateFile): void {
    writeUtf8Atomic(path.join(memoryDir, SYNC_STATE_FILENAME), `${JSON.stringify(state, null, 2)}\n`)
  }

  async sync(args: {
    memoryDir: string
    projectKey: string
    sourceMachine: string
  }): Promise<MemorySyncResult> {
    const lockKey = path.resolve(args.memoryDir)
    const prev = this.syncLocks.get(lockKey) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>((resolve) => { release = resolve })
    const tail = prev.then(() => current)
    this.syncLocks.set(lockKey, tail)
    await prev
    try {
      return await this.syncUnlocked(args)
    } finally {
      release()
      if (this.syncLocks.get(lockKey) === tail) {
        this.syncLocks.delete(lockKey)
      }
    }
  }

  private async syncUnlocked(args: {
    memoryDir: string
    projectKey: string
    sourceMachine: string
  }): Promise<MemorySyncResult> {
    mkdirSync(args.memoryDir, { recursive: true })
    const state = this.readState(args.memoryDir)
    const indexPath = path.join(args.memoryDir, MEMORY_INDEX_FILENAME)
    let localIndexMd = ''
    try {
      localIndexMd = readFileSync(indexPath, 'utf8')
    } catch {
      localIndexMd = ''
    }
    const { items: indexItems } = parseMemoryIndex(localIndexMd)

    // Discover local topic files on disk.
    const onDisk = new Map<string, { body: string; hash: string; title: string; description: string }>()
    for (const fileName of readdirSync(args.memoryDir)) {
      if (!fileName.endsWith('.md') || fileName === MEMORY_INDEX_FILENAME || fileName.startsWith('.')) continue
      const slug = fileName.slice(0, -3).toLowerCase()
      if (!SLUG_RE.test(slug)) continue
      const body = readFileSync(path.join(args.memoryDir, fileName), 'utf8')
      const idxItem = indexItems.get(slug)
      const meta = parseMemoryTopicMetadata(body, slug)
      onDisk.set(slug, {
        body,
        hash: sha256(body),
        title: (idxItem?.title || meta.title).slice(0, 200),
        description: (idxItem?.description || meta.description).slice(0, 500),
      })
    }

    // Build delta mutations: created, updated, recreated-over-tombstone, or deleted relative to last synced state.
    const mutations: CloudMemorySyncMutation[] = []
    for (const [slug, local] of onDisk.entries()) {
      const prev = state.slugs[slug]
      if (
        !prev
        || prev.deleted === true
        || prev.sha256 !== local.hash
        || prev.title !== local.title
        || prev.description !== local.description
      ) {
        mutations.push({
          slug,
          title: local.title,
          description: local.description,
          body: local.body,
          baseVersion: prev?.rowVersion ?? 0,
        })
      }
    }
    for (const [slug, prev] of Object.entries(state.slugs)) {
      if (prev.deleted === true) continue
      if (!onDisk.has(slug)) {
        mutations.push({
          slug,
          title: prev.title || slug,
          description: prev.description || '',
          body: '',
          baseVersion: prev.rowVersion,
          deleted: true,
        })
      }
    }

    const { batches, skippedOversized } = partitionMutationBatches(mutations)
    const allRemoteEntries = new Map<string, CloudMemoryEntry>()
    const allConflicts = new Map<string, CloudMemoryEntry>()
    let cursorSeq = state.serverSeq
    let pushedCount = 0

    for (const batch of batches) {
      const response = parseCloudMemorySyncResponse(await this.transport.syncMemory({
        version: 1,
        projectKey: args.projectKey,
        sourceMachine: args.sourceMachine,
        sinceSeq: cursorSeq,
        mutations: batch,
      }))
      cursorSeq = Math.max(cursorSeq, response.serverSeq)
      pushedCount += Math.max(0, batch.length - response.conflicts.length)
      for (const entry of response.entries) {
        allRemoteEntries.set(entry.slug, entry)
      }
      for (const conflict of response.conflicts) {
        allConflicts.set(conflict.slug, conflict.serverEntry)
        allRemoteEntries.set(conflict.slug, conflict.serverEntry)
      }
    }

    const safeMachine = args.sourceMachine.toLowerCase().replace(/[^a-z0-9-]/gu, '-').slice(0, 24) || 'local'
    const preserveConflictCopy = (slug: string, localBody: string): void => {
      const conflictPath = path.join(args.memoryDir, `${slug}.conflict-${safeMachine}.md`)
      writeUtf8Atomic(conflictPath, localBody)
    }

    // Preserve local copy if an offline conflict occurred on the exact same topic slug.
    const conflictSlugs = new Set<string>()
    for (const [slug, serverEntry] of allConflicts.entries()) {
      conflictSlugs.add(slug)
      const targetPath = path.join(args.memoryDir, `${slug}.md`)
      let latestLocalBody = onDisk.get(slug)?.body
      try { latestLocalBody = readFileSync(targetPath, 'utf8') } catch { /* deleted */ }
      if (latestLocalBody !== undefined && latestLocalBody !== serverEntry.body) {
        preserveConflictCopy(slug, latestLocalBody)
      }
    }

    // Apply authoritative remote entries & tombstones, re-reading disk right before each
    // write/delete so edits made by Claude while the sync request was in flight are never lost.
    let pulled = 0
    for (const entry of allRemoteEntries.values()) {
      if (skippedOversized.has(entry.slug)) {
        // Leave oversized local topic untouched so local edits > 256 KiB are never silently lost.
        conflictSlugs.add(entry.slug)
        continue
      }
      const targetPath = path.join(args.memoryDir, `${entry.slug}.md`)
      const preSyncSnapshot = onDisk.get(entry.slug)
      let liveBody: string | null = null
      try { liveBody = readFileSync(targetPath, 'utf8') } catch { liveBody = null }
      const liveHash = liveBody !== null ? sha256(liveBody) : null
      const changedInFlight = liveBody !== null && (!preSyncSnapshot || liveHash !== preSyncSnapshot.hash)

      if (entry.deletedAt !== null) {
        if (changedInFlight && liveBody !== null) {
          conflictSlugs.add(entry.slug)
          preserveConflictCopy(entry.slug, liveBody)
        }
        try { rmSync(targetPath, { force: true }) } catch { /* ignore */ }
        // Retain tombstone rowVersion so recreating the same slug later sends the
        // right `baseVersion` instead of conflicting with the server's tombstone.
        state.slugs[entry.slug] = {
          rowVersion: entry.rowVersion,
          sha256: '',
          title: entry.title,
          description: entry.description,
          deleted: true,
        }
        onDisk.delete(entry.slug)
        pulled += 1
      } else {
        const remoteHash = sha256(entry.body)
        if (changedInFlight && liveBody !== null && liveHash !== remoteHash) {
          conflictSlugs.add(entry.slug)
          preserveConflictCopy(entry.slug, liveBody)
        }
        if (liveHash !== remoteHash) {
          writeUtf8Atomic(targetPath, entry.body)
          pulled += 1
        }
        onDisk.set(entry.slug, {
          body: entry.body,
          hash: remoteHash,
          title: entry.title,
          description: entry.description,
        })
        state.slugs[entry.slug] = {
          rowVersion: entry.rowVersion,
          sha256: remoteHash,
          title: entry.title,
          description: entry.description,
        }
      }
    }

    // Synthesize unified MEMORY.md cleanly from the merged topic set.
    const allSynthesizedEntries: CloudMemoryEntry[] = []
    for (const [slug, local] of onDisk.entries()) {
      const tracked = state.slugs[slug]
      allSynthesizedEntries.push({
        projectKey: args.projectKey,
        slug,
        title: local.title,
        description: local.description,
        body: local.body,
        rowVersion: tracked?.rowVersion ?? 1,
        syncSeq: cursorSeq,
        sourceMachine: args.sourceMachine,
        updatedAt: Date.now(),
        deletedAt: null,
      })
    }
    const mergedIndex = mergeMemoryIndices(localIndexMd, allSynthesizedEntries, new Set(onDisk.keys()))
    if (mergedIndex !== localIndexMd && (mergedIndex.length > 0 || localIndexMd.length > 0)) {
      writeUtf8Atomic(indexPath, mergedIndex)
    }

    state.serverSeq = Math.max(state.serverSeq, cursorSeq)
    this.writeState(args.memoryDir, state)
    // Stamp canonical `projectKey` inside the memory folder so mirrored remote/Cloud Mac
    // copies (e.g. `~/.radius/remote-claude/memory/<laptop-folder>`) resolve to the exact
    // same `github.com/org/repo` namespace on the guest.
    writeUtf8Atomic(path.join(args.memoryDir, PROJECT_KEY_MARKER_FILENAME), `${args.projectKey}\n`)

    return {
      serverSeq: state.serverSeq,
      pushed: pushedCount,
      pulled,
      conflicts: [...conflictSlugs],
    }
  }
}
