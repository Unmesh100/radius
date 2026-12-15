import test from 'node:test'
import assert from 'node:assert/strict'
import type { FileDiffMetadata } from '@pierre/diffs'
import type {
  ProjectGitBranchDiffEnumerateFile,
  ProjectGitBranchDiffEnumerateResponse,
} from '../../src/shared/project-git/contracts.ts'

import {
  AUTO_LOAD_MAX_CONTENT_BYTES,
  EMPTY_STATE,
  beginLoadingState,
  commitSummaryFailure,
  commitSummarySuccess,
  createDiffTarget,
  createFileEntries,
  createHardFileLimitLoadState,
  determineInitialLoadState,
  diffTargetsEqual,
  findGuaranteedHardLimitMetrics,
  getUtf8ByteLength,
  loadFileEntry,
  makeTargetKey,
  patchSummarySuccess,
  selectAutoLoadFileIndexes,
  summarizeDiffLineStats,
  updateFileLoad,
} from '../../src/renderer/features/project-git/diff/lib/project-git-diff-data-state.ts'
import {
  applyProjectGitDiffRetainedExpandedDirectoryPaths,
  buildProjectGitDiffFileTree,
  collectProjectGitDiffFileTreeDirectoryState,
  createDefaultProjectGitDiffCollapsedDirectoryPaths,
  filterProjectGitDiffFileTree,
  flattenProjectGitDiffFileTree,
  normalizeDiffFileTreePath,
} from '../../src/renderer/features/project-git/diff/lib/project-git-diff-file-tree.ts'
import type { FileEntry } from '../../src/renderer/features/project-git/diff/lib/project-git-diff-panel-types.ts'

function makeFile(overrides: Partial<ProjectGitBranchDiffEnumerateFile> = {}): ProjectGitBranchDiffEnumerateFile {
  const path = overrides.path ?? 'src/example.ts'
  const status = overrides.status ?? 'modified'
  return {
    path,
    status,
    additions: 1,
    deletions: 1,
    hasLineStats: true,
    baseBlobOid: `${path}:base`,
    currentBlobOid: `${path}:current`,
    isBinary: false,
    revision: `${status}:${path}:revision`,
    changedBytes: 12,
    maxChangedLineBytes: 8,
    ...overrides,
  }
}

function makeMetadata(path = 'src/example.ts'): FileDiffMetadata {
  return {
    name: path,
    type: 'change',
    hunks: [],
    splitLineCount: 0,
    unifiedLineCount: 0,
    isPartial: false,
    deletionLines: [],
    additionLines: [],
    cacheKey: `${path}:body`,
  }
}

type SuccessfulEnumerateResponse = Extract<ProjectGitBranchDiffEnumerateResponse, { success: true }>

function makeSuccessResponse(
  files: ProjectGitBranchDiffEnumerateFile[],
  overrides: Partial<SuccessfulEnumerateResponse> = {},
): SuccessfulEnumerateResponse {
  return {
    success: true,
    projectPath: '/repo',
    isGitRepository: true,
    mode: 'branch',
    currentBranch: 'feature',
    baseBranch: 'main',
    baseCommitOid: 'base-oid',
    changeVersion: 1,
    files,
    ...overrides,
  }
}

test('diff targets normalize branch state and create stable keys', () => {
  const branchTarget = createDiffTarget('/repo', 'branch', ' main ')
  const stagedTarget = createDiffTarget('/repo', 'staged', 'main')
  const turnTarget = createDiffTarget('/repo', 'unstaged', 'main', ' turn-1 ', ' conversation-a ')

  assert.equal(branchTarget.kind, 'project')
  assert.equal(branchTarget.baseBranch, 'main')
  assert.equal(stagedTarget.baseBranch, null)
  assert.equal(turnTarget.kind, 'turn')
  assert.equal(turnTarget.mode, 'branch')
  assert.equal(turnTarget.baseBranch, null)
  assert.equal(turnTarget.conversationId, 'conversation-a')
  assert.equal(turnTarget.turnId, 'turn-1')
  assert.equal(diffTargetsEqual(branchTarget, createDiffTarget('/repo', 'branch', 'main')), true)
  assert.equal(diffTargetsEqual(branchTarget, stagedTarget), false)
  assert.equal(diffTargetsEqual(turnTarget, createDiffTarget('/repo', 'branch', null, 'turn-1', 'conversation-a')), true)
  assert.equal(diffTargetsEqual(turnTarget, createDiffTarget('/repo', 'branch', null, 'turn-1', 'conversation-b')), false)
  assert.equal(makeTargetKey(branchTarget), JSON.stringify(['project', '/repo', '', 'branch', 'main', '']))
  assert.equal(makeTargetKey(turnTarget), JSON.stringify(['turn', '/repo', 'conversation-a', 'branch', '', 'turn-1']))
})

test('summary success materializes selected files and totals', () => {
  const target = createDiffTarget('/repo', 'branch', 'main')
  const targetKey = makeTargetKey(target)
  const files = [
    makeFile({ path: 'src/b.ts', additions: 3, deletions: 1 }),
    makeFile({ path: 'src/a.ts', additions: 2, deletions: 0 }),
  ]
  const loadingState = beginLoadingState(EMPTY_STATE, target, 7)
  const state = commitSummarySuccess(
    loadingState,
    target,
    targetKey,
    makeSuccessResponse(files),
    7,
  )

  assert.equal(state.hasLoaded, true)
  assert.equal(state.loading, false)
  assert.equal(state.selectedTargetKey, targetKey)
  assert.equal(state.files.length, 2)
  assert.deepEqual(state.files.map((file) => file.path), ['src/a.ts', 'src/b.ts'])
  assert.deepEqual(state.summariesByTargetKey[targetKey].totals, { additions: 5, deletions: 1 })
})

test('diff line totals exclude binary files and mark missing text stats as partial', () => {
  const files = createFileEntries([
    makeFile({ additions: 12, deletions: 3 }),
    makeFile({ path: 'icon.png', isBinary: true, hasLineStats: false }),
    makeFile({ path: 'pending.ts', hasLineStats: false }),
  ], 'branch', 'target', {}, {})
  const totals = { additions: 12, deletions: 3 }
  assert.deepEqual(summarizeDiffLineStats(files.slice(0, 2)), { totals, partialTotals: false })
  assert.deepEqual(summarizeDiffLineStats(files), { totals, partialTotals: true })
})

test('summary failure preserves the previous visible summary for the target', () => {
  const target = createDiffTarget('/repo', 'branch', 'main')
  const targetKey = makeTargetKey(target)
  const file = makeFile({ path: 'src/preserved.ts' })
  const loadedState = commitSummarySuccess(
    beginLoadingState(EMPTY_STATE, target, 1),
    target,
    targetKey,
    makeSuccessResponse([file]),
    1,
  )
  const failedState = commitSummaryFailure(
    beginLoadingState(loadedState, target, 2),
    target,
    'Unable to load diff.',
    2,
  )

  assert.equal(failedState.error, 'Unable to load diff.')
  assert.deepEqual(failedState.files.map((entry) => entry.path), ['src/preserved.ts'])
})

test('path summary patches replace changed files and remove deleted path families', () => {
  const target = createDiffTarget('/repo', 'branch', 'main')
  const targetKey = makeTargetKey(target)
  const loadedState = commitSummarySuccess(
    beginLoadingState(EMPTY_STATE, target, 1),
    target,
    targetKey,
    makeSuccessResponse([
      makeFile({ path: 'src/keep.ts', additions: 1, deletions: 0 }),
      makeFile({ path: 'src/changed.ts', additions: 1, deletions: 1 }),
      makeFile({ path: 'src/deleted/old.ts', additions: 4, deletions: 0 }),
    ]),
    1,
  )

  const patchedState = patchSummarySuccess(
    loadedState,
    target,
    targetKey,
    {
      success: true,
      projectPath: '/repo',
      isGitRepository: true,
      mode: 'branch',
      currentBranch: 'feature',
      baseBranch: 'main',
      baseCommitOid: 'base-oid',
      changeVersion: 2,
      removedPaths: ['src/deleted'],
      files: [
        makeFile({ path: 'src/changed.ts', additions: 8, deletions: 2, revision: 'changed:2' }),
        makeFile({ path: 'src/new.ts', status: 'added', additions: 1, deletions: 0 }),
      ],
    },
  )

  assert.deepEqual(
    patchedState.files.map((entry) => `${entry.path}:${entry.additions}`),
    ['src/changed.ts:8', 'src/keep.ts:1', 'src/new.ts:1'],
  )
})

test('body state updates populate exact target and reusable revision caches', () => {
  const target = createDiffTarget('/repo', 'branch', 'main')
  const targetKey = makeTargetKey(target)
  const loadedState = commitSummarySuccess(
    beginLoadingState(EMPTY_STATE, target, 1),
    target,
    targetKey,
    makeSuccessResponse([makeFile({ path: 'src/body.ts' })]),
    1,
  )
  const file = loadedState.files[0]
  const updatedState = updateFileLoad(loadedState, file.key, {
    kind: 'ready',
    metadata: makeMetadata(file.path),
  })

  assert.equal(updatedState.files[0].load.kind, 'ready')
  assert.equal(updatedState.bodiesByTargetKey[targetKey][file.exactBodyKey].load.kind, 'ready')
  assert.equal(updatedState.bodiesByRevisionKey[file.revisionBodyKey].load.kind, 'ready')

  const recreatedEntries = createFileEntries(
    loadedState.summariesByTargetKey[targetKey].files,
    'branch',
    targetKey,
    {},
    updatedState.bodiesByRevisionKey,
  )
  assert.equal(recreatedEntries[0].load.kind, 'ready')
})

test('auto-load and initial body policies keep large files deferred or blocked', () => {
  const files = Array.from({ length: 12 }, (_, index) =>
    makeFile({ path: `src/${index}.ts`, additions: 1, deletions: 1 })
  )
  const selectedIndexes = selectAutoLoadFileIndexes(files)
  assert.equal(selectedIndexes.size, 10)
  assert.equal(selectedIndexes.has(0), true)
  assert.equal(selectedIndexes.has(10), false)

  assert.deepEqual(determineInitialLoadState(files[0], { shouldAutoLoadBody: true }), { kind: 'pending' })
  assert.deepEqual(
    determineInitialLoadState(makeFile({ additions: 121, deletions: 0 }), { shouldAutoLoadBody: false }),
    { kind: 'deferred', reason: 'medium-file', canLoad: true },
  )
  assert.equal(
    createHardFileLimitLoadState({
      changedLines: 15_001,
      changedBytes: 10,
      maxChangedLineBytes: 10,
    }).kind,
    'too-large',
  )
})

test('byte-sized files that would pause auto preview are deferred before first paint', () => {
  const changedBytes = AUTO_LOAD_MAX_CONTENT_BYTES + 1
  const knownContentSize = makeFile({
    additions: 1,
    deletions: 0,
    changedBytes,
  })

  assert.equal(selectAutoLoadFileIndexes([knownContentSize]).has(0), false)
  assert.deepEqual(
    determineInitialLoadState(knownContentSize, { shouldAutoLoadBody: true }),
    { kind: 'deferred', reason: 'content-size', canLoad: true },
  )

  const knownPatchSize = makeFile({
    additions: 1,
    deletions: 0,
    changedBytes: null,
    patchHunkStats: {
      patchBytes: changedBytes,
      hunkCount: 1,
      lineRowCount: 1,
      separatorCount: 0,
    },
  })

  assert.equal(selectAutoLoadFileIndexes([knownPatchSize]).has(0), false)
  assert.deepEqual(
    determineInitialLoadState(knownPatchSize, { shouldAutoLoadBody: true }),
    { kind: 'deferred', reason: 'content-size', canLoad: true },
  )
})

test('diff file tree builds and filters changed files relative to the diff root', () => {
  const tree = buildProjectGitDiffFileTree([
    makeFile({ path: '/packages/chat-core/src/index.ts' }),
    makeFile({ path: 'packages/chat-core/test/index.test.ts' }),
    makeFile({ path: '.cursor/skills/SKILL.md' }),
    makeFile({ path: 'README.md' }),
  ].map((file) => ({
    ...file,
    key: `key:${file.path}`,
  })))

  assert.equal(normalizeDiffFileTreePath('/packages/chat-core/src/index.ts/'), 'packages/chat-core/src/index.ts')
  assert.equal(tree.childFileCount, 4)
  assert.deepEqual(
    tree.children.map((node) => `${node.kind}:${node.name}`),
    ['directory:.cursor', 'directory:packages', 'file:README.md'],
  )

  const collapsedRows = flattenProjectGitDiffFileTree(tree, new Set(['packages']))
  assert.deepEqual(
    collapsedRows.map((row) => `${row.depth}:${row.node.kind}:${row.node.path}`),
    [
      '0:directory:.cursor',
      '1:directory:.cursor/skills',
      '2:file:.cursor/skills/SKILL.md',
      '0:directory:packages',
      '0:file:README.md',
    ],
  )

  const filteredRows = flattenProjectGitDiffFileTree(
    filterProjectGitDiffFileTree(tree, 'chat index'),
    new Set(),
    { forceExpanded: true },
  )
  assert.deepEqual(
    filteredRows
      .filter((row) => row.node.kind === 'file')
      .map((row) => row.node.path),
    ['packages/chat-core/src/index.ts', 'packages/chat-core/test/index.test.ts'],
  )
})

test('diff file tree preserves open folders when selection moves to a shallower file', () => {
  const files = [
    makeFile({ path: 'src/main/deep.ts' }),
    makeFile({ path: 'docs/guide.md' }),
    makeFile({ path: 'README.md' }),
  ].map((file) => ({
    ...file,
    key: `key:${file.path}`,
  }))
  const tree = buildProjectGitDiffFileTree(files)
  const nestedSelection = collectProjectGitDiffFileTreeDirectoryState(tree, 'key:src/main/deep.ts')
  const initiallyCollapsed = createDefaultProjectGitDiffCollapsedDirectoryPaths(nestedSelection, true)

  assert.equal(initiallyCollapsed.has('src'), false)
  assert.equal(initiallyCollapsed.has('src/main'), false)
  assert.equal(initiallyCollapsed.has('docs'), true)
  const retainedExpandedDirectoryPaths = new Set(nestedSelection.selectedAncestorPaths)

  const rootSelection = collectProjectGitDiffFileTreeDirectoryState(tree, 'key:README.md')
  const afterSelectingRootFile = applyProjectGitDiffRetainedExpandedDirectoryPaths(
    createDefaultProjectGitDiffCollapsedDirectoryPaths(rootSelection, true),
    retainedExpandedDirectoryPaths,
  )

  assert.equal(afterSelectingRootFile.has('src'), false)
  assert.equal(afterSelectingRootFile.has('src/main'), false)
  assert.equal(afterSelectingRootFile.has('docs'), true)

  const docsSelection = collectProjectGitDiffFileTreeDirectoryState(tree, 'key:docs/guide.md')
  for (const path of docsSelection.selectedAncestorPaths) retainedExpandedDirectoryPaths.add(path)
  const afterSelectingDocsFile = applyProjectGitDiffRetainedExpandedDirectoryPaths(
    createDefaultProjectGitDiffCollapsedDirectoryPaths(docsSelection, true),
    retainedExpandedDirectoryPaths,
  )

  assert.equal(afterSelectingDocsFile.has('src'), false)
  assert.equal(afterSelectingDocsFile.has('src/main'), false)
  assert.equal(afterSelectingDocsFile.has('docs'), false)
})

test('diff file tree keeps explicit collapse state and collapses newly discovered folders', () => {
  const expandedTree = buildProjectGitDiffFileTree([
    makeFile({ path: 'src/main/deep.ts' }),
    makeFile({ path: 'new/nested/file.ts' }),
    makeFile({ path: 'README.md' }),
  ].map((file) => ({ ...file, key: `key:${file.path}` })))
  const expandedDirectoryState = collectProjectGitDiffFileTreeDirectoryState(
    expandedTree,
    'key:src/main/deep.ts',
  )
  const collapsedDirectoryPaths = new Set(
    createDefaultProjectGitDiffCollapsedDirectoryPaths(expandedDirectoryState, true),
  )
  collapsedDirectoryPaths.add('src')
  const reconciled = applyProjectGitDiffRetainedExpandedDirectoryPaths(
    collapsedDirectoryPaths,
    new Set(['src/main']),
  )

  assert.equal(reconciled.has('src'), true)
  assert.equal(reconciled.has('src/main'), false)
  assert.equal(reconciled.has('new'), true)
  assert.equal(reconciled.has('new/nested'), true)
})

function makeFileEntry(overrides: Partial<ProjectGitBranchDiffEnumerateFile> = {}): FileEntry {
  const file = makeFile(overrides)
  return {
    ...file,
    key: `branch|${file.revision}`,
    mode: 'branch',
    exactBodyKey: `exact|${file.revision}`,
    revisionBodyKey: `revision|${file.revision}`,
    bodyFamilyKey: `family|${file.path}`,
    bodyMetadata: null,
    load: { kind: 'deferred', reason: 'manual-load', canLoad: true },
  }
}

test('loadFileEntry rejects guaranteed-oversized content before parsing', async () => {
  const entry = makeFileEntry({ status: 'added', baseBlobOid: null, hasLineStats: false })
  const parseCalls: string[] = []

  const load = await loadFileEntry(
    '/repo',
    entry,
    {
      automatic: false,
      parseDiff: (oldFile, newFile) => {
        parseCalls.push(`${oldFile.name}:${newFile.name}`)
        return makeMetadata(entry.path)
      },
    },
    async () => ({
      success: true,
      projectPath: '/repo',
      path: entry.path,
      mode: 'branch',
      baseBlobOid: null,
      baseContent: null,
      currentContent: 'x\n'.repeat(16_000),
      isBinary: false,
    }),
  )

  assert.equal(load.kind, 'too-large')
  if (load.kind === 'too-large') {
    assert.equal(load.reason, 'hard-file-limit')
  }
  assert.deepEqual(parseCalls, [])
})

test('loadFileEntry parses through the injected async parser', async () => {
  const entry = makeFileEntry()
  const metadata = makeMetadata(entry.path)

  const load = await loadFileEntry(
    '/repo',
    entry,
    {
      automatic: false,
      parseDiff: async () => metadata,
    },
    async () => ({
      success: true,
      projectPath: '/repo',
      path: entry.path,
      mode: 'branch',
      baseBlobOid: entry.baseBlobOid,
      baseContent: 'base\n',
      currentContent: 'current\n',
      isBinary: false,
    }),
  )

  assert.equal(load.kind, 'ready')
  if (load.kind === 'ready') {
    assert.equal(load.metadata, metadata)
  }
})

test('pre-parse hard-limit screen only fires when rejection is guaranteed', () => {
  const balancedBase = 'shared line\n'.repeat(5_000)
  const balancedCurrent = `${'shared line\n'.repeat(5_000)}one new line\n`
  assert.equal(
    findGuaranteedHardLimitMetrics(
      balancedBase,
      balancedCurrent,
      getUtf8ByteLength(balancedBase),
      getUtf8ByteLength(balancedCurrent),
    ),
    null,
  )

  const giantAddition = 'x\n'.repeat(16_000)
  const oneSided = findGuaranteedHardLimitMetrics(
    '',
    giantAddition,
    0,
    getUtf8ByteLength(giantAddition),
  )
  assert.ok(oneSided)
  assert.ok((oneSided.changedLines ?? 0) > 15_000)

  const grownByMegabytes = `${balancedBase}${'y'.repeat(4 * 1024 * 1024)}\n`
  const growth = findGuaranteedHardLimitMetrics(
    balancedBase,
    grownByMegabytes,
    getUtf8ByteLength(balancedBase),
    getUtf8ByteLength(grownByMegabytes),
  )
  assert.ok(growth)
  assert.ok((growth.changedBytes ?? 0) > 3 * 1024 * 1024)
})

test('loadFileEntry parses patch responses through the injected patch parser', async () => {
  const entry = makeFileEntry()
  const metadata = makeMetadata(entry.path)
  const patch = [
    'diff --git a/src/example.ts b/src/example.ts',
    'index 1111111..2222222 100644',
    '--- a/src/example.ts',
    '+++ b/src/example.ts',
    '@@ -1 +1 @@',
    '-base',
    '+changed',
    '',
  ].join('\n')
  const patchCalls: Array<{ patch: string; name: string }> = []

  const load = await loadFileEntry(
    '/repo',
    entry,
    {
      automatic: false,
      parseDiff: () => {
        throw new Error('content parser must not run for patch responses')
      },
      parsePatch: async (patchText, name) => {
        patchCalls.push({ patch: patchText, name })
        return metadata
      },
    },
    async () => ({
      success: true,
      projectPath: '/repo',
      path: entry.path,
      mode: 'branch',
      baseBlobOid: entry.baseBlobOid,
      patch,
      baseContent: null,
      currentContent: null,
      isBinary: false,
    }),
  )

  assert.equal(load.kind, 'ready')
  if (load.kind === 'ready') {
    assert.equal(load.metadata, metadata)
  }
  assert.equal(patchCalls.length, 1)
  assert.equal(patchCalls[0].patch, patch)
  assert.equal(patchCalls[0].name, entry.path)
})

test('default patch parsing produces renderable metadata from a git patch', async () => {
  const entry = makeFileEntry()
  const patch = [
    'diff --git a/src/example.ts b/src/example.ts',
    'index 1111111..2222222 100644',
    '--- a/src/example.ts',
    '+++ b/src/example.ts',
    '@@ -1,2 +1,2 @@',
    '-base',
    '+changed',
    ' shared',
    '',
  ].join('\n')

  const load = await loadFileEntry(
    '/repo',
    entry,
    { automatic: false },
    async () => ({
      success: true,
      projectPath: '/repo',
      path: entry.path,
      mode: 'branch',
      baseBlobOid: entry.baseBlobOid,
      patch,
      baseContent: null,
      currentContent: null,
      isBinary: false,
    }),
  )

  assert.equal(load.kind, 'ready')
  if (load.kind === 'ready') {
    assert.equal(load.metadata.name, entry.path)
    assert.equal(load.metadata.hunks.length, 1)
  }
})
