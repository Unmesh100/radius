import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

import { loadSourceDeclarations } from '../helpers/source-declarations'
import {
  basicGroupMenu,
  basicSectionMenu,
  basicTabMenu,
} from '../../src/main/browser-runtime/basic-tab-menu'
import { spaceContextMenuItems } from '../../src/main/features/profiles/space-context-menu'
import { buildTabContextMenuModel } from '../../src/main/features/tabs/tab-context-menu-model'
import type { ApplicationMenuDeps } from '../../src/main/lib/application-menu'
import { groupChatHistoryEntriesByCreatedDate } from '../../src/main/lib/chat/chat-history-menu-groups'
import { projectAppKitWindow } from '../../src/shared/browser-runtime/appkit-projection'
import * as i18n from '../../src/shared/i18n'
import { syncRadiusLanguage, t, zhCN } from '../../src/shared/i18n'
import type { NativeBrowserShellIntent } from '../../src/shared/native-shell/contracts'
import {
  BROWSER_SHORTCUTS,
  getDefaultShortcutAccelerator,
  isShortcutEnabledOnPlatform,
  type BrowserShortcutSnapshotEntry,
} from '../../src/shared/shortcuts/contracts'
import type { BrowserShellUpdateState } from '../../src/shared/updates/contracts'
import { getNativeUpdatePresentation } from '../../src/shared/updates/native-update-presentation'

function buildTestShortcutSnapshot(): BrowserShortcutSnapshotEntry[] {
  return BROWSER_SHORTCUTS.filter((entry) => isShortcutEnabledOnPlatform(entry, 'darwin')).map((entry) => {
    const accelerator = getDefaultShortcutAccelerator(entry.id, 'darwin')
    return {
      id: entry.id,
      label: entry.label,
      description: entry.description,
      category: entry.category,
      accelerator,
      defaultAccelerator: accelerator,
      display: accelerator,
      defaultDisplay: accelerator,
      normalizedAccelerator: accelerator,
      normalizedAlternateAccelerators: [],
      remappable: entry.remappable !== false,
      conflictPolicy: entry.defaultConflictPolicy ?? 'radius-first',
      defaultConflictPolicy: entry.defaultConflictPolicy ?? 'radius-first',
      register: entry.register,
      scope: entry.scope,
      target: entry.target,
      menu: entry.menu,
      conflicts: [],
    }
  })
}

function createMenuDeps(): ApplicationMenuDeps {
  const now = Date.UTC(2026, 11, 12, 12, 0, 0)
  const recentChats = Array.from({ length: 6 }, (_, index) => ({
    conversationId: `chat-${index + 1}`,
    label: `Chat ${index + 1}`,
    createdAt: now - index * 86_400_000,
    updatedAt: now - index * 3_600_000,
    persistenceRootPath: '/tmp/radius-project',
    workspaceKind: 'project' as const,
    projectLabel: 'radius',
    projectPath: '/tmp/radius-project',
  }))
  return {
    createWindow: () => {},
    createPrivateWindow: () => {},
    openSettings: () => {},
    getUpdateState: () => ({
      status: 'no-update',
      currentVersion: '0.1.106',
      channel: 'stable',
      requestedChannel: 'stable',
      updateChecksEnabled: true,
      buildMetadata: {},
    } as BrowserShellUpdateState),
    runUpdateAction: () => {},
    openProfileWindow: () => {},
    createSpace: () => {},
    setDefaultBrowser: () => {},
    keepInDock: () => {},
    isDefaultBrowser: () => false,
    listProfiles: () => [{ id: 'work', name: 'Work', partition: 'persist:work', createdAtMs: 1 }],
    getFocusedProfileId: () => 'work',
    listRecentChats: () => recentChats,
    openRecentChat: () => {},
    dev: {
      showDevMenu: true,
      forceUpdateButtonVisible: false,
      setForceUpdateButtonVisible: () => {},
      worktreeCreationDebugScenario: 'normal',
      setWorktreeCreationDebugScenario: () => {},
      populateNewUserEducationTabs: () => {},
    },
  }
}

function loadApplicationMenuHarness(
  shortcutSnapshot: BrowserShortcutSnapshotEntry[],
  platform: NodeJS.Platform = 'darwin',
) {
  const source = readFileSync(
    new URL('../../src/main/lib/application-menu.ts', import.meta.url),
    'utf8',
  )
  const executable = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText

  let installedAppMenu: Array<Record<string, unknown>> = []
  let installedDockMenu: Array<Record<string, unknown>> = []
  const findUpdateItem = (items: Array<Record<string, unknown>>): Record<string, unknown> | undefined =>
    items
      .flatMap((item) => [item, ...(Array.isArray(item.submenu) ? (item.submenu as Array<Record<string, unknown>>) : [])])
      .find((item) => item.id === 'radius-update')

  const exports = {} as {
    installApplicationMenu: (deps: ApplicationMenuDeps) => void
    refreshApplicationMenu: () => void
    syncApplicationUpdateMenu: (state: BrowserShellUpdateState) => void
  }

  const evaluate = new Function('exports', 'process', 'require', executable) as (
    moduleExports: typeof exports,
    moduleProcess: { platform: NodeJS.Platform; env: Record<string, string> },
    moduleRequire: (name: string) => unknown,
  ) => void

  evaluate(
    exports,
    { platform, env: { BROWSER_SHELL_REPLAY_MENU: '1' } },
    (name: string) => {
      if (name === 'electron') {
        return {
          app: {
            getName: () => 'Radius',
            isPackaged: true,
            showAboutPanel: () => {},
            dock: {
              setMenu: (template: Array<Record<string, unknown>>) => {
                installedDockMenu = template
              },
            },
          },
          webContents: { getFocusedWebContents: () => null },
          Menu: {
            buildFromTemplate: (template: Array<Record<string, unknown>>) => template,
            setApplicationMenu: (template: Array<Record<string, unknown>>) => {
              installedAppMenu = template
            },
            getApplicationMenu: () => ({
              getMenuItemById: (id: string) =>
                id === 'radius-update' ? findUpdateItem(installedAppMenu) ?? null : null,
            }),
          },
        }
      }
      if (name === '@shared/i18n') return i18n
      if (name.endsWith('/browser-shortcuts')) return { runBrowserShortcut: () => {} }
      if (name.endsWith('/synthetic-key-log')) return { recentSyntheticKeys: () => [] }
      if (name.endsWith('/keybindings-store')) {
        return { getEffectiveShortcutEntries: () => shortcutSnapshot }
      }
      if (name.endsWith('/replay-menu')) {
        return {
          buildReplayMenuItems: () => [{ label: t('contextMenu.replay.statusOff'), enabled: false }],
        }
      }
      if (name.endsWith('/chat-history-menu-groups')) {
        return { groupChatHistoryEntriesByCreatedDate }
      }
      if (name.endsWith('/native-update-presentation')) {
        return { getNativeUpdatePresentation }
      }
      return {}
    },
  )

  return {
    installApplicationMenu: exports.installApplicationMenu,
    refreshApplicationMenu: exports.refreshApplicationMenu,
    syncApplicationUpdateMenu: exports.syncApplicationUpdateMenu,
    getAppMenu: () => installedAppMenu,
    getDockMenu: () => installedDockMenu,
    getUpdateItem: () => findUpdateItem(installedAppMenu),
  }
}

test('menu catalog covers macOS HIG terminology and source files carry no typeof t fallbacks', () => {
  assert.equal(zhCN.appMenu?.view, '显示')
  assert.equal(zhCN.appMenu?.keepInDock, '在程序坞中保留…')
  assert.equal(zhCN.appMenu?.role?.hide, '隐藏 {{name}}')
  assert.equal(zhCN.appMenu?.role?.quit, '退出 {{name}}')
  assert.equal(zhCN.contextMenu?.tab?.openInFinder, '在访达中打开')
  assert.equal(zhCN.contextMenu?.tab?.newWorktree, '新建 Worktree')
  assert.equal(zhCN.contextMenu?.tab?.deleteWorktree, '删除 Worktree…')
  assert.equal(zhCN.appMenu?.dock?.newIncognitoWindow, '新建无痕窗口')
  assert.equal(zhCN.contextMenu?.space?.setProfile, '设置配置')

  const appMenuSource = readFileSync(new URL('../../src/main/lib/application-menu.ts', import.meta.url), 'utf8')
  const replayMenuSource = readFileSync(new URL('../../src/main/lib/replay/replay-menu.ts', import.meta.url), 'utf8')
  const bookmarkOverflowSource = readFileSync(
    new URL('../../src/main/features/bookmarks/bookmark-overflow-menu.ts', import.meta.url),
    'utf8',
  )
  assert.doesNotMatch(appMenuSource, /typeof t === 'function'|function tr\(|localizeUpdateButtonLabel|getRadiusLocale\(\)\s*===\s*'zh-CN'/)
  assert.doesNotMatch(replayMenuSource, /getRadiusLocale\(\)\s*===\s*'zh-CN'/)
  assert.doesNotMatch(bookmarkOverflowSource, /typeof t === 'function'|\bconst tr =/)
})

test('application menu leaves Electron role labels unset in English and includes {{name}} in zh-CN', (context) => {
  context.after(() => {
    syncRadiusLanguage('en')
  })

  const deps = createMenuDeps()
  const shortcutSnapshot = buildTestShortcutSnapshot()
  const harness = loadApplicationMenuHarness(shortcutSnapshot)

  syncRadiusLanguage('en')
  harness.installApplicationMenu(deps)
  const enMenu = harness.getAppMenu()
  assert.deepEqual(
    enMenu.map((item) => item.label ?? `role:${String(item.role)}`),
    ['Radius', 'File', 'role:editMenu', 'View', 'History', 'Dev', 'Replay', 'Window', 'Help'],
  )

  const enAppSubmenu = (enMenu[0].submenu ?? []) as Array<{ role?: string; label?: string }>
  for (const role of ['services', 'hide', 'hideOthers', 'unhide', 'quit']) {
    const roleEntry = enAppSubmenu.find((item) => item.role === role)
    assert.ok(roleEntry, `expected Electron role ${role} in English App submenu`)
    assert.equal(roleEntry.label, undefined, `English role ${role} must omit label so Electron defaults apply`)
  }
  const enEditSubmenu = (enMenu[2].submenu ?? []) as Array<{ role?: string; label?: string }>
  for (const role of ['undo', 'redo', 'cut', 'copy', 'paste', 'pasteAndMatchStyle', 'delete', 'selectAll']) {
    const roleEntry = enEditSubmenu.find((item) => item.role === role)
    assert.ok(roleEntry, `expected Electron role ${role} in English Edit submenu`)
    assert.equal(roleEntry.label, undefined, `English role ${role} must omit label`)
  }

  const enWindowSubmenu = (enMenu[7].submenu ?? []) as Array<{ role?: string; label?: string }>
  const enNestedWindowRole = enWindowSubmenu.find((item) => item.role === 'window')
  assert.ok(enNestedWindowRole, 'expected nested Electron role window in English Window submenu')
  assert.equal(enNestedWindowRole.label, undefined, 'English nested role window must omit label')

  const enDock = harness.getDockMenu()
  assert.deepEqual(
    enDock.map((item) => item.label),
    ['New Window', 'New Incognito Window'],
  )

  syncRadiusLanguage('zh-CN')
  harness.refreshApplicationMenu()
  const zhMenu = harness.getAppMenu()
  assert.deepEqual(
    zhMenu.map((item) => item.label),
    ['Radius', '文件', '编辑', '显示', '历史记录', '开发', '回放', '窗口', '帮助'],
  )

  const appSubmenu = (zhMenu[0].submenu ?? []) as Array<{ label?: string }>
  const appLabels = appSubmenu.map((item) => item.label).filter(Boolean)
  assert.deepEqual(appLabels, [
    '关于 Radius',
    '检查更新…',
    '设置…',
    '设为默认浏览器',
    '在程序坞中保留…',
    '服务',
    '隐藏 Radius',
    '隐藏其他',
    '全部显示',
    '退出 Radius',
  ])

  const fileSubmenu = (zhMenu[1].submenu ?? []) as Array<{ label?: string; submenu?: Array<{ label?: string }> }>
  assert.deepEqual(
    fileSubmenu.map((item) => item.label).filter(Boolean),
    [
      '新建无痕窗口',
      '新建标签页',
      '打开项目文件夹…',
      '关闭标签页',
      '重新打开关闭的标签页',
      '用当前配置新建窗口',
      '打开配置…',
    ],
  )
  const openProfileSubmenu = fileSubmenu.find((item) => item.label === '打开配置…')?.submenu ?? []
  assert.deepEqual(
    openProfileSubmenu.map((item) => item.label).filter(Boolean),
    ['Work', '新建空间…', '管理配置…'],
  )

  const editSubmenu = (zhMenu[2].submenu ?? []) as Array<{ label?: string }>
  assert.ok(editSubmenu.some((item) => item.label === '撤销'))
  assert.ok(editSubmenu.some((item) => item.label === '粘贴并匹配样式'))
  assert.ok(editSubmenu.some((item) => item.label === '在页面中查找'))

  const viewSubmenu = (zhMenu[3].submenu ?? []) as Array<{ label?: string }>
  assert.ok(viewSubmenu.some((item) => item.label === '显示或隐藏侧边栏'))
  assert.ok(viewSubmenu.some((item) => item.label === '聚焦上方分屏窗格'))
  assert.ok(viewSubmenu.some((item) => item.label === '聚焦下方分屏窗格'))
  assert.ok(viewSubmenu.some((item) => item.label === '进入全屏'))

  const historySubmenu = (zhMenu[4].submenu ?? []) as Array<{ label?: string; submenu?: Array<{ label?: string }> }>
  assert.ok(historySubmenu.some((item) => item.label === '打开历史记录'))
  assert.ok(historySubmenu.some((item) => item.label === '最近对话'))
  const seeMore = historySubmenu.find((item) => item.label === '查看更多')
  assert.ok(seeMore)
  assert.match(seeMore.submenu?.[0]?.label ?? '', /年.*月.*日/)

  const replaySubmenu = (zhMenu[6].submenu ?? []) as Array<{ label?: string }>
  assert.equal(replaySubmenu[0]?.label, '回放（已关闭）')

  const windowSubmenu = (zhMenu[7].submenu ?? []) as Array<{ role?: string; label?: string }>
  assert.deepEqual(
    windowSubmenu.map((item) => item.label).filter(Boolean),
    ['最小化', '缩放', '上一个窗格或空间', '下一个窗格或空间', '前置全部窗口', '窗口'],
  )
  assert.equal(windowSubmenu.find((item) => item.role === 'window')?.label, '窗口')

  const zhDock = harness.getDockMenu()
  assert.deepEqual(
    zhDock.map((item) => item.label),
    ['新建窗口', '新建无痕窗口'],
  )
})

test('getNativeUpdatePresentation translation keys match English buttonLabel and localize update menu items', (context) => {
  context.after(() => {
    syncRadiusLanguage('en')
  })

  const baseState: BrowserShellUpdateState = {
    status: 'idle',
    currentVersion: '0.1.106',
    channel: 'nightly',
    requestedChannel: 'nightly',
    updateChecksEnabled: true,
    buildMetadata: {},
  }
  const cases: Array<{ patch: Partial<BrowserShellUpdateState>; zhExpected: string }> = [
    { patch: { status: 'idle' }, zhExpected: '检查更新…' },
    { patch: { status: 'checking' }, zhExpected: '正在检查更新…' },
    { patch: { status: 'downloading' }, zhExpected: '正在下载更新…' },
    { patch: { status: 'downloading', progress: 42.4 }, zhExpected: '正在下载更新 42%…' },
    { patch: { status: 'installing' }, zhExpected: '正在安装更新…' },
    { patch: { status: 'update-available', canDownload: true }, zhExpected: '更新并重新启动' },
    { patch: { status: 'error', canDownload: true }, zhExpected: '重试更新并重新启动' },
    { patch: { status: 'downloaded', canInstall: true }, zhExpected: '重新启动以更新' },
  ]

  const harness = loadApplicationMenuHarness(buildTestShortcutSnapshot())
  harness.installApplicationMenu(createMenuDeps())

  for (const { patch, zhExpected } of cases) {
    const state = { ...baseState, ...patch }
    const presentation = getNativeUpdatePresentation(state)

    syncRadiusLanguage('en')
    harness.syncApplicationUpdateMenu(state)
    assert.equal(harness.getUpdateItem()?.label, presentation.buttonLabel)

    syncRadiusLanguage('zh-CN')
    harness.syncApplicationUpdateMenu(state)
    assert.equal(harness.getUpdateItem()?.label, zhExpected)
  }
})

test('application menu preserves user action label overrides in both English and zh-CN', (context) => {
  context.after(() => {
    syncRadiusLanguage('en')
  })

  const deps = createMenuDeps()
  const shortcutSnapshot = buildTestShortcutSnapshot().map((entry) => {
    if (entry.id === 'tabs.new') {
      return { ...entry, label: 'My new tab', labelOverridden: true }
    }
    if (entry.id === 'tabs.close') {
      return { ...entry, label: 'Close Tab', labelOverridden: true }
    }
    if (entry.id === 'tabs.reopen-closed') {
      return { ...entry, label: 'Restore recent tab' }
    }
    return entry
  })
  const harness = loadApplicationMenuHarness(shortcutSnapshot)

  syncRadiusLanguage('en')
  harness.installApplicationMenu(deps)
  const enFileSubmenu = (harness.getAppMenu()[1].submenu ?? []) as Array<{ label?: string }>
  const enFileLabels = enFileSubmenu.map((item) => item.label).filter(Boolean)
  assert.ok(enFileLabels.includes('My new tab'))
  assert.ok(enFileLabels.includes('Close Tab'))
  assert.ok(enFileLabels.includes('Restore recent tab'))

  syncRadiusLanguage('zh-CN')
  harness.refreshApplicationMenu()
  const zhFileSubmenu = (harness.getAppMenu()[1].submenu ?? []) as Array<{ label?: string }>
  const zhFileLabels = zhFileSubmenu.map((item) => item.label).filter(Boolean)
  assert.ok(zhFileLabels.includes('My new tab'), `expected custom label preserved in zh-CN File menu, got ${zhFileLabels.join(', ')}`)
  assert.ok(zhFileLabels.includes('Close Tab'), 'explicit override equal to default English text stays untouched in zh-CN')
  assert.ok(zhFileLabels.includes('Restore recent tab'), 'mutated snapshot label without flag is also preserved')
  assert.ok(zhFileLabels.includes('新建无痕窗口'), 'non-overridden built-ins still localize to zh-CN')
})

test('tab, basic-tab, and space context menus translate cleanly between English and zh-CN', (context) => {
  context.after(() => {
    syncRadiusLanguage('en')
  })

  const tabRequest = {
    tabId: 7,
    tabPinned: false,
    tabMuted: false,
    canSeparateTabFromSplit: true,
    tabBookmarkable: true,
    canRenameTab: true,
    canPinTab: true,
    groups: [{ id: 'g2', name: '' }],
    bookmarkFolders: [{ id: 'f1', name: '' }],
    spaces: [{ id: 's2', name: 'Work' }],
    currentSpaceId: 's1',
    screenX: 0,
    screenY: 0,
  }
  const groupRequest = {
    groupId: 'g1',
    groupPinned: false,
    groupTabIds: [1, 2],
    groupMediaCapture: true,
    canRenameGroup: true,
    canPinGroup: true,
    canOpenInFinder: true,
    canCreateWorktree: true,
    canDeleteWorktree: true,
    canDeleteGroup: true,
    screenX: 0,
    screenY: 0,
  }

  syncRadiusLanguage('en')
  const enTabLabels = buildTabContextMenuModel(tabRequest).items.map((item) =>
    item.kind === 'separator' ? '-' : item.label,
  )
  assert.ok(enTabLabels.includes('Open as Split'))
  assert.ok(enTabLabels.includes('Move to Space'))

  syncRadiusLanguage('zh-CN')
  assert.equal(t('appMenu.view'), '显示')
  const zhTabModel = buildTabContextMenuModel(tabRequest)
  assert.deepEqual(
    zhTabModel.items.map((item) => (item.kind === 'separator' ? '-' : item.label)),
    [
      '固定',
      '-',
      '以分屏打开',
      '取消分屏',
      '-',
      '用此标签页新建分组',
      '移动到分组',
      '移动到空间',
      '移动到窗口',
      '-',
      '添加到书签…',
      '将书签添加到文件夹',
      '-',
      '复制链接',
      '-',
      '重命名…',
      '静音',
      '-',
      '关闭',
      '关闭其他标签页',
      '关闭下方标签页',
    ],
  )

  const zhGroupModel = buildTabContextMenuModel(groupRequest)
  assert.deepEqual(
    zhGroupModel.items.map((item) => (item.kind === 'separator' ? '-' : item.label)),
    [
      '在分组中新建标签页',
      '复制所有链接',
      '-',
      '重命名分组',
      '固定分组',
      '移动到空间',
      '解散分组',
      '-',
      '在访达中打开',
      '新建 Worktree',
      '删除 Worktree…',
      '-',
      '停止共享',
      '-',
      '关闭分组',
    ],
  )

  const nativeState = projectAppKitWindow(
    {
      revision: 1,
      layoutRevision: 1,
      ids: [42],
      activeTabId: 42,
      states: [{ id: 42, pinned: false, muted: false, groupId: 9 }],
      groups: [
        {
          id: 9,
          collapsed: false,
          metadataJson: JSON.stringify({ radius: { group: { id: 'g1', managed: false } } }),
        },
      ],
      layout: { slots: [], activeSlotId: null, focusedCellId: null },
    },
    { shellId: 'main', profileName: 'Test', accentColor: '#000000', dark: true, privateWindow: false },
    1,
  )
  nativeState.tabSections = [{ id: 'sec-1', label: 'radius', rootPath: '/repo', groupIds: ['g1'] }]

  const zhBasicTab = basicTabMenu(nativeState, {
    action: 'open-tab-context-menu',
    tabId: 42,
    point: { x: 0, y: 0 },
  } as Extract<NativeBrowserShellIntent, { action: 'open-tab-context-menu' }>)
  assert.deepEqual(
    zhBasicTab.items.map((item) => (item.kind === 'separator' ? '-' : item.label)),
    [
      '重新加载',
      '复制标签页',
      '重命名标签页',
      '用此标签页新建分组',
      '-',
      '固定',
      '静音',
      '-',
      '关闭标签页',
      '关闭其他标签页',
      '关闭右侧标签页',
    ],
  )

  const zhBasicGroup = basicGroupMenu(nativeState, {
    action: 'open-group-context-menu',
    groupId: 'g1',
    point: { x: 0, y: 0 },
  } as Extract<NativeBrowserShellIntent, { action: 'open-group-context-menu' }>)
  assert.deepEqual(
    zhBasicGroup.items.map((item) => (item.kind === 'separator' ? '-' : item.label)),
    ['重命名分组', '固定分组', '解散分组', '关闭分组外标签页', '关闭分组右侧标签页', '删除分组'],
  )

  const zhBasicSection = basicSectionMenu(nativeState, {
    action: 'open-section-context-menu',
    sectionId: 'sec-1',
    point: { x: 0, y: 0 },
  } as Extract<NativeBrowserShellIntent, { action: 'open-section-context-menu' }>)
  assert.deepEqual(
    zhBasicSection.items.map((item) => (item.kind === 'separator' ? '-' : item.label)),
    ['新建 Worktree'],
  )

  const zhSpaceItems = spaceContextMenuItems('work', {
    space: () => ({ profileId: 'p1', icon: '🚀' }),
    profiles: () => [{ id: 'p1', name: 'Work' }],
    openThemeEditor: () => {},
    openIconEditor: () => {},
    removeIcon: () => {},
    openSettings: () => {},
    setProfile: async () => {},
    canDelete: () => true,
    deleteSpace: async () => {},
    reportError: () => {},
    sourceWindowId: 1,
  })
  assert.deepEqual(
    zhSpaceItems.map((item) => item.label),
    ['更改空间图标…', '移除图标', '重命名空间…', '编辑主题颜色…', '设置配置', undefined, '删除空间…'],
  )
  const setProfileSubmenu = zhSpaceItems[4].submenu as Array<{ label?: string }>
  assert.deepEqual(
    setProfileSubmenu.map((item) => item.label),
    ['Work', undefined, '新建配置…'],
  )
})

test('bookmark, extension, navigation-history, and text context menus localize cleanly in zh-CN', async (context) => {
  context.after(() => {
    syncRadiusLanguage('en')
  })

  const shownBookmarkMenus: Array<Array<{ label?: string; type?: string; submenu?: Array<{ label?: string }> }>> = []
  const bookmarkApi = loadSourceDeclarations(
    'src/main/features/bookmarks/bookmark-overflow-menu.ts',
    ['showBookmarkContextMenuAt', 'normalizeBookmarkBarVisibility', 'showBookmarkBarContextMenuAt'],
    {
      t,
      Menu: {
        buildFromTemplate: (template: Array<{ label?: string; type?: string; submenu?: Array<{ label?: string }> }>) => {
          shownBookmarkMenus.push(template)
          return { popup: ({ callback }: { callback: () => void }) => callback() }
        },
      },
    },
  )

  const extensionApi = loadSourceDeclarations(
    'src/main/features/browser-extensions/lib/action-context-menu.ts',
    ['contextMenuLabel', 'normalizeMenuActions', 'buildExtensionActionContextMenuItems'],
    { t },
  )

  const navHistoryApi = loadSourceDeclarations(
    'src/main/features/navigation/navigation-history-menu.ts',
    ['MAX_MENU_LABEL_LENGTH', 'MAX_MENU_ENTRIES', 'normalizeMenuEntry', 'menuLabelForEntry', 'buildNavigationHistoryMenuItems'],
    { t },
  )

  const textMenuApi = loadSourceDeclarations(
    'src/main/lib/text-context-menu.ts',
    [
      'MAX_SPELLING_SUGGESTIONS',
      'buildTextContextMenuTemplate',
      'appendLinkItems',
      'appendImageItems',
      'appendEditableItems',
      'appendSpellingSuggestions',
      'appendSelectionItems',
      'trimTrailingSeparators',
    ],
    {
      t,
      shell: { openExternal: async () => {} },
      electronClipboard: { writeText: async () => {} },
    },
  )

  syncRadiusLanguage('zh-CN')

  await bookmarkApi.showBookmarkContextMenuAt({}, 0, 0, 'bookmark')
  await bookmarkApi.showBookmarkBarContextMenuAt({}, 0, 0, 'newtab')
  assert.deepEqual(
    shownBookmarkMenus[0].map((item) => (item.type === 'separator' ? '-' : item.label)),
    ['重命名…', '编辑网址…', '移动到', '-', '删除', '-', '管理书签…'],
  )
  assert.deepEqual(
    shownBookmarkMenus[1].map((item) => (item.type === 'separator' ? '-' : item.label)),
    ['新建文件夹…', '管理书签…', '-', '显示书签栏'],
  )

  const extItems = extensionApi.buildExtensionActionContextMenuItems(
    {
      extensionId: 'ext-1',
      extensionName: '',
      pinned: true,
      canReadSiteData: true,
      canInspectPopup: true,
      actions: [{ extensionId: 'ext-1', extensionName: 'uBlock', title: '', enabled: true, pinned: true }],
      screenX: 0,
      screenY: 0,
    },
    () => {},
  ) as Array<{ label?: string; type?: string }>
  assert.deepEqual(
    extItems.map((item) => (item.type === 'separator' ? '-' : item.label)),
    [
      '扩展程序',
      '-',
      '从工具栏取消固定',
      '扩展程序',
      '-',
      '可读取和更改网站数据',
      '从 Radius 移除',
      '-',
      '管理扩展程序',
      '查看网站权限',
      '-',
      '检查弹出内容',
    ],
  )

  const navItems = navHistoryApi.buildNavigationHistoryMenuItems(
    {
      direction: 'back',
      entries: [{ index: 0, title: '', url: '' }],
      screenX: 0,
      screenY: 0,
    },
    () => {},
  ) as Array<{ label?: string; type?: string }>
  assert.deepEqual(
    navItems.map((item) => (item.type === 'separator' ? '-' : item.label)),
    ['无标题', '-', '显示全部历史记录'],
  )

  const textItems = textMenuApi.buildTextContextMenuTemplate(
    { copyImageAt: () => {}, replaceMisspelling: () => {} },
    {
      linkURL: 'https://radius.dev',
      isEditable: true,
      editFlags: {
        canUndo: true,
        canRedo: true,
        canCut: true,
        canCopy: true,
        canPaste: true,
        canSelectAll: true,
      },
    },
  ) as Array<{ label?: string; type?: string }>
  assert.deepEqual(
    textItems.map((item) => (item.type === 'separator' ? '-' : item.label)),
    ['在新标签页中打开链接', '复制链接', '-', '撤销', '重做', '-', '剪切', '复制', '粘贴', '全选'],
  )
})

test('replay menu formats scenario provider lists via Intl.ListFormat in English and zh-CN', (context) => {
  context.after(() => {
    syncRadiusLanguage('en')
  })

  const replayApi = loadSourceDeclarations(
    'src/main/lib/replay/replay-menu.ts',
    ['buildReplayMenuItems'],
    {
      getRadiusLocale: i18n.getRadiusLocale,
      t,
      getReplayController: () => ({
        getStatus: () => ({ mode: 'off', scenario: null, rapid: false }),
        listScenarios: () => [{ name: 'demo', fixtureCount: 2, providers: ['claude', 'codex'] }],
        openFixturesFolder: () => {},
      }),
    },
  )

  syncRadiusLanguage('en')
  const enItems = replayApi.buildReplayMenuItems() as Array<{ label?: string; submenu?: Array<{ label?: string }> }>
  assert.equal(enItems[2]?.submenu?.[0]?.label, 'demo  (2 fixtures, claude, codex)')

  syncRadiusLanguage('zh-CN')
  const zhItems = replayApi.buildReplayMenuItems() as Array<{ label?: string; submenu?: Array<{ label?: string }> }>
  assert.equal(zhItems[2]?.submenu?.[0]?.label, 'demo（2 个样本，claude、codex）')
})

test('every menu-bearing shortcut stays aligned with English catalog and translates in zh-CN', (context) => {
  context.after(() => {
    syncRadiusLanguage('en')
  })

  const shortcutSnapshot = buildTestShortcutSnapshot().filter((entry) => Boolean(entry.menu))
  const harness = loadApplicationMenuHarness(shortcutSnapshot)
  const deps = createMenuDeps()

  const collectLabels = (items: Array<Record<string, unknown>>): string[] =>
    items.flatMap((item) => [
      ...(typeof item.label === 'string' ? [item.label] : []),
      ...(Array.isArray(item.submenu) ? collectLabels(item.submenu as Array<Record<string, unknown>>) : []),
    ])

  syncRadiusLanguage('en')
  harness.installApplicationMenu(deps)
  const enLabels = new Set(collectLabels(harness.getAppMenu()))

  syncRadiusLanguage('zh-CN')
  harness.refreshApplicationMenu()
  const zhLabels = new Set(collectLabels(harness.getAppMenu()))

  assert.ok(shortcutSnapshot.length >= 40)
  for (const shortcut of shortcutSnapshot) {
    assert.ok(
      enLabels.has(shortcut.label),
      `expected English application menu to include shortcut "${shortcut.id}" (${shortcut.label})`,
    )
    assert.equal(
      zhLabels.has(shortcut.label),
      false,
      `shortcut "${shortcut.id}" (${shortcut.label}) stayed untranslated in zh-CN application menu`,
    )
  }
})
