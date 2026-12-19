import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { prepareDevFileViewerLabFixtures } from '../../src/main/features/files/dev-file-viewer-lab.ts'
import { buildFileViewerLabTargets } from '../../src/renderer/internal-pages/file-viewer-lab/file-viewer-lab-targets.ts'
import { parseFileViewerPageUrl } from '../../src/shared/internal-pages/urls.ts'
import { parseRadiusCoreSurfaceUrl } from '../../src/shared/radius-core-surfaces/index.ts'

test('file viewer lab enumerates every supported producer representation', () => {
  const targets = buildFileViewerLabTargets({
    filePath: '/repo/notes/file with spaces.md',
    workspacePath: '/repo',
    line: 7,
    column: 2,
    missingPath: '/repo/missing-file.ts',
  })

  assert.deepEqual(targets.map((target) => target.id), [
    'chat-absolute-reference',
    'chat-file-url',
    'encoded-absolute-reference',
    'radius-alias',
    'extension-surface',
    'extension-local-reference',
    'without-workspace',
    'missing-file',
  ])
  for (const target of targets) {
    assert.ok(target.payload, `${target.id} should launch a parseable file-viewer URL`)
  }
  assert.deepEqual(targets.find((target) => target.id === 'chat-absolute-reference')?.payload, {
    filePath: '/repo/notes/file with spaces.md',
    line: 7,
    column: 2,
    workspacePath: '/repo',
  })
  assert.equal(
    targets.find((target) => target.id === 'without-workspace')?.payload?.workspacePath,
    null,
  )
})

test('developer fixture preparation creates preview, limit, directory, and missing-file cases', () => {
  const userDataPath = mkdtempSync(join(tmpdir(), 'radius-file-viewer-lab-'))
  try {
    const fixtures = prepareDevFileViewerLabFixtures(userDataPath)
    const parsedLabUrl = parseRadiusCoreSurfaceUrl(fixtures.url)

    assert.equal(parsedLabUrl?.surfaceName, 'file-viewer-lab')
    assert.equal(new URL(fixtures.url).searchParams.get('workspacePath'), fixtures.rootPath)
    assert.deepEqual(parseFileViewerPageUrl(
      `radius://files/?path=${encodeURIComponent(fixtures.filePath)}&workspacePath=${encodeURIComponent(fixtures.rootPath)}`,
    )?.filePath, fixtures.filePath)
    assert.equal(existsSync(fixtures.filePath), true)
    assert.equal(existsSync(join(fixtures.rootPath, 'src')), true)
    assert.equal(existsSync(join(fixtures.rootPath, 'media/pixel.png')), true)
    assert.equal(readFileSync(join(fixtures.rootPath, 'media/sample.pdf')).subarray(0, 8).toString(), '%PDF-1.4')
    assert.ok(statSync(join(fixtures.rootPath, 'data/large.txt')).size > 1024 * 1024)
    assert.equal(existsSync(fixtures.missingPath), false)
  } finally {
    rmSync(userDataPath, { recursive: true, force: true })
  }
})

test('developer menu wires the File Viewer Lab to a new Radius tab', () => {
  const menuSource = readFileSync(join(process.cwd(), 'src/main/lib/application-menu.ts'), 'utf8')
  const mainSource = readFileSync(join(process.cwd(), 'src/main/index.ts'), 'utf8')

  assert.match(menuSource, /label: t\('appMenu\.devMenu\.openFileViewerLab'\)/)
  assert.match(mainSource, /prepareDevFileViewerLabFixtures\(app\.getPath\('userData'\)\)/)
  assert.match(mainSource, /sendOpenUrlInTab\(window, \{ url: fixtures\.url \}\)/)
})
