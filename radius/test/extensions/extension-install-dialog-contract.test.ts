import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'

const repoRoot = resolve(import.meta.dirname, '..', '..')
const installDialogSource = readFileSync(
  resolve(repoRoot, 'src/main/features/browser-extensions/install-dialog.ts'),
  'utf8',
)

test('extension install dialog uses the native overlay bridge with an Electron fallback', () => {
  assert.match(installDialogSource, /getNativeWorktreeDeleteDialogBridge/)
  assert.match(installDialogSource, /bridge\.isExtensionInstallAvailable\(\)/)
  assert.match(installDialogSource, /bridge\.showExtensionInstallDialog\(/)
  assert.match(installDialogSource, /showElectronFallbackDialog\(parent, request, appName\)/)
  assert.match(installDialogSource, /decision === 'show-failed'/)
  assert.match(installDialogSource, /return \{ install: decision === 'accept' \}/)
})

test('extension install dialog does not use a transparent HTML window fallback', () => {
  assert.doesNotMatch(installDialogSource, /const DIALOG_DOCUMENT_URL = 'about:blank'/)
  assert.doesNotMatch(installDialogSource, /writeDialogDocumentScript/)
  assert.doesNotMatch(installDialogSource, /executeJavaScript\(/)
  assert.doesNotMatch(installDialogSource, /loadURL\(DIALOG_DOCUMENT_URL\)/)
  assert.doesNotMatch(installDialogSource, /did-navigate-in-page/)
  assert.doesNotMatch(installDialogSource, /data:text\/html/)
})

test('optional extension permission prompts attach to the window presenting the Space', () => {
  const main = readFileSync(resolve(repoRoot, 'src/main/index.ts'), 'utf8')
  const prompt = main.slice(
    main.indexOf('async function confirmExtensionPermissionRequest('),
    main.indexOf('function registerExtensionPermissionRequestHandlers('),
  )
  assert.match(prompt, /dialog\.showMessageBox\(\s*sourceWindow \? profileSpaceHost\(sourceWindow\) : undefined,/)
})
