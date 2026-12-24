import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync, unlinkSync } from 'node:fs'
import { dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import git from 'isomorphic-git'

import {
  enumerateBranchDiff,
  readBranchDiffFile,
  readBranchDiffFiles,
  summarizeBranchDiffPaths,
} from '../../src/main/lib/project-git/branch-diff.ts'
import {
  unwatchProjectGitChanges,
  watchProjectGitChanges,
} from '../../src/main/lib/project-git/project-git-change-service.ts'

const AUTHOR = { name: 'Radius Test', email: 'radius-test@example.com' } as const

function makeTempRepo(prefix: string): string {
  return mkdtempSync(join(tmpdir(), `radius-iso-${prefix}-`))
}

function runGit(cwd: string, args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

async function initRepo(dir: string): Promise<void> {
  await git.init({ fs, dir, defaultBranch: 'main' })
  await git.setConfig({ fs, dir, path: 'user.name', value: AUTHOR.name })
  await git.setConfig({ fs, dir, path: 'user.email', value: AUTHOR.email })
  await git.setConfig({ fs, dir, path: 'commit.gpgsign', value: false })
}

async function writeAndCommit(dir: string, files: Record<string, string>, message: string): Promise<string> {
  for (const [path, contents] of Object.entries(files)) {
    const target = join(dir, path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, contents)
    await git.add({ fs, dir, filepath: path })
  }
  return git.commit({ fs, dir, message, author: AUTHOR })
}

function moveLooseObjectToAlternate(dir: string, oid: string): string {
  const source = join(dir, '.git', 'objects', oid.slice(0, 2), oid.slice(2))
  const alternateObjectsDir = join(dir, '.git', 'alternate-objects')
  const targetDir = join(alternateObjectsDir, oid.slice(0, 2))
  const target = join(targetDir, oid.slice(2))
  mkdirSync(targetDir, { recursive: true })
  renameSync(source, target)
  mkdirSync(join(dir, '.git', 'objects', 'info'), { recursive: true })
  writeFileSync(join(dir, '.git', 'objects', 'info', 'alternates'), `${alternateObjectsDir}\n`)
  return alternateObjectsDir
}

test('enumerateBranchDiff reports modified worktree file with cheap line stats', async () => {
  const dir = makeTempRepo('modified')
  try {
    await initRepo(dir)
    await writeAndCommit(dir, { 'file.txt': 'base\n' }, 'init')
    writeFileSync(join(dir, 'file.txt'), 'changed\n')

    const response = await enumerateBranchDiff(dir)
    assert.equal(response.success, true)
    if (response.success) {
      const file = response.files.find((f) => f.path === 'file.txt')
      assert.ok(file, 'expected file.txt in enumeration')
      assert.equal(file!.status, 'modified')
      assert.equal(typeof file!.baseBlobOid, 'string')
      assert.equal(file!.currentBlobOid, null)
      assert.equal(file!.isBinary, false)
      assert.equal(file!.additions, 1)
      assert.equal(file!.deletions, 1)
      assert.equal(file!.hasLineStats, true)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('enumerateBranchDiff reports an added (untracked) working-tree file', async () => {
  const dir = makeTempRepo('added')
  try {
    await initRepo(dir)
    await writeAndCommit(dir, { 'kept.txt': 'still here\n' }, 'init')
    writeFileSync(join(dir, 'new.txt'), 'fresh\nfile\n')

    const response = await enumerateBranchDiff(dir)
    assert.equal(response.success, true)
    if (response.success) {
      const added = response.files.find((f) => f.path === 'new.txt')
      assert.ok(added, 'expected new.txt')
      assert.equal(added!.status, 'added')
      assert.equal(added!.baseBlobOid, null)
      assert.equal(added!.currentBlobOid, null)
      assert.equal(added!.additions, 2)
      assert.equal(added!.deletions, 0)
      assert.equal(added!.hasLineStats, true)
      assert.equal(added!.changedBytes, Buffer.byteLength('fresh\nfile\n'))
      assert.equal(added!.tooLarge, false)
      assert.equal(response.files.find((f) => f.path === 'kept.txt'), undefined)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('enumerateBranchDiff and readBranchDiffFile do not follow working-tree symlinks', async () => {
  const dir = makeTempRepo('symlink-leak')
  const outside = makeTempRepo('symlink-outside')
  try {
    await initRepo(dir)
    await writeAndCommit(dir, { 'kept.txt': 'kept\n' }, 'init')
    const secretPath = join(outside, 'secret.txt')
    writeFileSync(secretPath, 'TOP SECRET CONTENT\nsecond secret line\n')
    symlinkSync(secretPath, join(dir, 'leak.txt'))
    symlinkSync(outside, join(dir, 'escaped-dir'))

    const response = await enumerateBranchDiff(dir)
    assert.equal(response.success, true)
    if (!response.success) return
    const link = response.files.find((file) => file.path === 'leak.txt')
    assert.ok(link, 'expected the symlink entry')
    assert.equal(link!.status, 'added')
    assert.equal(link!.changedBytes, Buffer.byteLength(secretPath))
    assert.equal(link!.additions, 1, 'stats describe the link target path, not the foreign file')

    const readLink = await readBranchDiffFile(dir, 'leak.txt')
    assert.equal(readLink.success, true)
    if (readLink.success) {
      assert.equal(readLink.currentContent, secretPath)
      assert.doesNotMatch(readLink.currentContent ?? '', /TOP SECRET CONTENT/)
    }

    const escaped = await readBranchDiffFile(dir, 'escaped-dir/secret.txt')
    assert.equal(escaped.success, true)
    if (escaped.success) {
      assert.equal(escaped.currentContent, null, 'a parent symlink must not expose outside files')
      assert.equal(escaped.isBinary, true)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  }
})

test('enumerateBranchDiff reports untracked files inside new directories', async () => {
  const dir = makeTempRepo('added-directory')
  try {
    await initRepo(dir)
    await writeAndCommit(dir, { 'kept.txt': 'still here\n' }, 'init')
    mkdirSync(join(dir, 'new-dir/nested'), { recursive: true })
    writeFileSync(join(dir, 'new-dir/nested/file.txt'), 'inside directory\n')

    const response = await enumerateBranchDiff(dir)
    assert.equal(response.success, true)
    if (response.success) {
      assert.deepEqual(response.files.map((file) => file.path), ['new-dir/nested/file.txt'])
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('enumerateBranchDiff returns diff-too-large when changed files exceed maxFiles', async () => {
  const dir = makeTempRepo('max-files')
  try {
    await initRepo(dir)
    await writeAndCommit(dir, { 'base.txt': 'base\n' }, 'init')
    writeFileSync(join(dir, 'a.txt'), 'a\n')
    writeFileSync(join(dir, 'b.txt'), 'b\n')

    const response = await enumerateBranchDiff(dir, null, 'unstaged', { maxFiles: 1 })
    assert.equal(response.success, false)
    if (response.success) return
    assert.equal(response.errorType, 'diff-too-large')
    assert.deepEqual(response.files, [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('enumerateBranchDiff counts large untracked text stats without allowing body render', async () => {
  const dir = makeTempRepo('large-untracked')
  try {
    await initRepo(dir)
    await writeAndCommit(dir, { 'kept.txt': 'still here\n' }, 'init')
    const largeContents = `${'a'.repeat(3 * 1024 * 1024)}\nsecond line\n`
    writeFileSync(join(dir, 'large.txt'), largeContents)

    const response = await enumerateBranchDiff(dir)
    assert.equal(response.success, true)
    if (!response.success) return

    const large = response.files.find((f) => f.path === 'large.txt')
    assert.ok(large, 'expected large untracked file')
    assert.equal(large!.status, 'added')
    assert.equal(large!.additions, 2)
    assert.equal(large!.deletions, 0)
    assert.equal(large!.hasLineStats, true)
    assert.equal(large!.changedBytes, Buffer.byteLength(largeContents))
    assert.equal(large!.tooLarge, true)
    assert.equal(large!.renderBlockReason, 'hard-file-limit')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('enumerateBranchDiff leaves enormous untracked text totals partial', async () => {
  const dir = makeTempRepo('enormous-untracked')
  try {
    await initRepo(dir)
    await writeAndCommit(dir, { 'kept.txt': 'still here\n' }, 'init')
    writeFileSync(join(dir, 'enormous.txt'), Buffer.alloc(12 * 1024 * 1024 + 1, 0x61))

    const response = await enumerateBranchDiff(dir)
    assert.equal(response.success, true)
    if (!response.success) return

    const enormous = response.files.find((f) => f.path === 'enormous.txt')
    assert.ok(enormous, 'expected enormous untracked file')
    assert.equal(enormous!.status, 'added')
    assert.equal(enormous!.hasLineStats, false)
    assert.equal(enormous!.changedBytes, 12 * 1024 * 1024 + 1)
    assert.equal(enormous!.tooLarge, true)
    assert.equal(enormous!.renderBlockReason, 'hard-file-limit')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('enumerateBranchDiff flags untracked binary files without partial text stats', async () => {
  const dir = makeTempRepo('untracked-binary')
  try {
    await initRepo(dir)
    await writeAndCommit(dir, { 'kept.txt': 'still here\n' }, 'init')
    fs.writeFileSync(join(dir, 'asset.bin'), Buffer.from([0x42, 0x00, 0x10, 0x20]))

    const response = await enumerateBranchDiff(dir)
    assert.equal(response.success, true)
    if (!response.success) return

    const binary = response.files.find((f) => f.path === 'asset.bin')
    assert.ok(binary, 'expected untracked binary file')
    assert.equal(binary!.status, 'added')
    assert.equal(binary!.hasLineStats, false)
    assert.equal(binary!.isBinary, true)
    assert.equal(binary!.changedBytes, 4)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('enumerateBranchDiff omits opaque untracked git directories from diff rows', async () => {
  const dir = makeTempRepo('untracked-git-dir')
  try {
    await initRepo(dir)
    await writeAndCommit(dir, { 'kept.txt': 'still here\n' }, 'init')
    const nestedDir = join(dir, 'tools/nested-checkout')
    mkdirSync(nestedDir, { recursive: true })
    await initRepo(nestedDir)
    await writeAndCommit(nestedDir, { 'README.md': 'nested project\n' }, 'nested init')

    const response = await enumerateBranchDiff(dir)
    assert.equal(response.success, true)
    if (!response.success) return

    assert.equal(response.files.find((f) => f.path === 'tools/nested-checkout/'), undefined)
    assert.equal(response.files.find((f) => f.path.startsWith('tools/nested-checkout/')), undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('enumerateBranchDiff reports a deleted file', async () => {
  const dir = makeTempRepo('deleted')
  try {
    await initRepo(dir)
    await writeAndCommit(dir, { 'gone.txt': 'bye\n' }, 'init')
    unlinkSync(join(dir, 'gone.txt'))

    const response = await enumerateBranchDiff(dir)
    assert.equal(response.success, true)
    if (response.success) {
      const removed = response.files.find((f) => f.path === 'gone.txt')
      assert.ok(removed)
      assert.equal(removed!.status, 'deleted')
      assert.equal(typeof removed!.baseBlobOid, 'string')
      assert.equal(removed!.currentBlobOid, null)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('enumerateBranchDiff flags binary files', async () => {
  const dir = makeTempRepo('binary')
  try {
    await initRepo(dir)
    // Create a "binary" file (contains a NUL byte) and commit it.
    fs.writeFileSync(join(dir, 'logo.bin'), Buffer.from([0x42, 0x4d, 0x00, 0x10, 0x20, 0x00]))
    await git.add({ fs, dir, filepath: 'logo.bin' })
    await git.commit({ fs, dir, message: 'init', author: AUTHOR })

    fs.writeFileSync(join(dir, 'logo.bin'), Buffer.from([0x42, 0x4d, 0x00, 0x99, 0x99, 0x99]))

    const response = await enumerateBranchDiff(dir)
    assert.equal(response.success, true)
    if (response.success) {
      const file = response.files.find((f) => f.path === 'logo.bin')
      assert.ok(file)
      assert.equal(file!.status, 'modified')
      assert.equal(file!.isBinary, true)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('enumerateBranchDiff returns no entries when there are no changes', async () => {
  const dir = makeTempRepo('clean')
  try {
    await initRepo(dir)
    await writeAndCommit(dir, { 'a.txt': 'a\n', 'b.txt': 'b\n' }, 'init')

    const response = await enumerateBranchDiff(dir)
    assert.equal(response.success, true)
    if (response.success) {
      assert.equal(response.files.length, 0)
      assert.equal(response.currentBranch, 'main')
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('enumerateBranchDiff sorts branch files by status group and path', async () => {
  const dir = makeTempRepo('branch-order')
  try {
    await initRepo(dir)
    await writeAndCommit(dir, {
      'z-modified.txt': 'base z\n',
      'a-modified.txt': 'base a\n',
      'z-deleted.txt': 'delete z\n',
      'a-deleted.txt': 'delete a\n',
    }, 'init')

    writeFileSync(join(dir, 'z-modified.txt'), 'changed z\n')
    writeFileSync(join(dir, 'a-modified.txt'), 'changed a\n')
    writeFileSync(join(dir, 'z-added.txt'), 'added z\n')
    writeFileSync(join(dir, 'a-added.txt'), 'added a\n')
    unlinkSync(join(dir, 'z-deleted.txt'))
    unlinkSync(join(dir, 'a-deleted.txt'))

    const response = await enumerateBranchDiff(dir)
    assert.equal(response.success, true)
    if (!response.success) return

    assert.deepEqual(response.files.map((file) => `${file.status}:${file.path}`), [
      'modified:a-modified.txt',
      'modified:z-modified.txt',
      'added:a-added.txt',
      'added:z-added.txt',
      'deleted:a-deleted.txt',
      'deleted:z-deleted.txt',
    ])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('enumerateBranchDiff reports branch totals against the final worktree state', async () => {
  const dir = makeTempRepo('branch-final-worktree')
  try {
    await initRepo(dir)
    await writeAndCommit(dir, { 'app.ts': 'base\n' }, 'init')

    await git.branch({ fs, dir, ref: 'feature', checkout: true })
    await writeAndCommit(dir, { 'app.ts': 'base\ncommitted\n' }, 'feature commit')
    writeFileSync(join(dir, 'app.ts'), 'base\ncommitted\nworktree\n')

    const response = await enumerateBranchDiff(dir)
    assert.equal(response.success, true)
    if (!response.success) return

    const app = response.files.find((file) => file.path === 'app.ts')
    assert.ok(app)
    assert.equal(app!.status, 'modified')
    assert.equal(app!.additions, 2)
    assert.equal(app!.deletions, 0)
    assert.equal(app!.hasLineStats, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('enumerateBranchDiff cache preserves sorted branch file order', async () => {
  const dir = makeTempRepo('branch-order-cache')
  let watchId: string | null = null

  try {
    await initRepo(dir)
    await writeAndCommit(dir, {
      'b-modified.txt': 'base b\n',
      'a-modified.txt': 'base a\n',
      'b-deleted.txt': 'delete b\n',
      'a-deleted.txt': 'delete a\n',
    }, 'init')

    writeFileSync(join(dir, 'b-modified.txt'), 'changed b\n')
    writeFileSync(join(dir, 'a-modified.txt'), 'changed a\n')
    writeFileSync(join(dir, 'b-added.txt'), 'added b\n')
    writeFileSync(join(dir, 'a-added.txt'), 'added a\n')
    unlinkSync(join(dir, 'b-deleted.txt'))
    unlinkSync(join(dir, 'a-deleted.txt'))

    const watch = await watchProjectGitChanges(dir)
    assert.equal(watch.success, true)
    if (!watch.success) return
    watchId = watch.watchId

    const expected = [
      'a-modified.txt',
      'b-modified.txt',
      'a-added.txt',
      'b-added.txt',
      'a-deleted.txt',
      'b-deleted.txt',
    ]
    const first = await enumerateBranchDiff(dir)
    const second = await enumerateBranchDiff(dir)
    assert.equal(first.success, true)
    assert.equal(second.success, true)
    if (!first.success || !second.success) return

    assert.deepEqual(first.files.map((file) => file.path), expected)
    assert.deepEqual(second.files.map((file) => file.path), expected)
  } finally {
    if (watchId) {
      await unwatchProjectGitChanges(watchId)
    }
    rmSync(dir, { recursive: true, force: true })
  }
})

test('summarizeBranchDiffPaths returns changed summaries and removed paths', async () => {
  const dir = makeTempRepo('path-summary')
  try {
    await initRepo(dir)
    await writeAndCommit(dir, {
      'changed.txt': 'base\n',
      'deleted.txt': 'gone\n',
      'clean.txt': 'same\n',
    }, 'init')

    writeFileSync(join(dir, 'changed.txt'), 'base\nchanged\n')
    writeFileSync(join(dir, 'added.txt'), 'added\n')
    unlinkSync(join(dir, 'deleted.txt'))

    const response = await summarizeBranchDiffPaths(dir, [
      'changed.txt',
      'added.txt',
      'deleted.txt',
      'clean.txt',
      '../outside.txt',
    ])
    assert.equal(response.success, true)
    if (!response.success) return

    assert.deepEqual(response.files.map((file) => `${file.status}:${file.path}`), [
      'modified:changed.txt',
      'added:added.txt',
      'deleted:deleted.txt',
    ])
    assert.deepEqual(response.removedPaths, ['clean.txt'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('summarizeBranchDiffPaths respects staged and unstaged modes', async () => {
  const dir = makeTempRepo('path-summary-modes')
  try {
    await initRepo(dir)
    await writeAndCommit(dir, {
      'staged.txt': 'base staged\n',
      'unstaged.txt': 'base unstaged\n',
    }, 'init')

    writeFileSync(join(dir, 'staged.txt'), 'staged\n')
    await git.add({ fs, dir, filepath: 'staged.txt' })
    writeFileSync(join(dir, 'unstaged.txt'), 'unstaged\n')

    const staged = await summarizeBranchDiffPaths(
      dir,
      ['staged.txt', 'unstaged.txt'],
      null,
      'staged',
    )
    assert.equal(staged.success, true)
    if (!staged.success) return
    assert.deepEqual(staged.files.map((file) => file.path), ['staged.txt'])
    assert.deepEqual(staged.removedPaths, ['unstaged.txt'])

    const unstaged = await summarizeBranchDiffPaths(
      dir,
      ['staged.txt', 'unstaged.txt'],
      null,
      'unstaged',
    )
    assert.equal(unstaged.success, true)
    if (!unstaged.success) return
    assert.deepEqual(unstaged.files.map((file) => file.path), ['unstaged.txt'])
    assert.deepEqual(unstaged.removedPaths, ['staged.txt'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('enumerateBranchDiff resolves merge-base when on a feature branch', async () => {
  const dir = makeTempRepo('mergebase')
  try {
    await initRepo(dir)
    const baseCommit = await writeAndCommit(dir, { 'app.ts': 'export const hi = 1\n' }, 'init')

    await git.branch({ fs, dir, ref: 'feature', checkout: true })
    await writeAndCommit(dir, { 'app.ts': 'export const hi = 2\n' }, 'feature change')

    // After the feature commit, advance main beyond the merge base.
    await git.checkout({ fs, dir, ref: 'main' })
    await writeAndCommit(dir, { 'main-only.ts': 'export const main = true\n' }, 'main extra')
    await git.checkout({ fs, dir, ref: 'feature' })

    const response = await enumerateBranchDiff(dir)
    assert.equal(response.success, true)
    if (response.success) {
      assert.equal(response.currentBranch, 'feature')
      assert.equal(response.baseBranch, 'main')
      assert.equal(response.baseCommitOid, baseCommit, 'should diff against the merge-base, not main\'s tip')
      const file = response.files.find((f) => f.path === 'app.ts')
      assert.ok(file)
      assert.equal(file!.status, 'modified')
      // main-only.ts must NOT show up: it is reachable from main (the merge-base
      // is `baseCommit` and the workdir's app.ts came from the feature commit).
      assert.equal(response.files.find((f) => f.path === 'main-only.ts'), undefined)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('linked attached worktrees resolve common refs for branch and staged modes', async () => {
  const parent = makeTempRepo('linked-attached')
  const mainDir = join(parent, 'main')
  const worktreeDir = join(parent, 'feature')

  try {
    mkdirSync(mainDir)
    await initRepo(mainDir)
    const baseCommit = await writeAndCommit(mainDir, {
      'branch.txt': 'main branch\n',
      'staged.txt': 'base staged\n',
      'unstaged.txt': 'base unstaged\n',
    }, 'init')

    runGit(mainDir, ['worktree', 'add', '-b', 'feature', worktreeDir])
    writeFileSync(join(worktreeDir, 'branch.txt'), 'feature branch\n')
    runGit(worktreeDir, ['add', 'branch.txt'])
    runGit(worktreeDir, ['commit', '-m', 'feature change'])

    writeFileSync(join(worktreeDir, 'staged.txt'), 'staged change\n')
    runGit(worktreeDir, ['add', 'staged.txt'])
    writeFileSync(join(worktreeDir, 'unstaged.txt'), 'unstaged change\n')

    const branch = await enumerateBranchDiff(worktreeDir, null, 'branch')
    assert.equal(branch.success, true)
    if (!branch.success) return
    assert.equal(branch.currentBranch, 'feature')
    assert.equal(branch.baseBranch, 'main')
    assert.equal(branch.baseCommitOid, baseCommit)
    assert.deepEqual(branch.files.map((file) => file.path).sort(), [
      'branch.txt',
      'staged.txt',
      'unstaged.txt',
    ])

    const staged = await enumerateBranchDiff(worktreeDir, null, 'staged')
    assert.equal(staged.success, true)
    if (!staged.success) return
    assert.equal(staged.currentBranch, 'feature')
    assert.deepEqual(staged.files.map((file) => file.path), ['staged.txt'])

    const unstaged = await enumerateBranchDiff(worktreeDir, null, 'unstaged')
    assert.equal(unstaged.success, true)
    if (!unstaged.success) return
    assert.equal(unstaged.currentBranch, 'feature')
    assert.deepEqual(unstaged.files.map((file) => file.path), ['unstaged.txt'])

    const unresolved = await enumerateBranchDiff(worktreeDir, 'missing-base', 'branch')
    assert.equal(unresolved.success, false)
    if (!unresolved.success) {
      assert.equal(unresolved.errorType, 'git-command-failed')
      assert.match(unresolved.error, /Could not resolve comparison branch "missing-base"/)
    }
  } finally {
    rmSync(parent, { recursive: true, force: true })
  }
})

test('linked detached worktrees keep branch mode distinct from unstaged mode', async () => {
  const parent = makeTempRepo('linked-detached')
  const mainDir = join(parent, 'main')
  const featureDir = join(parent, 'feature')
  const detachedDir = join(parent, 'detached')

  try {
    mkdirSync(mainDir)
    await initRepo(mainDir)
    const baseCommit = await writeAndCommit(mainDir, {
      'branch.txt': 'main branch\n',
      'detached.txt': 'base detached\n',
    }, 'init')

    runGit(mainDir, ['worktree', 'add', '-b', 'feature', featureDir])
    writeFileSync(join(featureDir, 'branch.txt'), 'feature branch\n')
    runGit(featureDir, ['add', 'branch.txt'])
    runGit(featureDir, ['commit', '-m', 'feature change'])
    runGit(mainDir, ['worktree', 'add', '--detach', detachedDir, 'feature'])

    writeFileSync(join(detachedDir, 'detached.txt'), 'dirty detached\n')

    const branch = await enumerateBranchDiff(detachedDir, 'main', 'branch')
    assert.equal(branch.success, true)
    if (!branch.success) return
    assert.equal(branch.currentBranch, null)
    assert.equal(branch.baseBranch, 'main')
    assert.equal(branch.baseCommitOid, baseCommit)
    assert.deepEqual(branch.files.map((file) => file.path).sort(), [
      'branch.txt',
      'detached.txt',
    ])

    const unstaged = await enumerateBranchDiff(detachedDir, null, 'unstaged')
    assert.equal(unstaged.success, true)
    if (!unstaged.success) return
    assert.equal(unstaged.currentBranch, null)
    assert.deepEqual(unstaged.files.map((file) => file.path), ['detached.txt'])
  } finally {
    rmSync(parent, { recursive: true, force: true })
  }
})

test('enumerateBranchDiff reads committed tree objects from git alternates', async () => {
  const dir = makeTempRepo('alternates')
  try {
    await initRepo(dir)
    await writeAndCommit(dir, { 'README.md': 'base\n' }, 'init')

    await git.branch({ fs, dir, ref: 'feature', checkout: true })
    const featureCommit = await writeAndCommit(
      dir,
      { 'docs/app-per-tab-architecture.md': 'architecture notes\n' },
      'feature docs',
    )
    const { commit } = await git.readCommit({ fs, dir, oid: featureCommit })
    const { tree } = await git.readTree({ fs, dir, oid: commit.tree })
    const docsEntry = tree.find((entry) => entry.path === 'docs')
    assert.ok(docsEntry, 'expected docs tree entry')

    moveLooseObjectToAlternate(dir, docsEntry!.oid)

    const response = await enumerateBranchDiff(dir)
    assert.equal(response.success, true)
    if (!response.success) return

    const paths = response.files.map((file) => file.path).sort()
    assert.deepEqual(paths, ['docs/app-per-tab-architecture.md'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('enumerateBranchDiff scopes nested project folders and keeps paths project-relative', async () => {
  const dir = makeTempRepo('scoped')
  const project = join(dir, 'attached')

  try {
    await initRepo(dir)
    await writeAndCommit(
      dir,
      {
        'attached/app.txt': 'main\n',
        'outside.txt': 'outside main\n',
      },
      'init',
    )

    await git.branch({ fs, dir, ref: 'feature', checkout: true })
    writeFileSync(join(project, 'app.txt'), 'main\nfeature\n')
    writeFileSync(join(project, 'new.txt'), 'untracked in project\n')
    writeFileSync(join(dir, 'outside.txt'), 'outside feature\n')
    writeFileSync(join(dir, 'outside-untracked.txt'), 'outside untracked\n')

    const response = await enumerateBranchDiff(project)
    assert.equal(response.success, true)
    if (!response.success) return

    const paths = response.files.map((f) => f.path).sort()
    assert.deepEqual(paths, ['app.txt', 'new.txt'])
    assert.equal(paths.some((path) => path.startsWith('attached/')), false)

    const app = response.files.find((f) => f.path === 'app.txt')
    assert.ok(app)

    const file = await readBranchDiffFile(project, 'app.txt', app!.baseBlobOid)
    assert.equal(file.success, true)
    if (file.success) {
      assert.equal(file.path, 'app.txt')
      assert.equal(file.baseContent, 'main\n')
      assert.equal(file.currentContent, 'main\nfeature\n')
      assert.equal(file.isBinary, false)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('staged mode reports staged modified added and deleted files', async () => {
  const dir = makeTempRepo('staged')
  try {
    await initRepo(dir)
    await writeAndCommit(dir, {
      'added-baseline.txt': 'kept\n',
      'deleted.txt': 'delete me\n',
      'modified.txt': 'base\n',
    }, 'init')

    writeFileSync(join(dir, 'modified.txt'), 'staged change\n')
    await git.add({ fs, dir, filepath: 'modified.txt' })
    writeFileSync(join(dir, 'added.txt'), 'new staged\n')
    await git.add({ fs, dir, filepath: 'added.txt' })
    unlinkSync(join(dir, 'deleted.txt'))
    await git.remove({ fs, dir, filepath: 'deleted.txt' })
    writeFileSync(join(dir, 'unstaged-only.txt'), 'not staged\n')

    const response = await enumerateBranchDiff(dir, null, 'staged')
    assert.equal(response.success, true)
    if (!response.success) return

    assert.equal(response.mode, 'staged')
    assert.equal(response.baseBranch, null)
    assert.deepEqual(response.files.map((file) => file.path), [
      'modified.txt',
      'added.txt',
      'deleted.txt',
    ])

    const modified = response.files.find((file) => file.path === 'modified.txt')
    assert.ok(modified)
    assert.equal(modified!.status, 'modified')
    assert.equal(typeof modified!.baseBlobOid, 'string')
    assert.equal(typeof modified!.currentBlobOid, 'string')
    assert.equal(modified!.additions, 1)
    assert.equal(modified!.deletions, 1)
    assert.equal(modified!.hasLineStats, true)
    const modifiedFile = await readBranchDiffFile(
      dir,
      modified!.path,
      modified!.baseBlobOid,
      'staged',
      modified!.currentBlobOid,
    )
    assert.equal(modifiedFile.success, true)
    if (modifiedFile.success) {
      // Tracked staged changes ship as unified patches now, not contents.
      assert.match(modifiedFile.patch ?? '', /-base/)
      assert.match(modifiedFile.patch ?? '', /\+staged change/)
      assert.equal(modifiedFile.baseContent, null)
      assert.equal(modifiedFile.currentContent, null)
    }

    const added = response.files.find((file) => file.path === 'added.txt')
    assert.ok(added)
    assert.equal(added!.status, 'added')
    assert.equal(added!.baseBlobOid, null)
    assert.equal(typeof added!.currentBlobOid, 'string')
    assert.equal(added!.additions, 1)
    assert.equal(added!.deletions, 0)
    assert.equal(added!.hasLineStats, true)

    const deleted = response.files.find((file) => file.path === 'deleted.txt')
    assert.ok(deleted)
    assert.equal(deleted!.status, 'deleted')
    assert.equal(typeof deleted!.baseBlobOid, 'string')
    assert.equal(deleted!.currentBlobOid, null)
    assert.equal(deleted!.additions, 0)
    assert.equal(deleted!.deletions, 1)
    assert.equal(deleted!.hasLineStats, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('unstaged mode reports worktree modified added and deleted files', async () => {
  const dir = makeTempRepo('unstaged')
  try {
    await initRepo(dir)
    await writeAndCommit(dir, {
      'deleted.txt': 'delete me\n',
      'modified.txt': 'base\n',
      'staged-only.txt': 'base staged\n',
    }, 'init')

    writeFileSync(join(dir, 'staged-only.txt'), 'staged change\n')
    await git.add({ fs, dir, filepath: 'staged-only.txt' })
    writeFileSync(join(dir, 'modified.txt'), 'worktree change\n')
    writeFileSync(join(dir, 'added.txt'), 'new unstaged\n')
    unlinkSync(join(dir, 'deleted.txt'))

    const response = await enumerateBranchDiff(dir, null, 'unstaged')
    assert.equal(response.success, true)
    if (!response.success) return

    assert.equal(response.mode, 'unstaged')
    assert.equal(response.baseBranch, null)
    assert.deepEqual(response.files.map((file) => file.path), [
      'modified.txt',
      'added.txt',
      'deleted.txt',
    ])

    const modified = response.files.find((file) => file.path === 'modified.txt')
    assert.ok(modified)
    assert.equal(modified!.status, 'modified')
    assert.equal(modified!.additions, 1)
    assert.equal(modified!.deletions, 1)
    assert.equal(modified!.hasLineStats, true)
    const modifiedFile = await readBranchDiffFile(
      dir,
      modified!.path,
      modified!.baseBlobOid,
      'unstaged',
      modified!.currentBlobOid,
    )
    assert.equal(modifiedFile.success, true)
    if (modifiedFile.success) {
      // Tracked worktree changes ship as unified patches now, not contents.
      assert.match(modifiedFile.patch ?? '', /-base/)
      assert.match(modifiedFile.patch ?? '', /\+worktree change/)
      assert.equal(modifiedFile.baseContent, null)
      assert.equal(modifiedFile.currentContent, null)
    }

    const added = response.files.find((file) => file.path === 'added.txt')
    assert.ok(added)
    assert.equal(added!.status, 'added')
    assert.equal(added!.baseBlobOid, null)
    assert.equal(added!.currentBlobOid, null)
    assert.equal(added!.additions, 1)
    assert.equal(added!.deletions, 0)
    assert.equal(added!.hasLineStats, true)

    const deleted = response.files.find((file) => file.path === 'deleted.txt')
    assert.ok(deleted)
    assert.equal(deleted!.status, 'deleted')
    assert.equal(typeof deleted!.baseBlobOid, 'string')
    assert.equal(deleted!.currentBlobOid, null)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('partial staging has different staged and unstaged file contents', async () => {
  const dir = makeTempRepo('partial')
  try {
    await initRepo(dir)
    await writeAndCommit(dir, { 'file.txt': 'base\n' }, 'init')

    writeFileSync(join(dir, 'file.txt'), 'staged\n')
    await git.add({ fs, dir, filepath: 'file.txt' })
    writeFileSync(join(dir, 'file.txt'), 'unstaged\n')

    const staged = await enumerateBranchDiff(dir, null, 'staged')
    assert.equal(staged.success, true)
    const unstaged = await enumerateBranchDiff(dir, null, 'unstaged')
    assert.equal(unstaged.success, true)
    if (!staged.success || !unstaged.success) return

    const stagedFile = staged.files.find((file) => file.path === 'file.txt')
    const unstagedFile = unstaged.files.find((file) => file.path === 'file.txt')
    assert.ok(stagedFile)
    assert.ok(unstagedFile)

    const stagedContents = await readBranchDiffFile(
      dir,
      'file.txt',
      stagedFile!.baseBlobOid,
      'staged',
      stagedFile!.currentBlobOid,
    )
    const unstagedContents = await readBranchDiffFile(
      dir,
      'file.txt',
      unstagedFile!.baseBlobOid,
      'unstaged',
      unstagedFile!.currentBlobOid,
    )
    assert.equal(stagedContents.success, true)
    assert.equal(unstagedContents.success, true)
    if (stagedContents.success && unstagedContents.success) {
      // Each mode's patch must diff against its own base: staged = HEAD vs
      // index, unstaged = index vs worktree.
      assert.match(stagedContents.patch ?? '', /-base/)
      assert.match(stagedContents.patch ?? '', /\+staged/)
      assert.match(unstagedContents.patch ?? '', /-staged/)
      assert.match(unstagedContents.patch ?? '', /\+unstaged/)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('staged and unstaged modes keep nested project paths scoped', async () => {
  const dir = makeTempRepo('mode-scoped')
  const project = join(dir, 'attached')
  try {
    await initRepo(dir)
    await writeAndCommit(dir, {
      'attached/app.txt': 'base\n',
      'attached/work.txt': 'base work\n',
      'outside.txt': 'outside\n',
      'outside-work.txt': 'outside work\n',
    }, 'init')

    writeFileSync(join(project, 'app.txt'), 'staged project\n')
    await git.add({ fs, dir, filepath: 'attached/app.txt' })
    writeFileSync(join(dir, 'outside.txt'), 'staged outside\n')
    await git.add({ fs, dir, filepath: 'outside.txt' })

    writeFileSync(join(project, 'work.txt'), 'unstaged project\n')
    writeFileSync(join(project, 'new-work.txt'), 'new project\n')
    writeFileSync(join(dir, 'outside-work.txt'), 'unstaged outside\n')
    writeFileSync(join(dir, 'outside-new.txt'), 'outside new\n')

    const staged = await enumerateBranchDiff(project, null, 'staged')
    assert.equal(staged.success, true)
    if (!staged.success) return
    assert.deepEqual(staged.files.map((file) => file.path).sort(), ['app.txt'])
    assert.equal(staged.files.some((file) => file.path.startsWith('attached/')), false)

    const unstaged = await enumerateBranchDiff(project, null, 'unstaged')
    assert.equal(unstaged.success, true)
    if (!unstaged.success) return
    assert.deepEqual(unstaged.files.map((file) => file.path).sort(), ['new-work.txt', 'work.txt'])
    assert.equal(unstaged.files.some((file) => file.path.startsWith('attached/')), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('staged and unstaged modes flag binary files', async () => {
  const dir = makeTempRepo('mode-binary')
  try {
    await initRepo(dir)
    fs.writeFileSync(join(dir, 'staged.bin'), Buffer.from([0x42, 0x00, 0x01]))
    fs.writeFileSync(join(dir, 'unstaged.bin'), Buffer.from([0x42, 0x10, 0x11]))
    await git.add({ fs, dir, filepath: 'staged.bin' })
    await git.add({ fs, dir, filepath: 'unstaged.bin' })
    await git.commit({ fs, dir, message: 'init', author: AUTHOR })

    fs.writeFileSync(join(dir, 'staged.bin'), Buffer.from([0x42, 0x00, 0x99]))
    await git.add({ fs, dir, filepath: 'staged.bin' })
    fs.writeFileSync(join(dir, 'unstaged.bin'), Buffer.from([0x42, 0x00, 0x99]))

    const staged = await enumerateBranchDiff(dir, null, 'staged')
    assert.equal(staged.success, true)
    if (!staged.success) return
    const stagedBinary = staged.files.find((file) => file.path === 'staged.bin')
    assert.ok(stagedBinary)
    assert.equal(stagedBinary!.isBinary, true)
    const stagedFile = await readBranchDiffFile(
      dir,
      'staged.bin',
      stagedBinary!.baseBlobOid,
      'staged',
      stagedBinary!.currentBlobOid,
    )
    assert.equal(stagedFile.success, true)
    if (stagedFile.success) assert.equal(stagedFile.isBinary, true)

    const unstaged = await enumerateBranchDiff(dir, null, 'unstaged')
    assert.equal(unstaged.success, true)
    if (!unstaged.success) return
    const unstagedBinary = unstaged.files.find((file) => file.path === 'unstaged.bin')
    assert.ok(unstagedBinary)
    assert.equal(unstagedBinary!.isBinary, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('readBranchDiffFile returns base and current text for a modified file', async () => {
  const dir = makeTempRepo('read-modified')
  try {
    await initRepo(dir)
    await writeAndCommit(dir, { 'src/file.ts': 'export const x = 1\n' }, 'init')
    writeFileSync(join(dir, 'src/file.ts'), 'export const x = 2\n')

    const enumerated = await enumerateBranchDiff(dir)
    assert.equal(enumerated.success, true)
    if (!enumerated.success) return

    const target = enumerated.files.find((f) => f.path === 'src/file.ts')
    assert.ok(target)

    const file = await readBranchDiffFile(dir, target!.path, target!.baseBlobOid)
    assert.equal(file.success, true)
    if (file.success) {
      assert.equal(file.baseContent, 'export const x = 1\n')
      assert.equal(file.currentContent, 'export const x = 2\n')
      assert.equal(file.isBinary, false)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('readBranchDiffFile returns null currentContent for a deleted file', async () => {
  const dir = makeTempRepo('read-deleted')
  try {
    await initRepo(dir)
    await writeAndCommit(dir, { 'gone.txt': 'goodbye\n' }, 'init')
    unlinkSync(join(dir, 'gone.txt'))

    const enumerated = await enumerateBranchDiff(dir)
    assert.equal(enumerated.success, true)
    if (!enumerated.success) return
    const target = enumerated.files.find((f) => f.path === 'gone.txt')
    assert.ok(target)

    const file = await readBranchDiffFile(dir, target!.path, target!.baseBlobOid)
    assert.equal(file.success, true)
    if (file.success) {
      assert.equal(file.baseContent, 'goodbye\n')
      assert.equal(file.currentContent, null)
      assert.equal(file.isBinary, false)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('readBranchDiffFile returns null baseContent for a newly added file', async () => {
  const dir = makeTempRepo('read-added')
  try {
    await initRepo(dir)
    await writeAndCommit(dir, { 'kept.txt': 'kept\n' }, 'init')
    writeFileSync(join(dir, 'new.ts'), 'export const fresh = true\n')

    const enumerated = await enumerateBranchDiff(dir)
    assert.equal(enumerated.success, true)
    if (!enumerated.success) return
    const target = enumerated.files.find((f) => f.path === 'new.ts')
    assert.ok(target)
    assert.equal(target!.baseBlobOid, null)

    const file = await readBranchDiffFile(dir, target!.path, target!.baseBlobOid)
    assert.equal(file.success, true)
    if (file.success) {
      assert.equal(file.baseContent, null)
      assert.equal(file.currentContent, 'export const fresh = true\n')
      assert.equal(file.isBinary, false)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('readBranchDiffFile reports isBinary and skips contents for binary files', async () => {
  const dir = makeTempRepo('read-binary')
  try {
    await initRepo(dir)
    fs.writeFileSync(join(dir, 'image.bin'), Buffer.from([0x00, 0x01, 0x02, 0x00, 0x99]))
    await git.add({ fs, dir, filepath: 'image.bin' })
    await git.commit({ fs, dir, message: 'init', author: AUTHOR })
    fs.writeFileSync(join(dir, 'image.bin'), Buffer.from([0x00, 0x01, 0x02, 0x00, 0xaa]))

    const enumerated = await enumerateBranchDiff(dir)
    assert.equal(enumerated.success, true)
    if (!enumerated.success) return
    const target = enumerated.files.find((f) => f.path === 'image.bin')
    assert.ok(target)
    assert.equal(target!.isBinary, true)

    const file = await readBranchDiffFile(dir, target!.path, target!.baseBlobOid)
    assert.equal(file.success, true)
    if (file.success) {
      assert.equal(file.isBinary, true)
      assert.equal(file.baseContent, null)
      assert.equal(file.currentContent, null)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('readBranchDiffFiles returns the same ordered bodies as single file reads', async () => {
  const dir = makeTempRepo('read-batch')
  try {
    await initRepo(dir)
    await writeAndCommit(dir, {
      'a.ts': 'export const a = 1\n',
      'b.ts': 'export const b = 1\n',
    }, 'init')
    writeFileSync(join(dir, 'a.ts'), 'export const a = 2\n')
    writeFileSync(join(dir, 'b.ts'), 'export const b = 2\n')

    const enumerated = await enumerateBranchDiff(dir)
    assert.equal(enumerated.success, true)
    if (!enumerated.success) return

    const requests = enumerated.files.map((file) => ({
      path: file.path,
      mode: enumerated.mode,
      baseBlobOid: file.baseBlobOid,
      currentBlobOid: file.currentBlobOid,
    }))
    const singles = await Promise.all(requests.map((request) =>
      readBranchDiffFile(dir, request.path, request.baseBlobOid, request.mode, request.currentBlobOid)
    ))
    const batch = await readBranchDiffFiles(dir, requests)

    assert.equal(batch.success, true)
    assert.equal(batch.files.length, singles.length)
    assert.deepEqual(batch.files.map((file) => file.path), singles.map((file) => file.path))
    assert.deepEqual(batch.files, singles)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('readBranchDiffFiles reads staged and unstaged current contents from the right source', async () => {
  const dir = makeTempRepo('read-batch-staged-unstaged')
  try {
    await initRepo(dir)
    await writeAndCommit(dir, { 'file.ts': 'base\n' }, 'init')
    writeFileSync(join(dir, 'file.ts'), 'staged\n')
    await git.add({ fs, dir, filepath: 'file.ts' })
    writeFileSync(join(dir, 'file.ts'), 'unstaged\n')

    const staged = await enumerateBranchDiff(dir, null, 'staged')
    const unstaged = await enumerateBranchDiff(dir, null, 'unstaged')
    assert.equal(staged.success, true)
    assert.equal(unstaged.success, true)
    if (!staged.success || !unstaged.success) return

    const stagedFile = staged.files.find((file) => file.path === 'file.ts')
    const unstagedFile = unstaged.files.find((file) => file.path === 'file.ts')
    assert.ok(stagedFile)
    assert.ok(unstagedFile)

    const batch = await readBranchDiffFiles(dir, [
      {
        path: stagedFile!.path,
        mode: 'staged',
        baseBlobOid: stagedFile!.baseBlobOid,
        currentBlobOid: stagedFile!.currentBlobOid,
      },
      {
        path: unstagedFile!.path,
        mode: 'unstaged',
        baseBlobOid: unstagedFile!.baseBlobOid,
        currentBlobOid: unstagedFile!.currentBlobOid,
      },
    ])

    assert.equal(batch.success, true)
    const [stagedBody, unstagedBody] = batch.files
    assert.equal(stagedBody?.success, true)
    assert.equal(unstagedBody?.success, true)
    // A mixed-mode batch must group per mode: the staged patch diffs HEAD vs
    // index, the unstaged patch diffs index vs worktree.
    if (stagedBody?.success) {
      assert.match(stagedBody.patch ?? '', /-base/)
      assert.match(stagedBody.patch ?? '', /\+staged/)
    }
    if (unstagedBody?.success) {
      assert.match(unstagedBody.patch ?? '', /-staged/)
      assert.match(unstagedBody.patch ?? '', /\+unstaged/)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('readBranchDiffFiles keeps binary files bodyless and reports invalid paths per file', async () => {
  const dir = makeTempRepo('read-batch-binary-invalid')
  try {
    await initRepo(dir)
    fs.writeFileSync(join(dir, 'image.bin'), Buffer.from([0x00, 0x01, 0x02, 0x00, 0x99]))
    await git.add({ fs, dir, filepath: 'image.bin' })
    await git.commit({ fs, dir, message: 'init', author: AUTHOR })
    fs.writeFileSync(join(dir, 'image.bin'), Buffer.from([0x00, 0x01, 0x02, 0x00, 0xaa]))

    const enumerated = await enumerateBranchDiff(dir)
    assert.equal(enumerated.success, true)
    if (!enumerated.success) return
    const binary = enumerated.files.find((file) => file.path === 'image.bin')
    assert.ok(binary)

    const batch = await readBranchDiffFiles(dir, [
      {
        path: binary!.path,
        mode: enumerated.mode,
        baseBlobOid: binary!.baseBlobOid,
        currentBlobOid: binary!.currentBlobOid,
      },
      {
        path: '../outside.txt',
        mode: enumerated.mode,
        baseBlobOid: null,
        currentBlobOid: null,
      },
    ])

    assert.equal(batch.success, true)
    assert.equal(batch.files.length, 2)
    const [binaryBody, invalidBody] = batch.files
    assert.equal(binaryBody?.success, true)
    if (binaryBody?.success) {
      assert.equal(binaryBody.isBinary, true)
      assert.equal(binaryBody.baseContent, null)
      assert.equal(binaryBody.currentContent, null)
    }
    assert.equal(invalidBody?.success, false)
    if (invalidBody && !invalidBody.success) {
      assert.equal(invalidBody.errorType, 'git-command-failed')
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('enumerateBranchDiff filters OS noise files even without .gitignore', async () => {
  const dir = makeTempRepo('os-noise')
  try {
    await initRepo(dir)
    await writeAndCommit(dir, { 'real.txt': 'kept\n' }, 'init')

    // No .gitignore at all — these still must be skipped.
    fs.writeFileSync(join(dir, '.DS_Store'), Buffer.from([0x00, 0x01, 0x02]))
    fs.writeFileSync(join(dir, '._sidecar'), Buffer.from([0x00]))
    mkdirSync(join(dir, 'nested'), { recursive: true })
    fs.writeFileSync(join(dir, 'nested/.DS_Store'), Buffer.from([0x00]))
    fs.writeFileSync(join(dir, 'nested/Thumbs.db'), Buffer.from([0x00]))
    fs.writeFileSync(join(dir, 'nested/desktop.ini'), '[.ShellClassInfo]\n')
    fs.writeFileSync(join(dir, 'nested/keep.txt'), 'kept\n')

    const response = await enumerateBranchDiff(dir)
    assert.equal(response.success, true)
    if (response.success) {
      const paths = response.files.map((f) => f.path).sort()
      assert.deepEqual(paths, ['nested/keep.txt'])
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('enumerateBranchDiff skips nested git internals inside untracked folders', async () => {
  const dir = makeTempRepo('nested-git')
  try {
    await initRepo(dir)
    await writeAndCommit(dir, { 'real.txt': 'kept\n' }, 'init')

    mkdirSync(join(dir, 'nested-clone/.git/objects/pack'), { recursive: true })
    writeFileSync(join(dir, 'nested-clone/README.md'), 'include this file\n')
    writeFileSync(join(dir, 'nested-clone/.git/config'), '[core]\nrepositoryformatversion = 0\n')
    fs.writeFileSync(
      join(dir, 'nested-clone/.git/objects/pack/pack-test.pack'),
      Buffer.from([0x50, 0x41, 0x43, 0x4b, 0x00]),
    )

    const response = await enumerateBranchDiff(dir)
    assert.equal(response.success, true)
    if (response.success) {
      const paths = response.files.map((f) => f.path).sort()
      assert.deepEqual(paths, ['nested-clone/README.md'])
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('enumerateBranchDiff returns not-git-repository for non-git folders', async () => {
  const dir = makeTempRepo('no-git')
  try {
    const response = await enumerateBranchDiff(dir)
    assert.equal(response.success, false)
    if (!response.success) {
      assert.equal(response.errorType, 'not-git-repository')
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('readBranchDiffFiles returns unified patches for tracked changes', async () => {
  const dir = makeTempRepo('patches')
  try {
    await initRepo(dir)
    await writeAndCommit(dir, { 'tracked.txt': 'base\nshared\n' }, 'init')
    writeFileSync(join(dir, 'tracked.txt'), 'changed\nshared\n')
    writeFileSync(join(dir, 'untracked.txt'), 'brand new\n')

    const enumerated = await enumerateBranchDiff(dir)
    assert.equal(enumerated.success, true)
    if (!enumerated.success) return

    const requests = enumerated.files.map((file) => ({
      path: file.path,
      mode: enumerated.mode,
      baseBlobOid: file.baseBlobOid,
      currentBlobOid: file.currentBlobOid,
    }))
    const response = await readBranchDiffFiles(dir, requests, enumerated.baseCommitOid)
    assert.equal(response.success, true)

    const tracked = response.files.find((file) => file.path === 'tracked.txt')
    assert.ok(tracked?.success)
    if (tracked?.success) {
      assert.equal(typeof tracked.patch, 'string')
      assert.match(tracked.patch!, /^diff --git /)
      assert.match(tracked.patch!, /@@/)
      assert.match(tracked.patch!, /\+changed/)
      assert.match(tracked.patch!, /-base/)
      assert.equal(tracked.baseContent, null)
      assert.equal(tracked.currentContent, null)
    }

    const untracked = response.files.find((file) => file.path === 'untracked.txt')
    assert.ok(untracked?.success)
    if (untracked?.success) {
      assert.ok(untracked.patch === null || untracked.patch === undefined)
      assert.equal(untracked.currentContent, 'brand new\n')
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('readBranchDiffFiles reports binary patch sections as binary', async () => {
  const dir = makeTempRepo('patch-binary')
  try {
    await initRepo(dir)
    const binaryBase = Buffer.from([0x42, 0x00, 0x01, 0x02])
    writeFileSync(join(dir, 'blob.bin'), binaryBase)
    await git.add({ fs, dir, filepath: 'blob.bin' })
    await git.commit({ fs, dir, message: 'init', author: AUTHOR })
    writeFileSync(join(dir, 'blob.bin'), Buffer.from([0x42, 0x00, 0x09, 0x08]))

    const enumerated = await enumerateBranchDiff(dir)
    assert.equal(enumerated.success, true)
    if (!enumerated.success) return

    const file = enumerated.files.find((entry) => entry.path === 'blob.bin')
    assert.ok(file)
    const response = await readBranchDiffFiles(dir, [{
      path: file!.path,
      mode: enumerated.mode,
      baseBlobOid: file!.baseBlobOid,
      currentBlobOid: file!.currentBlobOid,
    }], enumerated.baseCommitOid)
    assert.equal(response.success, true)
    const binary = response.files[0]
    assert.ok(binary.success)
    if (binary.success) {
      assert.equal(binary.isBinary, true)
      assert.ok(binary.patch === null || binary.patch === undefined)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('readBranchDiffFiles staged mode patches come from the index', async () => {
  const dir = makeTempRepo('patch-staged')
  try {
    await initRepo(dir)
    await writeAndCommit(dir, { 'staged.txt': 'one\n' }, 'init')
    writeFileSync(join(dir, 'staged.txt'), 'two\n')
    await git.add({ fs, dir, filepath: 'staged.txt' })
    // Worktree drifts past the index; the staged patch must show index state.
    writeFileSync(join(dir, 'staged.txt'), 'three\n')

    const enumerated = await enumerateBranchDiff(dir, null, 'staged')
    assert.equal(enumerated.success, true)
    if (!enumerated.success) return
    const file = enumerated.files.find((entry) => entry.path === 'staged.txt')
    assert.ok(file)

    const response = await readBranchDiffFiles(dir, [{
      path: file!.path,
      mode: 'staged',
      baseBlobOid: file!.baseBlobOid,
      currentBlobOid: file!.currentBlobOid,
    }], enumerated.baseCommitOid)
    assert.equal(response.success, true)
    const staged = response.files[0]
    assert.ok(staged.success)
    if (staged.success) {
      assert.match(staged.patch ?? '', /\+two/)
      assert.doesNotMatch(staged.patch ?? '', /\+three/)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('enumerateBranchDiff ships patch hunk stats that match what Pierre will render', async () => {
  const { processFile } = await import('@pierre/diffs')
  const dir = makeTempRepo('hunk-stats')
  try {
    await initRepo(dir)
    const lines = Array.from({ length: 60 }, (_, index) => `line ${index + 1}`)
    await writeAndCommit(dir, {
      'two-hunks.txt': `${lines.join('\n')}\n`,
      'top-hunk.txt': 'first\nsecond\nthird\nfourth\n',
    }, 'init')

    // Two distant edits -> two unified=3 hunks, neither at the top.
    const edited = [...lines]
    edited[9] = 'line 10 changed'
    edited[44] = 'line 45 changed'
    writeFileSync(join(dir, 'two-hunks.txt'), `${edited.join('\n')}\n`)
    // An edit on line 1 -> the single hunk starts at the top: no leading chip.
    writeFileSync(join(dir, 'top-hunk.txt'), 'first changed\nsecond\nthird\nfourth\n')

    const enumerated = await enumerateBranchDiff(dir, null, 'unstaged', { includeHunkStats: true })
    assert.equal(enumerated.success, true)
    if (!enumerated.success) return

    const twoHunks = enumerated.files.find((entry) => entry.path === 'two-hunks.txt')
    assert.ok(twoHunks?.patchHunkStats, 'expected hunk stats for two-hunks.txt')
    assert.ok(twoHunks!.patchHunkStats!.patchBytes > 0)
    assert.equal(twoHunks!.patchHunkStats!.hunkCount, 2)
    assert.equal(twoHunks!.patchHunkStats!.separatorCount, 2)

    const topHunk = enumerated.files.find((entry) => entry.path === 'top-hunk.txt')
    assert.ok(topHunk?.patchHunkStats, 'expected hunk stats for top-hunk.txt')
    assert.ok(topHunk!.patchHunkStats!.patchBytes > 0)
    assert.equal(topHunk!.patchHunkStats!.hunkCount, 1)
    assert.equal(topHunk!.patchHunkStats!.separatorCount, 0)

    // Gold check: the enumerate-time prediction must equal what Pierre's
    // parser derives from the actual patch the body fetch returns.
    const response = await readBranchDiffFiles(dir, enumerated.files.map((file) => ({
      path: file.path,
      mode: 'unstaged' as const,
      baseBlobOid: file.baseBlobOid,
      currentBlobOid: file.currentBlobOid,
    })), enumerated.baseCommitOid)
    assert.equal(response.success, true)

    for (const file of enumerated.files) {
      const body = response.files.find((item) => item.path === file.path)
      assert.ok(body?.success && body.patch, `expected a patch for ${file.path}`)
      const metadata = processFile(body!.patch!, { isGitDiff: true })
      assert.ok(metadata, `expected Pierre to parse the ${file.path} patch`)

      const stats = file.patchHunkStats
      assert.ok(stats, `expected hunk stats for ${file.path}`)
      assert.equal(stats!.patchBytes, Buffer.byteLength(body!.patch!, 'utf8'), `${file.path} patchBytes`)
      assert.equal(stats!.hunkCount, metadata!.hunks.length, `${file.path} hunkCount`)
      assert.equal(
        stats!.lineRowCount,
        metadata!.hunks.reduce((total, hunk) => total + hunk.unifiedLineCount, 0),
        `${file.path} lineRowCount`,
      )
      assert.equal(
        stats!.separatorCount,
        metadata!.hunks.filter((hunk) => hunk.collapsedBefore > 0).length,
        `${file.path} separatorCount`,
      )
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('enumerateBranchDiff omits patch hunk stats by default', async () => {
  const dir = makeTempRepo('hunk-stats-default')
  try {
    await initRepo(dir)
    await writeAndCommit(dir, { 'file.txt': 'one\ntwo\nthree\n' }, 'init')
    writeFileSync(join(dir, 'file.txt'), 'one\nTWO\nthree\n')

    const enumerated = await enumerateBranchDiff(dir, null, 'unstaged')
    assert.equal(enumerated.success, true)
    if (!enumerated.success) return
    assert.equal(enumerated.files[0]?.patchHunkStats, null)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
