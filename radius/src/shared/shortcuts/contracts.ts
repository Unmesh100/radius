import composerKeybindings, { type ComposerShortcutAction } from '@inspector/chat-core/composer-keybindings'

const { COMPOSER_SHORTCUTS } = composerKeybindings

// Shared command catalog and keybinding helpers for Radius browser actions.
//
// This file is intentionally safe to import from main, preload, renderer,
// and settings snapshot builders. Main-process code combines this catalog
// with user overrides from the local keybinding store; renderer code uses
// the same ids for shortcut dispatch and tooltip display.

export type BrowserShortcutMenuId =
  | 'app'
  | 'file'
  | 'view'
  | 'edit'
  | 'history'
  | 'window'
  | 'developer'
  | 'help'

export type BrowserShortcutCategory =
  | 'radius'
  | 'file'
  | 'edit'
  | 'view'
  | 'tabs'
  | 'bookmarks'
  | 'history'
  | 'extensions'
  | 'profiles'
  | 'window'
  | 'developer'
  | 'help'

export type BrowserShortcutConflictPolicy =
  | 'radius-first'
  | 'website-first'
  | 'prompt-after-website'

export interface BrowserShortcutMenuPlacement {
  menuId: BrowserShortcutMenuId
  // Lower numbers render closer to the top of the submenu.
  order: number
}

export interface BrowserShortcutDefinition {
  id: BrowserShortcutId
  label: string
  description: string
  category: BrowserShortcutCategory
  /**
   * Default Electron accelerator. User overrides are stored separately.
   * `null` means the command is shipped unbound on this platform.
   */
  accelerator: string | null
  /**
   * Platform-specific default accelerators. Omit when `accelerator`
   * applies everywhere.
   */
  defaultAccelerators?: Partial<Record<NodeJS.Platform, string | null>>
  /**
   * Where the command runs.
   *  - renderer: main dispatches an IPC trigger to BrowserShortcutsProvider.
   *  - main: mainHandlers[id] runs directly.
   */
  target?: 'renderer' | 'main'
  /**
   * Controls whether main can call globalShortcut.register(accelerator).
   * `never-global` commands can still be displayed and can participate in
   * conflict checks, but key handling is delegated to the focused surface.
   */
  register?: 'always' | 'never-global'
  /** Only capture keys while the focused host presents multiple split panes. */
  scope?: 'split-pane'
  platforms?: ReadonlyArray<NodeJS.Platform>
  menu?: BrowserShortcutMenuPlacement
  remappable?: boolean
  defaultConflictPolicy?: BrowserShortcutConflictPolicy
  alternateAccelerators?: readonly string[]
}

export type BrowserTabNumberShortcutId =
  | 'tabs.select-1'
  | 'tabs.select-2'
  | 'tabs.select-3'
  | 'tabs.select-4'
  | 'tabs.select-5'
  | 'tabs.select-6'
  | 'tabs.select-7'
  | 'tabs.select-8'
  | 'tabs.select-9'

export type BrowserShortcutId =
  | `chat.${ComposerShortcutAction}`
  | 'actions.open'
  | 'app.open-config'
  | 'help.contact'
  | 'help.shortcuts'
  | 'chat.new'
  | 'terminal.new'
  | 'tabs.split-left'
  | `custom.${string}`
  // Tabs
  | 'tabs.new'
  | 'tabs.new-in-active-group'
  | 'tabs.close'
  | 'tabs.reopen-closed'
  | 'tabs.reload'
  | 'tabs.reload-bypass-cache'
  | 'tabs.previous'
  | 'tabs.next'
  | BrowserTabNumberShortcutId
  | 'tabs.move-left'
  | 'tabs.move-right'
  | 'tabs.split'
  | 'tabs.split-right'
  | 'tabs.split-down'
  | 'tabs.focus-previous-pane'
  | 'tabs.focus-next-pane'
  | 'tabs.focus-pane-above'
  | 'tabs.focus-pane-below'
  | 'tabs.search'
  // Worktrees
  | 'worktrees.new'
  // Sidebar
  | 'sidebar.toggle'
  // Terminal
  | 'terminal.split-down'
  // Navigation
  | 'nav.back'
  | 'nav.forward'
  | 'nav.stop'
  // Find
  | 'page.find'
  | 'page.find-next'
  | 'page.find-prev'
  | 'page.zoom-in'
  | 'page.zoom-out'
  | 'page.zoom-reset'
  // Address bar
  | 'address-bar.focus'
  // Chat
  | 'chat.split-with-page'
  | 'chat.focus-composer'
  | 'chat.attach-project'
  | 'chat.copy-branch'
  // Bookmarks
  | 'bookmark.toggle'
  // History
  | 'history.open'
  // DevTools
  | 'dev-tools.toggle'
  | 'dev-tools.toggle-rampart-preview'
  // Theme
  | 'theme.toggle'
  // Profile-backed Spaces
  | 'spaces.previous'
  | 'spaces.next'
  // Profile switching (1..9)
  | 'profiles.switch-1'
  | 'profiles.switch-2'
  | 'profiles.switch-3'
  | 'profiles.switch-4'
  | 'profiles.switch-5'
  | 'profiles.switch-6'
  | 'profiles.switch-7'
  | 'profiles.switch-8'
  | 'profiles.switch-9'
  // App / window (main-handled)
  | 'app.open-settings'
  | 'app.new-incognito-window'
  | 'app.close-window'

export interface KeybindingConflictReference {
  id: string
  label: string
  accelerator: string
  remappable: false
  kind: 'native' | 'reserved' | 'website'
}

export interface KeybindingConflict {
  id: string
  label: string
  kind: 'command' | 'native' | 'reserved' | 'website'
  remappable: boolean
  severity: 'warning' | 'blocked'
}

export interface BrowserShortcutSnapshotEntry {
  id: BrowserShortcutId
  label: string
  description: string
  category: BrowserShortcutCategory
  accelerator: string | null
  defaultAccelerator: string | null
  display: string | null
  defaultDisplay: string | null
  normalizedAccelerator: string | null
  normalizedAlternateAccelerators: string[]
  // Physical Electron bindings must not be reconstructed from comparison keys:
  // comparison deliberately treats unshifted Equals and shifted Plus as aliases.
  registrationAccelerators?: string[]
  remappable: boolean
  conflictPolicy: BrowserShortcutConflictPolicy
  defaultConflictPolicy: BrowserShortcutConflictPolicy
  register: BrowserShortcutDefinition['register']
  scope?: BrowserShortcutDefinition['scope']
  target: BrowserShortcutDefinition['target']
  menu?: BrowserShortcutMenuPlacement
  conflicts: KeybindingConflict[]
  registration?: {
    registered: boolean
    unavailable?: boolean
    error?: string
  }
}

export interface BrowserKeybindingsSnapshot {
  version: 1
  platform: NodeJS.Platform
  commands: BrowserShortcutSnapshotEntry[]
}

export interface BrowserShortcutTriggerEvent {
  /** Receipt for page-key deduplication when main executed the command itself. */
  handledByMain?: true
  id: BrowserShortcutId
  targetTabId?: number | null
  dispatchedAtEpochMs?: number
}

export interface BrowserTabShortcutFocusState {
  /**
   * Which focus tracker reported the state. Calls without a source predate
   * per-source tracking and are treated as 'content-terminal'.
   */
  source?: 'content-terminal' | 'local-terminal'
  terminal?: boolean
}

export const BROWSER_SHORTCUT_TRIGGER_CHANNEL = 'browser-shell:shortcut:trigger'
export const BROWSER_SHORTCUT_RUN_CHANNEL = 'browser-shell:shortcut:run'
export const BROWSER_KEYBINDINGS_UPDATED_CHANNEL = 'browser-shell:keybindings:updated'
export const BROWSER_KEYBINDINGS_GET_SNAPSHOT_CHANNEL = 'browser-shell:keybindings:get-snapshot'
export const BROWSER_KEYBINDINGS_SET_SHORTCUT_CHANNEL = 'browser-shell:keybindings:set-shortcut'
export const BROWSER_KEYBINDINGS_RESET_SHORTCUT_CHANNEL = 'browser-shell:keybindings:reset-shortcut'
export const BROWSER_KEYBINDINGS_RESET_ALL_CHANNEL = 'browser-shell:keybindings:reset-all'
export const BROWSER_KEYBINDINGS_SET_CONFLICT_POLICY_CHANNEL = 'browser-shell:keybindings:set-conflict-policy'
export const BROWSER_KEYBINDINGS_GET_CONTENTVIEW_PRELOAD_PATH_CHANNEL = 'browser-shell:keybindings:get-contentview-preload-path'
export const BROWSER_SHELL_FOCUS_HOST_CHANNEL = 'browser-shell:focus-host'
export const BROWSER_SHELL_TEST_FOCUS_WINDOW_CHANNEL = 'browser-shell:test-focus-window'
export const BROWSER_SHELL_TEST_IS_WINDOW_FOCUSED_CHANNEL = 'browser-shell:test-is-window-focused'
export const BROWSER_TAB_SHORTCUT_FOCUS_SET_CHANNEL = 'browser-shell:tab-shortcut-focus:set'

const profileSwitchEntries: BrowserShortcutDefinition[] = Array.from(
  { length: 9 },
  (_, i) => {
    const n = i + 1
    return {
      id: `profiles.switch-${n}` as BrowserShortcutId,
      accelerator: `Control+${n}`,
      label: `Switch to Space ${n}`,
      description: `Switch to Space ${n} in sidebar order.`,
      target: 'main',
      category: 'profiles',
    }
  },
)

const tabNumberSwitchEntries: BrowserShortcutDefinition[] = Array.from(
  { length: 9 },
  (_, i) => {
    const n = i + 1
    return {
      id: `tabs.select-${n}` as BrowserTabNumberShortcutId,
      accelerator: `Command+${n}`,
      label: n === 9 ? 'Select Last Tab' : `Select Tab ${n}`,
      description: n === 9
        ? 'Switch to the last tab slot.'
        : `Switch to tab slot ${n}.`,
      category: 'tabs',
      platforms: ['darwin'],
    }
  },
)

export const BROWSER_SHORTCUTS: readonly BrowserShortcutDefinition[] = [
  { id: 'actions.open', label: 'Actions', description: 'Search and run Radius actions.', category: 'radius', accelerator: 'CommandOrControl+Shift+P', target: 'main' },
  { id: 'app.open-config', label: 'Open config.toml', description: 'Edit settings, shortcuts and Actions in one file.', category: 'radius', accelerator: null, target: 'main' },
  { id: 'help.contact', label: 'Contact the Team', description: 'Get help with Radius.', category: 'help', accelerator: null },
  {
    id: 'help.shortcuts',
    label: 'Keyboard Shortcuts',
    description: 'Search all keyboard shortcuts, including your custom bindings.',
    category: 'help',
    accelerator: 'Command+Shift+/',
    platforms: ['darwin'],
    target: 'main',
    menu: { menuId: 'help', order: 10 },
  },
  ...COMPOSER_SHORTCUTS.map(({ action, label, accelerator }): BrowserShortcutDefinition => ({
    id: `chat.${action}`, label, accelerator, category: 'radius', target: 'renderer', register: 'never-global',
    description: action.startsWith('provider-') || action.startsWith('model-select-')
      ? 'Available while the chat model picker is open.' : 'Available in the focused chat composer or its pickers.',
  })),
  { id: 'chat.new', label: 'New Chat', description: 'Open a fresh chat.', category: 'radius', accelerator: null },
  { id: 'terminal.new', label: 'New Terminal', description: 'Open an independent terminal.', category: 'radius', accelerator: null },
  { id: 'tabs.split-left', label: 'Add Left Split', description: 'Add a split to the left of the current tab.', category: 'tabs', accelerator: null },
  {
    id: 'tabs.new',
    accelerator: 'CommandOrControl+T',
    label: 'New Tab',
    description: 'Create a new tab.',
    category: 'file',
    target: 'main',
    menu: { menuId: 'file', order: 10 },
  },
  {
    id: 'tabs.new-in-active-group',
    accelerator: 'CommandOrControl+N',
    label: 'New Tab in Group',
    description: 'Create a new tab in the active tab group.',
    category: 'file',
  },
  {
    id: 'worktrees.new',
    accelerator: 'CommandOrControl+Alt+N',
    label: 'New Worktree',
    description: 'Create a worktree for the project containing the active tab.',
    category: 'file',
  },
  {
    id: 'app.new-incognito-window',
    accelerator: 'CommandOrControl+Shift+N',
    label: 'New Incognito Window',
    description: 'Open a private browser window.',
    category: 'file',
    target: 'main',
    menu: { menuId: 'file', order: 6 },
  },
  {
    id: 'tabs.close',
    accelerator: 'CommandOrControl+W',
    label: 'Close Tab',
    description: 'Close the active tab.',
    category: 'file',
    target: 'main',
    menu: { menuId: 'file', order: 20 },
  },
  {
    id: 'tabs.reopen-closed',
    accelerator: 'CommandOrControl+Shift+T',
    label: 'Reopen Closed Tab',
    description: 'Restore the most recently closed tab, group, or window.',
    category: 'file',
    target: 'main',
    menu: { menuId: 'file', order: 25 },
  },
  {
    id: 'chat.attach-project',
    accelerator: 'CommandOrControl+O',
    label: 'Open Project Folder...',
    description: 'Choose a project folder for the active new chat.',
    category: 'file',
    menu: { menuId: 'file', order: 15 },
  },
  {
    id: 'tabs.reload',
    accelerator: 'CommandOrControl+R',
    label: 'Reload Page',
    description: 'Reload the active page.',
    category: 'view',
    menu: { menuId: 'view', order: 10 },
  },
  {
    id: 'tabs.reload-bypass-cache',
    accelerator: 'CommandOrControl+Shift+R',
    label: 'Force Reload Page',
    description: 'Reload the active page without using cached resources.',
    category: 'view',
    menu: { menuId: 'view', order: 11 },
  },
  {
    id: 'tabs.previous',
    accelerator: 'CommandOrControl+Shift+[',
    label: 'Previous Tab',
    description: 'Switch to the tab to the left of the active tab.',
    category: 'tabs',
    menu: { menuId: 'view', order: 31 },
  },
  {
    id: 'tabs.next',
    accelerator: 'CommandOrControl+Shift+]',
    label: 'Next Tab',
    description: 'Switch to the tab to the right of the active tab.',
    category: 'tabs',
    menu: { menuId: 'view', order: 32 },
  },
  ...tabNumberSwitchEntries,
  {
    id: 'tabs.move-left',
    accelerator: 'CommandOrControl+Shift+Alt+Left',
    label: 'Move Tab Left',
    description: 'Move the active tab one position to the left.',
    category: 'tabs',
  },
  {
    id: 'tabs.move-right',
    accelerator: 'CommandOrControl+Shift+Alt+Right',
    label: 'Move Tab Right',
    description: 'Move the active tab one position to the right.',
    category: 'tabs',
  },
  {
    id: 'tabs.split',
    accelerator: 'CommandOrControl+\\',
    label: 'Split Tab',
    description: 'Open split-tab options for the active tab.',
    category: 'tabs',
    target: 'main',
    menu: { menuId: 'view', order: 29 },
  },
  {
    id: 'tabs.split-right',
    accelerator: null,
    defaultAccelerators: { darwin: 'Command+D' },
    label: 'Add Right Split',
    description: 'Open and focus a new tab to the right of the active pane.',
    category: 'tabs',
    target: 'renderer',
    menu: { menuId: 'view', order: 28 },
  },
  {
    id: 'tabs.split-down',
    accelerator: null,
    defaultAccelerators: { darwin: 'Command+Shift+D' },
    label: 'Add Split Below',
    description: 'Open and focus a new tab below the active pane.',
    category: 'tabs',
    target: 'renderer',
    menu: { menuId: 'view', order: 27 },
  },
  {
    id: 'tabs.focus-previous-pane',
    scope: 'split-pane',
    accelerator: null,
    defaultAccelerators: { darwin: 'Control+Alt+Left' },
    label: 'Focus Previous Split Pane',
    description: 'Focus the previous pane in the current split tab, without wrapping.',
    category: 'tabs',
    target: 'renderer',
    menu: { menuId: 'view', order: 33 },
  },
  {
    id: 'tabs.focus-next-pane',
    scope: 'split-pane',
    accelerator: null,
    defaultAccelerators: { darwin: 'Control+Alt+Right' },
    label: 'Focus Next Split Pane',
    description: 'Focus the next pane in the current split tab, without wrapping.',
    category: 'tabs',
    target: 'renderer',
    menu: { menuId: 'view', order: 34 },
  },
  {
    id: 'tabs.focus-pane-above',
    scope: 'split-pane',
    accelerator: null,
    defaultAccelerators: { darwin: 'Command+Alt+Up' },
    label: 'Focus Split Pane Above',
    description: 'Focus the pane directly above the active pane.',
    category: 'tabs',
    target: 'renderer',
    menu: { menuId: 'view', order: 34.1 },
  },
  {
    id: 'tabs.focus-pane-below',
    scope: 'split-pane',
    accelerator: null,
    defaultAccelerators: { darwin: 'Command+Alt+Down' },
    label: 'Focus Split Pane Below',
    description: 'Focus the pane directly below the active pane.',
    category: 'tabs',
    target: 'renderer',
    menu: { menuId: 'view', order: 34.2 },
  },
  {
    id: 'tabs.search',
    accelerator: 'CommandOrControl+Shift+A',
    label: 'Search Tabs',
    description: 'Search open and recently closed tabs in the address bar.',
    category: 'tabs',
    target: 'main',
    menu: { menuId: 'view', order: 30 },
  },
  {
    id: 'sidebar.toggle',
    accelerator: 'CommandOrControl+S',
    label: 'Toggle Sidebar',
    description: 'Show or hide the tab sidebar.',
    category: 'view',
    target: 'main',
    menu: { menuId: 'view', order: 35 },
  },
  {
    id: 'terminal.split-down',
    accelerator: 'Control+`',
    defaultAccelerators: { darwin: 'Command+J' },
    alternateAccelerators: ['Control+`'],
    label: 'Split Terminal Down',
    description: 'Open and focus a new terminal below the active pane.',
    category: 'view',
    target: 'renderer',
    menu: { menuId: 'view', order: 34 },
  },
  {
    id: 'chat.split-with-page',
    accelerator: 'CommandOrControl+Shift+E',
    label: 'Chat with Current Page',
    description: 'Open a new chat on the right with the current tab attached as context.',
    category: 'view',
    target: 'renderer',
    menu: { menuId: 'view', order: 37 },
  },
  {
    id: 'chat.focus-composer',
    accelerator: 'CommandOrControl+E',
    label: 'Site Settings / Focus Chat Input',
    description: 'Open site settings on browser tabs or focus the input on chat tabs.',
    category: 'view',
    menu: { menuId: 'view', order: 38 },
  },
  {
    id: 'chat.copy-branch',
    accelerator: null,
    label: 'Copy Branch Name',
    description: 'Copy the active chat project branch name.',
    category: 'edit',
  },
  {
    id: 'nav.back',
    accelerator: 'CommandOrControl+[',
    label: 'Back',
    description: 'Go back in the active tab.',
    category: 'view',
    menu: { menuId: 'view', order: 40 },
  },
  {
    id: 'nav.forward',
    accelerator: 'CommandOrControl+]',
    label: 'Forward',
    description: 'Go forward in the active tab.',
    category: 'view',
    menu: { menuId: 'view', order: 41 },
  },
  {
    id: 'nav.stop',
    accelerator: 'Esc',
    label: 'Stop Loading',
    description: 'Stop loading the active page.',
    category: 'view',
    register: 'never-global',
    remappable: false,
    menu: { menuId: 'view', order: 12 },
  },
  {
    id: 'page.find',
    accelerator: 'CommandOrControl+F',
    label: 'Find in Page',
    description: 'Find text in the active page.',
    category: 'edit',
    // Let document-style web apps use their own find UI before Radius falls
    // back to the browser find panel.
    defaultConflictPolicy: 'website-first',
    menu: { menuId: 'edit', order: 30 },
  },
  {
    id: 'page.find-next',
    accelerator: 'CommandOrControl+G',
    label: 'Find Next',
    description: 'Move to the next find result.',
    category: 'edit',
    // Web apps like Figma use Cmd+G / Cmd+Shift+G for page-owned commands.
    defaultConflictPolicy: 'website-first',
    menu: { menuId: 'edit', order: 31 },
  },
  {
    id: 'page.find-prev',
    accelerator: 'CommandOrControl+Shift+G',
    label: 'Find Previous',
    description: 'Move to the previous find result.',
    category: 'edit',
    defaultConflictPolicy: 'website-first',
    menu: { menuId: 'edit', order: 32 },
  },
  {
    id: 'page.zoom-reset',
    accelerator: 'CommandOrControl+0',
    label: 'Actual Size',
    description: 'Reset the active page zoom to 100%.',
    category: 'view',
    menu: { menuId: 'view', order: 20 },
  },
  {
    id: 'page.zoom-in',
    accelerator: 'CommandOrControl+Plus',
    alternateAccelerators: [
      'CommandOrControl+=',
      'CommandOrControl+Shift+=',
    ],
    label: 'Zoom In',
    description: 'Increase the active page zoom.',
    category: 'view',
    menu: { menuId: 'view', order: 21 },
  },
  {
    id: 'page.zoom-out',
    accelerator: 'CommandOrControl+-',
    alternateAccelerators: [
      'CommandOrControl+Shift+-',
    ],
    label: 'Zoom Out',
    description: 'Decrease the active page zoom.',
    category: 'view',
    menu: { menuId: 'view', order: 22 },
  },
  {
    id: 'address-bar.focus',
    accelerator: 'CommandOrControl+L',
    label: 'Focus Address Bar',
    description: 'Focus the address bar.',
    category: 'view',
    menu: { menuId: 'view', order: 50 },
  },
  {
    id: 'bookmark.toggle',
    accelerator: 'CommandOrControl+D',
    defaultAccelerators: { darwin: null },
    label: 'Bookmark This Page',
    description: 'Add or edit a bookmark for the active page.',
    category: 'bookmarks',
    menu: { menuId: 'view', order: 51 },
  },
  {
    id: 'history.open',
    accelerator: 'Command+Y',
    label: 'Open History',
    description: 'Open the browser history page.',
    category: 'history',
    platforms: ['darwin'],
    menu: { menuId: 'history', order: 10 },
  },
  {
    id: 'dev-tools.toggle',
    accelerator: 'Alt+CommandOrControl+I',
    label: 'Toggle Developer Tools',
    description: 'Open or close developer tools for the active page.',
    category: 'developer',
    menu: { menuId: 'developer', order: 10 },
  },
  {
    id: 'dev-tools.toggle-rampart-preview',
    accelerator: 'Alt+Shift+CommandOrControl+P',
    target: 'main',
    label: 'Toggle Rampart Redaction Preview',
    description: 'Experimentally mask sensitive text on the active website. Toggle again to restore; navigation ends the preview.',
    category: 'developer',
    menu: { menuId: 'developer', order: 20 },
  },
  {
    id: 'theme.toggle',
    accelerator: 'CommandOrControl+Shift+D',
    defaultAccelerators: { darwin: null },
    label: 'Toggle Dark Mode',
    description: 'Toggle the app theme.',
    category: 'view',
    menu: { menuId: 'view', order: 60 },
  },
  {
    id: 'spaces.previous',
    accelerator: null,
    defaultAccelerators: { darwin: 'Command+Alt+Left' },
    label: 'Previous Pane or Space',
    description: 'Focus the previous split pane. At the edge, switch to the previous Space in sidebar order, wrapping at the beginning.',
    category: 'profiles',
    target: 'main',
    menu: { menuId: 'window', order: 10 },
  },
  {
    id: 'spaces.next',
    accelerator: null,
    defaultAccelerators: { darwin: 'Command+Alt+Right' },
    label: 'Next Pane or Space',
    description: 'Focus the next split pane. At the edge, switch to the next Space in sidebar order, wrapping at the end.',
    category: 'profiles',
    target: 'main',
    menu: { menuId: 'window', order: 11 },
  },
  ...profileSwitchEntries,
  {
    id: 'app.open-settings',
    accelerator: 'CommandOrControl+,',
    label: 'Settings...',
    description: 'Open Radius settings.',
    category: 'radius',
    target: 'main',
    menu: { menuId: 'app', order: 10 },
  },
  {
    id: 'app.close-window',
    accelerator: 'CommandOrControl+Shift+W',
    label: 'Close Window',
    description: 'Close the active browser window.',
    category: 'window',
    target: 'main',
    platforms: ['linux', 'win32'],
    menu: { menuId: 'window', order: 20 },
  },
] as const

export const BROWSER_SHORTCUT_CATEGORIES: readonly {
  id: BrowserShortcutCategory
  label: string
}[] = [
  { id: 'radius', label: 'Radius' },
  { id: 'file', label: 'File' },
  { id: 'edit', label: 'Edit' },
  { id: 'view', label: 'View' },
  { id: 'tabs', label: 'Tabs' },
  { id: 'bookmarks', label: 'Bookmarks' },
  { id: 'history', label: 'History' },
  { id: 'extensions', label: 'Extensions' },
  { id: 'profiles', label: 'Profiles' },
  { id: 'window', label: 'Window' },
  { id: 'developer', label: 'Developer' },
  { id: 'help', label: 'Help' },
]

export const NATIVE_KEYBINDING_CONFLICTS: readonly KeybindingConflictReference[] = [
  { id: 'native.select-all', label: 'Select All', accelerator: 'CommandOrControl+A', remappable: false, kind: 'native' },
  { id: 'native.copy', label: 'Copy', accelerator: 'CommandOrControl+C', remappable: false, kind: 'native' },
  { id: 'native.cut', label: 'Cut', accelerator: 'CommandOrControl+X', remappable: false, kind: 'native' },
  { id: 'native.paste', label: 'Paste', accelerator: 'CommandOrControl+V', remappable: false, kind: 'native' },
  { id: 'native.undo', label: 'Undo', accelerator: 'CommandOrControl+Z', remappable: false, kind: 'native' },
  { id: 'native.redo', label: 'Redo', accelerator: 'CommandOrControl+Shift+Z', remappable: false, kind: 'native' },
]

export const RESERVED_KEYBINDING_CONFLICTS: readonly KeybindingConflictReference[] = [
  { id: 'reserved.app-switcher', label: 'Switch Applications', accelerator: 'Command+Tab', remappable: false, kind: 'reserved' },
  { id: 'reserved.spotlight', label: 'Spotlight', accelerator: 'Command+Space', remappable: false, kind: 'reserved' },
  { id: 'reserved.force-quit', label: 'Force Quit Applications', accelerator: 'Command+Alt+Esc', remappable: false, kind: 'reserved' },
]

export const WEBSITE_KEYBINDING_CONFLICTS: readonly KeybindingConflictReference[] = [
  { id: 'website.command-palette', label: 'Website Command Palette', accelerator: 'CommandOrControl+K', remappable: false, kind: 'website' },
  { id: 'website.submit', label: 'Website Submit Action', accelerator: 'CommandOrControl+Enter', remappable: false, kind: 'website' },
  { id: 'website.bold', label: 'Website Text Formatting', accelerator: 'CommandOrControl+B', remappable: false, kind: 'website' },
  { id: 'website.italic', label: 'Website Text Formatting', accelerator: 'CommandOrControl+I', remappable: false, kind: 'website' },
  { id: 'website.underline', label: 'Website Text Formatting', accelerator: 'CommandOrControl+U', remappable: false, kind: 'website' },
]

const SHORTCUTS_BY_ID = new Map<BrowserShortcutId, BrowserShortcutDefinition>(
  BROWSER_SHORTCUTS.map((entry) => [entry.id, entry]),
)

const TOKEN_DISPLAY_MAP: Record<string, string> = {
  commandorcontrol: '⌘',
  cmdorctrl: '⌘',
  command: '⌘',
  cmd: '⌘',
  meta: '⌘',
  control: '⌃',
  ctrl: '⌃',
  shift: '⇧',
  alt: '⌥',
  option: '⌥',
  opt: '⌥',
  esc: 'Esc',
  escape: 'Esc',
  return: '↩',
  enter: '↩',
  tab: '⇥',
  backspace: '⌫',
  delete: '⌦',
  space: 'Space',
  up: '↑',
  down: '↓',
  left: '←',
  right: '→',
  pageup: '⇞',
  pagedown: '⇟',
  home: '↖',
  end: '↘',
  plus: '+',
}

const MODIFIER_ORDER: Record<string, number> = {
  '⌃': 0,
  '⌥': 1,
  '⇧': 2,
  '⌘': 3,
}

const ELECTRON_MODIFIER_ORDER = ['Control', 'Alt', 'Shift', 'Command'] as const
const NORMALIZED_MODIFIER_ORDER = ['control', 'alt', 'shift', 'command'] as const
type NormalizedModifier = (typeof NORMALIZED_MODIFIER_ORDER)[number]

function getRuntimePlatform(): NodeJS.Platform {
  const maybeProcess = typeof globalThis === 'object'
    ? (globalThis as typeof globalThis & { process?: { platform?: NodeJS.Platform } }).process
    : undefined
  if (maybeProcess?.platform) return maybeProcess.platform

  const navigatorPlatform = typeof globalThis === 'object'
    ? (globalThis as typeof globalThis & { navigator?: { platform?: string; userAgent?: string } }).navigator?.platform?.toLowerCase()
    : ''
  const userAgent = typeof globalThis === 'object'
    ? (globalThis as typeof globalThis & { navigator?: { userAgent?: string } }).navigator?.userAgent?.toLowerCase()
    : ''
  const signal = `${navigatorPlatform ?? ''} ${userAgent ?? ''}`
  if (signal.includes('mac')) return 'darwin'
  if (signal.includes('win')) return 'win32'
  if (signal.includes('linux')) return 'linux'
  return 'darwin'
}

const KEY_ALIASES: Record<string, string> = {
  escape: 'Esc',
  esc: 'Esc',
  return: 'Enter',
  enter: 'Enter',
  arrowup: 'Up',
  up: 'Up',
  arrowdown: 'Down',
  down: 'Down',
  arrowleft: 'Left',
  left: 'Left',
  arrowright: 'Right',
  right: 'Right',
  ' ': 'Space',
  space: 'Space',
  spacebar: 'Space',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  backspace: 'Backspace',
  delete: 'Delete',
  del: 'Delete',
  '=': 'Plus',
  plus: 'Plus',
}

function canonicalizeParsedAccelerator(
  parsed: ParsedAccelerator,
): ParsedAccelerator {
  if (parsed.key !== 'Plus' || !parsed.modifiers.includes('shift')) {
    return parsed
  }
  return {
    key: parsed.key,
    modifiers: parsed.modifiers.filter((modifier) => modifier !== 'shift'),
  }
}

export function getShortcut(
  id: BrowserShortcutId,
): BrowserShortcutDefinition | undefined {
  return SHORTCUTS_BY_ID.get(id)
}

export function isShortcutEnabledOnPlatform(
  shortcut: BrowserShortcutDefinition,
  platform: NodeJS.Platform = getRuntimePlatform(),
): boolean {
  if (!shortcut.platforms) return true
  return shortcut.platforms.includes(platform)
}

export function getDefaultShortcutAccelerator(
  id: BrowserShortcutId,
  platform: NodeJS.Platform = getRuntimePlatform(),
): string | null {
  const shortcut = SHORTCUTS_BY_ID.get(id)
  if (!shortcut || !isShortcutEnabledOnPlatform(shortcut, platform)) return null
  if (shortcut.defaultAccelerators && platform in shortcut.defaultAccelerators) {
    return shortcut.defaultAccelerators[platform] ?? null
  }
  return shortcut.accelerator
}

export function getShortcutAccelerator(id: BrowserShortcutId): string | null {
  return getDefaultShortcutAccelerator(id)
}

export function getDefaultConflictPolicy(
  shortcut: BrowserShortcutDefinition,
): BrowserShortcutConflictPolicy {
  return shortcut.defaultConflictPolicy ?? 'radius-first'
}

export function isShortcutRemappable(shortcut: BrowserShortcutDefinition): boolean {
  return shortcut.remappable !== false
}

function platformCommandModifier(platform: NodeJS.Platform): NormalizedModifier {
  return platform === 'darwin' ? 'command' : 'control'
}

function normalizeKeyToken(token: string): string {
  const trimmed = token.trim()
  if (!trimmed) return ''
  const lower = trimmed.toLowerCase()
  if (KEY_ALIASES[lower]) return KEY_ALIASES[lower]
  if (/^f\d{1,2}$/i.test(trimmed)) return trimmed.toUpperCase()
  if (trimmed.length === 1) return trimmed.toUpperCase()
  return trimmed[0]?.toUpperCase() + trimmed.slice(1)
}

export interface ParsedAccelerator {
  key: string
  modifiers: NormalizedModifier[]
}

export function parseAccelerator(
  accelerator: string | null | undefined,
  platform: NodeJS.Platform = getRuntimePlatform(),
): ParsedAccelerator | null {
  if (!accelerator || typeof accelerator !== 'string') return null
  const tokens = accelerator
    .split('+')
    .map((token) => token.trim())
    .filter(Boolean)
  const modifiers = new Set<NormalizedModifier>()
  let key = ''

  for (const token of tokens) {
    const lower = token.toLowerCase()
    if (lower === 'commandorcontrol' || lower === 'cmdorctrl') {
      modifiers.add(platformCommandModifier(platform))
      continue
    }
    if (lower === 'command' || lower === 'cmd' || lower === 'meta' || lower === 'super') {
      modifiers.add('command')
      continue
    }
    if (lower === 'control' || lower === 'ctrl') {
      modifiers.add('control')
      continue
    }
    if (lower === 'alt' || lower === 'option' || lower === 'opt') {
      modifiers.add('alt')
      continue
    }
    if (lower === 'shift') {
      modifiers.add('shift')
      continue
    }
    const normalizedKey = normalizeKeyToken(token)
    if (!normalizedKey || key) return null
    key = normalizedKey
  }

  if (!key) return null
  return {
    key,
    modifiers: NORMALIZED_MODIFIER_ORDER.filter((modifier) => modifiers.has(modifier)),
  }
}

export function normalizeAcceleratorForCompare(
  accelerator: string | null | undefined,
  platform: NodeJS.Platform = getRuntimePlatform(),
): string | null {
  const parsed = parseAccelerator(accelerator, platform)
  if (!parsed) return null
  const canonical = canonicalizeParsedAccelerator(parsed)
  return [...canonical.modifiers, canonical.key.toLowerCase()].join('+')
}

export function normalizeAcceleratorForElectron(
  accelerator: string | null | undefined,
  platform: NodeJS.Platform = getRuntimePlatform(),
): string | null {
  const parsed = parseAccelerator(accelerator, platform)
  if (!parsed) return null
  const canonical = accelerator?.split('+').some(token => token.trim() === '=')
    ? { ...parsed, key: '=' }
    : canonicalizeParsedAccelerator(parsed)
  const modifierMap: Record<NormalizedModifier, (typeof ELECTRON_MODIFIER_ORDER)[number]> = {
    control: 'Control',
    alt: 'Alt',
    shift: 'Shift',
    command: 'Command',
  }
  const modifiers = ELECTRON_MODIFIER_ORDER.filter((modifier) =>
    canonical.modifiers.includes(
      modifier.toLowerCase() as NormalizedModifier,
    ),
  )
  const canonicalModifiers = modifiers.map((modifier) =>
    modifierMap[modifier.toLowerCase() as NormalizedModifier],
  )
  return [...canonicalModifiers, canonical.key].join('+')
}

export function isAcceleratorBareModifier(
  accelerator: string | null | undefined,
  platform: NodeJS.Platform = getRuntimePlatform(),
): boolean {
  if (!accelerator) return false
  return parseAccelerator(accelerator, platform) === null &&
    /^(commandorcontrol|cmdorctrl|command|cmd|meta|super|control|ctrl|alt|option|opt|shift)(\+.*)?$/i.test(accelerator)
}

export function formatShortcutForDisplay(accelerator: string): string {
  const tokens = accelerator
    .split('+')
    .map((t) => t.trim())
    .filter((t) => t.length > 0)
  const modifiers: string[] = []
  const keys: string[] = []
  for (const token of tokens) {
    const lower = token.toLowerCase()
    const mapped = TOKEN_DISPLAY_MAP[lower]
    if (mapped && Object.prototype.hasOwnProperty.call(MODIFIER_ORDER, mapped)) {
      if (!modifiers.includes(mapped)) modifiers.push(mapped)
      continue
    }
    if (mapped) {
      keys.push(mapped)
      continue
    }
    if (token.length === 1) {
      keys.push(token.toUpperCase())
    } else {
      keys.push(token)
    }
  }
  modifiers.sort((a, b) => MODIFIER_ORDER[a] - MODIFIER_ORDER[b])
  return [...modifiers, ...keys].join('')
}

export function formatShortcutById(id: BrowserShortcutId): string | null {
  const accelerator = getShortcutAccelerator(id)
  return accelerator ? formatShortcutForDisplay(accelerator) : null
}

export function buildConflictList(
  commandId: BrowserShortcutId,
  accelerator: string | null,
  effectiveAccelerators: Partial<Record<BrowserShortcutId, string | null>>,
  platform: NodeJS.Platform = getRuntimePlatform(),
): KeybindingConflict[] {
  const normalized = normalizeAcceleratorForCompare(accelerator, platform)
  if (!normalized) return []
  const conflicts: KeybindingConflict[] = []

  for (const shortcut of BROWSER_SHORTCUTS) {
    if (shortcut.id === commandId) continue
    const otherAccelerator = effectiveAccelerators[shortcut.id]
    if (!otherAccelerator) continue
    if (normalizeAcceleratorForCompare(otherAccelerator, platform) !== normalized) continue
    conflicts.push({
      id: shortcut.id,
      label: shortcut.label,
      kind: 'command',
      remappable: isShortcutRemappable(shortcut),
      severity: isShortcutRemappable(shortcut) ? 'blocked' : 'warning',
    })
  }

  for (const reference of [
    ...NATIVE_KEYBINDING_CONFLICTS,
    ...RESERVED_KEYBINDING_CONFLICTS,
    ...WEBSITE_KEYBINDING_CONFLICTS,
  ]) {
    if (normalizeAcceleratorForCompare(reference.accelerator, platform) !== normalized) continue
    conflicts.push({
      id: reference.id,
      label: reference.label,
      kind: reference.kind,
      remappable: false,
      severity: reference.kind === 'reserved' ? 'blocked' : 'warning',
    })
  }

  return conflicts
}

/** One immutable conflict index per keybinding snapshot, never a global cache.
 * Normalize each candidate once instead of rescanning/parsing the catalog for
 * every command. Keep the single-command path above for interactive edits.
 */
export function createShortcutConflictResolver(
  effectiveAccelerators: Partial<Record<BrowserShortcutId, string | null>>,
  platform: NodeJS.Platform = getRuntimePlatform(),
): (commandId: BrowserShortcutId, accelerator: string | null) => KeybindingConflict[] {
  const byAccelerator = new Map<string, KeybindingConflict[]>()
  const add = (accelerator: string | null | undefined, conflict: KeybindingConflict): void => {
    const normalized = normalizeAcceleratorForCompare(accelerator, platform)
    if (!normalized) return
    const bucket = byAccelerator.get(normalized)
    if (bucket) bucket.push(conflict)
    else byAccelerator.set(normalized, [conflict])
  }
  // Match buildConflictList's catalog, order, and platform semantics exactly.
  for (const shortcut of BROWSER_SHORTCUTS) {
    const remappable = isShortcutRemappable(shortcut)
    add(effectiveAccelerators[shortcut.id], {
      id: shortcut.id, label: shortcut.label, kind: 'command', remappable,
      severity: remappable ? 'blocked' : 'warning',
    })
  }
  for (const reference of [
    ...NATIVE_KEYBINDING_CONFLICTS, ...RESERVED_KEYBINDING_CONFLICTS, ...WEBSITE_KEYBINDING_CONFLICTS,
  ]) {
    add(reference.accelerator, {
      id: reference.id, label: reference.label, kind: reference.kind, remappable: false,
      severity: reference.kind === 'reserved' ? 'blocked' : 'warning',
    })
  }
  return (commandId, accelerator) => {
    const normalized = normalizeAcceleratorForCompare(accelerator, platform)
    if (!normalized) return []
    return (byAccelerator.get(normalized) ?? [])
      .filter(conflict => conflict.kind !== 'command' || conflict.id !== commandId)
      .map(conflict => ({ ...conflict }))
  }
}
