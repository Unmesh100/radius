import type { FileDiffMetadata } from '@pierre/diffs'

import type {
  ProjectGitBranch,
  ProjectGitBranchDiffEnumerateFile,
  ProjectGitDiffMode,
} from '@shared/project-git/contracts'

export type ProjectGitDiffPanelProps = {
  projectPath: string
  initialFilePath?: string | null
  initialDiffMode?: ProjectGitDiffMode | null
  initialBaseBranch?: string | null
  projectLabel?: string | null
  conversationId?: string | null
  turnId?: string | null
  turnFiles?: ProjectGitDiffTurnFile[]
  onInitialContentReady?: () => void
  onTitleChange?: (title: string) => void
  onSelectionChange?: (selection: { mode: ProjectGitDiffMode | 'last-turn'; baseBranch: string | null }) => void
}

export type ProjectGitDiffTurnFile = {
  path: string
  projectPath?: string | null
  additions: number
  deletions: number
  displayDiffContent?: string | null
  diffContent?: string | null
  firstChangedLine?: number | null
}

export type FileDeferredLoadReason =
  | 'manual-load'
  | 'large-diff'
  | 'large-file'
  | 'medium-file'
  | 'huge-file'
  | 'content-size'
  | 'unknown-size'

export type FileLoadState =
  | { kind: 'pending' }
  | {
      kind: 'deferred'
      reason: FileDeferredLoadReason
      canLoad: boolean
    }
  | { kind: 'loading'; reason?: FileDeferredLoadReason }
  | { kind: 'binary' }
  | {
      kind: 'too-large'
      reason: 'directory' | 'hard-file-limit'
      canLoad: false
      title?: string
      message: string
    }
  | { kind: 'ready'; metadata: FileDiffMetadata }
  | { kind: 'refreshing'; metadata: FileDiffMetadata }
  | { kind: 'error'; message: string }

export type FileEntry = ProjectGitBranchDiffEnumerateFile & {
  key: string
  mode: ProjectGitDiffMode
  exactBodyKey: string
  revisionBodyKey: string
  bodyFamilyKey: string
  bodyMetadata: FileDiffMetadata | null
  load: FileLoadState
}

export type DiffTarget = {
  kind: 'project' | 'turn'
  projectPath: string
  conversationId: string | null
  mode: ProjectGitDiffMode
  baseBranch: string | null
  turnId: string | null
}

export type DiffSummarySnapshot = {
  target: DiffTarget
  targetKey: string
  files: ProjectGitBranchDiffEnumerateFile[]
  totals: DiffTotals
  partialTotals: boolean
  hasChanges: boolean
  error: string | null
  currentBranch: string | null
  baseBranch: string | null
  baseCommitOid: string | null
  mode: ProjectGitDiffMode
  changeVersion: number | null
  updatedAt: number
}

export type DiffBodySnapshot = {
  fileKey: string
  exactBodyKey: string
  revisionBodyKey: string
  bodyFamilyKey: string
  load: FileLoadState
  updatedAt: number
}

export type DiffPanelState = {
  loading: boolean
  hasLoaded: boolean
  selectedTarget: DiffTarget | null
  selectedTargetKey: string | null
  loadedTarget: DiffTarget | null
  loadingTarget: DiffTarget | null
  summariesByTargetKey: Record<string, DiffSummarySnapshot>
  bodiesByTargetKey: Record<string, Record<string, DiffBodySnapshot>>
  bodiesByRevisionKey: Record<string, DiffBodySnapshot>
  loadingSummaryKeys: Record<string, number>
  targetLruKeys: string[]
  files: FileEntry[]
  hasChanges: boolean
  error: string | null
  currentBranch: string | null
  baseBranch: string | null
  baseCommitOid: string | null
  mode: ProjectGitDiffMode
  changeVersion: number | null
}

export type DiffTotals = {
  additions: number
  deletions: number
}

export type BranchOptionsState = {
  loading: boolean
  branches: ProjectGitBranch[]
  currentBranch: string | null
  defaultBranch: string | null
  error: string | null
}
