import { BrowserWindow, app, ipcMain as electronIpcMain, type IpcMain, type WebContents } from 'electron'

import { getChatTurnService } from '@main/lib/chat/chat-turn-runtime'
import { updateRadiusWorktreeBranch } from '@main/features/worktrees/worktree-service'
import {
  PROJECT_GIT_CHECKOUT_BRANCH_CHANNEL,
  PROJECT_GIT_HEIGHT_TRACE_CHANNEL,
  PROJECT_GIT_BRANCH_DIFF_CHANNEL,
  PROJECT_GIT_BRANCH_DIFF_CANCEL_CHANNEL,
  PROJECT_GIT_BRANCH_DIFF_ENUMERATE_CHANNEL,
  PROJECT_GIT_BRANCH_DIFF_PATH_SUMMARY_CHANNEL,
  PROJECT_GIT_BRANCH_DIFF_FILE_CHANNEL,
  PROJECT_GIT_BRANCH_DIFF_FILES_CHANNEL,
  PROJECT_GIT_TURN_DIFF_ENUMERATE_CHANNEL,
  PROJECT_GIT_TURN_DIFF_FILES_CHANNEL,
  PROJECT_GIT_CHANGED_EVENT,
  PROJECT_GIT_COMMIT_AND_CHECKOUT_BRANCH_CHANNEL,
  PROJECT_GIT_CREATE_AND_CHECKOUT_BRANCH_CHANNEL,
  PROJECT_GIT_OPEN_FILE_CHANNEL,
  PROJECT_GIT_STATUS_CHANNEL,
  PROJECT_GIT_UNWATCH_CHANGES_CHANNEL,
  PROJECT_GIT_WATCH_CHANGES_CHANNEL,
  type ProjectGitBranchDiffEnumerateRequest,
  type ProjectGitBranchDiffEnumerateResponse,
  type ProjectGitBranchDiffCancelRequest,
  type ProjectGitBranchDiffCancelResponse,
  type ProjectGitBranchDiffPathSummaryRequest,
  type ProjectGitBranchDiffPathSummaryResponse,
  type ProjectGitBranchDiffFileRequest,
  type ProjectGitBranchDiffFileResponse,
  type ProjectGitBranchDiffFilesRequest,
  type ProjectGitBranchDiffFilesResponse,
  type ProjectGitTurnDiffEnumerateRequest,
  type ProjectGitTurnDiffEnumerateResponse,
  type ProjectGitTurnDiffFilesRequest,
  type ProjectGitTurnDiffFilesResponse,
  type ProjectGitBranchDiffRequest,
  type ProjectGitBranchDiffResponse,
  type ProjectGitCheckoutBranchRequest,
  type ProjectGitCommitAndCheckoutBranchRequest,
  type ProjectGitOpenFileRequest,
  type ProjectGitOpenFileResponse,
  type ProjectGitStatusRequest,
  type ProjectGitStatusResponse,
  type ProjectGitUnwatchChangesRequest,
  type ProjectGitUnwatchChangesResponse,
  type ProjectGitWatchChangesRequest,
  type ProjectGitWatchChangesResponse,
} from '@shared/project-git/contracts'
import {
  checkoutProjectBranch,
  commitAndCheckoutProjectBranch,
  createAndCheckoutProjectBranch,
  getProjectGitBranchDiff,
  getProjectGitStatus,
} from './project-git.ts'
import { openProjectGitFile } from './open-project-git-file-native.ts'
import { readBranchDiffFile, readBranchDiffFiles } from './branch-diff.ts'
import {
  cancelBranchDiffInBackground,
  enumerateBranchDiffInBackground,
  summarizeBranchDiffPathsInBackground,
} from './project-git-background.ts'
import { childTurnDiffDataSource } from '../chat/subagent-turn-diff'
import { enumerateTurnDiff, readTurnDiffFiles, type TurnDiffDataSource } from './turn-diff.ts'
import {
  onProjectGitChanged,
  unwatchProjectGitChanges,
  watchProjectGitChanges,
} from './project-git-change-service.ts'
import { appendUtf8File } from '../encoding/safe-utf8.ts'
import { projectGitHeightTraceFile } from './height-trace-file.ts'

async function turnDiffDataSource(request: ProjectGitTurnDiffEnumerateRequest): Promise<TurnDiffDataSource> {
  const child = childTurnDiffDataSource(request?.conversationId, request?.turnId)
  if (child) return child
  const chatTurnService = await getChatTurnService()
  return {
    getConversationIdForTurn: (turnId) => chatTurnService.getConversationIdForTurn(turnId),
    getFileChangesForTurn: (turnId, projectPath) => chatTurnService.getFileChangesForTurn(turnId, projectPath),
    getFileChangeSummariesForTurn: (turnId, projectPath) => chatTurnService.getFileChangeSummariesForTurn(turnId, projectPath),
  }
}

const watchIdsByWebContentsId = new Map<number, Set<string>>()
let changeBroadcasterRegistered = false

const HEIGHT_TRACE_FILE = projectGitHeightTraceFile()
const DIFF_RESTORE_DEBUG_ENABLED = !app.isPackaged

function syncWorktreeBranch(response: ProjectGitStatusResponse): ProjectGitStatusResponse {
  if (response.success) {
    updateRadiusWorktreeBranch({
      rootPath: response.projectPath,
      branch: response.currentBranch,
    })
  }
  return response
}

function logDiffRestoreDebug(event: string, details: Record<string, unknown> = {}): void {
  if (!DIFF_RESTORE_DEBUG_ENABLED) return
  console.info('[project-git:diff-restore-main]', event, details)
}

export function registerProjectGitHandlers(ipcMain: Pick<IpcMain, 'handle' | 'on'> = electronIpcMain): void {
  registerChangeBroadcaster()

  // Dev-only height instrumentation sink: the renderer streams expected vs
  // rendered row heights here so they can be inspected without DevTools.
  ipcMain.on(PROJECT_GIT_HEIGHT_TRACE_CHANNEL, (_event, line: unknown) => {
    if (app.isPackaged) return
    const record = { at: new Date().toISOString(), ...(typeof line === 'object' && line !== null ? line : { line }) }
    void appendUtf8File(HEIGHT_TRACE_FILE, `${JSON.stringify(record)}\n`).catch(() => {})
  })

  ipcMain.handle(
    PROJECT_GIT_STATUS_CHANNEL,
    async (_event, request: ProjectGitStatusRequest): Promise<ProjectGitStatusResponse> =>
      syncWorktreeBranch(await getProjectGitStatus(request?.projectPath ?? '')),
  )
  ipcMain.handle(
    PROJECT_GIT_BRANCH_DIFF_CHANNEL,
    (_event, request: ProjectGitBranchDiffRequest): Promise<ProjectGitBranchDiffResponse> =>
      getProjectGitBranchDiff(request?.projectPath ?? '', request?.baseBranch ?? null),
  )
  ipcMain.handle(
    PROJECT_GIT_BRANCH_DIFF_ENUMERATE_CHANNEL,
    async (_event, request: ProjectGitBranchDiffEnumerateRequest): Promise<ProjectGitBranchDiffEnumerateResponse> => {
      const startedAt = performance.now()
      logDiffRestoreDebug('branch-diff-enumerate:start', {
        projectPath: request?.projectPath ?? '',
        baseBranch: request?.baseBranch ?? null,
        mode: request?.mode ?? 'branch',
      })
      try {
        const response = await enumerateBranchDiffInBackground(request ?? { projectPath: '' })
        logDiffRestoreDebug('branch-diff-enumerate:success', {
          projectPath: response.projectPath,
          success: response.success,
          fileCount: response.success ? response.files.length : null,
          currentBranch: response.success ? response.currentBranch : null,
          baseBranch: response.success ? response.baseBranch : response.baseBranch,
          error: response.success ? null : response.error,
          elapsedMs: Math.round(performance.now() - startedAt),
        })
        return response
      } catch (error) {
        logDiffRestoreDebug('branch-diff-enumerate:throw', {
          message: error instanceof Error ? error.message : String(error),
          elapsedMs: Math.round(performance.now() - startedAt),
        })
        throw error
      }
    },
  )
  ipcMain.handle(
    PROJECT_GIT_BRANCH_DIFF_CANCEL_CHANNEL,
    (_event, request: ProjectGitBranchDiffCancelRequest): ProjectGitBranchDiffCancelResponse =>
      cancelBranchDiffInBackground(request?.requestId ?? ''),
  )
  ipcMain.handle(
    PROJECT_GIT_BRANCH_DIFF_PATH_SUMMARY_CHANNEL,
    (_event, request: ProjectGitBranchDiffPathSummaryRequest): Promise<ProjectGitBranchDiffPathSummaryResponse> =>
      summarizeBranchDiffPathsInBackground(request ?? { projectPath: '', paths: [] }),
  )
  ipcMain.handle(
    PROJECT_GIT_BRANCH_DIFF_FILE_CHANNEL,
    (_event, request: ProjectGitBranchDiffFileRequest): Promise<ProjectGitBranchDiffFileResponse> =>
      readBranchDiffFile(
        request?.projectPath ?? '',
        request?.path ?? '',
        request?.baseBlobOid ?? null,
        request?.mode ?? 'branch',
        request?.currentBlobOid ?? null,
      ),
  )
  ipcMain.handle(
    PROJECT_GIT_BRANCH_DIFF_FILES_CHANNEL,
    (_event, request: ProjectGitBranchDiffFilesRequest): Promise<ProjectGitBranchDiffFilesResponse> =>
      readBranchDiffFiles(
        request?.projectPath ?? '',
        Array.isArray(request?.files) ? request.files : [],
        request?.baseCommitOid ?? null,
      ),
  )
  ipcMain.handle(
    PROJECT_GIT_TURN_DIFF_ENUMERATE_CHANNEL,
    async (_event, request: ProjectGitTurnDiffEnumerateRequest): Promise<ProjectGitTurnDiffEnumerateResponse> =>
      enumerateTurnDiff(
        request?.projectPath ?? '',
        request?.conversationId ?? '',
        request?.turnId ?? '',
        await turnDiffDataSource(request),
      ),
  )
  ipcMain.handle(
    PROJECT_GIT_TURN_DIFF_FILES_CHANNEL,
    async (_event, request: ProjectGitTurnDiffFilesRequest): Promise<ProjectGitTurnDiffFilesResponse> =>
      readTurnDiffFiles(
        request?.projectPath ?? '',
        request?.conversationId ?? '',
        request?.turnId ?? '',
        Array.isArray(request?.files) ? request.files : [],
        await turnDiffDataSource(request),
      ),
  )
  ipcMain.handle(
    PROJECT_GIT_OPEN_FILE_CHANNEL,
    (_event, request: ProjectGitOpenFileRequest): Promise<ProjectGitOpenFileResponse> =>
      openProjectGitFile(request?.projectPath ?? '', request?.filePath ?? '', request?.app),
  )
  ipcMain.handle(
    PROJECT_GIT_WATCH_CHANGES_CHANNEL,
    async (event, request: ProjectGitWatchChangesRequest): Promise<ProjectGitWatchChangesResponse> => {
      const response = await watchProjectGitChanges(request?.projectPath ?? '')
      if (response.success) {
        registerWebContentsWatch(event.sender, response.watchId)
      }
      return response
    },
  )
  ipcMain.handle(
    PROJECT_GIT_UNWATCH_CHANGES_CHANNEL,
    async (_event, request: ProjectGitUnwatchChangesRequest): Promise<ProjectGitUnwatchChangesResponse> => {
      const watchId = request?.watchId ?? ''
      unregisterWebContentsWatch(watchId)
      return unwatchProjectGitChanges(watchId)
    },
  )
  ipcMain.handle(
    PROJECT_GIT_CHECKOUT_BRANCH_CHANNEL,
    async (_event, request: ProjectGitCheckoutBranchRequest): Promise<ProjectGitStatusResponse> =>
      syncWorktreeBranch(await checkoutProjectBranch(
        request?.projectPath ?? '',
        request?.branchName ?? '',
        { stashUncommitted: request?.stashUncommitted === true },
      )),
  )
  ipcMain.handle(
    PROJECT_GIT_CREATE_AND_CHECKOUT_BRANCH_CHANNEL,
    async (_event, request: ProjectGitCheckoutBranchRequest): Promise<ProjectGitStatusResponse> =>
      syncWorktreeBranch(await createAndCheckoutProjectBranch(
        request?.projectPath ?? '',
        request?.branchName ?? '',
      )),
  )
  ipcMain.handle(
    PROJECT_GIT_COMMIT_AND_CHECKOUT_BRANCH_CHANNEL,
    async (_event, request: ProjectGitCommitAndCheckoutBranchRequest): Promise<ProjectGitStatusResponse> =>
      syncWorktreeBranch(await commitAndCheckoutProjectBranch(
        request?.projectPath ?? '',
        request?.branchName ?? '',
        request?.message ?? '',
        request?.paths ?? [],
        { includeUnstaged: request?.includeUnstaged !== false },
      )),
  )
}

function registerChangeBroadcaster(): void {
  if (changeBroadcasterRegistered) return
  changeBroadcasterRegistered = true
  onProjectGitChanged((payload) => {
    if (Object.hasOwn(payload, 'currentBranch')) {
      updateRadiusWorktreeBranch({
        rootPath: payload.gitRoot,
        branch: payload.currentBranch ?? null,
      })
    }
    for (const window of BrowserWindow.getAllWindows()) {
      if (window.isDestroyed() || window.webContents.isDestroyed()) continue
      window.webContents.send(PROJECT_GIT_CHANGED_EVENT, payload)
    }
  })
}

const watchCleanupHookedWebContentsIds = new Set<number>()

function registerWebContentsWatch(webContents: WebContents, watchId: string): void {
  const webContentsId = webContents.id
  let watchIds = watchIdsByWebContentsId.get(webContentsId)
  if (!watchIds) {
    watchIds = new Set()
    watchIdsByWebContentsId.set(webContentsId, watchIds)
  }
  watchIds.add(watchId)

  if (!watchCleanupHookedWebContentsIds.has(webContentsId)) {
    watchCleanupHookedWebContentsIds.add(webContentsId)
    webContents.once('destroyed', () => {
      watchCleanupHookedWebContentsIds.delete(webContentsId)
      cleanupWebContentsWatches(webContentsId)
    })
    // A reload or navigation tears the page down without unmount cleanup
    // ever running in the renderer; release its watches here or they would
    // leak until the window closes (the fresh page re-registers its own).
    webContents.on('did-start-navigation', (details) => {
      if (!details.isMainFrame || details.isSameDocument) return
      cleanupWebContentsWatches(webContentsId)
    })
  }
}

function unregisterWebContentsWatch(watchId: string): void {
  for (const [webContentsId, watchIds] of watchIdsByWebContentsId) {
    if (!watchIds.delete(watchId)) continue
    if (watchIds.size === 0) {
      watchIdsByWebContentsId.delete(webContentsId)
    }
    return
  }
}

function cleanupWebContentsWatches(webContentsId: number): void {
  const watchIds = watchIdsByWebContentsId.get(webContentsId)
  if (!watchIds) return
  watchIdsByWebContentsId.delete(webContentsId)
  for (const watchId of watchIds) {
    void unwatchProjectGitChanges(watchId)
  }
}
