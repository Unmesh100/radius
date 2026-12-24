/**
 * In-memory branch-diff orchestrator.
 *
 * Two operations:
 *   - `enumerateBranchDiff(projectPath, baseBranch?)` — cheap one-shot listing
 *     of changed files plus their base/current blob oids. No file contents
 *     cross the IPC boundary.
 *   - `readBranchDiffFile(projectPath, path, baseBlobOid?)` — lazy fetch of
 *     a single file's `baseContent` / `currentContent` UTF-8 strings. The
 *     renderer decides when to parse and render the file body.
 *
 * Tree/object reads go through [iso-git.ts]. Cheap changed-file metadata uses
 * native Git where possible so mode switches can show headers without walking
 * or hashing the whole checkout.
 */

import { promises as fsPromises, statSync } from 'node:fs'
import {
  posix as pathPosix,
  relative as pathRelative,
} from 'node:path'

import type {
  ProjectGitBranchDiffEnumerateFile,
  ProjectGitBranchDiffEnumerateResponse,
  ProjectGitBranchDiffPathSummaryResponse,
  ProjectGitBranchDiffFilesItemRequest,
  ProjectGitBranchDiffFilesResponse,
  ProjectGitBranchDiffFileResponse,
  ProjectGitErrorType,
  ProjectGitDiffMode,
} from '@shared/project-git/contracts'
import {
  type BranchDiffWalkEntry,
  enumerateNativeStagedDiff,
  enumerateNativeUnstagedDiff,
  enumerateNativeWorkdirDiffAgainstRef,
  enumerateDiffWalk,
  findGitRoot,
  isBinaryPatchSection,
  isGitUnavailableError,
  readNativeDiffPatches,
  readBlobString,
  readWorkingFileString,
  resolveBaseCommit,
  resolveHeadCommit,
  resolveSafeWorktreePath,
} from './iso-git.ts'
import {
  getProjectGitChangeVersion,
  hasActiveProjectGitChangeWatch,
  onProjectGitChangeVersion,
} from './project-git-change-service.ts'

const BASE_BLOB_CACHE_MAX_BYTES = 64 * 1024 * 1024
const FILE_BODY_BATCH_CONCURRENCY = 4
const SUMMARY_UNKNOWN_RENDER_FILE_MAX_BYTES = 3 * 1024 * 1024
const SUMMARY_UNKNOWN_TEXT_STATS_MAX_BYTES = 12 * 1024 * 1024
const SUMMARY_UNKNOWN_TOTAL_MAX_BYTES = 12 * 1024 * 1024
const SUMMARY_UNKNOWN_MAX_CHANGED_LINE_BYTES = 1024 * 1024
const DEFAULT_DIFF_MODE: ProjectGitDiffMode = 'branch'
export const DEFAULT_BRANCH_DIFF_MAX_FILES = 5_000
const PROJECT_GIT_TRACE_ENABLED = process.env.INSPECTOR_PROJECT_GIT_TRACE === '1'

export interface BranchDiffEnumerateOptions {
  maxFiles?: number
  includeHunkStats?: boolean
  pathFilter?: Set<string> | null
}

function traceProjectGit(event: string, details: Record<string, unknown> = {}) {
  if (!PROJECT_GIT_TRACE_ENABLED) return
  console.info('[project-git:branch-diff]', event, details)
}

class LruByteCache {
  private readonly map = new Map<string, string>()
  private readonly maxBytes: number
  private bytes = 0

  constructor(maxBytes: number) {
    this.maxBytes = maxBytes
  }

  get(key: string): string | undefined {
    const value = this.map.get(key)
    if (value === undefined) return undefined
    // Move to most-recently-used position.
    this.map.delete(key)
    this.map.set(key, value)
    return value
  }

  set(key: string, value: string): void {
    const size = Buffer.byteLength(value, 'utf8')
    if (size > this.maxBytes) return // Don't cache anything larger than the cap.
    if (this.map.has(key)) {
      this.bytes -= Buffer.byteLength(this.map.get(key) ?? '', 'utf8')
      this.map.delete(key)
    }
    this.map.set(key, value)
    this.bytes += size
    while (this.bytes > this.maxBytes) {
      const oldestKey = this.map.keys().next().value
      if (oldestKey === undefined) break
      const oldestValue = this.map.get(oldestKey) ?? ''
      this.bytes -= Buffer.byteLength(oldestValue, 'utf8')
      this.map.delete(oldestKey)
    }
  }
}

const baseBlobCache = new LruByteCache(BASE_BLOB_CACHE_MAX_BYTES)
const enumerateResponseCache = new Map<string, ProjectGitBranchDiffEnumerateResponse>()

onProjectGitChangeVersion(({ projectPath }) => {
  clearBranchDiffEnumerateCacheForProject(projectPath)
})

function normalizeProjectPath(projectPath: string): string {
  return projectPath.trim()
}

function normalizeDiffMode(mode: ProjectGitDiffMode | null | undefined): ProjectGitDiffMode {
  return mode === 'staged' || mode === 'unstaged' ? mode : DEFAULT_DIFF_MODE
}

function normalizeMaxFiles(maxFiles: number | null | undefined): number {
  return typeof maxFiles === 'number' && Number.isFinite(maxFiles) && maxFiles > 0
    ? Math.floor(maxFiles)
    : DEFAULT_BRANCH_DIFF_MAX_FILES
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  try {
    return JSON.stringify(error)
  } catch {
    return String(error)
  }
}

function classifyEnumerateError(error: unknown): ProjectGitErrorType {
  const message = getErrorMessage(error)
  if (/produced more than|ERR_CHILD_PROCESS_STDIO_MAXBUFFER/i.test(message)) return 'diff-too-large'
  if (/took longer than|timed? out|timeout/i.test(message)) return 'diff-timeout'
  return 'git-command-failed'
}

function getProjectScopePrefix(gitRoot: string, projectPath: string): string | null {
  const relativePath = pathRelative(gitRoot, projectPath).replace(/\\/g, '/')
  if (!relativePath || relativePath === '.') return null

  const normalized = pathPosix.normalize(relativePath)
  if (normalized === '..' || normalized.startsWith('../') || pathPosix.isAbsolute(normalized)) {
    return null
  }

  return normalized
}

function toProjectRelativePath(gitRelativePath: string, scopePrefix: string | null): string {
  if (!scopePrefix) return gitRelativePath
  if (gitRelativePath === scopePrefix) return ''
  const prefix = `${scopePrefix}/`
  return gitRelativePath.startsWith(prefix)
    ? gitRelativePath.slice(prefix.length)
    : gitRelativePath
}

function normalizeProjectRelativePath(rawPath: string): string | null {
  const withoutLeadingSlash = rawPath.trim().replace(/\\/g, '/').replace(/^\/+/, '')
  const normalized = pathPosix.normalize(withoutLeadingSlash)

  if (!withoutLeadingSlash || normalized === '.' || normalized === '..' || normalized.startsWith('../')) {
    return null
  }

  return normalized
}

function normalizeProjectPathFilter(pathFilter: Set<string> | null | undefined): Set<string> | null {
  if (!pathFilter || pathFilter.size === 0) return null
  const normalized = Array.from(pathFilter)
    .map(normalizeProjectRelativePath)
    .filter((path): path is string => path !== null)
  return normalized.length > 0 ? new Set(normalized) : null
}

function getDiffStatusSortRank(status: ProjectGitBranchDiffEnumerateFile['status']): number {
  switch (status) {
    case 'modified':
      return 0
    case 'added':
      return 1
    case 'deleted':
      return 2
    default:
      return 99
  }
}

function compareProjectRelativePaths(left: string, right: string): number {
  return left.replace(/\\/g, '/').localeCompare(right.replace(/\\/g, '/'), undefined, {
    numeric: true,
    sensitivity: 'base',
  })
}

function sortEnumeratedFiles(
  files: ProjectGitBranchDiffEnumerateFile[],
): ProjectGitBranchDiffEnumerateFile[] {
  return [...files].sort((left, right) => {
    const statusOrder = getDiffStatusSortRank(left.status) - getDiffStatusSortRank(right.status)
    if (statusOrder !== 0) return statusOrder
    return compareProjectRelativePaths(left.path, right.path)
  })
}

function isFolderOnlyDiffEntry(entry: BranchDiffWalkEntry): boolean {
  return entry.renderBlockReason === 'directory'
    || (entry.status === 'added' && entry.path.endsWith('/'))
}

function toGitRelativePath(projectRelativePath: string, scopePrefix: string | null): string {
  return scopePrefix ? `${scopePrefix}/${projectRelativePath}` : projectRelativePath
}

export async function enumerateBranchDiff(
  rawProjectPath: string,
  requestedBaseBranch?: string | null,
  requestedMode?: ProjectGitDiffMode | null,
  options: BranchDiffEnumerateOptions = {},
): Promise<ProjectGitBranchDiffEnumerateResponse> {
  const projectPath = normalizeProjectPath(rawProjectPath)
  const mode = normalizeDiffMode(requestedMode)
  const maxFiles = normalizeMaxFiles(options.maxFiles)
  const includeHunkStats = options.includeHunkStats === true
  const changeVersion = getProjectGitChangeVersion(projectPath)
  const startedAt = performance.now()
  traceProjectGit('enumerate:start', {
    projectPath,
    mode,
    requestedBaseBranch: requestedBaseBranch ?? null,
    changeVersion,
    maxFiles,
    includeHunkStats,
  })

  if (!projectPath || !isDirectory(projectPath)) {
    traceProjectGit('enumerate:error', {
      projectPath,
      mode,
      elapsedMs: Math.round(performance.now() - startedAt),
      error: 'Project folder was not found.',
    })
    return {
      success: false,
      projectPath,
      isGitRepository: false,
      mode,
      currentBranch: null,
      baseBranch: requestedBaseBranch ?? null,
      baseCommitOid: null,
      changeVersion,
      files: [],
      error: 'Project folder was not found.',
      errorType: 'not-git-repository',
    }
  }

  const dir = await findGitRoot(projectPath)
  if (!dir) {
    traceProjectGit('enumerate:error', {
      projectPath,
      mode,
      elapsedMs: Math.round(performance.now() - startedAt),
      error: 'Folder is not inside a git repository.',
    })
    return {
      success: false,
      projectPath,
      isGitRepository: false,
      mode,
      currentBranch: null,
      baseBranch: requestedBaseBranch ?? null,
      baseCommitOid: null,
      changeVersion,
      files: [],
      error: 'Folder is not inside a git repository.',
      errorType: 'not-git-repository',
    }
  }

  try {
    const scopePrefix = getProjectScopePrefix(dir, projectPath)
    const projectPathFilter = normalizeProjectPathFilter(options.pathFilter)
    const useEnumerateCache = !projectPathFilter && hasActiveProjectGitChangeWatch(projectPath)
    const cacheKey = makeEnumerateCacheKey({
      projectPath,
      mode,
      baseBranch: requestedBaseBranch ?? null,
      scopePrefix,
      changeVersion,
      maxFiles,
      includeHunkStats,
    })

    if (useEnumerateCache) {
      const cached = enumerateResponseCache.get(cacheKey)
      if (cached) {
        traceProjectGit('enumerate:cache-hit', {
          projectPath,
          mode,
          fileCount: cached.success ? cached.files.length : 0,
          elapsedMs: Math.round(performance.now() - startedAt),
        })
        return cloneEnumerateResponse(cached)
      }
      traceProjectGit('enumerate:cache-miss', { projectPath, mode, cacheKey })
    }

    const comparison = await resolveComparison(dir, mode, requestedBaseBranch ?? null, {
      includeHunkStats,
      pathFilter: projectPathFilter
        ? new Set(Array.from(projectPathFilter, (requestedPath) => toGitRelativePath(requestedPath, scopePrefix)))
        : null,
    })
    const walked = comparison.baseCommitOid || mode === 'unstaged'
      ? await comparison.enumerate(scopePrefix)
      : []
    if (walked.length > maxFiles) {
      traceProjectGit('enumerate:too-large', {
        projectPath,
        mode,
        fileCount: walked.length,
        maxFiles,
        elapsedMs: Math.round(performance.now() - startedAt),
      })
      return {
        success: false,
        projectPath,
        isGitRepository: true,
        mode,
        currentBranch: null,
        baseBranch: comparison.baseBranch,
        baseCommitOid: null,
        changeVersion,
        files: [],
        error: `Diff contains ${walked.length} changed files, above the ${maxFiles} file safety limit.`,
        errorType: 'diff-too-large',
      }
    }
    const entriesWithBoundedStats = await addBoundedUnknownLineStats({
      dir,
      entries: walked,
    })
    const files: ProjectGitBranchDiffEnumerateFile[] = sortEnumeratedFiles(entriesWithBoundedStats.flatMap((entry) => {
      if (isFolderOnlyDiffEntry(entry)) return []

      const projectRelativePath = toProjectRelativePath(entry.path, scopePrefix)
      return [{
        path: projectRelativePath,
        status: entry.status,
        additions: entry.additions,
        deletions: entry.deletions,
        hasLineStats: entry.hasLineStats,
        baseBlobOid: entry.baseBlobOid,
        currentBlobOid: entry.currentBlobOid,
        isBinary: entry.isBinary,
        revision: makeFileRevision({
          ...entry,
          path: projectRelativePath,
        }),
        changedBytes: entry.changedBytes ?? null,
        maxChangedLineBytes: entry.maxChangedLineBytes ?? null,
        tooLarge: entry.tooLarge,
        renderBlockReason: entry.renderBlockReason,
        patchHunkStats: entry.patchHunkStats ?? null,
      }]
    }))

    const response: ProjectGitBranchDiffEnumerateResponse = {
      success: true,
      projectPath,
      isGitRepository: true,
      mode,
      currentBranch: comparison.currentBranch,
      baseBranch: comparison.baseBranch,
      baseCommitOid: comparison.baseCommitOid,
      changeVersion,
      files,
    }
    if (useEnumerateCache) {
      setEnumerateCache(cacheKey, response)
    }
    traceProjectGit('enumerate:success', {
      projectPath,
      mode,
      fileCount: files.length,
      currentBranch: response.currentBranch,
      baseBranch: response.baseBranch,
      elapsedMs: Math.round(performance.now() - startedAt),
      firstPaths: files.slice(0, 12).map((file) => file.path),
    })
    return cloneEnumerateResponse(response)
  } catch (error) {
    const errorType = classifyEnumerateError(error)
    traceProjectGit('enumerate:error', {
      projectPath,
      mode,
      elapsedMs: Math.round(performance.now() - startedAt),
      error: getErrorMessage(error),
      errorType,
    })
    return {
      success: false,
      projectPath,
      isGitRepository: true,
      mode,
      currentBranch: null,
      baseBranch: requestedBaseBranch ?? null,
      baseCommitOid: null,
      changeVersion,
      files: [],
      error: getErrorMessage(error),
      errorType,
    }
  }
}

export async function summarizeBranchDiffPaths(
  rawProjectPath: string,
  rawPaths: string[],
  requestedBaseBranch?: string | null,
  requestedMode?: ProjectGitDiffMode | null,
): Promise<ProjectGitBranchDiffPathSummaryResponse> {
  const projectPath = normalizeProjectPath(rawProjectPath)
  const mode = normalizeDiffMode(requestedMode)
  const requestedPaths = Array.isArray(rawPaths)
    ? Array.from(new Set(rawPaths.map(normalizeProjectRelativePath).filter((path): path is string => path !== null)))
    : []

  const response = await enumerateBranchDiff(projectPath, requestedBaseBranch ?? null, mode, {
    pathFilter: requestedPaths.length > 0 ? new Set(requestedPaths) : null,
  })
  if (!response.success) {
    return {
      ...response,
      files: [],
      removedPaths: [],
    }
  }

  if (requestedPaths.length === 0) {
    return {
      ...response,
      files: [],
      removedPaths: [],
    }
  }

  const changedFiles = response.files.filter((file) =>
    requestedPaths.some((requestedPath) => projectPathMatchesRequestedPath(file.path, requestedPath))
  )
  const removedPaths = requestedPaths.filter((requestedPath) =>
    !changedFiles.some((file) => projectPathMatchesRequestedPath(file.path, requestedPath))
  )

  return {
    ...response,
    files: changedFiles,
    removedPaths,
  }
}

function projectPathMatchesRequestedPath(filePath: string, requestedPath: string): boolean {
  const normalizedFilePath = normalizeProjectRelativePath(filePath)
  if (normalizedFilePath === null) return false
  return normalizedFilePath === requestedPath || normalizedFilePath.startsWith(`${requestedPath}/`)
}

async function resolveComparison(
  dir: string,
  mode: ProjectGitDiffMode,
  requestedBaseBranch: string | null,
  options: {
    includeHunkStats: boolean
    pathFilter: Set<string> | null
  },
): Promise<{
  currentBranch: string | null
  baseBranch: string | null
  baseCommitOid: string | null
  enumerate: (scopePrefix: string | null) => Promise<Awaited<ReturnType<typeof enumerateDiffWalk>>>
}> {
  if (mode === 'branch') {
    const { baseBranch, currentBranch, baseCommitOid } = await resolveBaseCommit(
      dir,
      requestedBaseBranch,
    )
    const { headCommitOid } = await resolveHeadCommit(dir)
    return {
      currentBranch,
      baseBranch,
      baseCommitOid,
      enumerate: async (scopePrefix) => {
        if (!baseCommitOid) return []
        try {
          return await enumerateNativeWorkdirDiffAgainstRef(dir, baseCommitOid, scopePrefix, options)
        } catch (error) {
          // Only fall back to the in-process isomorphic-git walk when the git
          // binary itself cannot run. The walk reads and hashes objects in JS
          // on the main process; routing large diffs onto it (e.g. after a
          // native-git timeout) is what used to freeze the whole app. Real
          // git failures surface as a panel error with manual retry instead.
          if (!isGitUnavailableError(error)) throw error
          const committedEntries = headCommitOid
            ? await enumerateDiffWalk({
              dir,
              left: { kind: 'tree', ref: baseCommitOid },
              right: { kind: 'tree', ref: headCommitOid },
              scopePrefix,
              pathFilter: options.pathFilter,
              includeHunkStats: options.includeHunkStats,
            })
            : []
          const dirtyEntries = headCommitOid
            ? await enumerateNativeWorkdirDiffAgainstRef(dir, headCommitOid, scopePrefix, options)
            : []
          return mergeBranchAndWorkdirEntries(committedEntries, dirtyEntries)
        }
      },
    }
  }

  const { currentBranch, headCommitOid } = await resolveHeadCommit(dir)
  if (mode === 'staged') {
    return {
      currentBranch,
      baseBranch: null,
      baseCommitOid: headCommitOid,
      enumerate: (scopePrefix) => headCommitOid
        ? enumerateNativeStagedDiff(dir, scopePrefix, options)
        : Promise.resolve([]),
    }
  }

  return {
    currentBranch,
    baseBranch: null,
    baseCommitOid: headCommitOid,
    enumerate: (scopePrefix) => enumerateNativeUnstagedDiff(dir, scopePrefix, options),
  }
}

function mergeBranchAndWorkdirEntries(
  committedEntries: BranchDiffWalkEntry[],
  dirtyEntries: BranchDiffWalkEntry[],
): BranchDiffWalkEntry[] {
  const entriesByPath = new Map<string, BranchDiffWalkEntry>()

  for (const entry of committedEntries) {
    entriesByPath.set(entry.path, entry)
  }

  for (const dirtyEntry of dirtyEntries) {
    const committedEntry = entriesByPath.get(dirtyEntry.path)
    if (!committedEntry) {
      entriesByPath.set(dirtyEntry.path, dirtyEntry)
      continue
    }

    const baseBlobOid = committedEntry.baseBlobOid
    const currentBlobOid = dirtyEntry.currentBlobOid
    if (baseBlobOid && currentBlobOid && baseBlobOid === currentBlobOid) {
      entriesByPath.delete(dirtyEntry.path)
      continue
    }
    if (!baseBlobOid && !currentBlobOid) {
      entriesByPath.delete(dirtyEntry.path)
      continue
    }

    entriesByPath.set(dirtyEntry.path, {
      ...dirtyEntry,
      status: deriveDiffStatus(baseBlobOid, currentBlobOid),
      additions: 0,
      deletions: 0,
      hasLineStats: false,
      baseBlobOid,
      currentBlobOid,
      isBinary: committedEntry.isBinary || dirtyEntry.isBinary,
      // The dirty entry's hunk stats describe a different comparison than
      // the merged base-vs-worktree entry being built here.
      patchHunkStats: null,
    })
  }

  return Array.from(entriesByPath.values())
}

function deriveDiffStatus(
  baseBlobOid: string | null,
  currentBlobOid: string | null,
): BranchDiffWalkEntry['status'] {
  if (baseBlobOid && !currentBlobOid) return 'deleted'
  if (!baseBlobOid && currentBlobOid) return 'added'
  return 'modified'
}

function makeFileRevision(file: Pick<
  ProjectGitBranchDiffEnumerateFile,
  'path' | 'status' | 'additions' | 'deletions' | 'baseBlobOid' | 'currentBlobOid' | 'isBinary'
>): string {
  return [
    file.path,
    file.status,
    file.baseBlobOid ?? 'null',
    file.currentBlobOid ?? 'null',
    file.additions,
    file.deletions,
    file.isBinary ? 'binary' : 'text',
  ].join(':')
}

async function addBoundedUnknownLineStats({
  dir,
  entries,
}: {
  dir: string
  entries: BranchDiffWalkEntry[]
}): Promise<BranchDiffWalkEntry[]> {
  const enrichedEntries: BranchDiffWalkEntry[] = []
  let consumedBytes = 0

  for (const entry of entries) {
    if (entry.hasLineStats || entry.isBinary) {
      enrichedEntries.push(entry)
      continue
    }

    const summary = await measureUnknownEntryForSummary({
      dir,
      entry,
      remainingBytes: SUMMARY_UNKNOWN_TOTAL_MAX_BYTES - consumedBytes,
    })
    if (!summary) {
      enrichedEntries.push(entry)
      continue
    }

    consumedBytes += summary.consumedBytes
    enrichedEntries.push({
      ...entry,
      additions: summary.additions,
      deletions: summary.deletions,
      hasLineStats: summary.hasLineStats,
      isBinary: summary.isBinary,
      changedBytes: summary.changedBytes,
      maxChangedLineBytes: summary.maxChangedLineBytes,
      tooLarge: summary.tooLarge,
      renderBlockReason: summary.renderBlockReason,
    })
  }

  return enrichedEntries
}

async function measureUnknownEntryForSummary({
  dir,
  entry,
  remainingBytes,
}: {
  dir: string
  entry: BranchDiffWalkEntry
  remainingBytes: number
}): Promise<{
  additions: number
  deletions: number
  hasLineStats: boolean
  isBinary: boolean
  changedBytes: number | null
  maxChangedLineBytes: number | null
  tooLarge?: boolean
  renderBlockReason?: BranchDiffWalkEntry['renderBlockReason']
  consumedBytes: number
} | null> {
  if (entry.status !== 'added' || entry.baseBlobOid !== null || entry.currentBlobOid !== null) {
    return null
  }

  const filePath = await resolveSafeWorktreePath(dir, entry.path)
  if (!filePath) return null

  let stat
  try {
    stat = await fsPromises.lstat(filePath)
  } catch {
    return null
  }
  if (stat.isDirectory()) {
    return {
      additions: 0,
      deletions: 0,
      hasLineStats: true,
      isBinary: false,
      changedBytes: null,
      maxChangedLineBytes: null,
      tooLarge: true,
      renderBlockReason: 'directory',
      consumedBytes: 0,
    }
  }

  let contents: Buffer
  let changedBytes: number
  if (stat.isSymbolicLink()) {
    try {
      contents = Buffer.from(await fsPromises.readlink(filePath), 'utf8')
    } catch {
      return null
    }
    changedBytes = contents.byteLength
  } else {
    if (!stat.isFile()) return null
    changedBytes = stat.size
    if (changedBytes > SUMMARY_UNKNOWN_TEXT_STATS_MAX_BYTES) {
      return {
        additions: 0,
        deletions: 0,
        hasLineStats: false,
        isBinary: false,
        changedBytes,
        maxChangedLineBytes: null,
        tooLarge: true,
        renderBlockReason: 'hard-file-limit',
        consumedBytes: 0,
      }
    }
    if (changedBytes > remainingBytes) {
      return null
    }
    try {
      contents = await fsPromises.readFile(filePath)
    } catch {
      return null
    }
  }
  if (stat.isSymbolicLink()) {
    if (changedBytes > SUMMARY_UNKNOWN_TEXT_STATS_MAX_BYTES) {
      return {
        additions: 0,
        deletions: 0,
        hasLineStats: false,
        isBinary: false,
        changedBytes,
        maxChangedLineBytes: null,
        tooLarge: true,
        renderBlockReason: 'hard-file-limit',
        consumedBytes: 0,
      }
    }
    if (changedBytes > remainingBytes) return null
  }

  if (contents.includes(0)) {
    return {
      additions: 0,
      deletions: 0,
      hasLineStats: false,
      isBinary: true,
      changedBytes,
      maxChangedLineBytes: null,
      consumedBytes: changedBytes,
    }
  }

  const lineStats = countBufferLines(contents)
  const tooLarge = changedBytes > SUMMARY_UNKNOWN_RENDER_FILE_MAX_BYTES
    || lineStats.maxLineBytes > SUMMARY_UNKNOWN_MAX_CHANGED_LINE_BYTES

  return {
    additions: lineStats.lineCount,
    deletions: 0,
    hasLineStats: true,
    isBinary: false,
    changedBytes,
    maxChangedLineBytes: lineStats.maxLineBytes,
    tooLarge,
    renderBlockReason: tooLarge ? 'hard-file-limit' : undefined,
    consumedBytes: changedBytes,
  }
}

function countBufferLines(contents: Buffer): {
  lineCount: number
  maxLineBytes: number
} {
  if (contents.length === 0) {
    return { lineCount: 0, maxLineBytes: 0 }
  }

  let lineCount = 0
  let currentLineBytes = 0
  let maxLineBytes = 0
  for (const byte of contents) {
    if (byte === 10) {
      lineCount += 1
      maxLineBytes = Math.max(maxLineBytes, currentLineBytes)
      currentLineBytes = 0
      continue
    }
    currentLineBytes += 1
  }

  if (contents[contents.length - 1] !== 10) {
    lineCount += 1
    maxLineBytes = Math.max(maxLineBytes, currentLineBytes)
  }

  return { lineCount, maxLineBytes }
}

function makeEnumerateCacheKey({
  projectPath,
  mode,
  baseBranch,
  scopePrefix,
  changeVersion,
  maxFiles,
  includeHunkStats,
}: {
  projectPath: string
  mode: ProjectGitDiffMode
  baseBranch: string | null
  scopePrefix: string | null
  changeVersion: number
  maxFiles: number
  includeHunkStats: boolean
}): string {
  return JSON.stringify({
    projectPath,
    mode,
    baseBranch: baseBranch?.trim() || null,
    scopePrefix,
    changeVersion,
    maxFiles,
    includeHunkStats,
  })
}

function setEnumerateCache(
  key: string,
  response: ProjectGitBranchDiffEnumerateResponse,
): void {
  enumerateResponseCache.set(key, cloneEnumerateResponse(response))
  while (enumerateResponseCache.size > 64) {
    const oldestKey = enumerateResponseCache.keys().next().value
    if (!oldestKey) break
    enumerateResponseCache.delete(oldestKey)
  }
}

function cloneEnumerateResponse(
  response: ProjectGitBranchDiffEnumerateResponse,
): ProjectGitBranchDiffEnumerateResponse {
  if (!response.success) return { ...response }
  return {
    ...response,
    files: response.files.map((file) => ({ ...file })),
  }
}

function clearBranchDiffEnumerateCacheForProject(projectPath: string): void {
  for (const [key, response] of enumerateResponseCache) {
    if (response.projectPath === projectPath || key.includes(`"projectPath":"${projectPath}"`)) {
      enumerateResponseCache.delete(key)
    }
  }
}

export function _getBranchDiffEnumerateCacheSizeForTests(): number {
  return enumerateResponseCache.size
}

export async function readBranchDiffFile(
  rawProjectPath: string,
  rawPath: string,
  baseBlobOid: string | null,
  requestedMode?: ProjectGitDiffMode | null,
  currentBlobOid?: string | null,
): Promise<ProjectGitBranchDiffFileResponse> {
  const response = await readBranchDiffFiles(rawProjectPath, [{
    path: rawPath,
    mode: requestedMode ?? undefined,
    baseBlobOid,
    currentBlobOid: currentBlobOid ?? undefined,
  }])
  return response.files[0]
    ?? makeFileFailure(
      normalizeProjectPath(rawProjectPath),
      rawPath,
      requestedMode,
      baseBlobOid,
      response.success ? 'Failed to load file diff.' : response.error,
      response.success ? 'git-command-failed' : response.errorType,
    )
}

export async function readBranchDiffFiles(
  rawProjectPath: string,
  requests: ProjectGitBranchDiffFilesItemRequest[],
  baseCommitOid?: string | null,
): Promise<ProjectGitBranchDiffFilesResponse> {
  const projectPath = normalizeProjectPath(rawProjectPath)
  const files = Array.isArray(requests) ? requests : []
  const startedAt = performance.now()
  traceProjectGit('files:start', {
    projectPath,
    fileCount: files.length,
  })

  if (!projectPath || !isDirectory(projectPath)) {
    const error = 'Project folder was not found.'
    traceProjectGit('files:error', {
      projectPath,
      fileCount: files.length,
      elapsedMs: Math.round(performance.now() - startedAt),
      error,
    })
    return {
      success: false,
      projectPath,
      files: makeBatchFileFailures(projectPath, files, error, 'not-git-repository'),
      error,
      errorType: 'not-git-repository',
    }
  }

  const dir = await findGitRoot(projectPath)
  if (!dir) {
    const error = 'Folder is not inside a git repository.'
    traceProjectGit('files:error', {
      projectPath,
      fileCount: files.length,
      elapsedMs: Math.round(performance.now() - startedAt),
      error,
    })
    return {
      success: false,
      projectPath,
      files: makeBatchFileFailures(projectPath, files, error, 'not-git-repository'),
      error,
      errorType: 'not-git-repository',
    }
  }

  try {
    const scopePrefix = getProjectScopePrefix(dir, projectPath)
    const patchesByModeAndPath = await readBatchPatches({
      dir,
      scopePrefix,
      requests: files,
      baseCommitOid: baseCommitOid ?? null,
    })
    const responses = await mapWithConcurrency(
      files,
      FILE_BODY_BATCH_CONCURRENCY,
      (request) => readBranchDiffFileInContext({
        projectPath,
        dir,
        scopePrefix,
        request,
        patchSection: patchesByModeAndPath.get(makePatchKey(request, scopePrefix)) ?? null,
      }),
    )
    traceProjectGit('files:success', {
      projectPath,
      fileCount: responses.length,
      elapsedMs: Math.round(performance.now() - startedAt),
    })
    return {
      success: true,
      projectPath,
      files: responses,
    }
  } catch (error) {
    const message = getErrorMessage(error)
    traceProjectGit('files:error', {
      projectPath,
      fileCount: files.length,
      elapsedMs: Math.round(performance.now() - startedAt),
      error: message,
    })
    return {
      success: false,
      projectPath,
      files: makeBatchFileFailures(projectPath, files, message, 'git-command-failed'),
      error: message,
      errorType: 'git-command-failed',
    }
  }
}

/**
 * Produce unified patches for every patch-eligible file in the batch with one
 * native `git diff` call per mode. Untracked files (no blob oid on either
 * side) have no git patch and use the content path. Patch generation is an
 * optimization: any failure falls back to full contents per file.
 */
async function readBatchPatches({
  dir,
  scopePrefix,
  requests,
  baseCommitOid,
}: {
  dir: string
  scopePrefix: string | null
  requests: ProjectGitBranchDiffFilesItemRequest[]
  baseCommitOid: string | null
}): Promise<Map<string, string>> {
  const gitRelPathsByMode = new Map<ProjectGitDiffMode, string[]>()
  for (const request of requests) {
    if (!isPatchEligibleRequest(request)) continue
    const relPath = normalizeProjectRelativePath(request.path)
    if (relPath === null) continue
    const mode = normalizeDiffMode(request.mode)
    const paths = gitRelPathsByMode.get(mode) ?? []
    paths.push(toGitRelativePath(relPath, scopePrefix))
    gitRelPathsByMode.set(mode, paths)
  }

  const merged = new Map<string, string>()
  for (const [mode, gitRelPaths] of gitRelPathsByMode) {
    const diffPrefixArgs = getModeDiffPrefixArgs(mode, baseCommitOid)
    if (!diffPrefixArgs) continue
    try {
      const patches = await readNativeDiffPatches(dir, diffPrefixArgs, gitRelPaths)
      for (const [gitRelPath, section] of patches) {
        merged.set(`${mode}|${gitRelPath}`, section)
      }
    } catch (error) {
      traceProjectGit('files:patch-batch-error', {
        mode,
        fileCount: gitRelPaths.length,
        error: getErrorMessage(error),
      })
    }
  }
  return merged
}

function isPatchEligibleRequest(request: ProjectGitBranchDiffFilesItemRequest): boolean {
  // Untracked additions have no blob on either side; git diff cannot express
  // them without --no-index, so they stay on the full-content path.
  return (request.baseBlobOid ?? null) !== null || (request.currentBlobOid ?? null) !== null
}

function getModeDiffPrefixArgs(
  mode: ProjectGitDiffMode,
  baseCommitOid: string | null,
): string[] | null {
  if (mode === 'staged') return ['diff', '--cached']
  if (mode === 'unstaged') return ['diff']
  return baseCommitOid ? ['diff', baseCommitOid] : null
}

function makePatchKey(
  request: ProjectGitBranchDiffFilesItemRequest,
  scopePrefix: string | null,
): string {
  const relPath = normalizeProjectRelativePath(request.path)
  const mode = normalizeDiffMode(request.mode)
  return relPath === null ? `${mode}|` : `${mode}|${toGitRelativePath(relPath, scopePrefix)}`
}

async function readBranchDiffFileInContext({
  projectPath,
  dir,
  scopePrefix,
  request,
  patchSection,
}: {
  projectPath: string
  dir: string
  scopePrefix: string | null
  request: ProjectGitBranchDiffFilesItemRequest
  patchSection: string | null
}): Promise<ProjectGitBranchDiffFileResponse> {
  const mode = normalizeDiffMode(request.mode)
  const normalizedRelPath = normalizeProjectRelativePath(request.path)
  const relPath = normalizedRelPath ?? request.path.trim().replace(/^[/\\]+/, '')

  if (normalizedRelPath === null) {
    return makeFileFailure(
      projectPath,
      relPath,
      mode,
      request.baseBlobOid ?? null,
      'File path must stay inside the project folder.',
      'git-command-failed',
    )
  }

  if (patchSection !== null) {
    const isBinary = isBinaryPatchSection(patchSection)
    return {
      success: true,
      projectPath,
      path: relPath,
      mode,
      baseBlobOid: request.baseBlobOid ?? null,
      patch: isBinary ? null : patchSection,
      baseContent: null,
      currentContent: null,
      isBinary,
    }
  }

  try {
    const gitRelPath = toGitRelativePath(relPath, scopePrefix)
    const baseBlobOid = request.baseBlobOid ?? null
    const currentBlobOid = request.currentBlobOid ?? null
    const baseContent = baseBlobOid ? await readCachedBlob(dir, baseBlobOid) : null
    const currentContent = mode === 'staged'
      ? (currentBlobOid ? await readCachedBlob(dir, currentBlobOid) : null)
      : await readWorkingFileString(dir, gitRelPath)
    const baseLooksBinary = baseBlobOid !== null && baseContent === null
    const currentLooksBinary = mode === 'staged'
      ? currentBlobOid !== null && currentContent === null
      : currentContent === null && (await fileExistsInWorkTree(dir, gitRelPath))

    if (baseLooksBinary || currentLooksBinary) {
      return {
        success: true,
        projectPath,
        path: relPath,
        mode,
        baseBlobOid,
        baseContent: null,
        currentContent: null,
        isBinary: true,
      }
    }

    return {
      success: true,
      projectPath,
      path: relPath,
      mode,
      baseBlobOid,
      baseContent,
      currentContent,
      isBinary: false,
    }
  } catch (error) {
    return makeFileFailure(
      projectPath,
      relPath,
      mode,
      request.baseBlobOid ?? null,
      getErrorMessage(error),
      'git-command-failed',
    )
  }
}

function makeBatchFileFailures(
  projectPath: string,
  files: ProjectGitBranchDiffFilesItemRequest[],
  error: string,
  errorType: ProjectGitErrorType,
): ProjectGitBranchDiffFileResponse[] {
  return files.map((file) =>
    makeFileFailure(
      projectPath,
      file.path ?? '',
      file.mode,
      file.baseBlobOid ?? null,
      error,
      errorType,
    )
  )
}

function makeFileFailure(
  projectPath: string,
  rawPath: string,
  requestedMode: ProjectGitDiffMode | null | undefined,
  baseBlobOid: string | null,
  error: string,
  errorType: ProjectGitErrorType,
): ProjectGitBranchDiffFileResponse {
  return {
    success: false,
    projectPath,
    path: rawPath.trim().replace(/^[/\\]+/, ''),
    mode: normalizeDiffMode(requestedMode),
    baseBlobOid,
    baseContent: null,
    currentContent: null,
    isBinary: false,
    error,
    errorType,
  }
}

async function mapWithConcurrency<T, R>(
  values: T[],
  concurrency: number,
  mapper: (value: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(values.length)
  let nextIndex = 0
  const workerCount = Math.max(1, Math.min(concurrency, values.length))
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (nextIndex < values.length) {
      const index = nextIndex
      nextIndex += 1
      results[index] = await mapper(values[index] as T, index)
    }
  }))
  return results
}

async function readCachedBlob(dir: string, oid: string): Promise<string | null> {
  const cached = baseBlobCache.get(oid)
  if (cached !== undefined) return cached

  const value = await readBlobString(dir, oid)
  if (value !== null) baseBlobCache.set(oid, value)
  return value
}

async function fileExistsInWorkTree(dir: string, relPath: string): Promise<boolean> {
  try {
    const stat = statSync(`${dir}/${relPath}`)
    return stat.isFile()
  } catch {
    return false
  }
}
