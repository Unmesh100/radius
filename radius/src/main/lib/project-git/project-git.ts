import { execFile } from 'node:child_process'
import { statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import type {
  ProjectGitBranch,
  ProjectGitBranchDiffFile,
  ProjectGitBranchDiffResponse,
  ProjectGitChangedFile,
  ProjectGitErrorType,
  ProjectGitStatusResponse,
} from '@shared/project-git/contracts'
import { parseGitBranchNames, rankProjectGitBranchNames } from './branch-ranking.ts'
import {
  countPorcelainStatusFiles,
  extractCheckoutConflictedPaths,
  parseNumstatFiles,
  parsePorcelainStatusFiles,
} from './status-parsing.ts'

export {
  parseGitBranchNames,
  rankProjectGitBranchNames,
} from './branch-ranking.ts'
export {
  countPorcelainStatusFiles,
  extractCheckoutConflictedPaths,
  parseNumstatFiles,
  parsePorcelainStatusFiles,
} from './status-parsing.ts'

const GIT_TIMEOUT_MS = 5000
const FALLBACK_DEFAULT_BRANCH_NAMES = ['main', 'master', 'trunk'] as const
const CHECKOUT_STASH_MESSAGE = 'Stashed Radius branch checkout changes'
const NO_LOCAL_CHANGES_TO_SAVE = 'No local changes to save'

interface CheckoutProjectBranchOptions {
  stashUncommitted?: boolean
}

interface CommitAndCheckoutProjectBranchOptions {
  includeUnstaged?: boolean
}

interface GitResult {
  stdout: string
  stderr: string
}

class GitCommandError extends Error {
  readonly stdout: string
  readonly stderr: string

  constructor(message: string, stdout: string, stderr: string) {
    super(message)
    this.stdout = stdout
    this.stderr = stderr
  }

  get output(): string {
    return [this.stderr, this.stdout].filter(Boolean).join('\n').trim()
  }
}

function git(projectPath: string, args: string[]): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      ['-C', projectPath, ...args],
      {
        encoding: 'utf8',
        timeout: GIT_TIMEOUT_MS,
          maxBuffer: 16 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        if (error) {
          reject(new GitCommandError(error.message, stdout, stderr))
          return
        }
        resolve({ stdout, stderr })
      },
    )
  })
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function normalizeProjectPath(projectPath: string): string {
  return projectPath.trim()
}

function emptyStatus(projectPath: string, isGitRepository = false): ProjectGitStatusResponse {
  return {
    success: true,
    projectPath,
    isGitRepository,
    currentBranch: null,
    defaultBranch: null,
    dirtyFileCount: 0,
    branches: [],
  }
}

function failure(
  projectPath: string,
  error: unknown,
  errorType: ProjectGitErrorType = 'git-command-failed',
  options: {
    isGitRepository?: boolean
    worktreePath?: string
    conflictedPaths?: string[]
    changedFiles?: ProjectGitChangedFile[]
  } = {},
): ProjectGitStatusResponse {
  const message = getErrorMessage(error)
  return {
    success: false,
    projectPath,
    isGitRepository: options.isGitRepository ?? false,
    currentBranch: null,
    defaultBranch: null,
    dirtyFileCount: 0,
    branches: [],
    error: message,
    errorType,
    ...(options.worktreePath ? { worktreePath: options.worktreePath } : {}),
    ...(options.conflictedPaths ? { conflictedPaths: options.conflictedPaths } : {}),
    ...(options.changedFiles ? { changedFiles: options.changedFiles } : {}),
    ...(error instanceof GitCommandError ? { execOutput: error.output } : {}),
  }
}

function branchDiffFailure(
  projectPath: string,
  error: unknown,
  errorType: ProjectGitErrorType = 'git-command-failed',
  options: {
    isGitRepository?: boolean
    baseBranch?: string | null
    compareRef?: string | null
  } = {},
): ProjectGitBranchDiffResponse {
  return {
    success: false,
    projectPath,
    isGitRepository: options.isGitRepository ?? false,
    currentBranch: null,
    defaultBranch: null,
    baseBranch: options.baseBranch ?? null,
    compareRef: options.compareRef ?? null,
    patch: '',
    files: [],
    error: getErrorMessage(error),
    errorType,
    ...(error instanceof GitCommandError ? { execOutput: error.output } : {}),
  }
}

export async function getProjectGitStatus(rawProjectPath: string): Promise<ProjectGitStatusResponse> {
  const projectPath = normalizeProjectPath(rawProjectPath)
  if (!projectPath || !isDirectory(projectPath)) return emptyStatus(projectPath)

  try {
    await git(projectPath, ['rev-parse', '--is-inside-work-tree'])
  } catch {
    return emptyStatus(projectPath)
  }

  try {
    const root = await getGitRoot(projectPath)
    const [{ stdout: currentStdout }, branchNames, defaultBranch, { stdout: statusStdout }] = await Promise.all([
      git(root, ['branch', '--show-current']),
      getRecentBranchNames(root),
      getDefaultBranch(root),
      git(projectPath, ['status', '--porcelain=v1', '-z']),
    ])
    const currentBranch = currentStdout.trim() || null
    const dirtyCount = countPorcelainStatusFiles(statusStdout)
    if (currentBranch && !branchNames.includes(currentBranch)) {
      branchNames.unshift(currentBranch)
    }
    const rankedBranchNames = rankProjectGitBranchNames(branchNames, currentBranch, defaultBranch)
    const branches: ProjectGitBranch[] = rankedBranchNames.map((name) => ({
      name,
      isCurrent: currentBranch === name,
      uncommittedFileCount: currentBranch === name ? dirtyCount : 0,
    }))
    return {
      success: true,
      projectPath: root,
      isGitRepository: true,
      currentBranch,
      defaultBranch,
      dirtyFileCount: dirtyCount,
      branches,
    }
  } catch (error) {
    return failure(projectPath, error)
  }
}

export async function getProjectGitBranchDiff(
  rawProjectPath: string,
  requestedBaseBranch?: string | null,
): Promise<ProjectGitBranchDiffResponse> {
  const projectPath = normalizeProjectPath(rawProjectPath)
  if (!projectPath || !isDirectory(projectPath)) {
    return branchDiffFailure(projectPath, new Error('Project folder was not found.'), 'not-git-repository', {
      baseBranch: requestedBaseBranch ?? null,
    })
  }

  try {
    await git(projectPath, ['rev-parse', '--is-inside-work-tree'])
  } catch (error) {
    return branchDiffFailure(projectPath, error, 'not-git-repository', {
      baseBranch: requestedBaseBranch ?? null,
    })
  }

  try {
    const root = await getGitRoot(projectPath)
    const [{ stdout: currentStdout }, defaultBranch] = await Promise.all([
      git(root, ['branch', '--show-current']),
      getDefaultBranch(root),
    ])
    const currentBranch = currentStdout.trim() || null
    const baseBranch = requestedBaseBranch || defaultBranch
    const compareRef = await resolveBranchDiffCompareRef(root, currentBranch, baseBranch)

    const [patchResult, numstatResult, nameStatusResult, untracked] = await Promise.all([
      compareRef
        ? git(projectPath, ['diff', '--patch', '--binary', '--find-renames', '--relative', compareRef, '--', '.'])
        : Promise.resolve({ stdout: '', stderr: '' }),
      compareRef
        ? git(projectPath, ['diff', '--numstat', '--find-renames', '--relative', compareRef, '--', '.'])
        : Promise.resolve({ stdout: '', stderr: '' }),
      compareRef
        ? git(projectPath, ['diff', '--name-status', '--find-renames', '--relative', compareRef, '--', '.'])
        : Promise.resolve({ stdout: '', stderr: '' }),
      collectUntrackedDiffFiles(projectPath),
    ])

    return {
      success: true,
      projectPath,
      isGitRepository: true,
      currentBranch,
      defaultBranch,
      baseBranch,
      compareRef,
      patch: appendPatchSections([patchResult.stdout, ...untracked.patches]),
      files: [
        ...mergeDiffFileSummaries(nameStatusResult.stdout, numstatResult.stdout),
        ...untracked.files,
      ],
    }
  } catch (error) {
    return branchDiffFailure(projectPath, error, 'git-command-failed', {
      isGitRepository: true,
      baseBranch: requestedBaseBranch ?? null,
    })
  }
}

export async function checkoutProjectBranch(
  projectPath: string,
  branchName: string,
  options: CheckoutProjectBranchOptions = {},
): Promise<ProjectGitStatusResponse> {
  const normalizedBranch = branchName.trim()
  if (!normalizedBranch) return failure(projectPath, new Error('Branch name is required.'))
  try {
    const status = await getProjectGitStatus(projectPath)
    if (!status.success || !status.isGitRepository) return status
    if (!status.branches.some((branch) => branch.name === normalizedBranch)) {
      return failure(status.projectPath, new Error(`Branch "${normalizedBranch}" was not found.`), 'branch-not-found', {
        isGitRepository: true,
      })
    }
    return options.stashUncommitted
      ? checkoutWithStash(status.projectPath, normalizedBranch)
      : checkoutDirect(status.projectPath, normalizedBranch)
  } catch (error) {
    return failure(projectPath, error)
  }
}

export async function createAndCheckoutProjectBranch(
  projectPath: string,
  branchName: string,
): Promise<ProjectGitStatusResponse> {
  const normalizedBranch = branchName.trim()
  if (!normalizedBranch) return failure(projectPath, new Error('Branch name is required.'))
  try {
    const status = await getProjectGitStatus(projectPath)
    if (!status.success || !status.isGitRepository) return status
    if (status.branches.some((branch) => branch.name === normalizedBranch)) {
      return failure(status.projectPath, new Error('Branch already exists.'), 'branch-already-exists', {
        isGitRepository: true,
      })
    }
    try {
      await git(status.projectPath, ['check-ref-format', '--branch', normalizedBranch])
    } catch (error) {
      return failure(status.projectPath, error, 'invalid-branch-name', { isGitRepository: true })
    }
    try {
      await git(status.projectPath, ['checkout', '-b', normalizedBranch])
    } catch (error) {
      return await checkoutFailure(status.projectPath, error)
    }
    return getProjectGitStatus(status.projectPath)
  } catch (error) {
    return failure(projectPath, error)
  }
}

export async function commitAndCheckoutProjectBranch(
  projectPath: string,
  branchName: string,
  message: string,
  paths: string[] = [],
  options: CommitAndCheckoutProjectBranchOptions = {},
): Promise<ProjectGitStatusResponse> {
  const normalizedBranch = branchName.trim()
  const normalizedMessage = message.trim() || `Save changes before switching to ${normalizedBranch}`
  if (!normalizedBranch) return failure(projectPath, new Error('Branch name is required.'))

  try {
    const status = await getProjectGitStatus(projectPath)
    if (!status.success || !status.isGitRepository) return status
    if (!status.branches.some((branch) => branch.name === normalizedBranch)) {
      return failure(status.projectPath, new Error(`Branch "${normalizedBranch}" was not found.`), 'branch-not-found', {
        isGitRepository: true,
      })
    }
    if (status.dirtyFileCount > 0) {
      try {
        const pathsToCommit = paths.map((path) => path.trim()).filter(Boolean)
        if (options.includeUnstaged !== false) {
          if (pathsToCommit.length > 0) {
            await git(status.projectPath, ['add', '--', ...pathsToCommit])
          } else {
            await git(status.projectPath, ['add', '-A'])
          }
        }
        await git(status.projectPath, [
          'commit',
          '-m',
          normalizedMessage,
          ...(options.includeUnstaged !== false && pathsToCommit.length > 0 ? ['--', ...pathsToCommit] : []),
        ])
      } catch (error) {
        return failure(status.projectPath, error, 'git-command-failed', {
          isGitRepository: true,
          changedFiles: await safeGetChangedFiles(status.projectPath),
        })
      }
    }
    return checkoutProjectBranch(status.projectPath, normalizedBranch)
  } catch (error) {
    return failure(projectPath, error)
  }
}

async function checkoutDirect(projectPath: string, branchName: string): Promise<ProjectGitStatusResponse> {
  try {
    await git(projectPath, ['checkout', branchName])
  } catch (error) {
    // Resolve ownership from Git, independently of the wording or locale of stderr.
    const worktrees = await git(projectPath, ['worktree', 'list', '--porcelain', '-z']).catch(() => null)
    for (const record of worktrees?.stdout.split('\0\0') ?? []) {
      const [header, ...fields] = record.split('\0')
      if (!fields.includes(`branch refs/heads/${branchName}`) || fields.some(field => field.startsWith('prunable'))) continue
      const worktreePath = header.slice('worktree '.length)
      if (worktreePath !== projectPath && isDirectory(worktreePath)) {
        return failure(projectPath, error, 'branch-in-other-worktree', { isGitRepository: true, worktreePath })
      }
    }
    return await checkoutFailure(projectPath, error)
  }
  return getProjectGitStatus(projectPath)
}

async function checkoutWithStash(projectPath: string, branchName: string): Promise<ProjectGitStatusResponse> {
  const stashResult = await stashUncommittedChanges(projectPath)
  if (!stashResult.success) {
    return failure(projectPath, new Error(stashResult.error), 'failed-to-stash-changes', {
      isGitRepository: true,
      changedFiles: await safeGetChangedFiles(projectPath),
    })
  }

  try {
    await git(projectPath, ['checkout', branchName])
  } catch (error) {
    const rollbackError = stashResult.stashRef
      ? await restoreStash(projectPath, stashResult.stashRef)
      : null
    const checkoutResponse = await checkoutFailure(projectPath, error)
    if (!checkoutResponse.success && rollbackError) {
      return {
        ...checkoutResponse,
        error: `${checkoutResponse.error}\n${rollbackError}`,
      }
    }
    return checkoutResponse
  }

  const status = await getProjectGitStatus(projectPath)
  return status.success ? { ...status, stashRef: stashResult.stashRef } : status
}

async function stashUncommittedChanges(projectPath: string): Promise<
  | { success: true; stashRef: string | null }
  | { success: false; error: string }
> {
  try {
    const result = await git(projectPath, ['stash', 'push', '--include-untracked', '-m', CHECKOUT_STASH_MESSAGE])
    if (hasNoLocalChangesToSave(result)) return { success: true, stashRef: null }
    try {
      await git(projectPath, ['rev-parse', '--verify', 'refs/stash'])
    } catch (error) {
      const rollbackError = await restoreStash(projectPath, 'stash@{0}')
      const message = getErrorMessage(error) || 'Failed to resolve stash reference.'
      return {
        success: false,
        error: rollbackError ? `${message}\n${rollbackError}` : message,
      }
    }
    return { success: true, stashRef: 'stash@{0}' }
  } catch (error) {
    return { success: false, error: getErrorMessage(error) || 'Failed to stash changes.' }
  }
}

async function restoreStash(projectPath: string, stashRef: string): Promise<string | null> {
  try {
    await git(projectPath, ['stash', 'pop', stashRef])
    return null
  } catch (error) {
    return getErrorMessage(error) || 'Failed to restore stashed changes.'
  }
}

function hasNoLocalChangesToSave(result: GitResult): boolean {
  return result.stdout.includes(NO_LOCAL_CHANGES_TO_SAVE) || result.stderr.includes(NO_LOCAL_CHANGES_TO_SAVE)
}

async function getGitRoot(projectPath: string): Promise<string> {
  const { stdout } = await git(projectPath, ['rev-parse', '--show-toplevel'])
  return stdout.trim() || projectPath
}

async function getRecentBranchNames(projectPath: string): Promise<string[]> {
  const { stdout } = await git(projectPath, [
    'for-each-ref',
    '--sort=-committerdate',
    '--format=%(refname:short)',
    'refs/heads',
  ])
  return parseGitBranchNames(stdout)
}

async function getDefaultBranch(projectPath: string): Promise<string | null> {
  try {
    const { stdout } = await git(projectPath, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'])
    const remoteHead = stdout.trim()
    if (remoteHead) return remoteHead.replace(/^[^/]+\//, '')
  } catch {
    // Repositories without an origin/HEAD fall back to local branch names.
  }

  const branches = await getRecentBranchNames(projectPath)
  for (const branchName of FALLBACK_DEFAULT_BRANCH_NAMES) {
    if (branches.includes(branchName)) return branchName
  }
  return branches[0] ?? null
}

async function gitRefExists(projectPath: string, ref: string): Promise<boolean> {
  try {
    await git(projectPath, ['rev-parse', '--verify', '--quiet', ref])
    return true
  } catch {
    return false
  }
}

async function resolveBaseRef(projectPath: string, baseBranch: string): Promise<string | null> {
  const candidates = baseBranch.includes('/')
    ? [baseBranch]
    : [`origin/${baseBranch}`, baseBranch]

  for (const candidate of candidates) {
    if (await gitRefExists(projectPath, candidate)) return candidate
  }
  return null
}

async function resolveBranchDiffCompareRef(
  projectPath: string,
  currentBranch: string | null,
  baseBranch: string | null,
): Promise<string | null> {
  if (!(await gitRefExists(projectPath, 'HEAD'))) return null
  if (baseBranch && baseBranch !== currentBranch) {
    const baseRef = await resolveBaseRef(projectPath, baseBranch)
    if (baseRef) {
      try {
        const { stdout } = await git(projectPath, ['merge-base', 'HEAD', baseRef])
        return stdout.trim() || baseRef
      } catch {
        return baseRef
      }
    }
  }
  return 'HEAD'
}

export function parseGitNumstatOutput(output: string): Map<string, { additions: number; deletions: number; binary: boolean }> {
  const stats = new Map<string, { additions: number; deletions: number; binary: boolean }>()

  for (const line of output.split(/\r?\n/)) {
    if (!line.trim()) continue
    const parts = line.split('\t')
    if (parts.length < 3) continue

    const binary = parts[0] === '-' && parts[1] === '-'
    const additions = binary ? 0 : Number.parseInt(parts[0], 10)
    const deletions = binary ? 0 : Number.parseInt(parts[1], 10)
    const path = parts[parts.length - 1]?.trim()
    if (!path) continue

    stats.set(path, {
      additions: Number.isFinite(additions) ? additions : 0,
      deletions: Number.isFinite(deletions) ? deletions : 0,
      binary,
    })
  }

  return stats
}

export function parseGitNameStatusOutput(output: string): Array<Pick<ProjectGitBranchDiffFile, 'path' | 'previousPath' | 'status'>> {
  const files: Array<Pick<ProjectGitBranchDiffFile, 'path' | 'previousPath' | 'status'>> = []

  for (const line of output.split(/\r?\n/)) {
    if (!line.trim()) continue
    const [rawStatus, ...paths] = line.split('\t')
    if (!rawStatus || paths.length === 0) continue

    if (rawStatus.startsWith('R')) {
      const [previousPath, path] = paths
      if (path) files.push({ path, previousPath, status: 'renamed' })
      continue
    }

    const path = paths[0]
    if (!path) continue

    if (rawStatus === 'A') files.push({ path, status: 'added' })
    else if (rawStatus === 'D') files.push({ path, status: 'deleted' })
    else files.push({ path, status: 'modified' })
  }

  return files
}

export function mergeDiffFileSummaries(nameStatusOutput: string, numstatOutput: string): ProjectGitBranchDiffFile[] {
  const stats = parseGitNumstatOutput(numstatOutput)
  const statusEntries = parseGitNameStatusOutput(nameStatusOutput)
  const files: ProjectGitBranchDiffFile[] = []
  const seen = new Set<string>()

  for (const entry of statusEntries) {
    const fileStats = stats.get(entry.path) ?? { additions: 0, deletions: 0, binary: false }
    files.push({
      ...entry,
      status: fileStats.binary ? 'binary' : entry.status,
      additions: fileStats.additions,
      deletions: fileStats.deletions,
    })
    seen.add(entry.path)
  }

  for (const [path, fileStats] of stats) {
    if (seen.has(path)) continue
    files.push({
      path,
      status: fileStats.binary ? 'binary' : 'modified',
      additions: fileStats.additions,
      deletions: fileStats.deletions,
    })
  }

  return files
}

function countTextLines(contents: string): number {
  if (!contents) return 0
  const lines = contents.split('\n')
  return lines[lines.length - 1] === '' ? lines.length - 1 : lines.length
}

export function buildUntrackedFilePatch(filePath: string, contents: string): string {
  const lines = contents.split('\n')
  const hasTrailingNewline = lines[lines.length - 1] === ''
  const contentLines = hasTrailingNewline ? lines.slice(0, -1) : lines
  const lineCount = contentLines.length
  const body = contentLines.map(line => `+${line}`)

  if (!hasTrailingNewline && lineCount > 0) {
    body.push('\\ No newline at end of file')
  }

  return [
    `diff --git a/${filePath} b/${filePath}`,
    'new file mode 100644',
    'index 0000000..0000000',
    '--- /dev/null',
    `+++ b/${filePath}`,
    `@@ -0,0 +1,${lineCount} @@`,
    ...body,
  ].join('\n')
}

async function collectUntrackedDiffFiles(projectPath: string): Promise<{
  patches: string[]
  files: ProjectGitBranchDiffFile[]
}> {
  const { stdout } = await git(projectPath, ['ls-files', '--others', '--exclude-standard', '-z', '--', '.'])
  const paths = stdout.split('\0').map(path => path.trim()).filter(Boolean)
  const patches: string[] = []
  const files: ProjectGitBranchDiffFile[] = []

  for (const path of paths) {
    try {
      const contents = await readFile(join(projectPath, path), 'utf8')
      const isBinary = contents.includes('\0')
      files.push({
        path,
        status: isBinary ? 'binary' : 'added',
        additions: isBinary ? 0 : countTextLines(contents),
        deletions: 0,
      })
      if (!isBinary) patches.push(buildUntrackedFilePatch(path, contents))
    } catch {
      files.push({ path, status: 'binary', additions: 0, deletions: 0 })
    }
  }

  return { patches, files }
}

function appendPatchSections(sections: string[]): string {
  return sections
    .map(section => section.trimEnd())
    .filter(Boolean)
    .join('\n')
}

async function checkoutFailure(projectPath: string, error: unknown): Promise<ProjectGitStatusResponse> {
  if (!(error instanceof GitCommandError)) {
    return failure(projectPath, error, 'git-command-failed', { isGitRepository: true })
  }
  const conflictedPaths = extractCheckoutConflictedPaths(error.output)
  if (conflictedPaths.length > 0) {
    return failure(projectPath, error, 'blocked-by-working-tree-changes', {
      isGitRepository: true,
      conflictedPaths,
      changedFiles: await safeGetChangedFiles(projectPath),
    })
  }
  return failure(projectPath, error, 'git-command-failed', { isGitRepository: true })
}

async function getChangedFiles(projectPath: string): Promise<ProjectGitChangedFile[]> {
  const [{ stdout: unstagedStdout }, { stdout: stagedStdout }, { stdout: statusStdout }] = await Promise.all([
    git(projectPath, ['diff', '--numstat', '-z']),
    git(projectPath, ['diff', '--cached', '--numstat', '-z']),
    git(projectPath, ['status', '--porcelain=v1', '-z']),
  ])
  const byPath = new Map<string, ProjectGitChangedFile>()
  for (const file of [...parseNumstatFiles(stagedStdout), ...parseNumstatFiles(unstagedStdout)]) {
    const existing = byPath.get(file.path)
    if (existing) {
      existing.additions += file.additions
      existing.deletions += file.deletions
    } else {
      byPath.set(file.path, { ...file })
    }
  }
  for (const path of parsePorcelainStatusFiles(statusStdout)) {
    if (!byPath.has(path)) {
      byPath.set(path, { path, additions: 0, deletions: 0 })
    }
  }
  return [...byPath.values()]
}

async function safeGetChangedFiles(projectPath: string): Promise<ProjectGitChangedFile[]> {
  try {
    return await getChangedFiles(projectPath)
  } catch {
    return []
  }
}

function getErrorMessage(error: unknown): string {
  if (error instanceof GitCommandError) return error.output || error.message
  if (error instanceof Error) return error.message
  return String(error)
}
