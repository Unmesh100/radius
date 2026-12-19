import assert from 'node:assert/strict'
import test from 'node:test'

import {
  normalizeWorkspaceFileRelativePath,
  relativeWorkspaceFilePath,
  workspaceFileAbsolutePath,
} from '../../src/main/lib/files/workspace-file-paths.ts'

test('workspace file paths preserve leading/trailing whitespace and literal backslashes', () => {
  for (const path of [' leading.txt', 'trailing .ts', 'back\\slash.ts', 'nested/ spaced name ']) {
    assert.equal(normalizeWorkspaceFileRelativePath(path), path)
    assert.equal(workspaceFileAbsolutePath('/repo', path), `/repo/${path}`)
    assert.equal(relativeWorkspaceFilePath('/repo', `/repo/${path}`), path)
  }
  assert.equal(normalizeWorkspaceFileRelativePath('./src/app.ts'), 'src/app.ts')
  assert.equal(normalizeWorkspaceFileRelativePath('/src/app.ts'), 'src/app.ts')
  assert.equal(relativeWorkspaceFilePath('/repo', '/outside/file.ts'), null)
  assert.equal(workspaceFileAbsolutePath('/repo', ''), null)
})
