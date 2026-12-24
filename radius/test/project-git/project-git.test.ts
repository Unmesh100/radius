import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  checkoutProjectBranch,
  commitAndCheckoutProjectBranch,
  countPorcelainStatusFiles,
  extractCheckoutConflictedPaths,
  getProjectGitBranchDiff,
  mergeDiffFileSummaries,
  parseGitBranchNames,
  parseNumstatFiles,
  parsePorcelainStatusFiles,
  rankProjectGitBranchNames,
} from '../../src/main/lib/project-git/project-git.ts'

test('parseGitBranchNames trims and dedupes branch output', () => {
  assert.deepEqual(
    parseGitBranchNames('main\n import_flows \n\nmain\nbranch_selection\n'),
    ['main', 'import_flows', 'branch_selection'],
  )
})

test('countPorcelainStatusFiles counts staged, unstaged, and untracked porcelain lines', () => {
  assert.equal(
    countPorcelainStatusFiles(' M src/file.ts\nA  added.ts\n?? new-file.ts\nR  old.ts -> new.ts\n'),
    4,
  )
})

test('parsePorcelainStatusFiles extracts current paths', () => {
  assert.deepEqual(
    parsePorcelainStatusFiles(' M src/file.ts\nA  added.ts\n?? new-file.ts\nR  old.ts -> new.ts\n'),
    ['src/file.ts', 'added.ts', 'new-file.ts', 'new.ts'],
  )
})

test('parsePorcelainStatusFiles extracts rename target paths from nul output', () => {
  assert.deepEqual(
    parsePorcelainStatusFiles('RM b name.txt\0a name.txt\0?? new file.txt\0'),
    ['b name.txt', 'new file.txt'],
  )
})

test('parseNumstatFiles extracts rename target paths from nul output', () => {
  assert.deepEqual(
    parseNumstatFiles(['0\t0', 'a name.txt', 'b name.txt', '2\t1\tnew file.txt', ''].join('\0')),
    [
      { path: 'b name.txt', additions: 0, deletions: 0 },
      { path: 'new file.txt', additions: 2, deletions: 1 },
    ],
  )
})

test('rankProjectGitBranchNames puts default branch first, current branch next, then recent order', () => {
  assert.deepEqual(
    rankProjectGitBranchNames(
      ['branch_selection', 'import_flows', 'browser_ide_base', 'main', 'codex/locate-current-path'],
      'import_flows',
      'main',
    ),
    ['main', 'import_flows', 'branch_selection', 'browser_ide_base', 'codex/locate-current-path'],
  )
})

test('rankProjectGitBranchNames does not hard-code primary branch names', () => {
  assert.deepEqual(
    rankProjectGitBranchNames(['release/2', 'trunk', 'master', 'main', 'release/10'], 'release/10', 'trunk'),
    ['trunk', 'release/10', 'release/2', 'master', 'main'],
  )
})

test('extractCheckoutConflictedPaths reads paths from checkout failure output', () => {
  assert.deepEqual(
    extractCheckoutConflictedPaths([
      'error: Your local changes to the following files would be overwritten by checkout:',
      '\tradius/src/main.ts',
      '\tradius/src/renderer/App.tsx',
      'Please commit your changes or stash them before you switch branches.',
      'Aborting',
    ].join('\n')),
    ['radius/src/main.ts', 'radius/src/renderer/App.tsx'],
  )
})

test('mergeDiffFileSummaries merges status, stats, renames, and binary files', () => {
  assert.deepEqual(
    mergeDiffFileSummaries(
      ['M\tsrc/app.ts', 'R100\tsrc/from.ts\tsrc/to.ts', 'M\tasset.png'].join('\n'),
      ['3\t1\tsrc/app.ts', '1\t1\tsrc/to.ts', '-\t-\tasset.png'].join('\n'),
    ),
    [
      { path: 'src/app.ts', status: 'modified', additions: 3, deletions: 1 },
      { path: 'src/to.ts', previousPath: 'src/from.ts', status: 'renamed', additions: 1, deletions: 1 },
      { path: 'asset.png', status: 'binary', additions: 0, deletions: 0 },
    ],
  )
})

test('getProjectGitBranchDiff returns branch and untracked file diffs', async () => {
  const repo = createBranchDiffRepo()
  try {
    const response = await getProjectGitBranchDiff(repo)

    assert.equal(response.success, true)
    if (response.success) {
      assert.equal(response.currentBranch, 'feature')
      assert.equal(response.baseBranch, 'main')
      assert.equal(response.files.some((file) => file.path === 'file.txt' && file.additions > 0), true)
      assert.equal(response.files.some((file) => file.path === 'new.txt' && file.status === 'added'), true)
      assert.match(response.patch, /diff --git a\/file\.txt b\/file\.txt/)
      assert.match(response.patch, /diff --git a\/new\.txt b\/new\.txt/)
    }
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('getProjectGitBranchDiff does not include symlink target contents', async () => {
  const repo = createBranchDiffRepo()
  const outside = mkdtempSync(join(tmpdir(), 'radius-project-git-outside-'))
  try {
    const secretPath = join(outside, 'secret.txt')
    writeFileSync(secretPath, 'TOP SECRET CONTENT\nsecond line\n')
    symlinkSync(secretPath, join(repo, 'linked-secret.txt'))
    const response = await getProjectGitBranchDiff(repo)
    assert.equal(response.success, true)
    if (response.success) {
      const file = response.files.find((entry) => entry.path === 'linked-secret.txt')
      assert.ok(file)
      assert.equal(file!.status, 'added')
      assert.equal(file!.additions, 1, 'stats count the link target path, not the external file')
      assert.match(response.patch, /linked-secret\.txt/)
      assert.doesNotMatch(response.patch, /TOP SECRET CONTENT/)
    }
  } finally {
    rmSync(outside, { recursive: true, force: true })
    rmSync(repo, { recursive: true, force: true })
  }
})

test('getProjectGitBranchDiff scopes diffs to the attached project folder', async () => {
  const { repo, project } = createScopedBranchDiffRepo()
  try {
    const response = await getProjectGitBranchDiff(project)

    assert.equal(response.success, true)
    if (response.success) {
      assert.equal(response.projectPath, project)
      assert.equal(response.files.some((file) => file.path === 'app.txt'), true)
      assert.equal(response.files.some((file) => file.path === 'new.txt'), true)
      assert.equal(response.files.some((file) => file.path === 'outside.txt'), false)
      assert.match(response.patch, /diff --git a\/app\.txt b\/app\.txt/)
      assert.doesNotMatch(response.patch, /outside\.txt/)
    }
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('checkoutProjectBranch identifies the worktree owning the branch and preserves both checkouts', async () => {
  const repo = createCheckoutConflictRepo()
  const parent = mkdtempSync(join(tmpdir(), 'radius-worktree-'))
  const worktree = join(parent, 'feature checkout')
  try {
    git(repo, ['worktree', 'add', worktree, 'feature'])
    writeFileSync(join(worktree, 'untracked.txt'), 'pending work')
    for (const [from, to, branch] of [[repo, worktree, 'feature'], [worktree, repo, 'main']]) {
      const response = await checkoutProjectBranch(from, branch)
      assert.ok(!response.success)
      assert.equal(response.errorType, 'branch-in-other-worktree')
      assert.equal(response.worktreePath, realpathSync(to))
    }
    assert.equal(gitOutput(repo, ['branch', '--show-current']).trim(), 'main')
    assert.match(gitOutput(repo, ['status', '--porcelain']), / M file.txt/)
    assert.equal(gitOutput(worktree, ['branch', '--show-current']).trim(), 'feature')
    assert.match(gitOutput(worktree, ['status', '--porcelain']), /\?\? untracked.txt/)
  } finally {
    rmSync(parent, { recursive: true, force: true })
    rmSync(repo, { recursive: true, force: true })
  }
})

test('checkoutProjectBranch returns structured blocked-checkout failures', async () => {
  const repo = createCheckoutConflictRepo()
  try {
    const response = await checkoutProjectBranch(repo, 'feature')

    assert.equal(response.success, false)
    if (!response.success) {
      assert.equal(response.errorType, 'blocked-by-working-tree-changes')
      assert.deepEqual(response.conflictedPaths, ['file.txt'])
      assert.equal(response.changedFiles?.some((file) => file.path === 'file.txt'), true)
    }
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('checkoutProjectBranch returns blocked-checkout failures for untracked overwrite conflicts', async () => {
  const repo = createUntrackedCheckoutConflictRepo()
  try {
    const response = await checkoutProjectBranch(repo, 'feature')

    assert.equal(response.success, false)
    if (!response.success) {
      assert.equal(response.errorType, 'blocked-by-working-tree-changes')
      assert.deepEqual(response.conflictedPaths, ['new-file.txt'])
    }
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('commitAndCheckoutProjectBranch commits dirty work and retries checkout', async () => {
  const repo = createCheckoutConflictRepo()
  try {
    const response = await commitAndCheckoutProjectBranch(repo, 'feature', 'Save changes before switching branch', ['file.txt'])

    assert.equal(response.success, true)
    if (response.success) {
      assert.equal(response.currentBranch, 'feature')
      assert.equal(response.dirtyFileCount, 0)
    }
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('commitAndCheckoutProjectBranch autogenerates a commit message when left blank', async () => {
  const repo = createCheckoutConflictRepo()
  try {
    const response = await commitAndCheckoutProjectBranch(repo, 'feature', '', ['file.txt'])

    assert.equal(response.success, true)
    assert.equal(gitOutput(repo, ['log', 'main', '-1', '--pretty=%s']).trim(), 'Save changes before switching to feature')
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('commitAndCheckoutProjectBranch can leave unstaged changes out of the commit', async () => {
  const repo = createCheckoutConflictRepo()
  try {
    writeFileSync(join(repo, 'staged.txt'), 'staged\n')
    git(repo, ['add', 'staged.txt'])

    const response = await commitAndCheckoutProjectBranch(repo, 'feature', 'Commit staged only', [], {
      includeUnstaged: false,
    })

    assert.equal(response.success, false)
    if (!response.success) {
      assert.equal(response.errorType, 'blocked-by-working-tree-changes')
      assert.deepEqual(response.conflictedPaths, ['file.txt'])
    }
    assert.equal(gitOutput(repo, ['branch', '--show-current']).trim(), 'main')
    assert.equal(gitOutput(repo, ['log', 'main', '-1', '--pretty=%s']).trim(), 'Commit staged only')
    assert.match(gitOutput(repo, ['status', '--porcelain=v1']), /^ M file\.txt/m)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('checkoutProjectBranch can stash dirty work before switching branch', async () => {
  const repo = createCheckoutConflictRepo()
  try {
    const response = await checkoutProjectBranch(repo, 'feature', { stashUncommitted: true })

    assert.equal(response.success, true)
    if (response.success) {
      assert.equal(response.currentBranch, 'feature')
      assert.equal(response.dirtyFileCount, 0)
      assert.equal(typeof response.stashRef, 'string')
      assert.match(gitOutput(repo, ['stash', 'list']), /Stashed Radius branch checkout changes/)
    }
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

function createCheckoutConflictRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), 'radius-project-git-'))
  git(repo, ['init', '-b', 'main'])
  git(repo, ['config', 'user.name', 'Radius Test'])
  git(repo, ['config', 'user.email', 'radius-test@example.com'])
  writeFileSync(join(repo, 'file.txt'), 'main\n')
  git(repo, ['add', 'file.txt'])
  git(repo, ['commit', '-m', 'Initial commit'])
  git(repo, ['checkout', '-b', 'feature'])
  writeFileSync(join(repo, 'file.txt'), 'feature\n')
  git(repo, ['commit', '-am', 'Feature change'])
  git(repo, ['checkout', 'main'])
  writeFileSync(join(repo, 'file.txt'), 'dirty main\n')
  return repo
}

function createUntrackedCheckoutConflictRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), 'radius-project-git-untracked-'))
  git(repo, ['init', '-b', 'main'])
  git(repo, ['config', 'user.name', 'Radius Test'])
  git(repo, ['config', 'user.email', 'radius-test@example.com'])
  writeFileSync(join(repo, 'base.txt'), 'main\n')
  git(repo, ['add', 'base.txt'])
  git(repo, ['commit', '-m', 'Initial commit'])
  git(repo, ['checkout', '-b', 'feature'])
  writeFileSync(join(repo, 'new-file.txt'), 'feature\n')
  git(repo, ['add', 'new-file.txt'])
  git(repo, ['commit', '-m', 'Feature file'])
  git(repo, ['checkout', 'main'])
  writeFileSync(join(repo, 'new-file.txt'), 'untracked main\n')
  return repo
}

function createBranchDiffRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), 'radius-project-git-diff-'))
  git(repo, ['init', '-b', 'main'])
  git(repo, ['config', 'user.name', 'Radius Test'])
  git(repo, ['config', 'user.email', 'radius-test@example.com'])
  writeFileSync(join(repo, 'file.txt'), 'main\n')
  git(repo, ['add', 'file.txt'])
  git(repo, ['commit', '-m', 'Initial commit'])
  git(repo, ['checkout', '-b', 'feature'])
  writeFileSync(join(repo, 'file.txt'), 'main\nfeature\n')
  git(repo, ['commit', '-am', 'Feature change'])
  writeFileSync(join(repo, 'new.txt'), 'untracked\n')
  return repo
}

function createScopedBranchDiffRepo(): { repo: string; project: string } {
  const repo = mkdtempSync(join(tmpdir(), 'radius-project-git-scoped-diff-'))
  const project = join(repo, 'attached')
  mkdirSync(project, { recursive: true })
  git(repo, ['init', '-b', 'main'])
  git(repo, ['config', 'user.name', 'Radius Test'])
  git(repo, ['config', 'user.email', 'radius-test@example.com'])
  writeFileSync(join(project, 'app.txt'), 'main\n')
  writeFileSync(join(repo, 'outside.txt'), 'main\n')
  git(repo, ['add', '.'])
  git(repo, ['commit', '-m', 'Initial commit'])
  git(repo, ['checkout', '-b', 'feature'])
  writeFileSync(join(project, 'app.txt'), 'main\nfeature\n')
  writeFileSync(join(project, 'new.txt'), 'untracked in project\n')
  writeFileSync(join(repo, 'outside.txt'), 'outside feature\n')
  writeFileSync(join(repo, 'outside-untracked.txt'), 'outside untracked\n')
  git(repo, ['add', 'attached/app.txt', 'outside.txt'])
  git(repo, ['commit', '-m', 'Feature changes'])
  return { repo, project }
}

function git(cwd: string, args: string[]): void {
  execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe' })
}

function gitOutput(cwd: string, args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: 'pipe' })
}
