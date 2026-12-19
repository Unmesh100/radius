import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'

const repoRoot = resolve(import.meta.dirname, '..', '..')

function source(path: string): string {
  return readFileSync(resolve(repoRoot, path), 'utf8')
}

const preloadSource = source('src/preload/lib/browser-shell.ts')
const pageWorldSource = source('src/preload/lib/native-browser-current-window.ts')

test('browserShell.nativeBrowser current-window tabs route through window.webContents', () => {
  assert.doesNotMatch(preloadSource, /NATIVE_BROWSER_TABS_/)
  assert.match(preloadSource, /contextBridge\.executeInMainWorld/)
  assert.match(preloadSource, /func: runNativeBrowserCurrentWindowOperation,/)
  assert.match(pageWorldSource, /nativeBrowser current-window tabs require page-world window\.webContents/)
  assert.match(pageWorldSource, /const namespace = root\.webContents/)
  assert.match(preloadSource, /getTabsSnapshot: async \(\) => \{\s*return await invokeNativeBrowserCurrentWindow\('getTabsSnapshot'\)/)
  assert.match(preloadSource, /onTabsChanged:[\s\S]*invokeNativeBrowserCurrentWindow\('subscribeTabsChanged', undefined, callback\)/)
  assert.match(pageWorldSource, /case 'setActive':[\s\S]*setHighlighted\(handleForBrowserTabId\(tabId\), true\)/)
  assert.match(pageWorldSource, /case 'setPinned':[\s\S]*namespace\.setTabPinned/)
  assert.match(pageWorldSource, /case 'move':[\s\S]*namespace\.moveTabs/)
  assert.match(pageWorldSource, /case 'close':[\s\S]*namespace\.closeTabs/)
  assert.match(pageWorldSource, /case 'duplicate':[\s\S]*namespace\.duplicateTab/)
  assert.match(pageWorldSource, /case 'groupTabs':[\s\S]*namespace\.groupTabs/)
  assert.match(pageWorldSource, /case 'ungroupTabs':[\s\S]*namespace\.ungroupTabs/)
  assert.match(pageWorldSource, /case 'updateGroup':[\s\S]*namespace\.updateTabGroup/)
  assert.match(pageWorldSource, /case 'moveGroup':[\s\S]*namespace\.moveTabGroup/)
})

test('browserShell.nativeBrowser keeps non-current-window storage paths on IPC', () => {
  assert.match(preloadSource, /getSession:[\s\S]*NATIVE_BROWSER_SESSION_GET_CHANNEL/)
  assert.match(preloadSource, /getSavedGroups:[\s\S]*NATIVE_BROWSER_SAVED_GROUPS_GET_CHANNEL/)
  assert.match(preloadSource, /getCredentialSuggestions:[\s\S]*NATIVE_BROWSER_CREDENTIALS_GET_SUGGESTIONS_CHANNEL/)
})
