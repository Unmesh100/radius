import * as React from 'react'
import clsx from 'clsx'
import { motion } from 'framer-motion'
import { ArrowUpRight, ChevronDown, FileDiff } from 'lucide-react'
import type {
  AgentEventItem,
  AgentRunEntry,
  ToolItem,
} from '@inspector/chat-core'
import { withTurnFilePatchSnapshot } from '@inspector/chat-core'
import { useToolHostContext } from '../tools/ToolHostContext'
import { RollingDiffStats } from '../components/RollingDiffStats'
import {
  CHAT_FILE_SUMMARY_VISIBLE_LIMIT,
} from './chatTurnDeterministicLayout'
import { fileContentFromToolContent, mergeToolResultDetails, toolContentToString } from '../helpers/toolViewUtils'

type ChatReviewDiffDebugWindow = Window & {
  browserShell?: {
    debugLog?: (payload: {
      runId: string
      hypothesisId: string
      location: string
      message: string
      data: Record<string, unknown>
    }) => Promise<boolean>
  }
  __BROWSER_SHELL_CHAT_REVIEW_DIFF_DEBUG_ENABLED__?: boolean
}

const CHAT_REVIEW_DIFF_DEBUG_RUN_ID = 'chat-review-diff-v1'
const CHAT_REVIEW_DIFF_DEBUG_HYPOTHESIS_ID = 'review-last-turn-diff'

export function isReviewDebugEnabled(): boolean {
  return typeof window !== 'undefined' &&
    (window as ChatReviewDiffDebugWindow).__BROWSER_SHELL_CHAT_REVIEW_DIFF_DEBUG_ENABLED__ === true
}

export function logChatReviewDiffTranscript(stage: string, detail: Record<string, unknown> = {}): void {
  if (!isReviewDebugEnabled()) return
  const debugWindow = window as ChatReviewDiffDebugWindow
  console.info('[browser-shell:chat-review-diff-debug]', stage, detail)
  const debugLog = debugWindow.browserShell?.debugLog
  if (typeof debugLog !== 'function') return
  void debugLog({
    runId: CHAT_REVIEW_DIFF_DEBUG_RUN_ID,
    hypothesisId: CHAT_REVIEW_DIFF_DEBUG_HYPOTHESIS_ID,
    location: `transcript:${stage}`,
    message: stage,
    data: {
      level: 'info',
      ...detail,
    },
  }).catch(() => {})
}

export function fileChangeSummaryDebugDetails(files: ChatFileChangeSummaryFile[]): {
  fileCount: number
  filePaths: string[]
  additions: number
  deletions: number
} {
  return {
    fileCount: files.length,
    filePaths: files.map((file) => file.path).slice(0, 25),
    additions: files.reduce((total, file) => total + file.additions, 0),
    deletions: files.reduce((total, file) => total + file.deletions, 0),
  }
}

export interface ChatFileChangeSummaryFile {
  path: string
  projectPath?: string
  additions: number
  deletions: number
  displayDiffContent?: string
  diffContent?: string
  firstChangedLine?: number
}

export interface ChatFileChangeSummaryActionContext {
  run: AgentRunEntry
  turnId?: string
  files: ChatFileChangeSummaryFile[]
  additions: number
  deletions: number
  selectedFile?: ChatFileChangeSummaryFile
  selectedFilePath?: string
}

const TURN_WORKTREE_DIFF_TOOL_NAME = 'turnworktreediff'

export function isTurnWorktreeDiffTool(item: ToolItem): boolean {
  return item.toolName?.trim().toLowerCase() === TURN_WORKTREE_DIFF_TOOL_NAME
}

/**
 * TurnWorktreeDiff is turn-finalization metadata used to build the file summary.
 * It arrives after the model's final assistant message, so rendering it as later
 * work would demote that message into the collapsed "Worked" disclosure.
 */
export function isTurnWorktreeDiffSnapshotSurface(item: AgentEventItem): boolean {
  if (item.kind === 'tool') return isTurnWorktreeDiffTool(item)

  if (item.kind === 'explore') {
    return item.items.length > 0 && item.items.every(isTurnWorktreeDiffTool)
  }

  if (item.kind === 'interleaved-explore') {
    let hasSnapshotTool = false
    for (const child of item.items) {
      if (child.kind === 'thinking-segment') {
        if (child.text.trim()) return false
        continue
      }
      if (!isTurnWorktreeDiffTool(child)) return false
      hasSnapshotTool = true
    }
    return hasSnapshotTool
  }

  return false
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function extractToolPayload(item: ToolItem): {
  args: Record<string, unknown>
  success: Record<string, unknown>
  projectPath?: string
  streamingOutput?: string
} {
  const payload = isPlainObject(item.payload) ? item.payload : {}
  const result = isPlainObject(payload.result) ? payload.result : {}
  const mergedSuccess = mergeToolResultDetails(result.success)
  return {
    args: isPlainObject(payload.args) ? payload.args : {},
    success: isPlainObject(mergedSuccess) ? mergedSuccess : {},
    projectPath: typeof payload.projectPath === 'string' && payload.projectPath.trim()
      ? payload.projectPath.trim()
      : isPlainObject(mergedSuccess) && typeof mergedSuccess.projectPath === 'string' && mergedSuccess.projectPath.trim()
        ? mergedSuccess.projectPath.trim()
        : undefined,
    streamingOutput: typeof payload.streamingOutput === 'string' ? payload.streamingOutput : undefined,
  }
}

function isFileChangeTool(item: ToolItem): boolean {
  if (item.status === 'cancelled' || item.status === 'skipped') return false
  const payload = isPlainObject(item.payload) ? item.payload : {}
  const result = isPlainObject(payload.result) ? payload.result : {}
  // Canonical failed tool completions are projected as completed ToolItems
  // with result.error. Their write arguments are attempted paths, not diffs.
  if (result.error !== undefined && result.error !== null) return false

  const toolName = item.toolName?.toLowerCase() ?? ''
  return (
    item.tool?.kind === 'edit' ||
    item.tool?.kind === 'write' ||
    /(?:^|_)(write|create|edit|patch|applypatch|filechange)(?:$|_)/.test(toolName) ||
    toolName === 'str_replace' ||
    toolName === 'str_replace_editor' ||
    toolName === 'apply_diff'
  )
}

function countPatchLines(patch: string | undefined, prefix: '+' | '-'): number {
  if (!patch) return 0
  let count = 0
  for (const line of patch.split('\n')) {
    if (!line || line.startsWith('+++') || line.startsWith('---') || line.startsWith('@@')) continue
    if (line.startsWith(prefix)) count += 1
  }
  return count
}

function getFileChangePath(args: Record<string, unknown>, success: Record<string, unknown>, index: number): string {
  const value =
    success.path ??
    args.path ??
    args.file_path ??
    args.filePath ??
    args.target_file ??
    args.targetFile
  return typeof value === 'string' && value.trim() ? value : `file-${index + 1}`
}

function contentLines(content: string): string[] {
  return (content.endsWith('\n') ? content.slice(0, -1) : content).split('\n')
}

function getFileChangeDiff(
  success: Record<string, unknown>,
  args: Record<string, unknown>,
  streamingOutput?: string,
): string | undefined {
  const explicitDiff =
    toolContentToString(success.patch) ||
    toolContentToString(success.diffString) ||
    toolContentToString(success.diff)
  if (explicitDiff) return explicitDiff

  const beforeContent = toolContentToString(success.beforeFullFileContent)
  const afterContent =
    toolContentToString(success.afterFullFileContent) ||
    fileContentFromToolContent(success.content) ||
    (success.newFile === true ? toolContentToString(args.content) : '')

  if (beforeContent && !afterContent) return contentLines(beforeContent).map((line) => `-${line}`).join('\n')
  if (!beforeContent && afterContent) return contentLines(afterContent).map((line) => `+${line}`).join('\n')
  return streamingOutput
}

function getFileChangeDisplayDiff(success: Record<string, unknown>): string | undefined {
  return toolContentToString(success.diff) ||
    toolContentToString(success.diffString) ||
    undefined
}

function getFileChangeLines(
  success: Record<string, unknown>,
  diff: string | undefined,
): { additions: number; deletions: number } {
  return {
    additions: typeof success.linesAdded === 'number'
      ? success.linesAdded
      : typeof success.additions === 'number'
        ? success.additions
        : countPatchLines(diff, '+'),
    deletions: typeof success.linesRemoved === 'number'
      ? success.linesRemoved
      : typeof success.deletions === 'number'
        ? success.deletions
        : countPatchLines(diff, '-'),
  }
}

function collectFileChangeTools(items: AgentEventItem[]): ToolItem[] {
  const tools: ToolItem[] = []

  const visit = (item: AgentEventItem | ToolItem): void => {
    if (item.kind === 'tool') {
      if (isFileChangeTool(item)) tools.push(item)
      return
    }

    if (item.kind === 'thinking') {
      for (const child of item.children ?? []) visit(child)
      return
    }

    if (item.kind === 'explore') {
      for (const child of item.items) visit(child)
      return
    }

    if (item.kind === 'interleaved-explore') {
      for (const child of item.items) {
        if (child.kind === 'tool') visit(child)
      }
    }
  }

  for (const item of items) visit(item)
  return tools
}

function trimTrailingSlashes(path: string): string {
  let end = path.length
  while (end > 0 && path[end - 1] === '/') end -= 1
  return path.slice(0, end)
}

function normalizeChatFileChangePath(path: string, projectPath?: string): string | null {
  let normalized = path.trim().replace(/\\/g, '/')
  const isAbsolutePath = normalized.startsWith('/') || /^[A-Za-z]:\//.test(normalized)
  const normalizedProjectPath = trimTrailingSlashes(projectPath?.trim().replace(/\\/g, '/') ?? '')
  if (normalizedProjectPath) {
    const comparablePath = normalized.replace(/^\/+/, '')
    const comparableProjectPath = normalizedProjectPath.replace(/^\/+/, '')
    if (comparablePath === comparableProjectPath || comparablePath.startsWith(`${comparableProjectPath}/`)) {
      normalized = comparablePath.slice(comparableProjectPath.length).replace(/^\/+/, '')
    } else if (isAbsolutePath) {
      return null
    }
  }
  return normalized || null
}

export function collectChatFileChanges(items: AgentEventItem[]): ChatFileChangeSummaryFile[] {
  return summarizeFileChanges(collectFileChangeTools(items))
}

// Streaming deltas replace the items array but reuse completed edit tools.
// Authoritative worktree snapshots and settled turns can change in place.
export function useLastChatFileChanges(items: AgentEventItem[] | undefined, streaming: boolean) {
  const previous = React.useRef<ToolItem[]>([])
  const tools = items && collectFileChangeTools(items)
  const last = previous.current
  const stable = streaming && tools?.length === last.length
    && tools.every((tool, i) => tool === last[i] && tool.status === 'completed' && !isTurnWorktreeDiffTool(tool))
    ? last : tools
  React.useLayoutEffect(() => { previous.current = stable ?? [] }, [stable])
  return React.useMemo(() => stable && summarizeFileChanges(stable), [stable])
}

function summarizeFileChanges(tools: ToolItem[]): ChatFileChangeSummaryFile[] {
  const byPath = new Map<string, { file: ChatFileChangeSummaryFile; authoritative: boolean }>()

  const addFile = (file: ChatFileChangeSummaryFile, authoritative: boolean) => {
    const normalizedPath = normalizeChatFileChangePath(file.path, file.projectPath)
    if (!normalizedPath) return
    const normalizedFile = {
      ...file,
      path: normalizedPath,
    }
    const identity = `${normalizedFile.projectPath ?? ''}\0${normalizedFile.path}`
    const current = byPath.get(identity)
    if (!current || authoritative) {
      byPath.set(identity, { file: normalizedFile, authoritative })
      return
    }
    if (current.authoritative) return

    byPath.set(identity, {
      authoritative: false,
      file: {
        path: current.file.path,
        ...(current.file.projectPath ? { projectPath: current.file.projectPath } : {}),
        additions: current.file.additions + normalizedFile.additions,
        deletions: current.file.deletions + normalizedFile.deletions,
        displayDiffContent: [current.file.displayDiffContent, normalizedFile.displayDiffContent].filter(Boolean).join('\n'),
        diffContent: [current.file.diffContent, normalizedFile.diffContent].filter(Boolean).join('\n'),
        firstChangedLine: current.file.firstChangedLine ?? normalizedFile.firstChangedLine,
      },
    })
  }

  const fileChangeTools = tools.map(withTurnFilePatchSnapshot)
  const turnSnapshotTools = fileChangeTools.filter((tool) => {
    const { success } = extractToolPayload(tool)
    return success.snapshotScope === 'turn'
  })
  const summaryTools = turnSnapshotTools.length > 0
    ? [turnSnapshotTools[turnSnapshotTools.length - 1]]
    : fileChangeTools

  summaryTools.forEach((tool, toolIndex) => {
    const { args, success, projectPath, streamingOutput } = extractToolPayload(tool)
    const authoritative = isTurnWorktreeDiffTool(tool) || success.snapshotScope === 'turn'
    const files = Array.isArray(success.files)
      ? success.files.filter(isPlainObject)
      : []

    if (files.length > 0) {
      files.forEach((fileSuccess, fileIndex) => {
        const path = getFileChangePath(args, fileSuccess, fileIndex)
        const diffContent = getFileChangeDiff(fileSuccess, args, streamingOutput)
        const displayDiffContent = getFileChangeDisplayDiff(fileSuccess)
        const { additions, deletions } = getFileChangeLines(fileSuccess, diffContent)
        const firstChangedLine = typeof fileSuccess.firstChangedLine === 'number' ? fileSuccess.firstChangedLine : undefined
        addFile({
          path,
          ...(projectPath ? { projectPath } : {}),
          additions,
          deletions,
          displayDiffContent,
          diffContent,
          firstChangedLine,
        }, authoritative)
      })
      return
    }

    if (Array.isArray(success.files)) return

    const path = getFileChangePath(args, success, toolIndex)
    const diffContent = getFileChangeDiff(success, args, streamingOutput)
    const displayDiffContent = getFileChangeDisplayDiff(success)
    const { additions, deletions } = getFileChangeLines(success, diffContent)
    const firstChangedLine = typeof success.firstChangedLine === 'number' ? success.firstChangedLine : undefined
    addFile({
      path,
      ...(projectPath ? { projectPath } : {}),
      additions,
      deletions,
      displayDiffContent,
      diffContent,
      firstChangedLine,
    }, authoritative)
  })

  return Array.from(byPath.values(), ({ file }) => file).filter((file) => file.path.trim().length > 0)
}

function pluralFiles(count: number): string {
  return `${count} ${count === 1 ? 'file' : 'files'}`
}

const FILE_CHANGE_SUMMARY_EXPAND_TRANSITION = { duration: 0.15, ease: 'easeOut' } as const

type LineCounts = Pick<ChatFileChangeSummaryFile, 'additions' | 'deletions'>

function hasLineChanges({ additions, deletions }: LineCounts): boolean {
  return additions !== 0 || deletions !== 0
}

const FileDeltaText: React.FC<LineCounts> = (counts) => {
  if (!hasLineChanges(counts)) return null
  const { additions, deletions } = counts
  return <RollingDiffStats linesAdded={additions} linesRemoved={deletions} className="font-normal" />
}

export const FileChangesSummaryCard: React.FC<{
  run: AgentRunEntry
  files: ChatFileChangeSummaryFile[]
  onUndoFileChanges?: (context: ChatFileChangeSummaryActionContext) => void | Promise<void>
  onReviewFileChanges?: (context: ChatFileChangeSummaryActionContext) => void | Promise<void>
  actionsDisabled?: boolean
}> = ({ run, files, onReviewFileChanges, actionsDisabled = false }) => {
  const { openInEditor, workspacePath } = useToolHostContext()
  const [isFileListExpanded, setIsFileListExpanded] = React.useState(false)
  const overflowListId = React.useId()
  const additions = React.useMemo(() => files.reduce((total, file) => total + file.additions, 0), [files])
  const deletions = React.useMemo(() => files.reduce((total, file) => total + file.deletions, 0), [files])
  const reviewDisabled = actionsDisabled || !onReviewFileChanges
  const reviewDisabledReason = actionsDisabled
    ? 'actions-disabled'
    : !onReviewFileChanges
      ? 'missing-review-handler'
      : null
  const actionContext = React.useMemo<ChatFileChangeSummaryActionContext>(
    () => ({ run, turnId: run.turnId, files, additions, deletions }),
    [additions, deletions, files, run],
  )

  React.useEffect(() => {
    if (!isReviewDebugEnabled()) return
    logChatReviewDiffTranscript('review-button-state', {
      runId: run.runId,
      turnId: run.turnId ?? null,
      ...fileChangeSummaryDebugDetails(files),
      hasReviewHandler: Boolean(onReviewFileChanges),
      actionsDisabled,
      disabled: reviewDisabled,
      disabledReason: reviewDisabledReason,
      buttonCount: files.length + 2,
    })
  }, [
    actionsDisabled,
    files,
    onReviewFileChanges,
    reviewDisabled,
    reviewDisabledReason,
    run.runId,
    run.turnId,
  ])

  const handleReview = React.useCallback(() => {
    logChatReviewDiffTranscript('review-button-click', {
      source: 'summary',
      runId: run.runId,
      turnId: run.turnId ?? null,
      ...fileChangeSummaryDebugDetails(files),
      disabled: reviewDisabled,
      disabledReason: reviewDisabledReason,
    })
    void onReviewFileChanges?.(actionContext)
  }, [actionContext, files, onReviewFileChanges, reviewDisabled, reviewDisabledReason, run.runId, run.turnId])

  const handleFileClick = React.useCallback((file: ChatFileChangeSummaryFile) => {
    if (openInEditor && !hasLineChanges(file)) {
      const root = file.projectPath || workspacePath
      const filePath = root && !/^(?:[A-Za-z]:)?\//.test(file.path)
        ? `${trimTrailingSlashes(root)}/${file.path}`
        : file.path
      void openInEditor(filePath, { workspacePath: root })
      return
    }

    logChatReviewDiffTranscript('review-button-click', {
      source: 'file-row',
      runId: run.runId,
      turnId: run.turnId ?? null,
      selectedFilePath: file.path,
      selectedFileAdditions: file.additions,
      selectedFileDeletions: file.deletions,
      ...fileChangeSummaryDebugDetails(files),
      disabled: reviewDisabled,
      disabledReason: reviewDisabledReason,
    })
    void onReviewFileChanges?.({
      ...actionContext,
      selectedFile: file,
      selectedFilePath: file.path,
    })
  }, [actionContext, files, onReviewFileChanges, openInEditor, reviewDisabled, reviewDisabledReason, run.runId, run.turnId, workspacePath])

  if (files.length === 0) return null

  const totalLabel = `Edited ${pluralFiles(files.length)}`
  const visibleFiles = files.slice(0, CHAT_FILE_SUMMARY_VISIBLE_LIMIT)
  const overflowFiles = files.slice(CHAT_FILE_SUMMARY_VISIBLE_LIMIT)
  const hiddenFileCount = overflowFiles.length
  const hasOverflowFiles = hiddenFileCount > 0

  const renderFileRow = (file: ChatFileChangeSummaryFile, showDivider: boolean) => (
    <div
      key={`${file.projectPath ?? ''}\0${file.path}`}
      className={clsx(showDivider && 'border-b border-neutral-200 dark:border-neutral-800')}
    >
      <button
        type="button"
        data-streaming-style-part="files-changed-row"
        className="flex min-h-9 w-full min-w-0 items-center justify-between gap-3 border-none bg-transparent px-3 text-left text-sm leading-5 text-neutral-900 transition-colors hover:bg-neutral-50 disabled:cursor-default disabled:hover:bg-transparent dark:text-neutral-100 dark:hover:bg-white/5"
        disabled={reviewDisabled}
        onClick={() => handleFileClick(file)}
        aria-label={openInEditor && !hasLineChanges(file) ? `Open ${file.path}` : `Review changes in ${file.path}`}
      >
        <span data-streaming-style-part="files-changed-file" className="min-w-0 truncate">
          {file.path}
        </span>
        <FileDeltaText additions={file.additions} deletions={file.deletions} />
      </button>
    </div>
  )

  const moreFilesLabel = `Show ${hiddenFileCount} more ${hiddenFileCount === 1 ? 'file' : 'files'}`
  const toggleLabel = isFileListExpanded ? 'Collapse files' : moreFilesLabel

  return (
    <div
      data-streaming-style-part="files-changed-summary"
      className="overflow-hidden rounded-lg border border-neutral-200 bg-white text-sm leading-5 text-neutral-900 dark:border-neutral-800 dark:bg-neutral-950 dark:text-neutral-100"
    >
      <div
        data-streaming-style-part="files-changed-summary-header"
        className="group/files-changed-header flex min-h-14 cursor-default select-none items-center justify-between gap-3 border-b border-neutral-200 px-3 py-2 transition-colors hover:bg-neutral-50 dark:border-neutral-800 dark:hover:bg-white/5"
      >
        <button
          type="button"
          data-streaming-style-part="files-changed-summary-trigger"
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 border-none bg-transparent p-0 text-left text-current disabled:cursor-default"
          disabled={reviewDisabled}
          onClick={handleReview}
          aria-label="Review file changes"
        >
          <div className="grid size-9 shrink-0 place-items-center rounded-lg bg-neutral-50 text-neutral-600 dark:bg-neutral-900 dark:text-neutral-300">
            <FileDiff className="size-5" strokeWidth={1.8} />
          </div>
          <div className="min-w-0">
            <div data-streaming-style-part="files-changed-summary-total" className="truncate text-sm font-medium leading-5 text-neutral-900 dark:text-neutral-50">
              {totalLabel}
            </div>
            <div className="text-sm leading-5">
              {onReviewFileChanges ? (
                <>
                  <span className="group-hover/files-changed-header:hidden">
                    <FileDeltaText additions={additions} deletions={deletions} />
                  </span>
                  <span className="hidden items-center gap-1 text-neutral-500 group-hover/files-changed-header:inline-flex dark:text-neutral-400">
                    <span>Review changes</span>
                    <ArrowUpRight className="size-3.5" strokeWidth={1.8} />
                  </span>
                </>
              ) : (
                <FileDeltaText additions={additions} deletions={deletions} />
              )}
            </div>
          </div>
        </button>
        <div className="flex shrink-0 items-center gap-4 text-neutral-900 dark:text-neutral-100">
          <button
            type="button"
            data-streaming-style-part="files-changed-review"
            className="inline-flex min-h-7 items-center rounded-lg border border-neutral-200 bg-white px-2.5 text-sm leading-5 text-current shadow-[0_1px_1px_rgba(0,0,0,0.03)] transition-colors hover:bg-neutral-50 disabled:cursor-not-allowed disabled:opacity-35 dark:border-neutral-800 dark:bg-neutral-950 dark:hover:bg-neutral-900"
            disabled={reviewDisabled}
            onClick={handleReview}
            aria-label="Review file changes"
          >
            <span>Review</span>
          </button>
        </div>
      </div>

      <div>
        {visibleFiles.map((file, index) => (
          renderFileRow(file, hasOverflowFiles || index < visibleFiles.length - 1)
        ))}
        {isFileListExpanded && hasOverflowFiles ? (
          <motion.div
            id={overflowListId}
            data-streaming-style-part="files-changed-overflow"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            transition={FILE_CHANGE_SUMMARY_EXPAND_TRANSITION}
            style={{ overflow: 'hidden' }}
          >
            {overflowFiles.map((file) => renderFileRow(file, true))}
          </motion.div>
        ) : null}
        {hasOverflowFiles ? (
          <div>
            <button
              type="button"
              data-streaming-style-part="files-changed-more-toggle"
              aria-expanded={isFileListExpanded}
              aria-controls={isFileListExpanded ? overflowListId : undefined}
              className="flex min-h-9 w-full min-w-0 items-center gap-2 border-none bg-transparent px-3 text-left text-sm leading-5 text-neutral-600 transition-colors hover:bg-neutral-50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-neutral-300 dark:text-neutral-300 dark:hover:bg-white/5 dark:focus-visible:ring-neutral-700"
              onClick={() => setIsFileListExpanded((previous) => !previous)}
            >
              <span className="min-w-0 truncate">
                {toggleLabel}
              </span>
              <ChevronDown
                className={clsx(
                  'size-4 shrink-0 opacity-70 transition-transform duration-150',
                  isFileListExpanded && 'rotate-180',
                )}
                strokeWidth={1.8}
                aria-hidden="true"
              />
            </button>
          </div>
        ) : null}
      </div>
    </div>
  )
}
