import { Menu, app, webContents } from 'electron'
import type { MenuItemConstructorOptions } from 'electron'

import type { BrowserShellChatConversationIndexEntry } from '@shared/chat/history-contracts'
import {
  en,
  getRadiusLocale,
  t,
  type RadiusPlainTranslationKey,
} from '@shared/i18n'
import type { BrowserShellProfileRecord } from '@shared/profiles/contracts'
import type { SettingsWindowShowOptions } from '@shared/settings/contracts'
import type { BrowserShellWorktreeCreationDebugScenario } from '@shared/worktrees/contracts'
import {
  type BrowserShortcutId,
  type BrowserShortcutMenuId,
} from '@shared/shortcuts/contracts'
import { runBrowserShortcut } from '@main/lib/browser-shortcuts'
import { recentSyntheticKeys } from '@main/features/browser-harness/page-session/synthetic-key-log'
import { getEffectiveShortcutEntries } from '@main/lib/keybindings/keybindings-store'
import { buildReplayMenuItems } from '@main/lib/replay/replay-menu'
import { groupChatHistoryEntriesByCreatedDate } from '@main/lib/chat/chat-history-menu-groups'
import type { BrowserShellUpdateState } from '@shared/updates/contracts'
import {
  getNativeUpdatePresentation,
  type NativeUpdatePresentation,
} from '@shared/updates/native-update-presentation'

export type DevNuxReplaySection =
  | 'splash'
  | 'intro'
  | 'auth'
  | 'welcome'
  | 'postcard'
  | 'import'
  | 'subscription'
  | 'default-browser'
  | 'stamp'

export type ApplicationMenuDeps = {
  createWindow: (profileId?: string) => void
  createPrivateWindow: () => void
  openSettings: (options?: SettingsWindowShowOptions) => void
  getUpdateState: () => BrowserShellUpdateState
  runUpdateAction: () => void
  openProfileWindow: (profileId: string) => void
  createSpace: () => void
  setDefaultBrowser: () => void
  keepInDock: () => void
  isDefaultBrowser: () => boolean
  listProfiles: () => BrowserShellProfileRecord[]
  getFocusedProfileId: () => string | null
  listRecentChats?: () => BrowserShellChatConversationIndexEntry[]
  openRecentChat?: (entry: BrowserShellChatConversationIndexEntry) => void
  dev?: {
    showDevMenu: boolean
    forceUpdateButtonVisible: boolean
    setForceUpdateButtonVisible: (enabled: boolean) => void
    showUpdateProgressWindowPreview?: () => void
    downloadsPreviewVisible?: boolean
    setDownloadsPreviewVisible?: (enabled: boolean) => void
    openJavaScriptDialogPlayground?: () => void
    worktreeCreationDebugScenario: BrowserShellWorktreeCreationDebugScenario
    setWorktreeCreationDebugScenario: (scenario: BrowserShellWorktreeCreationDebugScenario) => void
    populateNewUserEducationTabs: () => void
    openFileViewerLab?: () => void
    unboxNux?: () => void
    replayNux?: (section: DevNuxReplaySection) => void
    forceChromeImportAccess?: boolean
    setForceChromeImportAccess?: (enabled: boolean) => void
  }
}

export type ApplicationMenuBuildOptions = {
  appName?: string
  isPackaged?: boolean
  platform?: NodeJS.Platform
  shortcutSnapshot?: ReturnType<typeof getEffectiveShortcutEntries>
  showReplayMenu?: boolean
  replayMenuItems?: MenuItemConstructorOptions[]
}

const RECENT_CHAT_MENU_LIMIT = 5
const HISTORY_MENU_LABEL_LENGTH = 70
const UPDATE_MENU_ITEM_ID = 'radius-update'

let lastInstalledMenuDeps: ApplicationMenuDeps | null = null
let menuAcceleratorsSuspended = false

function formatUpdateMenuLabel(presentation: NativeUpdatePresentation): string {
  return presentation.buttonLabelParams !== undefined
    ? t(presentation.buttonLabelKey, presentation.buttonLabelParams)
    : t(presentation.buttonLabelKey)
}

function roleItem(
  role: NonNullable<MenuItemConstructorOptions['role']>,
  localizedLabel: string,
  localizeRoleLabels: boolean,
): MenuItemConstructorOptions {
  return localizeRoleLabels ? { role, label: localizedLabel } : { role }
}

const SHORTCUT_MENU_LABEL_KEYS: Partial<Record<BrowserShortcutId, RadiusPlainTranslationKey>> = {
  'actions.open': 'shortcuts.actionsOpen',
  'app.open-config': 'shortcuts.appOpenConfig',
  'app.open-settings': 'shortcuts.appOpenSettings',
  'app.new-incognito-window': 'shortcuts.appNewIncognitoWindow',
  'app.close-window': 'shortcuts.appCloseWindow',
  'help.contact': 'shortcuts.helpContact',
  'help.shortcuts': 'shortcuts.helpShortcuts',
  'chat.new': 'shortcuts.chatNew',
  'chat.attach-project': 'shortcuts.chatAttachProject',
  'chat.split-with-page': 'shortcuts.chatSplitWithPage',
  'chat.focus-composer': 'shortcuts.chatFocusComposer',
  'chat.copy-branch': 'shortcuts.chatCopyBranch',
  'terminal.new': 'shortcuts.terminalNew',
  'terminal.split-down': 'shortcuts.terminalSplitDown',
  'tabs.new': 'shortcuts.tabsNew',
  'tabs.new-in-active-group': 'shortcuts.tabsNewInActiveGroup',
  'tabs.close': 'shortcuts.tabsClose',
  'tabs.reopen-closed': 'shortcuts.tabsReopenClosed',
  'tabs.reload': 'shortcuts.tabsReload',
  'tabs.reload-bypass-cache': 'shortcuts.tabsReloadBypassCache',
  'tabs.previous': 'shortcuts.tabsPrevious',
  'tabs.next': 'shortcuts.tabsNext',
  'tabs.move-left': 'shortcuts.tabsMoveLeft',
  'tabs.move-right': 'shortcuts.tabsMoveRight',
  'tabs.split': 'shortcuts.tabsSplit',
  'tabs.split-left': 'shortcuts.tabsSplitLeft',
  'tabs.split-right': 'shortcuts.tabsSplitRight',
  'tabs.split-down': 'shortcuts.tabsSplitDown',
  'tabs.focus-previous-pane': 'shortcuts.tabsFocusPreviousPane',
  'tabs.focus-next-pane': 'shortcuts.tabsFocusNextPane',
  'tabs.focus-pane-above': 'shortcuts.tabsFocusPaneAbove',
  'tabs.focus-pane-below': 'shortcuts.tabsFocusPaneBelow',
  'tabs.search': 'shortcuts.tabsSearch',
  'worktrees.new': 'shortcuts.worktreesNew',
  'sidebar.toggle': 'shortcuts.sidebarToggle',
  'nav.back': 'shortcuts.navBack',
  'nav.forward': 'shortcuts.navForward',
  'nav.stop': 'shortcuts.navStop',
  'page.find': 'shortcuts.pageFind',
  'page.find-next': 'shortcuts.pageFindNext',
  'page.find-prev': 'shortcuts.pageFindPrev',
  'page.zoom-reset': 'shortcuts.pageZoomReset',
  'page.zoom-in': 'shortcuts.pageZoomIn',
  'page.zoom-out': 'shortcuts.pageZoomOut',
  'address-bar.focus': 'shortcuts.addressBarFocus',
  'bookmark.toggle': 'shortcuts.bookmarkToggle',
  'history.open': 'shortcuts.historyOpen',
  'dev-tools.toggle': 'shortcuts.devToolsToggle',
  'dev-tools.toggle-rampart-preview': 'shortcuts.devToolsToggleRampartPreview',
  'theme.toggle': 'shortcuts.themeToggle',
  'spaces.previous': 'shortcuts.spacesPrevious',
  'spaces.next': 'shortcuts.spacesNext',
}

/**
 * Suspends macOS/Electron application menu accelerators while the user is
 * actively controlling a Cloud Mac VM so AppKit does not steal Cmd+C/V/X/A/Z/W/Q/H/M
 * before the VM viewer receives the keystrokes. Restores the exact application
 * menu as soon as keyboard capture ends.
 */
export function setApplicationMenuAcceleratorsSuspended(suspended: boolean): void {
  if (menuAcceleratorsSuspended === suspended) return
  menuAcceleratorsSuspended = suspended
  if (suspended) {
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        {
          label: app.getName() || app.name,
          submenu: [
            {
              label: t('appMenu.cloudMacKeyboardCaptureActive'),
              enabled: false,
            },
          ],
        },
      ]),
    )
    return
  }
  if (lastInstalledMenuDeps) {
    installApplicationMenu(lastInstalledMenuDeps)
  }
}

export function refreshApplicationMenu(): void {
  if (!lastInstalledMenuDeps) return
  installApplicationMenu(lastInstalledMenuDeps)
}

export function syncApplicationUpdateMenu(state: BrowserShellUpdateState): void {
  const item = Menu.getApplicationMenu()?.getMenuItemById(UPDATE_MENU_ITEM_ID)
  if (!item) return
  const presentation = getNativeUpdatePresentation(state)
  item.label = formatUpdateMenuLabel(presentation)
  item.enabled = presentation.enabled
}

function truncateMenuLabel(label: string): string {
  const normalized = label.trim() || t('appMenu.newChatFallback')
  return normalized.length > HISTORY_MENU_LABEL_LENGTH
    ? `${normalized.slice(0, HISTORY_MENU_LABEL_LENGTH - 3)}...`
    : normalized
}

function chatMenuLabel(entry: BrowserShellChatConversationIndexEntry): string {
  const label = truncateMenuLabel(entry.label)
  const context = entry.projectLabel?.trim() || entry.projectPath?.trim()
  if (!context) return label
  return `${label} (${truncateMenuLabel(context)})`
}

function dateMenuLabel(timestamp: number): string {
  return new Intl.DateTimeFormat(getRadiusLocale(), {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(timestamp))
}

function buildChatHistoryMenuItems(
  deps: ApplicationMenuDeps,
): MenuItemConstructorOptions[] {
  const recentChats = deps.listRecentChats?.() ?? []
  const openRecentChat = deps.openRecentChat
  if (recentChats.length === 0 || !openRecentChat) {
    return [
      { label: t('appMenu.recentChats'), enabled: false },
      { label: t('appMenu.noRecentChats'), enabled: false },
    ]
  }

  const topItems: MenuItemConstructorOptions[] = recentChats
    .slice(0, RECENT_CHAT_MENU_LIMIT)
    .map((entry) => ({
      label: chatMenuLabel(entry),
      click: () => openRecentChat(entry),
    }))
  const groupedHistoryItems = groupChatHistoryEntriesByCreatedDate(recentChats)

  const menuItems: MenuItemConstructorOptions[] = [
    { label: t('appMenu.recentChats'), enabled: false },
    ...topItems,
  ]
  // Only surface the grouped "See More" archive when there are more chats than
  // the top section already shows. Otherwise it would just repeat the same
  // entries under a date grouping, reading as if extra chats exist.
  if (recentChats.length > RECENT_CHAT_MENU_LIMIT) {
    menuItems.push(
      { type: 'separator' },
      {
        label: t('appMenu.seeMore'),
        submenu: groupedHistoryItems.map(({ dayTimestamp, entries }) => ({
          label: dateMenuLabel(dayTimestamp),
          submenu: entries.map((entry) => ({
            label: chatMenuLabel(entry),
            click: () => openRecentChat(entry),
          })),
        })),
      },
    )
  }
  return menuItems
}

const DEV_NUX_REPLAY_SECTIONS: Array<{
  key: RadiusPlainTranslationKey
  section: DevNuxReplaySection
}> = [
  { key: 'appMenu.devMenu.nuxSplash', section: 'splash' },
  { key: 'appMenu.devMenu.nuxIntro', section: 'intro' },
  { key: 'appMenu.devMenu.nuxCreateAccount', section: 'auth' },
  { key: 'appMenu.devMenu.nuxEnvelope', section: 'welcome' },
  { key: 'appMenu.devMenu.nuxPostcard', section: 'postcard' },
  { key: 'appMenu.devMenu.nuxImport', section: 'import' },
  { key: 'appMenu.devMenu.nuxSubscription', section: 'subscription' },
  { key: 'appMenu.devMenu.nuxDefaultBrowser', section: 'default-browser' },
]

const DEV_WORKTREE_CREATION_SCENARIOS: Array<{
  key: RadiusPlainTranslationKey
  scenario: BrowserShellWorktreeCreationDebugScenario
}> = [
  { key: 'appMenu.devMenu.worktreeNormal', scenario: 'normal' },
  { key: 'appMenu.devMenu.worktreeSlowSuccess', scenario: 'slow-success' },
  { key: 'appMenu.devMenu.worktreeFailBeforeTab', scenario: 'fail-before-prepared' },
  { key: 'appMenu.devMenu.worktreeFailWhilePreparing', scenario: 'fail-after-prepared' },
  { key: 'appMenu.devMenu.worktreeFailAfterCheckout', scenario: 'fail-after-checkout' },
  { key: 'appMenu.devMenu.worktreeFailSetup', scenario: 'fail-setup' },
]

// Build the menu items contributed by `BROWSER_SHORTCUTS` for a given
// menu id. Driving every menu accelerator off the shared registry
// guarantees the menu pick and the global shortcut both run the same
// dispatcher — no more "menu Cmd+R reloads the shell while keyboard
// Cmd+R does nothing when a contentview is focused" class of bugs.
//
// `runBrowserShortcut` knows how to route each entry: `target:'renderer'`
// fires the IPC trigger, `target:'main'` calls the registered main-
// process handler. Both paths flow through one function so adding a
// new shortcut never forks the menu and the keyboard accelerator.
function defaultEnglishLabelForKey(key: RadiusPlainTranslationKey): string | undefined {
  if (!en || typeof en !== 'object') return undefined
  let cursor: unknown = en
  for (const segment of key.split('.')) {
    if (!cursor || typeof cursor !== 'object') return undefined
    cursor = (cursor as Record<string, unknown>)[segment]
  }
  return typeof cursor === 'string' ? cursor : undefined
}

function resolveShortcutMenuLabel(
  shortcut: ReturnType<typeof getEffectiveShortcutEntries>[number],
): string {
  if (shortcut.labelOverridden) return shortcut.label
  const labelKey = SHORTCUT_MENU_LABEL_KEYS[shortcut.id]
  if (!labelKey) return shortcut.label
  const defaultEnLabel = defaultEnglishLabelForKey(labelKey)
  if (defaultEnLabel !== undefined && shortcut.label !== defaultEnLabel) {
    return shortcut.label
  }
  return t(labelKey)
}

function shortcutMenuItems(menuId: BrowserShortcutMenuId, snapshot: ReturnType<typeof getEffectiveShortcutEntries>): MenuItemConstructorOptions[] {
  const entries = snapshot.filter(
    (shortcut) => shortcut.menu?.menuId === menuId,
  )
  entries.sort((a, b) => (a.menu?.order ?? 0) - (b.menu?.order ?? 0))
  return entries.map((shortcut) => ({
    label: resolveShortcutMenuLabel(shortcut),
    // Cocoa handles menu key equivalents independently of globalShortcut.
    // Keep scoped keys in the registry (and Settings), or the menu would still
    // swallow remapped editing shortcuts after leaving a split.
    accelerator: shortcut.scope === 'split-pane' ? undefined : shortcut.accelerator ?? undefined,
    click: () => runBrowserShortcut(shortcut.id),
  }))
}

export function buildDockMenuTemplate(deps: ApplicationMenuDeps): MenuItemConstructorOptions[] {
  const focusedProfileId = deps.getFocusedProfileId()
  const profiles = deps.listProfiles()
  const profileWindowItems: MenuItemConstructorOptions[] = profiles.map((profile) => ({
    label: profile.name,
    type: 'radio',
    checked: profile.id === focusedProfileId,
    click: () => deps.createWindow(profile.id),
  }))

  return [
    {
      label: t('appMenu.dock.newWindow'),
      submenu: profileWindowItems.length > 0
        ? profileWindowItems
        : [
            {
              label: t('appMenu.dock.newWindow'),
              click: () => deps.createWindow(focusedProfileId ?? undefined),
            },
          ],
    },
    {
      label: t('appMenu.dock.newIncognitoWindow'),
      click: () => deps.createPrivateWindow(),
    },
  ]
}

function installDockMenu(deps: ApplicationMenuDeps): void {
  if (process.platform !== 'darwin' || !app.dock) return
  app.dock.setMenu(Menu.buildFromTemplate(buildDockMenuTemplate(deps)))
}

export function buildApplicationMenuTemplate(
  deps: ApplicationMenuDeps,
  options: ApplicationMenuBuildOptions = {},
): MenuItemConstructorOptions[] {
  // One coherent configuration read for the entire menu, not one full shortcut
  // projection (and filesystem validation) per submenu.
  const shortcutSnapshot = options.shortcutSnapshot ?? getEffectiveShortcutEntries()
  const platform = options.platform ?? process.platform
  const isMac = platform === 'darwin'
  const localizeRoleLabels = getRadiusLocale() !== 'en'
  const resolvedAppName = options.appName ?? ((typeof app === 'object' && (app.getName?.() || app.name)) || 'Radius')
  const isPackaged = options.isPackaged ?? (typeof app === 'object' ? Boolean(app.isPackaged) : false)
  const updateState = deps.getUpdateState()
  const updatePresentation = getNativeUpdatePresentation(updateState)
  const updateMenuItem: MenuItemConstructorOptions = {
    id: UPDATE_MENU_ITEM_ID,
    label: formatUpdateMenuLabel(updatePresentation),
    enabled: updatePresentation.enabled,
    click: () => deps.runUpdateAction(),
  }
  const focusedProfileId = deps.getFocusedProfileId()
  const isDefaultBrowser = deps.isDefaultBrowser()
  const showDevMenu = deps.dev?.showDevMenu === true
  const developerMenuItems = shortcutMenuItems('developer', shortcutSnapshot)
  const profilesSubmenu: MenuItemConstructorOptions[] = deps.listProfiles().map((profile) => ({
    label: profile.name,
    type: 'radio',
    checked: profile.id === focusedProfileId,
    click: () => deps.openProfileWindow(profile.id),
  }))

  profilesSubmenu.push(
    { type: 'separator' },
    {
      label: t('appMenu.createSpace'),
      click: deps.createSpace,
    },
    {
      label: t('appMenu.manageProfiles'),
      click: () => deps.openSettings({ section: 'profiles', profileId: focusedProfileId ?? undefined }),
    },
  )

  const template: MenuItemConstructorOptions[] = []

  if (isMac) {
    template.push({
      label: resolvedAppName,
      submenu: [
        {
          // Not `role: 'about'`: a plain item lets us log what opened the
          // panel. Agent key presses on background tabs used to open it (see
          // synthetic-key-log.ts); the log names the keys sent just before.
          label: t('appMenu.about', { name: resolvedAppName }),
          click: (_item, _window, event) => {
            console.info('[about-panel] opened', JSON.stringify({
              triggeredByAccelerator: event.triggeredByAccelerator ?? false,
              focusedWebContentsId: webContents.getFocusedWebContents()?.id ?? null,
              recentAgentKeys: recentSyntheticKeys(2_000),
            }))
            app.showAboutPanel()
          },
        },
        updateMenuItem,
        { type: 'separator' },
        // `app.open-settings` is in the registry (`menuId: 'app'`), which
        // gives it the registry-driven Cmd+, accelerator.
        ...shortcutMenuItems('app', shortcutSnapshot),
        {
          label: t('appMenu.setDefaultBrowser'),
          enabled: !isDefaultBrowser,
          click: () => deps.setDefaultBrowser(),
        },
        {
          label: t('appMenu.keepInDock'),
          enabled: isPackaged,
          click: () => deps.keepInDock(),
        },
        { type: 'separator' },
        roleItem('services', t('appMenu.role.services'), localizeRoleLabels),
        { type: 'separator' },
        roleItem('hide', t('appMenu.role.hide', { name: resolvedAppName }), localizeRoleLabels),
        roleItem('hideOthers', t('appMenu.role.hideOthers'), localizeRoleLabels),
        roleItem('unhide', t('appMenu.role.showAll'), localizeRoleLabels),
        { type: 'separator' },
        roleItem('quit', t('appMenu.role.quit', { name: resolvedAppName }), localizeRoleLabels),
      ],
    })
  }

  template.push({
    label: t('appMenu.file'),
    submenu: [
      // Tab actions come from the shortcut registry. The "New Window for
      // Current Profile" item below is intentionally menu-only.
      ...shortcutMenuItems('file', shortcutSnapshot),
      {
        label: t('appMenu.newWindowForCurrentProfile'),
        click: () => {
          deps.createWindow(focusedProfileId ?? undefined)
        },
      },
      {
        label: t('appMenu.openProfile'),
        submenu: profilesSubmenu,
      },
      ...(isMac
        ? []
        : [
            { type: 'separator' as const },
            // Non-mac Settings is contributed by the registry
            // (`app.open-settings` lives in `menuId: 'app'`, but the
            // App submenu only renders on macOS, so we re-emit it here
            // for Linux/Windows).
            ...shortcutMenuItems('app', shortcutSnapshot),
            updateMenuItem,
            { type: 'separator' as const },
            roleItem('quit', t('appMenu.role.quitShort'), localizeRoleLabels),
          ]),
    ],
  })

  template.push({
    role: 'editMenu',
    ...(localizeRoleLabels ? { label: t('appMenu.edit') } : {}),
    submenu: [
      roleItem('undo', t('appMenu.role.undo'), localizeRoleLabels),
      roleItem('redo', t('appMenu.role.redo'), localizeRoleLabels),
      { type: 'separator' },
      roleItem('cut', t('appMenu.role.cut'), localizeRoleLabels),
      roleItem('copy', t('appMenu.role.copy'), localizeRoleLabels),
      roleItem('paste', t('appMenu.role.paste'), localizeRoleLabels),
      ...(isMac ? [
        roleItem('pasteAndMatchStyle', t('appMenu.role.pasteAndMatchStyle'), localizeRoleLabels),
        roleItem('delete', t('appMenu.role.delete'), localizeRoleLabels),
        roleItem('selectAll', t('appMenu.role.selectAll'), localizeRoleLabels),
        { type: 'separator' as const },
        {
          label: t('appMenu.substitutions'),
          submenu: [
            roleItem('showSubstitutions', t('appMenu.role.showSubstitutions'), localizeRoleLabels),
            { type: 'separator' as const },
            roleItem('toggleSmartQuotes', t('appMenu.role.toggleSmartQuotes'), localizeRoleLabels),
            roleItem('toggleSmartDashes', t('appMenu.role.toggleSmartDashes'), localizeRoleLabels),
            roleItem('toggleTextReplacement', t('appMenu.role.toggleTextReplacement'), localizeRoleLabels),
          ],
        },
        {
          label: t('appMenu.speech'),
          submenu: [
            roleItem('startSpeaking', t('appMenu.role.startSpeaking'), localizeRoleLabels),
            roleItem('stopSpeaking', t('appMenu.role.stopSpeaking'), localizeRoleLabels),
          ],
        },
      ] : [
        roleItem('delete', t('appMenu.role.delete'), localizeRoleLabels),
        { type: 'separator' as const },
        roleItem('selectAll', t('appMenu.role.selectAll'), localizeRoleLabels),
      ]),
      { type: 'separator' },
      // The guest's native unhandled-key path covers focused child frames,
      // where the main-frame ContentView preload cannot observe keydown.
      // Retain the standard editing roles above while exposing the registry's
      // Find commands as menu fallbacks, not global shortcuts.
      ...shortcutMenuItems('edit', shortcutSnapshot),
    ],
  })
  // View menu is fully driven by the registry — reload, navigation,
  // address bar focus, bookmark toggle, search tabs, theme toggle.
  // Electron's built-in `role: 'reload'` / `'forceReload'` would
  // target the focused WebContents, which for our compositor-native
  // contentview tabs is the host shell — i.e. it would reload the
  // chrome instead of the page.
  template.push({
    label: t('appMenu.view'),
    submenu: [
      ...shortcutMenuItems('view', shortcutSnapshot),
      ...(showDevMenu
        ? []
        : [
            { type: 'separator' as const },
            ...developerMenuItems,
          ]),
      // Page zoom is registry-driven. Electron's built-in zoom roles target
      // the focused host webContents, which scales the Radius shell instead of
      // the active contentview tab.
      { type: 'separator' },
      roleItem('togglefullscreen', t('appMenu.role.toggleFullScreen'), localizeRoleLabels),
    ],
  })

  const browserHistoryMenuItems = shortcutMenuItems('history', shortcutSnapshot)
  const chatHistoryMenuItems = buildChatHistoryMenuItems(deps)
  template.push({
    label: t('appMenu.history'),
    submenu: [
      ...browserHistoryMenuItems,
      ...(browserHistoryMenuItems.length > 0 && chatHistoryMenuItems.length > 0
        ? [{ type: 'separator' as const }]
        : []),
      ...chatHistoryMenuItems,
    ],
  })

  if (showDevMenu) {
    template.push({
      label: t('appMenu.dev'),
      submenu: [
        {
          label: t('appMenu.devMenu.overrideUpdateButton'),
          type: 'checkbox',
          checked: deps.dev?.forceUpdateButtonVisible === true,
          click: (menuItem) => {
            deps.dev?.setForceUpdateButtonVisible(menuItem.checked)
          },
        },
        ...(deps.dev?.showUpdateProgressWindowPreview
          ? [
              {
                label: t('appMenu.devMenu.updateProgressPreview'),
                click: () => {
                  deps.dev?.showUpdateProgressWindowPreview?.()
                },
              },
            ]
          : []),
        ...(platform === 'darwin' && deps.dev?.setDownloadsPreviewVisible
          ? [
              {
                label: t('appMenu.devMenu.downloadsPopoverPreview'),
                type: 'checkbox' as const,
                checked: deps.dev.downloadsPreviewVisible === true,
                click: (menuItem) => {
                  deps.dev?.setDownloadsPreviewVisible?.(menuItem.checked)
                },
              },
            ]
          : []),
        ...(deps.dev?.openJavaScriptDialogPlayground
          ? [
              { type: 'separator' as const },
              {
                label: t('appMenu.devMenu.dialogPlayground'),
                click: () => {
                  deps.dev?.openJavaScriptDialogPlayground?.()
                },
              },
            ]
          : []),
        {
          label: t('appMenu.devMenu.worktreeCreation'),
          submenu: DEV_WORKTREE_CREATION_SCENARIOS.map(({ key, scenario }) => ({
            label: t(key),
            type: 'radio',
            checked: deps.dev?.worktreeCreationDebugScenario === scenario,
            click: () => {
              deps.dev?.setWorktreeCreationDebugScenario(scenario)
            },
          })),
        },
        {
          label: t('appMenu.devMenu.populateEducationTabs'),
          click: () => {
            deps.dev?.populateNewUserEducationTabs()
          },
        },
        ...(deps.dev?.openFileViewerLab
          ? [
              {
                label: t('appMenu.devMenu.openFileViewerLab'),
                click: () => {
                  deps.dev?.openFileViewerLab?.()
                },
              },
            ]
          : []),
        ...(deps.dev?.unboxNux
          ? [
              { type: 'separator' as const },
              {
                label: t('appMenu.devMenu.nuxUnboxing'),
                click: () => {
                  deps.dev?.unboxNux?.()
                },
              },
            ]
          : []),
        ...(deps.dev?.replayNux
          ? [
              ...(deps.dev?.unboxNux ? [] : [{ type: 'separator' as const }]),
              {
                label: t('appMenu.devMenu.replayNux'),
                submenu: DEV_NUX_REPLAY_SECTIONS.map((item) => ({
                  label: t(item.key),
                  click: () => {
                    deps.dev?.replayNux?.(item.section)
                  },
                })),
              },
            ]
          : []),
        ...(isMac && deps.dev?.setForceChromeImportAccess
          ? [
              {
                label: t('appMenu.devMenu.alwaysShowChromeImportAccess'),
                type: 'checkbox' as const,
                checked: deps.dev.forceChromeImportAccess === true,
                click: (item: Electron.MenuItem) => {
                  deps.dev?.setForceChromeImportAccess?.(item.checked)
                },
              },
            ]
          : []),
        ...(developerMenuItems.length > 0
          ? [
              { type: 'separator' as const },
              ...developerMenuItems,
            ]
          : []),
      ],
    })
  }

  // Replay submenu — only listed in dev / when the env opts in. The
  // chat UI is unchanged regardless; this menu just toggles whether
  // the chat runtime talks to the local replay proxy or the real
  // upstream API.
  const showReplayMenu = options.showReplayMenu
    ?? (process.env.BROWSER_SHELL_REPLAY_MENU === '1' || Boolean(process.env.BROWSER_SHELL_REPLAY_MODE))
  if (showReplayMenu) {
    template.push({
      label: t('appMenu.replay'),
      submenu: options.replayMenuItems ?? buildReplayMenuItems(),
    })
  }
  // Custom Window menu so we can omit macOS's default "Show Next Tab" /
  // "Show Previous Tab" entries. Those entries register Ctrl+Tab and
  // Ctrl+Shift+Tab as menu accelerators, which the OS then consumes
  // before `before-input-event` ever fires — making it impossible to
  // drive our own tab switcher from those shortcuts.
  template.push({
    label: t('appMenu.window'),
    role: 'window',
    submenu: [
      roleItem('minimize', t('appMenu.role.minimize'), localizeRoleLabels),
      roleItem('zoom', t('appMenu.role.zoom'), localizeRoleLabels),
      ...(isMac
        ? [
            { type: 'separator' as const },
            ...shortcutMenuItems('window', shortcutSnapshot),
            { type: 'separator' as const },
            roleItem('front', t('appMenu.role.bringAllToFront'), localizeRoleLabels),
            { type: 'separator' as const },
            roleItem('window', t('appMenu.window'), localizeRoleLabels),
          ]
        : [
            // Non-Mac: do not let Electron bind Cmd/Ctrl+W to "Close
            // Window" here — that key is owned by `tabs.close` in
            // BROWSER_SHORTCUTS (the runtime closes the window
            // automatically when the last tab closes). Use Cmd/Ctrl+
            // Shift+W for "Close Window" to match Chromium browsers.
            // Driven by the registry (`app.close-window` is platform-
            // gated to non-mac so the menu only renders here).
            ...shortcutMenuItems('window', shortcutSnapshot),
          ]),
    ],
  })

  const helpItems = shortcutMenuItems('help', shortcutSnapshot)
  if (helpItems.length) {
    // Explicit registry accelerator also handles AppKit's usual Cmd+? Help
    // chord when a native ContentView owns the first responder.
    template.push({ label: t('appMenu.help'), role: 'help', submenu: helpItems })
  }

  return template
}

export function installApplicationMenu(deps: ApplicationMenuDeps): void {
  lastInstalledMenuDeps = deps
  if (menuAcceleratorsSuspended) return
  const template = buildApplicationMenuTemplate(deps)
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
  installDockMenu(deps)
}
