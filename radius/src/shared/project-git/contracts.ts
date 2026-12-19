export const PROJECT_GIT_STATUS_CHANNEL = 'browser-shell:project-git:status'
export const PROJECT_GIT_CHECKOUT_BRANCH_CHANNEL = 'browser-shell:project-git:checkout-branch'
export const PROJECT_GIT_CREATE_AND_CHECKOUT_BRANCH_CHANNEL = 'browser-shell:project-git:create-and-checkout-branch'
export const PROJECT_GIT_COMMIT_AND_CHECKOUT_BRANCH_CHANNEL = 'browser-shell:project-git:commit-and-checkout-branch'
export const PROJECT_GIT_BRANCH_DIFF_CHANNEL = 'browser-shell:project-git:branch-diff'
export const PROJECT_GIT_BRANCH_DIFF_ENUMERATE_CHANNEL = 'browser-shell:project-git:branch-diff-enumerate'
export const PROJECT_GIT_BRANCH_DIFF_CANCEL_CHANNEL = 'browser-shell:project-git:branch-diff-cancel'
export const PROJECT_GIT_BRANCH_DIFF_PATH_SUMMARY_CHANNEL = 'browser-shell:project-git:branch-diff-path-summary'
export const PROJECT_GIT_BRANCH_DIFF_FILE_CHANNEL = 'browser-shell:project-git:branch-diff-file'
export const PROJECT_GIT_BRANCH_DIFF_FILES_CHANNEL = 'browser-shell:project-git:branch-diff-files'
export const PROJECT_GIT_TURN_DIFF_ENUMERATE_CHANNEL = 'browser-shell:project-git:turn-diff-enumerate'
export const PROJECT_GIT_TURN_DIFF_FILES_CHANNEL = 'browser-shell:project-git:turn-diff-files'
export const PROJECT_GIT_OPEN_FILE_CHANNEL = 'browser-shell:project-git:open-file'
export const PROJECT_GIT_WATCH_CHANGES_CHANNEL = 'browser-shell:project-git:watch-changes'
export const PROJECT_GIT_UNWATCH_CHANGES_CHANNEL = 'browser-shell:project-git:unwatch-changes'
/** Dev-only diff row-height instrumentation, appended to a JSONL file by the main process. */
export const PROJECT_GIT_HEIGHT_TRACE_CHANNEL = 'browser-shell:project-git:height-trace'
export const PROJECT_GIT_CHANGED_EVENT = 'browser-shell:project-git:changed'

export interface ProjectGitStatusRequest {
  projectPath: string
}

export interface ProjectGitBranchDiffRequest {
  projectPath: string
  baseBranch?: string | null
}

export type ProjectGitOpenFileExternalApp =
  | 'finder'
  | 'cursor'
  | 'vscode'
  | 'vscode-insiders'
  | 'zed'
  | 'windsurf'
  | 'sublime'
  | 'xcode'
  | 'warp'
  | 'terminal'
  | 'iterm'
  | 'ghostty'
  | 'intellij'
  | 'webstorm'
  | 'pycharm'
  | 'phpstorm'
  | 'rubymine'
  | 'goland'
  | 'clion'
  | 'rider'
  | 'datagrip'
  | 'appcode'
  | 'fleet'
  | 'rustrover'
  | 'system'

export const PROJECT_GIT_OPEN_FILE_APP_OPTIONS = [
  { id: 'cursor', label: 'Cursor' },
  { id: 'vscode', label: 'VS Code' },
  { id: 'vscode-insiders', label: 'VS Code Insiders' },
  { id: 'zed', label: 'Zed' },
  { id: 'windsurf', label: 'Windsurf' },
  { id: 'sublime', label: 'Sublime Text' },
  { id: 'xcode', label: 'Xcode' },
  { id: 'intellij', label: 'IntelliJ IDEA' },
  { id: 'webstorm', label: 'WebStorm' },
  { id: 'pycharm', label: 'PyCharm' },
  { id: 'phpstorm', label: 'PhpStorm' },
  { id: 'rubymine', label: 'RubyMine' },
  { id: 'goland', label: 'GoLand' },
  { id: 'clion', label: 'CLion' },
  { id: 'rider', label: 'Rider' },
  { id: 'datagrip', label: 'DataGrip' },
  { id: 'appcode', label: 'AppCode' },
  { id: 'fleet', label: 'Fleet' },
  { id: 'rustrover', label: 'RustRover' },
  { id: 'warp', label: 'Warp' },
  { id: 'terminal', label: 'Terminal' },
  { id: 'iterm', label: 'iTerm' },
  { id: 'ghostty', label: 'Ghostty' },
  { id: 'finder', label: 'Finder' },
  { id: 'system', label: 'System Default' },
] as const satisfies ReadonlyArray<{
  id: ProjectGitOpenFileExternalApp
  label: string
}>

export interface ProjectGitOpenFileRequest {
  projectPath: string
  filePath: string
  app?: ProjectGitOpenFileExternalApp
}

export type ProjectGitOpenFileResponse =
  | {
      success: true
      projectPath: string
      filePath: string
      app: ProjectGitOpenFileExternalApp
    }
  | {
      success: false
      projectPath: string
      filePath: string
      app: ProjectGitOpenFileExternalApp
      error: string
    }

export interface ProjectGitCheckoutBranchRequest {
  projectPath: string
  branchName: string
  stashUncommitted?: boolean
}

export interface ProjectGitCommitAndCheckoutBranchRequest extends ProjectGitCheckoutBranchRequest {
  message: string
  includeUnstaged?: boolean
  paths?: string[]
}

export interface ProjectGitBranch {
  name: string
  isCurrent: boolean
  uncommittedFileCount: number
  source?: 'local' | 'remote' | 'cloud'
}

export interface ProjectGitChangedFile {
  path: string
  additions: number
  deletions: number
}

export interface ProjectGitBranchDiffFile {
  path: string
  previousPath?: string
  status: 'added' | 'modified' | 'deleted' | 'renamed' | 'binary'
  additions: number
  deletions: number
}

export type ProjectGitBranchDiffResponse =
  | {
      success: true
      projectPath: string
      isGitRepository: true
      currentBranch: string | null
      defaultBranch: string | null
      baseBranch: string | null
      compareRef: string | null
      patch: string
      files: ProjectGitBranchDiffFile[]
    }
  | {
      success: false
      projectPath: string
      isGitRepository: boolean
      currentBranch: null
      defaultBranch: null
      baseBranch: string | null
      compareRef: string | null
      patch: ''
      files: []
      error: string
      errorType: ProjectGitErrorType
      execOutput?: string
    }

export type ProjectGitErrorType =
  | 'branch-already-exists'
  | 'branch-not-found'
  | 'blocked-by-working-tree-changes'
  | 'branch-in-other-worktree'
  | 'diff-cancelled'
  | 'diff-timeout'
  | 'diff-too-large'
  | 'diff-worker-unavailable'
  | 'failed-to-stash-changes'
  | 'git-command-failed'
  | 'invalid-branch-name'
  | 'not-git-repository'
  | 'turn-conversation-mismatch'
  | 'turn-not-found'

export interface ProjectGitBranchDiffEnumerateRequest {
  projectPath: string
  baseBranch?: string | null
  mode?: ProjectGitDiffMode
  requestId?: string
  maxFiles?: number
  includeHunkStats?: boolean
}

export interface ProjectGitBranchDiffCancelRequest {
  requestId: string
}

export type ProjectGitBranchDiffCancelResponse =
  | {
      success: true
      requestId: string
      cancelled: boolean
    }
  | {
      success: false
      requestId: string
      cancelled: false
      error: string
    }

export type ProjectGitBranchDiffStatus = 'added' | 'modified' | 'deleted'
export type ProjectGitDiffMode = 'branch' | 'staged' | 'unstaged'

export interface ProjectGitBranchDiffEnumerateFile {
  /** Path relative to the attached project folder, forward-slash separated. */
  path: string
  status: ProjectGitBranchDiffStatus
  /** Cheap line-count metadata from Git or bounded summary inspection when available. */
  additions: number
  /** Cheap line-count metadata from Git or bounded summary inspection when available. */
  deletions: number
  /** False only when line counts are intentionally deferred because summary inspection was unsafe. */
  hasLineStats: boolean
  /** Blob oid on the left side of the comparison, or `null` for added files. */
  baseBlobOid: string | null
  /** Blob oid on the right side of the comparison, or `null` for deleted files. */
  currentBlobOid: string | null
  /** True when either side is binary. The renderer should not request content. */
  isBinary: boolean
  /** Stable content identity for caching and stale-response detection. */
  revision: string
  /** Best-effort changed byte count when known cheaply. */
  changedBytes?: number | null
  /** Best-effort longest changed line byte count when known cheaply. */
  maxChangedLineBytes?: number | null
  /** True when summary metadata alone proves the body should not render. */
  tooLarge?: boolean
  /** Why summary metadata says the body should not render. */
  renderBlockReason?: 'directory' | 'hard-file-limit'
  /** Exact unified=3 patch shape from enumerate-time hunk headers, when available. */
  patchHunkStats?: ProjectGitPatchHunkStats | null
  /** First changed line in the post-edit file, when the agent reported it. */
  firstChangedLine?: number | null
}

/** Measured from `@@` hunk headers during enumerate; lets the renderer reserve exact diff body space before the patch loads. */
export interface ProjectGitPatchHunkStats {
  /** UTF-8 byte length of this file's single-file unified patch section. */
  patchBytes: number
  /** Number of hunks in the unified=3 patch. */
  hunkCount: number
  /** Unified-view line rows: additions + deletions + patch context lines. */
  lineRowCount: number
  /** Collapsed-gap separator chips the renderer will draw. */
  separatorCount: number
}

export type ProjectGitBranchDiffEnumerateResponse =
  | {
      success: true
      projectPath: string
      isGitRepository: true
      mode: ProjectGitDiffMode
      currentBranch: string | null
      baseBranch: string | null
      baseCommitOid: string | null
      changeVersion?: number
      files: ProjectGitBranchDiffEnumerateFile[]
    }
  | {
      success: false
      projectPath: string
      isGitRepository: boolean
      mode: ProjectGitDiffMode
      currentBranch: null
      baseBranch: string | null
      baseCommitOid: null
      changeVersion?: number
      files: []
      error: string
      errorType: ProjectGitErrorType
    }

export interface ProjectGitBranchDiffPathSummaryRequest {
  projectPath: string
  baseBranch?: string | null
  mode?: ProjectGitDiffMode
  paths: string[]
}

export type ProjectGitBranchDiffPathSummaryResponse =
  | {
      success: true
      projectPath: string
      isGitRepository: true
      mode: ProjectGitDiffMode
      currentBranch: string | null
      baseBranch: string | null
      baseCommitOid: string | null
      changeVersion?: number
      files: ProjectGitBranchDiffEnumerateFile[]
      removedPaths: string[]
    }
  | {
      success: false
      projectPath: string
      isGitRepository: boolean
      mode: ProjectGitDiffMode
      currentBranch: null
      baseBranch: string | null
      baseCommitOid: null
      changeVersion?: number
      files: []
      removedPaths: []
      error: string
      errorType: ProjectGitErrorType
    }

export interface ProjectGitBranchDiffFileRequest {
  projectPath: string
  path: string
  mode?: ProjectGitDiffMode
  baseBlobOid: string | null
  currentBlobOid?: string | null
}

export type ProjectGitBranchDiffFilesItemRequest = Omit<ProjectGitBranchDiffFileRequest, 'projectPath'>

export interface ProjectGitBranchDiffFilesRequest {
  projectPath: string
  files: ProjectGitBranchDiffFilesItemRequest[]
  /**
   * Enumerate-snapshot base commit for branch mode. Lets the main process
   * produce unified patches with `git diff <oid>` instead of shipping full
   * file contents.
   */
  baseCommitOid?: string | null
}

export interface ProjectGitTurnDiffEnumerateRequest {
  projectPath: string
  conversationId: string
  turnId: string
}

export type ProjectGitTurnDiffEnumerateResponse =
  | {
      success: true
      projectPath: string
      conversationId: string
      turnId: string
      isGitRepository: true
      files: ProjectGitBranchDiffEnumerateFile[]
    }
  | {
      success: false
      projectPath: string
      conversationId: string
      turnId: string
      isGitRepository: boolean
      files: []
      error: string
      errorType: ProjectGitErrorType
    }

export interface ProjectGitTurnDiffFilesRequest {
  projectPath: string
  conversationId: string
  turnId: string
  files: ProjectGitBranchDiffFilesItemRequest[]
}

export type ProjectGitTurnDiffFilesResponse = ProjectGitBranchDiffFilesResponse

export type ProjectGitBranchDiffFileResponse =
  | {
      success: true
      projectPath: string
      path: string
      mode: ProjectGitDiffMode
      baseBlobOid: string | null
      /**
       * Unified git patch for this file (`git diff` output, `--unified=3`).
       * When set, the content fields are `null` and the renderer parses the
       * patch instead — payload scales with change size, not file size.
       */
      patch?: string | null
      /** UTF-8 contents on the left side, `null` for added files or binaries. */
      baseContent: string | null
      /** UTF-8 contents on the right side, `null` for deleted files or binaries. */
      currentContent: string | null
      isBinary: boolean
      /** Agent display-oriented diff, preserved for turn-scoped agent edits. */
      displayDiff?: string | null
      /** First changed line in the post-edit file, when the agent reported it. */
      firstChangedLine?: number | null
    }
  | {
      success: false
      projectPath: string
      path: string
      mode: ProjectGitDiffMode
      baseBlobOid: string | null
      patch?: null
      baseContent: null
      currentContent: null
      isBinary: false
      error: string
      errorType: ProjectGitErrorType
    }

export type ProjectGitBranchDiffFilesResponse =
  | {
      success: true
      projectPath: string
      files: ProjectGitBranchDiffFileResponse[]
    }
  | {
      success: false
      projectPath: string
      files: ProjectGitBranchDiffFileResponse[]
      error: string
      errorType: ProjectGitErrorType
    }

export type ProjectGitStatusResponse =
  | {
      success: true
      projectPath: string
      isGitRepository: boolean
      currentBranch: string | null
      defaultBranch: string | null
      dirtyFileCount: number
      branches: ProjectGitBranch[]
      requestId?: number
      requestKind?: ProjectGitRequestKind
      stashRef?: string | null
    }
  | {
      success: false
      projectPath: string
      isGitRepository: boolean
      currentBranch: null
      defaultBranch: null
      dirtyFileCount: 0
      branches: []
      error: string
      errorType: ProjectGitErrorType
      worktreePath?: string
      conflictedPaths?: string[]
      changedFiles?: ProjectGitChangedFile[]
      execOutput?: string
      requestId?: number
      requestKind?: ProjectGitRequestKind
    }

export type ProjectGitRequestKind = 'refresh' | 'checkout' | 'create-checkout' | 'commit-checkout'

export interface ProjectGitWatchChangesRequest {
  projectPath: string
}

export type ProjectGitWatchChangesResponse =
  | {
      success: true
      watchId: string
      projectPath: string
      changeVersion: number
    }
  | {
      success: false
      watchId: null
      projectPath: string
      changeVersion: number
      error: string
      errorType: ProjectGitErrorType
    }

export interface ProjectGitUnwatchChangesRequest {
  watchId: string
}

export type ProjectGitUnwatchChangesResponse =
  | {
      success: true
      watchId: string
    }
  | {
      success: false
      watchId: string
      error: string
    }

export type ProjectGitChangeSource = 'watcher' | 'agent' | 'git-metadata'

export interface ProjectGitChangedEvent {
  watchId: string
  projectPath: string
  gitRoot: string
  changeVersion: number
  source: ProjectGitChangeSource
  reason: string
  /** Present when the checked-out HEAD changed; null means detached HEAD. */
  currentBranch?: string | null
  paths?: string[]
}
