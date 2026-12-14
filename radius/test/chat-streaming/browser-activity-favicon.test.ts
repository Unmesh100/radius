import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import {
  faviconForBrowserActivityTarget,
  faviconSourceForBrowserActivityTarget,
} from '../../src/renderer/features/chat/components/browser-activity-favicon.ts'
import { CHAT_PAGE_STREAMING_FAVICON_DATA_URI } from '../../src/renderer/features/tabs/lib/chat-page-favicon.ts'

const tabs = [
  { tabId: 12, browserTabId: 42, url: 'https://x.com/home', favicon: 'https://abs.twimg.com/favicons/twitter.3.ico' },
  { tabId: 20, browserTabId: 50, url: 'https://example.com/', favicon: 'data:image/png;base64,example' },
]
const eventXDataUri = 'data:image/png;base64,event-x-favicon'
const repoRoot = join(import.meta.dirname, '../../..')

test('browser activity favicon keeps the renderable event snapshot until the exact live tab has a render-ready favicon', () => {
  assert.equal(faviconSourceForBrowserActivityTarget({
    tabId: '12',
    browserTabId: '42',
    url: 'https://x.com/home',
    favicon: eventXDataUri,
  }, tabs), eventXDataUri)
})

test('browser activity favicon does not cross-match other identity namespaces when renderer tab identity is present', () => {
  assert.equal(faviconSourceForBrowserActivityTarget({
    tabId: '999',
    browserTabId: '42',
    webContentsId: 112,
    url: 'https://x.com/home',
    favicon: eventXDataUri,
  }, tabs), eventXDataUri)
})

test('browser activity favicon resolves from live tab identity on the same origin', () => {
  assert.equal(faviconForBrowserActivityTarget({
    browserTabId: '42',
    url: 'https://x.com/i/flow/login',
  }, tabs), 'https://abs.twimg.com/favicons/twitter.3.ico')
})

test('browser activity favicon never trusts an id match across origins', () => {
  // Native fork tab ids, main-process WebContents ids, and renderer handle ids
  // are separate sequential namespaces. Reddit's main WebContents id 7 must not
  // resolve to the chat tab whose renderer handle id is 7 (real session data).
  const chatTab = {
    tabId: 7,
    browserTabId: 7,
    url: 'radius://chat/',
    favicon: 'data:image/svg+xml;charset=utf-8,chat-streaming-dots',
  }
  const xTab = { tabId: 4, browserTabId: 4, url: 'https://x.com/', favicon: 'x-icon' }
  const reddit = { id: 7, webContentsId: 7, targetId: 'wc:7', browserTabId: '10', url: 'https://www.reddit.com/' }
  assert.equal(faviconForBrowserActivityTarget(reddit, [chatTab, xTab]), undefined)
  assert.equal(faviconForBrowserActivityTarget({ ...reddit, browserTabId: '4' }, [chatTab, xTab]), undefined)
  assert.equal(faviconSourceForBrowserActivityTarget({
    ...reddit,
    favicon: 'https://www.redditstatic.com/shreddit/assets/favicon/192x192.png',
  }, [chatTab, xTab]), 'https://www.redditstatic.com/shreddit/assets/favicon/192x192.png')
})

test('browser activity favicon matches argument-only targets by the strip listing ids', () => {
  // A failed/pending browser_claim_tab row only knows the id the model passed,
  // which came from the browser_tabs listing (renderer strip namespace).
  assert.equal(faviconForBrowserActivityTarget({ browserTabId: '20' }, tabs), 'data:image/png;base64,example')
  assert.equal(faviconForBrowserActivityTarget({ tabId: '12' }, tabs), 'https://abs.twimg.com/favicons/twitter.3.ico')
  // The CLI hands out `tab_<id>` handles; the strip lists the bare number.
  assert.equal(faviconForBrowserActivityTarget({ tabId: 'tab_12' }, tabs), 'https://abs.twimg.com/favicons/twitter.3.ico')
  // Main WebContents ids never take part in that lookup.
  assert.equal(faviconForBrowserActivityTarget({ webContentsId: 112 }, tabs), undefined)
})

test('browser activity favicon replaces a stale New Tab event favicon with the live site favicon', () => {
  assert.equal(faviconSourceForBrowserActivityTarget({
    browserTabId: '42',
    url: 'https://x.com/home',
    favicon: 'radius://assets/favicon.png',
  }, tabs), 'https://abs.twimg.com/favicons/twitter.3.ico')
})

test('browser activity favicon never renders Radius chrome artwork for an external site', () => {
  assert.equal(faviconSourceForBrowserActivityTarget({
    browserTabId: '99',
    url: 'https://www.reddit.com/r/programming/',
    favicon: 'radius://newtab/assets/favicon.svg',
  }, []), 'https://www.reddit.com/r/programming/')
  // A same-origin strip entry that still shows internal artwork (tab strip
  // lagging a navigation) is skipped in favor of the event favicon.
  assert.equal(faviconSourceForBrowserActivityTarget({
    browserTabId: '99',
    url: 'https://www.reddit.com/',
    favicon: 'https://www.redditstatic.com/favicon.png',
  }, [{ tabId: 1, browserTabId: 99, url: 'https://www.reddit.com/', favicon: CHAT_PAGE_STREAMING_FAVICON_DATA_URI }]),
  'https://www.redditstatic.com/favicon.png')
})

test('browser activity favicon does not confuse native browser ids with renderer tab ids', () => {
  assert.equal(faviconForBrowserActivityTarget({
    browserTabId: '5',
    webContentsId: 105,
    url: 'https://x.com/',
  }, [
    { tabId: 2, browserTabId: 5, url: 'https://x.com/', favicon: 'x-icon' },
    { tabId: 5, browserTabId: 8, url: 'https://github.com/', favicon: 'github-icon' },
  ]), 'x-icon')
})

test('browser activity favicon resolves exact and unique same-origin tab URLs', () => {
  assert.equal(faviconForBrowserActivityTarget({
    url: 'https://x.com/home#timeline',
  }, tabs), 'https://abs.twimg.com/favicons/twitter.3.ico')
  assert.equal(faviconForBrowserActivityTarget({
    url: 'https://x.com/i/lists',
  }, tabs), 'https://abs.twimg.com/favicons/twitter.3.ico')
})

test('browser activity favicon avoids ambiguous same-origin matches', () => {
  assert.equal(faviconForBrowserActivityTarget({ url: 'https://x.com/i/lists' }, [
    ...tabs,
    { tabId: 13, url: 'https://x.com/explore', favicon: 'data:image/png;base64,other' },
  ]), undefined)
})

test('browser activity favicon keeps same-origin tabs isolated by native identity across redirects', () => {
  assert.equal(faviconForBrowserActivityTarget({
    browserTabId: '71',
    webContentsId: 501,
    url: 'https://x.com/i/flow/login',
  }, [
    { tabId: 21, browserTabId: 71, url: 'https://x.com/home', favicon: 'x-home-icon' },
    { tabId: 22, browserTabId: 72, url: 'https://x.com/explore', favicon: 'x-explore-icon' },
  ]), 'x-home-icon')
})

test('shell and standalone chat surfaces provide live tab favicon candidates', () => {
  const toolHostProvider = readFileSync(
    join(repoRoot, 'radius/src/renderer/features/chat/components/browser-shell-tool-host-provider.tsx'),
    'utf8',
  )
  const shellSurface = readFileSync(
    join(repoRoot, 'radius/src/renderer/features/chat/components/chat-surface.tsx'),
    'utf8',
  )
  const standaloneSurface = readFileSync(
    join(repoRoot, 'radius/src/renderer/internal-pages/chat/main.tsx'),
    'utf8',
  )
  // useActiveTabHostSync was replaced by RendererChatBrowserStateService in the
  // native-shell rewrite (878c03199d, landed via #904).
  const hostSync = readFileSync(
    join(repoRoot, 'radius/src/renderer/features/tabs/runtime/renderer-chat-browser-state-service.ts'),
    'utf8',
  )
  const chatHost = readFileSync(
    join(repoRoot, 'radius/src/renderer/features/chat/host/browser-shell-chat-host.tsx'),
    'utf8',
  )
  // useChatInternalPageBridge was replaced by RendererChatInternalPageBridgeService.
  const chatBridge = readFileSync(
    join(repoRoot, 'radius/src/renderer/features/tabs/runtime/renderer-chat-internal-page-bridge-service.ts'),
    'utf8',
  )
  const contextService = readFileSync(
    join(repoRoot, 'radius/src/renderer/features/chat/host/renderer-chat-context-service.ts'),
    'utf8',
  )
  const tabContentRuntime = readFileSync(
    join(repoRoot, 'radius/src/renderer/features/tabs/runtime/renderer-tab-content-runtime-service.ts'),
    'utf8',
  )
  const renderableFaviconHook = readFileSync(
    join(repoRoot, 'radius/src/renderer/shared/hooks/use-renderable-favicon.ts'),
    'utf8',
  )
  const codexRunner = readFileSync(
    join(repoRoot, 'radius/src/main/lib/codex/codex-bridge-runner.ts'),
    'utf8',
  )
  const browserHarnessService = readFileSync(
    join(repoRoot, 'radius/src/main/features/browser-harness/rpc/browser-harness-service.ts'),
    'utf8',
  )
  const browserTabsOperation = readFileSync(
    join(repoRoot, 'radius/src/main/features/browser-harness/operations/tabs.ts'),
    'utf8',
  )

  assert.match(shellSurface, /browserTabs=\{controller\.toolHost\.browserTabs\}/)
  assert.match(standaloneSurface, /browserTabs: context\?\.openBrowserTabs/)
  assert.match(hostSync, /favicon: rawFavicon \? getCachedFaviconDataUri\(rawFavicon\) : undefined/)
  assert.doesNotMatch(hostSync, /getCachedFaviconDataUri\(rawFavicon\) \?\? rawFavicon/)
  // Restored tabs only have a raw favicon URL; chat host sync must warm the
  // data-URI cache and re-sync when it resolves (22bc26521c / #727).
  assert.match(hostSync, /ensureFaviconDataUri\(/)
  assert.match(hostSync, /subscribeFaviconCache/)
  assert.match(hostSync, /this\.conversations\.syncBrowserTabs\(snapshot\.tabs\.map\(browserHostTabFromBrowserTab\)\)/)
  assert.match(tabContentRuntime, /this\.chatBrowserState\.bind\(owner, binding\.source\)/)
  // The context service reads the live host browserTabs, and activeConversation
  // is re-derived from the whole host state, so activeChatContext recomputes
  // whenever syncBrowserTabs publishes new tabs.
  assert.match(contextService, /const openBrowserTabs = \(options\?\.browserTabs \?\? state\.browserTabs\)\.map\(toBrowserTabContext\)/)
  assert.match(
    chatHost,
    /const activeConversation = React\.useMemo<ActiveConversationIdentity \| null>\(\(\) => \{[\s\S]*?\}, \[\s*state,\s*tabExtrasSnapshot,\s*\]\)/,
  )
  assert.match(
    chatHost,
    /const activeChatContext = React\.useMemo\([\s\S]*?resolveChatContext\(activeConversation\)[\s\S]*?\[activeConversation, resolveChatContext, runtimeEnvironmentRevision\]/,
  )
  // Installed chat bridges must re-send snapshots when tab title/url/favicon
  // change, not only when the bridge set or runtime revision changes
  // (a960e1af27 / #727).
  assert.match(
    chatBridge,
    /const refreshAll = \([\s\S]*?browserTabsSnapshotSignature[\s\S]*?\n\s*\)/,
  )
  assert.ok(toolHostProvider.includes('rounded-[2px]'))
  assert.ok(toolHostProvider.includes('style={{ opacity: 1 }}'))
  assert.ok(toolHostProvider.includes('data-browser-activity-icon="loading"'))
  assert.match(toolHostProvider, /if \(!rawFavicon \|\| faviconFailed\) \{[\s\S]*?<Globe/)
  assert.match(toolHostProvider, /<Globe[\s\S]*?data-browser-activity-icon="fallback"/)
  assert.match(
    renderableFaviconHook,
    /ensureFaviconDataUri\(rawFavicon, preferredPixelSize\)\.then\(\(resolved\) => \{[\s\S]*?setFailedRawFavicon\(rawFavicon\)/,
  )
  assert.match(codexRunner, /browserHarnessRpcRequest\([\s\S]*?'browser_active_target'/)
  assert.match(browserHarnessService, /case 'browser_active_target':/)
  assert.match(browserTabsOperation, /browserSessions\.peek\(context\)/)
  assert.match(browserTabsOperation, /tabRowForSessionPage\(activePage, true\)/)
})
