import assert from 'node:assert/strict'
import test from 'node:test'

import {
  dispatchNativeBrowserShellIntent,
  type NativeBrowserShellCommandActions,
  type NativeBrowserShellIntentEffects,
} from '../../src/renderer/features/native-shell/native-browser-shell-intents.ts'
import {
  NativeBrowserShellMainRendererGeometryController,
  NativeBrowserShellViewportGeometryController,
} from '../../src/shared/native-shell/viewport-geometry-controller.ts'
import {
  nativeBrowserShellClearableTabIds,
  selectNativeBrowserShellState,
  type NativeBrowserShellSnapshotInput,
} from '../../src/renderer/features/native-shell/native-browser-shell-state.ts'
import { parseNativeBrowserShellIntent } from '../../src/shared/native-shell/intents.ts'
import { sanitizeNativeBrowserShellState } from '../../src/shared/native-shell/sanitize.ts'
import {
  NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
  type NativeBrowserShellGeometry,
  type NativeBrowserShellIntent,
} from '../../src/shared/native-shell/contracts.ts'

test('pending group naming reaches the native projection without changing emoji-only names', () => {
  const { input } = nativeShellTestState()
  const group = { id: 'naming', name: '🧑🏽‍🚀', tabIds: [input.tabs[0].tabId], collapsed: true, createdAt: 1, nameGeneration: 2 }
  for (const loading of [true, false]) {
    const state = sanitizeNativeBrowserShellState(selectNativeBrowserShellState({ ...input,
      tabGroupSections: [{ ...group, ...(loading ? { nameLoading: true } : {}) }],
    }))
    assert.equal(state.tabGroups[0].name, '🧑🏽‍🚀')
    assert.equal(state.tabGroups[0].nameLoading, loading ? true : undefined)
    assert.equal(state.tabGroups[0].nameGeneration, 2)
  }
})

test('a refused move preserves rejection diagnostics and only a successful retry acknowledges revisions', async () => {
  const { state, tabs } = nativeShellTestState()
  const originalOrder = tabs.map(tab => tab.tabId)
  const moves: unknown[] = []
  let committed = false
  const actions = {
    tabs, tabGroups: [], tabSlots: [],
    moveTabToSidebarSlot: async (...args: unknown[]) => {
      moves.push(args)
      return committed ? { acceptedRevision: 20, acceptedLayoutRevision: 9 } : null
    },
  } as unknown as NativeBrowserShellCommandActions
  const intent = {
    protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION, shellId: state.shellId,
    sourceRevision: state.revision, sourceNativeRevision: state.nativeRevision,
    sourceNativeLayoutRevision: state.nativeLayoutRevision, commandId: 'refused-move',
    action: 'reorder-tab', tabId: 2, tabIds: [2], targetTabId: 3,
    targetPosition: 'after', index: 2, targetGroupId: null, targetGroupTabIndex: null,
    targetPinned: false, targetPinnedIndex: null,
  } as const
  const effects = {} as NativeBrowserShellIntentEffects
  const refused = await dispatchNativeBrowserShellIntent({ state, actions, effects, intent: { ...intent, tabIds: [2] } })
  assert.deepEqual(refused, { status: 'rejected', acceptedRevision: null,
    acceptedLayoutRevision: null, message: 'The tab move was not committed.' })
  assert.deepEqual(tabs.map(tab => tab.tabId), originalOrder)
  assert.equal(moves.length, 1, 'do not automatically replay a stale drag')
  committed = true
  const retry = await dispatchNativeBrowserShellIntent({ state, actions, effects,
    intent: { ...intent, commandId: 'retry-move', sourceNativeRevision: 19, tabIds: [2] } })
  assert.equal(retry.status, 'accepted')
  assert.equal(retry.acceptedRevision, 20)
  assert.equal(retry.acceptedLayoutRevision, 9)
  assert.equal(moves.length, 2)
})

test('unavailable permission prompts remain rejected with diagnostics, not falsely accepted', async () => {
  const { state, tabs } = nativeShellTestState()
  const toolbar = { ...state.splitPaneToolbars[0], permissionPromptId: 'permission-test' }
  assert.ok(toolbar.tabId)
  let attempts = 0
  const input = {
    state: { ...state, splitPaneToolbars: [toolbar] },
    actions: { tabs, tabGroups: [], tabSlots: [] } as unknown as NativeBrowserShellCommandActions,
    effects: {
      openPermissionPrompt: async () => { attempts++; return false },
    } as unknown as NativeBrowserShellIntentEffects,
    intent: {
      protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
      commandId: 'unavailable-permission',
      shellId: state.shellId,
      sourceRevision: state.revision,
      sourceNativeRevision: state.nativeRevision,
      sourceNativeLayoutRevision: state.nativeLayoutRevision,
      action: 'open-permission-prompt',
      tabId: toolbar.tabId,
      cellId: toolbar.cellId,
      promptId: 'permission-test',
      anchorRect: { x: 1, y: 2, width: 24, height: 24 },
    } as const,
  }
  const outcome = await dispatchNativeBrowserShellIntent(input)
  assert.equal(outcome.status, 'rejected')
  assert.equal(outcome.message, 'The permission prompt could not be opened.')
  assert.equal(outcome.acceptedRevision, null)
  assert.equal(attempts, 1)

  const stale = await dispatchNativeBrowserShellIntent({
    ...input, intent: { ...input.intent, promptId: 'expired-permission' },
  })
  assert.equal(stale.status, 'rejected')
  assert.equal(stale.message, 'The permission prompt is no longer available.')
  assert.equal(attempts, 1)
})

test('chat activity survives the native snapshot and sanitization independently of rasterized favicons', () => {
  const { input } = nativeShellTestState()
  for (const status of ['streaming', 'done', undefined] as const) {
    const state = sanitizeNativeBrowserShellState(selectNativeBrowserShellState({
      ...input,
      tabs: input.tabs.map((tab, index) => index === 1 ? { ...tab, faviconStatus: status } : tab),
    }))
    assert.equal(state.tabs[1]?.faviconStatus, status)
    assert.deepEqual(state.tabs[1]?.favicons, ['data:image/png;base64,two'])
    assert.equal(state.tabs[1]?.loading, false, 'agent activity is not document loading')
    assert.equal(state.tabs[0]?.faviconStatus, undefined, 'do not animate unrelated tabs')
  }
  assert.equal(sanitizeNativeBrowserShellState({
    tabs: [{ tabId: 1, faviconStatus: 'anything-else' }],
  }).tabs[0]?.faviconStatus, undefined)
})

test('chat indicators survive renderer projection, IPC sanitization and native JSON serialization', () => {
  const { input } = nativeShellTestState()
  for (const pullRequest of ['open', 'draft', 'merged', 'closed', 'pending', 'failed', 'blocked', 'ready', 'queued', 'unknown', null] as const) {
    const chatIndicators = { worktree: true, pullRequest, pullRequestCount: pullRequest ? 1 : 0, tooltip: 'Worktree · feature\nPR #1302' }
    const projected = selectNativeBrowserShellState({
      ...input,
      tabs: input.tabs.map((tab, index) => index === 1 ? { ...tab, chatIndicators } : tab),
    })
    const state = JSON.parse(JSON.stringify(sanitizeNativeBrowserShellState(projected)))
    assert.deepEqual(state.tabs[1].chatIndicators, chatIndicators)
    assert.equal(state.tabs[0].chatIndicators, undefined, 'unrelated tabs stay unannotated')
    assert.deepEqual(state.tabs.map((tab: { tabId: number }) => tab.tabId), input.tabs.map(tab => tab.tabId))
  }
})

test('chat indicator validation rejects malformed containers and bounds native fields', () => {
  const sanitize = (chatIndicators: unknown) => sanitizeNativeBrowserShellState({
    tabs: [{ tabId: 1, chatIndicators }],
  }).tabs[0]?.chatIndicators
  for (const value of [undefined, null, false, 'ready', 1, []]) assert.equal(sanitize(value), undefined)
  assert.deepEqual(sanitize({ worktree: 'true', pullRequest: 'future-state', pullRequestCount: -1, tooltip: 12, extra: 'drop me' }), {
    worktree: false, pullRequest: 'unknown', pullRequestCount: 0, tooltip: '',
  })
  assert.deepEqual(sanitize({ worktree: true }), { worktree: true, pullRequest: null, pullRequestCount: 0, tooltip: '' })
  assert.equal(sanitize({ pullRequest: 'unknown', pullRequestState: 'draft' })?.pullRequestState, 'draft')
  assert.equal(sanitize({ pullRequest: 'unknown', pullRequestState: 'ready' })?.pullRequestState, undefined)
  assert.equal(sanitize({ pullRequestState: 'draft' })?.pullRequestState, undefined)
  for (const count of [NaN, Infinity, 1.5, '2']) assert.equal(sanitize({ pullRequestCount: count })?.pullRequestCount, 0)
  assert.equal(sanitize({ pullRequestCount: Number.MAX_SAFE_INTEGER })?.pullRequestCount, 1_000)
  assert.equal(sanitize({ tooltip: 'a'.repeat(4_000) })?.tooltip.length, 2_000)
})

test('restored and navigating tabs use Chromium page-cache pixels before favicon URLs are announced', () => {
  const { input } = nativeShellTestState()
  const pageUrl = 'https://pinned.example/page'
  const savedIcon = 'data:image/png;base64,saved'
  const freshIcon = 'data:image/png;base64,fresh'
  for (const loading of [false, true]) {
    for (const pinned of [false, true]) {
      const project = (url: string, favicons: string[]) => selectNativeBrowserShellState({
        ...input,
        tabs: [nativeShellTestTab(1, { url, pinned, loading, favicons })],
        resolveFavicon: key => key === pageUrl ? savedIcon : key === 'fresh-icon' ? freshIcon : undefined,
      }).tabs[0]?.favicons
      assert.deepEqual(project(pageUrl, []), [savedIcon])
      assert.deepEqual(project(pageUrl, ['fresh-icon']), [freshIcon], 'fresh page favicon wins')
      assert.deepEqual(project('https://other.example/', []), [], 'do not carry an old icon across navigation')
    }
  }
})

test('native tab snapshots show link destinations before page titles arrive', () => {
  const { input } = nativeShellTestState()
  const loadingTab = nativeShellTestTab(1, {
    url: 'https://www.example.com/article', title: '', loading: true,
  })
  const project = (tab: typeof loadingTab) => sanitizeNativeBrowserShellState(
    selectNativeBrowserShellState({ ...input, tabs: [tab] }),
  ).tabs[0]

  assert.equal(project(loadingTab)?.title, 'example.com/article')
  assert.equal(project({ ...loadingTab, url: 'https://example.org/redirected' })?.title, 'example.org/redirected')
  assert.equal(project({ ...loadingTab, title: 'Article', loading: false })?.title, 'Article')
  assert.equal(project({ ...loadingTab, loading: false })?.title, 'example.com/article', 'untitled pages keep their destination after loading')
  assert.equal(project({ ...loadingTab, displayTitle: 'My link', displayTitleSource: 'user' })?.title, 'My link')
})

test('native browser shell state rejects invalid tab identities and caps untrusted strings', () => {
  const state = sanitizeNativeBrowserShellState({
    shellId: 's'.repeat(300),
    profileName: 'p'.repeat(200),
    accentColor: '#123456-with-extra-data',
    sidebarCollapsed: true,
    activeTabId: -4,
    sidebarWidth: 9_999,
    sidebarMinimumWidth: 212,
    contentFullscreenWebContentsId: 42,
    browserContentHidden: false,
    tabs: [
      { tabId: -1, title: 'invalid' },
      {
        tabId: 42,
        title: 't'.repeat(1_200),
        url: 'https://example.com',
        active: true,
        pinned: false,
        loading: true,
        audible: true,
        muted: false,
        favicons: ['https://example.com/favicon.ico'],
      },
    ],
    tabGroups: [{
      id: 'group-1',
      name: 'Research',
      tabIds: [42, -1],
      collapsed: true,
      pinned: false,
    }],
    splitLayout: {
      slots: [{
        id: 'slot-1',
        root: {
          kind: 'split',
          id: 'split-1',
          axis: 'horizontal',
          children: [
            { kind: 'leaf', id: 'cell-1', tabId: 42 },
            { kind: 'leaf', id: '', tabId: -2 },
          ],
        },
      }],
      activeSlotId: 'slot-1',
      focusedCellId: 'cell-1',
    },
  })

  assert.equal(state.protocolVersion, NATIVE_BROWSER_SHELL_PROTOCOL_VERSION)
  assert.equal(state.revision, 0)
  assert.equal(state.shellId.length, 256)
  assert.equal(state.profileName.length, 160)
  assert.equal(state.accentColor.length, 16)
  assert.equal(state.sidebarCollapsed, true)
  assert.equal(state.activeTabId, null)
  assert.equal(state.sidebarWidth, 600)
  assert.equal(state.sidebarMinimumWidth, 212)
  assert.equal(state.contentFullscreen, true)
  assert.equal(state.nativeSplitControlEnabled, false)
  assert.deepEqual(state.singlePaneLayout, {
    layoutRevision: 0,
    enabled: false,
    targetWebContentsId: null,
    bookmarksVisible: false,
    extensionToolbarVisible: false,
    extensionActions: [],
    terminalActionVisible: false,
    terminalActionEnabled: false,
    diffActionVisible: false,
    diffActionEnabled: false,
    pwaInstallActionVisible: false,
    pwaInstallActionEnabled: false,
    pwaInstallAppName: null,
    bookmarkActionVisible: false,
    bookmarkActionEnabled: false,
    bookmarkActionBookmarked: false,
    permissionPromptHost: null,
    permissionPromptId: null,
    permissionPromptKind: null,
    siteMenuVisible: false,
    siteActionEnabled: false,
    siteActionMenuOpen: false,
    siteActionPrivateBrowsing: false,
  })
  assert.equal(state.projectsCollapsed, false)
  assert.deepEqual(state.tabSections, [])
  assert.equal(state.tabs.length, 1)
  assert.equal(state.tabs[0]?.tabId, 42)
  assert.equal(state.tabs[0]?.title.length, 1_000)
  assert.equal(state.tabs[0]?.audible, true)
  assert.equal(state.tabs[0]?.canGoBack, false)
  assert.equal(state.tabs[0]?.canGoForward, false)
  assert.deepEqual(state.tabs[0]?.favicons, ['https://example.com/favicon.ico'])
  assert.deepEqual(state.tabGroups[0]?.tabIds, [42])
  assert.equal(state.splitLayout.slots[0]?.root.kind, 'split')
})

function nativeShellTestTab(
  tabId: number,
  overrides: Partial<NativeBrowserShellSnapshotInput['tabs'][number]> = {},
): NativeBrowserShellSnapshotInput['tabs'][number] {
  return {
    tabId,
    openerTabId: -1,
    webContentsId: tabId,
    browserTabId: tabId,
    browserOpenerTabId: -1,
    browserWindowId: 1,
    url: `https://example.com/${tabId}`,
    title: `Tab ${tabId}`,
    active: false,
    pinned: false,
    highlighted: false,
    groupId: -1,
    frozen: false,
    discarded: false,
    needsAttention: false,
    autoDiscardable: true,
    audible: false,
    muted: false,
    mediaCapture: {
      capturingAudio: false,
      capturingVideo: false,
      capturingTab: false,
      capturingWindow: false,
      capturingDisplay: false,
      beingMirrored: false,
      beingCaptured: false,
    },
    loading: false,
    loadProgress: 1,
    canGoBack: false,
    canGoForward: false,
    devToolsOpened: false,
    favicons: [],
    ...overrides,
  }
}

function nativeShellTestState() {
  const tabs = [
    nativeShellTestTab(1, { pinned: true }),
    nativeShellTestTab(2, { displayTitle: 'Project chat', favicons: ['favicon:2'] }),
    nativeShellTestTab(3),
  ]
  const group: NativeBrowserShellSnapshotInput['tabGroupSections'][number] = {
    id: 'group-1',
    name: 'Worktree',
    tabIds: [2],
    collapsed: false,
    createdAt: 1,
    pinned: true,
    kind: 'project-chat',
    managed: true,
    // Real project ids are derived from the root path; worktree ancestry is resolved through them.
    projectId: 'project:%2Frepo%2Fworktree',
    workspaceKind: 'worktree',
  }
  const input: NativeBrowserShellSnapshotInput = {
    activeTabId: 2,
    accentColor: '#123456',
    legacyCollapsedSectionIds: new Set(['pinned-tab-groups', 'project:%2Frepo']),
    dark: true,
    profileName: 'Test',
    projectsById: {
      'project:%2Frepo%2Fworktree': {
        id: 'project:%2Frepo%2Fworktree',
        kind: 'worktree',
        label: 'Worktree',
        rootPath: '/repo/worktree',
        sourceProjectPath: '/repo',
      },
    },
    resolveFavicon: (favicon) => favicon === 'favicon:2' ? 'data:image/png;base64,two' : undefined,
    shellId: 'shell-1',
    sidebarCollapsed: false,
    legacySidebarWidth: 240,
    sidebarMinimumWidth: 212,
    contentFullscreenWebContentsId: null,
    browserContentHidden: false,
    nativeSplitControlEnabled: true,
    addressBarPresentation: {
      tabId: 2,
      url: 'https://example.com/project',
      displayTitle: null,
      displaySubtitle: null,
      displayPathLabel: 'Project chat',
      displayPathLabelTrailingSlash: false,
      loading: false,
      loadProgress: 1,
      zoomPercent: null,
      zoomSequence: null,
      zoomCommand: null,
      zoomOccurredAtMs: null,
    },
    singlePaneLayout: {
      layoutRevision: 3,
      enabled: false,
      targetWebContentsId: null,
      bookmarksVisible: false,
    extensionToolbarVisible: false,
      extensionActions: [],
      terminalActionVisible: false,
      terminalActionEnabled: false,
      diffActionVisible: false,
      diffActionEnabled: false,
      pwaInstallActionVisible: false,
      pwaInstallActionEnabled: false,
      pwaInstallAppName: null,
      bookmarkActionVisible: false,
      bookmarkActionEnabled: false,
      bookmarkActionBookmarked: false,
      siteMenuVisible: false,
    },
    splitPaneToolbars: [{
      presentationRevision: 2,
      cellId: 'cell-2',
      tabId: 2,
      bookmarksVisible: false,
      viewportHostingEligible: true,
      addressBarPresentation: {
        tabId: 2,
        url: 'https://example.com/project',
        displayTitle: null,
        displaySubtitle: null,
        displayPathLabel: 'Project chat',
        displayPathLabelTrailingSlash: false,
        loading: false,
        loadProgress: 1,
        zoomPercent: null,
        zoomSequence: null,
        zoomCommand: null,
        zoomOccurredAtMs: null,
      },
      extensionToolbarVisible: false,
      extensionActions: [],
      terminalActionVisible: false,
      terminalActionEnabled: false,
      diffActionVisible: false,
      diffActionEnabled: false,
      pwaInstallActionVisible: false,
      pwaInstallActionEnabled: false,
      pwaInstallAppName: null,
      bookmarkActionVisible: true,
      bookmarkActionEnabled: true,
      bookmarkActionBookmarked: false,
      permissionPromptHost: null,
      permissionPromptId: null,
      permissionPromptKind: null,
      siteMenuVisible: true,
      siteActionEnabled: true,
      siteActionMenuOpen: false,
      siteActionPrivateBrowsing: false,
      splitActionVisible: true,
      splitActionEnabled: true,
      closeSplitVisible: true,
      closeSplitEnabled: true,
    }],
    splitLayout: {
      slots: [{
        id: 'slot-2-3',
        root: {
          kind: 'split',
          id: 'split-2-3',
          axis: 'horizontal',
          children: [
            { kind: 'leaf', id: 'cell-2', tabId: 2 },
            { kind: 'leaf', id: 'cell-3', tabId: 3 },
          ],
          sizes: [0.4, 0.6],
        },
      }],
      activeSlotId: 'slot-2-3',
      focusedCellId: 'cell-2',
    },
    tabGroupSections: [group],
    tabs,
    workspaceRevision: 17,
    nativeRevision: 13,
    nativeLayoutRevision: 5,
  }
  return { group, input, state: selectNativeBrowserShellState(input), tabs }
}

test('sidebar new-tab search, extensions, and bookmark library retain identity and do not require a page toolbar', async () => {
  const { state: before, tabs } = nativeShellTestState()
  const calls: string[] = []
  const state = { ...before, singlePaneLayout: { ...before.singlePaneLayout,
    enabled: true, targetWebContentsId: 2, bookmarksVisible: false }, splitPaneToolbars: [] }
  const actions = { tabs, addTab: async (url: string) => { calls.push(url); return 9 } } as unknown as NativeBrowserShellCommandActions
  const effects = { openNewTabSearch: async () => { calls.push('search'); return true },
    executeBookmarkBarCommand: async () => { calls.push('bookmarks'); return true } } as unknown as NativeBrowserShellIntentEffects
  const dispatch = (action: string, fields = {}) => dispatchNativeBrowserShellIntent({ actions, effects, state,
    intent: { protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION, shellId: state.shellId,
      commandId: action, sourceRevision: state.revision, sourceNativeRevision: state.nativeRevision,
      sourceNativeLayoutRevision: state.nativeLayoutRevision, action, ...fields } as NativeBrowserShellIntent })
  assert.equal((await dispatch('new-tab')).status, 'accepted')
  assert.deepEqual(calls, ['search'])
  assert.equal((await dispatch('open-extensions', { tabId: 2 })).status, 'accepted')
  assert.equal((await dispatch('open-extensions', { tabId: 3 })).status, 'rejected')
  assert.equal((await dispatch('bookmark-bar-command', { tabId: 2, cellId: null, bookmarkId: null, command: 'manage-bookmarks' })).status, 'accepted')
  assert.equal((await dispatch('bookmark-bar-command', { tabId: 2, cellId: null, bookmarkId: null, command: 'delete' })).status, 'rejected')
  assert.deepEqual(calls, ['search', 'chrome://extensions', 'bookmarks'])
})

test('native sanitizer preserves inactive split-pane site, permission, PWA, terminal, Diff, and Chat semantics', () => {
  const { input } = nativeShellTestState()
  const focusedToolbar = input.splitPaneToolbars[0]!
  const state = sanitizeNativeBrowserShellState({
    ...input,
    splitPaneToolbars: [
      focusedToolbar,
      {
        ...focusedToolbar,
        cellId: 'cell-3',
        tabId: 3,
        addressBarPresentation: {
          ...focusedToolbar.addressBarPresentation,
          tabId: 3,
          url: 'https://inactive.example.test/',
        },
        permissionPromptHost: 'inactive.example.test',
        permissionPromptId: 'permission-inactive',
        permissionPromptKind: 'camera',
        siteMenuVisible: true,
        siteActionEnabled: true,
        siteActionMenuOpen: true,
        siteActionPrivateBrowsing: true,
        pwaInstallActionVisible: true,
        pwaInstallActionEnabled: true,
        pwaInstallAppName: 'Inactive App',
        terminalActionVisible: true,
        terminalActionEnabled: true,
        diffActionVisible: true,
        diffActionEnabled: true,
      },
    ],
  })
  const inactiveToolbar = state.splitPaneToolbars.find((toolbar) => toolbar.cellId === 'cell-3')

  assert.equal(inactiveToolbar?.permissionPromptHost, 'inactive.example.test')
  assert.equal(inactiveToolbar?.permissionPromptId, 'permission-inactive')
  assert.equal(inactiveToolbar?.permissionPromptKind, 'camera')
  assert.equal(inactiveToolbar?.siteMenuVisible, true)
  assert.equal(inactiveToolbar?.siteActionEnabled, true)
  assert.equal(inactiveToolbar?.siteActionMenuOpen, false)
  assert.equal(inactiveToolbar?.siteActionPrivateBrowsing, true)
  assert.equal(inactiveToolbar?.pwaInstallActionVisible, true)
  assert.equal(inactiveToolbar?.pwaInstallActionEnabled, true)
  assert.equal(inactiveToolbar?.pwaInstallAppName, 'Inactive App')
  assert.equal(inactiveToolbar?.terminalActionVisible, true)
  assert.equal(inactiveToolbar?.terminalActionEnabled, true)
  assert.equal(inactiveToolbar?.diffActionVisible, true)
  assert.equal(inactiveToolbar?.diffActionEnabled, true)
})

test('native sidebar snapshot selector is deterministic and preserves ownership boundaries', () => {
  const { input, state, tabs } = nativeShellTestState()

  assert.equal(state.revision, 17)
  assert.equal(state.nativeRevision, 13)
  assert.equal(state.nativeLayoutRevision, 5)
  assert.equal(state.activeTabId, 2)
  assert.equal(state.projectsCollapsed, true)
  assert.equal(state.nativeSplitControlEnabled, true)
  assert.deepEqual(state.singlePaneLayout, input.singlePaneLayout)
  assert.deepEqual(state.splitPaneToolbars, input.splitPaneToolbars)
  assert.deepEqual(state.addressBarPresentation, input.addressBarPresentation)
  assert.equal(state.tabs[1]?.title, 'Project chat')
  assert.deepEqual(state.tabs[1]?.favicons, ['data:image/png;base64,two'])
  assert.equal(state.tabGroups[0]?.managed, true)
  assert.equal(state.tabSections[0]?.id, 'project:%2Frepo')
  assert.equal(state.tabSections[0]?.collapsed, true)
  assert.deepEqual(state.splitLayout.slots[0]?.root, {
    kind: 'split',
    id: 'split-2-3',
    axis: 'horizontal',
    children: [
      { kind: 'leaf', id: 'cell-2', tabId: 2 },
      { kind: 'leaf', id: 'cell-3', tabId: 3 },
    ],
    sizes: [0.4, 0.6],
  })
  assert.deepEqual(nativeBrowserShellClearableTabIds(tabs, input.tabGroupSections), [3])
})

test('native sanitizer accepts only complete page-zoom events', () => {
  const { input } = nativeShellTestState()
  const complete = sanitizeNativeBrowserShellState({
    ...input,
    addressBarPresentation: {
      ...input.addressBarPresentation,
      zoomPercent: 125,
      zoomSequence: 9,
      zoomCommand: 'in',
      zoomOccurredAtMs: 1_788_552_000_000,
    },
  })
  assert.deepEqual(
    {
      zoomPercent: complete.addressBarPresentation.zoomPercent,
      zoomSequence: complete.addressBarPresentation.zoomSequence,
      zoomCommand: complete.addressBarPresentation.zoomCommand,
      zoomOccurredAtMs: complete.addressBarPresentation.zoomOccurredAtMs,
    },
    {
      zoomPercent: 125,
      zoomSequence: 9,
      zoomCommand: 'in',
      zoomOccurredAtMs: 1_788_552_000_000,
    },
  )

  const partial = sanitizeNativeBrowserShellState({
    ...input,
    addressBarPresentation: {
      ...input.addressBarPresentation,
      zoomPercent: 125,
      zoomSequence: 10,
      zoomCommand: 'in',
      zoomOccurredAtMs: Number.NaN,
    },
  })
  assert.deepEqual(
    {
      zoomPercent: partial.addressBarPresentation.zoomPercent,
      zoomSequence: partial.addressBarPresentation.zoomSequence,
      zoomCommand: partial.addressBarPresentation.zoomCommand,
      zoomOccurredAtMs: partial.addressBarPresentation.zoomOccurredAtMs,
    },
    {
      zoomPercent: null,
      zoomSequence: null,
      zoomCommand: null,
      zoomOccurredAtMs: null,
    },
  )
})

test('native sidebar snapshot preserves semantic toolbar occupancy without renderer coordinates', () => {
  const { input } = nativeShellTestState()
  const state = selectNativeBrowserShellState({
    ...input,
    legacySidebarWidth: 240,
    singlePaneLayout: {
      layoutRevision: 4,
      enabled: true,
      targetWebContentsId: 2,
      bookmarksVisible: false,
      extensionToolbarVisible: true,
      terminalActionVisible: true,
      terminalActionEnabled: true,
      diffActionVisible: true,
      diffActionEnabled: true,
      pwaInstallActionVisible: true,
      pwaInstallActionEnabled: true,
      pwaInstallAppName: 'Radius Test App',
      bookmarkActionVisible: false,
      bookmarkActionEnabled: false,
      bookmarkActionBookmarked: false,
      permissionPromptHost: null,
      permissionPromptId: null,
      permissionPromptKind: null,
      siteMenuVisible: true,
      siteActionEnabled: false,
      siteActionMenuOpen: false,
      siteActionPrivateBrowsing: false,
    },
  })

  assert.deepEqual(state.singlePaneLayout, {
    layoutRevision: 4,
    enabled: true,
    targetWebContentsId: 2,
    bookmarksVisible: false,
    extensionToolbarVisible: true,
      extensionActions: [],
      terminalActionVisible: true,
      terminalActionEnabled: true,
      diffActionVisible: true,
      diffActionEnabled: true,
      pwaInstallActionVisible: true,
      pwaInstallActionEnabled: true,
      pwaInstallAppName: 'Radius Test App',
    bookmarkActionVisible: false,
    bookmarkActionEnabled: false,
    bookmarkActionBookmarked: false,
    permissionPromptHost: null,
    permissionPromptId: null,
    permissionPromptKind: null,
    siteMenuVisible: true,
    siteActionEnabled: false,
    siteActionMenuOpen: false,
    siteActionPrivateBrowsing: false,
  })
  assert.deepEqual(
    selectNativeBrowserShellState({ ...input, sidebarCollapsed: true }).singlePaneLayout,
    input.singlePaneLayout,
  )
})

test('native geometry controller fences stale layouts and releases a replaced viewport target once its tab closes', () => {
  const batches: Array<Array<{
    webContentsHandleId: number
    bounds: Record<string, number>
    visible: boolean
  }>> = []
  const controller = new NativeBrowserShellViewportGeometryController({
    setBrowserTabViewports: (viewports) => {
      batches.push(viewports.map((viewport) => ({ ...viewport })))
      return true
    },
  })
  const { state: baseState } = nativeShellTestState()
  const state = {
    ...baseState,
    singlePaneLayout: {
      ...baseState.singlePaneLayout,
      layoutRevision: 8,
      enabled: true,
      targetWebContentsId: 2,
      bookmarksVisible: false,
      extensionToolbarVisible: false,
      terminalActionVisible: false,
      terminalActionEnabled: false,
      diffActionVisible: false,
      siteMenuVisible: true,
    },
  }
  const geometry = {
    protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
    shellId: state.shellId,
    layoutRevision: 8,
    nativeLayoutRevision: state.nativeLayoutRevision,
    sequence: 11,
    enabled: true,
    targetWebContentsId: 2,
    windowContentBounds: { x: 0, y: 0, width: 1200, height: 800 },
    mainRendererFrame: { x: 240, y: 0, width: 960, height: 800 },
    sidebarFrame: { x: 0, y: 0, width: 240, height: 800 },
    browserCardFrame: { x: 246, y: 6, width: 948, height: 788 },
    toolbarFrame: { x: 246, y: 6, width: 948, height: 38 },
    addressBarFrame: { x: 252, y: 9, width: 936, height: 31 },
    omniboxActivationFrame: null,
    splitControlFrame: null,
    tearOutTargetLayout: null,
    bookmarksFrame: null,
    viewportRect: { x: 246, y: 44, width: 948, height: 750 },
    splitViewports: [],
    viewportVisibilityAuthoritative: true,
    managedViewportTargetWebContentsIds: [2],
    visibleViewportTargetWebContentsIds: [2],
  } satisfies NativeBrowserShellGeometry

  assert.equal(controller.receive(geometry, state), 'applied')
  assert.deepEqual(batches.at(-1), [{
    webContentsHandleId: 2,
    bounds: geometry.viewportRect,
    visible: true,
    cornerRadii: [0, 0, 10, 10],
  }])
  assert.equal(controller.receive(geometry, state), 'ignored')

  const fullPage = { ...geometry, sequence: 12, toolbarFrame: null, viewportRect: geometry.browserCardFrame }
  assert.equal(controller.receive(fullPage, state), 'applied')
  assert.deepEqual(batches.at(-1), [{
    webContentsHandleId: 2, bounds: geometry.browserCardFrame,
    visible: true, cornerRadii: [10, 10, 10, 10],
  }])

  const nextState = {
    ...state,
    singlePaneLayout: {
      ...state.singlePaneLayout,
      layoutRevision: 9,
      targetWebContentsId: 3,
    },
  }
  // Until AppKit sends geometry for the new target, the previous pane keeps its
  // accepted presentation (tearing it down would flash an empty frame)...
  const batchCount = batches.length
  assert.equal(controller.reconcile(nextState), 'pending')
  assert.equal(batches.length, batchCount)
  // ...but only while its tab still exists: a closed tab is revoked at once.
  const closedState = { ...nextState, tabs: nextState.tabs.filter((tab) => tab.tabId !== 2) }
  assert.equal(controller.reconcile(closedState), 'pending')
  assert.deepEqual(batches.at(-1), [])
})

test('native geometry cleanup tolerates a holder destroyed after its last applied frame', () => {
  let destroyed = false
  const controller = new NativeBrowserShellViewportGeometryController({
    setBrowserTabViewports: () => {
      if (destroyed) throw new Error('Object has been destroyed')
      return true
    },
  })
  const { state: baseState } = nativeShellTestState()
  const state = {
    ...baseState,
    singlePaneLayout: {
      ...baseState.singlePaneLayout,
      layoutRevision: 8,
      enabled: true,
      targetWebContentsId: 2,
    },
  }
  assert.equal(controller.receive({
    protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
    shellId: state.shellId,
    layoutRevision: 8,
    nativeLayoutRevision: state.nativeLayoutRevision,
    sequence: 12,
    enabled: true,
    targetWebContentsId: 2,
    windowContentBounds: { x: 0, y: 0, width: 1200, height: 800 },
    mainRendererFrame: { x: 240, y: 0, width: 960, height: 800 },
    sidebarFrame: { x: 0, y: 0, width: 240, height: 800 },
    browserCardFrame: { x: 246, y: 6, width: 948, height: 788 },
    toolbarFrame: { x: 246, y: 6, width: 948, height: 38 },
    addressBarFrame: { x: 252, y: 9, width: 936, height: 31 },
    omniboxActivationFrame: null,
    splitControlFrame: null,
    tearOutTargetLayout: null,
    bookmarksFrame: null,
    viewportRect: { x: 246, y: 44, width: 948, height: 750 },
    splitViewports: [],
    viewportVisibilityAuthoritative: true,
    managedViewportTargetWebContentsIds: [2],
    visibleViewportTargetWebContentsIds: [2],
  }, state), 'applied')
  destroyed = true
  assert.doesNotThrow(() => controller.release())
})

test('native geometry controller applies a complete split viewport set with focus last', () => {
  const batches: Array<Array<{
    webContentsHandleId: number
    bounds: Record<string, number>
    visible: boolean
  }>> = []
  const controller = new NativeBrowserShellViewportGeometryController({
    setBrowserTabViewports: (viewports) => {
      batches.push(viewports.map((viewport) => ({ ...viewport })))
      return true
    },
  })
  const { state } = nativeShellTestState()
  const splitViewports = [
    {
      cellId: 'cell-2',
      tabId: 2,
      targetWebContentsId: 2,
      viewportRect: { x: 264, y: 54, width: 455, height: 730 },
    },
    {
      cellId: 'cell-3',
      tabId: 3,
      targetWebContentsId: 3,
      viewportRect: { x: 735, y: 54, width: 455, height: 730 },
    },
  ]
  const geometry = {
    protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
    shellId: state.shellId,
    layoutRevision: state.singlePaneLayout.layoutRevision,
    nativeLayoutRevision: state.nativeLayoutRevision,
    sequence: 21,
    enabled: false,
    targetWebContentsId: null,
    windowContentBounds: { x: 0, y: 0, width: 1200, height: 800 },
    mainRendererFrame: { x: 248, y: 0, width: 952, height: 800 },
    sidebarFrame: { x: 0, y: 0, width: 248, height: 800 },
    browserCardFrame: { x: 254, y: 6, width: 940, height: 788 },
    toolbarFrame: null,
    addressBarFrame: null,
    omniboxActivationFrame: null,
    splitControlFrame: null,
    tearOutTargetLayout: null,
    bookmarksFrame: null,
    viewportRect: null,
    splitViewports,
    viewportVisibilityAuthoritative: true,
    managedViewportTargetWebContentsIds: [2, 3],
    visibleViewportTargetWebContentsIds: [2, 3],
  } satisfies NativeBrowserShellGeometry

  assert.equal(controller.receive(geometry, state), 'applied')
  assert.deepEqual(batches.at(-1), [
    {
      webContentsHandleId: 3,
      bounds: splitViewports[1]!.viewportRect,
      visible: true,
      cornerRadii: [0, 0, 9, 9],
    },
    {
      webContentsHandleId: 2,
      bounds: splitViewports[0]!.viewportRect,
      visible: true,
      cornerRadii: [0, 0, 9, 9],
    },
  ])

  const staleState = { ...state, nativeLayoutRevision: state.nativeLayoutRevision + 1 }
  const accepted = batches.at(-1)
  const count = batches.length
  assert.equal(controller.reconcile(staleState), 'pending')
  assert.deepEqual(batches.at(-1), accepted)
  assert.equal(batches.length, count, 'waiting for the next layout does not detach its surviving panes')
})

test('native geometry controller retries one atomic split viewport batch when the host rejects it', () => {
  const readyReceipts: unknown[] = []
  const batches: Array<Array<{
    webContentsHandleId: number
    bounds: Record<string, number>
    visible: boolean
  }>> = []
  let rejectBatch = true
  const controller = new NativeBrowserShellViewportGeometryController({
    setBrowserTabViewports: (viewports) => {
      batches.push(viewports.map((viewport) => ({ ...viewport })))
      return !rejectBatch
    },
  }, (receipt) => { readyReceipts.push(receipt) })
  const { state } = nativeShellTestState()
  const geometry = {
    protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
    shellId: state.shellId,
    layoutRevision: state.singlePaneLayout.layoutRevision,
    nativeLayoutRevision: state.nativeLayoutRevision,
    sequence: 22,
    enabled: false,
    targetWebContentsId: null,
    windowContentBounds: { x: 0, y: 0, width: 1200, height: 800 },
    mainRendererFrame: { x: 248, y: 0, width: 952, height: 800 },
    sidebarFrame: { x: 0, y: 0, width: 248, height: 800 },
    browserCardFrame: { x: 254, y: 6, width: 940, height: 788 },
    toolbarFrame: null,
    addressBarFrame: null,
    omniboxActivationFrame: null,
    splitControlFrame: null,
    tearOutTargetLayout: null,
    bookmarksFrame: null,
    viewportRect: null,
    splitViewports: [
      {
        cellId: 'cell-2',
        tabId: 2,
        targetWebContentsId: 2,
        viewportRect: { x: 264, y: 54, width: 455, height: 730 },
      },
      {
        cellId: 'cell-3',
        tabId: 3,
        targetWebContentsId: 3,
        viewportRect: { x: 735, y: 54, width: 455, height: 730 },
      },
    ],
    viewportVisibilityAuthoritative: true,
    managedViewportTargetWebContentsIds: [2, 3],
    visibleViewportTargetWebContentsIds: [2, 3],
  } satisfies NativeBrowserShellGeometry

  assert.equal(controller.receive(geometry, state), 'pending')
  assert.deepEqual(readyReceipts, [], 'rejected native binding is not focus readiness')
  assert.equal(batches.length, 1)
  assert.deepEqual(batches[0]?.map((viewport) => viewport.webContentsHandleId), [3, 2])

  rejectBatch = false
  assert.equal(controller.reconcile(state), 'applied')
  assert.equal(batches.length, 2)
  assert.deepEqual(batches[1], batches[0])
  assert.deepEqual(readyReceipts, [{
    shellId: state.shellId,
    nativeLayoutRevision: state.nativeLayoutRevision,
    activeTabId: state.activeTabId,
    focusedCellId: state.splitLayout.focusedCellId,
    visibleWebContentsIds: [3, 2],
  }])
  controller.reconcile(state)
  controller.receive({ ...geometry, sequence: 23 }, state)
  assert.equal(readyReceipts.length, 1, 'unchanged binding / resize does not resend focus readiness')
  controller.release()
  controller.reconcile(state)
  assert.equal(readyReceipts.length, 2, 'reattachment publishes new readiness')
  controller.reconcile({ ...state, nativeLayoutRevision: state.nativeLayoutRevision + 1 })
  assert.equal(readyReceipts.length, 2, 'stale geometry cannot publish readiness')
})

test('native viewport visibility follows AppKit identity and survives hidden and fullscreen modes', () => {
  const batches: Array<Array<{
    webContentsHandleId: number
    bounds: Record<string, number>
    visible: boolean
  }>> = []
  const controller = new NativeBrowserShellViewportGeometryController({
    setBrowserTabViewports: (viewports) => {
      batches.push(viewports.map((viewport) => ({ ...viewport })))
      return true
    },
  })
  const { state: baseState } = nativeShellTestState()
  const hiddenState = {
    ...baseState,
    browserContentHidden: true,
  }
  const splitViewports = [
    {
      cellId: 'cell-2',
      tabId: 2,
      targetWebContentsId: 2,
      viewportRect: { x: 264, y: 54, width: 455, height: 730 },
    },
    {
      cellId: 'cell-3',
      tabId: 3,
      targetWebContentsId: 3,
      viewportRect: { x: 735, y: 54, width: 455, height: 730 },
    },
  ]
  const hiddenGeometry = {
    protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
    shellId: hiddenState.shellId,
    layoutRevision: hiddenState.singlePaneLayout.layoutRevision,
    nativeLayoutRevision: hiddenState.nativeLayoutRevision,
    sequence: 31,
    enabled: false,
    targetWebContentsId: null,
    windowContentBounds: { x: 0, y: 0, width: 1200, height: 800 },
    mainRendererFrame: { x: 248, y: 0, width: 952, height: 800 },
    sidebarFrame: { x: 0, y: 0, width: 248, height: 800 },
    browserCardFrame: { x: 254, y: 6, width: 940, height: 788 },
    toolbarFrame: null,
    addressBarFrame: null,
    omniboxActivationFrame: null,
    splitControlFrame: null,
    tearOutTargetLayout: null,
    bookmarksFrame: null,
    viewportRect: null,
    splitViewports,
    viewportVisibilityAuthoritative: true,
    managedViewportTargetWebContentsIds: [2, 3],
    visibleViewportTargetWebContentsIds: [],
  } satisfies NativeBrowserShellGeometry

  assert.equal(controller.receive(hiddenGeometry, hiddenState), 'applied')
  assert.deepEqual(batches.at(-1)?.map(({ webContentsHandleId, visible }) => ({
    webContentsHandleId,
    visible,
  })), [
    { webContentsHandleId: 3, visible: false },
    { webContentsHandleId: 2, visible: false },
  ])

  const fullscreenState = {
    ...hiddenState,
    contentFullscreen: true,
    contentFullscreenWebContentsId: 3,
  }
  const fullscreenGeometry = {
    ...hiddenGeometry,
    sequence: 32,
    enabled: true,
    targetWebContentsId: 3,
    sidebarFrame: null,
    browserCardFrame: hiddenGeometry.windowContentBounds,
    viewportRect: hiddenGeometry.windowContentBounds,
    splitViewports: [],
    managedViewportTargetWebContentsIds: [2, 3],
    visibleViewportTargetWebContentsIds: [3],
  } satisfies NativeBrowserShellGeometry
  assert.equal(controller.receive(fullscreenGeometry, fullscreenState), 'applied')
  assert.deepEqual(batches.at(-1), [
    {
      webContentsHandleId: 2,
      bounds: splitViewports[0]!.viewportRect,
      visible: false,
      cornerRadii: [0, 0, 0, 0],
    },
    {
      webContentsHandleId: 3,
      bounds: hiddenGeometry.windowContentBounds,
      visible: true,
      cornerRadii: [0, 0, 0, 0],
    },
  ])

  controller.release()
  assert.deepEqual(batches.at(-1), [])
})

test('compact main renderer geometry never reserves a hidden sidebar before AppKit layout arrives', () => {
  const calls: Array<Record<string, number> | null> = []
  const controller = new NativeBrowserShellMainRendererGeometryController({
    setMainWebContentsViewBoundsOverride: rect => { calls.push(rect); return true },
  })
  const { state } = nativeShellTestState()
  controller.applyState({ ...state, pagePopup: true, sidebarCollapsed: false },
    { x: 0, y: 0, width: 420, height: 528 })
  assert.deepEqual(calls.at(-1), { x: 0, y: 0, width: 420, height: 528 })
})

test('native main renderer geometry reserves AppKit sidebar space without a DOM spacer', () => {
  const calls: Array<Record<string, number> | null> = []
  const controller = new NativeBrowserShellMainRendererGeometryController({
    setMainWebContentsViewBoundsOverride: (rect) => {
      calls.push(rect)
      return true
    },
  })
  const { state: baseState } = nativeShellTestState()
  const state = {
    ...baseState,
    sidebarCollapsed: false,
    sidebarWidth: 220,
    sidebarMinimumWidth: 180,
  }
  assert.equal(controller.applyState(state, {
    x: 0,
    y: 0,
    width: 1200,
    height: 800,
  }), 'applied')
  assert.deepEqual(calls.at(-1), { x: 220, y: 0, width: 980, height: 800 })
  controller.applyState({ ...state, sidebarOnRight: true }, { x: 0, y: 0, width: 1200, height: 800 })
  assert.deepEqual(calls.at(-1), { x: 0, y: 0, width: 980, height: 800 })

  const geometry = {
    protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
    shellId: state.shellId,
    layoutRevision: 8,
    nativeLayoutRevision: state.nativeLayoutRevision,
    sequence: 11,
    enabled: false,
    targetWebContentsId: null,
    windowContentBounds: { x: 0, y: 0, width: 1200, height: 800 },
    mainRendererFrame: { x: 248, y: 0, width: 952, height: 800 },
    sidebarFrame: { x: 0, y: 0, width: 248, height: 800 },
    browserCardFrame: { x: 254, y: 6, width: 946, height: 788 },
    toolbarFrame: null,
    addressBarFrame: null,
    omniboxActivationFrame: null,
    bookmarksFrame: null,
    splitControlFrame: null,
    tearOutTargetLayout: null,
    viewportRect: null,
    splitViewports: [],
    viewportVisibilityAuthoritative: false,
    managedViewportTargetWebContentsIds: [],
    visibleViewportTargetWebContentsIds: [],
  } satisfies NativeBrowserShellGeometry
  assert.equal(controller.receive(geometry, state), 'applied')
  assert.deepEqual(calls.at(-1), { x: 248, y: 0, width: 952, height: 800 })
  assert.equal(controller.receive(geometry, state), 'ignored')
  assert.equal(controller.release(), 'released')
  assert.equal(calls.at(-1), null)
})

test('native sidebar dispatcher routes semantic commands without owning tab state', async () => {
  const { state, tabs, group } = nativeShellTestState()
  const calls: string[] = []
  const sidebarMoves: unknown[][] = []
  const activationOptions: unknown[] = []
  const actions = {
    tabs,
    tabGroups: [group],
    tabSlots: [{
      slotId: 'slot-2-3',
      root: state.splitLayout.slots[0]!.root,
      leaves: [
        { kind: 'leaf', id: 'cell-2', tabId: 2 },
        { kind: 'leaf', id: 'cell-3', tabId: 3 },
      ],
      active: true,
      split: true,
    }],
    setActiveTab: async (tabId: number, options?: unknown) => {
      calls.push(`activate:${tabId}`)
      activationOptions.push(options)
      return true
    },
    focusSplitCell: (cellId: string) => calls.push(`focus:${cellId}`),
    reorderTabGroup: (groupId: string, index: number) => {
      calls.push(`reorder-group:${groupId}:${index}`)
    },
    moveTabToSidebarSlot: async (...args: unknown[]) => {
      calls.push('move-tabs-to-slot')
      sidebarMoves.push(args)
      return { acceptedRevision: 14, acceptedLayoutRevision: 6 }
    },
    setTabPinned: () => calls.push('legacy-set-tab-pinned'),
    ungroupTab: () => calls.push('legacy-ungroup-tab'),
  } as unknown as NativeBrowserShellCommandActions
  const effects = {
    addProject: async () => {
      calls.push('add-project')
      return { status: 'completed', value: undefined }
    },
    clearTabs: () => {
      calls.push('clear-tabs')
      return null
    },
    createWorktreeInSection: async () => {
      calls.push('new-worktree')
      return { status: 'completed', value: undefined }
    },
    focusAddress: (tabId) => calls.push(`focus-address:${tabId}`),
    hoverTab: () => calls.push('hover'),
    leaveTab: () => calls.push('leave'),
    openGroupContextMenu: () => calls.push('group-menu'),
    openBookmarkEditor: async (intent) => {
      calls.push(`bookmark:${intent.tabId}:${intent.anchorRect.x}`)
      return true
    },
    toggleTerminal: () => true,
    openProfileMenu: () => calls.push('profile-menu'),
    openSplitMenu: () => calls.push('split-menu'),
    applySplitMenuCommand: async () => true,
    openTabContextMenu: () => calls.push('tab-menu'),
    openTabSearch: () => calls.push('tab-search'),
    tabTearOut: async (intent) => {
      calls.push(`tear-out:${intent.phase}:${intent.tabId}:${intent.sequence}`)
      return { status: 'accepted', message: null }
    },
    updateSidebarLayoutReservation: (width: number) => calls.push(`resize:${width}`),
    setSidebarCollapsed: (collapsed) => calls.push(`sidebar-collapsed:${collapsed}`),
  } satisfies NativeBrowserShellIntentEffects
  const envelope = {
    protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
    commandId: 'command-1',
    sourceRevision: state.revision,
    sourceNativeRevision: state.nativeRevision,
    sourceNativeLayoutRevision: state.nativeLayoutRevision,
    shellId: state.shellId,
  } as const

  assert.deepEqual(await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    state,
    intent: { ...envelope, action: 'focus-split-cell', tabId: 2, cellId: 'cell-2' },
  }), {
    status: 'accepted',
    acceptedRevision: null,
    acceptedLayoutRevision: null,
    message: null,
  })
  assert.deepEqual(calls, ['activate:2', 'focus:cell-2'])
  assert.deepEqual(activationOptions, [{ focusedCellId: 'cell-2', forceFocus: true }])
  await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    state,
    intent: { ...envelope, commandId: 'activate-again', action: 'activate-tab', tabId: 2 },
  })
  assert.deepEqual(activationOptions.at(-1), { forceFocus: true })
  calls.pop()

  assert.deepEqual(await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    state,
    intent: {
      ...envelope,
      commandId: 'command-2',
      action: 'reorder-group',
      groupId: 'group-1',
      index: 2,
      targetPinned: false,
      targetSectionIndex: 1,
    },
  }), {
    status: 'accepted',
    acceptedRevision: null,
    acceptedLayoutRevision: null,
    message: null,
  })
  assert.deepEqual(calls, [
    'activate:2',
    'focus:cell-2',
    'reorder-group:group-1:2',
  ])

  assert.deepEqual(await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    state,
    intent: {
      ...envelope,
      commandId: 'command-3',
      action: 'reorder-tab',
      tabId: 2,
      tabIds: [2],
      targetTabId: 1,
      targetGroupId: null,
      targetGroupTabIndex: null,
      targetPinned: true,
      targetPinnedIndex: 0,
      targetPosition: 'after',
      index: 1,
    },
  }), {
    status: 'accepted',
    acceptedRevision: 14,
    acceptedLayoutRevision: 6,
    message: null,
  })
  assert.deepEqual(
    calls,
    ['activate:2', 'focus:cell-2', 'reorder-group:group-1:2', 'move-tabs-to-slot'],
    'AppKit reorder emits one semantic workspace command without legacy per-tab mutations',
  )
  assert.deepEqual(sidebarMoves, [[
    [2],
    1,
    null,
    {
      anchorPosition: 'after',
      anchorTabId: 1,
      expectedRevision: state.nativeRevision,
      targetPinned: true,
      targetPinnedIndex: 0,
    },
  ]])

  assert.deepEqual(await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    state,
    intent: {
      ...envelope,
      commandId: 'command-tear-out',
      action: 'tab-tear-out',
      operationId: 'tear-out-1',
      tabId: 2,
      sequence: 0,
      phase: 'begin',
      pointer: { x: 420, y: 180 },
      tabRect: { x: 20, y: 96, width: 210, height: 34 },
    },
  }), {
    status: 'accepted',
    acceptedRevision: null,
    acceptedLayoutRevision: null,
    message: null,
  })
  assert.equal(calls.at(-1), 'tear-out:begin:2:0')

  assert.deepEqual(await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    state,
    intent: { ...envelope, commandId: 'command-4', action: 'activate-tab', tabId: 99 },
  }), {
    status: 'rejected',
    acceptedRevision: null,
    acceptedLayoutRevision: null,
    message: 'The requested tab no longer exists.',
  })
})

test('native split resize previews transiently and commits through one revision-fenced transaction', async () => {
  const { state, tabs } = nativeShellTestState()
  const previews: Array<{ phase: string; sizes: number[] }> = []
  const rejectedSessions: string[] = []
  const commits: Array<{ splitId: string; sizes: readonly number[] }> = []
  const actions = {
    tabs,
    tabGroups: [],
    tabSlots: [],
    setSplitSizes: (splitId: string, sizes: readonly number[]) => {
      commits.push({ splitId, sizes })
      return {
        nativeResult: {
          acceptedRevision: 14,
          acceptedLayoutRevision: 6,
        },
      }
    },
  } as unknown as NativeBrowserShellCommandActions
  const effects = {
    previewSplitResize: (
      resizeIntent: Extract<NativeBrowserShellIntent, { action: 'resize-split' }>,
    ) => {
      previews.push({ phase: resizeIntent.phase, sizes: [...resizeIntent.sizes] })
      return true
    },
    rejectSplitResize: (sessionId: string) => rejectedSessions.push(sessionId),
  } as unknown as NativeBrowserShellIntentEffects
  const envelope = {
    protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
    sourceRevision: state.revision,
    sourceNativeRevision: state.nativeRevision,
    sourceNativeLayoutRevision: state.nativeLayoutRevision,
    shellId: state.shellId,
  } as const

  for (const [sequence, phase, sizes] of [
    [0, 'begin', [0.4, 0.6]],
    [1, 'update', [0.55, 0.45]],
  ] as const) {
    assert.deepEqual(await dispatchNativeBrowserShellIntent({
      actions,
      effects,
      state,
      intent: {
        ...envelope,
        commandId: `split-${phase}`,
        action: 'resize-split',
        sessionId: 'resize-session-1',
        sequence,
        phase,
        splitId: 'split-2-3',
        beforeIndex: 0,
        sizes: [...sizes],
      },
    }), {
      status: 'accepted',
      acceptedRevision: null,
      acceptedLayoutRevision: null,
      message: null,
    })
  }
  assert.deepEqual(commits, [])

  assert.deepEqual(await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    state,
    intent: {
      ...envelope,
      commandId: 'split-commit',
      action: 'resize-split',
      sessionId: 'resize-session-1',
      sequence: 2,
      phase: 'commit',
      splitId: 'split-2-3',
      beforeIndex: 0,
      sizes: [0.55, 0.45],
    },
  }), {
    status: 'accepted',
    acceptedRevision: 14,
    acceptedLayoutRevision: 6,
    message: null,
  })
  assert.deepEqual(commits, [{ splitId: 'split-2-3', sizes: [0.55, 0.45] }])
  assert.deepEqual(previews.map(({ phase }) => phase), ['begin', 'update', 'commit'])
  assert.deepEqual(rejectedSessions, [])

  const staleResult = await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    state,
    intent: {
      ...envelope,
      commandId: 'split-stale',
      sourceNativeLayoutRevision: state.nativeLayoutRevision - 1,
      action: 'resize-split',
      sessionId: 'resize-session-stale',
      sequence: 0,
      phase: 'begin',
      splitId: 'split-2-3',
      beforeIndex: 0,
      sizes: [0.4, 0.6],
    },
  })
  assert.equal(staleResult.status, 'rejected')
  assert.deepEqual(rejectedSessions, ['resize-session-stale'])
  assert.equal(commits.length, 1)
})

test('native project intents await structured completion and surface failures', async () => {
  const { state, tabs } = nativeShellTestState()
  const actions = {
    tabs,
    tabGroups: [],
    tabSlots: [],
  } as unknown as NativeBrowserShellCommandActions
  let result: Awaited<ReturnType<NativeBrowserShellIntentEffects['addProject']>> = {
    status: 'cancelled',
  }
  const effects = {
    addProject: async () => result,
    clearTabs: () => null,
    createWorktreeInSection: async () => ({ status: 'completed', value: undefined }),
    focusAddress: () => {},
    hoverTab: () => {},
    leaveTab: () => {},
    openGroupContextMenu: () => {},
    openBookmarkEditor: async () => true,
    toggleTerminal: () => true,
    openProfileMenu: () => {},
    openSplitMenu: () => {},
    applySplitMenuCommand: async () => true,
    openTabContextMenu: () => {},
    openTabSearch: () => {},
    tabTearOut: async () => ({ status: 'accepted', message: null }),
    updateSidebarLayoutReservation: () => {},
    setSidebarCollapsed: () => {},
  } satisfies NativeBrowserShellIntentEffects
  const intent = {
    protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
    commandId: 'project-command',
    sourceRevision: state.revision,
    sourceNativeRevision: state.nativeRevision,
    sourceNativeLayoutRevision: state.nativeLayoutRevision,
    shellId: state.shellId,
    action: 'add-project',
  } as const

  assert.equal((await dispatchNativeBrowserShellIntent({ actions, effects, intent, state })).status, 'accepted')

  result = { status: 'rejected', message: 'Project creation failed.' }
  assert.deepEqual(await dispatchNativeBrowserShellIntent({ actions, effects, intent, state }), {
    status: 'rejected',
    acceptedRevision: null,
    acceptedLayoutRevision: null,
    message: 'Project creation failed.',
  })

  result = {
    status: 'completed',
    value: undefined,
    warning: 'The project exists, but its tab could not be attached.',
  }
  assert.deepEqual(await dispatchNativeBrowserShellIntent({ actions, effects, intent, state }), {
    status: 'rejected',
    acceptedRevision: null,
    acceptedLayoutRevision: null,
    message: 'The project exists, but its tab could not be attached.',
  })
})

test('native group rename waits for the committed Electron revision', async () => {
  const { state, tabs, group } = nativeShellTestState()
  let resolveRename!: (result: ProjectWorkspaceCommandResult<unknown>) => void
  const pendingRename = new Promise<ProjectWorkspaceCommandResult<unknown>>((resolve) => {
    resolveRename = resolve
  })
  const actions = {
    tabs,
    tabGroups: [group],
    tabSlots: [],
    renameTabGroup: async () => await pendingRename,
  } as unknown as NativeBrowserShellCommandActions
  const effects = {
    addProject: async () => ({ status: 'completed', value: undefined }),
    clearTabs: () => null,
    createWorktreeInSection: async () => ({ status: 'completed', value: undefined }),
    focusAddress: () => {},
    hoverTab: () => {},
    leaveTab: () => {},
    openGroupContextMenu: () => {},
    openBookmarkEditor: async () => true,
    toggleTerminal: () => true,
    openProfileMenu: () => {},
    openSplitMenu: () => {},
    applySplitMenuCommand: async () => true,
    openTabContextMenu: () => {},
    openTabSearch: () => {},
    tabTearOut: async () => ({ status: 'accepted', message: null }),
    updateSidebarLayoutReservation: () => {},
    setSidebarCollapsed: () => {},
  } satisfies NativeBrowserShellIntentEffects
  const dispatch = dispatchNativeBrowserShellIntent({
    actions,
    effects,
    state,
    intent: {
      protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
      commandId: 'rename-command',
      sourceRevision: state.revision,
      sourceNativeRevision: state.nativeRevision,
      sourceNativeLayoutRevision: state.nativeLayoutRevision,
      shellId: state.shellId,
      action: 'group-command',
      command: 'rename-group',
      groupId: group.id,
      value: 'Renamed Worktree',
    },
  })
  let settled = false
  void dispatch.finally(() => { settled = true })
  await Promise.resolve()
  assert.equal(settled, false)

  resolveRename({
    status: 'completed',
    value: { acceptedRevision: 21, acceptedLayoutRevision: 8 },
  })
  assert.deepEqual(await dispatch, {
    status: 'accepted',
    acceptedRevision: 21,
    acceptedLayoutRevision: 8,
    message: null,
  })
})

test('native unpin preserves pinned-group semantics', async () => {
  const base = nativeShellTestState()
  const tabs = base.tabs.map((tab) => tab.tabId === 2 ? { ...tab, pinned: true } : tab)
  const group = { ...base.group, managed: false, pinned: base.group.pinned === true, tabIds: [2] }
  const calls: string[] = []
  const actions = {
    tabs,
    tabGroups: [group],
    tabSlots: [],
    ungroupTab: (tabId: number) => { calls.push(`ungroup:${tabId}`) },
    setTabPinned: (tabId: number, pinned: boolean) => {
      calls.push(`pin:${tabId}:${pinned}`)
    },
  } as unknown as NativeBrowserShellCommandActions
  const effects = {
    addProject: async () => ({ status: 'completed', value: undefined }),
    clearTabs: () => null,
    createWorktreeInSection: async () => ({ status: 'completed', value: undefined }),
    focusAddress: () => {},
    hoverTab: () => {},
    leaveTab: () => {},
    openGroupContextMenu: () => {},
    openBookmarkEditor: async () => true,
    toggleTerminal: () => true,
    openProfileMenu: () => {},
    openSplitMenu: () => {},
    applySplitMenuCommand: async () => true,
    openTabContextMenu: () => {},
    openTabSearch: () => {},
    tabTearOut: async () => ({ status: 'accepted', message: null }),
    updateSidebarLayoutReservation: () => {},
    setSidebarCollapsed: () => {},
  } satisfies NativeBrowserShellIntentEffects

  const result = await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    state: { ...base.state, tabs, tabGroups: [group] },
    intent: {
      protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
      commandId: 'unpin-command',
      sourceRevision: base.state.revision,
      sourceNativeRevision: base.state.nativeRevision,
      sourceNativeLayoutRevision: base.state.nativeLayoutRevision,
      shellId: base.state.shellId,
      action: 'tab-command',
      command: 'unpin',
      tabId: 2,
    },
  })

  assert.equal(result.status, 'accepted')
  assert.deepEqual(calls, ['ungroup:2', 'pin:2:false'])
})

test('native clear-tabs acknowledgement waits for one revision-fenced batch', async () => {
  const { state, tabs } = nativeShellTestState()
  let resolveClearTabs: ((result: {
    acceptedRevision: number
    acceptedLayoutRevision: number
  } | null) => void) | null = null
  const calls: number[] = []
  const clearTabsResult = new Promise<{
    acceptedRevision: number
    acceptedLayoutRevision: number
  } | null>((resolve) => {
    resolveClearTabs = resolve
  })
  const actions = {
    tabs,
    tabGroups: [],
    tabSlots: [],
  } as unknown as NativeBrowserShellCommandActions
  const effects = {
    addProject: async () => ({ status: 'completed', value: undefined }),
    clearTabs: (sourceNativeRevision: number) => {
      calls.push(sourceNativeRevision)
      return clearTabsResult
    },
    createWorktreeInSection: async () => ({ status: 'completed', value: undefined }),
    focusAddress: () => {},
    hoverTab: () => {},
    leaveTab: () => {},
    openGroupContextMenu: () => {},
    openBookmarkEditor: async () => true,
    toggleTerminal: () => true,
    openProfileMenu: () => {},
    openSplitMenu: () => {},
    applySplitMenuCommand: async () => true,
    openTabContextMenu: () => {},
    openTabSearch: () => {},
    tabTearOut: async () => ({ status: 'accepted', message: null }),
    updateSidebarLayoutReservation: () => {},
    setSidebarCollapsed: () => {},
  } satisfies NativeBrowserShellIntentEffects
  let settled = false
  const result = dispatchNativeBrowserShellIntent({
    actions,
    effects,
    state,
    intent: {
      protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
      commandId: 'clear-tabs-command',
      sourceRevision: state.revision,
      sourceNativeRevision: state.nativeRevision,
      sourceNativeLayoutRevision: state.nativeLayoutRevision,
      shellId: state.shellId,
      action: 'clear-tabs',
    },
  }).then((outcome) => {
    settled = true
    return outcome
  })

  await Promise.resolve()
  assert.equal(settled, false)
  assert.deepEqual(calls, [state.nativeRevision])
  resolveClearTabs?.({
    acceptedRevision: state.nativeRevision + 1,
    acceptedLayoutRevision: state.nativeLayoutRevision,
  })
  assert.deepEqual(await result, {
    status: 'accepted',
    acceptedRevision: state.nativeRevision + 1,
    acceptedLayoutRevision: state.nativeLayoutRevision,
    message: null,
  })
})

test('native navigation chrome routes active-tab commands through renderer services', async () => {
  const { state, tabs } = nativeShellTestState()
  const calls: string[] = []
  const actions = {
    tabs,
    tabGroups: [],
    tabSlots: [],
    goBack: ({ tabId }: { tabId?: number | null } = {}) => calls.push(`back:${tabId}`),
    goForward: ({ tabId }: { tabId?: number | null } = {}) => calls.push(`forward:${tabId}`),
    reload: ({ tabId }: { tabId?: number | null } = {}) => calls.push(`reload:${tabId}`),
    setActiveTab: async (tabId: number, options?: { focusedCellId?: string }) => {
      calls.push(`activate:${tabId}:${options?.focusedCellId ?? ''}`)
    },
    focusSplitCell: async (cellId: string) => calls.push(`focus-cell:${cellId}`),
    closeSplitCell: async (cellId: string) => {
      calls.push(`close-split:${cellId}`)
      return { closed: true }
    },
  } as unknown as NativeBrowserShellCommandActions
  const effects = {
    addProject: async () => ({ status: 'completed', value: undefined }),
    clearTabs: () => null,
    createWorktreeInSection: async () => ({ status: 'completed', value: undefined }),
    focusAddress: (tabId) => calls.push(`focus-address:${tabId}`),
    hoverTab: () => {},
    leaveTab: () => {},
    openGroupContextMenu: () => {},
    openBookmarkEditor: async (intent) => {
      calls.push(`open-bookmark:${intent.tabId}:${intent.anchorRect.x}`)
      return true
    },
    toggleTerminal: (intent) => {
      calls.push(`toggle-terminal:${intent.tabId}:${intent.focusIfOpen === true}`)
      return true
    },
    openProjectGitDiff: async (intent) => {
      calls.push(`open-diff:${intent.tabId}`)
      return true
    },
    installPwa: async (intent) => {
      calls.push(`install-pwa:${intent.tabId}`)
      return true
    },
    openProfileMenu: () => {},
    openSplitMenu: () => {},
    applySplitMenuCommand: async () => true,
    openTabContextMenu: () => {},
    openTabSearch: () => {},
    tabTearOut: async () => ({ status: 'accepted', message: null }),
    updateSidebarLayoutReservation: () => {},
    setSidebarCollapsed: (collapsed) => calls.push(`sidebar-collapsed:${collapsed}`),
  } satisfies NativeBrowserShellIntentEffects
  const navigableState = {
    ...state,
    tabs: state.tabs.map((tab) => tab.tabId === state.activeTabId
      ? { ...tab, canGoBack: true, canGoForward: true }
      : tab),
  }
  const envelope = {
    protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
    sourceRevision: state.revision,
    sourceNativeRevision: state.nativeRevision,
    sourceNativeLayoutRevision: state.nativeLayoutRevision,
    shellId: state.shellId,
  } as const

  assert.deepEqual(await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    state: navigableState,
    intent: {
      ...envelope,
      commandId: 'native-navigation-sidebar',
      action: 'set-sidebar-collapsed',
      collapsed: true,
    },
  }), {
    status: 'accepted',
    acceptedRevision: null,
    acceptedLayoutRevision: null,
    message: null,
  })
  const terminalState = {
    ...navigableState,
    singlePaneLayout: {
      ...navigableState.singlePaneLayout,
      enabled: true,
      targetWebContentsId: 2,
      terminalActionVisible: true,
      terminalActionEnabled: true,
    },
  }
  assert.deepEqual(await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    state: terminalState,
    intent: {
      ...envelope,
      commandId: 'native-navigation-terminal',
      action: 'toggle-terminal',
      tabId: 2,
      cellId: null,
      focusIfOpen: true,
    },
  }), {
    status: 'accepted',
    acceptedRevision: null,
    acceptedLayoutRevision: null,
    message: null,
  })
  const diffState = {
    ...navigableState,
    singlePaneLayout: {
      ...navigableState.singlePaneLayout,
      enabled: true,
      targetWebContentsId: 2,
      diffActionVisible: true,
      diffActionEnabled: true,
    },
  }
  assert.deepEqual(await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    state: diffState,
    intent: {
      ...envelope,
      commandId: 'native-navigation-diff',
      action: 'open-project-git-diff',
      tabId: 2,
      cellId: null,
    },
  }), {
    status: 'accepted',
    acceptedRevision: null,
    acceptedLayoutRevision: null,
    message: null,
  })
  const pwaState = {
    ...navigableState,
    singlePaneLayout: {
      ...navigableState.singlePaneLayout,
      enabled: true,
      targetWebContentsId: 2,
      pwaInstallActionVisible: true,
      pwaInstallActionEnabled: true,
      pwaInstallAppName: 'Radius Test App',
    },
  }
  assert.deepEqual(await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    state: pwaState,
    intent: {
      ...envelope,
      commandId: 'native-navigation-install-pwa',
      action: 'install-pwa',
      tabId: 2,
      cellId: null,
    },
  }), {
    status: 'accepted',
    acceptedRevision: null,
    acceptedLayoutRevision: null,
    message: null,
  })

  for (const [index, action] of [
    'navigate-back',
    'navigate-forward',
    'reload-active-tab',
  ].entries()) {
    assert.deepEqual(await dispatchNativeBrowserShellIntent({
      actions,
      effects,
      state: navigableState,
      intent: {
        ...envelope,
        commandId: `native-navigation-${index}`,
        action,
        tabId: 2,
      } as NativeBrowserShellIntent,
    }), {
      status: 'accepted',
      acceptedRevision: null,
      acceptedLayoutRevision: null,
      message: null,
    })

    assert.deepEqual(await dispatchNativeBrowserShellIntent({
      actions,
      effects,
      state: navigableState,
      intent: {
        ...envelope,
        commandId: `native-navigation-stale-${index}`,
        action,
        tabId: 3,
      } as NativeBrowserShellIntent,
    }), {
      status: 'rejected',
      acceptedRevision: null,
      acceptedLayoutRevision: null,
      message: 'The requested tab is no longer the active native toolbar target.',
    })
  }
  const focusedToolbar = navigableState.splitPaneToolbars[0]!
  const inactiveToolbar = {
    ...focusedToolbar,
    cellId: 'cell-3',
    tabId: 3,
    addressBarPresentation: {
      ...focusedToolbar.addressBarPresentation,
      tabId: 3,
      url: 'https://example.com/other',
    },
    splitActionVisible: false,
    splitActionEnabled: false,
    closeSplitVisible: true,
    closeSplitEnabled: true,
  }
  assert.deepEqual(await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    state: {
      ...navigableState,
      splitPaneToolbars: [focusedToolbar, inactiveToolbar],
    },
    intent: {
      ...envelope,
      commandId: 'native-navigation-inactive-reload',
      action: 'reload-active-tab',
      tabId: 3,
    },
  }), {
    status: 'accepted',
    acceptedRevision: null,
    acceptedLayoutRevision: null,
    message: null,
  })
  assert.deepEqual(await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    state: {
      ...navigableState,
      splitPaneToolbars: [focusedToolbar, inactiveToolbar],
    },
    intent: {
      ...envelope,
      commandId: 'native-navigation-inactive-focus-address',
      action: 'focus-address',
      tabId: 3,
    },
  }), {
    status: 'accepted',
    acceptedRevision: null,
    acceptedLayoutRevision: null,
    message: null,
  })
  assert.deepEqual(await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    state: navigableState,
    intent: {
      ...envelope,
      commandId: 'native-close-focused-split',
      action: 'close-split-cell',
      tabId: 2,
      cellId: 'cell-2',
    },
  }), {
    status: 'accepted',
    acceptedRevision: null,
    acceptedLayoutRevision: null,
    message: null,
  })
  assert.deepEqual(await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    state: {
      ...navigableState,
      splitPaneToolbars: [focusedToolbar, inactiveToolbar],
    },
    intent: {
      ...envelope,
      commandId: 'native-close-inactive-split',
      action: 'close-split-cell',
      tabId: 3,
      cellId: 'cell-3',
    },
  }), {
    status: 'accepted',
    acceptedRevision: null,
    acceptedLayoutRevision: null,
    message: null,
  })
  assert.deepEqual(await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    state: navigableState,
    intent: {
      ...envelope,
      commandId: 'native-close-stale-split',
      action: 'close-split-cell',
      tabId: 3,
      cellId: 'cell-3',
    },
  }), {
    status: 'rejected',
    acceptedRevision: null,
    acceptedLayoutRevision: null,
    message: 'The native close-split action is not available.',
  })
  const omniboxState = {
    ...navigableState,
    splitPaneToolbars: [],
    singlePaneLayout: {
      ...navigableState.singlePaneLayout,
      enabled: true,
      targetWebContentsId: 2,
    },
  }
  assert.equal((await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    state: omniboxState,
    intent: {
      ...envelope,
      commandId: 'native-navigation-focus-address',
      action: 'focus-address',
      tabId: 2,
    },
  })).status, 'accepted')
  assert.deepEqual(await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    state: omniboxState,
    intent: {
      ...envelope,
      commandId: 'native-navigation-focus-address-stale',
      action: 'focus-address',
      tabId: 3,
    },
  }), {
    status: 'rejected',
    acceptedRevision: null,
    acceptedLayoutRevision: null,
    message: 'The requested tab does not own the native omnibox.',
  })
  const bookmarkState = {
    ...navigableState,
    singlePaneLayout: {
      ...navigableState.singlePaneLayout,
      enabled: true,
      targetWebContentsId: 2,
      bookmarkActionVisible: true,
      bookmarkActionEnabled: true,
    },
  }
  const bookmarkIntent = {
    ...envelope,
    commandId: 'native-navigation-bookmark',
    action: 'open-bookmark-editor' as const,
    tabId: 2,
    cellId: null,
    anchorRect: { x: 948, y: 12, width: 24, height: 24 },
  }
  assert.deepEqual(await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    state: bookmarkState,
    intent: bookmarkIntent,
  }), {
    status: 'accepted',
    acceptedRevision: null,
    acceptedLayoutRevision: null,
    message: null,
  })
  assert.deepEqual(await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    state: {
      ...bookmarkState,
      singlePaneLayout: {
        ...bookmarkState.singlePaneLayout,
        bookmarkActionEnabled: false,
      },
    },
    intent: { ...bookmarkIntent, commandId: 'native-navigation-bookmark-disabled' },
  }), {
    status: 'rejected',
    acceptedRevision: null,
    acceptedLayoutRevision: null,
    message: 'The native bookmark action is not available.',
  })
  assert.deepEqual(await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    state: bookmarkState,
    intent: {
      ...bookmarkIntent,
      commandId: 'native-navigation-bookmark-stale',
      tabId: 3,
    },
  }), {
    status: 'rejected',
    acceptedRevision: null,
    acceptedLayoutRevision: null,
    message: 'The native bookmark action is not available.',
  })
  assert.deepEqual(
    calls,
    [
      'sidebar-collapsed:true',
      'toggle-terminal:2:true',
      'open-diff:2',
      'install-pwa:2',
      'back:2',
      'forward:2',
      'reload:2',
      'activate:3:cell-3',
      'focus-cell:cell-3',
      'reload:3',
      'activate:3:cell-3',
      'focus-cell:cell-3',
      'focus-address:3',
      'close-split:cell-2',
      'close-split:cell-3',
      'focus-address:2',
      'open-bookmark:2:948',
    ],
  )
})

test('native split control is identity-fenced for single and every ready split pane', async () => {
  const { state, tabs } = nativeShellTestState()
  const calls: string[] = []
  const singlePaneState = {
    ...state,
    splitPaneToolbars: [],
    splitLayout: {
      slots: [{
        id: 'slot-2',
        root: { kind: 'leaf' as const, id: 'cell-2', tabId: 2 },
      }],
      activeSlotId: 'slot-2',
      focusedCellId: 'cell-2',
    },
  }
  const actions = {
    tabs,
    tabGroups: [],
    tabSlots: [{
      slotId: 'slot-2',
      root: singlePaneState.splitLayout.slots[0]!.root,
      leaves: [{ kind: 'leaf' as const, id: 'cell-2', tabId: 2 }],
      active: true,
      split: false,
    }],
    setActiveTab: async (tabId: number, options?: { focusedCellId?: string }) => {
      calls.push(`activate:${tabId}:${options?.focusedCellId ?? ''}`)
    },
    focusSplitCell: async (cellId: string) => {
      calls.push(`focus-cell:${cellId}`)
    },
  } as unknown as NativeBrowserShellCommandActions
  const effects = {
    addProject: async () => ({ status: 'completed', value: undefined }),
    clearTabs: () => null,
    createWorktreeInSection: async () => ({ status: 'completed', value: undefined }),
    focusAddress: () => {},
    hoverTab: () => {},
    leaveTab: () => {},
    openGroupContextMenu: () => {},
    openBookmarkEditor: async () => true,
    toggleTerminal: () => true,
    openProfileMenu: () => {},
    openSplitMenu: async (intent) => {
      calls.push(`split-menu:${intent.tabId}:${intent.cellId ?? 'single'}`)
    },
    applySplitMenuCommand: async () => true,
    openTabContextMenu: () => {},
    openTabSearch: () => {},
    tabTearOut: async () => ({ status: 'accepted', message: null }),
    updateSidebarLayoutReservation: () => {},
    setSidebarCollapsed: () => {},
  } satisfies NativeBrowserShellIntentEffects
  const intent = {
    protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
    commandId: 'native-split-menu',
    sourceRevision: singlePaneState.revision,
    sourceNativeRevision: singlePaneState.nativeRevision,
    sourceNativeLayoutRevision: singlePaneState.nativeLayoutRevision,
    shellId: singlePaneState.shellId,
    action: 'open-split-menu',
    tabId: 2,
    cellId: null,
    anchorRect: { x: 948, y: 12, width: 24, height: 24 },
  } as const

  assert.deepEqual(await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    intent,
    state: singlePaneState,
  }), {
    status: 'accepted',
    acceptedRevision: null,
    acceptedLayoutRevision: null,
    message: null,
  })
  assert.deepEqual(calls, ['split-menu:2:single'])

  assert.deepEqual(await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    intent: { ...intent, commandId: 'native-split-disabled' },
    state: { ...singlePaneState, nativeSplitControlEnabled: false },
  }), {
    status: 'rejected',
    acceptedRevision: null,
    acceptedLayoutRevision: null,
    message: 'The native split control is not enabled.',
  })

  assert.deepEqual(await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    intent: { ...intent, commandId: 'native-split-focused', cellId: 'cell-2' },
    state,
  }), {
    status: 'accepted',
    acceptedRevision: null,
    acceptedLayoutRevision: null,
    message: null,
  })
  assert.deepEqual(calls, ['split-menu:2:single', 'split-menu:2:cell-2'])

  const focusedToolbar = state.splitPaneToolbars[0]!
  const inactiveToolbar = {
    ...focusedToolbar,
    cellId: 'cell-3',
    tabId: 3,
    addressBarPresentation: {
      ...focusedToolbar.addressBarPresentation,
      tabId: 3,
      url: 'https://example.com/other',
    },
  }
  assert.deepEqual(await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    intent: {
      ...intent,
      commandId: 'native-split-inactive',
      tabId: 3,
      cellId: 'cell-3',
    },
    state: {
      ...state,
      splitPaneToolbars: [focusedToolbar, inactiveToolbar],
    },
  }), {
    status: 'accepted',
    acceptedRevision: null,
    acceptedLayoutRevision: null,
    message: null,
  })
  assert.deepEqual(calls, [
    'split-menu:2:single',
    'split-menu:2:cell-2',
    'activate:3:cell-3',
    'focus-cell:cell-3',
    'split-menu:3:cell-3',
  ])

  assert.deepEqual(await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    intent: {
      ...intent,
      commandId: 'native-split-stale-cell',
      tabId: 3,
      cellId: 'missing-cell',
    },
    state: {
      ...state,
      splitPaneToolbars: [focusedToolbar, inactiveToolbar],
    },
  }), {
    status: 'rejected',
    acceptedRevision: null,
    acceptedLayoutRevision: null,
    message: 'The native split action is not available.',
  })

  assert.deepEqual(await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    intent: { ...intent, commandId: 'native-split-focused-disabled' },
    state: (() => {
      const toolbar = state.splitPaneToolbars[0]
        ? { ...state.splitPaneToolbars[0], splitActionEnabled: false }
        : null
      return {
        ...state,
        splitPaneToolbars: toolbar ? [toolbar] : [],
      }
    })(),
  }), {
    status: 'rejected',
    acceptedRevision: null,
    acceptedLayoutRevision: null,
    message: 'The native split action is not available.',
  })
})

test('AppKit split menu commands are revision-fenced before the renderer mutation service runs', async () => {
  const { state, tabs } = nativeShellTestState()
  const calls: string[] = []
  const actions = { tabs } as unknown as NativeBrowserShellCommandActions
  const effects = {
    applySplitMenuCommand: async (intent: Extract<
      NativeBrowserShellIntent,
      { action: 'split-menu-command' }
    >) => {
      calls.push(`${intent.command}:${intent.tabId}:${intent.cellId}:${intent.targetTabId}`)
      return true
    },
  } as unknown as NativeBrowserShellIntentEffects
  const intent = {
    protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
    commandId: 'native-split-menu-command',
    sourceRevision: state.revision,
    sourceNativeRevision: state.nativeRevision,
    sourceNativeLayoutRevision: state.nativeLayoutRevision,
    shellId: state.shellId,
    action: 'split-menu-command',
    tabId: 2,
    cellId: 'cell-2',
    command: 'select',
    targetTabId: 1,
  } as const

  assert.deepEqual(await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    intent,
    state,
  }), {
    status: 'accepted',
    acceptedRevision: null,
    acceptedLayoutRevision: null,
    message: null,
  })
  assert.deepEqual(calls, ['select:2:cell-2:1'])

  assert.deepEqual(await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    intent: { ...intent, commandId: 'native-split-menu-stale', sourceNativeRevision: 12 },
    state,
  }), {
    status: 'rejected',
    acceptedRevision: null,
    acceptedLayoutRevision: null,
    message: 'The native split menu command is stale.',
  })
  assert.deepEqual(await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    intent: { ...intent, commandId: 'native-split-menu-member', targetTabId: 3 },
    state,
  }), {
    status: 'rejected',
    acceptedRevision: null,
    acceptedLayoutRevision: null,
    message: 'The selected split target is no longer available.',
  })
  assert.deepEqual(calls, ['select:2:cell-2:1'])
})

test('native bookmark control is identity-fenced for every ready split pane', async () => {
  const { state, tabs } = nativeShellTestState()
  const focusedToolbar = state.splitPaneToolbars[0]!
  const inactiveToolbar = {
    ...focusedToolbar,
    cellId: 'cell-3',
    tabId: 3,
    addressBarPresentation: {
      ...focusedToolbar.addressBarPresentation,
      tabId: 3,
      url: 'https://example.com/other',
    },
    bookmarkActionVisible: true,
    bookmarkActionEnabled: true,
    bookmarkActionBookmarked: false,
  }
  const calls: string[] = []
  const actions = {
    tabs,
    tabGroups: [],
    tabSlots: [],
    setActiveTab: async (tabId: number, options?: { focusedCellId?: string }) => {
      calls.push(`activate:${tabId}:${options?.focusedCellId ?? ''}`)
    },
    focusSplitCell: async (cellId: string) => {
      calls.push(`focus-cell:${cellId}`)
    },
  } as unknown as NativeBrowserShellCommandActions
  const effects = {
    openBookmarkEditor: async (
      intent: Extract<NativeBrowserShellIntent, { action: 'open-bookmark-editor' }>,
    ) => {
      calls.push(`bookmark:${intent.tabId}:${intent.cellId ?? 'single'}`)
      return true
    },
  } as unknown as NativeBrowserShellIntentEffects
  const intent = {
    protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
    commandId: 'native-bookmark-inactive',
    sourceRevision: state.revision,
    sourceNativeRevision: state.nativeRevision,
    sourceNativeLayoutRevision: state.nativeLayoutRevision,
    shellId: state.shellId,
    action: 'open-bookmark-editor',
    tabId: 3,
    cellId: 'cell-3',
    anchorRect: { x: 1, y: 2, width: 24, height: 24 },
  } as const

  assert.deepEqual(await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    intent,
    state: { ...state, splitPaneToolbars: [focusedToolbar, inactiveToolbar] },
  }), {
    status: 'accepted',
    acceptedRevision: null,
    acceptedLayoutRevision: null,
    message: null,
  })
  assert.deepEqual(calls, [
    'activate:3:cell-3',
    'focus-cell:cell-3',
    'bookmark:3:cell-3',
  ])

  assert.deepEqual(await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    intent: { ...intent, commandId: 'native-bookmark-stale', cellId: 'missing-cell' },
    state: { ...state, splitPaneToolbars: [focusedToolbar, inactiveToolbar] },
  }), {
    status: 'rejected',
    acceptedRevision: null,
    acceptedLayoutRevision: null,
    message: 'The native bookmark action is not available.',
  })
})

test('native PWA control is identity-fenced for every ready split pane', async () => {
  const { state, tabs } = nativeShellTestState()
  const focusedToolbar = state.splitPaneToolbars[0]!
  const inactiveToolbar = {
    ...focusedToolbar,
    cellId: 'cell-3',
    tabId: 3,
    addressBarPresentation: {
      ...focusedToolbar.addressBarPresentation,
      tabId: 3,
      url: 'https://installable.example.test/',
    },
    pwaInstallActionVisible: true,
    pwaInstallActionEnabled: true,
    pwaInstallAppName: 'Inactive App',
  }
  const calls: string[] = []
  const actions = {
    tabs,
    tabGroups: [],
    tabSlots: [],
    setActiveTab: async (tabId: number, options?: { focusedCellId?: string }) => {
      calls.push(`activate:${tabId}:${options?.focusedCellId ?? ''}`)
    },
    focusSplitCell: async (cellId: string) => {
      calls.push(`focus-cell:${cellId}`)
    },
  } as unknown as NativeBrowserShellCommandActions
  const effects = {
    installPwa: async (
      intent: Extract<NativeBrowserShellIntent, { action: 'install-pwa' }>,
    ) => {
      calls.push(`pwa:${intent.tabId}:${intent.cellId ?? 'single'}`)
      return true
    },
  } as unknown as NativeBrowserShellIntentEffects
  const intent = {
    protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
    commandId: 'native-pwa-inactive',
    sourceRevision: state.revision,
    sourceNativeRevision: state.nativeRevision,
    sourceNativeLayoutRevision: state.nativeLayoutRevision,
    shellId: state.shellId,
    action: 'install-pwa',
    tabId: 3,
    cellId: 'cell-3',
  } as const
  const splitState = { ...state, splitPaneToolbars: [focusedToolbar, inactiveToolbar] }

  assert.equal((await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    intent,
    state: splitState,
  })).status, 'accepted')
  assert.deepEqual(calls, [
    'activate:3:cell-3',
    'focus-cell:cell-3',
    'pwa:3:cell-3',
  ])

  assert.equal((await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    intent: { ...intent, commandId: 'native-pwa-stale', cellId: 'missing-cell' },
    state: splitState,
  })).status, 'rejected')
})

test('native extension actions are identity-fenced for every ready split pane', async () => {
  const { state, tabs } = nativeShellTestState()
  const focusedToolbar = state.splitPaneToolbars[0]!
  const inactiveToolbar = {
    ...focusedToolbar,
    cellId: 'cell-3',
    tabId: 3,
    addressBarPresentation: {
      ...focusedToolbar.addressBarPresentation,
      tabId: 3,
      url: 'https://extension.example.test/',
    },
    extensionToolbarVisible: true,
    extensionActions: [{
      extensionId: 'extension-inactive',
      extensionName: 'Inactive extension',
      title: 'Inactive extension',
      enabled: true,
      toolbarOrder: 0,
      badgeText: '',
      badgeBackgroundColor: [0, 0, 0, 0] as [number, number, number, number],
      badgeTextColor: [255, 255, 255, 255] as [number, number, number, number],
      hasPopup: true,
      popupOpen: false,
      iconUrl: '',
    }],
  }
  const calls: string[] = []
  const actions = {
    tabs,
    tabGroups: [],
    tabSlots: [],
    setActiveTab: async (tabId: number, options?: { focusedCellId?: string }) => {
      calls.push(`activate:${tabId}:${options?.focusedCellId ?? ''}`)
    },
    focusSplitCell: async (cellId: string) => {
      calls.push(`focus-cell:${cellId}`)
    },
  } as unknown as NativeBrowserShellCommandActions
  const effects = {
    executeExtensionAction: async (
      intent: Extract<NativeBrowserShellIntent, { action: 'execute-extension-action' }>,
    ) => {
      calls.push(`extension:${intent.tabId}:${intent.cellId}:${intent.extensionId}`)
      return true
    },
  } as unknown as NativeBrowserShellIntentEffects
  const intent = {
    protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
    commandId: 'native-extension-inactive',
    sourceRevision: state.revision,
    sourceNativeRevision: state.nativeRevision,
    sourceNativeLayoutRevision: state.nativeLayoutRevision,
    shellId: state.shellId,
    action: 'execute-extension-action',
    tabId: 3,
    cellId: 'cell-3',
    extensionId: 'extension-inactive',
    anchorRect: { x: 1, y: 2, width: 28, height: 28 },
  } as const
  const splitState = { ...state, splitPaneToolbars: [focusedToolbar, inactiveToolbar] }

  assert.equal((await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    intent,
    state: splitState,
  })).status, 'accepted')
  assert.deepEqual(calls, [
    'activate:3:cell-3',
    'focus-cell:cell-3',
    'extension:3:cell-3:extension-inactive',
  ])

  assert.equal((await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    intent: { ...intent, commandId: 'native-extension-stale', cellId: 'missing-cell' },
    state: splitState,
  })).status, 'rejected')
})

test('native terminal actions are identity-fenced for every ready split pane', async () => {
  const { state, tabs } = nativeShellTestState()
  const focusedToolbar = state.splitPaneToolbars[0]!
  const inactiveToolbar = {
    ...focusedToolbar,
    cellId: 'cell-3',
    tabId: 3,
    addressBarPresentation: {
      ...focusedToolbar.addressBarPresentation,
      tabId: 3,
      url: 'radius://chat/?id=inactive-terminal',
    },
    terminalActionVisible: true,
    terminalActionEnabled: true,
  }
  const calls: string[] = []
  const actions = {
    tabs,
    tabGroups: [],
    tabSlots: [],
    setActiveTab: async (tabId: number, options?: { focusedCellId?: string }) => {
      calls.push(`activate:${tabId}:${options?.focusedCellId ?? ''}`)
    },
    focusSplitCell: async (cellId: string) => {
      calls.push(`focus-cell:${cellId}`)
    },
  } as unknown as NativeBrowserShellCommandActions
  const effects = {
    toggleTerminal: (
      intent: Extract<NativeBrowserShellIntent, { action: 'toggle-terminal' }>,
    ) => {
      calls.push(`terminal:${intent.tabId}:${intent.cellId}`)
      return true
    },
  } as unknown as NativeBrowserShellIntentEffects
  const intent = {
    protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
    commandId: 'native-terminal-inactive',
    sourceRevision: state.revision,
    sourceNativeRevision: state.nativeRevision,
    sourceNativeLayoutRevision: state.nativeLayoutRevision,
    shellId: state.shellId,
    action: 'toggle-terminal',
    tabId: 3,
    cellId: 'cell-3',
    focusIfOpen: true,
  } as const
  const splitState = { ...state, splitPaneToolbars: [focusedToolbar, inactiveToolbar] }

  assert.equal((await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    intent,
    state: splitState,
  })).status, 'accepted')
  assert.deepEqual(calls, [
    'activate:3:cell-3',
    'focus-cell:cell-3',
    'terminal:3:cell-3',
  ])

  assert.equal((await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    intent: { ...intent, commandId: 'native-terminal-stale', cellId: 'missing-cell' },
    state: splitState,
  })).status, 'rejected')
})

test('native site and permission controls focus and target the exact split pane', async () => {
  const { state, tabs } = nativeShellTestState()
  const focusedToolbar = state.splitPaneToolbars[0]!
  const inactiveToolbar = {
    ...focusedToolbar,
    cellId: 'cell-3',
    tabId: 3,
    addressBarPresentation: {
      ...focusedToolbar.addressBarPresentation,
      tabId: 3,
      url: 'https://inactive.example.test/',
    },
    permissionPromptHost: 'inactive.example.test',
    permissionPromptId: 'permission-inactive',
    permissionPromptKind: 'camera',
    siteMenuVisible: true,
    siteActionEnabled: true,
    siteActionMenuOpen: false,
  }
  const calls: string[] = []
  const actions = {
    tabs,
    tabGroups: [],
    tabSlots: [],
    setActiveTab: async (tabId: number, options?: { focusedCellId?: string }) => {
      calls.push(`activate:${tabId}:${options?.focusedCellId ?? ''}`)
    },
    focusSplitCell: async (cellId: string) => {
      calls.push(`focus-cell:${cellId}`)
    },
  } as unknown as NativeBrowserShellCommandActions
  const effects = {
    openPermissionPrompt: async (
      intent: Extract<NativeBrowserShellIntent, { action: 'open-permission-prompt' }>,
    ) => {
      calls.push(`permission:${intent.tabId}:${intent.cellId}:${intent.promptId}`)
      return true
    },
    openSiteMenu: async (
      intent: Extract<NativeBrowserShellIntent, { action: 'open-site-menu' }>,
    ) => {
      calls.push(`site:${intent.tabId}:${intent.cellId}`)
      return true
    },
  } as unknown as NativeBrowserShellIntentEffects
  const splitState = {
    ...state,
    splitPaneToolbars: [focusedToolbar, inactiveToolbar],
  }
  const envelope = {
    protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
    sourceRevision: state.revision,
    sourceNativeRevision: state.nativeRevision,
    sourceNativeLayoutRevision: state.nativeLayoutRevision,
    shellId: state.shellId,
  } as const

  assert.equal((await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    state: splitState,
    intent: {
      ...envelope,
      commandId: 'inactive-site',
      action: 'open-site-menu',
      tabId: 3,
      cellId: 'cell-3',
      anchorRect: { x: 1, y: 2, width: 24, height: 24 },
    },
  })).status, 'accepted')
  assert.equal((await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    state: splitState,
    intent: {
      ...envelope,
      commandId: 'inactive-permission',
      action: 'open-permission-prompt',
      tabId: 3,
      cellId: 'cell-3',
      promptId: 'permission-inactive',
      anchorRect: { x: 1, y: 2, width: 24, height: 24 },
    },
  })).status, 'accepted')
  assert.deepEqual(calls, [
    'activate:3:cell-3',
    'focus-cell:cell-3',
    'site:3:cell-3',
    'activate:3:cell-3',
    'focus-cell:cell-3',
    'permission:3:cell-3:permission-inactive',
  ])

  assert.equal((await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    state: splitState,
    intent: {
      ...envelope,
      commandId: 'stale-site-cell',
      action: 'open-site-menu',
      tabId: 3,
      cellId: 'missing-cell',
      anchorRect: { x: 1, y: 2, width: 24, height: 24 },
    },
  })).status, 'rejected')
})

test('focused split toolbar actions target only the identity-fenced active pane', async () => {
  const { state, tabs } = nativeShellTestState()
  const calls: string[] = []
  const focusedToolbar = state.splitPaneToolbars[0]
    ? {
        ...state.splitPaneToolbars[0],
        terminalActionVisible: true,
        terminalActionEnabled: true,
        diffActionVisible: true,
        diffActionEnabled: true,
        pwaInstallActionVisible: true,
        pwaInstallActionEnabled: true,
        bookmarkActionVisible: true,
        bookmarkActionEnabled: true,
        permissionPromptId: 'permission-focused',
        siteMenuVisible: true,
        siteActionEnabled: true,
        extensionToolbarVisible: true,
        extensionActions: [{
          extensionId: 'extension-focused',
          extensionName: 'Focused extension',
          title: 'Focused extension',
          enabled: true,
          toolbarOrder: 0,
          badgeText: '',
          badgeBackgroundColor: [0, 0, 0, 0] as [number, number, number, number],
          badgeTextColor: [255, 255, 255, 255] as [number, number, number, number],
          hasPopup: false,
          popupOpen: false,
          iconUrl: '',
        }],
      }
    : null
  const focusedState = {
    ...state,
    splitPaneToolbars: focusedToolbar ? [focusedToolbar] : [],
  }
  const actions = {
    tabs,
    tabGroups: [],
    tabSlots: [],
  } as unknown as NativeBrowserShellCommandActions
  const effects = {
    focusAddress: (tabId: number) => {
      calls.push(`focus-address:${tabId}`)
    },
    toggleTerminal: (intent: Extract<NativeBrowserShellIntent, { action: 'toggle-terminal' }>) => {
      calls.push(`terminal:${intent.tabId}`)
      return true
    },
    openProjectGitDiff: async (
      intent: Extract<NativeBrowserShellIntent, { action: 'open-project-git-diff' }>,
    ) => {
      calls.push(`diff:${intent.tabId}`)
      return true
    },
    installPwa: async (intent: Extract<NativeBrowserShellIntent, { action: 'install-pwa' }>) => {
      calls.push(`pwa:${intent.tabId}`)
      return true
    },
    openBookmarkEditor: async (
      intent: Extract<NativeBrowserShellIntent, { action: 'open-bookmark-editor' }>,
    ) => {
      calls.push(`bookmark:${intent.tabId}`)
      return true
    },
    openPermissionPrompt: async (
      intent: Extract<NativeBrowserShellIntent, { action: 'open-permission-prompt' }>,
    ) => {
      calls.push(`permission:${intent.tabId}`)
      return true
    },
    openSiteMenu: async (
      intent: Extract<NativeBrowserShellIntent, { action: 'open-site-menu' }>,
    ) => {
      calls.push(`site:${intent.tabId}`)
      return true
    },
    executeExtensionAction: async (
      intent: Extract<NativeBrowserShellIntent, { action: 'execute-extension-action' }>,
    ) => {
      calls.push(`extension:${intent.tabId}:${intent.extensionId}`)
      return true
    },
    openExtensionActionContextMenu: async (
      intent: Extract<NativeBrowserShellIntent, { action: 'open-extension-action-context-menu' }>,
    ) => {
      calls.push(`extension-context:${intent.tabId}:${intent.extensionId}`)
      return true
    },
  } as unknown as NativeBrowserShellIntentEffects
  const envelope = {
    protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
    sourceRevision: state.revision,
    sourceNativeRevision: state.nativeRevision,
    sourceNativeLayoutRevision: state.nativeLayoutRevision,
    shellId: state.shellId,
  } as const
  const addressIntent = {
    ...envelope, commandId: 'focused-address', action: 'focus-address', tabId: 2,
  } satisfies NativeBrowserShellIntent
  const intents: NativeBrowserShellIntent[] = [
    addressIntent,
    {
      ...envelope,
      commandId: 'focused-terminal',
      action: 'toggle-terminal',
      tabId: 2,
      cellId: 'cell-2',
    },
    {
      ...envelope,
      commandId: 'focused-diff',
      action: 'open-project-git-diff',
      tabId: 2,
      cellId: 'cell-2',
    },
    {
      ...envelope,
      commandId: 'focused-pwa',
      action: 'install-pwa',
      tabId: 2,
      cellId: 'cell-2',
    },
    {
      ...envelope,
      commandId: 'focused-bookmark',
      action: 'open-bookmark-editor',
      tabId: 2,
      cellId: 'cell-2',
      anchorRect: { x: 1, y: 2, width: 24, height: 24 },
    },
    {
      ...envelope,
      commandId: 'focused-permission',
      action: 'open-permission-prompt',
      tabId: 2,
      cellId: 'cell-2',
      promptId: 'permission-focused',
      anchorRect: { x: 1, y: 2, width: 24, height: 24 },
    },
    {
      ...envelope,
      commandId: 'focused-site',
      action: 'open-site-menu',
      tabId: 2,
      cellId: 'cell-2',
      anchorRect: { x: 1, y: 2, width: 24, height: 24 },
    },
    {
      ...envelope,
      commandId: 'focused-extension',
      action: 'execute-extension-action',
      tabId: 2,
      cellId: 'cell-2',
      extensionId: 'extension-focused',
      anchorRect: { x: 1, y: 2, width: 28, height: 28 },
    },
    {
      ...envelope,
      commandId: 'focused-extension-context',
      action: 'open-extension-action-context-menu',
      tabId: 2,
      cellId: 'cell-2',
      extensionId: 'extension-focused',
      anchorRect: { x: 1, y: 2, width: 28, height: 28 },
      point: { x: 8, y: 12 },
    },
  ]

  for (const nativeIntent of intents) {
    assert.equal((await dispatchNativeBrowserShellIntent({
      actions,
      effects,
      intent: nativeIntent,
      state: focusedState,
    })).status, 'accepted')
  }
  assert.deepEqual(calls, [
    'focus-address:2',
    'terminal:2',
    'diff:2',
    'pwa:2',
    'bookmark:2',
    'permission:2',
    'site:2',
    'extension:2:extension-focused',
    'extension-context:2:extension-focused',
  ])

  const staleIntent = {
    ...addressIntent,
    commandId: 'focused-terminal-stale',
    tabId: 3,
  }
  assert.equal((await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    intent: staleIntent,
    state: focusedState,
  })).status, 'rejected')

  assert.equal((await dispatchNativeBrowserShellIntent({
    actions,
    effects,
    intent: {
      ...envelope,
      action: 'focus-address',
      commandId: 'focused-address-stale',
      tabId: 3,
    },
    state: focusedState,
  })).status, 'rejected')
})

test('native shell intent parser admits only known tab, group, reorder, and resize operations', () => {
  const envelope = {
    protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
    commandId: 'command-1',
    sourceRevision: 7,
    sourceNativeRevision: 5,
    sourceNativeLayoutRevision: 3,
    shellId: 'shell-1',
  } as const
  assert.deepEqual(parseNativeBrowserShellIntent(JSON.stringify({
    ...envelope,
    action: 'tab-command',
    tabId: 42,
    command: 'duplicate',
  })), {
    ...envelope,
    action: 'tab-command',
    tabId: 42,
    command: 'duplicate',
  })
  assert.deepEqual(parseNativeBrowserShellIntent(JSON.stringify({
    ...envelope,
    commandId: 'command-2',
    action: 'focus-split-cell',
    tabId: 42,
    cellId: 'cell-42',
  })), {
    ...envelope,
    commandId: 'command-2',
    action: 'focus-split-cell',
    tabId: 42,
    cellId: 'cell-42',
  })
  assert.deepEqual(parseNativeBrowserShellIntent(JSON.stringify({
    ...envelope,
    commandId: 'command-resize-split',
    action: 'resize-split',
    sessionId: 'resize-session-1',
    sequence: 2,
    phase: 'commit',
    splitId: 'split-1',
    beforeIndex: 0,
    sizes: [0.6, 0.4],
  })), {
    ...envelope,
    commandId: 'command-resize-split',
    action: 'resize-split',
    sessionId: 'resize-session-1',
    sequence: 2,
    phase: 'commit',
    splitId: 'split-1',
    beforeIndex: 0,
    sizes: [0.6, 0.4],
  })
  assert.equal(parseNativeBrowserShellIntent(JSON.stringify({
    ...envelope,
    commandId: 'command-invalid-resize-split',
    action: 'resize-split',
    sessionId: 'resize-session-1',
    sequence: 2,
    phase: 'commit',
    splitId: 'split-1',
    beforeIndex: 0,
    sizes: [1, 0],
  })), null)
  assert.deepEqual(parseNativeBrowserShellIntent(JSON.stringify({
    ...envelope,
    commandId: 'command-close-split',
    action: 'close-split-cell',
    tabId: 42,
    cellId: 'cell-42',
  })), {
    ...envelope,
    commandId: 'command-close-split',
    action: 'close-split-cell',
    tabId: 42,
    cellId: 'cell-42',
  })
  assert.deepEqual(parseNativeBrowserShellIntent(JSON.stringify({
    ...envelope,
    commandId: 'command-3',
    action: 'open-tab-search',
    anchorRect: { x: 170, y: 9, width: 42, height: 32 },
  })), {
    ...envelope,
    commandId: 'command-3',
    action: 'open-tab-search',
    anchorRect: { x: 170, y: 9, width: 42, height: 32 },
  })
  assert.deepEqual(parseNativeBrowserShellIntent(JSON.stringify({
    ...envelope,
    commandId: 'command-4',
    action: 'hover-tab',
    tabId: 42,
    anchorRect: { x: 8, y: 90, width: 210, height: 34 },
  })), {
    ...envelope,
    commandId: 'command-4',
    action: 'hover-tab',
    tabId: 42,
    anchorRect: { x: 8, y: 90, width: 210, height: 34 },
  })
  assert.deepEqual(parseNativeBrowserShellIntent(JSON.stringify({
    ...envelope,
    commandId: 'command-5',
    action: 'leave-tab',
    tabId: 42,
  })), {
    ...envelope,
    commandId: 'command-5',
    action: 'leave-tab',
    tabId: 42,
  })
  assert.deepEqual(parseNativeBrowserShellIntent(JSON.stringify({
    ...envelope,
    commandId: 'command-split-menu',
    action: 'open-split-menu',
    tabId: 42,
    cellId: 'cell-42',
    anchorRect: { x: 948, y: 12, width: 24, height: 24 },
  })), {
    ...envelope,
    commandId: 'command-split-menu',
    action: 'open-split-menu',
    tabId: 42,
    cellId: 'cell-42',
    anchorRect: { x: 948, y: 12, width: 24, height: 24 },
  })
  assert.equal(parseNativeBrowserShellIntent(JSON.stringify({
    ...envelope,
    commandId: 'command-split-menu-missing-cell',
    action: 'open-split-menu',
    tabId: 42,
    anchorRect: { x: 948, y: 12, width: 24, height: 24 },
  })), null)
  assert.deepEqual(parseNativeBrowserShellIntent(JSON.stringify({
    ...envelope,
    commandId: 'command-split-menu-select',
    action: 'split-menu-command',
    tabId: 42,
    cellId: 'cell-42',
    command: 'select',
    targetTabId: 43,
  })), {
    ...envelope,
    commandId: 'command-split-menu-select',
    action: 'split-menu-command',
    tabId: 42,
    cellId: 'cell-42',
    command: 'select',
    targetTabId: 43,
  })
  assert.equal(parseNativeBrowserShellIntent(JSON.stringify({
    ...envelope,
    commandId: 'command-split-menu-invalid-target',
    action: 'split-menu-command',
    tabId: 42,
    cellId: 'cell-42',
    command: 'move-tab-left',
    targetTabId: 43,
  })), null)
  assert.deepEqual(parseNativeBrowserShellIntent(JSON.stringify({
    ...envelope,
    commandId: 'command-bookmark-editor',
    action: 'open-bookmark-editor',
    tabId: 42,
    cellId: 'cell-42',
    anchorRect: { x: 922, y: 12, width: 24, height: 24 },
  })), {
    ...envelope,
    commandId: 'command-bookmark-editor',
    action: 'open-bookmark-editor',
    tabId: 42,
    cellId: 'cell-42',
    anchorRect: { x: 922, y: 12, width: 24, height: 24 },
  })
  assert.equal(parseNativeBrowserShellIntent(JSON.stringify({
    ...envelope,
    commandId: 'command-bookmark-editor-missing-cell',
    action: 'open-bookmark-editor',
    tabId: 42,
    anchorRect: { x: 922, y: 12, width: 24, height: 24 },
  })), null)
  assert.deepEqual(parseNativeBrowserShellIntent(JSON.stringify({
    ...envelope,
    commandId: 'command-6',
    action: 'open-tab-context-menu',
    tabId: 42,
    groupId: 'group-1',
    anchorRect: { x: 8, y: 90, width: 210, height: 34 },
    point: { x: 30, y: 104 },
  })), {
    ...envelope,
    commandId: 'command-6',
    action: 'open-tab-context-menu',
    tabId: 42,
    groupId: 'group-1',
    anchorRect: { x: 8, y: 90, width: 210, height: 34 },
    point: { x: 30, y: 104 },
  })
  assert.deepEqual(parseNativeBrowserShellIntent(JSON.stringify({
    ...envelope,
    commandId: 'command-7',
    action: 'open-group-context-menu',
    groupId: 'group-1',
    anchorRect: { x: 8, y: 90, width: 210, height: 34 },
    point: { x: 30, y: 104 },
  })), {
    ...envelope,
    commandId: 'command-7',
    action: 'open-group-context-menu',
    groupId: 'group-1',
    anchorRect: { x: 8, y: 90, width: 210, height: 34 },
    point: { x: 30, y: 104 },
  })
  assert.deepEqual(parseNativeBrowserShellIntent(JSON.stringify({
    ...envelope,
    commandId: 'command-8',
    action: 'resize-sidebar',
    width: 280,
  })), {
    ...envelope,
    commandId: 'command-8',
    action: 'resize-sidebar',
    width: 280,
  })
  assert.deepEqual(parseNativeBrowserShellIntent(JSON.stringify({
    ...envelope,
    commandId: 'command-9',
    action: 'reorder-tab',
    tabId: 42,
    tabIds: [42, 43],
    targetTabId: 7,
    targetGroupId: 'group-2',
    targetGroupTabIndex: 1,
    targetPinned: true,
    targetPinnedIndex: null,
    targetPosition: 'after',
    index: 3,
  })), {
    ...envelope,
    commandId: 'command-9',
    action: 'reorder-tab',
    tabId: 42,
    tabIds: [42, 43],
    targetTabId: 7,
    targetGroupId: 'group-2',
    targetGroupTabIndex: 1,
    targetPinned: true,
    targetPinnedIndex: null,
    targetPosition: 'after',
    index: 3,
  })
  assert.deepEqual(parseNativeBrowserShellIntent(JSON.stringify({
    ...envelope,
    commandId: 'command-10',
    action: 'reorder-group',
    groupId: 'group-2',
    index: 4,
    targetPinned: false,
    targetSectionIndex: 1,
  })), {
    ...envelope,
    commandId: 'command-10',
    action: 'reorder-group',
    groupId: 'group-2',
    index: 4,
    targetPinned: false,
    targetSectionIndex: 1,
  })
  assert.equal(parseNativeBrowserShellIntent(JSON.stringify({
    ...envelope,
    commandId: 'command-11',
    action: 'tab-command',
    tabId: 42,
    command: 'delete-everything',
  })), null)
  assert.equal(parseNativeBrowserShellIntent(JSON.stringify({
    ...envelope,
    commandId: 'command-12',
    action: 'resize-sidebar',
    width: 9_999,
  })), null)
  assert.equal(parseNativeBrowserShellIntent(JSON.stringify({
    ...envelope,
    protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION + 1,
    action: 'new-tab',
  })), null)
  assert.equal(parseNativeBrowserShellIntent(JSON.stringify({
    ...envelope,
    commandId: '',
    action: 'new-tab',
  })), null)
  for (const [index, action] of [
    'navigate-back',
    'navigate-forward',
    'reload-active-tab',
    'focus-address',
  ].entries()) {
    assert.equal(parseNativeBrowserShellIntent(JSON.stringify({
      ...envelope,
      commandId: `missing-toolbar-tab-${index}`,
      action,
    })), null)
  }
})


test('agent control identity survives native projection without changing browser structure', () => {
  const { input } = nativeShellTestState()
  const state = sanitizeNativeBrowserShellState(selectNativeBrowserShellState({
    ...input, agentControlIds: new Map([[3, 'request:turn']]),
  }))
  assert.equal(state.tabs.find(tab => tab.tabId === 3)?.agentControlId, 'request:turn')
  assert.equal(state.tabs.find(tab => tab.tabId === 2)?.agentControlId, undefined)
  assert.deepEqual(state.splitLayout, selectNativeBrowserShellState(input).splitLayout)
  assert.equal(sanitizeNativeBrowserShellState({ tabs: [{ tabId: 1, agentControlId: 'x'.repeat(1001) }] }).tabs[0]?.agentControlId, undefined)
})

test('native agent buttons route the presented run identity and reject missing or dead targets', async () => {
  const { state, tabs } = nativeShellTestState()
  const calls: unknown[] = []
  const actions = { tabs } as NativeBrowserShellCommandActions
  const effects = { controlAgentTab: async (...args: unknown[]) => { calls.push(args); return true } } as unknown as NativeBrowserShellIntentEffects
  for (const command of ['agent-take-control', 'agent-stop'] as const) {
    const intent = parseNativeBrowserShellIntent(JSON.stringify({ protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
      shellId: state.shellId, commandId: command, sourceRevision: state.revision,
      sourceNativeRevision: state.nativeRevision, sourceNativeLayoutRevision: state.nativeLayoutRevision,
      action: 'tab-command', tabId: 3, command, value: 'request:turn' }))
    assert.ok(intent)
    assert.equal((await dispatchNativeBrowserShellIntent({ state, actions, effects, intent })).status, 'accepted')
    assert.equal((await dispatchNativeBrowserShellIntent({ state, actions, effects,
      intent: { ...intent, action: 'tab-command', tabId: 3, command, value: undefined },
    })).status, 'rejected')
    assert.equal((await dispatchNativeBrowserShellIntent({ state, actions, effects,
      intent: { ...intent, action: 'tab-command', tabId: 999, command, value: 'request:turn' },
    })).status, 'rejected')
  }
  assert.deepEqual(calls, [[3, 'request:turn', 'take-control'], [3, 'request:turn', 'stop']])
})
