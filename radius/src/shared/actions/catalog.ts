import { adjacentSplitPane } from '../tabs/adjacent-split-pane'
import { DEFAULT_PINNED_ACTIONS, TAB_SEARCH_SUBACTION, type ActionsConfiguration } from './contracts'
import { BROWSER_SHORTCUTS, isShortcutEnabledOnPlatform, type BrowserKeybindingsSnapshot, type BrowserShortcutId } from '../shortcuts/contracts'
import type { OmnibarOverlaySuggestion } from '../omnibar-overlay/contracts'

export interface ActionContext {
  hasTab: boolean
  hasGroup: boolean
  hasProject: boolean
  isChat: boolean
  isNewChat: boolean
  profileCount: number
  spaceCount?: number
  tabCount: number
  splitNavigation?: { panes: readonly { id: string; tabId: number }[]; activeTabId: number | null }
  tabSlotCount: number
  activeTabIndex: number
  canGoBack: boolean
  canGoForward: boolean
  isLoading: boolean
  canBookmark: boolean
  canOpenHistory: boolean
  isPrivate: boolean
  hasRecentlyClosed: boolean
  /** A shortcut definition alone is not proof that its feature is mounted. */
  availableRendererCommands?: ReadonlySet<BrowserShortcutId>
}

export function actionDisabledReason(id: string, context: ActionContext): string | undefined {
  if (id === 'spaces.previous' || id === 'spaces.next') {
    const split = context.splitNavigation
    if (split && adjacentSplitPane(split.panes, split.activeTabId, id === 'spaces.previous' ? -1 : 1)) return undefined
    if (context.isPrivate) return 'Spaces are unavailable in private windows.'
    if ((context.spaceCount ?? context.profileCount) < 2) return 'Add another Space first.'
  }
  if (/^profiles\.switch-/.test(id)) {
    if (context.isPrivate) return 'Spaces are unavailable in private windows.'
    if (Number(id.split('-').at(-1)) > (context.spaceCount ?? context.profileCount)) return 'This Space does not exist.'
  }
  if (/^tabs\.select-/.test(id)) {
    const number = Number(id.split('-').at(-1))
    // Cmd+9 means the last slot, not a ninth tab. Split panes share one slot.
    if (context.tabSlotCount === 0 || (number !== 9 && number > context.tabSlotCount)) return 'This tab slot does not exist.'
  }
  if (['tabs.next', 'tabs.previous'].includes(id) && context.tabSlotCount < 2) return 'Open another tab first.'
  if (id === 'tabs.move-left' && context.activeTabIndex <= 0) return 'The tab is already first.'
  if (id === 'tabs.move-right' && (context.activeTabIndex < 0 || context.activeTabIndex >= context.tabCount - 1)) return 'The tab is already last.'
  if (id === 'worktrees.new' && (!context.hasTab || !context.hasGroup || !context.hasProject)) return 'Select a tab in a project.'
  if (id === 'tabs.new-in-active-group' && (!context.hasTab || !context.hasGroup)) return 'Select a tab in a group.'
  if (id === 'chat.attach-project' && !context.isNewChat) return 'Open a new chat first.'
  if (['chat.copy-branch', 'chat.focus-composer'].includes(id) && !context.isChat) return 'Select a chat tab.'
  if (!context.hasTab && /^(tabs\.(?!new$|reopen-closed$|search$)|page\.|nav\.|bookmark\.|chat\.(?!new$)|terminal\.split|dev-tools\.|address-bar\.)/.test(id)) return 'Select a tab first.'
  if (id === 'nav.back' && !context.canGoBack) return 'There is no previous page.'
  if (id === 'nav.forward' && !context.canGoForward) return 'There is no next page.'
  if (id === 'nav.stop' && !context.isLoading) return 'The page is not loading.'
  if (id === 'bookmark.toggle' && !context.canBookmark) return 'This page cannot be bookmarked.'
  if (id === 'history.open' && !context.canOpenHistory) return 'History is unavailable in this profile.'
  if (id === 'tabs.reopen-closed' && (context.isPrivate || !context.hasRecentlyClosed)) return 'There are no closed tabs to reopen.'
  if (id === 'theme.toggle' && context.isPrivate) return 'The private window appearance is fixed.'
  return undefined
}

const definitions = new Map(BROWSER_SHORTCUTS.map(command => [command.id, command]))

export function buildActionCatalog(
  promptId: string,
  configuration: ActionsConfiguration,
  keybindings: BrowserKeybindingsSnapshot,
  context: ActionContext,
  recent: readonly string[] = [],
): OmnibarOverlaySuggestion[] {
  const pinned: readonly string[] = configuration.pinned ?? DEFAULT_PINNED_ACTIONS
  const rank = (id: string): number => {
    const pin = pinned.indexOf(id)
    if (pin >= 0) return pin
    const used = recent.indexOf(id)
    return used >= 0 ? pinned.length + used : pinned.length + recent.length
  }
  return keybindings.commands.filter(command => {
    const definition = definitions.get(command.id)
    if (definition && !isShortcutEnabledOnPlatform(definition, keybindings.platform)) return false
    if (command.target !== 'main' && context.availableRendererCommands && !context.availableRendererCommands.has(command.id)) return false
    if (command.id.startsWith('custom.') && !configuration.custom?.some(action => action.id === command.id)) return false
    return command.id !== 'actions.open' && command.id !== 'chat.copy-branch' &&
      configuration.overrides?.[command.id]?.visible !== false
  })
    .map(command => {
      const override = configuration.overrides?.[command.id]
      const custom = configuration.custom?.find(action => action.id === command.id)
      const reason = actionDisabledReason(command.id, context)
        ?? (custom?.args.target === 'current-tab' && !context.hasTab ? 'Select a tab first.' : undefined)
      return {
        id: `${promptId}:command:${command.id}`,
        actionId: command.id,
        subaction: command.id === 'tabs.search' ? TAB_SEARCH_SUBACTION : undefined,
        type: 'radius-command',
        title: override?.label ?? command.label,
        actionKeywords: override?.keywords ?? custom?.keywords ?? [command.category],
        actionDisabledReason: reason,
        affordance: command.display ?? undefined,
        allowedToBeDefaultMatch: !reason,
        url: '',
      }
    })
    // Availability wins over pins, recents and visible=true. Keep the reason
    // resolver shared with execution, but never offer non-executable rows.
    .filter(row => !row.actionDisabledReason)
    .sort((a, b) => rank(a.actionId) - rank(b.actionId) || a.title.localeCompare(b.title))
}

export function selectedActionId(
  catalog: readonly OmnibarOverlaySuggestion[], rowId: string,
): BrowserShortcutId | null {
  const row = catalog.find(row => row.id === rowId && row.type === 'radius-command')
  return row?.actionId && !row.actionDisabledReason ? row.actionId as BrowserShortcutId : null
}
