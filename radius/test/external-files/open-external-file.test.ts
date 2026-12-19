import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'

import {
  externalFilePathToTabUrl,
  externalFileUrlToPath,
  extractExternalFilePathsFromArgv,
  isOpenableExternalFilePath,
} from '../../src/main/features/external-files/open-external-file.ts'

function createTempFile(name: string, content = 'hello'): string {
  const dir = mkdtempSync(join(tmpdir(), 'radius-external-file-'))
  const filePath = join(dir, name)
  writeFileSync(filePath, content)
  return filePath
}

function createTempPdf(): string {
  return createTempFile('sample.pdf', '%PDF-1.4\n')
}

test('isOpenableExternalFilePath accepts existing pdf paths', () => {
  const pdfPath = createTempPdf()
  assert.equal(isOpenableExternalFilePath(pdfPath), true)
})

test('isOpenableExternalFilePath accepts existing non-pdf files', () => {
  const textPath = createTempFile('notes.txt')
  assert.equal(isOpenableExternalFilePath(textPath), true)
})

test('isOpenableExternalFilePath rejects directories and missing paths', () => {
  const dir = mkdtempSync(join(tmpdir(), 'radius-external-file-'))
  const nestedDir = join(dir, 'folder')
  mkdirSync(nestedDir)
  assert.equal(isOpenableExternalFilePath(nestedDir), false)
  assert.equal(isOpenableExternalFilePath(join(dir, 'missing.txt')), false)
})

test('externalFilePathToTabUrl converts pdf paths to file urls', () => {
  const pdfPath = createTempPdf()
  const url = externalFilePathToTabUrl(pdfPath)
  assert.ok(url)
  assert.match(url, /^file:\/\//)
  assert.match(url, /sample\.pdf$/)
})

test('externalFilePathToTabUrl converts non-pdf paths to file urls', () => {
  const textPath = createTempFile('notes.txt')
  assert.equal(externalFilePathToTabUrl(textPath), pathToFileURL(textPath).href)
})

test('externalFileUrlToPath accepts file urls only', () => {
  const textPath = createTempFile('notes.txt')
  assert.equal(externalFileUrlToPath(pathToFileURL(textPath).href), textPath)
  assert.equal(externalFileUrlToPath('https://example.com/file.txt'), null)
})

test('extractExternalFilePathsFromArgv skips macOS argv file opens', () => {
  const pdfPath = createTempPdf()
  const originalPlatform = process.platform
  Object.defineProperty(process, 'platform', { value: 'darwin' })
  try {
    assert.deepEqual(extractExternalFilePathsFromArgv([pdfPath]), [])
  } finally {
    Object.defineProperty(process, 'platform', { value: originalPlatform })
  }
})

test('extractExternalFilePathsFromArgv keeps openable pdf paths on other platforms', () => {
  const pdfPath = createTempPdf()
  const originalPlatform = process.platform
  Object.defineProperty(process, 'platform', { value: 'win32' })
  try {
    assert.deepEqual(extractExternalFilePathsFromArgv(['--flag', pdfPath]), [pdfPath])
  } finally {
    Object.defineProperty(process, 'platform', { value: originalPlatform })
  }
})

test('extractExternalFilePathsFromArgv skips the Electron executable', () => {
  const pdfPath = createTempPdf()
  const originalPlatform = process.platform
  Object.defineProperty(process, 'platform', { value: 'win32' })
  try {
    assert.deepEqual(extractExternalFilePathsFromArgv([process.execPath, pdfPath]), [pdfPath])
  } finally {
    Object.defineProperty(process, 'platform', { value: originalPlatform })
  }
})

test('extractExternalFilePathsFromArgv keeps file urls on other platforms', () => {
  const textPath = createTempFile('notes.txt')
  const originalPlatform = process.platform
  Object.defineProperty(process, 'platform', { value: 'win32' })
  try {
    assert.deepEqual(extractExternalFilePathsFromArgv([pathToFileURL(textPath).href]), [textPath])
  } finally {
    Object.defineProperty(process, 'platform', { value: originalPlatform })
  }
})
