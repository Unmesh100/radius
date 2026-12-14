import { toChatPageCommand } from '../../src/renderer/features/tabs/hooks/chat-page-command.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { buildCodexSubagentPageUrl } from '../../src/shared/chat/chat-url.ts'
import {
  resolveChatFileNavigationTarget,
  resolveChatLinkNavigationTarget,
  type ChatLinkNavigationTarget,
} from '../../src/shared/chat/link-navigation.ts'
import {
  buildRadiusCoreFileViewerPageUrl,
  parseFileViewerPageUrl,
  resolveInternalPageAlias,
} from '../../src/shared/internal-pages/urls.ts'
import {
  createChatLinkNavigationState,
  openChatLinkInTabs,
  type ChatLinkNavigationState,
  type OpenChatLinkInTabsDeps,
} from '../../src/renderer/features/tabs/lib/chat-link-navigation.ts'

test('chat link routing classifies HTTP and HTTPS destinations as web links', () => {
  assert.deepEqual(resolveChatLinkNavigationTarget('https://example.com/docs?q=radius#links'), {
    kind: 'web',
    url: 'https://example.com/docs?q=radius#links',
  })
  assert.deepEqual(resolveChatLinkNavigationTarget('http://localhost:3000/path'), {
    kind: 'web',
    url: 'http://localhost:3000/path',
  })
})

test('chat link routing converts local file references into internal file viewers', () => {
  const target = resolveChatLinkNavigationTarget('/repo/app/page.tsx:12:4', {
    workspacePath: '/repo',
  })

  assert.equal(target?.kind, 'internal-split')
  assert.deepEqual(parseFileViewerPageUrl(target?.url), {
    filePath: '/repo/app/page.tsx',
    line: 12,
    column: 4,
    workspacePath: '/repo',
  })
})

test('HTML artifact links resolve to browser pages in chat and Markdown', () => {
  const workspacePath = '/repo/my project'
  for (const [href, url] of [
    ['file:///repo/my%20project/report.html?theme=dark#chart', 'file:///repo/my%20project/report.html?theme=dark#chart'],
    ['/repo/my%20project/report.html?theme=dark#chart', 'file:///repo/my%20project/report.html?theme=dark#chart'],
    ['./report.html?theme=dark#chart', 'file:///repo/my%20project/report.html?theme=dark#chart'],
    ['archive.MHT', 'file:///repo/my%20project/archive.MHT'],
  ] as const) {
    const expected = { kind: 'web', url }
    assert.deepEqual(resolveChatFileNavigationTarget(href, { workspacePath }), expected, href)
    assert.deepEqual(resolveChatLinkNavigationTarget(href, { workspacePath }), expected, href)
    assert.deepEqual(resolveChatLinkNavigationTarget(url), expected, href)
    assert.equal(resolveInternalPageAlias(url), url, href)
  }
})

test('HTML links with source locations keep opening the file viewer', () => {
  const workspacePath = '/repo/project'
  for (const [href, line, column] of [
    ['file:///repo/project/report.html#L12C4', 12, 4],
    ['/repo/project/report.html:12:4', 12, 4],
    ['/repo/project/report.html?line=12', 12, null],
    ['report.html:12:4', 12, 4],
    ['report.html#L12C4', 12, 4],
    ['report.html?column=4', null, 4],
  ] as const) {
    const target = resolveChatLinkNavigationTarget(href, { workspacePath })
    assert.equal(target?.kind, 'internal-split', href)
    assert.deepEqual(parseFileViewerPageUrl(target?.url), {
      filePath: '/repo/project/report.html',
      line,
      column,
      workspacePath,
    }, href)
  }
})

test('workspace-relative file links never resolve against the chat page origin', () => {
  const workspacePath = '/repo/worktree'
  for (const [href, filePath, line, column] of [
    ['radius/build/radius-vite-aliases.ts:52', '/repo/worktree/radius/build/radius-vite-aliases.ts', 52, null],
    ['./src/main.ts:12:4', '/repo/worktree/src/main.ts', 12, 4],
    ['../shared/types.ts', '/repo/shared/types.ts', null, null],
    ['package.json:7', '/repo/worktree/package.json', 7, null],
    ['README.md#L8', '/repo/worktree/README.md', 8, null],
    ['src/main.ts#L12C4', '/repo/worktree/src/main.ts', 12, 4],
    ['.env', '/repo/worktree/.env', null, null],
    ['Makefile', '/repo/worktree/Makefile', null, null],
    ['./Makefile:7', '/repo/worktree/Makefile', 7, null],
    ['src/my%20file.ts:3', '/repo/worktree/src/my file.ts', 3, null],
    ['src/file%3A123.ts', '/repo/worktree/src/file:123.ts', null, null],
  ] as const) {
    const target = resolveChatLinkNavigationTarget(href, { workspacePath })
    assert.equal(target?.kind, 'internal-split', href)
    assert.ok(target)
    const browserUrl = new URL(target.url, 'radius://chat/?id=conversation').href
    assert.deepEqual(parseFileViewerPageUrl(browserUrl), { filePath, line, column, workspacePath }, href)
    assert.notEqual(new URL(browserUrl).hostname, 'chat')
  }
})

test('relative file resolution preserves literal characters in the workspace path', () => {
  const workspacePath = '/repo/project %20 #1'
  const target = resolveChatLinkNavigationTarget('src/main.ts:9', { workspacePath })
  assert.deepEqual(parseFileViewerPageUrl(target?.url), {
    filePath: `${workspacePath}/src/main.ts`, line: 9, column: null, workspacePath,
  })
})

test('relative file links require an absolute workspace and do not hijack explicit URLs', () => {
  assert.equal(resolveChatLinkNavigationTarget('src/main.ts', { workspacePath: 'relative/root' }), null)
  assert.equal(resolveChatLinkNavigationTarget('src/main.ts'), null)
  for (const href of ['#message-4', '?query=test', 'mailto:hello@example.com', 'javascript:void(0)', 'javascript:123', 'custom:123']) {
    assert.equal(resolveChatLinkNavigationTarget(href, { workspacePath: '/repo' }), null, href)
  }
  assert.deepEqual(resolveChatLinkNavigationTarget('https://example.com/src/main.ts:9', { workspacePath: '/repo' }), {
    kind: 'web', url: 'https://example.com/src/main.ts:9',
  })
})

test('chat link routing classifies Radius and Chromium destinations as internal splits', () => {
  const fileViewerUrl = buildRadiusCoreFileViewerPageUrl({
    filePath: '/repo/app/page.tsx',
    workspacePath: '/repo',
  })
  const internalUrls = [
    'radius://diffs/?projectPath=%2Frepo',
    'radius://settings/security',
    'chrome://downloads',
    'about:blank',
    fileViewerUrl,
  ]

  for (const url of internalUrls) {
    assert.deepEqual(resolveChatLinkNavigationTarget(url), {
      kind: 'internal-split',
      url: resolveInternalPageAlias(url),
    })
  }
})

test('chat link routing leaves fragments and unsupported schemes to their existing handlers', () => {
  for (const href of ['', '#message-4', 'mailto:hello@example.com', 'javascript:void(0)', 'relative/path']) {
    assert.equal(resolveChatLinkNavigationTarget(href), null)
  }
})

class FakeHandle extends EventTarget {
  constructor(readonly id: number, public url: string) { super() }

  start(url: string, isMainFrame = true) {
    this.dispatchEvent(Object.assign(new Event('did-start-navigation'), { url, isMainFrame }))
  }

  commit(url: string, isMainFrame = true) {
    if (isMainFrame) this.url = url
    this.dispatchEvent(Object.assign(new Event('did-navigate'), { url, isMainFrame }))
  }

  loadURL = (url: string) => {
    this.start(url)
    this.commit(url)
  }
}

function createTabRoutingHarness(options: {
  companion?: boolean
  companionUrl?: string
  splitResult?: number | null
} = {}) {
  const loadedUrls: Array<{ tabId: number; url: string }> = []
  const handles = new Map<number, FakeHandle>()
  const addHandle = (tabId: number, initialUrl = 'about:blank') => {
    const handle = new FakeHandle(tabId, initialUrl)
    const loadURL = handle.loadURL
    handle.loadURL = (url) => {
      loadedUrls.push({ tabId, url })
      loadURL(url)
    }
    handles.set(tabId, handle)
    return handle
  }
  addHandle(101)
  if (options.companion) addHandle(202, options.companionUrl ?? 'radius://diffs/')

  const calls = {
    switchTab: [] as Array<{ tabId: number; focusedCellId: string }>,
    splitExisting: [] as Array<{ tabId: number; anchorTabId: number }>,
    split: [] as Array<{ url: string; direction: 'right'; anchorTabId: number }>,
  }
  const state = createChatLinkNavigationState()
  const sourceLeaf = { kind: 'leaf' as const, id: 'source-cell', tabId: 101 }
  const root = options.companion
    ? {
        kind: 'split' as const,
        id: 'chat-split',
        axis: 'horizontal' as const,
        children: [
          sourceLeaf,
          { kind: 'leaf' as const, id: 'companion-cell', tabId: 202 },
        ],
      }
    : sourceLeaf
  const splitSlots = [{ root }]

  const deps: OpenChatLinkInTabsDeps<FakeHandle> = {
    tabs: [{ tabId: 101 }, ...(options.companion ? [{ tabId: 202 }] : [])],
    splitSlots,
    getWebContentsById: (tabId) => handles.get(tabId) ?? null,
    switchTab: async (tabId, { focusedCellId }) => {
      calls.switchTab.push({ tabId, focusedCellId })
    },
    splitTabWithTab: async (tabId, _direction, { anchorTabId }) => { calls.splitExisting.push({ tabId, anchorTabId }) },
    splitTabWithUrl: async (url, direction, { anchorTabId }) => {
      calls.split.push({ url, direction, anchorTabId })
      const tabId = options.splitResult === undefined ? 303 : options.splitResult
      if (tabId !== null) addHandle(tabId, url)
      return tabId
    },
  }

  const seedOwnedCompanion = async () => {
    const handle = handles.get(202)
    assert.ok(handle)
    const split = deps.splitTabWithUrl
    deps.splitTabWithUrl = async () => 202
    await openTarget({ kind: 'internal-split', url: handle.url }, deps, state)
    deps.splitTabWithUrl = split
    handle.start(handle.url)
    handle.commit(handle.url)
    return handle
  }

  return { calls, deps, handles, loadedUrls, splitSlots, state, seedOwnedCompanion }
}

async function openTarget(
  target: ChatLinkNavigationTarget,
  deps: OpenChatLinkInTabsDeps<FakeHandle>,
  state: ChatLinkNavigationState,
) {
  return openChatLinkInTabs({ sourceTabId: 101, target }, deps, state)
}

test('subagent tabs never replace a file companion and each child opens independently', async () => {
  const { calls, deps, state, loadedUrls, seedOwnedCompanion } = createTabRoutingHarness({ companion: true })
  await seedOwnedCompanion()
  await openTarget({ kind: 'internal-split', url: buildCodexSubagentPageUrl('parent', 'one') }, deps, state)
  await openTarget({ kind: 'internal-split', url: buildCodexSubagentPageUrl('parent', 'two') }, deps, state)
  assert.equal(calls.split.length, 2)
  assert.deepEqual(loadedUrls, [])
  assert.equal(state.ownedCompanionBySourceTabId.get(101)?.tabId, 202)
})

test('a restored subagent tab is focused without reloading its live transcript', async () => {
  const url = buildCodexSubagentPageUrl('parent', 'one', 'Child one')
  const { calls, deps, state, loadedUrls } = createTabRoutingHarness({ companion: true, companionUrl: url })
  await Promise.all([1, 2].map(() => openTarget({ kind: 'internal-split', url }, deps, state)))
  assert.deepEqual(calls.split, [])
  assert.equal(calls.switchTab.length, 2)
  assert.deepEqual(loadedUrls, [])
})

test('an existing child outside the source split is joined through the native split operation', async () => {
  const url = buildCodexSubagentPageUrl('parent', 'one')
  const { calls, deps, state } = createTabRoutingHarness({ companion: true, companionUrl: url })
  deps.splitSlots = [{ root: { kind: 'leaf', id: 'source-cell', tabId: 101 } }]
  await openTarget({ kind: 'internal-split', url }, deps, state)
  assert.deepEqual(calls.splitExisting, [{ tabId: 202, anchorTabId: 101 }])
  assert.deepEqual(calls.split, [])
})

test('web links from chat open in a split to the right of the source chat', async () => {
  const { calls, deps, state } = createTabRoutingHarness()
  const url = 'https://example.com/docs?q=radius#links'
  const target = resolveChatLinkNavigationTarget(url)
  assert.ok(target)

  assert.equal(await openTarget(target, deps, state), 303)
  assert.deepEqual(calls.split, [{ url, direction: 'right', anchorTabId: 101 }])
})

test('internal chat links create a split anchored to the source chat tab', async () => {
  const { calls, deps, state } = createTabRoutingHarness()

  const tabId = await openTarget({ kind: 'internal-split', url: 'radius://diffs/' }, deps, state)

  assert.equal(tabId, 303)
  assert.deepEqual(calls.split, [{
    url: 'radius://diffs/',
    direction: 'right',
    anchorTabId: 101,
  }])
  assert.equal(state.ownedCompanionBySourceTabId.get(101)?.tabId, 303)
})

test('internal chat links do not navigate an unrelated existing split pane', async () => {
  const { calls, deps, loadedUrls, state } = createTabRoutingHarness({
    companion: true,
    splitResult: null,
  })

  const tabId = await openTarget(
    { kind: 'internal-split', url: 'radius://files/?path=%2Frepo%2Fapp.ts' },
    deps,
    state,
  )

  assert.equal(tabId, null)
  assert.deepEqual(calls.switchTab, [])
  assert.deepEqual(loadedUrls, [])
  assert.deepEqual(calls.split, [{
    url: 'radius://files/?path=%2Frepo%2Fapp.ts',
    direction: 'right',
    anchorTabId: 101,
  }])
})

test('internal chat links reuse only a chat-owned companion split pane', async () => {
  const { calls, deps, loadedUrls, state, seedOwnedCompanion } = createTabRoutingHarness({ companion: true })
  await seedOwnedCompanion()

  const tabId = await openTarget(
    { kind: 'internal-split', url: 'radius://files/?path=%2Frepo%2Fapp.ts' },
    deps,
    state,
  )

  assert.equal(tabId, 202)
  assert.deepEqual(calls.switchTab, [{ tabId: 202, focusedCellId: 'companion-cell' }])
  assert.deepEqual(loadedUrls, [{ tabId: 202, url: 'radius://files/?path=%2Frepo%2Fapp.ts' }])
  assert.deepEqual(calls.split, [])
})

test('internal chat links stop owning a companion after the user repurposes it', async () => {
  const { calls, deps, loadedUrls, state, seedOwnedCompanion } = createTabRoutingHarness({
    companion: true,
    splitResult: null,
  })
  const companionHandle = await seedOwnedCompanion()
  companionHandle.url = 'https://example.com/repurposed'

  const tabId = await openTarget(
    { kind: 'internal-split', url: 'radius://files/?path=%2Frepo%2Fapp.ts' },
    deps,
    state,
  )

  assert.equal(tabId, null)
  assert.deepEqual(calls.switchTab, [])
  assert.deepEqual(loadedUrls, [])
  assert.equal(state.ownedCompanionBySourceTabId.has(101), false)
  assert.equal(calls.split.length, 1)
})

test('concurrent web links reuse the split created by the first click', async () => {
  const { calls, deps, handles, loadedUrls, splitSlots, state } = createTabRoutingHarness()
  let resolveSplit: ((tabId: number | null) => void) | null = null
  let markSplitStarted: (() => void) | null = null
  const splitStarted = new Promise<void>((resolve) => {
    markSplitStarted = resolve
  })
  deps.splitTabWithUrl = async (url, direction, { anchorTabId }) => {
    calls.split.push({ url, direction, anchorTabId })
    markSplitStarted?.()
    return new Promise<number | null>((resolve) => {
      resolveSplit = resolve
    })
  }

  const firstOpen = openTarget({ kind: 'web', url: 'https://example.com' }, deps, state)
  await splitStarted
  const secondOpen = openTarget(
    { kind: 'web', url: 'https://example.com/docs' },
    deps,
    state,
  )
  await Promise.resolve()
  assert.equal(calls.split.length, 1)

  const companionHandle = new FakeHandle(202, 'https://example.com/')
  companionHandle.loadURL = url => {
    loadedUrls.push({ tabId: 202, url })
    companionHandle.start(url)
    companionHandle.commit(url)
  }
  handles.set(202, companionHandle)
  splitSlots[0] = {
    root: {
      kind: 'split',
      id: 'chat-split',
      axis: 'horizontal',
      children: [
        { kind: 'leaf', id: 'source-cell', tabId: 101 },
        { kind: 'leaf', id: 'companion-cell', tabId: 202 },
      ],
    },
  }
  assert.ok(resolveSplit)
  resolveSplit(202)

  assert.deepEqual(await Promise.all([firstOpen, secondOpen]), [202, 202])
  assert.equal(calls.split.length, 1)
  assert.deepEqual(calls.switchTab, [{ tabId: 202, focusedCellId: 'companion-cell' }])
  assert.deepEqual(loadedUrls, [{ tabId: 202, url: 'https://example.com/docs' }])
})

test('web links reuse the pane after delayed commits and server redirects', async () => {
  const initialUrl = 'https://example.com/redirect'
  const { calls, deps, handles, state } = createTabRoutingHarness({
    companion: true,
    companionUrl: initialUrl,
  })
  const handle = handles.get(202)
  assert.ok(handle)
  deps.splitTabWithUrl = async (url, direction, { anchorTabId }) => {
    calls.split.push({ url, direction, anchorTabId })
    return 202
  }
  assert.equal(await openTarget({ kind: 'web', url: initialUrl }, deps, state), 202)
  handle.start(initialUrl)
  handle.commit('https://example.com/landing')

  const nextUrl = 'https://example.com/slow'
  handle.loadURL = url => { handle.start(url) }
  assert.equal(await openTarget({ kind: 'web', url: nextUrl }, deps, state), 202)
  assert.equal(handle.url, 'https://example.com/landing')
  handle.start('https://example.com/iframe', false)
  handle.commit('https://example.com/iframe', false)
  handle.commit(nextUrl)

  assert.equal(await openTarget({ kind: 'web', url: 'https://example.com/third' }, deps, state), 202)
  assert.equal(calls.split.length, 1)
  assert.equal(calls.switchTab.length, 2)
})

test('a user navigation releases pane ownership before it commits', async () => {
  const { calls, deps, loadedUrls, state, seedOwnedCompanion } = createTabRoutingHarness({ companion: true })
  const handle = await seedOwnedCompanion()
  handle.start('https://example.com/manual')

  const url = 'https://example.com/next'
  assert.equal(await openTarget({ kind: 'web', url }, deps, state), 303)
  assert.deepEqual(calls.split, [{ url, direction: 'right', anchorTabId: 101 }])
  assert.deepEqual(loadedUrls, [])
})

test('chat link routing is wired through chat surfaces, internal chat pages, and the host bridge', () => {
  const readSource = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')
  const chatSurface = readSource('src/renderer/features/chat/components/chat-surface.tsx')
  const toolHost = readSource('src/renderer/features/chat/components/browser-shell-tool-host-provider.tsx')
  const internalChat = readSource('src/renderer/internal-pages/chat/main.tsx')
  const bridge = readSource('src/renderer/features/tabs/hooks/chat-command-bridge.ts')
  const tabsContext = readSource('src/renderer/features/tabs/context/tabs-context.tsx')
  const routingService = readSource('src/renderer/features/tabs/runtime/renderer-chat-link-navigation-service.ts')

  assert.match(chatSurface, /<ChatLinkNavigationBoundary>/)
  assert.match(internalChat, /onOpenLink: handleOpenLink/)
  assert.match(toolHost, /resolveChatLinkNavigationTarget\(href, \{ workspacePath \}\)/)
  assert.match(toolHost, /const normalizeMarkdownHref[\s\S]*?resolveChatFileReference\(href, \{ workspacePath \}\)/)
  assert.match(toolHost, /const fileLinkFromMarkdownHref[\s\S]*?resolveChatFileReference\(href, \{ workspacePath \}\)/)
  assert.match(toolHost, /buildRadiusCoreFileViewerPageUrl\(\{[\s\S]*?filePath,[\s\S]*?workspacePath:/)
  assert.match(readSource('src/renderer/internal-pages/chat/use-chat-page-bridge.ts'), /type: 'open-link'/)
  assert.match(readSource('src/renderer/internal-pages/chat/subagent-internal-page.tsx'), /type: 'open-link'/)
  assert.match(bridge, /const sourceTabId = getTab\(\)\?\.tabId \?\? null/)
  const url = 'https://example.com/docs'
  assert.deepEqual(toChatPageCommand({ type: 'open-link', target: { kind: 'web', url } }),
    { type: 'open-link', target: resolveChatLinkNavigationTarget(url) })
  assert.equal(toChatPageCommand({ type: 'open-link', target: { kind: 'internal-split', url } }), null)
  assert.match(tabsContext, /rendererChatLinkNavigationService\.openChatLink/)
  assert.match(routingService, /openChatLinkInTabs\(request/)
  assert.match(routingService, /binding\.source\.getSnapshot\(\)\.splitLayout\.slots/)
})
