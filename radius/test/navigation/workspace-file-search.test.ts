import assert from 'node:assert/strict'
import test from 'node:test'
import { chmod, mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { searchWorkspaceFiles, clearWorkspaceFileSearchCache } from '../../src/main/lib/files/workspace-file-search'

test('Git-aware search includes tracked/untracked files and ignores excluded, deleted and symlink entries', async () => {
  const root = await mkdtemp(join(tmpdir(), 'radius-files-search-'))
  try {
    execFileSync('git', ['init', '-q', root])
    await mkdir(join(root, 'src'))
    await writeFile(join(root, '.gitignore'), '*.log\nnode_modules/\n')
    await writeFile(join(root, 'src/app.ts'), 'owned fixture')
    await writeFile(join(root, 'src/a b#ü.ts'), 'owned fixture')
    await writeFile(join(root, 'ignored.log'), '')
    await writeFile(join(root, 'deleted.ts'), '')
    execFileSync('git', ['-C', root, 'add', '.'])
    await rm(join(root, 'deleted.ts'))
    await symlink(join(root, 'src/app.ts'), join(root, 'link.ts'))
    const result = await searchWorkspaceFiles({ rootPath: root, query: '', maxFiles: 50 })
    assert.equal(result.success, true)
    assert(result.files.some(file => file.path === 'src/a b#ü.ts'))
    assert(result.files.every(file => !['ignored.log', 'deleted.ts', 'link.ts'].includes(file.path)))
    const fuzzy = await searchWorkspaceFiles({ rootPath: root, query: 'sapt' })
    assert(fuzzy.files.some(file => file.path === 'src/app.ts'))
  } finally { clearWorkspaceFileSearchCache(); await rm(root, { recursive: true, force: true }) }
})

test('file search ranks beyond the old first-10000 listing cap', async () => {
  const root = await mkdtemp(join(tmpdir(), 'radius-files-large-'))
  try {
    execFileSync('git', ['init', '-q', root])
    // Index entries are enough to exercise candidate ranking; only the selected
    // real file is statted, so the fixture does not create 10000 disk files.
    const blob = execFileSync('git', ['-C', root, 'hash-object', '-w', '--stdin'], { input: '', encoding: 'utf8' }).trim()
    const paths = Array.from({ length: 10020 }, (_, i) => `100644 ${blob}\tfile-${String(i).padStart(5, '0')}.ts`).join('\n') + '\n'
    execFileSync('git', ['-C', root, 'update-index', '--index-info'], { input: paths })
    await writeFile(join(root, 'z-last-unique.ts'), '')
    const result = await searchWorkspaceFiles({ rootPath: root, query: 'z-last-unique', maxFiles: 1 })
    assert.equal(result.success, true)
    assert.deepEqual(result.files.map(file => file.path), ['z-last-unique.ts'])
  } finally { clearWorkspaceFileSearchCache(); await rm(root, { recursive: true, force: true }) }
})

test('non-Git scan skips build trees; invalid and missing roots report failures', async () => {
  const root = await mkdtemp(join(tmpdir(), 'radius-files-scan-'))
  try {
    await mkdir(join(root, 'node_modules'))
    await writeFile(join(root, 'node_modules/hidden.ts'), '')
    await writeFile(join(root, 'visible.ts'), '')
    const result = await searchWorkspaceFiles({ rootPath: root, query: '' })
    assert.equal(result.success, true)
    assert.deepEqual(result.files.map(file => file.path), ['visible.ts'])
    for (const path of ['', 'relative', join(root, 'missing')]) {
      assert.equal((await searchWorkspaceFiles({ rootPath: path, query: '' })).success, false)
    }
  } finally { clearWorkspaceFileSearchCache(); await rm(root, { recursive: true, force: true }) }
})

test('fills limit via full-ranked fallback when top window contains mostly deleted tracked files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'radius-files-fallback-'))
  try {
    execFileSync('git', ['init', '-q', root])
    const blob = execFileSync('git', ['-C', root, 'hash-object', '-w', '--stdin'], { input: '', encoding: 'utf8' }).trim()
    // 35 top-ranked root files exist only in the Git index (simulating tracked deletions),
    // exceeding the Top-K window for maxFiles=5 (windowSize = 5 + 16 = 21).
    const deletedIndexLines = Array.from({ length: 35 }, (_, i) => `100644 ${blob}\ta-${String(i).padStart(2, '0')}.ts`)
    execFileSync('git', ['-C', root, 'update-index', '--index-info'], { input: deletedIndexLines.join('\n') + '\n' })

    // Create 8 real files at deeper paths so they rank strictly below the 35 deleted root files.
    await mkdir(join(root, 'deep/nested'), { recursive: true })
    for (let i = 0; i < 8; i++) {
      await writeFile(join(root, `deep/nested/real-${i}.ts`), 'ok')
    }
    // Also verify dotfile names starting with `.git` (like `.gitignore`, `.github/...`) are kept.
    await mkdir(join(root, '.github'), { recursive: true })
    await writeFile(join(root, '.github/ci.yml'), 'ok')

    const result = await searchWorkspaceFiles({ rootPath: root, query: '', maxFiles: 5 })
    assert.equal(result.success, true)
    assert.equal(result.files.length, 5)
    assert.deepEqual(
      result.files.map(file => file.path),
      ['.github/ci.yml', 'deep/nested/real-0.ts', 'deep/nested/real-1.ts', 'deep/nested/real-2.ts', 'deep/nested/real-3.ts'],
    )
  } finally { clearWorkspaceFileSearchCache(); await rm(root, { recursive: true, force: true }) }
})

test('long fuzzy match outranks earlier window-filling substring matches', async () => {
  const root = await mkdtemp(join(tmpdir(), 'radius-files-long-fuzzy-'))
  try {
    execFileSync('git', ['init', '-q', root])
    const query = `${'a'.repeat(40)}b`
    const fuzzyFile = `${'a'.repeat(20)}x${'a'.repeat(20)}b.ts`
    // 17 earlier files (ASCII '_' < 'a') each score 800 - 74 * 4 = 504, filling
    // the Top-K window for maxFiles=1 (windowSize = 1 + 16 = 17).
    for (let i = 0; i < 17; i++) {
      await writeFile(join(root, `${'_'.repeat(74)}${query}-${String(i).padStart(2, '0')}.ts`), 'ok')
    }
    await writeFile(join(root, fuzzyFile), 'ok')
    execFileSync('git', ['-C', root, 'add', '.'])

    const result = await searchWorkspaceFiles({ rootPath: root, query, maxFiles: 1 })
    assert.equal(result.success, true)
    assert.deepEqual(result.files.map(file => file.path), [fuzzyFile])
  } finally { clearWorkspaceFileSearchCache(); await rm(root, { recursive: true, force: true }) }
})

test('preserves original listing order for tied canonically equivalent Unicode paths', async () => {
  const root = await mkdtemp(join(tmpdir(), 'radius-files-unicode-tie-'))
  try {
    execFileSync('git', ['init', '-q', root])
    execFileSync('git', ['-C', root, 'config', 'core.precomposeunicode', 'false'])
    const decomposed = 'e\u0301.ts'
    const composed = '\u00e9.ts'
    const lowerScored = '🚀\u00e9.ts'
    await writeFile(join(root, decomposed), 'ok')
    await writeFile(join(root, composed), 'ok')
    await writeFile(join(root, lowerScored), 'ok')
    const blob = execFileSync('git', ['-C', root, 'hash-object', '-w', '--stdin'], { input: 'ok', encoding: 'utf8' }).trim()
    // Register both Unicode spellings explicitly in index order (UTF-8: e\u0301 < \u00e9 < 🚀\u00e9).
    const indexLines = [
      `100644 ${blob}\t${decomposed}`,
      `100644 ${blob}\t${composed}`,
      `100644 ${blob}\t${lowerScored}`,
    ].join('\n') + '\n'
    execFileSync('git', ['-C', root, 'update-index', '--index-info'], { input: indexLines })

    const result = await searchWorkspaceFiles({ rootPath: root, query: '\u00e9', maxFiles: 5 })
    assert.equal(result.success, true)
    assert.deepEqual(result.files.map(file => file.path), [decomposed, composed, lowerScored])
  } finally { clearWorkspaceFileSearchCache(); await rm(root, { recursive: true, force: true }) }
})

test('non-Git scan skips an unreadable subdirectory instead of failing the search', async () => {
  const root = await mkdtemp(join(tmpdir(), 'radius-files-scan-unreadable-'))
  try {
    await mkdir(join(root, 'locked'))
    await writeFile(join(root, 'locked/secret.ts'), '')
    await writeFile(join(root, 'visible.ts'), '')
    await chmod(join(root, 'locked'), 0o000)
    const result = await searchWorkspaceFiles({ rootPath: root, query: '' })
    assert.equal(result.success, true)
    assert.deepEqual(result.files.map(file => file.path), ['visible.ts'])
  } finally {
    await chmod(join(root, 'locked'), 0o755).catch(() => {})
    clearWorkspaceFileSearchCache()
    await rm(root, { recursive: true, force: true })
  }
})
