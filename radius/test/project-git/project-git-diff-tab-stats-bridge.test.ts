import assert from 'node:assert/strict'
import test from 'node:test'

import {
  projectGitDiffStatsMessageMatchesTarget,
  toProjectGitDiffStatsChangedMessage,
} from '../../src/renderer/features/tabs/runtime/renderer-project-git-diff-tab-stats-service.ts'
import { buildRadiusCoreProjectGitDiffPageUrl, parseProjectGitDiffPageUrl } from '../../src/shared/internal-pages/urls.ts'

test('project git diff tab stats messages must match the active diff tab URL', () => {
  const url = buildRadiusCoreProjectGitDiffPageUrl({
    projectPath: '/Users/alice/work/inspector',
    projectLabel: 'Inspector',
    mode: 'branch',
    baseBranch: 'main',
  })
  const message = toProjectGitDiffStatsChangedMessage({
    projectPath: '/Users/alice/work/inspector',
    mode: 'branch',
    baseBranch: 'main',
    additions: 12,
    deletions: 3,
  })

  const target = parseProjectGitDiffPageUrl(url, { includeTurnFiles: false })
  assert.ok(target)
  assert.ok(message)
  assert.equal(projectGitDiffStatsMessageMatchesTarget(target, message), true)
  assert.equal(projectGitDiffStatsMessageMatchesTarget(target, {
    ...message,
    projectPath: '/Users/alice/work/other',
  }), false)
  assert.equal(projectGitDiffStatsMessageMatchesTarget(target, {
    ...message,
    mode: 'staged',
  }), false)
  assert.equal(projectGitDiffStatsMessageMatchesTarget(target, {
    ...message,
    baseBranch: 'release',
  }), false)
})

test('project git diff tab stats validation accepts discovered default branch for implicit branch URLs', () => {
  const url = buildRadiusCoreProjectGitDiffPageUrl({
    projectPath: '/Users/alice/work/inspector',
    projectLabel: 'Inspector',
  })
  const message = toProjectGitDiffStatsChangedMessage({
    projectPath: '/Users/alice/work/inspector',
    mode: 'branch',
    baseBranch: 'main',
    additions: 4,
    deletions: 1,
  })

  const target = parseProjectGitDiffPageUrl(url, { includeTurnFiles: false })
  assert.ok(target)
  assert.ok(message)
  assert.equal(projectGitDiffStatsMessageMatchesTarget(target, message), true)
})

test('project git turn diff tab stats messages are scoped by turn id', () => {
  const url = buildRadiusCoreProjectGitDiffPageUrl({
    projectPath: '/Users/alice/work/inspector',
    projectLabel: 'Inspector',
    turnId: 'turn-1',
    turnFiles: [{ path: 'src/index.ts', additions: 2, deletions: 0 }],
  })
  const message = toProjectGitDiffStatsChangedMessage({
    projectPath: '/Users/alice/work/inspector',
    mode: 'branch',
    turnId: 'turn-1',
    additions: 2,
    deletions: 0,
  })

  const target = parseProjectGitDiffPageUrl(url, { includeTurnFiles: false })
  assert.ok(target)
  assert.equal(target.turnFiles, undefined)
  assert.equal(parseProjectGitDiffPageUrl(url)?.turnFiles?.length, 1)
  assert.ok(message)
  assert.equal(projectGitDiffStatsMessageMatchesTarget(target, message), true)
  assert.equal(projectGitDiffStatsMessageMatchesTarget(target, {
    ...message,
    turnId: 'turn-2',
  }), false)
})
