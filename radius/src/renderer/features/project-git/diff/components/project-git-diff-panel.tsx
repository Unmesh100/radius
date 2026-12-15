import * as React from 'react'
import { flushSync } from 'react-dom'
import { WorkerPoolContextProvider } from '@pierre/diffs/react'
import DiffsWorkerUrl from '../../project-git-diffs-worker.ts?worker&url'
import { Folders, RefreshCw } from 'lucide-react'

import { useColResizeCursor } from '@renderer/shared/hooks/use-col-resize-cursor'
import { useDragHandle } from '@renderer/shared/hooks/use-drag-handle'
import { formatProjectGitDiffTitle } from '@shared/internal-pages/project-git-diff-title'
import type { ProjectGitDiffMode } from '@shared/project-git/contracts'
import {
  PROJECT_GIT_DIFF_STATS_CHANGED_CHANNEL,
  type ProjectGitDiffStatsChangedMessage,
} from '@shared/internal-pages/contracts/diffs'
import { DiffFileSection } from './project-git-diff-file-section'
import { ProjectGitDiffFileTree } from './project-git-diff-file-tree'
import { BranchCompareSelector, DiffScopeSelector } from './project-git-diff-panel-controls'
import type { FileEntry, ProjectGitDiffPanelProps } from '../lib/project-git-diff-panel-types'
import { DIFF_THEME, type DiffThemeType } from '../lib/project-git-diff-rendering'
import {
  traceDiffPanelMounted,
  traceDiffRowEstimates,
  traceDiffRowMeasurement,
  type DiffRowMeasurement,
} from '../lib/project-git-diff-height-trace'
import { estimateDiffRowHeight } from '../lib/project-git-diff-row-height'
import {
  PROJECT_GIT_DIFF_SCROLL_PROFILE_ENABLED,
  recordDiffReactCommit,
  recordDiffVisibleRange,
} from '../lib/project-git-diff-scroll-profile'
import { useProjectGitDiffData, useDiffHeaderTotals } from '../hooks/use-project-git-diff-data'
import { useProjectGitPreferredEditor } from '../hooks/use-project-git-preferred-editor'
import { VirtualList, type VirtualListHandle, type VirtualListRow } from './project-git-virtual-list'

const PROJECT_GIT_TRACE_ENABLED = import.meta.env.VITE_INSPECTOR_PROJECT_GIT_TRACE === '1'

function traceProjectGit(event: string, details: Record<string, unknown> = {}) {
  if (!PROJECT_GIT_TRACE_ENABLED) return
  console.info('[project-git:diff-panel]', event, details)
}

const DIFF_WORKER_POOL_OPTIONS = {
  workerFactory: () => new Worker(DiffsWorkerUrl, { type: 'module' }),
  poolSize: 4,
} as const

const DIFF_HIGHLIGHTER_OPTIONS = {
  theme: DIFF_THEME,
  lineDiffType: 'word-alt',
} as const

const DIFF_SCROLLER_STYLE = {
  scrollbarColor: 'rgba(115, 115, 115, 0.35) transparent',
} as React.CSSProperties

const DIFF_SCROLLER_CLASS_NAME = [
  'browser-shell-diff-scroller h-full min-h-0 min-w-0 overflow-x-hidden overflow-y-scroll',
  'border-t border-[var(--window-c-separator,#e5e5e5)]',
  '[scrollbar-width:thin]',
  '[&::-webkit-scrollbar]:h-2',
  '[&::-webkit-scrollbar]:w-2',
  '[&::-webkit-scrollbar-track]:bg-transparent',
  '[&::-webkit-scrollbar-thumb]:rounded-full',
  '[&::-webkit-scrollbar-thumb]:border-2',
  '[&::-webkit-scrollbar-thumb]:border-solid',
  '[&::-webkit-scrollbar-thumb]:border-transparent',
  '[&::-webkit-scrollbar-thumb]:bg-neutral-500/35',
  '[&::-webkit-scrollbar-thumb]:bg-clip-content',
  'dark:[&::-webkit-scrollbar-thumb]:bg-neutral-400/35',
].join(' ')

const DEFAULT_PROJECT_GIT_DIFF_FILE_TREE_WIDTH_PX = 300
const MIN_PROJECT_GIT_DIFF_FILE_TREE_WIDTH_PX = 220
const MAX_PROJECT_GIT_DIFF_FILE_TREE_WIDTH_PX = 520
const MIN_PROJECT_GIT_DIFF_LIST_WIDTH_PX = 280

function getDiffFileMeasurementIdentity(entry: FileEntry, collapsed: boolean): string {
  if (collapsed) return 'collapsed'

  const load = entry.load
  switch (load.kind) {
    case 'ready':
    case 'refreshing':
      return `${load.kind}:${entry.exactBodyKey}:${load.metadata.cacheKey ?? entry.revisionBodyKey}`
    case 'deferred':
      return `deferred:${load.reason}:${load.canLoad ? 'loadable' : 'blocked'}`
    case 'loading':
      return `loading:${load.reason ?? 'auto-preview'}`
    case 'too-large':
      return `too-large:${load.reason}:${load.title ?? ''}:${load.message}`
    case 'error':
      return `error:${load.message}`
    case 'binary':
    case 'pending':
      return load.kind
  }
}

function readDiffThemeType(): DiffThemeType {
  if (typeof document === 'undefined') return 'light'
  const root = document.documentElement
  return root.classList.contains('dark') || root.getAttribute('data-theme') === 'dark'
    ? 'dark'
    : 'light'
}

function subscribeDiffThemeType(notify: () => void): () => void {
  if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return () => {}
  const observer = new MutationObserver(notify)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] })
  return () => observer.disconnect()
}

function getServerDiffThemeTypeSnapshot(): DiffThemeType {
  return 'light'
}

function useDiffThemeType(): DiffThemeType {
  return React.useSyncExternalStore(
    subscribeDiffThemeType,
    readDiffThemeType,
    getServerDiffThemeTypeSnapshot,
  )
}

const EMPTY_COLLAPSED_FILE_KEYS = new Set<string>()

function publishDiffStatsToInternalPage(message: ProjectGitDiffStatsChangedMessage): void {
  window.contentViewPage?.postMessage(PROJECT_GIT_DIFF_STATS_CHANGED_CHANNEL, message)
}

export function ProjectGitDiffPanel({
  initialFilePath,
  initialDiffMode,
  initialBaseBranch,
  projectPath,
  conversationId,
  turnId,
  turnFiles,
  onInitialContentReady,
  onSelectionChange,
  onTitleChange,
}: ProjectGitDiffPanelProps) {
  React.useEffect(() => {
    traceProjectGit('mount', { projectPath })
    traceDiffPanelMounted(projectPath)
    return () => traceProjectGit('unmount', { projectPath })
  }, [projectPath])

  const {
    branchOptionsState,
    hasLoadedSelectedTarget,
    loadBranchOptions,
    refreshDiffPanel,
    requestFileLoad,
    selectBaseBranch,
    selectDiffMode,
    selectedBaseBranch,
    selectedDiffMode,
    state,
    turnDiffActive,
    turnDiffAvailable,
  } = useProjectGitDiffData({
    projectPath,
    initialDiffMode,
    initialBaseBranch,
    conversationId,
    turnId,
    turnFiles,
    onInitialContentReady,
  })
  const preferredEditor = useProjectGitPreferredEditor()
  const isTurnDiff = turnDiffActive
  const listRef = React.useRef<VirtualListHandle | null>(null)
  const contentGridRef = React.useRef<HTMLDivElement | null>(null)
  const [contentGridWidthPx, setContentGridWidthPx] = React.useState(0)
  const [collapsedFileKeysByTargetKey, setCollapsedFileKeysByTargetKey] = React.useState<Record<string, ReadonlySet<string>>>({})
  const [selectedFileKeysByTargetKey, setSelectedFileKeysByTargetKey] = React.useState<Record<string, string>>({})
  const [fileTreeOpenByTargetKey, setFileTreeOpenByTargetKey] = React.useState<Record<string, boolean>>({})
  const [fileTreeWidthByTargetKey, setFileTreeWidthByTargetKey] = React.useState<Record<string, number>>({})
  const [isFileTreeResizeHandleHovered, setIsFileTreeResizeHandleHovered] = React.useState(false)
  const selectedTargetFiles = React.useMemo(
    () => hasLoadedSelectedTarget ? state.files : [],
    [hasLoadedSelectedTarget, state.files],
  )
  const selectedTargetError = hasLoadedSelectedTarget ? state.error : null
  const collapseTargetKey = state.selectedTargetKey ?? ''
  const collapsedFileKeys = collapseTargetKey
    ? collapsedFileKeysByTargetKey[collapseTargetKey] ?? EMPTY_COLLAPSED_FILE_KEYS
    : EMPTY_COLLAPSED_FILE_KEYS
  const { totals, hasTotals, partialTotals } = useDiffHeaderTotals(selectedTargetFiles)
  const normalizedInitialFilePath = React.useMemo(
    () => normalizeDiffTargetFilePath(initialFilePath),
    [initialFilePath],
  )
  const initialFileIndex = React.useMemo(
    () => normalizedInitialFilePath
      ? selectedTargetFiles.findIndex((file) => normalizeDiffTargetFilePath(file.path) === normalizedInitialFilePath)
      : -1,
    [normalizedInitialFilePath, selectedTargetFiles],
  )
  const fallbackSelectedFileKey = initialFileIndex >= 0
    ? selectedTargetFiles[initialFileIndex]?.key ?? null
    : selectedTargetFiles[0]?.key ?? null
  const storedSelectedFileKey = collapseTargetKey
    ? selectedFileKeysByTargetKey[collapseTargetKey] ?? null
    : null
  const selectedFileKey = React.useMemo(() => {
    if (storedSelectedFileKey && selectedTargetFiles.some((file) => file.key === storedSelectedFileKey)) {
      return storedSelectedFileKey
    }
    return fallbackSelectedFileKey
  }, [fallbackSelectedFileKey, selectedTargetFiles, storedSelectedFileKey])
  const selectedFileIndex = React.useMemo(
    () => selectedFileKey ? selectedTargetFiles.findIndex((file) => file.key === selectedFileKey) : -1,
    [selectedFileKey, selectedTargetFiles],
  )
  const renderedTargetFiles = selectedTargetFiles
  const diffThemeType = useDiffThemeType()
  const scrollTargetIdentity = `${state.loadedTarget?.kind ?? 'project'}|${state.loadedTarget?.projectPath ?? projectPath}|${state.loadedTarget?.conversationId ?? ''}|${state.loadedTarget?.mode ?? ''}|${state.loadedTarget?.baseBranch ?? ''}|${state.loadedTarget?.turnId ?? ''}|${state.baseCommitOid ?? ''}|${selectedFileKey ?? ''}`
  const previousScrollTargetIdentityRef = React.useRef<string | null>(null)
  const toggleFileCollapsed = React.useCallback((fileKey: string) => {
    if (!collapseTargetKey) return
    setCollapsedFileKeysByTargetKey((current) => {
      const currentKeys = current[collapseTargetKey] ?? EMPTY_COLLAPSED_FILE_KEYS
      const nextKeys = new Set(currentKeys)
      if (nextKeys.has(fileKey)) {
        nextKeys.delete(fileKey)
      } else {
        nextKeys.add(fileKey)
      }
      if (nextKeys.size === 0) {
        if (!current[collapseTargetKey]) return current
        const { [collapseTargetKey]: _removed, ...rest } = current
        return rest
      }
      return {
        ...current,
        [collapseTargetKey]: nextKeys,
      }
    })
  }, [collapseTargetKey])
  const selectFileFromTree = React.useCallback((fileKey: string) => {
    if (!collapseTargetKey) return
    setSelectedFileKeysByTargetKey((current) => (
      current[collapseTargetKey] === fileKey
        ? current
        : { ...current, [collapseTargetKey]: fileKey }
    ))
    setCollapsedFileKeysByTargetKey((current) => {
      const currentKeys = current[collapseTargetKey]
      if (!currentKeys?.has(fileKey)) return current
      const nextKeys = new Set(currentKeys)
      nextKeys.delete(fileKey)
      if (nextKeys.size === 0) {
        const { [collapseTargetKey]: _removed, ...rest } = current
        return rest
      }
      return {
        ...current,
        [collapseTargetKey]: nextKeys,
      }
    })
    requestFileLoad(fileKey)
  }, [collapseTargetKey, requestFileLoad])
  const showSelectedTargetContent = hasLoadedSelectedTarget
  const showLoadingState = !showSelectedTargetContent
  const hasFileTree = showSelectedTargetContent && selectedTargetFiles.length > 0 && Boolean(collapseTargetKey)
  const storedFileTreeWidthPx = collapseTargetKey
    ? fileTreeWidthByTargetKey[collapseTargetKey] ?? DEFAULT_PROJECT_GIT_DIFF_FILE_TREE_WIDTH_PX
    : DEFAULT_PROJECT_GIT_DIFF_FILE_TREE_WIDTH_PX
  const activeFileTreeMinWidth = React.useMemo(() => {
    if (contentGridWidthPx <= 0) return MIN_PROJECT_GIT_DIFF_FILE_TREE_WIDTH_PX
    const availableWidth = Math.max(0, contentGridWidthPx - MIN_PROJECT_GIT_DIFF_LIST_WIDTH_PX)
    return Math.min(MIN_PROJECT_GIT_DIFF_FILE_TREE_WIDTH_PX, availableWidth)
  }, [contentGridWidthPx])
  const activeFileTreeMaxWidth = React.useMemo(() => {
    const configuredMaxWidth = Math.max(activeFileTreeMinWidth, MAX_PROJECT_GIT_DIFF_FILE_TREE_WIDTH_PX)
    if (contentGridWidthPx <= 0) return configuredMaxWidth
    const availableWidth = Math.max(0, contentGridWidthPx - MIN_PROJECT_GIT_DIFF_LIST_WIDTH_PX)
    return Math.max(activeFileTreeMinWidth, Math.min(configuredMaxWidth, availableWidth))
  }, [activeFileTreeMinWidth, contentGridWidthPx])
  const canOpenFileTree = hasFileTree && (contentGridWidthPx <= 0 || activeFileTreeMaxWidth > 0)
  const fileTreeOpen = canOpenFileTree && collapseTargetKey
    ? fileTreeOpenByTargetKey[collapseTargetKey] ?? false
    : false
  const toggleFileTree = React.useCallback(() => {
    if (!collapseTargetKey || !canOpenFileTree) return
    setFileTreeOpenByTargetKey((current) => ({
      ...current,
      [collapseTargetKey]: !(current[collapseTargetKey] ?? false),
    }))
  }, [canOpenFileTree, collapseTargetKey])
  const clampFileTreeWidth = React.useCallback(
    (width: number) => Math.round(Math.min(Math.max(width, activeFileTreeMinWidth), activeFileTreeMaxWidth)),
    [activeFileTreeMaxWidth, activeFileTreeMinWidth],
  )
  const activeFileTreeWidthPx = fileTreeOpen ? clampFileTreeWidth(storedFileTreeWidthPx) : 0

  React.useEffect(() => {
    const grid = contentGridRef.current
    if (!grid || typeof ResizeObserver === 'undefined') return undefined
    const updateWidth = () => setContentGridWidthPx(grid.clientWidth)
    updateWidth()
    const resizeObserver = new ResizeObserver(updateWidth)
    resizeObserver.observe(grid)
    return () => resizeObserver.disconnect()
  }, [])

  const { isDragging: isResizingFileTree, onPointerDown: onFileTreeResizePointerDown } = useDragHandle({
    axis: 'x',
    direction: 'inverted',
    getCurrentValue: () => activeFileTreeWidthPx,
    onChange: (nextWidth) => {
      if (!collapseTargetKey) return
      flushSync(() => {
        setFileTreeWidthByTargetKey((current) => (
          current[collapseTargetKey] === nextWidth
            ? current
            : { ...current, [collapseTargetKey]: nextWidth }
        ))
      })
    },
    clamp: clampFileTreeWidth,
    disabled: !fileTreeOpen || !collapseTargetKey,
  })
  const diffContentGridStyle = React.useMemo<React.CSSProperties>(() => ({
    ['--project-git-diff-file-tree-width' as string]: `${activeFileTreeWidthPx}px`,
    transition: isResizingFileTree
      ? 'none'
      : 'grid-template-columns 160ms cubic-bezier(0.22, 1, 0.36, 1)',
  }), [activeFileTreeWidthPx, isResizingFileTree])

  useColResizeCursor(isResizingFileTree || (fileTreeOpen && isFileTreeResizeHandleHovered))

  React.useEffect(() => {
    if (!isResizingFileTree) return undefined
    const previousUserSelect = document.body.style.userSelect
    const previousWebkitUserSelect = document.body.style.webkitUserSelect
    document.body.style.userSelect = 'none'
    document.body.style.webkitUserSelect = 'none'
    return () => {
      document.body.style.userSelect = previousUserSelect
      document.body.style.webkitUserSelect = previousWebkitUserSelect
    }
  }, [isResizingFileTree])

  const listRows = React.useMemo<VirtualListRow[]>(
    () => renderedTargetFiles.map((entry) => ({
      key: entry.key,
      estimatedHeight: estimateDiffRowHeight(entry, collapsedFileKeys.has(entry.key)),
      measurementIdentity: getDiffFileMeasurementIdentity(entry, collapsedFileKeys.has(entry.key)),
    })),
    [collapsedFileKeys, renderedTargetFiles],
  )

  // Height instrumentation: log expected (estimate) vs rendered (measured)
  // heights per file; see project-git-diff-height-trace.
  const loggedEstimatesRef = React.useRef(new Map<string, string>())
  React.useEffect(() => {
    traceDiffRowEstimates(renderedTargetFiles, collapsedFileKeys, loggedEstimatesRef.current)
  }, [collapsedFileKeys, renderedTargetFiles])

  const handleRowMeasured = React.useCallback((measurement: DiffRowMeasurement) => {
    traceDiffRowMeasurement(renderedTargetFiles, measurement, collapsedFileKeys)
  }, [collapsedFileKeys, renderedTargetFiles])

  // Position the list exactly at the selected file for the loaded target.
  // Exact arithmetic through the virtual list — heights are known before
  // content renders.
  React.useLayoutEffect(() => {
    if (!hasLoadedSelectedTarget || selectedTargetFiles.length === 0) {
      // Re-arm positioning when the target unloads so the same identity
      // scrolls again on its next load.
      previousScrollTargetIdentityRef.current = null
      return
    }
    if (previousScrollTargetIdentityRef.current === scrollTargetIdentity) return
    previousScrollTargetIdentityRef.current = scrollTargetIdentity
    if (selectedFileIndex >= 0) {
      listRef.current?.scrollToIndex(selectedFileIndex)
    } else {
      listRef.current?.scrollToTop()
    }
  }, [
    hasLoadedSelectedTarget,
    selectedFileIndex,
    renderedTargetFiles.length,
    scrollTargetIdentity,
    selectedTargetFiles.length,
  ])

  // Lazy body loads are driven by the virtual list's overscan window: any
  // pending row entering it gets requested; the data hook bounds concurrency.
  const [visibleRange, setVisibleRange] = React.useState<{ startIndex: number; endIndex: number } | null>(null)
  const handleVisibleRangeChange = React.useCallback((startIndex: number, endIndex: number) => {
    recordDiffVisibleRange(startIndex, endIndex, renderedTargetFiles.length)
    setVisibleRange((current) =>
      current && current.startIndex === startIndex && current.endIndex === endIndex
        ? current
        : { startIndex, endIndex },
    )
  }, [renderedTargetFiles.length])

  React.useEffect(() => {
    if (!visibleRange || !hasLoadedSelectedTarget) return
    for (
      let index = visibleRange.startIndex;
      index <= visibleRange.endIndex && index < renderedTargetFiles.length;
      index += 1
    ) {
      const entry = renderedTargetFiles[index]
      if (collapsedFileKeys.has(entry.key)) continue
      if (entry.load.kind === 'pending' || entry.load.kind === 'refreshing') {
        requestFileLoad(entry.key)
      }
    }
  }, [collapsedFileKeys, hasLoadedSelectedTarget, renderedTargetFiles, requestFileLoad, visibleRange])

  const renderListRow = React.useCallback((row: VirtualListRow, index: number) => {
    const entry = renderedTargetFiles[index]
    if (!entry || entry.key !== row.key) return null
    return (
      <DiffFileSection
        collapsed={collapsedFileKeys.has(entry.key)}
        fileKey={entry.key}
        filePath={entry.path}
        entry={entry}
        projectPath={projectPath}
        preferredEditor={preferredEditor}
        themeType={diffThemeType}
        onRequestLoad={requestFileLoad}
        onToggleCollapsed={toggleFileCollapsed}
      />
    )
  }, [collapsedFileKeys, diffThemeType, preferredEditor, projectPath, renderedTargetFiles, requestFileLoad, toggleFileCollapsed])

  const currentBranchFromOptions = React.useMemo(
    () => branchOptionsState.currentBranch
      ?? branchOptionsState.branches.find((branch) => branch.isCurrent)?.name
      ?? null,
    [branchOptionsState.branches, branchOptionsState.currentBranch],
  )
  const displayedCurrentBranch = showSelectedTargetContent
    ? state.currentBranch ?? currentBranchFromOptions
    : currentBranchFromOptions ?? state.currentBranch
  const displayedBaseBranch = selectedBaseBranch
    ?? (showSelectedTargetContent ? state.baseBranch : null)
    ?? branchOptionsState.defaultBranch
  const tabTitle = formatProjectGitDiffTitle(
    isTurnDiff ? 'last-turn' : selectedDiffMode,
    displayedCurrentBranch || (hasLoadedSelectedTarget && !selectedTargetError)
      ? { current: displayedCurrentBranch, base: displayedBaseBranch }
      : null,
    hasLoadedSelectedTarget && !selectedTargetError ? totals : null,
    partialTotals,
  )
  React.useEffect(() => {
    onTitleChange?.(tabTitle)
  }, [onTitleChange, tabTitle])

  React.useEffect(() => {
    if (!onSelectionChange) return
    if (isTurnDiff) {
      onSelectionChange({ mode: 'last-turn', baseBranch: null })
      return
    }
    onSelectionChange({
      mode: selectedDiffMode,
      baseBranch: selectedDiffMode === 'branch' ? displayedBaseBranch ?? null : null,
    })
  }, [displayedBaseBranch, isTurnDiff, onSelectionChange, selectedDiffMode])
  React.useEffect(() => {
    publishDiffStatsToInternalPage({
      projectPath,
      additions: totals.additions,
      deletions: totals.deletions,
      partialTotals,
      mode: selectedDiffMode,
      baseBranch: isTurnDiff ? null : selectedDiffMode === 'branch' ? displayedBaseBranch ?? null : null,
      conversationId: isTurnDiff ? conversationId?.trim() || null : null,
      turnId: isTurnDiff ? turnId?.trim() || null : null,
    })
  }, [
    displayedBaseBranch,
    conversationId,
    isTurnDiff,
    partialTotals,
    projectPath,
    selectedDiffMode,
    totals.additions,
    totals.deletions,
    turnId,
  ])

  return (
    <section
      className="browser-shell-diff-panel relative flex h-full w-full min-w-0 flex-col overflow-hidden"
      aria-label="Diff viewer"
      data-project-git-diff-conversation-id={isTurnDiff ? conversationId?.trim() || undefined : undefined}
      data-project-git-diff-turn-id={isTurnDiff ? turnId?.trim() || undefined : undefined}
    >
      <header className="relative z-50 flex shrink-0 flex-col overflow-visible border-b" style={{ borderColor: 'var(--window-c-separator, #e5e5e5)' }}>
        <div className="grid h-[37px] shrink-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-1 pl-2 pr-1">
          <div className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center text-[13px] font-normal text-neutral-800 dark:text-neutral-100">
            <DiffScopeSelector
              mode={selectedDiffMode}
              onSelectMode={selectDiffMode}
              turnActive={isTurnDiff}
              turnAvailable={turnDiffAvailable}
            />
            {hasTotals ? (
              <div
                data-project-git-diff-toolbar-totals=""
                className="ml-2 flex min-w-0 items-center gap-1 overflow-hidden whitespace-nowrap tabular-nums"
              >
                {totals.additions > 0 ? (
                  <span className="min-w-0 overflow-hidden text-ellipsis text-green-600 dark:text-green-400">+{totals.additions}</span>
                ) : null}
                {totals.deletions > 0 ? (
                  <span className="min-w-0 overflow-hidden text-ellipsis text-red-500 dark:text-red-400">-{totals.deletions}</span>
                ) : null}
                {partialTotals ? <span className="shrink-0 text-neutral-400 dark:text-neutral-500">…</span> : null}
              </div>
            ) : null}
          </div>
          <div data-project-git-diff-toolbar-actions="" className="flex shrink-0 items-center">
            <button
              type="button"
              data-project-git-diff-file-tree-toggle=""
              className={[
                'grid size-7 shrink-0 place-items-center rounded-lg transition-colors',
                fileTreeOpen
                  ? 'bg-neutral-100 text-neutral-950 hover:bg-neutral-200 dark:bg-neutral-800 dark:text-neutral-50 dark:hover:bg-neutral-700'
                  : 'text-neutral-700 hover:bg-neutral-100 hover:text-neutral-950 dark:text-neutral-300 dark:hover:bg-neutral-800 dark:hover:text-neutral-50',
                canOpenFileTree ? '' : 'cursor-default opacity-40',
              ].filter(Boolean).join(' ')}
              onClick={toggleFileTree}
              disabled={!canOpenFileTree}
              aria-label={fileTreeOpen ? 'Hide changed files' : 'Show changed files'}
              aria-pressed={fileTreeOpen}
              title={fileTreeOpen ? 'Hide changed files' : 'Show changed files'}
            >
              <Folders className="size-4" strokeWidth={2} />
            </button>
            <button
              type="button"
              className="grid size-7 shrink-0 place-items-center rounded-md text-neutral-500 transition-colors hover:bg-neutral-100 hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-100"
              onClick={refreshDiffPanel}
              disabled={state.loading}
              aria-label="Refresh diffs"
            >
              <RefreshCw className={state.loading ? 'size-3.5 animate-spin' : 'size-3.5'} />
            </button>
          </div>
        </div>
        {!isTurnDiff && selectedDiffMode === 'branch' ? (
          <div className="flex h-8 shrink-0 items-center pb-1 pl-3.5 pr-2">
            <BranchCompareSelector
              branches={branchOptionsState.branches}
              currentBranch={displayedCurrentBranch}
              baseBranch={displayedBaseBranch}
              className="w-full"
              loading={branchOptionsState.loading}
              error={branchOptionsState.error}
              onRetry={loadBranchOptions}
              onSelectBaseBranch={selectBaseBranch}
            />
          </div>
        ) : null}
      </header>

      {selectedTargetError ? (
        <div className="border-b px-3 py-2 text-xs text-red-600 dark:text-red-400" style={{ borderColor: 'var(--window-c-separator, #e5e5e5)' }}>
          {selectedTargetError}
        </div>
      ) : null}

      <main className="relative min-h-0 min-w-0 flex-1 overflow-hidden bg-white dark:bg-neutral-950">
        <div
          ref={contentGridRef}
          className={[
            'browser-shell-diff-content-grid relative h-full min-h-0 min-w-0',
            fileTreeOpen
              ? 'browser-shell-diff-content-grid--with-tree'
              : 'browser-shell-diff-content-grid--single',
          ].join(' ')}
          style={diffContentGridStyle}
        >
          <div className="relative h-full min-h-0 min-w-0 overflow-hidden bg-white dark:bg-neutral-950">
            {showLoadingState ? (
              <DiffPanelStatusMessage
                title="Loading diffs"
                subtitle="Checking changes..."
              />
            ) : selectedTargetFiles.length === 0 ? (
              <EmptyDiffState mode={selectedDiffMode} turnActive={isTurnDiff} />
            ) : (
              <WorkerPoolContextProvider
                poolOptions={DIFF_WORKER_POOL_OPTIONS}
                highlighterOptions={DIFF_HIGHLIGHTER_OPTIONS}
              >
                {PROJECT_GIT_DIFF_SCROLL_PROFILE_ENABLED ? (
                  <React.Profiler id="project-git-diff-list" onRender={recordDiffReactCommit}>
                    <VirtualList
                      ref={listRef}
                      rows={listRows}
                      renderRow={renderListRow}
                      className={DIFF_SCROLLER_CLASS_NAME}
                      style={DIFF_SCROLLER_STYLE}
                      onVisibleRangeChange={handleVisibleRangeChange}
                      onRowMeasured={handleRowMeasured}
                    />
                  </React.Profiler>
                ) : (
                  <VirtualList
                    ref={listRef}
                    rows={listRows}
                    renderRow={renderListRow}
                    className={DIFF_SCROLLER_CLASS_NAME}
                    style={DIFF_SCROLLER_STYLE}
                    onVisibleRangeChange={handleVisibleRangeChange}
                    onRowMeasured={handleRowMeasured}
                  />
                )}
              </WorkerPoolContextProvider>
            )}
          </div>
          {fileTreeOpen && collapseTargetKey ? (
            <ProjectGitDiffFileTree
              key={collapseTargetKey}
              files={selectedTargetFiles}
              selectedFileKey={selectedFileKey}
              onSelectFile={selectFileFromTree}
            />
          ) : null}
          {fileTreeOpen && collapseTargetKey ? (
            <div
              data-project-git-diff-file-tree-resize-handle=""
              role="separator"
              aria-label="Resize changed files"
              aria-orientation="vertical"
              aria-valuemin={activeFileTreeMinWidth}
              aria-valuemax={activeFileTreeMaxWidth}
              aria-valuenow={activeFileTreeWidthPx}
              className="group absolute top-0 z-30 w-4 cursor-col-resize"
              data-dragging={isResizingFileTree ? 'true' : 'false'}
              style={{
                right: `calc(${activeFileTreeWidthPx}px - 8px)`,
                bottom: 0,
              }}
              onPointerDown={(event) => {
                event.preventDefault()
                onFileTreeResizePointerDown(event)
              }}
              onPointerEnter={() => setIsFileTreeResizeHandleHovered(true)}
              onPointerLeave={() => setIsFileTreeResizeHandleHovered(false)}
            />
          ) : null}
          {fileTreeOpen && collapseTargetKey ? (
            <div
              data-project-git-diff-file-tree-resize-affordance=""
              className={`pointer-events-none absolute z-30 w-1 rounded-full bg-neutral-500/40 transition-opacity ${
                isResizingFileTree || isFileTreeResizeHandleHovered ? 'opacity-100' : 'opacity-0'
              }`}
              style={{
                top: 16,
                right: `calc(${activeFileTreeWidthPx}px - 2px)`,
                bottom: 16,
              }}
            />
          ) : null}
        </div>
      </main>
    </section>
  )
}

function normalizeDiffTargetFilePath(path?: string | null): string | null {
  const normalized = path?.trim().replace(/\\/g, '/').replace(/^\/+/, '')
  return normalized ? normalized : null
}

function EmptyDiffState({ mode, turnActive }: { mode: ProjectGitDiffMode; turnActive?: boolean }) {
  const copy = getEmptyDiffCopy(mode, turnActive)
  return (
    <DiffPanelStatusMessage
      title={copy.title}
      subtitle={copy.subtitle}
    />
  )
}

function DiffPanelStatusMessage({
  title,
  subtitle,
}: {
  title: string
  subtitle?: string
}) {
  return (
    <div className="absolute inset-0 flex min-h-0 flex-col items-center justify-center px-6 text-center">
      <div className="text-[13px] font-medium leading-5 text-neutral-700 dark:text-neutral-200">
        {title}
      </div>
      {subtitle && (
        <div className="mt-1 text-[12px] leading-5 text-neutral-400 dark:text-neutral-500">
          {subtitle}
        </div>
      )}
    </div>
  )
}

function getEmptyDiffCopy(mode: ProjectGitDiffMode, turnActive?: boolean): { title: string; subtitle?: string } {
  if (turnActive) {
    return {
      title: 'No edits in this turn',
    }
  }
  if (mode === 'staged') {
    return {
      title: 'No staged changes',
      subtitle: 'Accept edits to stage them',
    }
  }
  if (mode === 'unstaged') {
    return {
      title: 'No unstaged changes',
      subtitle: 'Make edits to see them here',
    }
  }
  return {
    title: 'No branch changes',
    subtitle: 'This branch matches the selected base',
  }
}
