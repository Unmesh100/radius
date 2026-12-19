import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { stageAmikaRuntime } from '../../scripts/stage-amika-runtime.mjs'

test('Amika staging skips platforms without Amika builds and leaves an empty resource folder', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'radius-amika-win-'))
  try {
    const logs = []
    const staged = await stageAmikaRuntime({
      root,
      platform: 'win32',
      fetchImpl: () => { throw new Error('must not download on win32') },
      log: (line) => logs.push(line),
    })
    assert.equal(staged, false)
    const out = path.join(root, 'resources', 'amika')
    assert.ok(existsSync(out))
    assert.deepEqual(readdirSync(out), [])
    assert.match(logs.join('\n'), /skipped: no Amika builds for win32/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
