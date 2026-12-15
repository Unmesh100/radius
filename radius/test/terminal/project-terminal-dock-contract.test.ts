import { readChatPageSource } from '../helpers/chat-page-source.ts'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { electronSourceTest } from '../helpers/electron-source.ts'

const dockPath = join(
  import.meta.dirname,
  '../../src/renderer/features/terminal/project-terminal-dock.tsx',
)
const viewsPath = join(
  import.meta.dirname,
  '../../src/renderer/features/terminal/use-terminal-views.ts',
)
const terminalFocusIntentPath = join(
  import.meta.dirname,
  '../../src/renderer/features/terminal/use-terminal-focus-intent.ts',
)
const terminalConstantsPath = join(
  import.meta.dirname,
  '../../src/renderer/features/terminal/terminal-constants.ts',
)
const tabsHeaderPath = join(
  import.meta.dirname,
  '../../src/renderer/features/terminal/terminal-tabs-header.tsx',
)
const tabItemPath = join(
  import.meta.dirname,
  '../../src/renderer/features/terminal/terminal-tab-item.tsx',
)
const viewportPath = join(
  import.meta.dirname,
  '../../src/renderer/features/terminal/terminal-viewport.tsx',
)
const terminalExtensionPagePath = join(
  import.meta.dirname,
  '../../src/renderer/internal-pages/terminal/main.tsx',
)
const reorderHookPath = join(
  import.meta.dirname,
  '../../src/renderer/features/terminal/use-terminal-tab-reorder.ts',
)
const resizeHookPath = join(
  import.meta.dirname,
  '../../src/renderer/features/terminal/use-terminal-resize-height.ts',
)
const terminalCssPath = join(
  import.meta.dirname,
  '../../src/renderer/features/terminal/project-terminal-dock.css',
)
const terminalDockStorePath = join(
  import.meta.dirname,
  '../../src/renderer/features/terminal/terminal-dock-store.ts',
)
const terminalSessionKeysPath = join(
  import.meta.dirname,
  '../../src/renderer/features/terminal/terminal-session-keys.ts',
)
const browserShellCssPath = join(
  import.meta.dirname,
  '../../src/renderer/shared/styles/browser-shell.css',
)
const chatSurfacePath = join(
  import.meta.dirname,
  '../../src/renderer/features/chat/components/chat-surface.tsx',
)
const chatProjectTerminalDockPath = join(
  import.meta.dirname,
  '../../src/renderer/features/chat/hooks/use-chat-project-terminal-dock.ts',
)
const browserCellContentPath = join(
  import.meta.dirname,
  '../../src/renderer/features/shell/components/browser-cell-content.tsx',
)
const contentViewportPath = join(
  import.meta.dirname,
  '../../src/renderer/features/contentview/components/content-viewport.tsx',
)
const contentViewHostServicePath = join(
  import.meta.dirname,
  '../../src/renderer/features/contentview/runtime/renderer-contentview-host-service.ts',
)
const newtabCommandServicePath = join(
  import.meta.dirname,
  '../../src/renderer/features/tabs/runtime/renderer-newtab-command-service.ts',
)
const contentViewRuntimePath = join(
  import.meta.dirname,
  '../../src/renderer/features/tabs/hooks/use-contentview-runtime.ts',
)
const terminalShortcutServicePath = join(
  import.meta.dirname,
  '../../src/renderer/features/tabs/runtime/renderer-terminal-shortcut-service.ts',
)
const tabSplitServicePath = join(
  import.meta.dirname,
  '../../src/renderer/features/tabs/runtime/renderer-tab-split-service.ts',
)
const newtabCommandHandlersPath = join(
  import.meta.dirname,
  '../../src/renderer/features/tabs/internal-pages/newtab-command-handlers.ts',
)
const tabsBarPath = join(
  import.meta.dirname,
  '../../src/renderer/features/tabs/components/tabs-bar.tsx',
)
const tabTerminalCommandIndicatorPath = join(
  import.meta.dirname,
  '../../src/renderer/features/tabs/components/tab-terminal-command-indicator.tsx',
)
const terminalTabCommandStorePath = join(
  import.meta.dirname,
  '../../src/renderer/features/terminal/terminal-tab-command-store.ts',
)
const terminalTabDisplayStorePath = join(
  import.meta.dirname,
  '../../src/renderer/features/terminal/terminal-tab-display-store.ts',
)
const terminalDisplayTrackerPath = join(
  import.meta.dirname,
  '../../src/renderer/features/terminal/terminal-display-tracker.ts',
)
const terminalTabDisplayTitlePath = join(
  import.meta.dirname,
  '../../src/renderer/features/tabs/lib/terminal-tab-display-title.ts',
)
const chatTabDisplayMetadataHookPath = join(
  import.meta.dirname,
  '../../src/renderer/features/tabs/runtime/renderer-tab-display-metadata-service.ts',
)
const tabsSidebarPrimitivesPath = join(
  import.meta.dirname,
  '../../src/renderer/features/tabs/components/tabs-sidebar-primitives.tsx',
)
const tabsSidebarUngroupedRowPath = join(
  import.meta.dirname,
  '../../src/renderer/features/tabs/components/tabs-sidebar-ungrouped-tab-row.tsx',
)
const tabsSidebarGroupRowPath = join(
  import.meta.dirname,
  '../../src/renderer/features/tabs/components/tabs-sidebar-group-tab-row.tsx',
)
const tabsSidebarSplitSegmentsPath = join(
  import.meta.dirname,
  '../../src/renderer/features/tabs/components/tabs-sidebar-split-segments.tsx',
)
const tabsSidebarDragGhostPath = join(
  import.meta.dirname,
  '../../src/renderer/features/tabs/components/tabs-sidebar-drag-ghost.tsx',
)
const newtabPagePath = join(
  import.meta.dirname,
  '../../src/renderer/internal-pages/newtab/NewTab.tsx',
)
const chatContractPath = join(
  import.meta.dirname,
  '../../src/shared/internal-pages/contracts/chat.ts',
)
const terminalContentViewFocusPath = join(
  import.meta.dirname,
  '../../src/renderer/features/tabs/lib/terminal-contentview-focus.ts',
)
const capabilitiesPath = join(
  import.meta.dirname,
  '../../src/shared/radius-core-surfaces/capabilities.json',
)
const viewRetentionPath = join(
  import.meta.dirname,
  '../../src/renderer/features/terminal/terminal-view-retention.ts',
)
const electronBrowserClientPath = join(
  process.env.INSPECTOR_ELECTRON_SRC_ROOT
    ?? join(import.meta.dirname, '../../../electron-dev/src'),
  'electron/shell/browser/electron_browser_client.cc',
)

test('project terminal dock remains a fullscreen chat bottom dock', async () => {
  const source = await readFile(dockPath, 'utf8')

  assert.match(
    source,
    /absolute inset-x-0 bottom-0/,
    'terminal dock should span the chat page width instead of using a capped floating card',
  )
  assert.doesNotMatch(
    source,
    /mx-auto w-full max-w-|w-full max-w-/,
    'terminal dock should not cap itself narrower than the fullscreen chat page',
  )
  assert.doesNotMatch(
    source,
    /shadow-\[/,
    'terminal dock should not cast a dark gutter under the terminal surface',
  )
  assert.match(
    source,
    /isOpen \? 'pointer-events-auto' : 'pointer-events-none'/,
    'closed terminal dock should not block the chat input or composer controls',
  )
  assert.match(
    source,
    /if \(!isOpen\) return null/,
    'closed terminal dock should unmount so it cannot intercept composer hit testing',
  )
})

test('embedded terminal focus consumes explicit intent without readiness retries', async () => {
  const [
    dockSource,
    viewsSource,
    focusIntentSource,
    newtabSource,
    internalChatSource,
    chatSurfaceSource,
    chatDockHookSource,
  ] = await Promise.all([
    readFile(dockPath, 'utf8'),
    readFile(viewsPath, 'utf8'),
    readFile(terminalFocusIntentPath, 'utf8'),
    readFile(newtabPagePath, 'utf8'),
    readChatPageSource('use-chat-focus.ts', 'use-chat-page-bridge.ts', 'main.tsx', 'use-chat-composer.tsx'),
    readFile(chatSurfacePath, 'utf8'),
    readFile(chatProjectTerminalDockPath, 'utf8'),
  ])

  assert.match(
    focusIntentSource,
    /useLayoutEffect[\s\S]*ready[\s\S]*consumedRequestIdRef\.current === focusRequestId[\s\S]*if \(focus\(\)\)[\s\S]*consumedRequestIdRef\.current = focusRequestId/,
    'terminal focus should be consumed once from an explicit request after the xterm host is ready',
  )
  assert.match(
    dockSource,
    /useConsumeTerminalFocusIntent\(\{[\s\S]*focusRequestId,[\s\S]*ready: isOpen/,
    'the shared dock should consume the caller focus request after its open render attaches xterm',
  )
  assert.match(
    newtabSource,
    /onFocus=\{cancelTerminalFocus\}[\s\S]*focusRequestId=\{terminalFocusRequestId\}/,
    'the newtab composer should cancel a lazy terminal request before the dock can reclaim focus',
  )
  assert.match(internalChatSource, /focusRequestId=\{terminalFocusRequestId\}/)
  assert.match(
    internalChatSource,
    /onFocus: cancelTerminalFocus/,
    'the internal chat composer should cancel a lazy terminal request before the dock can reclaim focus',
  )
  assert.match(chatSurfaceSource, /editor=\{controller\.editor\}/)
  assert.doesNotMatch(
    `${newtabSource}\n${internalChatSource}\n${chatDockHookSource}`,
    /const focus = \(\) =>[\s\S]{0,180}setTimeout\(focus, (?:0|80)\)/,
    'chat and newtab surfaces should not use delayed terminal focus retry ladders',
  )
  assert.doesNotMatch(
    viewsSource,
    /\.then\(\(response\) => \{[\s\S]{0,1800}focusTerminalInstance\(instanceId\)/,
    'PTY startup completion must not turn terminal readiness into new focus intent',
  )
  assert.doesNotMatch(
    viewsSource,
    /setTimeout\(\(\) => \{[\s\S]{0,180}focusTerminalInstance\(activeInstanceId\)/,
    'the delayed dock resize pass must remain focus-neutral',
  )
})

test('project terminal routes raw PTY data through Ghostty without xterm imports', async () => {
  const dockSource = await readFile(dockPath, 'utf8')
  const viewsSource = await readFile(viewsPath, 'utf8')
  const retentionSource = await readFile(viewRetentionPath, 'utf8')
  const viewportSource = await readFile(viewportPath, 'utf8')
  const constantsSource = await readFile(terminalConstantsPath, 'utf8')

  assert.doesNotMatch(`${dockSource}\n${retentionSource}\n${viewsSource}`, /@xterm\//)
  assert.match(retentionSource, /from '@inspector\/ghostty-terminal'/)
  assert.match(retentionSource, /terminal\.onData/)
  assert.match(retentionSource, /terminal\.attachCustomKeyEventHandler/)
  assert.match(
    retentionSource,
    /event\.metaKey[\s\S]*event\.key !== 'Backspace'[\s\S]*writeToRetainedTerminalSession\(view, '\\u0015'\)/,
    'terminal should preserve the native command-delete clear-line shortcut',
  )
  assert.match(viewsSource, /window\.browserShell\.terminal\.onData\(response\.snapshot\.id/)
  assert.match(
    viewsSource,
    /if \(view\.hasStarted\) view\.terminal\.reset\(\)[\s\S]*window\.browserShell\.terminal\s*\.start\(\{[\s\S]*if \(response\.replayData\) \{\s*currentView\.terminal\.write\(response\.replayData\)/,
    'starting a fresh session should clear a previously used terminal before start, then replay the PTY buffer',
  )
  assert.doesNotMatch(
    `${dockSource}\n${viewportSource}`,
    /<input[\s>]/,
    'terminal should not use a separate React input under the output',
  )
  assert.doesNotMatch(
    `${dockSource}\n${viewsSource}\n${retentionSource}\n${viewportSource}`,
    /cleanTerminalText|ANSI_PATTERN|outputEntries/,
    'terminal should not strip or re-render ANSI output as React text',
  )
  assert.match(constantsSource, /TERMINAL_BOTTOM_GUTTER_ROWS = 1/)
  assert.match(
    viewsSource,
    /fitAddon\.proposeDimensions\(\)[\s\S]*proposedSize\.rows - TERMINAL_BOTTOM_GUTTER_ROWS/,
    'terminal fit should reserve a bottom row so the active prompt is never clipped',
  )
  assert.doesNotMatch(
    `${viewsSource}\n${retentionSource}`,
    /fitAddon\.fit\(\)/,
    'terminal should not fit to every possible row because that can clip the prompt at the dock edge',
  )
})

test('project terminal owns file drops before xterm child handlers can consume them', async () => {
  const viewportSource = await readFile(viewportPath, 'utf8')

  assert.match(viewportSource, /onDragEnterCapture=\{handleDragEnterOrOver\}/)
  assert.match(viewportSource, /onDragOverCapture=\{handleDragEnterOrOver\}/)
  assert.match(viewportSource, /onDragLeaveCapture=\{handleDragLeave\}/)
  assert.match(viewportSource, /onDropCapture=\{handleDrop\}/)
  assert.doesNotMatch(
    viewportSource,
    /\bon(?:DragEnter|DragOver|DragLeave|Drop)=/,
    'terminal file drops must not depend on bubbling through xterm internals',
  )
})

electronSourceTest('native file paths are exposed only to first-party Radius drop targets', async () => {
  const source = await readFile(electronBrowserClientPath, 'utf8')

  assert.match(source, /url\.SchemeIs\("radius"\)/)
  for (const surface of ['chat', 'newtab', 'terminal', 'diffs', 'files']) {
    assert.match(source, new RegExp(`host == "${surface}"`))
  }
  assert.match(
    source,
    /custom_data\[u"application\/x-radius-native-file-paths"\]/,
    'the browser process must carry authoritative native paths through the trusted Radius-only drag payload',
  )
})

test('project terminal follows the resolved dark appearance', async () => {
  const dockSource = await readFile(dockPath, 'utf8')
  const headerSource = await readFile(tabsHeaderPath, 'utf8')
  const tabItemSource = await readFile(tabItemPath, 'utf8')
  const extensionPageSource = await readFile(terminalExtensionPagePath, 'utf8')
  const viewportSource = await readFile(viewportPath, 'utf8')
  const viewsSource = await readFile(viewsPath, 'utf8')
  const retentionSource = await readFile(viewRetentionPath, 'utf8')

  const themeSource = await readFile(join(import.meta.dirname, '../../src/renderer/features/terminal/terminal-theme.ts'), 'utf8')
  assert.match(retentionSource, /subscribeTerminalTheme\(view\.terminal, view\.host\)/)
  assert.match(themeSource, /terminal\.options\.theme = theme/)
  assert.match(themeSource, /attributeFilter: \['class', 'style', 'data-theme', 'data-private-browsing'\]/)
  assert.match(viewsSource, /view\.disposeTheme\?\.\(\)/)
  assert.match(dockSource, /terminal-surface/)
  assert.match(headerSource, /terminal-toolbar/)
  assert.match(tabItemSource, /project-terminal-tab/)
  assert.match(extensionPageSource, /terminal-surface terminal-page/)
  assert.doesNotMatch(
    extensionPageSource,
    /TerminalTabsHeader|useTerminalTabReorder/,
    'browser terminal pages should use the browser tab chrome, not an inner tab strip',
  )
  assert.match(dockSource, /<TerminalTabsHeader/,
    'embedded project docks retain their own terminal tabs')
  assert.match(extensionPageSource, /<TerminalViewport[\s\S]*tabs=\{tabs\}/)
  assert.match(
    extensionPageSource,
    /useContentViewPage\(CHAT_PAGE,[\s\S]*'terminal:new-tab': \(\) => \{[\s\S]*handleNewTerminal\(\)[\s\S]*'terminal:close-tab': \(\) => \{[\s\S]*closeActiveTerminalTab\(\)/,
    'fullscreen terminal page should handle terminal shortcut messages sent by the browser shell',
  )
  assert.match(
    extensionPageSource,
    /onClose: \(\) => closeBrowserTabRef\.current\(\)[\s\S]*post\('terminal:close-browser-tab', \{\}\)/,
    'closing the last fullscreen terminal tab should ask the browser shell to close the owning tab',
  )
  assert.doesNotMatch(
    extensionPageSource,
    /postMessage\('newtab:open-url'|postMessage\('newtab:open-url-in-split'|Tooltip title="Fullscreen"|Tooltip title="Open in split tab"|SplitTabIcon|Maximize2/,
    'fullscreen terminal page should not offer fullscreen or split actions inside itself',
  )
  assert.match(extensionPageSource, /postMessage\('terminal:focus-changed', \{ focused \}\)/)
  assert.match(viewportSource, /terminal-viewport/)
  assert.doesNotMatch(viewportSource, /xterm-screen|xterm-viewport/)
})

test('fullscreen terminal shortcuts route through the active terminal tab', async () => {
  const runtimeSource = await readFile(contentViewRuntimePath, 'utf8')
  const newtabCommandServiceSource = await readFile(newtabCommandServicePath, 'utf8')
  const terminalShortcutServiceSource = await readFile(terminalShortcutServicePath, 'utf8')
  const terminalPageSource = await readFile(terminalExtensionPagePath, 'utf8')
  const browserCellContentSource = await readFile(browserCellContentPath, 'utf8')
  const contentViewportSource = await readFile(contentViewportPath, 'utf8')
  const contentViewHostServiceSource = await readFile(contentViewHostServicePath, 'utf8')
  const terminalFocusSource = await readFile(terminalContentViewFocusPath, 'utf8')
  const capabilitiesSource = await readFile(capabilitiesPath, 'utf8')
  const commandHandlersSource = await readFile(newtabCommandHandlersPath, 'utf8')
  const contractSource = await readFile(chatContractPath, 'utf8')

  assert.match(
    contractSource,
    /'terminal:close-browser-tab': channel<Record<string, never>>\(\)/,
    'terminal pages need an allowlisted page-to-host close request channel',
  )
  assert.match(
    contractSource,
    /'terminal:focus': channel<Record<string, never>>\(\)/,
    'terminal pages need an allowlisted host-to-page focus channel',
  )
  assert.match(
    capabilitiesSource,
    /"terminalHost": \[[\s\S]*"terminal:focus"[\s\S]*"terminal:new-tab"[\s\S]*"terminal:close-tab"/,
    'radius-core terminal surfaces should allow the host focus channel alongside terminal tab shortcuts',
  )
  assert.match(
    terminalPageSource,
    /'terminal:focus': \(\) => \{[\s\S]*handleFocusTerminal\(\)/,
    'fullscreen terminal pages should focus xterm when the host focuses the contentview',
  )
  assert.match(
    commandHandlersSource,
    /'terminal:close-browser-tab'[\s\S]*handleCloseBrowserTab[\s\S]*onCloseBrowserTab\(\{ browserTabId: activeWebContents\.id \}\)/,
    'internal-page command handlers should route terminal close-browser-tab requests to the active contentview id',
  )
  assert.match(
    runtimeSource,
    /React\.useLayoutEffect\(\(\) => \{\s*rendererTabContentRuntimeService\.update\(tabContentRuntimeOwner, \{\s*newtabCommands: \{[\s\S]*?onCloseBrowserTab: \(tabId\) => \{\s*void closeTab\(tabId\)/,
    'runtime should rebind the current closeTab into the newtab command service on every layout pass',
  )
  assert.match(
    newtabCommandServiceSource,
    /bind\(owner: object, binding: RendererNewtabCommandBinding\): void \{\s*if \(this\.owner === owner && this\.binding\?\.manager === binding\.manager\) \{\s*this\.binding = binding/,
    'rebinding the same runtime owner should replace the stored callbacks instead of keeping the first closeTab',
  )
  assert.match(
    newtabCommandServiceSource,
    /onCloseBrowserTab: \(\{ browserTabId \}\) => \{\s*this\.currentBinding\(owner, generation\)\?\.onCloseBrowserTab\(browserTabId\)/,
    'terminal close-browser-tab requests should read the current binding at call time without capturing a stale closeTab callback',
  )
  assert.match(
    terminalShortcutServiceSource,
    /const activeIsTerminalPage = parseTerminalPopoutPageUrl\(webContents\.url\) !== null[\s\S]*if \(activeIsTerminalPage \|\| this\.focusedTabId !== webContents\.id\) return false/,
    'full terminal pages are browser tabs: Cmd+W/Cmd+T go through the native browser model, and only focused embedded docks get terminal-tab shortcuts',
  )
  assert.match(
    terminalFocusSource,
    /focusNativeContentView[\s\S]*target\.focus\(\)[\s\S]*target\.focusGuest\(\)/,
    'terminal focus should use the fork native contentview focus API with the old focusGuest surface only as compatibility fallback',
  )
  assert.match(
    terminalFocusSource,
    /focusTerminalContentViewWhenReady[\s\S]*await target\.whenReady\?\.\(\)[\s\S]*focusTerminalContentView\(target, targetUrl, options\)/,
    'terminal focus should wait for the fork contentview readiness primitive instead of using timers',
  )
  assert.match(
    terminalFocusSource,
    /sendToInternalPage\('terminal:focus'[\s\S]*internalPages\.postMessage\('terminal:focus'[\s\S]*internalPages\.send\('terminal:focus'/,
    'terminal focus should still notify the internal terminal page after native focus is handed off',
  )
  assert.match(
    browserCellContentSource,
    /onBoundReady=\{\(element\) => \{[\s\S]*focusBoundTerminalContentView\(element\)/,
    'terminal contentviews should focus from the deterministic post-bind readiness callback',
  )
  assert.match(
    contentViewHostServiceSource,
    /contentViewport\.bindWebContents\.diagnosticAck[\s\S]*binding\.onBoundReady\?\.\(element, webContents\)/,
    'the window host service should publish readiness only after native bind acknowledgement',
  )
  assert.match(contentViewportSource, /onBoundReadyRef\.current\?\.\(view, boundWebContents\)/)
  assert.doesNotMatch(
    browserCellContentSource,
    /TERMINAL_CONTENTVIEW_FOCUS_RETRY_DELAYS_MS|scheduleTerminalContentViewFocus|window\.addEventListener\('focus', handleWindowFocus\)|document\.addEventListener\('visibilitychange', handleVisibilityChange\)/,
    'terminal contentview focus should not depend on a timer or window-focus retry ladder',
  )
  assert.doesNotMatch(
    browserCellContentSource,
    /bindRef\.current\(null\)/,
    'URL updates should not clear the active contentview registry binding before the contentview rebinds',
  )
  assert.match(
    runtimeSource,
    /focusTerminalContentView\([\s\S]*asTerminalFocusTarget\(browserHandle\)[\s\S]*expectedWebContentsId: tabId[\s\S]*\) \|\| focusNativeContentView\(browserHandle\) \|\| focusTerminalContentView\([\s\S]*asTerminalFocusTarget\(focusedContentView\)[\s\S]*focusContentViewGuest\(focusedContentView\)/,
    'split terminal cells should receive the same host-to-page focus handoff',
  )
})

test('project terminal restarts attached-project sessions without a component reset race', async () => {
  const dockSource = await readFile(dockPath, 'utf8')
  const viewsSource = await readFile(viewsPath, 'utf8')

  assert.doesNotMatch(
    dockSource,
    /resetTerminalViews|resetTerminalTabs/,
    'terminal views should not be reset by a later ProjectTerminalDock effect after the xterm hook starts a new PTY',
  )
  assert.match(
    dockSource,
    /buildTerminalDockTabsKey\(\{ scopeId, conversationId, projectPath \}\)/,
    'project or conversation changes should re-key the persisted tab list instead of resetting component state',
  )
  assert.match(
    viewsSource,
    /view\.offData\?\.\(\)[\s\S]*view\.offState\?\.\(\)[\s\S]*view\.startedSessionKey = null[\s\S]*applyRetainedViewSnapshot\(view, null\)[\s\S]*view\.terminal\.reset\(\)[\s\S]*window\.browserShell\.terminal\s*\.\s*start/,
    'the xterm hook should clear stale terminal state before starting the replacement project session',
  )
})

test('project terminal setup sessions receive their owning Radius tab and group ids', async () => {
  const dockSource = await readFile(dockPath, 'utf8')

  assert.match(dockSource, /automationGroupId\?: string \| null/)
  assert.match(
    dockSource,
    /automationContext: browserTabId !== undefined \|\| automationGroupId[\s\S]*groupId: automationGroupId[\s\S]*tabId: `tab_\$\{browserTabId\}`/,
  )
})

test('project terminal tabs own isolated xterm views', async () => {
  const viewsSource = await readFile(viewsPath, 'utf8')
  const retentionSource = await readFile(viewRetentionPath, 'utf8')
  const viewportSource = await readFile(viewportPath, 'utf8')

  assert.match(
    retentionSource,
    /interface RetainedTerminalView[\s\S]*terminal: Terminal[\s\S]*fitAddon: FitAddon/,
    'each terminal tab should own its xterm and fit addon',
  )
  assert.match(
    retentionSource,
    /retainedViews = new Map<string, RetainedTerminalView>/,
    'terminal views should be retained per session and surface, outside the React tree',
  )
  assert.match(
    viewportSource,
    /key=\{tab\.instanceId\}[\s\S]*ref=\{getTerminalContainerRef\(tab\.instanceId\)\}/,
    'each rendered terminal tab should bind its own xterm container',
  )
  assert.match(
    viewportSource,
    /tab\.instanceId === activeInstanceId[\s\S]*pointer-events-auto visible[\s\S]*pointer-events-none invisible/,
    'switching tabs should swap visible xterm surfaces instead of reusing one surface',
  )
  assert.doesNotMatch(
    viewsSource,
    /const terminalRef = React\.useRef<Terminal/,
    'terminal tabs should not share one renderer xterm instance',
  )
})

test('project terminal split transfers the whole dock into the split tab', async () => {
  const dockSource = await readFile(dockPath, 'utf8')
  const dockStoreSource = await readFile(terminalDockStorePath, 'utf8')
  const terminalPageSource = await readFile(terminalExtensionPagePath, 'utf8')
  const terminalSessionKeysSource = await readFile(terminalSessionKeysPath, 'utf8')
  const runtimeSource = await readFile(contentViewRuntimePath, 'utf8')
  const splitServiceSource = await readFile(tabSplitServicePath, 'utf8')

  assert.match(
    splitServiceSource,
    /if \(!terminalPayload \|\| terminalPayload\.transferTerminalTabs\) return rawValue[\s\S]*terminalInstanceId: createTerminalInstanceId\(\)/,
    'terminal handoff split URLs should preserve their instance id while ordinary terminal splits still get a fresh PTY',
  )
  assert.match(
    splitServiceSource,
    /const url = seedChatCreation\(withWorkspaceTabPresentation\(splitTabUrl\(rawValue\),[\s\S]*binding\.workspaceModel\.splitWithNewTab\(anchor\.id, url[\s\S]*binding\.workspaceModel\.createActiveTab\(url/,
    'all split-url entry points should pass through the fresh-terminal URL normalizer',
  )
  assert.match(
    dockSource,
    /onOpenTerminalInSplit\(terminalInstanceId, \{[\s\S]*terminalTabs: \{[\s\S]*tabs: tabs\.map[\s\S]*activeInstanceId: terminalInstanceId[\s\S]*nextOrdinal[\s\S]*transferTerminalTabs: true/,
    'the dock split button should serialize the whole terminal tab list into the split URL payload',
  )
  assert.match(
    dockSource,
    /resetTerminalDockTabs\(tabsKey, createTerminalInstanceId\(\)\)[\s\S]*onClose\(\)/,
    'after posting the split handoff, the source dock should reset to a fresh terminal identity and close without stopping the moved terminal sessions',
  )
  assert.match(
    dockSource,
    /resetTerminalDockTabs\(tabsKey, createTerminalInstanceId\(\)\)[\s\S]*commandRunningByInstanceIdRef\.current = \{\}[\s\S]*publishTerminalTabCommandRunning\(browserTabId, false\)[\s\S]*onClose\(\)/,
    'after terminal split handoff, the source tab should stop publishing command-running state for transferred sessions',
  )
  assert.match(
    dockSource,
    /if \(!terminalInstanceIdsRef\.current\?\.has\(instanceId\)\) \{[\s\S]*delete next\[instanceId\][\s\S]*publishTerminalTabCommandRunning\(browserTabId, Object\.values\(next\)\.some\(Boolean\)\)/,
    'detached retained terminal views should not republish command state for instances no longer owned by the dock',
  )
  assert.match(
    dockStoreSource,
    /export function resetTerminalDockTabs[\s\S]*updateTerminalDockTabs\([\s\S]*cloneTabsEntry\(defaultTabsEntry\(replacementInstanceId\)\)/,
    'terminal tab handoff should reset the source dock key without stopping the transferred sessions',
  )
  assert.match(
    terminalSessionKeysSource,
    /export function buildTerminalPageTabsKey[\s\S]*'terminal-page'[\s\S]*buildTerminalDockTabsKey\(input\)[\s\S]*input\.terminalInstanceId/,
    'the dock and terminal page should share one helper for the split terminal tabs key shape',
  )
  assert.match(
    terminalPageSource,
    /initialTabsEntry: payload\?\.terminalTabs[\s\S]*browserTabId: payload\?\.ownerBrowserTabId \?\? undefined/,
    'the terminal page should hydrate the transferred tab list and register the new split tab as the session owner',
  )
  assert.match(
    splitServiceSource,
    /terminalTransferUrlWithOwner\(url, tabId\)[\s\S]*handle\.loadURL\(resolveInternalPageAlias\(transferUrl\)\)/,
    'the tab runtime should add the created split tab id to terminal handoff URLs before the terminal page claims ownership',
  )
  assert.doesNotMatch(
    runtimeSource,
    /onInternalPageMessage\('(?:chat|newtab):open-url-in-split'/,
    'split-url internal-page messages should be consumed by the central deduped command handler only',
  )
})

test('project terminal tabs keep compact chrome and drag behavior', async () => {
  const dockSource = await readFile(dockPath, 'utf8')
  const headerSource = await readFile(tabsHeaderPath, 'utf8')
  const tabItemSource = await readFile(tabItemPath, 'utf8')
  const tabMarkupSource = `${headerSource}\n${tabItemSource}`
  const terminalCss = await readFile(terminalCssPath, 'utf8')
  const reorderSource = await readFile(reorderHookPath, 'utf8')
  const viewsSource = await readFile(viewsPath, 'utf8')

  assert.match(
    headerSource,
    /<TerminalTabItem[\s\S]*isActive=\{tab\.instanceId === activeInstanceId\}[\s\S]*onCloseTerminalTab=\{onCloseTerminalTab\}/,
    'the header should delegate each terminal tab to the extracted TerminalTabItem component',
  )
  assert.match(tabItemSource, /role="tab"/)
  assert.match(headerSource, /role="tablist"/)
  assert.match(tabItemSource, /rounded-lg/)
  assert.doesNotMatch(
    tabItemSource,
    /className=\{`group flex h-7[^`]*rounded-full/,
    'terminal tab surfaces should be rounded rectangles, not pills',
  )
  assert.match(tabItemSource, /cursor-default select-none/)
  assert.match(
    tabItemSource,
    /project-terminal-tab group relative flex h-7 w-fit max-w-\[280px\][^`]*overflow-hidden[^`]*pl-2 pr-2\.5/,
    'terminal tabs should keep their original compact right padding',
  )
  assert.doesNotMatch(
    tabItemSource,
    /project-terminal-tab group relative flex h-7[^`]*pr-7/,
    'terminal tabs should not permanently reserve close-button width because that stretches the tab bar',
  )
  assert.match(tabItemSource, /SquareTerminal className="size-3\.5 shrink-0 text-current" \/>[\s\S]*project-terminal-tab__title[\s\S]*text-\[12px\][^"]*text-current/)
  assert.doesNotMatch(tabMarkupSource, /rounded-full border border-neutral-200/)
  assert.match(headerSource, /<header className="terminal-toolbar/)
  assert.doesNotMatch(headerSource, /<header className="[^"]*border-b/)
  assert.doesNotMatch(tabMarkupSource, /border-r border-neutral-200/)
  assert.doesNotMatch(tabMarkupSource, /snapshot\?\.state|Starting|Idle|text-\[10px\]/)
  assert.match(tabItemSource, /aria-label="Close terminal tab"/)
  assert.match(
    tabItemSource,
    /project-terminal-tab__title[\s\S]*<div className="project-terminal-tab__close-anchor">\s*<button[\s\S]*className="project-terminal-tab__close/,
    'terminal tab close buttons should render in an absolute trailing anchor instead of replacing the leading terminal icon',
  )
  assert.doesNotMatch(
    tabMarkupSource,
    /Tooltip title=\{tabs\.length <= 1 \? 'Close' : 'Close terminal'\}/,
    'terminal tab close buttons should not show a hover tooltip',
  )
  assert.doesNotMatch(
    tabMarkupSource,
    /project-terminal-tab__close[^\n]*hover:bg/,
    'terminal tab close hover should only darken the X, not draw a square button background',
  )
  assert.doesNotMatch(tabMarkupSource, /group-hover:flex|group-hover:hidden/)
  assert.match(
    terminalCss,
    /\.project-terminal-tab::after \{[\s\S]*top: 0;[\s\S]*right: 0;[\s\S]*bottom: 0;[\s\S]*width: 2\.75rem;[\s\S]*linear-gradient\([\s\S]*var\(--project-terminal-tab-close-surface\) 1rem,[\s\S]*var\(--project-terminal-tab-close-surface\) 100%[\s\S]*transition: opacity var\(--interaction-duration\) ease;/,
    'terminal tab text should fade into an opaque trailing area matching the tab surface under the close button',
  )
  assert.match(
    terminalCss,
    /\.project-terminal-tab__close-anchor \{[\s\S]*position: absolute;[\s\S]*top: 0;[\s\S]*right: 0\.25rem;[\s\S]*bottom: 0;[\s\S]*display: flex;[\s\S]*align-items: center;[\s\S]*opacity: 0;[\s\S]*visibility: hidden;[\s\S]*pointer-events: none;/,
    'terminal tab close wrapper should be vertically centered and removed from flex layout so it does not add width while hidden',
  )
  assert.match(
    terminalCss,
    /\.project-terminal-tab:hover \.project-terminal-tab__close-anchor,[\s\S]*\.project-terminal-tab:focus-within \.project-terminal-tab__close-anchor \{[\s\S]*opacity: 1;[\s\S]*visibility: visible;[\s\S]*pointer-events: auto;/,
    'terminal tab close buttons should be revealed on the right by CSS hover/focus selectors',
  )
  assert.match(
    terminalCss,
    /\.project-terminal-tab:hover::after,[\s\S]*\.project-terminal-tab:focus-within::after \{[\s\S]*opacity: 1;/,
    'terminal tab fade should appear with the right-side close button',
  )
  assert.match(
    terminalCss,
    /\.project-terminal-tab__close \{[\s\S]*background-color: transparent;[\s\S]*line-height: 0;[\s\S]*transition: color var\(--interaction-duration\) ease;/,
    'terminal tab close button should be transparent so the opaque tab-surface overlay shows behind it',
  )
  assert.doesNotMatch(
    terminalCss,
    /project-terminal-tab-close-bg|project-terminal-tab-close-hover-bg|\.project-terminal-tab__close:hover \{[\s\S]*background-color/,
    'terminal tab close hover should not draw a button square; it should only darken the X color',
  )
  assert.match(
    terminalCss,
    /\.project-terminal-tab\[data-active='true'\],[\s\S]*\.project-terminal-tab:hover,[\s\S]*\.project-terminal-tab:focus-within \{[\s\S]*--project-terminal-tab-close-surface: var\(--terminal-control-surface\);/,
    'light terminal tab fade should match the active and hovered tab surface',
  )

  assert.match(headerSource, /aria-label="New terminal"[\s\S]*onNewTerminal/)
  assert.match(headerSource, /Tooltip title="New terminal"/)
  assert.doesNotMatch(
    headerSource,
    /activeCommandRunning|onInterruptTerminalCommand|Tooltip title="Stop command"|aria-label="Stop running command"|Square className="size-3\.5 fill-current"/,
    'the command stop control belongs in the browser tab chrome, not the terminal header',
  )
  assert.match(headerSource, /Maximize2/)
  assert.match(headerSource, /Tooltip title=\{isFullscreen \? 'Exit fullscreen' : 'Fullscreen'\}[\s\S]*aria-label=\{isFullscreen \? 'Exit fullscreen' : 'Fullscreen'\}[\s\S]*onFullscreenTerminal\(activeInstanceId\)/)
  assert.match(headerSource, /Tooltip title="Open in split tab"[\s\S]*aria-label="Open in split tab"[\s\S]*SplitTabIcon/)
  assert.match(headerSource, /aria-label="Minimize terminal"[\s\S]*onClick=\{onMinimizeTerminal\}/)
  assert.match(headerSource, /Tooltip title="Minimize terminal"/)
  assert.match(headerSource, /rounded-lg[\s\S]*aria-label="Minimize terminal"/)
  assert.match(dockSource, /onFullscreenTerminal=\{handleToggleFullscreen\}/)
  assert.match(viewsSource, /terminalInstanceId: instanceId/)
  assert.match(reorderSource, /TAB_REORDER_OVERLAP_THRESHOLD/)
  assert.match(reorderSource, /TAB_REORDER_DIRECTION_DEAD_ZONE_PX/)
  assert.match(reorderSource, /setPointerCapture\(event\.pointerId\)/)
  assert.match(`${reorderSource}\n${tabItemSource}`, /layout=\{isDragged \? false : 'position'\}|tabOrderKey/)
  assert.doesNotMatch(tabMarkupSource, /aria-label="Clear terminal"|aria-label="Stop terminal"|Trash2/)
  assert.match(dockSource, /onSnapshotChange: handleTerminalSnapshotChange/)
  assert.match(dockSource, /publishTerminalTabCommandRunning\([\s\S]*browserTabId[\s\S]*Object\.values\(commandRunningByInstanceIdRef\.current\)\.some\(Boolean\)/)
  assert.match(dockSource, /registerTerminalTabCommandInterruptHandler\(browserTabId/)
  assert.match(dockSource, /interruptActiveTerminalCommand/)
  assert.match(viewsSource, /interruptTerminalInstance[\s\S]*data: '\\u0003'/)
})

test('running terminal command controls live in the browser tab chrome', async () => {
  const dockSource = await readFile(dockPath, 'utf8')
  const terminalPageSource = await readFile(terminalExtensionPagePath, 'utf8')
  const newtabPageSource = await readFile(newtabPagePath, 'utf8')
  const internalChatPageSource = readChatPageSource('use-chat-page-bridge.ts')
  const newtabCommandServiceSource = await readFile(newtabCommandServicePath, 'utf8')
  const terminalShortcutServiceSource = await readFile(terminalShortcutServicePath, 'utf8')
  const commandHandlersSource = await readFile(newtabCommandHandlersPath, 'utf8')
  const contractSource = await readFile(chatContractPath, 'utf8')
  const capabilitiesSource = await readFile(capabilitiesPath, 'utf8')
  const indicatorSource = await readFile(tabTerminalCommandIndicatorPath, 'utf8')
  const storeSource = await readFile(terminalTabCommandStorePath, 'utf8')
  const tabsBarSource = await readFile(tabsBarPath, 'utf8')
  const sidebarPrimitivesSource = await readFile(tabsSidebarPrimitivesPath, 'utf8')
  const sidebarUngroupedSource = await readFile(tabsSidebarUngroupedRowPath, 'utf8')
  const sidebarGroupSource = await readFile(tabsSidebarGroupRowPath, 'utf8')
  const sidebarSplitSource = await readFile(tabsSidebarSplitSegmentsPath, 'utf8')
  const sidebarDragGhostSource = await readFile(tabsSidebarDragGhostPath, 'utf8')
  const browserShellCss = await readFile(browserShellCssPath, 'utf8')

  assert.match(indicatorSource, /Square/)
  assert.match(indicatorSource, /tab-audio-indicator-root tab-terminal-command-indicator/)
  assert.match(
    indicatorSource,
    /fill="currentColor"/,
    'terminal command control should render as a filled square, not an outline',
  )
  assert.match(
    indicatorSource,
    /TERMINAL_COMMAND_INDICATOR_DELAY_MS = 3000[\s\S]*const commandVisible = commandRunning && delayElapsed[\s\S]*window\.setTimeout\(\(\) => \{[\s\S]*setDelayElapsed\(true\)[\s\S]*\}, TERMINAL_COMMAND_INDICATOR_DELAY_MS\)/,
    'terminal command controls should only become visible after a command has run for three seconds',
  )
  assert.match(
    indicatorSource,
    /data-audible=\{commandVisible \? 'true' : 'false'\}[\s\S]*disabled=\{!commandVisible\}/,
    'terminal command controls should keep short-running commands hidden and inactive',
  )
  assert.match(
    indicatorSource,
    /requestTerminalTabCommandInterrupt\(tabId\)/,
    'terminal command control should reuse the tab audio indicator styling and stop the terminal from the tab',
  )
  assert.match(
    storeSource,
    /createExternalStore<ReadonlyMap<number, boolean>>[\s\S]*contentViewPage\.postMessage\('terminal:command-running-changed'[\s\S]*TERMINAL_INTERRUPT_COMMAND_EVENT/,
    'terminal command tab state should bridge both host-rendered docks and internal pages',
  )
  assert.match(
    tabsBarSource,
    /const childFaviconNode = \([\s\S]*className="tab-split-favicon"[\s\S]*className="tab-split-favicon-stack"[\s\S]*\{childFaviconNode\}[\s\S]*TabTerminalCommandIndicator[\s\S]*tabId=\{leaf\.tabId\}[\s\S]*className="tab-audio-indicator tab-terminal-command-indicator--after-favicon"[\s\S]*className="tab-split-focus"/,
    'split horizontal tabs should render the terminal command control inline after the favicon',
  )
  assert.match(
    tabsBarSource,
    /className="tab-favicon-stack"[\s\S]*className="tab-favicon"[\s\S]*TabTerminalCommandIndicator[\s\S]*tabId=\{tab\.tabId\}[\s\S]*className="tab-audio-indicator tab-terminal-command-indicator--after-favicon"/,
    'single horizontal tabs should render the terminal command control inline after the favicon',
  )
  assert.match(
    sidebarPrimitivesSource,
    /export function SidebarTerminalCommandIndicator[\s\S]*className = 'tabs-sidebar__audio-indicator'/,
    'sidebar rows should share the same animated audio-indicator slot for terminal commands',
  )
  assert.match(sidebarUngroupedSource, /SidebarAudioIndicator[\s\S]*SidebarTerminalCommandIndicator tabId=\{tab\.tabId\}/)
  assert.match(sidebarGroupSource, /SidebarAudioIndicator[\s\S]*SidebarTerminalCommandIndicator tabId=\{groupTab\.tabId\}/)
  assert.match(
    sidebarSplitSource,
    /const childFaviconNode = <SidebarFavicon[\s\S]*const terminalCommandIndicator = showTerminalCommandIndicator \? \([\s\S]*SidebarTerminalCommandIndicator[\s\S]*tabId=\{leaf\.tabId\}[\s\S]*className="tabs-sidebar__audio-indicator tab-terminal-command-indicator--after-favicon"[\s\S]*className="tabs-sidebar__split-favicon-stack"[\s\S]*\{childFaviconNode\}[\s\S]*\{terminalCommandIndicator\}[\s\S]*className="tabs-sidebar__split-focus"/,
    'sidebar split terminal command controls should render inline after the split favicon',
  )
  assert.match(sidebarSplitSource, /showTerminalCommandIndicator = true/)
  assert.match(
    sidebarDragGhostSource,
    /interactive=\{false\}[\s\S]*showTerminalCommandIndicator=\{false\}/,
    'sidebar split drag previews should not render an unclickable terminal command control',
  )
  assert.match(browserShellCss, /button\.tab-audio-indicator[\s\S]*\.tab-terminal-command-indicator__icon/)
  assert.match(
    browserShellCss,
    /\.tab-terminal-command-indicator \{[\s\S]*--tab-audio-fade-delay: 140ms;[\s\S]*--tab-audio-icon-size: 16px;[\s\S]*color: color-mix\(in srgb, var\(--window-c-tab-inactive-text\) 78%, var\(--window-c-tab-active-text\)\);/,
    'terminal command indicators should disappear faster than audio indicators and render closer to favicon size',
  )
  assert.match(
    browserShellCss,
    /\.tab-terminal-command-indicator--after-favicon \{[\s\S]*margin-inline-start: 0;[\s\S]*transform: translateY\(-0\.5px\);/,
    'favicon command indicators should sit inline after the favicon and align to its vertical center',
  )
  assert.match(
    browserShellCss,
    /\.tab-terminal-command-indicator--after-favicon\.tab-audio-indicator\[data-audible='true'\] \{[\s\S]*margin-inline-start: 2px;/,
    'favicon command indicators should occupy inline space after the favicon while running',
  )
  assert.match(
    browserShellCss,
    /\.tab-split-favicon-stack \{[\s\S]*display: flex;[\s\S]*width: auto;[\s\S]*min-width: 22px;[\s\S]*height: 22px;/,
    'horizontal split tabs should let the favicon stack expand for the terminal command control',
  )
  assert.match(
    browserShellCss,
    /\.tabs-sidebar__split-favicon-stack \{[\s\S]*display: flex;[\s\S]*width: auto;[\s\S]*min-width: 18px;[\s\S]*height: 18px;/,
    'sidebar split tabs should let the favicon stack expand for the terminal command control',
  )
  assert.match(
    browserShellCss,
    /\.tabs-sidebar__split-favicon-stack \.tab-terminal-command-indicator--after-favicon\.tabs-sidebar__audio-indicator\[data-audible='true'\] \{[\s\S]*width: 18px;[\s\S]*height: 18px;[\s\S]*margin-inline-start: 2px;/,
    'sidebar split command indicators should size to the sidebar favicon stack',
  )
  assert.doesNotMatch(
    browserShellCss,
    /\.tab-terminal-command-indicator--favicon|\.tab-split-segment > \.tab-terminal-command-indicator|\.tabs-sidebar__split-segment > \.tab-terminal-command-indicator|\.tab-terminal-command-indicator--after-favicon \{[^}]*position: absolute;/,
    'split command indicators should not overlap the favicon or position from the segment edge',
  )
  assert.match(
    browserShellCss,
    /\.tab\[data-active='true'\] \.tab-terminal-command-indicator,[\s\S]*\.tabs-sidebar__tab\[data-active='true'\] \.tab-terminal-command-indicator \{[\s\S]*color: color-mix\(in srgb, var\(--window-c-tab-inactive-text\) 78%, var\(--window-c-tab-active-text\)\);/,
    'active terminal command indicators should stay gray instead of inheriting bright active-tab text',
  )
  assert.match(
    browserShellCss,
    /\.tab-terminal-command-indicator\.tab-audio-indicator\[data-audible='true'\] \{[\s\S]*width: 18px;/,
    'horizontal terminal command indicators should be larger than the compact audio glyph',
  )
  assert.match(
    browserShellCss,
    /\.tab-terminal-command-indicator__icon \{[\s\S]*--tab-audio-icon-scale: 1;/,
    'terminal command icons should not shrink the filled square below the configured icon size',
  )
  assert.match(
    browserShellCss,
    /\.tabs-sidebar__audio-indicator\[data-audible='true'\] \.tab-terminal-command-indicator__icon/,
    'sidebar command icons should fade in through the same rule as audible tabs',
  )
  assert.match(
    dockSource,
    /commandRunningByInstanceIdRef[\s\S]*publishTerminalTabCommandRunning\([\s\S]*browserTabId[\s\S]*Object\.values\(commandRunningByInstanceIdRef\.current\)\.some\(Boolean\)[\s\S]*registerTerminalTabCommandInterruptHandler\(browserTabId/,
    'host-rendered terminal docks should publish command state and handle tab chrome stop clicks directly',
  )
  assert.match(newtabPageSource, /'terminal:interrupt-command': \(\) => \{[\s\S]*interruptActiveTerminalCommand\(\)/)
  assert.match(newtabPageSource, /browserTabId=\{tab\.browserTabId \?\? undefined\}/)
  assert.match(internalChatPageSource, /'terminal:interrupt-command': \(\) => \{[\s\S]*interruptActiveTerminalCommand\(\)/)
  assert.match(terminalPageSource, /post\('terminal:command-running-changed'/)
  assert.match(
    terminalPageSource,
    /'terminal:interrupt-command': \(\) => \{[\s\S]*interruptActiveTerminalCommand\(\)/,
    'standalone terminal pages should report command state to, and receive stop commands from, their browser tab',
  )
  assert.match(
    commandHandlersSource,
    /'terminal:command-running-changed'[\s\S]*onTerminalCommandRunningChanged\(\{[\s\S]*browserTabId: activeWebContents\.id[\s\S]*running: payload\?\.running === true/,
    'internal page command handlers should bind command state to the owning browser tab id',
  )
  assert.match(
    newtabCommandServiceSource,
    /onTerminalCommandRunningChanged: \(\{ browserTabId, running \}\) => \{\s*if \(!this\.currentBinding\(owner, generation\)\) return\s*setTerminalTabCommandRunning\(browserTabId, running\)/,
    'internal page command state should update the browser tab command store while the runtime binding is current',
  )
  assert.match(
    terminalShortcutServiceSource,
    /TERMINAL_INTERRUPT_COMMAND_EVENT[\s\S]*sendToTerminalPage\(webContents, 'terminal:interrupt-command'\)/,
    'tab chrome stop clicks should be forwarded to internal chat/newtab/terminal pages',
  )
  assert.match(contractSource, /'terminal:command-running-changed': channel<\{ running: boolean \}>\(\)/)
  assert.match(contractSource, /'terminal:interrupt-command': channel<Record<string, never>>\(\)/)
  assert.match(capabilitiesSource, /"chatPage": \[[\s\S]*"terminal:command-running-changed"/)
  assert.match(capabilitiesSource, /"chatHost": \[[\s\S]*"terminal:interrupt-command"/)
  assert.match(capabilitiesSource, /"terminalPage": \[[\s\S]*"terminal:command-running-changed"/)
  assert.match(capabilitiesSource, /"terminalHost": \[[\s\S]*"terminal:interrupt-command"/)
})

test('project terminal top edge uses the side-chat resize affordance behavior', async () => {
  const dockSource = await readFile(dockPath, 'utf8')
  const resizeHookSource = await readFile(resizeHookPath, 'utf8')
  const terminalCss = await readFile(terminalCssPath, 'utf8')
  const browserShellCss = await readFile(browserShellCssPath, 'utf8')

  assert.match(dockSource, /aria-label="Resize terminal"/)
  assert.match(dockSource, /cursor-row-resize/)
  assert.match(
    resizeHookSource,
    /useDragHandle\(\{[\s\S]*axis: 'y'[\s\S]*direction: 'inverted'/,
    'dragging the terminal top edge upward should grow the terminal',
  )
  assert.match(
    resizeHookSource,
    /useDragHandle\(\{(?![\s\S]*sensitivity:)[\s\S]*getCurrentValue: \(\) => height/,
    'terminal resize should track the raw pointer delta so the edge stays under the mouse',
  )
  assert.match(
    resizeHookSource,
    /flushSync\(\(\) => onHeightChange\(nextHeight\)\)/,
    'terminal resize should flush height changes synchronously so tabs follow the divider',
  )
  assert.match(
    dockSource,
    /event\.preventDefault\(\)[\s\S]*onResizePointerDown\(event\)/,
    'terminal resize drag should prevent text selection before starting drag',
  )
  assert.match(
    dockSource,
    /document\.body\.style\.userSelect = 'none'[\s\S]*document\.body\.style\.webkitUserSelect = 'none'/,
    'terminal resize drag should suppress browser text selection while dragging',
  )
  assert.match(
    terminalCss,
    /\.project-terminal-resize-affordance[\s\S]*width: 100%;[\s\S]*background-color: rgba\(115, 115, 115, 0\.42\);[\s\S]*opacity: 0;[\s\S]*transition: background-color var\(--interaction-duration\) ease, transform var\(--interaction-duration\) ease, opacity var\(--interaction-duration\) ease;/,
    'terminal resize affordance should reuse the side-chat resize hover color and transition',
  )
  assert.match(
    terminalCss,
    /\.project-terminal-resize-handle:hover \.project-terminal-resize-affordance,[\s\S]*data-dragging='true'[\s\S]*opacity: 1;/,
    'terminal resize affordance should appear on hover and while dragging',
  )
  assert.doesNotMatch(
    browserShellCss,
    /project-terminal-resize/,
    'terminal-specific resize CSS should stay colocated with the terminal feature',
  )
})

test('chat surface reserves the dragged terminal height', async () => {
  const source = readChatPageSource('main.tsx', 'use-chat-focus.ts', 'use-chat-page-bridge.ts')
  const chatProjectTerminalDockSource = await readFile(chatProjectTerminalDockPath, 'utf8')

  assert.match(
    chatProjectTerminalDockSource,
    /heightPx: terminalHeightPx \} = useTerminalDockUi\(/,
    'chat terminal dock height should come from the persistent dock store so layout responds to resize drags and survives tab switches',
  )
  assert.match(
    source,
    /bottomDockHeight: shouldReserveTerminalDockSpace \? terminalHeightPx : 0/,
    'chat surface layout should reserve the actual dragged terminal height',
  )
  assert.match(
    source,
    /height=\{terminalHeightPx\}[\s\S]*onHeightChange=\{setTerminalHeightPx\}/,
    'terminal dock should report height changes back to the chat layout',
  )
  assert.doesNotMatch(
    source,
    /bottomDockHeight=\{isTerminalOpen \? 240 : 0\}/,
    'chat surface should not reserve a hard-coded terminal height',
  )
})

test('CLI app terminal display flows from the fullscreen dock to the tab chrome', async () => {
  const dockSource = await readFile(dockPath, 'utf8')
  const displayTrackerSource = await readFile(terminalDisplayTrackerPath, 'utf8')
  const displayStoreSource = await readFile(terminalTabDisplayStorePath, 'utf8')
  const displayTitleSource = await readFile(terminalTabDisplayTitlePath, 'utf8')
  const metadataHookSource = await readFile(chatTabDisplayMetadataHookPath, 'utf8')
  const terminalPageSource = await readFile(terminalExtensionPagePath, 'utf8')
  const capabilities = JSON.parse(await readFile(capabilitiesPath, 'utf8')) as {
    channelGroups: Record<string, string[]>
  }

  assert.match(
    displayTrackerSource,
    /detectTerminalCliAppId\(snapshot\)/,
    'terminal display state should detect CLI apps through the shared registry',
  )
  assert.match(
    dockSource,
    /displayTrackerRef\.current\.update\(instanceId, snapshot\)/,
    'dock should track per-instance display state through the shared tracker',
  )
  assert.match(
    terminalPageSource,
    /displayTrackerRef\.current\.update\(instanceId, snapshot\)/,
    'terminal popout page should track per-instance display state through the shared tracker',
  )
  assert.match(
    dockSource,
    /isFullscreen && isOpen[\s\S]*publishTerminalTabDisplayState\(browserTabId, display\)/,
    'dock should publish terminal display state only while it covers the page',
  )
  assert.match(
    displayStoreSource,
    /postMessage\('terminal:display-changed'/,
    'terminal display state should bridge internal pages to the host store',
  )
  assert.ok(
    capabilities.channelGroups.chatPage.includes('terminal:display-changed'),
    'chat surface must be allowed to post terminal display changes for its fullscreen dock',
  )
  assert.ok(
    capabilities.channelGroups.terminalPage.includes('terminal:display-changed'),
    'terminal surface must be allowed to post terminal display changes',
  )
  assert.match(
    metadataHookSource,
    /applyTerminalDisplayToTabMetadata\(/,
    'chat tab metadata should overlay live terminal display state',
  )
  assert.match(
    displayTitleSource,
    /displayTitleSource: oscTitle \? 'terminal-osc' : 'terminal'/,
    'OSC titles must be marked so they are not re-adopted after the command exits',
  )
})
