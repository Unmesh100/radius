import * as React from 'react'
import type {
  ProjectGitBranchDiffEnumerateResponse,
  ProjectGitBranchDiffEnumerateFile,
  ProjectGitBranchDiffFileResponse,
  ProjectGitChangedEvent,
  ProjectGitDiffMode,
} from '@shared/project-git/contracts'
import type {
  BranchOptionsState,
  DiffPanelState,
  DiffTarget,
  DiffTotals,
  FileEntry,
  FileLoadState,
  ProjectGitDiffTurnFile,
} from '../lib/project-git-diff-panel-types'
import { parseFileDiffOffThread, parseFilePatchOffThread } from '../lib/project-git-diff-parse-client'
import {
  AUTO_LOAD_MAX_CONCURRENT_FILE_BODIES,
  EMPTY_BRANCH_OPTIONS_STATE,
  EMPTY_STATE,
  beginLoadingState,
  summarizeDiffLineStats,
  calculateSummaryMetrics,
  clearSummaryRefresh,
  commitSummaryError,
  commitSummaryException,
  commitSummarySuccess,
  createDiffTarget,
  diffTargetsEqual,
  getUtf8ByteLength,
  hasDiffTotals,
  isLargeSummary,
  loadFileEntry,
  makeFileBodyBatchKey,
  makeTargetKey,
  patchSummarySuccess,
  syncSelectedTargetState,
  updateFileLoad,
  updateFileLoads,
} from '../lib/project-git-diff-data-state'
import { acquireProjectGitChangeWatch } from '../../state/project-git-watch-registry'

const FILE_BODY_BATCH_DELAY_MS = 16
const AUTO_RELOAD_FILE_LIMIT = 500
const AUTO_RELOAD_DIFF_PANEL = import.meta.env.VITE_INSPECTOR_PROJECT_GIT_AUTO_RELOAD === '1'
const PROJECT_GIT_TRACE_ENABLED = import.meta.env.VITE_INSPECTOR_PROJECT_GIT_TRACE === '1'
const PROJECT_GIT_DIFF_DEBUG_ENABLED =
  PROJECT_GIT_TRACE_ENABLED ||
  import.meta.env?.VITE_INSPECTOR_PROJECT_GIT_DIFF_DEBUG === '1'

function traceProjectGit(event: string, details: Record<string, unknown> = {}) {
  if (!PROJECT_GIT_TRACE_ENABLED) return
  console.info('[project-git:diff-data]', event, details)
}

function logDiffDebug(event: string, details: Record<string, unknown> = {}) {
  if (!PROJECT_GIT_DIFF_DEBUG_ENABLED) return
  console.info('[project-git:diff-debug]', event, details)
  void (window as Window & {
    browserShell?: {
      debugLog?: (payload: {
        runId: string
        hypothesisId: string
        location: string
        message: string
        data: Record<string, unknown>
      }) => Promise<boolean>
    }
  }).browserShell?.debugLog?.({
    runId: 'project-git-diff-restore-v2',
    hypothesisId: 'diffs-restore-hook',
    location: event,
    message: event,
    data: details,
  }).catch(() => undefined)
}

type PendingFileBodyRequest = {
  fileKey: string
  target: FileEntry
  resolve: (response: ProjectGitBranchDiffFileResponse) => void
  reject: (error: Error) => void
}

type FileBodyBatchState = {
  key: string | null
  target: DiffTarget | null
  timeoutId: number | null
  requests: Map<string, PendingFileBodyRequest>
}

type NormalizedTurnFallbackFile = ProjectGitDiffTurnFile & {
  path: string
  status: ProjectGitBranchDiffEnumerateFile['status']
  patch: string | null
  revision: string
}

function normalizeTurnFilePath(
  value: string | null | undefined,
  targetProjectPath: string,
): string | null {
  const normalizedProjectPath = targetProjectPath.trim().replace(/\\/g, '/').replace(/\/+$/, '')
  const normalizedPath = value?.trim().replace(/\\/g, '/') ?? ''
  const projectRelativePath = normalizedProjectPath && normalizedPath.startsWith(`${normalizedProjectPath}/`)
    ? normalizedPath.slice(normalizedProjectPath.length + 1)
    : normalizedPath.replace(/^\/+/, '')
  if (
    !projectRelativePath ||
    projectRelativePath === '.' ||
    projectRelativePath === '..' ||
    projectRelativePath.startsWith('../')
  ) return null
  return projectRelativePath
}

function hashString(value: string): string {
  let hash = 0
  for (let index = 0; index < value.length; index += 1) {
    hash = ((hash << 5) - hash + value.charCodeAt(index)) | 0
  }
  return Math.abs(hash).toString(16)
}

function patchPathLabel(path: string, prefix: 'a' | 'b'): string {
  return `${prefix}/${path.replace(/\t/g, ' ')}`
}

function normalizePatchLines(content: string): string[] {
  const trimmedFinalNewline = content.endsWith('\n') ? content.slice(0, -1) : content
  return trimmedFinalNewline.split('\n')
}

function lineNumberedDisplayDiffBody(content: string): { lines: string[]; firstChangedLine?: number } | null {
  const lines: string[] = []
  let firstChangedLine: number | undefined
  for (const line of normalizePatchLines(content)) {
    const match = /^([+-])\s*(\d+)(?:\s(.*))?$/.exec(line)
    if (!match) continue
    const lineNumber = Number.parseInt(match[2] ?? '', 10)
    if (!Number.isFinite(lineNumber)) continue
    firstChangedLine ??= lineNumber
    lines.push(`${match[1]}${match[3] ?? ''}`)
  }
  return lines.length > 0 ? { lines, firstChangedLine } : null
}

function createFallbackPatch(file: ProjectGitDiffTurnFile & { path: string }): string | null {
  const diffContent = typeof file.diffContent === 'string' ? file.diffContent.trimEnd() : ''
  if (!diffContent) return null
  if (/^diff --git /m.test(diffContent)) return `${diffContent}\n`

  const status = fallbackStatusForFile(file)
  const oldPath = status === 'added' ? '/dev/null' : patchPathLabel(file.path, 'a')
  const newPath = status === 'deleted' ? '/dev/null' : patchPathLabel(file.path, 'b')
  const lineNumberedBody = lineNumberedDisplayDiffBody(diffContent)
  const lines = lineNumberedBody?.lines ?? normalizePatchLines(diffContent)
  const hasFileHeaders = lines.some((line) => line.startsWith('--- ')) && lines.some((line) => line.startsWith('+++ '))
  const hasHunkHeader = lines.some((line) => line.startsWith('@@'))
  const bodyLines = hasHunkHeader ? lines : [
    fallbackHunkHeader(file, lines, lineNumberedBody?.firstChangedLine),
    ...lines,
  ]
  const header = [
    `diff --git ${patchPathLabel(file.path, 'a')} ${patchPathLabel(file.path, 'b')}`,
    ...(status === 'added' ? ['new file mode 100644'] : []),
    ...(status === 'deleted' ? ['deleted file mode 100644'] : []),
    ...(hasFileHeaders ? [] : [`--- ${oldPath}`, `+++ ${newPath}`]),
  ]
  return [...header, ...bodyLines, ''].join('\n')
}

function fallbackHunkHeader(file: ProjectGitDiffTurnFile, lines: string[], firstLineHint?: number): string {
  const contextLines = lines.filter((line) => line && !line.startsWith('+') && !line.startsWith('-')).length
  const removedBodyLines = lines.filter((line) => line.startsWith('-')).length
  const addedBodyLines = lines.filter((line) => line.startsWith('+')).length
  const oldCount = Math.max(0, (removedBodyLines || file.deletions) + contextLines)
  const newCount = Math.max(0, (addedBodyLines || file.additions) + contextLines)
  const firstChangedLine = typeof firstLineHint === 'number' && Number.isFinite(firstLineHint)
    ? Math.max(1, Math.floor(firstLineHint))
    : typeof file.firstChangedLine === 'number' && Number.isFinite(file.firstChangedLine)
      ? Math.max(1, Math.floor(file.firstChangedLine))
      : 1
  if (file.additions > 0 && file.deletions === 0) {
    const oldStart = firstChangedLine === 1 ? 0 : firstChangedLine - 1
    return `@@ -${oldStart},0 +${firstChangedLine},${Math.max(1, newCount)} @@`
  }
  if (file.deletions > 0 && file.additions === 0) {
    return `@@ -${firstChangedLine},${Math.max(1, oldCount)} +${firstChangedLine},0 @@`
  }
  return `@@ -${firstChangedLine},${Math.max(1, oldCount)} +${firstChangedLine},${Math.max(1, newCount)} @@`
}

function fallbackStatusForFile(file: Pick<ProjectGitDiffTurnFile, 'additions' | 'deletions'>): ProjectGitBranchDiffEnumerateFile['status'] {
  if (file.additions > 0 && file.deletions === 0) return 'added'
  if (file.deletions > 0 && file.additions === 0) return 'deleted'
  return 'modified'
}

function normalizeTurnFallbackFiles(
  files: ProjectGitDiffTurnFile[] | null | undefined,
  targetProjectPath: string,
): NormalizedTurnFallbackFile[] {
  if (!Array.isArray(files)) return []
  return files.flatMap((file) => {
    const fileProjectPath = file.projectPath?.trim() || null
    if (fileProjectPath && fileProjectPath !== targetProjectPath) return []
    const path = normalizeTurnFilePath(file.path, targetProjectPath)
    if (!path) return []
    const normalized = {
      path,
      additions: Number.isFinite(file.additions) ? file.additions : 0,
      deletions: Number.isFinite(file.deletions) ? file.deletions : 0,
      ...(typeof file.diffContent === 'string' ? { diffContent: file.diffContent } : {}),
      ...(typeof file.displayDiffContent === 'string' ? { displayDiffContent: file.displayDiffContent } : {}),
      ...(typeof file.firstChangedLine === 'number' && Number.isFinite(file.firstChangedLine)
        ? { firstChangedLine: file.firstChangedLine }
        : {}),
    }
    const patch = createFallbackPatch(normalized)
    return [{
      ...normalized,
      status: fallbackStatusForFile(normalized),
      patch,
      revision: `turn-summary:${path}:${normalized.additions}:${normalized.deletions}:${hashString(patch ?? normalized.diffContent ?? '')}`,
    }]
  })
}

function turnFallbackSignature(files: NormalizedTurnFallbackFile[]): string {
  return files.map((file) => `${file.path}:${file.revision}`).join('|')
}

function fallbackEnumerateFile(file: NormalizedTurnFallbackFile): ProjectGitBranchDiffEnumerateFile {
  return {
    path: file.path,
    status: file.status,
    additions: file.additions,
    deletions: file.deletions,
    hasLineStats: true,
    baseBlobOid: null,
    currentBlobOid: null,
    isBinary: false,
    revision: file.revision,
    changedBytes: file.patch ? getUtf8ByteLength(file.patch) : null,
    maxChangedLineBytes: null,
    patchHunkStats: null,
    firstChangedLine: file.firstChangedLine ?? null,
  }
}

function mergeTurnEnumerateWithFallback(
  target: DiffTarget,
  response: ProjectGitBranchDiffEnumerateResponse,
  fallbackFiles: NormalizedTurnFallbackFile[],
): ProjectGitBranchDiffEnumerateResponse {
  if (target.kind !== 'turn' || fallbackFiles.length === 0) return response
  const fallbackSummaries = fallbackFiles.map(fallbackEnumerateFile)
  if (response.success || response.errorType !== 'turn-not-found') return response
  logDiffDebug('hook:turn-fallback-enumerate', {
    projectPath: target.projectPath,
    conversationId: target.conversationId,
    turnId: target.turnId,
    source: 'transcript-fallback',
    fileCount: fallbackSummaries.length,
  })
  return {
    success: true,
    projectPath: target.projectPath,
    isGitRepository: true,
    mode: target.mode,
    currentBranch: null,
    baseBranch: null,
    baseCommitOid: null,
    files: fallbackSummaries,
  }
}

function fallbackFileResponse(
  projectPath: string,
  file: NormalizedTurnFallbackFile,
  mode: ProjectGitDiffMode,
): ProjectGitBranchDiffFileResponse | null {
  if (!file.patch) return null
  return {
    success: true,
    projectPath,
    path: file.path,
    mode,
    baseBlobOid: null,
    patch: file.patch,
    baseContent: null,
    currentContent: null,
    isBinary: false,
    displayDiff: file.displayDiffContent ?? null,
    firstChangedLine: file.firstChangedLine ?? null,
  }
}

export function useProjectGitDiffData({
  projectPath,
  initialDiffMode,
  initialBaseBranch,
  conversationId,
  turnId,
  turnFiles,
  onInitialContentReady,
}: {
  projectPath: string
  initialDiffMode?: ProjectGitDiffMode | null
  initialBaseBranch?: string | null
  conversationId?: string | null
  turnId?: string | null
  turnFiles?: ProjectGitDiffTurnFile[]
  onInitialContentReady?: () => void
}) {
  const [state, setState] = React.useState<DiffPanelState>(EMPTY_STATE)
  const [branchOptionsState, setBranchOptionsState] =
    React.useState<BranchOptionsState>(EMPTY_BRANCH_OPTIONS_STATE)
  const [requestedBaseBranch, setRequestedBaseBranch] =
    React.useState<{ projectPath: string, branch: string } | null>(() => {
      const normalizedBaseBranch = initialBaseBranch?.trim()
      return normalizedBaseBranch ? { projectPath, branch: normalizedBaseBranch } : null
    })
  const [selectedDiffMode, setSelectedDiffMode] =
    React.useState<ProjectGitDiffMode>(() =>
      initialDiffMode === 'staged' || initialDiffMode === 'unstaged' ? initialDiffMode : 'branch'
    )
  const [hasStartedLoad, setHasStartedLoad] = React.useState(false)
  const requestIdRef = React.useRef(0)
  const branchRequestIdRef = React.useRef(0)
  const activeBranchEnumerateRequestIdRef = React.useRef<string | null>(null)
  const isDiffReloadingRef = React.useRef(false)
  const reloadAgainAfterCurrentRef = React.useRef(false)
  const loadDiffRef = React.useRef<(() => Promise<void>) | null>(null)
  const patchSummaryRef = React.useRef<((event: ProjectGitChangedEvent) => Promise<boolean>) | null>(null)
  // Fetches in flight, keyed by file key. Cleared when we start a fresh load.
  const inflightRef = React.useRef(new Map<string, Promise<void>>())
  const autoLoadQueueRef = React.useRef<string[]>([])
  const autoLoadActiveKeysRef = React.useRef(new Set<string>())
  const fileBodyBatchRef = React.useRef<FileBodyBatchState>({
    key: null,
    target: null,
    timeoutId: null,
    requests: new Map(),
  })
  const automaticLoadCommitFrameRef = React.useRef<number | null>(null)
  const pendingAutomaticLoadCommitsRef = React.useRef(new Map<string, FileLoadState>())
  const initialContentReadyRef = React.useRef(false)
  const stateRef = React.useRef(state)
  const selectedBaseBranch =
    requestedBaseBranch?.projectPath === projectPath ? requestedBaseBranch.branch : null
  const inputConversationId = conversationId?.trim() || null
  const inputTurnId = turnId?.trim() || null
  const normalizedTurnFallbackFiles = React.useMemo(
    () => normalizeTurnFallbackFiles(turnFiles, projectPath),
    [projectPath, turnFiles],
  )
  const normalizedTurnFallbackSignature = React.useMemo(
    () => turnFallbackSignature(normalizedTurnFallbackFiles),
    [normalizedTurnFallbackFiles],
  )
  const fallbackTurnScopeId = normalizedTurnFallbackSignature
    ? `fallback:${normalizedTurnFallbackSignature}`
    : null
  const [clearedTurnScopeId, setClearedTurnScopeId] = React.useState<string | null>(() =>
    initialDiffMode ? inputTurnId ?? fallbackTurnScopeId : null,
  )
  const hasJournalTurnIdentity = Boolean(inputConversationId && inputTurnId)
  const normalizedTurnId = hasJournalTurnIdentity && clearedTurnScopeId !== inputTurnId ? inputTurnId : null
  const turnFallbackActive = !hasJournalTurnIdentity &&
    fallbackTurnScopeId !== null &&
    clearedTurnScopeId !== fallbackTurnScopeId
  const turnDiffActive = Boolean(normalizedTurnId || turnFallbackActive)
  const turnFallbackFilesRef = React.useRef(normalizedTurnFallbackFiles)
  const requestedTarget = React.useMemo(
    (): DiffTarget => turnDiffActive
      ? {
          kind: 'turn',
          projectPath,
          conversationId: inputConversationId,
          mode: 'branch',
          baseBranch: null,
          turnId: normalizedTurnId,
        }
      : createDiffTarget(
        projectPath,
        selectedDiffMode,
        selectedDiffMode === 'branch' ? selectedBaseBranch : null,
      ),
    [inputConversationId, normalizedTurnId, projectPath, selectedBaseBranch, selectedDiffMode, turnDiffActive],
  )
  const requestedTargetRef = React.useRef(requestedTarget)

  React.useEffect(() => {
    turnFallbackFilesRef.current = normalizedTurnFallbackFiles
    logDiffDebug('hook:fallback-files', {
      projectPath,
      turnId: normalizedTurnId,
      fallbackFileCount: normalizedTurnFallbackFiles.length,
      fallbackSignature: normalizedTurnFallbackSignature,
    })
  }, [normalizedTurnFallbackFiles, normalizedTurnFallbackSignature, normalizedTurnId, projectPath])

  React.useEffect(() => {
    requestedTargetRef.current = requestedTarget
  }, [requestedTarget])

  const cancelActiveBranchEnumerate = React.useCallback(() => {
    const requestId = activeBranchEnumerateRequestIdRef.current
    if (!requestId) return
    activeBranchEnumerateRequestIdRef.current = null
    void window.browserShell?.projectGit?.branchDiffCancel?.({ requestId }).catch(() => {})
  }, [])

  React.useEffect(() => {
    stateRef.current = state
  }, [state])

  const clearPendingAutomaticLoadCommits = React.useCallback(() => {
    if (automaticLoadCommitFrameRef.current !== null) {
      window.cancelAnimationFrame(automaticLoadCommitFrameRef.current)
      automaticLoadCommitFrameRef.current = null
    }
    pendingAutomaticLoadCommitsRef.current.clear()
  }, [])

  const flushPendingAutomaticLoadCommits = React.useCallback(() => {
    automaticLoadCommitFrameRef.current = null
    const updates = Array.from(
      pendingAutomaticLoadCommitsRef.current,
      ([fileKey, load]) => ({ fileKey, load }),
    )
    pendingAutomaticLoadCommitsRef.current.clear()
    if (updates.length === 0) return
    setState((current) => updateFileLoads(current, updates))
  }, [])

  const queueAutomaticLoadCommit = React.useCallback((fileKey: string, load: FileLoadState) => {
    pendingAutomaticLoadCommitsRef.current.set(fileKey, load)
    if (automaticLoadCommitFrameRef.current !== null) return
    automaticLoadCommitFrameRef.current = window.requestAnimationFrame(flushPendingAutomaticLoadCommits)
  }, [flushPendingAutomaticLoadCommits])

  const clearFileBodyBatch = React.useCallback((reason = 'Diff target changed.') => {
    const batch = fileBodyBatchRef.current
    if (batch.timeoutId !== null) {
      window.clearTimeout(batch.timeoutId)
    }
    for (const pending of batch.requests.values()) {
      pending.reject(new Error(reason))
    }
    fileBodyBatchRef.current = {
      key: null,
      target: null,
      timeoutId: null,
      requests: new Map(),
    }
  }, [])

  const flushFileBodyBatch = React.useCallback(() => {
    const batch = fileBodyBatchRef.current
    const target = batch.target
    const pendingRequests = Array.from(batch.requests.values())
    if (batch.timeoutId !== null) {
      window.clearTimeout(batch.timeoutId)
    }
    fileBodyBatchRef.current = {
      key: null,
      target: null,
      timeoutId: null,
      requests: new Map(),
    }
    if (!target || pendingRequests.length === 0) return

    let batchPromise: Promise<{ success: boolean; files: ProjectGitBranchDiffFileResponse[]; error?: string }>
    try {
      const files = pendingRequests.map((pending) => ({
        path: pending.target.path,
        mode: pending.target.mode,
        baseBlobOid: pending.target.baseBlobOid,
        currentBlobOid: pending.target.currentBlobOid,
      }))
      const loadedState = stateRef.current
      const snapshotBaseCommitOid =
        diffTargetsEqual(loadedState.loadedTarget, target) ? loadedState.baseCommitOid : null
      batchPromise = target.kind === 'turn'
        ? target.turnId
          ? window.browserShell.projectGit.turnDiffFiles({
          projectPath: target.projectPath,
          conversationId: target.conversationId ?? '',
          turnId: target.turnId,
          files,
        }).then((response) => {
          if (!response.success && response.errorType === 'turn-conversation-mismatch') return response
          const fallbackByPath = new Map(turnFallbackFilesRef.current.map((file) => [file.path, file]))
          if (fallbackByPath.size === 0) return response
          return {
            ...response,
            success: true,
            files: files.map((file, index) => {
              const existing = response.files[index]
              if (existing?.success) return existing
              if (existing?.errorType === 'turn-conversation-mismatch') return existing
              const path = normalizeTurnFilePath(file.path, target.projectPath) ?? file.path
              const fallback = fallbackByPath.get(path)
              const fallbackResponse = fallback
                ? fallbackFileResponse(target.projectPath, fallback, file.mode ?? target.mode)
                : null
              return fallbackResponse ?? existing ?? {
                success: false,
                projectPath: target.projectPath,
                path,
                mode: file.mode ?? target.mode,
                baseBlobOid: file.baseBlobOid ?? null,
                patch: null,
                baseContent: null,
                currentContent: null,
                isBinary: false,
                error: 'Failed to load file diff.',
                errorType: 'git-command-failed',
              }
            }),
          }
        })
          : Promise.resolve({
            success: true,
            files: files.map((file) => {
              const path = normalizeTurnFilePath(file.path, target.projectPath) ?? file.path
              const fallback = turnFallbackFilesRef.current.find((candidate) => candidate.path === path)
              const fallbackResponse = fallback
                ? fallbackFileResponse(target.projectPath, fallback, file.mode ?? target.mode)
                : null
              return fallbackResponse ?? {
                success: false,
                projectPath: target.projectPath,
                path,
                mode: file.mode ?? target.mode,
                baseBlobOid: file.baseBlobOid ?? null,
                patch: null,
                baseContent: null,
                currentContent: null,
                isBinary: false,
                error: 'No fallback diff content for this file.',
                errorType: 'git-command-failed',
              }
            }),
          })
        : typeof window.browserShell.projectGit.branchDiffFiles === 'function'
        ? window.browserShell.projectGit.branchDiffFiles({
          projectPath: target.projectPath,
          files,
          baseCommitOid: snapshotBaseCommitOid,
        })
        : Promise.all(files.map((file) =>
          window.browserShell.projectGit.branchDiffFile({
            projectPath: target.projectPath,
            ...file,
          })
        )).then((responses) => ({
          success: true,
          files: responses,
        }))
    } catch (error) {
      const normalizedError = error instanceof Error ? error : new Error(String(error))
      pendingRequests.forEach((pending) => pending.reject(normalizedError))
      return
    }

    void batchPromise.then((response) => {
      pendingRequests.forEach((pending, index) => {
        const fileResponse = response.files[index]
        if (fileResponse) {
          pending.resolve(fileResponse)
          return
        }
        pending.reject(new Error(response.success ? 'Failed to load file diff.' : response.error))
      })
    }).catch((error) => {
      const normalizedError = error instanceof Error ? error : new Error(String(error))
      pendingRequests.forEach((pending) => pending.reject(normalizedError))
    })
  }, [])

  const requestBatchedFileBody = React.useCallback((
    target: DiffTarget,
    file: FileEntry,
  ): Promise<ProjectGitBranchDiffFileResponse> => new Promise((resolve, reject) => {
    const key = makeFileBodyBatchKey(target)
    const batch = fileBodyBatchRef.current
    if (batch.key !== null && batch.key !== key) {
      clearFileBodyBatch()
    }

    const nextBatch = fileBodyBatchRef.current
    const existing = nextBatch.requests.get(file.key)
    if (existing) {
      existing.reject(new Error('Superseded by a newer file diff request.'))
    }
    nextBatch.key = key
    nextBatch.target = target
    nextBatch.requests.set(file.key, {
      fileKey: file.key,
      target: file,
      resolve,
      reject,
    })
    if (nextBatch.timeoutId === null) {
      nextBatch.timeoutId = window.setTimeout(flushFileBodyBatch, FILE_BODY_BATCH_DELAY_MS)
    }
  }), [clearFileBodyBatch, flushFileBodyBatch])

  // A project switch restarts the initial-content lifecycle — adjusted
  // during render instead of synced in an effect, so no frame commits with
  // the previous project's load progress.
  const loadLifecycleIdentity = `${projectPath}\0${inputConversationId ?? ''}\0${normalizedTurnId ?? ''}\0${normalizedTurnFallbackSignature}`
  const [loadLifecycleTargetIdentity, setLoadLifecycleTargetIdentity] = React.useState(loadLifecycleIdentity)
  if (loadLifecycleTargetIdentity !== loadLifecycleIdentity) {
    setLoadLifecycleTargetIdentity(loadLifecycleIdentity)
    initialContentReadyRef.current = false
    setHasStartedLoad(false)
  }

  React.useEffect(() => () => {
    cancelActiveBranchEnumerate()
    clearFileBodyBatch('Diff panel unmounted.')
    clearPendingAutomaticLoadCommits()
  }, [cancelActiveBranchEnumerate, clearFileBodyBatch, clearPendingAutomaticLoadCommits])

  const loadDiff = React.useCallback(async () => {
    if (!projectPath) {
      setState(EMPTY_STATE)
      return
    }

    const target = requestedTarget
    const requestId = ++requestIdRef.current
    cancelActiveBranchEnumerate()
    const branchEnumerateRequestId = target.kind === 'turn'
      ? null
      : `project-git-diff-${requestId}-${Date.now()}`
    if (branchEnumerateRequestId) {
      activeBranchEnumerateRequestIdRef.current = branchEnumerateRequestId
    }
    isDiffReloadingRef.current = true
    reloadAgainAfterCurrentRef.current = false
    clearFileBodyBatch()
    clearPendingAutomaticLoadCommits()
    inflightRef.current = new Map()
    autoLoadQueueRef.current = []
    autoLoadActiveKeysRef.current = new Set()
    setHasStartedLoad(true)
    setState((current) => beginLoadingState(current, target, requestId))
    const startedAt = performance.now()
    traceProjectGit('load:start', {
      requestId,
      projectPath: target.projectPath,
      mode: target.mode,
      baseBranch: target.baseBranch,
    })
    logDiffDebug('hook:load:start', {
      requestId,
      target,
      requestedTarget,
      fallbackSignature: normalizedTurnFallbackSignature,
    })

    try {
      const response: ProjectGitBranchDiffEnumerateResponse = target.kind === 'turn'
        ? target.turnId
          ? await window.browserShell.projectGit.turnDiffEnumerate({
          projectPath: target.projectPath,
          conversationId: target.conversationId ?? '',
          turnId: target.turnId,
        }).then((turnResponse): ProjectGitBranchDiffEnumerateResponse => turnResponse.success
          ? {
              success: true,
              projectPath: turnResponse.projectPath,
              isGitRepository: true,
              mode: target.mode,
              currentBranch: null,
              baseBranch: null,
              baseCommitOid: null,
              files: turnResponse.files,
            }
          : {
              success: false,
              projectPath: turnResponse.projectPath,
              isGitRepository: turnResponse.isGitRepository,
              mode: target.mode,
              currentBranch: null,
              baseBranch: null,
              baseCommitOid: null,
              files: [],
              error: turnResponse.error,
              errorType: turnResponse.errorType,
            }).then((response) => mergeTurnEnumerateWithFallback(target, response, turnFallbackFilesRef.current))
          : mergeTurnEnumerateWithFallback(target, {
            success: false,
            projectPath: target.projectPath,
            isGitRepository: true,
            mode: target.mode,
            currentBranch: null,
            baseBranch: null,
            baseCommitOid: null,
            files: [],
            error: 'No saved turn id for this review.',
            errorType: 'turn-not-found',
          }, turnFallbackFilesRef.current)
        : await window.browserShell.projectGit.branchDiffEnumerate({
          projectPath: target.projectPath,
          mode: target.mode,
          baseBranch: target.baseBranch,
          requestId: branchEnumerateRequestId ?? undefined,
          includeHunkStats: false,
        })
      if (requestId !== requestIdRef.current || !diffTargetsEqual(target, requestedTargetRef.current)) return

      traceProjectGit('load:enumerate-response', {
        requestId,
        target,
        success: response.success,
        fileCount: response.success ? response.files.length : 0,
        error: response.success ? null : response.error,
        elapsedMs: Math.round(performance.now() - startedAt),
      })
      logDiffDebug('hook:load:enumerate-response', {
        requestId,
        target,
        success: response.success,
        fileCount: response.success ? response.files.length : 0,
        currentBranch: response.success ? response.currentBranch : null,
        baseBranch: response.success ? response.baseBranch : null,
        error: response.success ? null : response.error,
        elapsedMs: Math.round(performance.now() - startedAt),
      })

      if (!response.success) {
        setState((current) => commitSummaryError(current, target, response, requestId))
        return
      }

      const targetKey = makeTargetKey(target)
      const summaryMetrics = calculateSummaryMetrics(response.files)

      traceProjectGit('load:headers-ready', {
        requestId,
        target,
        fileCount: response.files.length,
        largeSummary: isLargeSummary(summaryMetrics),
        knownChangedLines: summaryMetrics.knownChangedLines,
        knownChangedBytes: summaryMetrics.knownChangedBytes,
        elapsedMs: Math.round(performance.now() - startedAt),
      })
      logDiffDebug('hook:load:commit-success', {
        requestId,
        targetKey,
        fileCount: response.files.length,
        elapsedMs: Math.round(performance.now() - startedAt),
      })

      setState((current) => commitSummarySuccess(current, target, targetKey, response, requestId))
    } catch (error) {
      if (requestId !== requestIdRef.current || !diffTargetsEqual(target, requestedTargetRef.current)) return
      traceProjectGit('load:error', {
        requestId,
        target,
        elapsedMs: Math.round(performance.now() - startedAt),
        message: error instanceof Error ? error.message : String(error),
      })
      logDiffDebug('hook:load:error', {
        requestId,
        target,
        elapsedMs: Math.round(performance.now() - startedAt),
        message: error instanceof Error ? error.message : String(error),
      })
      setState((current) => commitSummaryException(current, target, error, requestId))
    } finally {
      if (
        branchEnumerateRequestId &&
        activeBranchEnumerateRequestIdRef.current === branchEnumerateRequestId
      ) {
        activeBranchEnumerateRequestIdRef.current = null
      }
      if (requestId === requestIdRef.current) {
        isDiffReloadingRef.current = false
        if (reloadAgainAfterCurrentRef.current) {
          reloadAgainAfterCurrentRef.current = false
          void loadDiff()
        }
      }
    }
  }, [
    cancelActiveBranchEnumerate,
    clearFileBodyBatch,
    clearPendingAutomaticLoadCommits,
    normalizedTurnFallbackSignature,
    projectPath,
    requestedTarget,
  ])

  React.useEffect(() => {
    loadDiffRef.current = loadDiff
  }, [loadDiff])

  const loadBranchOptions = React.useCallback(async () => {
    if (turnDiffActive) {
      setBranchOptionsState(EMPTY_BRANCH_OPTIONS_STATE)
      return
    }
    if (!projectPath) {
      setBranchOptionsState(EMPTY_BRANCH_OPTIONS_STATE)
      return
    }

    const requestId = ++branchRequestIdRef.current
    setBranchOptionsState((current) => ({ ...current, loading: true, error: null }))
    logDiffDebug('hook:branches:start', { requestId, projectPath })

    try {
      const response = await window.browserShell.projectGit.status({ projectPath })
      if (requestId !== branchRequestIdRef.current) return
      logDiffDebug('hook:branches:response', {
        requestId,
        success: response.success,
        isGitRepository: response.isGitRepository,
        currentBranch: response.success ? response.currentBranch : null,
        defaultBranch: response.success ? response.defaultBranch : null,
        branchCount: response.success ? response.branches.length : null,
        error: response.success ? null : response.error,
      })

      if (!response.success || !response.isGitRepository) {
        setBranchOptionsState({
          loading: false,
          branches: [],
          currentBranch: null,
          defaultBranch: null,
          error: response.success ? 'Folder is not inside a git repository.' : response.error,
        })
        return
      }

      setBranchOptionsState({
        loading: false,
        branches: response.branches,
        currentBranch: response.currentBranch,
        defaultBranch: response.defaultBranch,
        error: null,
      })
    } catch (error) {
      if (requestId !== branchRequestIdRef.current) return
      logDiffDebug('hook:branches:error', {
        requestId,
        message: error instanceof Error ? error.message : 'Unable to load branches.',
      })
      setBranchOptionsState({
        loading: false,
        branches: [],
        currentBranch: null,
        defaultBranch: null,
        error: error instanceof Error ? error.message : 'Unable to load branches.',
      })
    }
  }, [projectPath, turnDiffActive])

  const patchSummaryForChangedPaths = React.useCallback(async (event: ProjectGitChangedEvent): Promise<boolean> => {
    const paths = Array.isArray(event.paths) ? event.paths : []
    if (paths.length === 0) return false

    const current = stateRef.current
    const target = current.loadedTarget
    const targetKey = current.selectedTargetKey
    if (!target || !targetKey) return false
    if (target.kind === 'turn') return false
    if (!current.summariesByTargetKey[targetKey]) return false
    if (!diffTargetsEqual(target, requestedTargetRef.current)) return false

    const requestId = ++requestIdRef.current
    setState((previous) => syncSelectedTargetState({
      ...previous,
      loadingSummaryKeys: {
        ...previous.loadingSummaryKeys,
        [targetKey]: requestId,
      },
      loadingTarget: target,
    }, target, targetKey))

    try {
      const response = await window.browserShell.projectGit.branchDiffPathSummary({
        projectPath: target.projectPath,
        mode: target.mode,
        baseBranch: target.baseBranch,
        paths,
      })
      if (requestIdRef.current !== requestId) return true
      if (!response.success) {
        setState((previous) => clearSummaryRefresh(previous, targetKey, requestId))
        return false
      }
      setState((previous) =>
        patchSummarySuccess(
          clearSummaryRefresh(previous, targetKey, requestId),
          target,
          targetKey,
          response,
        )
      )
      return true
    } catch {
      if (requestIdRef.current === requestId) {
        setState((previous) => clearSummaryRefresh(previous, targetKey, requestId))
      }
      return false
    }
  }, [])

  React.useEffect(() => {
    patchSummaryRef.current = patchSummaryForChangedPaths
  }, [patchSummaryForChangedPaths])

  useProjectGitAutoReload({
    projectPath,
    enabled: AUTO_RELOAD_DIFF_PANEL
      && requestedTarget.kind === 'project'
      && diffTargetsEqual(state.loadedTarget, requestedTarget)
      && state.files.length > 0
      && state.files.length <= AUTO_RELOAD_FILE_LIMIT,
    isDiffReloadingRef,
    loadDiffRef,
    patchSummaryRef,
    reloadAgainAfterCurrentRef,
  })

  React.useEffect(() => {
    void loadDiff()
  }, [loadDiff, normalizedTurnFallbackSignature])

  React.useEffect(() => {
    void loadBranchOptions()
  }, [loadBranchOptions])

  React.useEffect(() => {
    if (!onInitialContentReady) return undefined
    if (!hasStartedLoad || state.loading || initialContentReadyRef.current) return undefined
    const hasRenderableContent = state.files.length === 0
      || state.files.some((file) =>
        file.load.kind === 'ready'
        || file.load.kind === 'refreshing'
        || file.load.kind === 'pending'
        || file.load.kind === 'deferred'
        || file.load.kind === 'too-large'
        || file.load.kind === 'binary'
        || file.load.kind === 'error'
      )
    if (!state.error && !hasRenderableContent) return undefined

    initialContentReadyRef.current = true
    traceProjectGit('initial-content-ready:schedule', {
      projectPath,
      fileCount: state.files.length,
      hasError: Boolean(state.error),
    })
    let frameOne = 0
    let frameTwo = 0

    frameOne = window.requestAnimationFrame(() => {
      frameTwo = window.requestAnimationFrame(() => {
        onInitialContentReady()
      })
    })

    return () => {
      window.cancelAnimationFrame(frameOne)
      window.cancelAnimationFrame(frameTwo)
    }
  }, [hasStartedLoad, onInitialContentReady, projectPath, state.error, state.files, state.loading])

  const refreshDiffPanel = React.useCallback(() => {
    void loadDiff()
    void loadBranchOptions()
  }, [loadBranchOptions, loadDiff])

  const selectBaseBranch = React.useCallback((branchName: string) => {
    if (turnDiffActive) return
    if (!projectPath) return
    const target = createDiffTarget(projectPath, 'branch', branchName)
    cancelActiveBranchEnumerate()
    const requestId = ++requestIdRef.current
    clearFileBodyBatch()
    clearPendingAutomaticLoadCommits()
    inflightRef.current = new Map()
    autoLoadQueueRef.current = []
    autoLoadActiveKeysRef.current = new Set()
    setState((current) => beginLoadingState(current, target, requestId))
    setRequestedBaseBranch({ projectPath, branch: branchName })
  }, [cancelActiveBranchEnumerate, clearFileBodyBatch, clearPendingAutomaticLoadCommits, projectPath, turnDiffActive])

  const selectDiffMode = React.useCallback((mode: ProjectGitDiffMode | 'last-turn') => {
    if (mode === 'last-turn') {
      if (!hasJournalTurnIdentity && !fallbackTurnScopeId) return
      cancelActiveBranchEnumerate()
      const target: DiffTarget = {
        kind: 'turn',
        projectPath,
        conversationId: inputConversationId,
        mode: 'branch',
        baseBranch: null,
        turnId: hasJournalTurnIdentity ? inputTurnId : null,
      }
      const requestId = ++requestIdRef.current
      clearFileBodyBatch()
      clearPendingAutomaticLoadCommits()
      inflightRef.current = new Map()
      autoLoadQueueRef.current = []
      autoLoadActiveKeysRef.current = new Set()
      setState((current) => beginLoadingState(current, target, requestId))
      setClearedTurnScopeId(null)
      setSelectedDiffMode('branch')
      return
    }
    const target = createDiffTarget(
      projectPath,
      mode,
      mode === 'branch' ? selectedBaseBranch : null,
    )
    cancelActiveBranchEnumerate()
    const requestId = ++requestIdRef.current
    clearFileBodyBatch()
    clearPendingAutomaticLoadCommits()
    inflightRef.current = new Map()
    autoLoadQueueRef.current = []
    autoLoadActiveKeysRef.current = new Set()
    setState((current) => beginLoadingState(current, target, requestId))
    const activeTurnScopeId = hasJournalTurnIdentity ? inputTurnId : fallbackTurnScopeId
    if (activeTurnScopeId) setClearedTurnScopeId(activeTurnScopeId)
    setSelectedDiffMode(mode)
  }, [cancelActiveBranchEnumerate, clearFileBodyBatch, clearPendingAutomaticLoadCommits, fallbackTurnScopeId, hasJournalTurnIdentity, inputConversationId, inputTurnId, projectPath, selectedBaseBranch])

  const drainAutoLoadQueueRef = React.useRef<() => void>(() => undefined)
  const startFileLoad = React.useCallback((fileKey: string, target: FileEntry, automatic: boolean) => {
    const requestId = requestIdRef.current
    const loadTarget = stateRef.current.loadedTarget
    if (!loadTarget) return
    if (inflightRef.current.has(fileKey)) return

    if (automatic) {
      autoLoadActiveKeysRef.current.add(fileKey)
    }

    if (!automatic && target.load.kind !== 'refreshing') {
      setState((current) =>
        updateFileLoad(
          current,
          fileKey,
          target.load.kind === 'deferred'
            ? { kind: 'loading', reason: target.load.reason }
            : { kind: 'loading' },
        ),
      )
    }

    const promise = loadFileEntry(
      projectPath,
      target,
      { automatic, parseDiff: parseFileDiffOffThread, parsePatch: parseFilePatchOffThread },
      () => requestBatchedFileBody(loadTarget, target),
      traceProjectGit,
    )
      .then((load) => {
        // Stale request: a refresh happened while we were fetching.
        if (requestId !== requestIdRef.current || !diffTargetsEqual(loadTarget, requestedTargetRef.current)) return
        if (automatic) {
          queueAutomaticLoadCommit(fileKey, load)
          return
        }
        setState((current) => updateFileLoad(current, fileKey, load))
      })
      .catch((error) => {
        if (requestId !== requestIdRef.current || !diffTargetsEqual(loadTarget, requestedTargetRef.current)) return
        const load: FileLoadState = {
          kind: 'error',
          message: error instanceof Error ? error.message : 'Failed to load file diff.',
        }
        if (automatic) {
          queueAutomaticLoadCommit(fileKey, load)
          return
        }
        setState((current) => updateFileLoad(current, fileKey, load))
      })
      .finally(() => {
        inflightRef.current.delete(fileKey)
        if (automatic) {
          autoLoadActiveKeysRef.current.delete(fileKey)
          drainAutoLoadQueueRef.current()
        }
      })

    inflightRef.current.set(fileKey, promise)
  }, [projectPath, queueAutomaticLoadCommit, requestBatchedFileBody])

  const drainAutoLoadQueue = React.useCallback(() => {
    const current = stateRef.current
    if (current.loading) return
    if (!diffTargetsEqual(current.loadedTarget, requestedTargetRef.current)) return

    while (
      autoLoadActiveKeysRef.current.size < AUTO_LOAD_MAX_CONCURRENT_FILE_BODIES
      && autoLoadQueueRef.current.length > 0
    ) {
      const nextFileKey = autoLoadQueueRef.current.shift()
      if (!nextFileKey || inflightRef.current.has(nextFileKey)) continue
      const target = current.files.find((file) => file.key === nextFileKey)
      if (!target || target.load.kind !== 'pending') continue
      startFileLoad(nextFileKey, target, true)
    }
  }, [startFileLoad])

  React.useEffect(() => {
    drainAutoLoadQueueRef.current = drainAutoLoadQueue
  }, [drainAutoLoadQueue])

  // Lazy per-file fetch: kicked off when a card mounts (it's in the
  // virtualized window) or when a previously-failed entry is retried.
  const requestFileLoad = React.useCallback((fileKey: string) => {
    stateRef.current = state
    if (state.loading) return
    if (!diffTargetsEqual(state.loadedTarget, requestedTarget)) return
    if (inflightRef.current.has(fileKey)) return

    const target = state.files.find((file) => file.key === fileKey)
    if (!target) return
    if (
      target.load.kind === 'loading'
      || target.load.kind === 'ready'
      || target.load.kind === 'binary'
      || target.load.kind === 'too-large'
    ) return
    if (target.load.kind === 'deferred' && !target.load.canLoad) return

    if (target.load.kind === 'refreshing') {
      startFileLoad(fileKey, target, true)
      return
    }

    if (target.load.kind === 'pending') {
      if (!autoLoadQueueRef.current.includes(fileKey)) {
        autoLoadQueueRef.current.push(fileKey)
      }
      drainAutoLoadQueue()
      return
    }

    startFileLoad(fileKey, target, false)
  }, [
    drainAutoLoadQueue,
    requestedTarget,
    startFileLoad,
    state,
  ])

  const requestedTargetKey = makeTargetKey(requestedTarget)
  const hasLoadedSelectedTarget = Boolean(state.summariesByTargetKey[requestedTargetKey])
    && diffTargetsEqual(state.selectedTarget, requestedTarget)
  const isLoadingSelectedTarget = Boolean(state.loadingSummaryKeys[requestedTargetKey])
    && diffTargetsEqual(state.loadingTarget, requestedTarget)

  return {
    branchOptionsState,
    hasLoadedSelectedTarget,
    isLoadingSelectedTarget,
    loadBranchOptions,
    refreshDiffPanel,
    requestFileLoad,
    requestedTarget,
    selectBaseBranch,
    selectDiffMode,
    selectedBaseBranch,
    selectedDiffMode,
    state,
    turnDiffActive: requestedTarget.kind === 'turn',
    turnDiffAvailable: Boolean(hasJournalTurnIdentity || fallbackTurnScopeId),
  }
}

export function useDiffHeaderTotals(files: FileEntry[]): {
  totals: DiffTotals
  hasTotals: boolean
  partialTotals: boolean
} {
  const { totals: rawTotals, partialTotals } = React.useMemo(() => summarizeDiffLineStats(files), [files])
  const hasRawTotals = hasDiffTotals(rawTotals)

  // While a refresh has totals pending, keep showing the last settled totals
  // — held as state adjusted during render, not synced through an effect.
  const [lastVisibleTotals, setLastVisibleTotals] = React.useState<DiffTotals>({ additions: 0, deletions: 0 })
  if (
    (hasRawTotals || !partialTotals)
    && (lastVisibleTotals.additions !== rawTotals.additions
      || lastVisibleTotals.deletions !== rawTotals.deletions)
  ) {
    setLastVisibleTotals(rawTotals)
  }

  const totals = partialTotals && !hasRawTotals && hasDiffTotals(lastVisibleTotals)
    ? lastVisibleTotals
    : rawTotals

  return {
    totals,
    hasTotals: hasDiffTotals(totals),
    partialTotals,
  }
}

function useProjectGitAutoReload({
  projectPath,
  enabled,
  isDiffReloadingRef,
  loadDiffRef,
  patchSummaryRef,
  reloadAgainAfterCurrentRef,
}: {
  projectPath: string
  enabled: boolean
  isDiffReloadingRef: React.MutableRefObject<boolean>
  loadDiffRef: React.MutableRefObject<(() => Promise<void>) | null>
  patchSummaryRef: React.MutableRefObject<((event: ProjectGitChangedEvent) => Promise<boolean>) | null>
  reloadAgainAfterCurrentRef: React.MutableRefObject<boolean>
}) {
  const autoReloadTimerRef = React.useRef<number | null>(null)

  const clearAutoReloadTimer = React.useCallback(() => {
    if (!autoReloadTimerRef.current) return
    window.clearTimeout(autoReloadTimerRef.current)
    autoReloadTimerRef.current = null
  }, [])

  const scheduleAutoReload = React.useCallback((event: ProjectGitChangedEvent) => {
    if (isDiffReloadingRef.current) {
      reloadAgainAfterCurrentRef.current = true
      return
    }

    clearAutoReloadTimer()
    autoReloadTimerRef.current = window.setTimeout(() => {
      autoReloadTimerRef.current = null
      if (isDiffReloadingRef.current) {
        reloadAgainAfterCurrentRef.current = true
        return
      }
      const runReload = async () => {
        const hasPathSummary = Array.isArray(event.paths) && event.paths.length > 0
        if (hasPathSummary && patchSummaryRef.current) {
          isDiffReloadingRef.current = true
          const handled = await patchSummaryRef.current(event).catch(() => false)
          isDiffReloadingRef.current = false
          if (handled) {
            if (reloadAgainAfterCurrentRef.current) {
              reloadAgainAfterCurrentRef.current = false
              void loadDiffRef.current?.()
            }
            return
          }
        }
        void loadDiffRef.current?.()
      }
      void runReload()
    }, 250)
  }, [clearAutoReloadTimer, isDiffReloadingRef, loadDiffRef, patchSummaryRef, reloadAgainAfterCurrentRef])

  React.useEffect(() => {
    if (!projectPath || !enabled) return

    const releaseWatch = acquireProjectGitChangeWatch(projectPath, window.browserShell.projectGit, {
      onChanged: scheduleAutoReload,
    })

    return () => {
      clearAutoReloadTimer()
      reloadAgainAfterCurrentRef.current = false
      releaseWatch()
    }
  }, [clearAutoReloadTimer, enabled, projectPath, reloadAgainAfterCurrentRef, scheduleAutoReload])
}
