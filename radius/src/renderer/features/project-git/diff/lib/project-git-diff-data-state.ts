import { parseDiffFromFile, type FileContents, type FileDiffMetadata } from '@pierre/diffs'

import { parsePatchToMetadata } from '../../project-git-patch-parse'

import type {
  ProjectGitBranchDiffEnumerateResponse,
  ProjectGitBranchDiffEnumerateFile,
  ProjectGitBranchDiffFileResponse,
  ProjectGitBranchDiffPathSummaryResponse,
  ProjectGitDiffMode,
} from '@shared/project-git/contracts'
import type {
  BranchOptionsState,
  DiffBodySnapshot,
  DiffSummarySnapshot,
  DiffTarget,
  DiffPanelState,
  DiffTotals,
  FileEntry,
  FileLoadState,
} from './project-git-diff-panel-types'
import { PROJECT_GIT_DIFF_RENDERED_FILE_PAGE_SIZE } from './project-git-diff-panel-constants.ts'

const AUTO_LOAD_MAX_FILES_PER_RENDERED_PAGE = 10
const AUTO_LOAD_MAX_CHANGED_LINES_PER_RENDERED_PAGE = 400
const AUTO_LOAD_MAX_CHANGED_LINES_PER_FILE = 120
const MEDIUM_DIFF_CHANGED_LINE_LIMIT = 400
const CODEX_LARGE_DIFF_FILE_COUNT_LIMIT = 128
const CODEX_LARGE_DIFF_CHANGED_LINE_LIMIT = 9_000
const CODEX_LARGE_DIFF_CHANGED_BYTE_LIMIT = 12 * 1024 * 1024
const CODEX_HARD_FILE_CHANGED_LINE_LIMIT = 15_000
const CODEX_HARD_FILE_CHANGED_BYTE_LIMIT = 3 * 1024 * 1024
const CODEX_HARD_FILE_MAX_CHANGED_LINE_BYTE_LIMIT = 1024 * 1024
export const AUTO_LOAD_MAX_CONTENT_BYTES = 160 * 1024
export const AUTO_LOAD_MAX_CONCURRENT_FILE_BODIES = AUTO_LOAD_MAX_FILES_PER_RENDERED_PAGE
const SUMMARY_CACHE_MAX_TARGETS = 6

type TraceProjectGit = (event: string, details?: Record<string, unknown>) => void

export const EMPTY_STATE: DiffPanelState = {
  loading: false,
  hasLoaded: false,
  selectedTarget: null,
  selectedTargetKey: null,
  loadedTarget: null,
  loadingTarget: null,
  summariesByTargetKey: {},
  bodiesByTargetKey: {},
  bodiesByRevisionKey: {},
  loadingSummaryKeys: {},
  targetLruKeys: [],
  files: [],
  hasChanges: false,
  error: null,
  currentBranch: null,
  baseBranch: null,
  baseCommitOid: null,
  mode: 'branch',
  changeVersion: null,
}

export const EMPTY_BRANCH_OPTIONS_STATE: BranchOptionsState = {
  loading: false,
  branches: [],
  currentBranch: null,
  defaultBranch: null,
  error: null,
}

export function normalizeTargetBaseBranch(mode: ProjectGitDiffMode, baseBranch: string | null): string | null {
  if (mode !== 'branch') return null
  const normalized = baseBranch?.trim() ?? ''
  return normalized.length > 0 ? normalized : null
}

export function createDiffTarget(
  projectPath: string,
  mode: ProjectGitDiffMode,
  baseBranch: string | null,
  turnId?: string | null,
  conversationId?: string | null,
): DiffTarget {
  const normalizedTurnId = turnId?.trim() ?? ''
  const normalizedConversationId = conversationId?.trim() ?? ''
  return {
    kind: normalizedTurnId ? 'turn' : 'project',
    projectPath,
    conversationId: normalizedTurnId ? normalizedConversationId || null : null,
    mode: normalizedTurnId ? 'branch' : mode,
    baseBranch: normalizedTurnId ? null : normalizeTargetBaseBranch(mode, baseBranch),
    turnId: normalizedTurnId || null,
  }
}

export function diffTargetsEqual(left: DiffTarget | null, right: DiffTarget | null): boolean {
  if (left === right) return true
  if (!left || !right) return false
  return left.kind === right.kind
    && left.projectPath === right.projectPath
    && left.conversationId === right.conversationId
    && left.mode === right.mode
    && left.baseBranch === right.baseBranch
    && left.turnId === right.turnId
}

export function makeTargetKey(target: DiffTarget): string {
  return JSON.stringify([
    target.kind,
    target.projectPath,
    target.conversationId ?? '',
    target.mode,
    target.baseBranch ?? '',
    target.turnId ?? '',
  ])
}

export function makeExactBodyKey(targetKey: string, file: ProjectGitBranchDiffEnumerateFile): string {
  return `${targetKey}|${makeRevisionBodyKey(file)}`
}

export function makeRevisionBodyKey(file: ProjectGitBranchDiffEnumerateFile): string {
  return makeFileEntryRevision(file)
}

export function makeBodyFamilyKey(targetKey: string, file: ProjectGitBranchDiffEnumerateFile): string {
  return `${targetKey}|${file.path}|${file.status}`
}

export function beginLoadingState(current: DiffPanelState, target: DiffTarget, requestId: number): DiffPanelState {
  const targetKey = makeTargetKey(target)
  const next = touchTargetCache({
    ...current,
    selectedTarget: target,
    selectedTargetKey: targetKey,
    loadingTarget: target,
    loadingSummaryKeys: {
      ...current.loadingSummaryKeys,
      [targetKey]: requestId,
    },
    bodiesByTargetKey: clearTransientBodySnapshots(current.bodiesByTargetKey),
    error: null,
    mode: target.mode,
    baseBranch: target.baseBranch,
  }, targetKey)

  return syncSelectedTargetState(next, target, targetKey)
}


type SuccessfulEnumerateResponse = Extract<ProjectGitBranchDiffEnumerateResponse, { success: true }>
type FailedEnumerateResponse = Extract<ProjectGitBranchDiffEnumerateResponse, { success: false }>
type SuccessfulPathSummaryResponse = Extract<ProjectGitBranchDiffPathSummaryResponse, { success: true }>

export function clearSummaryRefresh(
  current: DiffPanelState,
  targetKey: string,
  requestId: number,
): DiffPanelState {
  if (current.loadingSummaryKeys[targetKey] !== requestId) return current
  return syncCurrentSelectedTarget({
    ...current,
    loadingSummaryKeys: omitRecordKey(current.loadingSummaryKeys, targetKey),
  })
}

export function commitSummarySuccess(
  current: DiffPanelState,
  target: DiffTarget,
  targetKey: string,
  response: SuccessfulEnumerateResponse,
  requestId: number,
): DiffPanelState {
  if (current.loadingSummaryKeys[targetKey] !== requestId) return current

  const previousSummary = current.summariesByTargetKey[targetKey]
  const summary = createSummarySnapshot(target, targetKey, response, previousSummary)
  const loadingSummaryKeys = omitRecordKey(current.loadingSummaryKeys, targetKey)
  const next = pruneDiffCache(touchTargetCache({
    ...current,
    summariesByTargetKey: {
      ...current.summariesByTargetKey,
      [targetKey]: summary,
    },
    bodiesByTargetKey: pruneBodiesForSummary(current.bodiesByTargetKey, targetKey, summary.files),
    loadingSummaryKeys,
  }, targetKey))

  return syncCurrentSelectedTarget(next)
}

export function commitSummaryError(
  current: DiffPanelState,
  target: DiffTarget,
  response: FailedEnumerateResponse,
  requestId: number,
): DiffPanelState {
  return commitSummaryFailure(current, target, response.error || 'Unable to load diff.', requestId)
}

export function commitSummaryException(
  current: DiffPanelState,
  target: DiffTarget,
  error: unknown,
  requestId: number,
): DiffPanelState {
  return commitSummaryFailure(
    current,
    target,
    error instanceof Error ? error.message : 'Unable to load diff.',
    requestId,
  )
}

export function commitSummaryFailure(
  current: DiffPanelState,
  target: DiffTarget,
  message: string,
  requestId: number,
): DiffPanelState {
  const targetKey = makeTargetKey(target)
  if (current.loadingSummaryKeys[targetKey] !== requestId) return current

  const previousSummary = current.summariesByTargetKey[targetKey]
  const files = previousSummary?.files ?? []
  const summary = createSummarySnapshotFromFiles({
    target,
    targetKey,
    previousSummary,
    files,
    error: message,
    currentBranch: previousSummary?.currentBranch ?? null,
    baseBranch: previousSummary?.baseBranch ?? target.baseBranch,
    baseCommitOid: previousSummary?.baseCommitOid ?? null,
    mode: target.mode,
    changeVersion: previousSummary?.changeVersion ?? null,
  })
  const loadingSummaryKeys = omitRecordKey(current.loadingSummaryKeys, targetKey)
  const next = pruneDiffCache(touchTargetCache({
    ...current,
    summariesByTargetKey: {
      ...current.summariesByTargetKey,
      [targetKey]: summary,
    },
    loadingSummaryKeys,
  }, targetKey))

  return syncCurrentSelectedTarget(next)
}

export function patchSummarySuccess(
  current: DiffPanelState,
  target: DiffTarget,
  targetKey: string,
  response: SuccessfulPathSummaryResponse,
): DiffPanelState {
  const previousSummary = current.summariesByTargetKey[targetKey]
  if (!previousSummary) return current

  const changedPaths = new Set(response.files.map((file) => file.path))
  const nextFiles = previousSummary.files.filter((file) => {
    if (changedPaths.has(file.path)) return false
    return !response.removedPaths.some((removedPath) =>
      projectPathMatchesRequestedPath(file.path, removedPath)
    )
  })
  nextFiles.push(...response.files)

  const summary = createSummarySnapshotFromFiles({
    target,
    targetKey,
    previousSummary,
    files: sortSummaryFiles(nextFiles),
    error: null,
    currentBranch: response.currentBranch,
    baseBranch: response.baseBranch,
    baseCommitOid: response.baseCommitOid,
    mode: response.mode,
    changeVersion: response.changeVersion ?? null,
  })
  const next = pruneDiffCache(touchTargetCache({
    ...current,
    summariesByTargetKey: {
      ...current.summariesByTargetKey,
      [targetKey]: summary,
    },
    bodiesByTargetKey: pruneBodiesForSummary(current.bodiesByTargetKey, targetKey, summary.files),
  }, targetKey))

  return syncCurrentSelectedTarget(next)
}

export function createSummarySnapshot(
  target: DiffTarget,
  targetKey: string,
  response: SuccessfulEnumerateResponse,
  previousSummary: DiffSummarySnapshot | undefined,
): DiffSummarySnapshot {
  return createSummarySnapshotFromFiles({
    target,
    targetKey,
    previousSummary,
    files: response.files,
    error: null,
    currentBranch: response.currentBranch,
    baseBranch: response.baseBranch,
    baseCommitOid: response.baseCommitOid,
    mode: response.mode,
    changeVersion: response.changeVersion ?? null,
  })
}

export function createSummarySnapshotFromFiles({
  target,
  targetKey,
  previousSummary,
  files,
  error,
  currentBranch,
  baseBranch,
  baseCommitOid,
  mode,
  changeVersion,
}: {
  target: DiffTarget
  targetKey: string
  previousSummary: DiffSummarySnapshot | undefined
  files: ProjectGitBranchDiffEnumerateFile[]
  error: string | null
  currentBranch: string | null
  baseBranch: string | null
  baseCommitOid: string | null
  mode: ProjectGitDiffMode
  changeVersion: number | null
}): DiffSummarySnapshot {
  const mergedFiles = mergeSummaryFiles(previousSummary?.files ?? [], sortSummaryFiles(files))
  return {
    target,
    targetKey,
    files: mergedFiles,
    totals: calculateSummaryTotals(mergedFiles),
    partialTotals: mergedFiles.some(hasPartialSummaryTotals),
    hasChanges: mergedFiles.length > 0,
    error,
    currentBranch,
    baseBranch,
    baseCommitOid,
    mode,
    changeVersion,
    updatedAt: Date.now(),
  }
}

export function mergeSummaryFiles(
  previousFiles: ProjectGitBranchDiffEnumerateFile[],
  nextFiles: ProjectGitBranchDiffEnumerateFile[],
): ProjectGitBranchDiffEnumerateFile[] {
  const previousByIdentity = new Map(previousFiles.map((file) => [getSummaryFileIdentity(file), file]))
  return nextFiles.map((file) => {
    const previous = previousByIdentity.get(getSummaryFileIdentity(file))
    return previous && summaryFilesEqual(previous, file) ? previous : file
  })
}

function getSummaryFileIdentity(file: ProjectGitBranchDiffEnumerateFile): string {
  return `${file.path}|${file.status}`
}

function summaryFilesEqual(
  left: ProjectGitBranchDiffEnumerateFile,
  right: ProjectGitBranchDiffEnumerateFile,
): boolean {
  return left.revision === right.revision
    && left.additions === right.additions
    && left.deletions === right.deletions
    && left.hasLineStats === right.hasLineStats
    && left.baseBlobOid === right.baseBlobOid
    && left.currentBlobOid === right.currentBlobOid
    && left.isBinary === right.isBinary
    && (left.changedBytes ?? null) === (right.changedBytes ?? null)
    && (left.maxChangedLineBytes ?? null) === (right.maxChangedLineBytes ?? null)
    && Boolean(left.tooLarge) === Boolean(right.tooLarge)
    && patchHunkStatsEqual(left.patchHunkStats ?? null, right.patchHunkStats ?? null)
}

function patchHunkStatsEqual(
  left: ProjectGitBranchDiffEnumerateFile['patchHunkStats'] | null,
  right: ProjectGitBranchDiffEnumerateFile['patchHunkStats'] | null,
): boolean {
  if (left === right) return true
  if (!left || !right) return false
  return left.patchBytes === right.patchBytes
    && left.hunkCount === right.hunkCount
    && left.lineRowCount === right.lineRowCount
    && left.separatorCount === right.separatorCount
}

export function calculateSummaryTotals(files: ProjectGitBranchDiffEnumerateFile[]): DiffTotals {
  return files.reduce<DiffTotals>(
    (totals, file) => {
      if (!file.hasLineStats) return totals
      return {
        additions: totals.additions + file.additions,
        deletions: totals.deletions + file.deletions,
      }
    },
    { additions: 0, deletions: 0 },
  )
}

export function hasPartialSummaryTotals(file: ProjectGitBranchDiffEnumerateFile): boolean {
  return !file.hasLineStats && !file.isBinary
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

export function sortSummaryFiles(files: ProjectGitBranchDiffEnumerateFile[]): ProjectGitBranchDiffEnumerateFile[] {
  return [...files].sort((left, right) => {
    const statusOrder = getDiffStatusSortRank(left.status) - getDiffStatusSortRank(right.status)
    if (statusOrder !== 0) return statusOrder
    return normalizeProjectRelativePath(left.path).localeCompare(
      normalizeProjectRelativePath(right.path),
      undefined,
      { numeric: true, sensitivity: 'base' },
    )
  })
}

function normalizeProjectRelativePath(path: string): string {
  return path.trim().replace(/\\/g, '/').replace(/^\/+/, '')
}

function projectPathMatchesRequestedPath(filePath: string, requestedPath: string): boolean {
  const normalizedFilePath = normalizeProjectRelativePath(filePath)
  const normalizedRequestedPath = normalizeProjectRelativePath(requestedPath)
  return normalizedFilePath === normalizedRequestedPath
    || normalizedFilePath.startsWith(`${normalizedRequestedPath}/`)
}

export function syncCurrentSelectedTarget(state: DiffPanelState): DiffPanelState {
  if (!state.selectedTarget || !state.selectedTargetKey) return state
  return syncSelectedTargetState(state, state.selectedTarget, state.selectedTargetKey)
}

export function syncSelectedTargetState(
  state: DiffPanelState,
  target: DiffTarget,
  targetKey: string,
): DiffPanelState {
  const summary = state.summariesByTargetKey[targetKey]
  const loading = state.loadingSummaryKeys[targetKey] !== undefined

  if (!summary) {
    return {
      ...state,
      loading,
      hasLoaded: false,
      selectedTarget: target,
      selectedTargetKey: targetKey,
      loadedTarget: null,
      loadingTarget: loading ? target : null,
      files: [],
      hasChanges: false,
      error: null,
      currentBranch: null,
      baseBranch: target.baseBranch,
      baseCommitOid: null,
      mode: target.mode,
      changeVersion: null,
    }
  }

  const files = createFileEntries(
    summary.files,
    summary.mode,
    targetKey,
    state.bodiesByTargetKey[targetKey] ?? {},
    state.bodiesByRevisionKey,
  )

  return {
    ...state,
    loading,
    hasLoaded: true,
    selectedTarget: target,
    selectedTargetKey: targetKey,
    loadedTarget: summary.target,
    loadingTarget: loading ? target : null,
    files,
    hasChanges: summary.hasChanges,
    error: summary.error,
    currentBranch: summary.currentBranch,
    baseBranch: summary.baseBranch,
    baseCommitOid: summary.baseCommitOid,
    mode: summary.mode,
    changeVersion: summary.changeVersion,
  }
}

export function touchTargetCache(state: DiffPanelState, targetKey: string): DiffPanelState {
  const targetLruKeys = [
    ...state.targetLruKeys.filter((key) => key !== targetKey),
    targetKey,
  ]
  return {
    ...state,
    targetLruKeys,
  }
}

export function pruneDiffCache(state: DiffPanelState): DiffPanelState {
  const keptKeys = state.targetLruKeys.slice(-SUMMARY_CACHE_MAX_TARGETS)
  if (keptKeys.length === state.targetLruKeys.length) return state
  const allowedKeys = new Set(keptKeys)
  const summariesByTargetKey = filterRecordKeys(state.summariesByTargetKey, allowedKeys)
  const allowedRevisionBodyKeys = new Set(
    Object.values(summariesByTargetKey).flatMap((summary) =>
      summary.files.map((file) => makeRevisionBodyKey(file))
    ),
  )
  return {
    ...state,
    targetLruKeys: keptKeys,
    summariesByTargetKey,
    bodiesByTargetKey: filterRecordKeys(state.bodiesByTargetKey, allowedKeys),
    bodiesByRevisionKey: filterRecordKeys(state.bodiesByRevisionKey, allowedRevisionBodyKeys),
    loadingSummaryKeys: filterRecordKeys(state.loadingSummaryKeys, allowedKeys),
  }
}

export function pruneBodiesForSummary(
  bodiesByTargetKey: DiffPanelState['bodiesByTargetKey'],
  targetKey: string,
  files: ProjectGitBranchDiffEnumerateFile[],
): DiffPanelState['bodiesByTargetKey'] {
  const bodyMap = bodiesByTargetKey[targetKey]
  if (!bodyMap) return bodiesByTargetKey

  const allowedFamilies = new Set(files.map((file) => makeBodyFamilyKey(targetKey, file)))
  const nextBodyMap: Record<string, DiffBodySnapshot> = {}
  for (const [bodyKey, snapshot] of Object.entries(bodyMap)) {
    if (allowedFamilies.has(snapshot.bodyFamilyKey)) {
      nextBodyMap[bodyKey] = snapshot
    }
  }
  return {
    ...bodiesByTargetKey,
    [targetKey]: nextBodyMap,
  }
}

export function clearTransientBodySnapshots(
  bodiesByTargetKey: DiffPanelState['bodiesByTargetKey'],
): DiffPanelState['bodiesByTargetKey'] {
  let didChange = false
  const nextBodiesByTargetKey: DiffPanelState['bodiesByTargetKey'] = {}

  for (const [targetKey, bodyMap] of Object.entries(bodiesByTargetKey)) {
    const nextBodyMap: Record<string, DiffBodySnapshot> = {}
    for (const [bodyKey, snapshot] of Object.entries(bodyMap)) {
      if (snapshot.load.kind === 'loading') {
        didChange = true
        continue
      }
      nextBodyMap[bodyKey] = snapshot
    }
    nextBodiesByTargetKey[targetKey] = nextBodyMap
  }

  return didChange ? nextBodiesByTargetKey : bodiesByTargetKey
}

function filterRecordKeys<T>(record: Record<string, T>, allowedKeys: Set<string>): Record<string, T> {
  const next: Record<string, T> = {}
  for (const [key, value] of Object.entries(record)) {
    if (allowedKeys.has(key)) next[key] = value
  }
  return next
}

function omitRecordKey<T>(record: Record<string, T>, omittedKey: string): Record<string, T> {
  const next = { ...record }
  delete next[omittedKey]
  return next
}

export function createFileEntries(
  files: ProjectGitBranchDiffEnumerateFile[],
  mode: ProjectGitDiffMode,
  targetKey: string,
  bodySnapshots: Record<string, DiffBodySnapshot>,
  revisionBodySnapshots: Record<string, DiffBodySnapshot>,
): FileEntry[] {
  const autoLoadFileIndexes = selectAutoLoadFileIndexes(files)
  return files.map((file, fileIndex) => {
    const load = selectFileLoadState(file, mode, targetKey, bodySnapshots, revisionBodySnapshots, {
      shouldAutoLoadBody: autoLoadFileIndexes.has(fileIndex),
    })
    return {
      ...file,
      mode,
      key: makeFileKey(file, mode),
      exactBodyKey: makeExactBodyKey(targetKey, file),
      revisionBodyKey: makeRevisionBodyKey(file),
      bodyFamilyKey: makeBodyFamilyKey(targetKey, file),
      bodyMetadata: getBodyMetadata(load),
      load,
    }
  })
}

export function selectFileLoadState(
  file: ProjectGitBranchDiffEnumerateFile,
  mode: ProjectGitDiffMode,
  targetKey: string,
  bodySnapshots: Record<string, DiffBodySnapshot>,
  revisionBodySnapshots: Record<string, DiffBodySnapshot>,
  options: {
    shouldAutoLoadBody: boolean
  },
): FileLoadState {
  const exactBodyKey = makeExactBodyKey(targetKey, file)
  const exactBody = bodySnapshots[exactBodyKey]
  if (exactBody) return exactBody.load

  const revisionBody = canReuseRevisionBody(file)
    ? revisionBodySnapshots[makeRevisionBodyKey(file)]
    : undefined
  if (revisionBody && isReusableBodyLoad(revisionBody.load)) {
    return revisionBody.load
  }

  const bodyFamilyKey = makeBodyFamilyKey(targetKey, file)
  const familyBody = Object.values(bodySnapshots).find((snapshot) =>
    snapshot.bodyFamilyKey === bodyFamilyKey
    && snapshot.load.kind === 'ready'
    && snapshot.fileKey !== makeFileKey(file, mode)
  )
  if (familyBody?.load.kind === 'ready') {
    return { kind: 'refreshing', metadata: familyBody.load.metadata }
  }

  return determineInitialLoadState(file, options)
}

function canReuseRevisionBody(file: ProjectGitBranchDiffEnumerateFile): boolean {
  return Boolean(
    file.currentBlobOid
      || (file.status === 'deleted' && file.baseBlobOid)
      || file.isBinary,
  )
}

function isReusableBodyLoad(load: FileLoadState): boolean {
  return load.kind === 'ready'
    || load.kind === 'binary'
    || load.kind === 'too-large'
}

function getBodyMetadata(load: FileLoadState): FileDiffMetadata | null {
  return load.kind === 'ready' || load.kind === 'refreshing'
    ? load.metadata
    : null
}

export function determineInitialLoadState(
  file: ProjectGitBranchDiffEnumerateFile,
  {
    shouldAutoLoadBody,
  }: {
    shouldAutoLoadBody: boolean
  },
): FileLoadState {
  if (file.isBinary) return { kind: 'binary' }
  if (file.tooLarge) {
    return createSummaryBlockedLoadState(file)
  }
  if (!file.hasLineStats) {
    return { kind: 'deferred', reason: 'unknown-size', canLoad: true }
  }

  const changedLines = file.additions + file.deletions
  if (changedLines > CODEX_HARD_FILE_CHANGED_LINE_LIMIT) {
    return createHardFileLimitLoadState({
      changedLines,
      changedBytes: file.changedBytes ?? null,
      maxChangedLineBytes: file.maxChangedLineBytes ?? null,
    })
  }
  if (willExceedAutoPreviewByteLimit(file)) {
    return { kind: 'deferred', reason: 'content-size', canLoad: true }
  }
  if (shouldAutoLoadBody) {
    return { kind: 'pending' }
  }

  if (changedLines > MEDIUM_DIFF_CHANGED_LINE_LIMIT) {
    return { kind: 'deferred', reason: 'large-file', canLoad: true }
  }
  if (changedLines > AUTO_LOAD_MAX_CHANGED_LINES_PER_FILE) {
    return { kind: 'deferred', reason: 'medium-file', canLoad: true }
  }

  return { kind: 'deferred', reason: 'manual-load', canLoad: true }
}

export function createSummaryBlockedLoadState(file: ProjectGitBranchDiffEnumerateFile): FileLoadState {
  if (file.renderBlockReason === 'directory' || isDirectorySummaryEntry(file)) {
    return {
      kind: 'too-large',
      reason: 'directory',
      canLoad: false,
      title: 'Folder not shown',
      message: 'Folders are listed as changed paths, but are not rendered as one diff.',
    }
  }

  return createHardFileLimitLoadState({
    changedLines: file.hasLineStats ? file.additions + file.deletions : null,
    changedBytes: file.changedBytes ?? null,
    maxChangedLineBytes: file.maxChangedLineBytes ?? null,
  })
}

export function createHardFileLimitLoadState(metrics: {
  changedLines: number | null
  changedBytes: number | null
  maxChangedLineBytes: number | null
}): FileLoadState {
  return {
    kind: 'too-large',
    reason: 'hard-file-limit',
    canLoad: false,
    title: 'Diff too large',
    message: getHardFileLimitMessage(metrics),
  }
}

function isDirectorySummaryEntry(file: ProjectGitBranchDiffEnumerateFile): boolean {
  return file.status === 'added'
    && file.path.endsWith('/')
    && file.additions === 0
    && file.deletions === 0
    && file.changedBytes === null
}

function getHardFileLimitMessage(metrics: {
  changedLines: number | null
  changedBytes: number | null
  maxChangedLineBytes: number | null
}): string {
  if (metrics.changedBytes !== null && metrics.changedBytes > CODEX_HARD_FILE_CHANGED_BYTE_LIMIT) {
    return `Changed content is ${formatBytes(metrics.changedBytes)}, above the ${formatBytes(CODEX_HARD_FILE_CHANGED_BYTE_LIMIT)} render limit.`
  }
  if (
    metrics.maxChangedLineBytes !== null
    && metrics.maxChangedLineBytes > CODEX_HARD_FILE_MAX_CHANGED_LINE_BYTE_LIMIT
  ) {
    return `A changed line is ${formatBytes(metrics.maxChangedLineBytes)}, above the ${formatBytes(CODEX_HARD_FILE_MAX_CHANGED_LINE_BYTE_LIMIT)} render limit.`
  }
  if (metrics.changedLines !== null && metrics.changedLines > CODEX_HARD_FILE_CHANGED_LINE_LIMIT) {
    return `Changed lines exceed the ${CODEX_HARD_FILE_CHANGED_LINE_LIMIT.toLocaleString()} line render limit.`
  }

  return 'Diff content exceeds the renderer limit.'
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  }
  if (bytes >= 1024) {
    return `${Math.round(bytes / 1024).toLocaleString()} KB`
  }
  return `${bytes.toLocaleString()} B`
}

export function selectAutoLoadFileIndexes(files: ProjectGitBranchDiffEnumerateFile[]): Set<number> {
  const selectedIndexes = new Set<number>()

  for (
    let pageStartIndex = 0;
    pageStartIndex < files.length;
    pageStartIndex += PROJECT_GIT_DIFF_RENDERED_FILE_PAGE_SIZE
  ) {
    let selectedFileCount = 0
    let selectedChangedLines = 0
    const pageEndIndex = Math.min(pageStartIndex + PROJECT_GIT_DIFF_RENDERED_FILE_PAGE_SIZE, files.length)

    for (let fileIndex = pageStartIndex; fileIndex < pageEndIndex; fileIndex += 1) {
      if (selectedFileCount >= AUTO_LOAD_MAX_FILES_PER_RENDERED_PAGE) break

      const file = files[fileIndex]
      if (!file || !isAutoLoadCandidate(file)) continue

      const changedLines = getChangedLineCount(file)
      if (selectedChangedLines + changedLines > AUTO_LOAD_MAX_CHANGED_LINES_PER_RENDERED_PAGE) continue

      selectedIndexes.add(fileIndex)
      selectedFileCount += 1
      selectedChangedLines += changedLines
    }
  }

  return selectedIndexes
}

function isAutoLoadCandidate(file: ProjectGitBranchDiffEnumerateFile): boolean {
  if (file.isBinary || file.tooLarge || !file.hasLineStats) return false
  if (willExceedAutoPreviewByteLimit(file)) return false
  return getChangedLineCount(file) <= AUTO_LOAD_MAX_CHANGED_LINES_PER_FILE
}

function getChangedLineCount(file: Pick<ProjectGitBranchDiffEnumerateFile, 'additions' | 'deletions'>): number {
  return file.additions + file.deletions
}

function willExceedAutoPreviewByteLimit(file: ProjectGitBranchDiffEnumerateFile): boolean {
  const byteCount = file.patchHunkStats?.patchBytes ?? file.changedBytes ?? null
  return byteCount !== null && byteCount > AUTO_LOAD_MAX_CONTENT_BYTES
}

export function makeFileBodyBatchKey(target: DiffTarget): string {
  return makeTargetKey(target)
}

type SummaryMetrics = {
  fileCount: number
  knownChangedLines: number
  knownChangedBytes: number
}

export function calculateSummaryMetrics(files: ProjectGitBranchDiffEnumerateFile[]): SummaryMetrics {
  return files.reduce<SummaryMetrics>(
    (metrics, file) => ({
      fileCount: metrics.fileCount + 1,
      knownChangedLines: metrics.knownChangedLines + (file.hasLineStats ? getChangedLineCount(file) : 0),
      knownChangedBytes: metrics.knownChangedBytes + (file.changedBytes ?? 0),
    }),
    { fileCount: 0, knownChangedLines: 0, knownChangedBytes: 0 },
  )
}

export function isLargeSummary(metrics: SummaryMetrics): boolean {
  return metrics.fileCount > CODEX_LARGE_DIFF_FILE_COUNT_LIMIT
    || metrics.knownChangedLines > CODEX_LARGE_DIFF_CHANGED_LINE_LIMIT
    || metrics.knownChangedBytes > CODEX_LARGE_DIFF_CHANGED_BYTE_LIMIT
}

type RenderedDiffMetrics = {
  changedLines: number
  changedBytes: number
  maxChangedLineBytes: number
}

export function calculateRenderedDiffMetrics(file: FileDiffMetadata): RenderedDiffMetrics {
  let changedLines = 0
  let changedBytes = 0
  let maxChangedLineBytes = 0

  const addLine = (line: string | undefined) => {
    const bytes = getUtf8ByteLength(line ?? '')
    changedBytes += bytes
    maxChangedLineBytes = Math.max(maxChangedLineBytes, bytes)
  }

  for (const hunk of file.hunks) {
    for (const content of hunk.hunkContent) {
      if (content.type === 'context') continue
      changedLines += content.additions + content.deletions

      for (
        let deletionIndex = content.deletionLineIndex;
        deletionIndex < content.deletionLineIndex + content.deletions;
        deletionIndex += 1
      ) {
        addLine(file.deletionLines[deletionIndex])
      }
      for (
        let additionIndex = content.additionLineIndex;
        additionIndex < content.additionLineIndex + content.additions;
        additionIndex += 1
      ) {
        addLine(file.additionLines[additionIndex])
      }
    }
  }

  return { changedLines, changedBytes, maxChangedLineBytes }
}

export function isHardFileLimitExceeded(metrics: RenderedDiffMetrics): boolean {
  return metrics.changedLines > CODEX_HARD_FILE_CHANGED_LINE_LIMIT
    || metrics.changedBytes > CODEX_HARD_FILE_CHANGED_BYTE_LIMIT
    || metrics.maxChangedLineBytes > CODEX_HARD_FILE_MAX_CHANGED_LINE_BYTE_LIMIT
}

export type ParseFileDiff = (
  oldFile: FileContents,
  newFile: FileContents,
) => FileDiffMetadata | Promise<FileDiffMetadata>

export type ParseFilePatch = (
  patch: string,
  name: string,
  cacheKey: string,
) => FileDiffMetadata | Promise<FileDiffMetadata>

// Sanity ceiling for parsing a single file's patch. Hard render limits reject
// far below this post-parse; the ceiling only protects the parse worker from
// pathological context inflation (unified context lines are not "changed"
// content, so they evade the changed-bytes limits until after parsing).
const PATCH_PARSE_CEILING_BYTES = 48 * 1024 * 1024

export async function loadFileEntry(
  projectPath: string,
  target: FileEntry,
  options: {
    automatic: boolean
    parseDiff?: ParseFileDiff
    parsePatch?: ParseFilePatch
  },
  fetchFile: () => Promise<ProjectGitBranchDiffFileResponse>,
  traceProjectGit: TraceProjectGit = () => undefined,
): Promise<FileLoadState> {
  const startedAt = performance.now()
  traceProjectGit('file-load:start', {
    projectPath,
    path: target.path,
    mode: target.mode,
    status: target.status,
    automatic: options.automatic,
  })
  try {
    const response = await fetchFile()

    if (!response.success) {
      traceProjectGit('file-load:error-response', {
        projectPath,
        path: target.path,
        elapsedMs: Math.round(performance.now() - startedAt),
        message: response.error,
      })
      return {
        kind: 'error',
        message: response.error || 'Failed to load file diff.',
      }
    }

    if (response.isBinary) {
      traceProjectGit('file-load:binary', {
        projectPath,
        path: target.path,
        elapsedMs: Math.round(performance.now() - startedAt),
      })
      return { kind: 'binary' }
    }

    let metadata: FileDiffMetadata
    let loadedBytes: number
    if (typeof response.patch === 'string') {
      // Patch path: git already computed the hunks; payload and parse cost
      // scale with change size, not file size.
      const patchBytes = getUtf8ByteLength(response.patch)
      loadedBytes = patchBytes
      if (options.automatic && patchBytes > AUTO_LOAD_MAX_CONTENT_BYTES) {
        traceProjectGit('file-load:auto-size-paused', {
          projectPath,
          path: target.path,
          elapsedMs: Math.round(performance.now() - startedAt),
          patchBytes,
        })
        return { kind: 'deferred', reason: 'content-size', canLoad: true }
      }
      if (patchBytes > PATCH_PARSE_CEILING_BYTES) {
        traceProjectGit('file-load:too-large', {
          projectPath,
          path: target.path,
          elapsedMs: Math.round(performance.now() - startedAt),
          preParse: true,
          patchBytes,
        })
        return createHardFileLimitLoadState({
          changedLines: null,
          changedBytes: patchBytes,
          maxChangedLineBytes: null,
        })
      }
      metadata = await (options.parsePatch ?? parsePatchToMetadata)(
        response.patch,
        target.path,
        `project-git-patch:${target.key}`,
      )
    } else {
      const baseContent = response.baseContent ?? ''
      const currentContent = response.currentContent ?? ''
      const baseBytes = getUtf8ByteLength(baseContent)
      const currentBytes = getUtf8ByteLength(currentContent)
      loadedBytes = baseBytes + currentBytes
      if (options.automatic && loadedBytes > AUTO_LOAD_MAX_CONTENT_BYTES) {
        traceProjectGit('file-load:auto-size-paused', {
          projectPath,
          path: target.path,
          elapsedMs: Math.round(performance.now() - startedAt),
          contentBytes: loadedBytes,
        })
        return { kind: 'deferred', reason: 'content-size', canLoad: true }
      }

      const guaranteedHardLimit = findGuaranteedHardLimitMetrics(
        baseContent,
        currentContent,
        baseBytes,
        currentBytes,
      )
      if (guaranteedHardLimit) {
        traceProjectGit('file-load:too-large', {
          projectPath,
          path: target.path,
          elapsedMs: Math.round(performance.now() - startedAt),
          preParse: true,
          changedLines: guaranteedHardLimit.changedLines,
          changedBytes: guaranteedHardLimit.changedBytes,
          maxChangedLineBytes: guaranteedHardLimit.maxChangedLineBytes,
        })
        return createHardFileLimitLoadState(guaranteedHardLimit)
      }

      const oldFile: FileContents = {
        name: target.path,
        contents: baseContent,
        cacheKey: response.baseBlobOid ?? `${target.key}:base:none`,
      }
      const newFile: FileContents = {
        name: target.path,
        contents: currentContent,
        cacheKey: target.currentBlobOid ?? `${target.key}:current:${currentContent.length}`,
      }
      metadata = await (options.parseDiff ?? parseDiffFromFile)(oldFile, newFile)
    }
    const renderMetrics = calculateRenderedDiffMetrics(metadata)
    if (isHardFileLimitExceeded(renderMetrics)) {
      traceProjectGit('file-load:too-large', {
        projectPath,
        path: target.path,
        elapsedMs: Math.round(performance.now() - startedAt),
        changedLines: renderMetrics.changedLines,
        changedBytes: renderMetrics.changedBytes,
        maxChangedLineBytes: renderMetrics.maxChangedLineBytes,
      })
      return createHardFileLimitLoadState({
        changedLines: renderMetrics.changedLines,
        changedBytes: renderMetrics.changedBytes,
        maxChangedLineBytes: renderMetrics.maxChangedLineBytes,
      })
    }

    const load: FileLoadState = {
      kind: 'ready',
      metadata,
    }
    traceProjectGit('file-load:ready', {
      projectPath,
      path: target.path,
      elapsedMs: Math.round(performance.now() - startedAt),
      loadedBytes,
      viaPatch: typeof response.patch === 'string',
    })
    return load
  } catch (error) {
    traceProjectGit('file-load:error', {
      projectPath,
      path: target.path,
      elapsedMs: Math.round(performance.now() - startedAt),
      message: error instanceof Error ? error.message : String(error),
    })
    return {
      kind: 'error',
      message: error instanceof Error ? error.message : 'Failed to load file diff.',
    }
  }
}

// Slack between cheap pre-parse measurements and the exact post-parse metrics
// (line terminators are counted here but not in rendered-line bytes, etc.).
// Rejection must only fire when the post-parse check is guaranteed to reject.
const PRE_PARSE_LINE_SLACK = 2
const PRE_PARSE_BYTE_SLACK = 256 * 1024

/**
 * Cheap pre-parse screen for files that `isHardFileLimitExceeded` is
 * guaranteed to reject after parsing. Parsing is O(content) on this thread,
 * so refusing obviously-oversized content here avoids paying a multi-MB parse
 * just to discard its result. Returns `null` whenever the outcome is not
 * provable from content sizes alone — those files go through the real parse.
 */
export function findGuaranteedHardLimitMetrics(
  baseContent: string,
  currentContent: string,
  baseBytes: number,
  currentBytes: number,
): {
  changedLines: number | null
  changedBytes: number | null
  maxChangedLineBytes: number | null
} | null {
  // One side empty: every line of the other side is a changed line, so its
  // measurements are lower bounds on the changed metrics.
  if (baseContent.length === 0 || currentContent.length === 0) {
    const content = baseContent.length === 0 ? currentContent : baseContent
    const bytes = baseContent.length === 0 ? currentBytes : baseBytes
    if (content.length === 0) return null

    const { lineCount, maxLineChars } = measureContentLines(content)
    if (lineCount - PRE_PARSE_LINE_SLACK > CODEX_HARD_FILE_CHANGED_LINE_LIMIT) {
      return { changedLines: lineCount, changedBytes: bytes, maxChangedLineBytes: null }
    }
    if (bytes - lineCount - PRE_PARSE_BYTE_SLACK > CODEX_HARD_FILE_CHANGED_BYTE_LIMIT) {
      return { changedLines: null, changedBytes: bytes, maxChangedLineBytes: null }
    }
    // UTF-16 length is a lower bound on UTF-8 byte length.
    if (maxLineChars - PRE_PARSE_LINE_SLACK > CODEX_HARD_FILE_MAX_CHANGED_LINE_BYTE_LIMIT) {
      return { changedLines: null, changedBytes: null, maxChangedLineBytes: maxLineChars }
    }
    return null
  }

  // Both sides present: unchanged lines contribute equally to both sides, so
  // any net growth/shrinkage must live on changed lines. If the net byte
  // delta alone exceeds the changed-bytes limit (with slack covering line
  // terminators), the parse outcome is already decided.
  const byteDelta = Math.abs(currentBytes - baseBytes)
  if (byteDelta - PRE_PARSE_BYTE_SLACK > CODEX_HARD_FILE_CHANGED_BYTE_LIMIT) {
    return { changedLines: null, changedBytes: byteDelta, maxChangedLineBytes: null }
  }

  const lineDelta = Math.abs(countContentLines(currentContent) - countContentLines(baseContent))
  if (lineDelta - PRE_PARSE_LINE_SLACK > CODEX_HARD_FILE_CHANGED_LINE_LIMIT) {
    return { changedLines: lineDelta, changedBytes: null, maxChangedLineBytes: null }
  }

  return null
}

function measureContentLines(content: string): { lineCount: number; maxLineChars: number } {
  let lineCount = 0
  let maxLineChars = 0
  let start = 0
  while (start <= content.length) {
    const newlineIndex = content.indexOf('\n', start)
    const end = newlineIndex === -1 ? content.length : newlineIndex
    lineCount += 1
    maxLineChars = Math.max(maxLineChars, end - start)
    if (newlineIndex === -1) break
    start = newlineIndex + 1
  }
  return { lineCount, maxLineChars }
}

function countContentLines(content: string): number {
  let lineCount = 1
  let start = 0
  while (true) {
    const newlineIndex = content.indexOf('\n', start)
    if (newlineIndex === -1) return lineCount
    lineCount += 1
    start = newlineIndex + 1
  }
}

export function makeFileKey(file: ProjectGitBranchDiffEnumerateFile, mode: ProjectGitDiffMode): string {
  // Cache-friendly per file: oids change iff content does.
  return `${mode}|${makeFileEntryRevision(file)}`
}

export function makeFileEntryRevision(file: ProjectGitBranchDiffEnumerateFile): string {
  return file.revision ?? [
    file.path,
    file.status,
    file.baseBlobOid ?? 'null',
    file.currentBlobOid ?? 'null',
    file.additions,
    file.deletions,
    file.isBinary ? 'binary' : 'text',
  ].join(':')
}

export function getUtf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength
}

type FileLoadUpdate = {
  fileKey: string
  load: FileLoadState
}

export function updateFileLoad(state: DiffPanelState, fileKey: string, load: FileLoadState): DiffPanelState {
  return updateFileLoads(state, [{ fileKey, load }])
}

export function updateFileLoads(state: DiffPanelState, updates: FileLoadUpdate[]): DiffPanelState {
  const targetKey = state.selectedTargetKey
  if (!targetKey) return state

  let bodyMap = state.bodiesByTargetKey[targetKey] ?? {}
  let bodiesByRevisionKey = state.bodiesByRevisionKey
  let didChange = false

  for (const update of updates) {
    const target = state.files.find((file) => file.key === update.fileKey)
    if (!target) continue

    const existing = bodyMap[target.exactBodyKey]
    if (existing?.load === update.load) continue

    const bodySnapshot: DiffBodySnapshot = {
      fileKey: update.fileKey,
      exactBodyKey: target.exactBodyKey,
      revisionBodyKey: target.revisionBodyKey,
      bodyFamilyKey: target.bodyFamilyKey,
      load: update.load,
      updatedAt: Date.now(),
    }

    bodyMap = {
      ...bodyMap,
      [target.exactBodyKey]: bodySnapshot,
    }
    didChange = true

    if (canReuseRevisionBody(target) && isReusableBodyLoad(update.load)) {
      bodiesByRevisionKey = {
        ...bodiesByRevisionKey,
        [target.revisionBodyKey]: bodySnapshot,
      }
    }
  }

  if (!didChange) return state

  return syncCurrentSelectedTarget({
    ...state,
    bodiesByTargetKey: {
      ...state.bodiesByTargetKey,
      [targetKey]: bodyMap,
    },
    bodiesByRevisionKey,
  })
}

export function summarizeDiffLineStats(files: FileEntry[]): { totals: DiffTotals; partialTotals: boolean } {
  let additions = 0
  let deletions = 0
  let partialTotals = false
  for (const file of files) {
    if (file.hasLineStats) {
      additions += file.additions
      deletions += file.deletions
    } else if (file.load.kind !== 'binary') {
      partialTotals = true
    }
  }
  return { totals: { additions, deletions }, partialTotals }
}

export function hasDiffTotals(totals: DiffTotals): boolean {
  return totals.additions > 0 || totals.deletions > 0
}
