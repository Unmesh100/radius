import { readChatPageSource } from '../helpers/chat-page-source.ts'
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  BROWSER_SHORTCUTS,
  BROWSER_SHORTCUT_CATEGORIES,
  buildConflictList,
  formatShortcutForDisplay,
  getDefaultConflictPolicy,
  getDefaultShortcutAccelerator,
  getShortcut,
  isShortcutRemappable,
  normalizeAcceleratorForCompare,
  normalizeAcceleratorForElectron,
  parseAccelerator,
  type BrowserShortcutId,
} from '../../src/shared/shortcuts/contracts.ts'

test('keybinding catalog keeps stable command ids and categories', () => {
  const ids = BROWSER_SHORTCUTS.map((shortcut) => shortcut.id)
  assert.equal(new Set(ids).size, ids.length)

  for (const id of [
    'tabs.new',
    'tabs.new-in-active-group',
    'tabs.split-right',
    'worktrees.new',
    'app.open-settings',
    'app.new-incognito-window',
    'page.find',
    'page.zoom-in',
    'page.zoom-out',
    'page.zoom-reset',
    'address-bar.focus',
    'chat.focus-composer',
    'chat.split-with-page',
    'chat.attach-project',
    'chat.copy-branch',
  ] satisfies BrowserShortcutId[]) {
    assert.equal(getShortcut(id)?.id, id)
  }

  assert.deepEqual(
    BROWSER_SHORTCUT_CATEGORIES.map((category) => category.id),
    [
      'radius',
      'file',
      'edit',
      'view',
      'tabs',
      'bookmarks',
      'history',
      'extensions',
      'profiles',
      'window',
      'developer',
      'help',
    ],
  )
})

test('address bar focus shortcut routes through the renderer-window omnibox service', async () => {
  const { readFileSync } = await import('node:fs')
  const { resolve } = await import('node:path')
  const repoRoot = resolve(import.meta.dirname, '../..')
  const tabsContextSource = readFileSync(
    resolve(repoRoot, 'src/renderer/features/tabs/context/tabs-context.tsx'),
    'utf8',
  )

  assert.match(tabsContextSource, /useBrowserShortcut\('address-bar\.focus'/)
  assert.match(tabsContextSource, /rendererOmniboxFocusedSessionService\.requestFocus\(activeTab\.tabId\)/)
  assert.doesNotMatch(tabsContextSource, /browser-shell:focus-active-address-bar/)
})

test('focus composer shortcut reaches the chat page from any focus state', async () => {
  const { readFileSync } = await import('node:fs')
  const { resolve } = await import('node:path')
  const repoRoot = resolve(import.meta.dirname, '../..')
  const tabsContextSource = readFileSync(
    resolve(repoRoot, 'src/renderer/features/tabs/context/tabs-context.tsx'),
    'utf8',
  )
  const chatPageSource = readChatPageSource('use-chat-focus.ts', 'use-chat-composer.tsx', 'chat-composer-focus.ts')
  const capabilities = JSON.parse(readFileSync(
    resolve(repoRoot, 'src/shared/radius-core-surfaces/capabilities.json'),
    'utf8',
  )) as { channelGroups: Record<string, string[]> }

  // Host: Cmd+E is a real catalog shortcut whose handler reuses the same
  // composite focus operation as tab activation. Native guest focus, page
  // messaging, identity checks, and retries live in one runtime path.
  assert.match(tabsContextSource, /useBrowserShortcut\('chat\.focus-composer'/)
  const focusComposerHandler = tabsContextSource.match(
    /useBrowserShortcut\('chat\.focus-composer', \(\) => \{([\s\S]*?)\n\s{2}\}\)/,
  )
  assert.ok(focusComposerHandler, 'chat.focus-composer handler should be registered')
  assert.match(
    focusComposerHandler[1] ?? '',
    /runtime\.focusActiveTabSurface\('chat-composer'\)/,
  )
  assert.doesNotMatch(focusComposerHandler[1] ?? '', /focusContentViewGuest|setTimeout/)
  assert.match(focusComposerHandler[1] ?? '', /runtime\.getWebContentsById\(runtime\.getActiveTabId\(\)\)/)

  assert.ok(
    capabilities.channelGroups.chatHost.includes('newtab:focus-intent'),
    'newtab:focus-intent must stay in the chatHost channel group',
  )

  // Page: handles the focus message without rendering a stale focus-hint signpost.
  assert.match(chatPageSource, /connectPageFocus\(\)/)
  assert.match(chatPageSource, /const focusComposerFromShortcut = React\.useCallback\([\s\S]*?pageFocus\.requestComposerFocus\(\)/)
  assert.doesNotMatch(chatPageSource, /'⌘E to focus'/)
  assert.doesNotMatch(chatPageSource, /COMPOSER_FOCUS_HINT/)
})

test('new tab shortcut is neutral while command-n is group-only', async () => {
  const { readFileSync } = await import('node:fs')
  const { resolve } = await import('node:path')
  const repoRoot = resolve(import.meta.dirname, '../..')
  const tabsContextSource = readFileSync(
    resolve(repoRoot, 'src/renderer/features/tabs/context/tabs-context.tsx'),
    'utf8',
  )

  const neutralNewTabHandler = tabsContextSource.match(
    /useBrowserShortcut\('tabs\.new', \(\) => \{([\s\S]*?)\n\s{2}\}\)/,
  )
  assert.ok(neutralNewTabHandler, 'tabs.new handler should be registered')
  assert.match(neutralNewTabHandler[1] ?? '', /void addTab\(\)/)
  assert.doesNotMatch(neutralNewTabHandler[1] ?? '', /addTabInActiveGroup|addTabToGroupRight/)

  const groupedNewTabHandler = tabsContextSource.match(
    /useBrowserShortcut\('tabs\.new-in-active-group', \(\) => \{([\s\S]*?)\n\s{2}\}\)/,
  )
  assert.ok(groupedNewTabHandler, 'grouped new-tab handler should be registered')
  assert.match(groupedNewTabHandler[1] ?? '', /if \(!activeTabGroup\) return/)
  assert.match(groupedNewTabHandler[1] ?? '', /void addTabInActiveGroup\(\)/)
  assert.doesNotMatch(groupedNewTabHandler[1] ?? '', /openNewWindow|createAndRegisterManagedWindow/)
})

test('new worktree shortcut resolves the active project section and is shown on its add button', async () => {
  const { readFileSync } = await import('node:fs')
  const { resolve } = await import('node:path')
  const repoRoot = resolve(import.meta.dirname, '../..')
  const tabsContextSource = readFileSync(
    resolve(repoRoot, 'src/renderer/features/tabs/context/tabs-context.tsx'),
    'utf8',
  )
  const sectionHeaderSource = readFileSync(
    resolve(repoRoot, 'src/renderer/features/tabs/components/tabs-sidebar-section-header-row.tsx'),
    'utf8',
  )

  const newWorktreeHandler = tabsContextSource.match(
    /useBrowserShortcut\('worktrees\.new', \(\) => \{([\s\S]*?)\n\s{2}\}\)/,
  )
  assert.ok(newWorktreeHandler, 'new-worktree handler should be registered')
  assert.match(newWorktreeHandler[1] ?? '', /if \(!activeTabGroup\) return/)
  assert.match(newWorktreeHandler[1] ?? '', /buildSidebarGroupSectionMap/)
  assert.match(newWorktreeHandler[1] ?? '', /\.get\(activeTabGroup\.id\)/)
  assert.match(newWorktreeHandler[1] ?? '', /createWorktreeFromProjectSection\(projectSection\)/)
  assert.match(sectionHeaderSource, /title="New worktree"/)
  assert.match(sectionHeaderSource, /shortcutId="worktrees\.new"/)
})

test('automatic blank newtab focus replaces an old-tab native omnibar owner', async () => {
  const { readFileSync } = await import('node:fs')
  const { resolve } = await import('node:path')
  const repoRoot = resolve(import.meta.dirname, '../..')
  const runtimeSource = readFileSync(
    resolve(repoRoot, 'src/renderer/features/tabs/hooks/use-contentview-runtime.ts'),
    'utf8',
  )
  const newtabFocusServiceSource = readFileSync(
    resolve(repoRoot, 'src/renderer/features/tabs/runtime/renderer-newtab-focus-service.ts'),
    'utf8',
  )
  const addressBarSource = readFileSync(
    resolve(repoRoot, 'src/renderer/features/navigation/components/address-bar.tsx'),
    'utf8',
  )
  const windowControllerSource = readFileSync(
    resolve(
      repoRoot,
      'src/renderer/features/navigation/services/renderer-omnibox-window-controller.ts',
    ),
    'utf8',
  )

  assert.match(newtabFocusServiceSource, /this\.focusedSession\.requestFocus\(targetTabId\)/)
  assert.match(runtimeSource, /scheduleAcceptedNewTabAddressBarFocus/)
  assert.doesNotMatch(runtimeSource, /BLANK_TAB_ADDRESS_BAR_FOCUS_RETRY_DELAYS_MS/)
  assert.match(windowControllerSource, /this\.focusedSessions\.createHost\(\)/)
  assert.match(windowControllerSource, /entry\.focusedSession\.update\(\{/)
  assert.doesNotMatch(addressBarSource, /AddressBarFocusIntent/)
  assert.doesNotMatch(runtimeSource, /pendingNewtabInputFocusIdsRef|newtab\.focus-input-requested/)
  assert.doesNotMatch(runtimeSource, /browser-shell:cancel-active-address-bar/)
  assert.match(newtabFocusServiceSource, /this\.focusedSession\.cancelActive\(reason\)/)
  assert.match(newtabFocusServiceSource, /this\.focusedSession\.cancelRequest\(activationRequestId\)/)
  assert.match(windowControllerSource, /lease\.prepareSession\(\)/)
  assert.match(windowControllerSource, /lease\.beginSession\(\{/)
  assert.doesNotMatch(addressBarSource, /rendererOmniboxSessionLifecycleService/)
  assert.match(windowControllerSource, /entry\.focusedSession\.isCurrentPrompt\(promptId\)/)
  assert.match(
    windowControllerSource,
    /entry\.focusedSession\.finish\(candidatePromptId,\s*splitPicker && !splitPicker\.accepted \? false : restorePageFocus\)/,
  )
  assert.doesNotMatch(addressBarSource, /nativeOmniboxQueryState/)
})

test('accelerators normalize consistently for comparison and Electron', () => {
  assert.deepEqual(parseAccelerator('CommandOrControl+Shift+t', 'darwin'), {
    key: 'T',
    modifiers: ['shift', 'command'],
  })
  assert.equal(
    normalizeAcceleratorForCompare('CommandOrControl+Shift+t', 'darwin'),
    'shift+command+t',
  )
  assert.equal(
    normalizeAcceleratorForCompare('CommandOrControl+Shift+Plus', 'darwin'),
    'command+plus',
  )
  assert.equal(
    normalizeAcceleratorForCompare('CommandOrControl+=', 'darwin'),
    'command+plus',
  )
  assert.equal(
    normalizeAcceleratorForElectron('cmdorctrl+plus', 'darwin'),
    'Command+Plus',
  )
  assert.equal(
    normalizeAcceleratorForElectron('CommandOrControl+Shift+Plus', 'darwin'),
    'Command+Plus',
  )
  assert.equal(
    normalizeAcceleratorForElectron('CommandOrControl+=', 'darwin'),
    'Command+=',
  )
  assert.equal(
    normalizeAcceleratorForElectron('CommandOrControl+\\', 'darwin'),
    'Command+\\',
  )
  assert.equal(
    normalizeAcceleratorForElectron('CommandOrControl+-', 'darwin'),
    'Command+-',
  )
})

test('shortcut display uses macOS menu glyphs', () => {
  assert.equal(formatShortcutForDisplay('CommandOrControl+T', 'darwin'), '⌘T')
  assert.equal(formatShortcutForDisplay('CommandOrControl+Shift+N', 'darwin'), '⇧⌘N')
  assert.equal(formatShortcutForDisplay('CommandOrControl+Alt+N', 'darwin'), '⌥⌘N')
  assert.equal(formatShortcutForDisplay('Alt+CommandOrControl+I', 'darwin'), '⌥⌘I')
  assert.equal(formatShortcutForDisplay('CommandOrControl+Plus', 'darwin'), '⌘+')
  assert.equal(formatShortcutForDisplay('CommandOrControl+-', 'darwin'), '⌘-')
  // Windows and Linux spell shortcuts out with Ctrl/Alt/Shift.
  for (const platform of ['win32', 'linux'] as const) {
    assert.equal(formatShortcutForDisplay('CommandOrControl+T', platform), 'Ctrl+T')
    assert.equal(formatShortcutForDisplay('CommandOrControl+Shift+N', platform), 'Ctrl+Shift+N')
    assert.equal(formatShortcutForDisplay('Alt+CommandOrControl+I', platform), 'Ctrl+Alt+I')
    assert.equal(formatShortcutForDisplay('Control+Alt+Up', platform), 'Ctrl+Alt+↑')
    assert.equal(formatShortcutForDisplay('CommandOrControl+Plus', platform), 'Ctrl++')
    assert.equal(formatShortcutForDisplay('CommandOrControl+Enter', platform), 'Ctrl+Enter')
    assert.equal(formatShortcutForDisplay('Command+K', platform), 'Win+K')
  }
})

test('platform defaults and remapping flags are exposed from the catalog', () => {
  assert.equal(getDefaultShortcutAccelerator('tabs.new', 'darwin'), 'CommandOrControl+T')
  assert.equal(getDefaultShortcutAccelerator('tabs.new-in-active-group', 'darwin'), 'CommandOrControl+N')
  assert.equal(getDefaultShortcutAccelerator('worktrees.new', 'darwin'), 'CommandOrControl+Alt+N')
  assert.equal(BROWSER_SHORTCUTS.some(shortcut => shortcut.id === 'chat.toggle-side-panel'), false)
  assert.equal(getDefaultShortcutAccelerator('chat.focus-composer', 'darwin'), 'CommandOrControl+E')
  assert.equal(getDefaultShortcutAccelerator('chat.attach-project', 'darwin'), 'CommandOrControl+O')
  assert.equal(getShortcut('app.new-window' as BrowserShortcutId), undefined)
  assert.equal(normalizeAcceleratorForElectron(
    getDefaultShortcutAccelerator('tabs.new-in-active-group', 'darwin'),
    'darwin',
  ), 'Command+N')
  assert.equal(
    getDefaultShortcutAccelerator('chat.copy-branch', 'darwin'),
    null,
    'copy branch should ship unbound so web apps can own Cmd+Shift+Period',
  )
  assert.equal(getDefaultShortcutAccelerator('app.new-incognito-window', 'darwin'), 'CommandOrControl+Shift+N')
  assert.equal(getDefaultShortcutAccelerator('page.zoom-in', 'darwin'), 'CommandOrControl+Plus')
  assert.deepEqual(getShortcut('page.zoom-in')?.alternateAccelerators, [
    'CommandOrControl+=',
    'CommandOrControl+Shift+=',
  ])
  assert.equal(getDefaultShortcutAccelerator('page.zoom-out', 'darwin'), 'CommandOrControl+-')
  assert.deepEqual(getShortcut('page.zoom-out')?.alternateAccelerators, [
    'CommandOrControl+Shift+-',
  ])
  assert.equal(getDefaultShortcutAccelerator('page.zoom-reset', 'darwin'), 'CommandOrControl+0')
  assert.equal(getDefaultShortcutAccelerator('tabs.select-1', 'darwin'), 'Command+1')
  assert.equal(getDefaultShortcutAccelerator('tabs.select-8', 'darwin'), 'Command+8')
  assert.equal(getDefaultShortcutAccelerator('tabs.select-9', 'darwin'), 'Command+9')
  assert.equal(getDefaultShortcutAccelerator('tabs.select-1', 'linux'), null)
  assert.equal(getDefaultShortcutAccelerator('tabs.select-1', 'win32'), null)
  assert.equal(getDefaultShortcutAccelerator('app.close-window', 'darwin'), null)
  assert.equal(getDefaultShortcutAccelerator('app.close-window', 'win32'), 'CommandOrControl+Shift+W')
  assert.equal(isShortcutRemappable(getShortcut('tabs.new')!), true)
  assert.equal(isShortcutRemappable(getShortcut('nav.stop')!), false)
  assert.equal(getDefaultConflictPolicy(getShortcut('tabs.new')!), 'radius-first')
  assert.equal(getDefaultConflictPolicy(getShortcut('page.find')!), 'website-first')
  assert.equal(getDefaultConflictPolicy(getShortcut('page.find-next')!), 'website-first')
  assert.equal(getDefaultConflictPolicy(getShortcut('page.find-prev')!), 'website-first')
})

test('conflict detection distinguishes remappable, native, and reserved owners', () => {
  const effective: Partial<Record<BrowserShortcutId, string | null>> = {
    'tabs.new': 'CommandOrControl+A',
    'tabs.close': 'CommandOrControl+A',
  }

  assert.deepEqual(
    buildConflictList('tabs.new', 'CommandOrControl+A', effective, 'darwin')
      .map((conflict) => ({
        id: conflict.id,
        kind: conflict.kind,
        remappable: conflict.remappable,
        severity: conflict.severity,
      })),
    [
      {
        id: 'tabs.close',
        kind: 'command',
        remappable: true,
        severity: 'blocked',
      },
      {
        id: 'native.select-all',
        kind: 'native',
        remappable: false,
        severity: 'warning',
      },
    ],
  )

  assert.deepEqual(
    buildConflictList('tabs.new', 'Command+Tab', {}, 'darwin')
      .map((conflict) => ({
        id: conflict.id,
        kind: conflict.kind,
        severity: conflict.severity,
      })),
    [
      {
        id: 'reserved.app-switcher',
        kind: 'reserved',
        severity: 'blocked',
      },
    ],
  )

  assert.deepEqual(
    buildConflictList('tabs.new', 'CommandOrControl+K', {}, 'darwin')
      .map((conflict) => ({
        id: conflict.id,
        kind: conflict.kind,
        severity: conflict.severity,
      })),
    [
      {
        id: 'website.command-palette',
        kind: 'website',
        severity: 'warning',
      },
    ],
  )
})

test('command-d splits right on Mac without conflicting with bookmarks or split options', async () => {
  const split = getShortcut('tabs.split-right')!
  assert.equal(getDefaultShortcutAccelerator(split.id, 'darwin'), 'Command+D')
  assert.equal(split.target, 'renderer')
  assert.equal(isShortcutRemappable(split), true)
  assert.equal(getDefaultConflictPolicy(split), 'radius-first')
  assert.equal(split.menu?.menuId, 'view')
  assert.equal(getDefaultShortcutAccelerator('bookmark.toggle', 'darwin'), null)
  assert.equal(getDefaultShortcutAccelerator('tabs.split', 'darwin'), 'CommandOrControl+\\')
  const effective = Object.fromEntries(BROWSER_SHORTCUTS.map(shortcut => [
    shortcut.id, getDefaultShortcutAccelerator(shortcut.id, 'darwin'),
  ]))
  assert.deepEqual(buildConflictList(split.id, 'Command+D', effective, 'darwin'), [])
  for (const platform of ['win32', 'linux'] as const) {
    assert.equal(getDefaultShortcutAccelerator(split.id, platform), null)
    assert.equal(getDefaultShortcutAccelerator('bookmark.toggle', platform), 'CommandOrControl+D')
  }

  const { readFileSync } = await import('node:fs')
  const { resolve } = await import('node:path')
  const tabsContextSource = readFileSync(
    resolve(import.meta.dirname, '../../src/renderer/features/tabs/context/tabs-context.tsx'), 'utf8',
  )
  const handler = tabsContextSource.match(
    /useBrowserShortcut\('tabs\.split-right', \(\) => \{([\s\S]*?)\n\s{2}\}\)/,
  )
  assert.ok(handler, 'legacy layouts must also support the split-right shortcut')
  assert.match(handler[1], /if \(!activeTab\) return/)
  assert.match(handler[1], /runtime\.splitTabWithUrl\(FOCUSED_NEWTAB_URL, 'right', \{ anchorTabId: activeTab\.tabId \}\)/)
})

test('command-j and control-backtick share one remappable terminal split command', async () => {
  const { readFileSync } = await import('node:fs')
  const { resolve } = await import('node:path')
  const repoRoot = resolve(import.meta.dirname, '../..')
  const shortcutSource = readFileSync(
    resolve(repoRoot, 'src/main/lib/browser-shortcuts.ts'),
    'utf8',
  )

  const split = getShortcut('terminal.split-down')
  assert.ok(split)
  assert.equal(getDefaultShortcutAccelerator(split.id, 'darwin'), 'Command+J')
  assert.equal(split.target, 'renderer')
  assert.equal(isShortcutRemappable(split), true)
  assert.equal(getDefaultConflictPolicy(split), 'radius-first')
  assert.equal(split.menu?.menuId, 'view')
  assert.ok(!BROWSER_SHORTCUTS.some(shortcut => shortcut.id === 'terminal.toggle' as BrowserShortcutId))
  assert.deepEqual(split.alternateAccelerators, ['Control+`'])
  assert.equal(getDefaultShortcutAccelerator(split.id, 'win32'), 'Control+`')
  assert.equal(getDefaultShortcutAccelerator(split.id, 'linux'), 'Control+`')
  assert.doesNotMatch(shortcutSource, /TERMINAL_TOGGLE_MAC_ALIAS_ACCELERATOR|terminalToggleMacAlias/)
})

test('website shortcut fallback listens on both ContentView IPC surfaces', async () => {
  const { readFileSync } = await import('node:fs')
  const { resolve } = await import('node:path')
  const repoRoot = resolve(import.meta.dirname, '../..')
  const contentViewportSource = readFileSync(
    resolve(repoRoot, 'src/renderer/features/contentview/components/content-viewport.tsx'),
    'utf8',
  )

  assert.match(contentViewportSource, /element\.addEventListener\('ipc-message', handleIpcMessage\)/)
  assert.match(contentViewportSource, /webContents\.addEventListener\?\.\('ipc-message', handleIpcMessage\)/)
  assert.match(contentViewportSource, /webContents\.removeEventListener\?\.\('ipc-message', handleIpcMessage\)/)
})

test('Radius internal pages participate in website shortcut fallback', async () => {
  const { readFileSync } = await import('node:fs')
  const { resolve } = await import('node:path')
  const repoRoot = resolve(import.meta.dirname, '../..')
  const preloadSource = readFileSync(
    resolve(repoRoot, 'src/preload/contentview-keybindings.ts'),
    'utf8',
  )

  assert.doesNotMatch(preloadSource, /location\.protocol === 'radius:'/)
  assert.match(preloadSource, /location\.protocol === 'chrome:'/)
  assert.match(preloadSource, /location\.protocol === 'devtools:'/)
})


test('command-shift-d splits below on Mac and no longer toggles the theme', () => {
  const split = getShortcut('tabs.split-down')!
  assert.equal(getDefaultShortcutAccelerator(split.id, 'darwin'), 'Command+Shift+D')
  assert.equal(getDefaultShortcutAccelerator('theme.toggle', 'darwin'), null)
  assert.equal(split.target, 'renderer')
  assert.equal(getDefaultConflictPolicy(split), 'radius-first')
  const effective = Object.fromEntries(BROWSER_SHORTCUTS.map(shortcut => [
    shortcut.id, getDefaultShortcutAccelerator(shortcut.id, 'darwin'),
  ]))
  assert.deepEqual(buildConflictList(split.id, 'Command+Shift+D', effective, 'darwin'), [])
})
