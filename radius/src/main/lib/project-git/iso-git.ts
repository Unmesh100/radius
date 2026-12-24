/**
 * Thin wrapper around `isomorphic-git` for the read-only operations needed by
 * the diff panel. Object reads go through `git.*` against `node:fs`; worktree
 * changed-path discovery uses native Git porcelain status so large checkouts do
 * not need to hash every file just to find the dirty path set.
 */

import { execFile } from 'node:child_process'
import * as fs from 'node:fs'
import { promises as fsp } from 'node:fs'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
type GitImplementation = typeof import('isomorphic-git')['default']
let gitLoading: Promise<GitImplementation> | null = null
function loadGit(): Promise<GitImplementation> {
  return gitLoading ??= import('isomorphic-git').then(value => value.default).catch(error => {
    gitLoading = null
    throw error
  })
}

export const FALLBACK_DEFAULT_BRANCH_NAMES = ['main', 'master', 'trunk', 'develop'] as const

const BINARY_SNIFF_BYTES = 8 * 1024
const GIT_STATUS_TIMEOUT_MS = 5000
const GIT_STATUS_MAX_BUFFER_BYTES = 16 * 1024 * 1024
// Diff enumeration gets a much larger budget than status polling: a big change
// set legitimately produces a lot of output and can take a while on a cold FS
// cache. Tripping this budget used to silently reroute enumeration onto the
// in-process isomorphic-git walk, which is exactly the slow path we must avoid.
const GIT_DIFF_TIMEOUT_MS = 30_000
const GIT_ENUMERATE_TIMEOUT_MS = 20_000
const GIT_ENUMERATE_MAX_BUFFER_BYTES = 16 * 1024 * 1024
const GIT_ENUMERATE_HUNK_MAX_BUFFER_BYTES = 8 * 1024 * 1024
const GIT_DIFF_MAX_BUFFER_BYTES = 64 * 1024 * 1024
const PROJECT_GIT_TRACE_ENABLED = process.env.INSPECTOR_PROJECT_GIT_TRACE === '1'
const alternateObjectDirsCache = new Map<string, Promise<string[]>>()
const gitDirectoryLayoutCache = new Map<string, Promise<GitDirectoryLayout>>()

interface GitDirectoryLayout {
  /** Worktree-specific git directory containing HEAD, index, and commondir. */
  worktreeGitdir: string
  /** Shared git directory containing refs, packed-refs, objects, and config. */
  commonGitdir: string
}

const gitFs = {
  ...fs,
  promises: {
    ...fsp,
    readFile: readFileWithGitAlternates,
    readdir: readdirWithGitAlternates,
    stat: statWithGitAlternates,
    lstat: lstatWithGitAlternates,
  },
} as typeof fs

function traceProjectGit(event: string, details: Record<string, unknown> = {}) {
  if (!PROJECT_GIT_TRACE_ENABLED) return
  console.info('[project-git:iso-git]', event, details)
}

/**
 * Resolve Git's repository layout without spawning a process.
 *
 * isomorphic-git follows a linked worktree's `.git` pointer to its
 * worktree-specific admin directory, but its ref manager does not follow the
 * admin directory's `commondir` pointer. Keep both paths so HEAD/index reads
 * stay worktree-specific while branch refs resolve from the shared repository.
 * Only these immutable directory paths are cached; ref values remain live.
 */
function getGitDirectoryLayout(dir: string): Promise<GitDirectoryLayout> {
  const root = resolve(dir)
  const cached = gitDirectoryLayoutCache.get(root)
  if (cached) return cached

  const loaded = loadGitDirectoryLayout(root).catch((error) => {
    gitDirectoryLayoutCache.delete(root)
    throw error
  })
  gitDirectoryLayoutCache.set(root, loaded)
  return loaded
}

async function loadGitDirectoryLayout(dir: string): Promise<GitDirectoryLayout> {
  const dotGitPath = join(dir, '.git')
  const dotGitStat = await fsp.stat(dotGitPath)

  let worktreeGitdir: string
  if (dotGitStat.isDirectory()) {
    worktreeGitdir = dotGitPath
  } else if (dotGitStat.isFile()) {
    const pointer = (await fsp.readFile(dotGitPath, 'utf8')).trim()
    const match = /^gitdir:\s*(.+)$/i.exec(pointer)
    if (!match?.[1]) throw new Error(`Invalid gitdir pointer at ${dotGitPath}`)
    worktreeGitdir = resolveGitDirectoryPointer(dirname(dotGitPath), match[1])
  } else {
    throw new Error(`Unsupported .git entry at ${dotGitPath}`)
  }

  let commonGitdir = worktreeGitdir
  try {
    const pointer = (await fsp.readFile(join(worktreeGitdir, 'commondir'), 'utf8')).trim()
    if (pointer) commonGitdir = resolveGitDirectoryPointer(worktreeGitdir, pointer)
  } catch (error) {
    if (!isNotFoundError(error)) throw error
  }

  return { worktreeGitdir, commonGitdir }
}

function resolveGitDirectoryPointer(parent: string, pointer: string): string {
  return isAbsolute(pointer) ? resolve(pointer) : resolve(parent, pointer)
}

async function readFileWithGitAlternates(
  filepath: Parameters<typeof fsp.readFile>[0],
  options?: Parameters<typeof fsp.readFile>[1],
): Promise<Awaited<ReturnType<typeof fsp.readFile>>> {
  try {
    return await fsp.readFile(filepath, options)
  } catch (error) {
    const alternatePath = await findGitAlternateObjectPath(filepath, error)
    if (!alternatePath) throw error
    return await fsp.readFile(alternatePath, options)
  }
}

async function readdirWithGitAlternates(
  filepath: Parameters<typeof fsp.readdir>[0],
  options?: Parameters<typeof fsp.readdir>[1],
): Promise<unknown[]> {
  if (options !== undefined) return await fsp.readdir(filepath, options)

  const entries = await fsp.readdir(filepath)
  const objectDir = parseGitObjectPackDir(filepath)
  if (!objectDir) return entries

  const alternates = await getAlternateObjectDirs(objectDir)
  if (alternates.length === 0) return entries

  const names = new Set(entries)
  for (const alternateObjectDir of alternates) {
    try {
      const alternateEntries = await fsp.readdir(join(alternateObjectDir, 'pack'))
      for (const alternateEntry of alternateEntries) names.add(alternateEntry)
    } catch {
      // Broken alternates should not make the primary object store unreadable.
    }
  }
  return Array.from(names)
}

async function statWithGitAlternates(
  filepath: Parameters<typeof fsp.stat>[0],
  options?: Parameters<typeof fsp.stat>[1],
): Promise<Awaited<ReturnType<typeof fsp.stat>>> {
  try {
    return await fsp.stat(filepath, options)
  } catch (error) {
    const alternatePath = await findGitAlternateObjectPath(filepath, error)
    if (!alternatePath) throw error
    return await fsp.stat(alternatePath, options)
  }
}

async function lstatWithGitAlternates(
  filepath: Parameters<typeof fsp.lstat>[0],
  options?: Parameters<typeof fsp.lstat>[1],
): Promise<Awaited<ReturnType<typeof fsp.lstat>>> {
  try {
    return await fsp.lstat(filepath, options)
  } catch (error) {
    const alternatePath = await findGitAlternateObjectPath(filepath, error)
    if (!alternatePath) throw error
    return await fsp.lstat(alternatePath, options)
  }
}

async function findGitAlternateObjectPath(
  filepath: Parameters<typeof fsp.readFile>[0],
  error: unknown,
): Promise<string | null> {
  if (!isNotFoundError(error) || typeof filepath !== 'string') return null

  const objectPath = parseGitObjectPath(filepath)
  if (!objectPath) return null

  const alternates = await getAlternateObjectDirs(objectPath.objectDir)
  for (const alternateObjectDir of alternates) {
    const alternatePath = join(alternateObjectDir, objectPath.relativePath)
    try {
      await fsp.stat(alternatePath)
      return alternatePath
    } catch {
      // Try the next alternate object directory.
    }
  }

  return null
}

function isNotFoundError(error: unknown): boolean {
  return typeof error === 'object'
    && error !== null
    && 'code' in error
    && (error as { code?: unknown }).code === 'ENOENT'
}

function parseGitObjectPackDir(filepath: Parameters<typeof fsp.readdir>[0]): string | null {
  if (typeof filepath !== 'string') return null
  const normalized = filepath.replace(/\\/g, '/')
  const suffix = '/objects/pack'
  if (!normalized.endsWith(suffix)) return null
  return filepath.slice(0, filepath.length - '/pack'.length)
}

function parseGitObjectPath(filepath: string): { objectDir: string; relativePath: string } | null {
  const normalized = filepath.replace(/\\/g, '/')
  const marker = '/objects/'
  const markerIndex = normalized.lastIndexOf(marker)
  if (markerIndex < 0) return null

  const relativePath = normalized.slice(markerIndex + marker.length)
  if (!isGitObjectRelativePath(relativePath)) return null

  return {
    objectDir: filepath.slice(0, markerIndex + '/objects'.length),
    relativePath,
  }
}

function isGitObjectRelativePath(relativePath: string): boolean {
  return /^[0-9a-f]{2}\/[0-9a-f]{38}$/i.test(relativePath)
    || /^pack\/[^/]+$/i.test(relativePath)
}

function getAlternateObjectDirs(objectDir: string): Promise<string[]> {
  const cached = alternateObjectDirsCache.get(objectDir)
  if (cached) return cached

  const loaded = loadAlternateObjectDirs(objectDir)
  alternateObjectDirsCache.set(objectDir, loaded)
  return loaded
}

async function loadAlternateObjectDirs(objectDir: string): Promise<string[]> {
  const results: string[] = []
  const queue = [objectDir]
  const seen = new Set<string>(queue)

  for (let index = 0; index < queue.length; index += 1) {
    const currentObjectDir = queue[index]
    let contents: string
    try {
      contents = await fsp.readFile(join(currentObjectDir, 'info', 'alternates'), 'utf8')
    } catch {
      continue
    }

    for (const line of contents.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#')) continue

      const alternateObjectDir = isAbsolute(trimmed)
        ? trimmed
        : resolve(currentObjectDir, trimmed)

      if (seen.has(alternateObjectDir)) continue
      seen.add(alternateObjectDir)
      results.push(alternateObjectDir)
      queue.push(alternateObjectDir)
    }
  }

  return results
}

/**
 * OS-level metadata files that are never useful in a code diff. We skip them
 * regardless of `.gitignore` so freshly-cloned projects without an
 * `.gitignore` entry don't show macOS Finder / Windows Explorer noise. The
 * project's `.gitignore` still wins for any other path.
 */
const OS_NOISE_BASENAMES = new Set<string>([
  '.DS_Store',
  '._.DS_Store',
  '.AppleDouble',
  '.LSOverride',
  '.Spotlight-V100',
  '.Trashes',
  '.fseventsd',
  '.TemporaryItems',
  'Thumbs.db',
  'ehthumbs.db',
  'ehthumbs_vista.db',
  'desktop.ini',
])

/**
 * Cheap fallback to the gitignore check for files that are basically never
 * intentional. Matches by basename anywhere in the tree.
 */
export function isOsNoisePath(filepath: string): boolean {
  const slash = filepath.lastIndexOf('/')
  const basename = slash >= 0 ? filepath.slice(slash + 1) : filepath
  if (OS_NOISE_BASENAMES.has(basename)) return true
  // macOS resource-fork sidecars: `._<anything>`.
  if (basename.startsWith('._')) return true
  return false
}

export type BranchDiffStatus = 'added' | 'modified' | 'deleted'

/** Exact `-U3` patch shape measured from hunk headers at enumerate time. */
export interface PatchHunkStats {
  /** UTF-8 byte length of this file's single-file unified patch section. */
  patchBytes: number
  /** Number of `@@` hunks in the unified=3 patch. */
  hunkCount: number
  /** Unified-view line rows: additions + deletions + patch context lines. */
  lineRowCount: number
  /**
   * Collapsed-gap separators the diff renderer will draw: one per gap of
   * hidden unchanged lines (every between-hunk gap, plus the leading gap
   * unless the first hunk starts at the top of the file).
   */
  separatorCount: number
}

export interface BranchDiffWalkEntry {
  /** Path relative to the git root, forward-slash separated. */
  path: string
  status: BranchDiffStatus
  additions: number
  deletions: number
  hasLineStats: boolean
  /** Blob oid on the left side. `null` for added (didn't exist on the left). */
  baseBlobOid: string | null
  /** Blob oid on the right side. `null` for deleted (doesn't exist on the right). */
  currentBlobOid: string | null
  /** True when either side appears to be binary (NULL byte sniff). */
  isBinary: boolean
  /** Best-effort changed byte count when known during summary enumeration. */
  changedBytes?: number | null
  /** Best-effort longest changed line byte count when known during summary enumeration. */
  maxChangedLineBytes?: number | null
  /** True when summary metadata proves the diff body should not render. */
  tooLarge?: boolean
  /** Why summary metadata says the body should not render. */
  renderBlockReason?: 'directory' | 'hard-file-limit'
  /** Exact patch shape from enumerate-time hunk headers, when available. */
  patchHunkStats?: PatchHunkStats | null
}

export type DiffWalkerSource =
  | { kind: 'tree'; ref: string }
  | { kind: 'stage' }
  | { kind: 'workdir' }

export interface NativeDiffEnumerateOptions {
  includeHunkStats?: boolean
  pathFilter?: Set<string> | null
}

interface TreeEntry {
  path: string
  oid: string
  type: string
}

export interface ResolvedBaseCommit {
  /** Resolved short branch name we compared against (e.g. `main`). */
  baseBranch: string | null
  /** Currently checked-out branch name, or `null` if detached. */
  currentBranch: string | null
  /**
   * The commit we should diff against. This is the merge-base of HEAD and the
   * resolved base ref; falls back to the base ref's commit oid when HEAD has
   * no common ancestor (e.g. unrelated histories), and to HEAD when no base
   * branch can be determined at all.
   */
  baseCommitOid: string | null
}

export interface ResolvedHeadCommit {
  /** Currently checked-out branch name, or `null` if detached. */
  currentBranch: string | null
  /** Resolved `HEAD` commit oid, or `null` if the repository has no HEAD. */
  headCommitOid: string | null
}

/**
 * Detect a git repository at `dir`. Returns the absolute path to the worktree
 * root, or `null` if `dir` is not inside a git repo.
 *
 * isomorphic-git's `findRoot` walks parent directories looking for `.git`.
 */
export async function findGitRoot(dir: string): Promise<string | null> {
  const git = await loadGit()
  try {
    return await git.findRoot({ fs: gitFs, filepath: dir })
  } catch {
    return null
  }
}

/**
 * Resolve the comparison base commit oid.
 *
 * Mirrors the behavior of [project-git.ts]'s `resolveBranchDiffCompareRef`:
 * - Prefer `origin/HEAD` for the default branch.
 * - Fall back to one of `main` / `master` / `trunk` / `develop` if present.
 * - Compute merge-base between HEAD and the resolved base ref.
 */
export async function resolveBaseCommit(
  dir: string,
  requestedBaseBranch?: string | null,
): Promise<ResolvedBaseCommit> {
  const requestedBase = requestedBaseBranch?.trim() || null
  const { currentBranch, headCommitOid: headOid } = await resolveHeadCommit(dir)
  const baseBranch = requestedBase || (await detectDefaultBranch(dir))

  if (!headOid) {
    return { baseBranch, currentBranch, baseCommitOid: null }
  }

  if (!baseBranch || baseBranch === currentBranch) {
    // Comparing against HEAD itself yields an empty diff; mirror the existing
    // behavior of treating "no base branch" as "diff against HEAD".
    return { baseBranch, currentBranch, baseCommitOid: headOid }
  }

  const baseOid = await resolveBranchOid(dir, baseBranch)
  if (!baseOid) {
    if (requestedBase) {
      throw new Error(`Could not resolve comparison branch "${requestedBase}".`)
    }
    return { baseBranch, currentBranch, baseCommitOid: headOid }
  }

  try {
    const mergeBase = await findMergeBaseOid(dir, headOid, baseOid)
    return { baseBranch, currentBranch, baseCommitOid: mergeBase ?? baseOid }
  } catch {
    return { baseBranch, currentBranch, baseCommitOid: baseOid }
  }
}

/**
 * Merge-base of two commits, or `null` when they share no common ancestor.
 *
 * Native `git merge-base` first: isomorphic-git's `findMergeBase` walks commit
 * history in-process and parses pack indexes in JS, which can block the main
 * process for seconds on large repositories. isomorphic-git remains only as
 * the fallback for machines without a `git` binary.
 */
async function findMergeBaseOid(
  dir: string,
  headOid: string,
  baseOid: string,
): Promise<string | null> {
  try {
    const stdout = await readGitOutput(dir, ['merge-base', headOid, baseOid], GIT_DIFF_OUTPUT_OPTIONS)
    return stdout.trim() || null
  } catch (error) {
    // Exit code 1 with no output means "no common ancestor", not a failure.
    if (isExecExitCode(error, 1)) return null
    if (!isGitUnavailableError(error)) throw error
    const git = await loadGit()
    const mergeBases = await git.findMergeBase({ fs: gitFs, dir, oids: [headOid, baseOid] })
    return mergeBases[0] ?? null
  }
}

function isExecExitCode(error: unknown, exitCode: number): boolean {
  return typeof error === 'object'
    && error !== null
    && 'code' in error
    && (error as { code?: unknown }).code === exitCode
}

export async function resolveHeadCommit(dir: string): Promise<ResolvedHeadCommit> {
  const git = await loadGit()
  let headValue: string
  let commonGitdir: string
  try {
    const layout = await getGitDirectoryLayout(dir)
    commonGitdir = layout.commonGitdir
    headValue = (await fsp.readFile(join(layout.worktreeGitdir, 'HEAD'), 'utf8')).trim()
  } catch {
    return { currentBranch: null, headCommitOid: null }
  }

  const symbolicMatch = /^ref:\s*(.+)$/.exec(headValue)
  const symbolicRef = symbolicMatch?.[1]?.trim() || null
  const currentBranch = symbolicRef?.startsWith('refs/heads/')
    ? symbolicRef.slice('refs/heads/'.length)
    : null

  try {
    return {
      currentBranch,
      headCommitOid: await git.resolveRef({
        fs: gitFs,
        gitdir: commonGitdir,
        ref: symbolicRef ?? headValue,
      }),
    }
  } catch {
    return { currentBranch, headCommitOid: null }
  }
}

async function detectDefaultBranch(dir: string): Promise<string | null> {
  const git = await loadGit()
  const { commonGitdir } = await getGitDirectoryLayout(dir)
  try {
    const remoteHead = await git.resolveRef({
      fs: gitFs,
      gitdir: commonGitdir,
      ref: 'refs/remotes/origin/HEAD',
      depth: 2,
    })
    if (remoteHead) {
      const stripped = remoteHead.replace(/^refs\/remotes\/[^/]+\//, '')
      if (stripped) return stripped
    }
  } catch {
    // No origin/HEAD; fall through to local-branch fallbacks.
  }

  let localBranches: string[]
  try {
    localBranches = await git.listBranches({ fs: gitFs, gitdir: commonGitdir })
  } catch {
    return null
  }

  for (const candidate of FALLBACK_DEFAULT_BRANCH_NAMES) {
    if (localBranches.includes(candidate)) return candidate
  }
  return localBranches[0] ?? null
}

async function resolveBranchOid(dir: string, branch: string): Promise<string | null> {
  const git = await loadGit()
  const { commonGitdir } = await getGitDirectoryLayout(dir)
  // Prefer the remote-tracking branch when available (matches the CLI version
  // that resolves `origin/<branch>` first).
  const candidates = branch.includes('/') ? [branch] : [`refs/remotes/origin/${branch}`, branch]
  for (const candidate of candidates) {
    try {
      return await git.resolveRef({ fs: gitFs, gitdir: commonGitdir, ref: candidate })
    } catch {
      // Try the next candidate.
    }
  }
  return null
}

/**
 * Walk the base tree and the working directory, emitting one entry per
 * changed file. Skips ignored files and directories whose contents match the
 * base tree exactly.
 *
 * Renames are intentionally not detected in this version; renamed files
 * appear as a (deleted, added) pair. See plan for follow-up.
 */
export async function enumerateBranchDiffWalk(
  dir: string,
  baseCommitOid: string | null,
  scopePrefix: string | null = null,
): Promise<BranchDiffWalkEntry[]> {
  if (!baseCommitOid) return []

  return enumerateDiffWalk({
    dir,
    left: { kind: 'tree', ref: baseCommitOid },
    right: { kind: 'workdir' },
    scopePrefix,
  })
}

export async function enumerateDiffWalk({
  dir,
  left,
  right,
  scopePrefix = null,
  pathFilter = null,
  includeHunkStats = false,
}: {
  dir: string
  left: DiffWalkerSource
  right: DiffWalkerSource
  scopePrefix?: string | null
  pathFilter?: Set<string> | null
  includeHunkStats?: boolean
}): Promise<BranchDiffWalkEntry[]> {
  if (left.kind === 'tree' && right.kind === 'tree') {
    try {
      return await enumerateRawGitDiff({
        dir,
        leftRef: left.ref,
        rightRef: right.ref,
        scopePrefix,
        pathFilter,
        includeHunkStats,
      })
    } catch {
      return enumerateTreePairDiff({
        dir,
        leftRef: left.ref,
        rightRef: right.ref,
        scopePrefix,
        pathFilter,
      })
    }
  }

  const git = await loadGit()
  const trees = [toWalkerSource(git, left), toWalkerSource(git, right)]
  const startedAt = performance.now()
  let visitCount = 0
  let emittedCount = 0
  let nestedGitPathCount = 0

  traceProjectGit('walk:start', {
    dir,
    leftKind: left.kind,
    rightKind: right.kind,
    scopePrefix,
    pathFilterSize: pathFilter?.size ?? 0,
  })

  const results = await git.walk({
    fs: gitFs,
    dir,
    trees,
    map: async (filepath, entries) => {
      visitCount += 1
      if (filepath.includes('/.git/') || filepath.endsWith('/.git')) {
        nestedGitPathCount += 1
        if (nestedGitPathCount <= 20) {
          traceProjectGit('walk:nested-git-path', {
            filepath,
            visitCount,
            nestedGitPathCount,
            elapsedMs: Math.round(performance.now() - startedAt),
          })
        }
      }
      if (visitCount % 10000 === 0) {
        traceProjectGit('walk:progress', {
          visitCount,
          emittedCount,
          nestedGitPathCount,
          filepath,
          elapsedMs: Math.round(performance.now() - startedAt),
        })
      }
      if (filepath === '.') return undefined
      if (!shouldVisitScopedPath(filepath, scopePrefix)) return null
      if (!shouldVisitFilteredPath(filepath, pathFilter)) return null
      // Never descend into `.git` itself; the walker visits the working tree
      // verbatim and would otherwise emit every internal git file as "added".
      if (isGitInternalPath(filepath)) return null
      // OS-level metadata files (e.g. `.DS_Store`, `Thumbs.db`) are never
      // useful in a code diff. Skip them up front so projects missing those
      // patterns from `.gitignore` don't surface macOS / Windows noise.
      if (isOsNoisePath(filepath)) return null
      if (!entries) return undefined

      const [baseEntry, workEntry] = entries
      if (canCompareEntryOidsWithoutContent(left, right)) {
        const baseOid = await getEntryOid(baseEntry)
        const workOid = await getEntryOid(workEntry)
        if (baseOid && workOid && baseOid === workOid) {
          return null
        }
      }

      const baseType = baseEntry ? await baseEntry.type() : undefined
      const workType = workEntry ? await workEntry.type() : undefined

      // Recurse into directories present in either tree, but never emit a
      // diff entry for the directory itself.
      if (baseType === 'tree' || workType === 'tree') {
        if (right.kind === 'workdir' && workType === 'tree' && baseType !== 'tree') {
          // A directory only in the working tree may be ignored entirely.
          const ignored = await safeIsIgnored(dir, filepath)
          if (ignored) return null
        }
        return undefined
      }

      // Skip working-tree files inside ignored paths.
      if (right.kind === 'workdir' && workEntry && !baseEntry) {
        const ignored = await safeIsIgnored(dir, filepath)
        if (ignored) return undefined
      }

      const leftBlob = await getBlobInfo(dir, filepath, baseEntry, left, baseType)
      const rightBlob = await getBlobInfo(dir, filepath, workEntry, right, workType)
      const baseBlobOid = leftBlob.oid
      const currentBlobOid = rightBlob.oid

      if (baseBlobOid && currentBlobOid && baseBlobOid === currentBlobOid) {
        return undefined
      }

      let status: BranchDiffStatus
      if (baseBlobOid && !currentBlobOid) status = 'deleted'
      else if (!baseBlobOid && currentBlobOid) status = 'added'
      else status = 'modified'

      const isBinary = await detectBinaryForEntry({
        dir,
        filepath,
        baseBlobOid,
        currentBlobOid,
        workContent: leftBlob.workContent ?? rightBlob.workContent,
        hasWorkdirSide: left.kind === 'workdir' || right.kind === 'workdir',
      })

      const entry: BranchDiffWalkEntry = {
        path: filepath,
        status,
        additions: 0,
        deletions: 0,
        hasLineStats: false,
        baseBlobOid,
        currentBlobOid,
        isBinary,
      }
      emittedCount += 1
      return entry
    },
  })

  const filtered = (results as Array<BranchDiffWalkEntry | undefined>).filter(
    (entry): entry is BranchDiffWalkEntry => Boolean(entry),
  )
  traceProjectGit('walk:success', {
    visitCount,
    emittedCount: filtered.length,
    nestedGitPathCount,
    elapsedMs: Math.round(performance.now() - startedAt),
  })
  return filtered
}

export function enumerateNativeStagedDiff(
  dir: string,
  scopePrefix: string | null = null,
  options: NativeDiffEnumerateOptions = {},
): Promise<BranchDiffWalkEntry[]> {
  return enumerateGitDiffCommand({
    dir,
    scopePrefix,
    ...options,
    rawPrefixArgs: ['diff', '--cached'],
    numstatPrefixArgs: ['diff', '--cached'],
    includeUntracked: false,
    traceName: 'native-staged-diff',
  })
}

export function enumerateNativeUnstagedDiff(
  dir: string,
  scopePrefix: string | null = null,
  options: NativeDiffEnumerateOptions = {},
): Promise<BranchDiffWalkEntry[]> {
  return enumerateGitDiffCommand({
    dir,
    scopePrefix,
    ...options,
    rawPrefixArgs: ['diff'],
    numstatPrefixArgs: ['diff'],
    includeUntracked: true,
    traceName: 'native-unstaged-diff',
  })
}

export function enumerateNativeWorkdirDiffAgainstRef(
  dir: string,
  ref: string,
  scopePrefix: string | null = null,
  options: NativeDiffEnumerateOptions = {},
): Promise<BranchDiffWalkEntry[]> {
  return enumerateGitDiffCommand({
    dir,
    scopePrefix,
    ...options,
    rawPrefixArgs: ['diff', ref],
    numstatPrefixArgs: ['diff', ref],
    includeUntracked: true,
    traceName: 'native-workdir-diff',
  })
}

function toWalkerSource(git: GitImplementation, source: DiffWalkerSource) {
  if (source.kind === 'tree') return git.TREE({ ref: source.ref })
  if (source.kind === 'stage') return git.STAGE()
  return git.WORKDIR()
}

function makeGitPathArgs(scopePrefix: string | null, pathFilter: Set<string> | null): string[] {
  if (pathFilter && pathFilter.size > 0) return ['--', ...Array.from(pathFilter)]
  return ['--', ...(scopePrefix ? [scopePrefix] : [])]
}

async function enumerateRawGitDiff({
  dir,
  leftRef,
  rightRef,
  scopePrefix = null,
  pathFilter = null,
  includeHunkStats = false,
}: {
  dir: string
  leftRef: string
  rightRef: string
  scopePrefix?: string | null
  pathFilter?: Set<string> | null
  includeHunkStats?: boolean
}): Promise<BranchDiffWalkEntry[]> {
  const startedAt = performance.now()
  traceProjectGit('raw-diff:start', {
    dir,
    scopePrefix,
    pathFilterSize: pathFilter?.size ?? 0,
  })

  const pathArgs = makeGitPathArgs(scopePrefix, pathFilter)
  const [rawDiff, numstat, patchText] = await Promise.all([
    readGitOutput(dir, [
      'diff',
      '--raw',
      '-z',
      '--no-renames',
      '--abbrev=40',
      leftRef,
      rightRef,
      ...pathArgs,
    ], GIT_ENUMERATE_OUTPUT_OPTIONS),
    readGitOutput(dir, [
      'diff',
      '--numstat',
      '-z',
      '--no-renames',
      leftRef,
      rightRef,
      ...pathArgs,
    ], GIT_ENUMERATE_OUTPUT_OPTIONS),
    includeHunkStats
      ? readEnumeratePatchText(dir, ['diff', leftRef, rightRef], scopePrefix, pathFilter)
      : Promise.resolve(''),
  ])
  const statsByPath = parseNumstatStats(numstat)
  const entries = parseRawGitDiffEntries(
    rawDiff,
    statsByPath,
    scopePrefix,
    pathFilter,
    parsePatchHunkStats(patchText, statsByPath),
  )

  traceProjectGit('raw-diff:success', {
    emittedCount: entries.length,
    elapsedMs: Math.round(performance.now() - startedAt),
  })
  return entries
}

async function enumerateGitDiffCommand({
  dir,
  scopePrefix,
  pathFilter = null,
  includeHunkStats = false,
  rawPrefixArgs,
  numstatPrefixArgs,
  includeUntracked,
  traceName,
}: {
  dir: string
  scopePrefix: string | null
  pathFilter?: Set<string> | null
  includeHunkStats?: boolean
  rawPrefixArgs: string[]
  numstatPrefixArgs: string[]
  includeUntracked: boolean
  traceName: string
}): Promise<BranchDiffWalkEntry[]> {
  const startedAt = performance.now()
  traceProjectGit(`${traceName}:start`, {
    dir,
    scopePrefix,
    includeUntracked,
    includeHunkStats,
    pathFilterSize: pathFilter?.size ?? 0,
  })

  const pathArgs = makeGitPathArgs(scopePrefix, pathFilter)
  const [rawDiff, numstat, porcelainStatus, patchText] = await Promise.all([
    readGitOutput(dir, [
      ...rawPrefixArgs,
      '--raw',
      '-z',
      '--no-renames',
      '--abbrev=40',
      ...pathArgs,
    ], GIT_ENUMERATE_OUTPUT_OPTIONS),
    readGitOutput(dir, [
      ...numstatPrefixArgs,
      '--numstat',
      '-z',
      '--no-renames',
      ...pathArgs,
    ], GIT_ENUMERATE_OUTPUT_OPTIONS),
    includeUntracked ? readPorcelainStatus(dir, GIT_ENUMERATE_OUTPUT_OPTIONS, pathArgs.slice(1)) : Promise.resolve(''),
    includeHunkStats
      ? readEnumeratePatchText(dir, numstatPrefixArgs, scopePrefix, pathFilter)
      : Promise.resolve(''),
  ])

  const statsByPath = parseNumstatStats(numstat)
  const entries = parseRawGitDiffEntries(
    rawDiff,
    statsByPath,
    scopePrefix,
    pathFilter,
    parsePatchHunkStats(patchText, statsByPath),
  )

  if (includeUntracked) {
    const seenPaths = new Set(entries.map(entry => entry.path))
    for (const untrackedEntry of parseUntrackedPorcelainEntries(porcelainStatus, scopePrefix, pathFilter)) {
      if (seenPaths.has(untrackedEntry.path)) continue
      entries.push(untrackedEntry)
      seenPaths.add(untrackedEntry.path)
    }
  }

  traceProjectGit(`${traceName}:success`, {
    emittedCount: entries.length,
    elapsedMs: Math.round(performance.now() - startedAt),
  })
  return entries
}

function parseRawGitDiffEntries(
  rawDiff: string,
  statsByPath: Map<string, DiffLineStats>,
  scopePrefix: string | null,
  pathFilter: Set<string> | null,
  hunkStatsByPath: Map<string, PatchHunkStats> = new Map(),
): BranchDiffWalkEntry[] {
  const entries: BranchDiffWalkEntry[] = []
  const records = rawDiff.split('\0')

  for (let index = 0; index < records.length; index += 2) {
    const header = records[index]
    const filepath = records[index + 1]
    if (!header || !filepath) continue
    if (!shouldIncludeDiffPath(filepath, scopePrefix, pathFilter)) continue

    const [oldMode, newMode, oldOid, newOid, rawStatus] = header.slice(1).split(' ')
    const statusCode = rawStatus?.[0]
    if (!oldMode || !newMode || !oldOid || !newOid || !statusCode) continue
    const stats = statsByPath.get(filepath)

    entries.push({
      path: filepath,
      status: statusCode === 'A'
        ? 'added'
        : statusCode === 'D'
          ? 'deleted'
          : 'modified',
      additions: stats?.additions ?? 0,
      deletions: stats?.deletions ?? 0,
      hasLineStats: Boolean(stats && !stats.isBinary),
      baseBlobOid: isNullGitOid(oldOid) ? null : oldOid,
      currentBlobOid: isNullGitOid(newOid) ? null : newOid,
      isBinary: stats?.isBinary ?? false,
      patchHunkStats: hunkStatsByPath.get(filepath) ?? null,
    })
  }

  return entries
}

/**
 * Patch text for enumerate-time hunk-header scanning. Best-effort: a failure
 * (timeout, output cap on an enormous diff) only costs the optional
 * patchHunkStats field, never the enumerate itself.
 */
function readEnumeratePatchText(
  dir: string,
  diffPrefixArgs: string[],
  scopePrefix: string | null,
  pathFilter: Set<string> | null = null,
): Promise<string> {
  return readGitOutput(dir, [
    '-c',
    'core.quotepath=false',
    ...diffPrefixArgs,
    '--unified=3',
    '--no-color',
    '--no-renames',
    ...makeGitPathArgs(scopePrefix, pathFilter),
  ], GIT_ENUMERATE_HUNK_OUTPUT_OPTIONS).catch(() => '')
}

const HUNK_HEADER_LINE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/

/**
 * Measures the exact rendered shape of each file's unified=3 patch from its
 * hunk headers. In `@@ -a,b +c,d @@`, `b` counts deletions + context lines,
 * so `numstat additions + Σb` is exactly the unified-view line row count.
 */
function parsePatchHunkStats(
  patchOutput: string,
  statsByPath: Map<string, DiffLineStats>,
): Map<string, PatchHunkStats> {
  const hunkStatsByPath = new Map<string, PatchHunkStats>()
  if (!patchOutput) return hunkStatsByPath

  for (const section of splitGitDiffSections(patchOutput)) {
    const path = extractDiffSectionPath(section)
    if (!path || hunkStatsByPath.has(path)) continue
    const stats = statsByPath.get(path)
    if (!stats || stats.isBinary) continue

    let hunkCount = 0
    let oldLineTotal = 0
    let firstHunkNewStart = 0
    for (const line of section.split('\n')) {
      const hunkHeader = line.match(HUNK_HEADER_LINE)
      if (!hunkHeader) continue
      hunkCount += 1
      oldLineTotal += hunkHeader[2] !== undefined ? Number.parseInt(hunkHeader[2], 10) : 1
      if (hunkCount === 1) firstHunkNewStart = Number.parseInt(hunkHeader[3], 10)
    }
    if (hunkCount === 0) continue

    hunkStatsByPath.set(path, {
      patchBytes: Buffer.byteLength(section, 'utf8'),
      hunkCount,
      lineRowCount: stats.additions + oldLineTotal,
      // Hidden-gap separators: every between-hunk gap (unified=3 hunks merge
      // when closer than that), plus the leading gap unless the first hunk
      // starts at the top of the file.
      separatorCount: hunkCount - (firstHunkNewStart <= 1 ? 1 : 0),
    })
  }
  return hunkStatsByPath
}

function extractDiffSectionPath(section: string): string | null {
  // Only scan the section header (everything before the first hunk); hunk
  // body lines starting with `+++`/`---` must not be misread as headers.
  const firstHunkIndex = section.indexOf('\n@@')
  const header = firstHunkIndex === -1 ? section : section.slice(0, firstHunkIndex)
  let deletedFilePath: string | null = null
  for (const line of header.split('\n')) {
    if (line.startsWith('+++ b/')) return line.slice('+++ b/'.length).replace(/\t.*$/, '')
    if (line.startsWith('--- a/')) deletedFilePath = line.slice('--- a/'.length).replace(/\t.*$/, '')
  }
  // Deleted files have `+++ /dev/null`; fall back to the left-side path.
  return deletedFilePath
}

interface DiffLineStats {
  additions: number
  deletions: number
  isBinary: boolean
}

function parseNumstatStats(numstat: string): Map<string, DiffLineStats> {
  const statsByPath = new Map<string, DiffLineStats>()
  for (const record of numstat.split('\0')) {
    if (!record) continue
    const firstTab = record.indexOf('\t')
    const secondTab = firstTab < 0 ? -1 : record.indexOf('\t', firstTab + 1)
    if (firstTab < 0 || secondTab < 0) continue

    const added = record.slice(0, firstTab)
    const deleted = record.slice(firstTab + 1, secondTab)
    const filepath = record.slice(secondTab + 1)
    if (!filepath) continue

    const isBinary = added === '-' && deleted === '-'
    statsByPath.set(filepath, {
      additions: isBinary ? 0 : Number.parseInt(added, 10) || 0,
      deletions: isBinary ? 0 : Number.parseInt(deleted, 10) || 0,
      isBinary,
    })
  }
  return statsByPath
}

function parseUntrackedPorcelainEntries(
  porcelainStatus: string,
  scopePrefix: string | null,
  pathFilter: Set<string> | null,
): BranchDiffWalkEntry[] {
  const entries: BranchDiffWalkEntry[] = []
  const records = porcelainStatus.split('\0').filter(Boolean)

  for (let index = 0; index < records.length; index += 1) {
    const record = records[index]
    const code = record.slice(0, 2)
    const filepath = record.slice(3)

    if (code.includes('R') || code.includes('C')) {
      index += 1
    }

    if (code !== '??') continue
    if (!shouldIncludeDiffPath(filepath, scopePrefix, pathFilter)) continue
    entries.push({
      path: filepath,
      status: 'added',
      additions: 0,
      deletions: 0,
      hasLineStats: false,
      baseBlobOid: null,
      currentBlobOid: null,
      isBinary: false,
    })
  }

  return entries
}

function isNullGitOid(oid: string): boolean {
  return /^0+$/.test(oid)
}

function shouldIncludeDiffPath(
  filepath: string,
  scopePrefix: string | null,
  pathFilter: Set<string> | null,
): boolean {
  if (!shouldVisitScopedPath(filepath, scopePrefix)) return false
  if (!shouldVisitFilteredPath(filepath, pathFilter)) return false
  if (isGitInternalPath(filepath) || isOsNoisePath(filepath)) return false
  return true
}

async function enumerateTreePairDiff({
  dir,
  leftRef,
  rightRef,
  scopePrefix = null,
  pathFilter = null,
}: {
  dir: string
  leftRef: string
  rightRef: string
  scopePrefix?: string | null
  pathFilter?: Set<string> | null
}): Promise<BranchDiffWalkEntry[]> {
  const startedAt = performance.now()
  const entries: BranchDiffWalkEntry[] = []
  let visitCount = 0

  traceProjectGit('tree-pair:start', {
    dir,
    scopePrefix,
    pathFilterSize: pathFilter?.size ?? 0,
  })

  await walkTreePair({
    dir,
    filepath: '',
    leftTreeOid: await resolveTreeOidForRef(dir, leftRef),
    rightTreeOid: await resolveTreeOidForRef(dir, rightRef),
    scopePrefix,
    pathFilter,
    entries,
    getVisitCount: () => visitCount,
    bumpVisitCount: () => {
      visitCount += 1
    },
  })

  traceProjectGit('tree-pair:success', {
    visitCount,
    emittedCount: entries.length,
    elapsedMs: Math.round(performance.now() - startedAt),
  })
  return entries
}

async function walkTreePair({
  dir,
  filepath,
  leftTreeOid,
  rightTreeOid,
  scopePrefix,
  pathFilter,
  entries,
  getVisitCount,
  bumpVisitCount,
}: {
  dir: string
  filepath: string
  leftTreeOid: string | null
  rightTreeOid: string | null
  scopePrefix: string | null
  pathFilter: Set<string> | null
  entries: BranchDiffWalkEntry[]
  getVisitCount: () => number
  bumpVisitCount: () => void
}): Promise<void> {
  bumpVisitCount()
  if (leftTreeOid && rightTreeOid && leftTreeOid === rightTreeOid) return
  if (filepath && !shouldVisitScopedPath(filepath, scopePrefix)) return
  if (filepath && !shouldVisitFilteredPath(filepath, pathFilter)) return
  if (filepath && (isGitInternalPath(filepath) || isOsNoisePath(filepath))) return

  const leftEntries = await readTreeEntryMap(dir, leftTreeOid)
  const rightEntries = await readTreeEntryMap(dir, rightTreeOid)
  const names = Array.from(new Set([...leftEntries.keys(), ...rightEntries.keys()])).sort()

  for (const name of names) {
    const childPath = filepath ? `${filepath}/${name}` : name
    if (!shouldVisitScopedPath(childPath, scopePrefix)) continue
    if (!shouldVisitFilteredPath(childPath, pathFilter)) continue
    if (isGitInternalPath(childPath) || isOsNoisePath(childPath)) continue

    const leftEntry = leftEntries.get(name) ?? null
    const rightEntry = rightEntries.get(name) ?? null
    if (leftEntry && rightEntry && leftEntry.oid === rightEntry.oid) continue

    const hasLeftTree = leftEntry?.type === 'tree'
    const hasRightTree = rightEntry?.type === 'tree'
    if (hasLeftTree || hasRightTree) {
      if (leftEntry && leftEntry.type === 'blob') {
        entries.push(await makeTreePairEntry(dir, childPath, leftEntry.oid, null))
      }
      await walkTreePair({
        dir,
        filepath: childPath,
        leftTreeOid: hasLeftTree && leftEntry ? leftEntry.oid : null,
        rightTreeOid: hasRightTree && rightEntry ? rightEntry.oid : null,
        scopePrefix,
        pathFilter,
        entries,
        getVisitCount,
        bumpVisitCount,
      })
      if (rightEntry && rightEntry.type === 'blob') {
        entries.push(await makeTreePairEntry(dir, childPath, null, rightEntry.oid))
      }
      continue
    }

    const baseBlobOid = leftEntry?.type === 'blob' ? leftEntry.oid : null
    const currentBlobOid = rightEntry?.type === 'blob' ? rightEntry.oid : null
    if (baseBlobOid || currentBlobOid) {
      entries.push(await makeTreePairEntry(dir, childPath, baseBlobOid, currentBlobOid))
    }
  }

  if (getVisitCount() % 10000 === 0) {
    traceProjectGit('tree-pair:progress', {
      visitCount: getVisitCount(),
      emittedCount: entries.length,
      filepath,
    })
  }
}

async function makeTreePairEntry(
  dir: string,
  filepath: string,
  baseBlobOid: string | null,
  currentBlobOid: string | null,
): Promise<BranchDiffWalkEntry> {
  const isBinary = await detectBinaryForEntry({
    dir,
    filepath,
    baseBlobOid,
    currentBlobOid,
    workContent: undefined,
    hasWorkdirSide: false,
  })

  return {
    path: filepath,
    status: baseBlobOid && !currentBlobOid
      ? 'deleted'
      : !baseBlobOid && currentBlobOid
        ? 'added'
        : 'modified',
    additions: 0,
    deletions: 0,
    hasLineStats: false,
    baseBlobOid,
    currentBlobOid,
    isBinary,
  }
}

async function resolveTreeOidForRef(dir: string, ref: string): Promise<string> {
  const git = await loadGit()
  try {
    const { commit } = await git.readCommit({ fs: gitFs, dir, oid: ref })
    return commit.tree
  } catch {
    return ref
  }
}

async function readTreeEntryMap(dir: string, treeOid: string | null): Promise<Map<string, TreeEntry>> {
  const entries = new Map<string, TreeEntry>()
  if (!treeOid) return entries
  const git = await loadGit()

  const { tree } = await git.readTree({ fs: gitFs, dir, oid: treeOid })
  for (const entry of tree as TreeEntry[]) {
    entries.set(entry.path, entry)
  }
  return entries
}

function canCompareEntryOidsWithoutContent(
  left: DiffWalkerSource,
  right: DiffWalkerSource,
): boolean {
  // TREE and STAGE walker oids are metadata lookups. WORKDIR oids may hash file
  // contents, so do not use this skip for working-tree comparisons.
  return left.kind !== 'workdir' && right.kind !== 'workdir'
}

async function getEntryOid(entry: unknown): Promise<string | null> {
  if (!entry || typeof entry !== 'object') return null
  const maybeEntry = entry as { oid?: () => Promise<string | undefined> }
  if (typeof maybeEntry.oid !== 'function') return null

  try {
    return (await maybeEntry.oid()) ?? null
  } catch {
    return null
  }
}

async function getBlobInfo(
  dir: string,
  filepath: string,
  entry: unknown,
  source: DiffWalkerSource,
  type: string | undefined,
): Promise<{ oid: string | null; workContent?: Uint8Array }> {
  if (type !== 'blob' || !entry || typeof entry !== 'object') {
    return { oid: null }
  }

  const blobEntry = entry as {
    oid: () => Promise<string>
    content: () => Promise<Uint8Array | undefined>
  }

  if (source.kind !== 'workdir') {
    try {
      return { oid: await blobEntry.oid() }
    } catch {
      return { oid: null }
    }
  }

  // We deliberately compute the workdir oid from the file's actual content
  // rather than calling `entry.oid()`. isomorphic-git's WORKDIR walker uses
  // the index's stat cache: when a file's mtime and size match the index, it
  // returns the cached oid instead of hashing, which makes same-size
  // single-second edits invisible. Callers should pass `pathFilter` when they
  // already know the dirty path set so this expensive path stays bounded.
  const git = await loadGit()
  try {
    const workContent = (await blobEntry.content()) ?? undefined
    if (workContent === undefined) return { oid: null }
    const { oid } = await git.hashBlob({ object: workContent })
    return { oid, workContent }
  } catch {
    try {
      const content = await fsp.readFile(join(dir, filepath))
      const { oid } = await git.hashBlob({ object: content })
      return { oid, workContent: content }
    } catch {
      return { oid: null }
    }
  }
}

function shouldVisitScopedPath(filepath: string, scopePrefix: string | null): boolean {
  if (!scopePrefix) return true
  return filepath === scopePrefix
    || filepath.startsWith(`${scopePrefix}/`)
    || scopePrefix.startsWith(`${filepath}/`)
}

function shouldVisitFilteredPath(filepath: string, pathFilter: Set<string> | null): boolean {
  if (!pathFilter || pathFilter.size === 0) return true
  if (pathFilter.has(filepath)) return true
  const prefix = `${filepath}/`
  for (const target of pathFilter) {
    if (target.startsWith(prefix)) return true
    if (filepath.startsWith(`${target}/`)) return true
  }
  return false
}

function isGitInternalPath(filepath: string): boolean {
  return filepath === '.git'
    || filepath.startsWith('.git/')
    || filepath.endsWith('/.git')
    || filepath.includes('/.git/')
}

/**
 * Produce per-file unified patches with one native `git diff` call for a
 * batch of paths. Returns a map from git-relative path to its patch section
 * (including the `diff --git` header). Paths git reports nothing for (e.g.
 * reverted between enumerate and fetch) are absent from the map — callers
 * fall back to the full-content path for those.
 *
 * Sections are matched to requested paths via exact `+++ b/<path>` /
 * `--- a/<path>` lines against the known path set (`core.quotepath=false`
 * keeps non-ASCII paths literal), which avoids guessing at the ambiguous
 * `diff --git a/x b/x` header for paths containing spaces.
 */
/**
 * Paths git ignores under `scopePath`, git-root-relative (directories carry
 * a trailing slash). Traditional `--ignored` collapsing reports one entry
 * per ignored directory (e.g. `node_modules/`) instead of its contents, so
 * the result stays small even for enormous trees. Best-effort: failures
 * return an empty list.
 */
export async function listGitIgnoredPaths(gitRoot: string, scopePath: string): Promise<string[]> {
  try {
    const output = await readGitOutput(gitRoot, [
      '-c',
      'core.quotepath=false',
      'status',
      '--porcelain=v1',
      '-z',
      '--ignored',
      '--untracked-files=normal',
      '--',
      scopePath,
    ], GIT_DIFF_OUTPUT_OPTIONS)
    const ignoredPaths: string[] = []
    for (const record of output.split('\0')) {
      if (record.startsWith('!! ')) ignoredPaths.push(record.slice(3))
    }
    return ignoredPaths
  } catch {
    return []
  }
}

export async function readNativeDiffPatches(
  dir: string,
  diffPrefixArgs: string[],
  gitRelPaths: string[],
): Promise<Map<string, string>> {
  const patchesByPath = new Map<string, string>()
  if (gitRelPaths.length === 0) return patchesByPath

  const output = await readGitOutput(dir, [
    '-c',
    'core.quotepath=false',
    ...diffPrefixArgs,
    '--unified=3',
    '--no-color',
    '--no-renames',
    '--',
    ...gitRelPaths,
  ], GIT_DIFF_OUTPUT_OPTIONS)

  const knownPaths = new Set(gitRelPaths)
  for (const section of splitGitDiffSections(output)) {
    const matchedPath = matchDiffSectionToPath(section, knownPaths)
    if (matchedPath && !patchesByPath.has(matchedPath)) {
      patchesByPath.set(matchedPath, section)
    }
  }
  return patchesByPath
}

function splitGitDiffSections(output: string): string[] {
  const sections: string[] = []
  let start = output.startsWith('diff --git ') ? 0 : -1
  let searchFrom = 0
  while (true) {
    const next = output.indexOf('\ndiff --git ', searchFrom)
    if (next === -1) {
      if (start >= 0) sections.push(output.slice(start))
      return sections
    }
    if (start >= 0) sections.push(output.slice(start, next + 1))
    start = next + 1
    searchFrom = next + 1
  }
}

function matchDiffSectionToPath(section: string, knownPaths: Set<string>): string | null {
  // Only scan the section header (everything before the first hunk); hunk
  // body lines starting with `+++`/`---` must not be misread as headers.
  const firstHunkIndex = section.indexOf('\n@@')
  const header = firstHunkIndex === -1 ? section : section.slice(0, firstHunkIndex)
  for (const line of header.split('\n')) {
    let candidate: string | null = null
    if (line.startsWith('+++ b/')) candidate = line.slice('+++ b/'.length)
    else if (line.startsWith('--- a/')) candidate = line.slice('--- a/'.length)
    if (candidate !== null) {
      const normalized = candidate.replace(/\t.*$/, '')
      if (knownPaths.has(normalized)) return normalized
    }
  }
  return null
}

/** True when a git patch section indicates binary content on either side. */
export function isBinaryPatchSection(section: string): boolean {
  const firstHunkIndex = section.indexOf('\n@@')
  const header = firstHunkIndex === -1 ? section : section.slice(0, firstHunkIndex)
  return header.includes('\nBinary files ') || header.includes('\nGIT binary patch')
    || header.startsWith('Binary files ')
}

export async function listWorkdirChangedPaths(
  dir: string,
  scopePrefix: string | null = null,
): Promise<{ paths: Set<string>; totalPathCount: number }> {
  const changed = new Set<string>()
  const status = await readPorcelainStatus(dir, undefined, scopePrefix ? [scopePrefix] : [])
  const records = status.split('\0').filter(Boolean)

  for (let index = 0; index < records.length; index += 1) {
    const record = records[index]
    const code = record.slice(0, 2)
    const filepath = record.slice(3)
    addChangedPath(changed, filepath, scopePrefix)

    if (code.includes('R') || code.includes('C')) {
      index += 1
      addChangedPath(changed, records[index] ?? '', scopePrefix)
    }
  }

  return { paths: changed, totalPathCount: changed.size }
}

function readPorcelainStatus(
  dir: string,
  options?: GitOutputOptions,
  pathspecs: string[] = [],
): Promise<string> {
  return readGitOutput(dir, [
    'status',
    '--porcelain=v1',
    '-z',
    '--untracked-files=all',
    ...(pathspecs.length > 0 ? ['--', ...pathspecs] : []),
  ], options)
}

interface GitOutputOptions {
  timeoutMs?: number
  maxBufferBytes?: number
}

const GIT_DIFF_OUTPUT_OPTIONS: GitOutputOptions = {
  timeoutMs: GIT_DIFF_TIMEOUT_MS,
  maxBufferBytes: GIT_DIFF_MAX_BUFFER_BYTES,
}

const GIT_ENUMERATE_OUTPUT_OPTIONS: GitOutputOptions = {
  timeoutMs: GIT_ENUMERATE_TIMEOUT_MS,
  maxBufferBytes: GIT_ENUMERATE_MAX_BUFFER_BYTES,
}

const GIT_ENUMERATE_HUNK_OUTPUT_OPTIONS: GitOutputOptions = {
  timeoutMs: GIT_ENUMERATE_TIMEOUT_MS,
  maxBufferBytes: GIT_ENUMERATE_HUNK_MAX_BUFFER_BYTES,
}

/**
 * True when the failure means the `git` binary itself could not run (not
 * installed / not on PATH), as opposed to git running and failing.
 */
export function isGitUnavailableError(error: unknown): boolean {
  return typeof error === 'object'
    && error !== null
    && 'code' in error
    && (error as { code?: unknown }).code === 'ENOENT'
}

function readGitOutput(dir: string, args: string[], options: GitOutputOptions = {}): Promise<string> {
  const timeoutMs = options.timeoutMs ?? GIT_STATUS_TIMEOUT_MS
  const maxBufferBytes = options.maxBufferBytes ?? GIT_STATUS_MAX_BUFFER_BYTES
  return new Promise((resolvePromise, reject) => {
    execFile(
      'git',
      ['-C', dir, ...args],
      {
        encoding: 'utf8',
        timeout: timeoutMs,
        maxBuffer: maxBufferBytes,
      },
      (error, stdout) => {
        if (error) {
          reject(describeGitCommandError(error, args, timeoutMs, maxBufferBytes))
          return
        }
        resolvePromise(stdout)
      },
    )
  })
}

function describeGitCommandError(
  error: Error & { code?: unknown; killed?: boolean; signal?: NodeJS.Signals | null },
  args: string[],
  timeoutMs: number,
  maxBufferBytes: number,
): Error {
  // These two failure modes surface in the diff panel UI; the raw execFile
  // messages ("Command failed", "maxBuffer length exceeded") are unhelpful
  // there. Mutate the message in place so `code` and friends stay intact for
  // callers that classify the error (e.g. isGitUnavailableError).
  if (error.killed && error.signal === 'SIGTERM') {
    error.message = `git ${args[0]} took longer than ${Math.round(timeoutMs / 1000)}s and was stopped.`
  } else if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
    error.message = `git ${args[0]} produced more than ${Math.round(maxBufferBytes / (1024 * 1024))} MB of output.`
  }
  return error
}

function addChangedPath(changed: Set<string>, filepath: string, scopePrefix: string | null): void {
  if (!filepath) return
  if (!shouldVisitScopedPath(filepath, scopePrefix)) return
  if (isGitInternalPath(filepath) || isOsNoisePath(filepath)) return
  changed.add(filepath)
}

interface DetectBinaryArgs {
  dir: string
  filepath: string
  baseBlobOid: string | null
  currentBlobOid: string | null
  workContent: Uint8Array | undefined
  hasWorkdirSide: boolean
}

async function detectBinaryForEntry(args: DetectBinaryArgs): Promise<boolean> {
  const { dir, filepath, baseBlobOid, currentBlobOid, workContent, hasWorkdirSide } = args

  if (workContent && hasNullByte(workContent)) return true
  const git = await loadGit()

  for (const oid of [baseBlobOid, currentBlobOid]) {
    if (!oid) continue
    try {
      const { blob } = await git.readBlob({ fs: gitFs, dir, oid })
      if (hasNullByte(blob)) return true
    } catch {
      // Fall through.
    }
  }

  // As a last resort for working-tree files we couldn't read via the walker
  // (e.g. very large files), peek the first chunk on disk.
  if (hasWorkdirSide && workContent === undefined) {
    try {
      const handle = await fsp.open(join(dir, filepath), 'r')
      try {
        const buf = Buffer.alloc(BINARY_SNIFF_BYTES)
        const { bytesRead } = await handle.read(buf, 0, BINARY_SNIFF_BYTES, 0)
        if (hasNullByte(buf.subarray(0, bytesRead))) return true
      } finally {
        await handle.close()
      }
    } catch {
      // Ignore.
    }
  }

  return false
}

function hasNullByte(buf: Uint8Array): boolean {
  const limit = Math.min(buf.length, BINARY_SNIFF_BYTES)
  for (let i = 0; i < limit; i++) {
    if (buf[i] === 0) return true
  }
  return false
}

async function safeIsIgnored(dir: string, filepath: string): Promise<boolean> {
  const git = await loadGit()
  try {
    return await git.isIgnored({ fs: gitFs, dir, filepath })
  } catch {
    return false
  }
}

/**
 * Read a blob from the object store as a UTF-8 string.
 *
 * Returns `null` if the blob cannot be read or appears binary.
 */
export async function readBlobString(dir: string, oid: string): Promise<string | null> {
  const git = await loadGit()
  try {
    const { blob } = await git.readBlob({ fs: gitFs, dir, oid })
    if (hasNullByte(blob)) return null
    return Buffer.from(blob).toString('utf8')
  } catch {
    return null
  }
}

function isWithinWorktree(root: string, candidate: string): boolean {
  if (candidate === root) return true
  const prefix = root.endsWith(sep) ? root : `${root}${sep}`
  return candidate.startsWith(prefix)
}

/**
 * Resolve a project-relative path only when every existing parent directory
 * stays inside the worktree. Final symlinks are returned as entries themselves
 * so callers can read the link target instead of following it.
 */
export async function resolveSafeWorktreePath(dir: string, relPath: string): Promise<string | null> {
  let root: string
  try {
    root = await fsp.realpath(dir)
  } catch {
    return null
  }
  const candidate = resolve(root, relPath)
  if (!isWithinWorktree(root, candidate)) return null
  try {
    const parent = await fsp.realpath(dirname(candidate))
    if (!isWithinWorktree(root, parent)) return null
  } catch {
    return null
  }
  return candidate
}

/**
 * Read a working-tree entry without following symlinks. Regular files return
 * their bytes; a symlink returns the link target text, matching what Git
 * stores for mode 120000. Missing entries, directories, and paths whose parent
 * traverses a symlink outside the worktree return null.
 */
export async function readWorkingFileBuffer(dir: string, relPath: string): Promise<Buffer | null> {
  const filePath = await resolveSafeWorktreePath(dir, relPath)
  if (!filePath) return null
  try {
    const stats = await fsp.lstat(filePath)
    if (stats.isSymbolicLink()) {
      return Buffer.from(await fsp.readlink(filePath), 'utf8')
    }
    if (!stats.isFile()) return null
    return await fsp.readFile(filePath)
  } catch {
    return null
  }
}

/**
 * Read a working-tree file as UTF-8 text. Returns `null` for missing or
 * binary files.
 */
export async function readWorkingFileString(dir: string, relPath: string): Promise<string | null> {
  const buf = await readWorkingFileBuffer(dir, relPath)
  if (!buf || hasNullByte(buf)) return null
  return buf.toString('utf8')
}
