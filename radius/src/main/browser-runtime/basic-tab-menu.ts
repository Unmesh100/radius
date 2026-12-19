import type { NativeBrowserShellContextMenuRequest } from '../features/native-shell/native-browser-shell-bridge'
import type { BrowserWindowCommand } from '@shared/browser-runtime/window-session'
import { t } from '@shared/i18n'
import type { NativeBrowserShellIntent, NativeBrowserShellState } from '@shared/native-shell/contracts'
import { isChatComposerSurfaceUrl } from '@shared/tabs/chat-composer-surface'
import type { TabContextMenuAction, TabContextMenuActionItem } from '@shared/tabs/tab-context-menu'

/** Inexpensive browser command descriptions. Rich app menus are optional UI. */
export function basicSectionMenu(state: NativeBrowserShellState,
  intent: Extract<NativeBrowserShellIntent, { action: 'open-section-context-menu' }>): NativeBrowserShellContextMenuRequest {
  if (!state.tabSections.some(section => section.id === intent.sectionId)) {
    throw Error('Context-menu project is no longer owned by this window')
  }
  return {
    appearance: state.dark ? 'dark' : 'light', sectionId: intent.sectionId,
    presentationTarget: 'native-shell-section', nativeAnchorPoint: intent.point,
    items: [{ kind: 'action', action: 'create-worktree', label: t('contextMenu.basicTab.newWorktree'),
      identifier: 'radius.context-menu.action.create-worktree', enabled: true }],
  }
}

export function basicTabMenu(state: NativeBrowserShellState,
  intent: Extract<NativeBrowserShellIntent, { action: 'open-tab-context-menu' }>): NativeBrowserShellContextMenuRequest {
  const tab = state.tabs.find(tab => tab.tabId === intent.tabId)
  if (!tab) throw Error('Context-menu tab is no longer owned by this window')
  const action = (action: TabContextMenuAction, label: string, symbolName?: string): TabContextMenuActionItem =>
    ({ kind: 'action', action, label, identifier: `radius.context-menu.action.${action}`, enabled: true, symbolName })
  return {
    appearance: state.dark ? 'dark' : 'light', tabId: tab.tabId,
    presentationTarget: 'native-shell-tab', nativeAnchorPoint: intent.point,
    items: [
      action('reload-tab', t('contextMenu.basicTab.reload'), 'arrow.clockwise'),
      action('duplicate-tab', t('contextMenu.basicTab.duplicate')),
      ...(!isChatComposerSurfaceUrl(tab.url) ? [action('rename-tab', t('contextMenu.basicTab.renameTab'))] : []),
      { ...action('new-group-with-tab', t('contextMenu.basicTab.newGroupWithTab')),
        enabled: !tab.pinned && !state.tabGroups.some(group => group.managed && group.tabIds.includes(tab.tabId)) },
      { kind: 'separator' },
      action(
        tab.pinned ? 'unpin-tab' : 'pin-tab',
        tab.pinned ? t('contextMenu.basicTab.unpin') : t('contextMenu.basicTab.pin'),
        tab.pinned ? 'pin.slash' : 'pin',
      ),
      action(
        tab.muted ? 'unmute-tab' : 'mute-tab',
        tab.muted ? t('contextMenu.basicTab.unmute') : t('contextMenu.basicTab.mute'),
        tab.muted ? 'speaker.wave.2' : 'speaker.slash',
      ),
      { kind: 'separator' },
      action('close-tab', t('contextMenu.basicTab.closeTab'), 'xmark'),
      action('close-other-tabs', t('contextMenu.basicTab.closeOtherTabs')),
      action('close-tabs-to-right', t('contextMenu.basicTab.closeTabsToRight')),
    ],
  }
}

export function basicTabCommand(tabId: number, command: string): BrowserWindowCommand | null {
  switch (command) {
    case 'duplicate': return { type: 'duplicate', tabId }
    case 'close': return { type: 'close', tabId }
    case 'close-others': return { type: 'close-other', tabId }
    case 'close-to-right': return { type: 'close-right', tabId }
    case 'pin': return { type: 'set-pinned', tabId, value: true }
    case 'unpin': return { type: 'set-pinned', tabId, value: false }
    case 'mute': return { type: 'set-muted', tabId, value: true }
    case 'unmute': return { type: 'set-muted', tabId, value: false }
    default: return null
  }
}

export function basicGroupMenu(state: NativeBrowserShellState,
  intent: Extract<NativeBrowserShellIntent, { action: 'open-group-context-menu' }>,
  canRenameManagedProject = false): NativeBrowserShellContextMenuRequest {
  const group = state.tabGroups.find(group => group.id === intent.groupId)
  if (!group) throw Error('Context-menu group is no longer owned by this window')
  const entries: ReadonlyArray<readonly [TabContextMenuAction, string]> = [
    ['rename-group', t('contextMenu.basicTab.renameGroup')],
    [
      group.pinned ? 'unpin-group' : 'pin-group',
      group.pinned ? t('contextMenu.basicTab.unpinGroup') : t('contextMenu.basicTab.pinGroup'),
    ],
    ['ungroup-group', t('contextMenu.basicTab.ungroup')],
    ['close-other-tabs', t('contextMenu.basicTab.closeTabsOutsideGroup')],
    ['close-tabs-to-right', t('contextMenu.basicTab.closeTabsToRightOfGroup')],
    ['delete-group', t('contextMenu.basicTab.deleteGroup')],
  ]
  return {
    appearance: state.dark ? 'dark' : 'light', groupId: intent.groupId,
    presentationTarget: 'native-shell-group', nativeAnchorPoint: intent.point,
    items: entries.map(([action, label]) => ({ kind: 'action', action, label,
      identifier: `radius.context-menu.action.${action}`, enabled: action === 'rename-group'
        ? !group.managed || canRenameManagedProject
        : ['delete-group', 'pin-group', 'unpin-group', 'ungroup-group'].includes(action) ? !group.managed : group.tabIds.length > 0 })),
  }
}
