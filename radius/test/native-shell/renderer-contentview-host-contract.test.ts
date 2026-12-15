import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'

function source(relativePath: string): string {
  return readFileSync(new URL(`../../${relativePath}`, import.meta.url), 'utf8')
}

test('browser panes delegate native ContentView lifetime to a stable window host', () => {
  const viewport = source('src/renderer/features/contentview/components/content-viewport.tsx')
  const hostService = source(
    'src/renderer/features/contentview/runtime/renderer-contentview-host-service.ts',
  )
  const fullscreenController = source(
    'src/renderer/features/contentview/runtime/renderer-content-fullscreen-controller.ts',
  )
  const browserCell = source('src/renderer/features/shell/components/browser-cell-content.tsx')

  assert.match(viewport, /hostId: string/)
  assert.match(viewport, /rendererContentViewHostService\.mount\(hostId, hostOwner, element/)
  assert.match(viewport, /rendererContentViewHostService\.bind\(/)
  assert.match(viewport, /rendererContentViewHostService\.focus\(/)
  assert.doesNotMatch(viewport, /\.bindWebContents\(/)
  assert.doesNotMatch(viewport, /\.unbindWebContents\(/)

  assert.match(browserCell, /hostId=\{`browser-cell:\$\{cell\.leaf\.id\}`\}/)
  assert.match(hostService, /currentBoundWebContentsId === identity\.webContentsId/)
  assert.match(hostService, /bind:cleanup-retain-for-rebind/)
  assert.match(hostService, /host\.mountGeneration !== mountGeneration/)
  assert.match(hostService, /boundWebContentsId\(element\) === expectedWebContentsId/)
  assert.match(hostService, /syncMountedViewportRects\(\): number/)
  assert.match(fullscreenController, /host\.onChange\(this\.handleChange\)/)
  assert.match(fullscreenController, /visibleWebContentsIds\(this\.source\)/)
  assert.doesNotMatch(viewport, /'enter-html-full-screen'/)
  assert.doesNotMatch(browserCell, /onHtmlFullscreenChange=/)
})

test('native split smoke derives readiness and pane identity without renderer chrome geometry', {
  skip: !existsSync(new URL('../../scripts/radius-omnibox-parity-virtual-display.mjs', import.meta.url))
    && 'Virtual-display parity harness script is monorepo-only',
}, () => {
  const harness = source('scripts/radius-omnibox-parity-virtual-display.mjs')
  const splitStart = harness.indexOf('async function runSplitToolbarSmoke')
  const splitEnd = harness.indexOf('async function runExtensionToolbarSmoke')

  assert.ok(splitStart >= 0)
  assert.ok(splitEnd > splitStart)

  const splitSmoke = harness.slice(splitStart, splitEnd)
  assert.match(harness, /getNativeBrowserShellViewportDiagnosticsForTest\(snapshot\.activeTabId\)/)
  assert.match(harness, /diagnostics\.hostViewportRectOverrideActive === true/)
  assert.match(splitSmoke, /legacyBrowserCellCount/)
  assert.match(splitSmoke, /assert\.equal\(focusedSplitDom\.legacyBrowserCellCount, 0\)/)
  assert.doesNotMatch(
    splitSmoke,
    /const cells = \[\.\.\.document\.querySelectorAll\('\[data-native-browser-cell\]'\)\]/,
  )
  assert.doesNotMatch(
    splitSmoke,
    /getAttribute\('data-native-address-bar-surface'\)/,
  )
})
