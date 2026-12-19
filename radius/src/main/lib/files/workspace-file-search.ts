import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { lstat, readdir, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import type { BrowserShellListWorkspaceFilesRequest, BrowserShellListWorkspaceFilesResponse } from '@shared/files/contracts'
import {
  prepareFilePickerEntry,
  prepareFilePickerQuery,
  scorePreparedFilePickerEntry,
  type PreparedFilePickerEntry,
  type PreparedFilePickerQuery,
} from '@shared/files/file-picker'

const exec = promisify(execFile)
const MAX_INDEX = 200_000
const SKIP = new Set(['.git', 'node_modules', '.next', '.nuxt', '.turbo', '.cache', '.vercel', 'dist', 'build', 'out', 'coverage', 'vendor'])
const pathCollator = new Intl.Collator()

type Index = { entries: PreparedFilePickerEntry[]; truncated: boolean; source: 'git' | 'scan' }
type RankedCandidate = { path: string; score: number; index: number }

const cache = new Map<string, { expires: number; value: Promise<Index> }>()
const inside = (path: string) => Boolean(path) && !isAbsolute(path) && path !== '..' && !path.startsWith('../')

function hasGitSegment(path: string): boolean {
  let idx = path.indexOf('.git')
  while (idx >= 0) {
    const beforeOk = idx === 0 || path.charCodeAt(idx - 1) === 47
    const afterPos = idx + 4
    const afterOk = afterPos === path.length || path.charCodeAt(afterPos) === 47
    if (beforeOk && afterOk) return true
    idx = path.indexOf('.git', idx + 4)
  }
  return false
}

/** Returns negative when `a` ranks better than `b` (higher score, earlier path, or earlier original index). */
function compareCandidates(a: RankedCandidate, b: RankedCandidate): number {
  return b.score - a.score || pathCollator.compare(a.path, b.path) || a.index - b.index
}

/**
 * Min-heap of the top `k` ranked candidates where `heap[0]` is the worst item
 * currently in the window. Keeps ranking O(N log K) with O(1) rejection for
 * lower-scoring entries instead of O(N log N) sorting with `localeCompare`.
 */
function rankTopCandidates(
  entries: readonly PreparedFilePickerEntry[],
  query: PreparedFilePickerQuery,
  k: number,
): { top: RankedCandidate[]; hasMoreMatches: boolean } {
  const heap: RankedCandidate[] = []
  let hasMoreMatches = false

  const isWorse = (a: RankedCandidate, b: RankedCandidate): boolean => compareCandidates(a, b) > 0

  const siftUp = (index: number) => {
    let i = index
    while (i > 0) {
      const parent = (i - 1) >> 1
      if (!isWorse(heap[i], heap[parent])) break
      const tmp = heap[i]
      heap[i] = heap[parent]
      heap[parent] = tmp
      i = parent
    }
  }

  const siftDown = (index: number) => {
    let i = index
    const len = heap.length
    while (true) {
      const left = (i << 1) + 1
      const right = left + 1
      let worst = i
      if (left < len && isWorse(heap[left], heap[worst])) worst = left
      if (right < len && isWorse(heap[right], heap[worst])) worst = right
      if (worst === i) break
      const tmp = heap[i]
      heap[i] = heap[worst]
      heap[worst] = tmp
      i = worst
    }
  }

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]
    const full = heap.length >= k
    const minScore = full ? heap[0].score : -Infinity
    const score = scorePreparedFilePickerEntry(entry, query, minScore)
    if (score === null) {
      if (full) hasMoreMatches = true
      continue
    }

    if (!full) {
      heap.push({ path: entry.path, score, index: i })
      siftUp(heap.length - 1)
    } else {
      hasMoreMatches = true
      const worst = heap[0]
      if (
        score > worst.score ||
        (score === worst.score && (pathCollator.compare(entry.path, worst.path) || i - worst.index) < 0)
      ) {
        heap[0] = { path: entry.path, score, index: i }
        siftDown(0)
      }
    }
  }

  heap.sort(compareCandidates)
  return { top: heap, hasMoreMatches }
}

function rankAllCandidates(
  entries: readonly PreparedFilePickerEntry[],
  query: PreparedFilePickerQuery,
): RankedCandidate[] {
  const ranked: RankedCandidate[] = []
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]
    const score = scorePreparedFilePickerEntry(entry, query)
    if (score !== null) ranked.push({ path: entry.path, score, index: i })
  }
  ranked.sort(compareCandidates)
  return ranked
}

async function collectOpenableFiles(
  root: string,
  candidates: readonly RankedCandidate[],
  startOffset: number,
  limit: number,
  out: Array<{ path: string; absolutePath: string }>,
): Promise<void> {
  let cursor = startOffset
  while (cursor < candidates.length && out.length < limit) {
    const remaining = limit - out.length
    const batchEnd = Math.min(candidates.length, cursor + Math.min(32, remaining))
    const batch: Array<{ path: string; absolutePath: string } | null> = []
    for (let i = cursor; i < batchEnd; i++) {
      const candidatePath = candidates[i].path
      const absolutePath = resolve(root, candidatePath)
      batch.push(inside(relative(root, absolutePath)) ? { path: candidatePath, absolutePath } : null)
    }
    const stats = await Promise.all(
      batch.map((item) => (item ? lstat(item.absolutePath).catch(() => null) : Promise.resolve(null))),
    )
    for (let i = 0; i < batch.length && out.length < limit; i++) {
      const item = batch[i]
      if (item && stats[i]?.isFile()) out.push(item)
    }
    cursor = batchEnd
  }
}

async function scan(root: string): Promise<Index> {
  const queue = ['']
  const entries: PreparedFilePickerEntry[] = []
  const deadline = Date.now() + 8000
  let head = 0
  let visited = 0
  while (head < queue.length && entries.length < MAX_INDEX) {
    if (Date.now() > deadline || ++visited > MAX_INDEX) return { entries, truncated: true, source: 'scan' }
    const directory = queue[head++]
    let dirEntries
    try {
      dirEntries = await readdir(resolve(root, directory), { withFileTypes: true })
    } catch (error) {
      if (!directory) throw error
      continue
    }
    dirEntries.sort((a, b) => pathCollator.compare(a.name, b.name))
    for (const entry of dirEntries) {
      const path = directory ? `${directory}/${entry.name}` : entry.name
      if (entry.isDirectory() && !SKIP.has(entry.name)) queue.push(path)
      else if (entry.isFile()) entries.push(prepareFilePickerEntry(path))
      if (entries.length >= MAX_INDEX) break
    }
  }
  return { entries, truncated: entries.length >= MAX_INDEX || head < queue.length, source: 'scan' }
}

async function index(root: string): Promise<Index> {
  try {
    await exec('git', ['-C', root, 'rev-parse', '--show-toplevel'], { timeout: 3000 })
  } catch { return scan(root) }
  // A Git failure must not silently search ignored build trees instead.
  const { stdout } = await exec('git', ['-C', root, 'ls-files', '-co', '--exclude-standard', '-z'],
    { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 8000 })
  const seen = new Set<string>()
  const entries: PreparedFilePickerEntry[] = []
  let truncated = false
  let start = 0
  while (start < stdout.length) {
    let end = stdout.indexOf('\0', start)
    if (end < 0) end = stdout.length
    if (end > start) {
      const filePath = stdout.slice(start, end)
      if (inside(filePath) && !hasGitSegment(filePath) && !seen.has(filePath)) {
        seen.add(filePath)
        if (entries.length < MAX_INDEX) {
          entries.push(prepareFilePickerEntry(filePath))
        } else {
          truncated = true
          break
        }
      }
    }
    start = end + 1
  }
  return { entries, truncated, source: 'git' }
}

/** No shell interpolation, repository contents, or symlink traversal during indexing. */
export async function searchWorkspaceFiles(request: BrowserShellListWorkspaceFilesRequest): Promise<BrowserShellListWorkspaceFilesResponse> {
  const root = typeof request.rootPath === 'string' && isAbsolute(request.rootPath) ? resolve(request.rootPath) : ''
  try {
    if (!root || typeof request.query !== 'string' || request.query.length > 4096) throw new Error('An absolute workspace and a valid query are required.')
    if (!(await stat(root)).isDirectory()) throw new Error('Workspace is not a directory.')
    let cached = cache.get(root)
    if (!cached || cached.expires <= Date.now()) {
      const oldest = cache.keys().next().value
      if (cache.size >= 8 && oldest) cache.delete(oldest)
      const value = index(root)
      cached = { expires: Date.now() + 10_000, value }
      cache.set(root, cached)
      void value.catch(() => { if (cache.get(root)?.value === value) cache.delete(root) })
    }
    const listing = await cached.value
    const limit = Math.min(100, Math.max(1, Math.floor(request.maxFiles ?? 50) || 50))
    const query = prepareFilePickerQuery(request.query)
    const windowSize = Math.min(listing.entries.length, limit + Math.max(16, limit))
    const { top, hasMoreMatches } = rankTopCandidates(listing.entries, query, windowSize)

    const files: Array<{ path: string; absolutePath: string }> = []
    // Tracked deletions, symlinks and submodules are not openable file results.
    await collectOpenableFiles(root, top, 0, limit, files)

    // Rare fallback: if more than (windowSize - limit) top candidates were
    // deleted tracked files or symlinks, fall back to the full ranked order
    // past `windowSize` so we still fill up to `limit` identically.
    if (files.length < limit && hasMoreMatches) {
      const allRanked = rankAllCandidates(listing.entries, query)
      await collectOpenableFiles(root, allRanked, top.length, limit, files)
    }

    return { success: true, rootPath: root, files, truncated: listing.truncated, source: listing.source }
  } catch (error) {
    return { success: false, rootPath: root, files: [], error: error instanceof Error ? error.message : String(error) }
  }
}

export function clearWorkspaceFileSearchCache(): void { cache.clear() }
