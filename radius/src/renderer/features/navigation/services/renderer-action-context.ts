import type { ActionContext } from '@shared/actions/catalog'
import type { BrowserShortcutId } from '@shared/shortcuts/contracts'
import { isNewtabUrl } from '@shared/internal-pages/urls'
import { isChatComposerSurfaceUrl } from '@renderer/features/tabs/lib/active-guest-focus'
import { isBookmarkableUrl } from '@renderer/features/bookmarks/lib/url'
import type { NativeBrowserShellTabsSourceSnapshot } from '@renderer/features/native-shell/native-browser-shell-tabs-source'
import type { RendererProfilesSnapshot } from '@renderer/features/profiles/state/renderer-profiles-store'

/** Read the same native projection used by command handlers; never infer slots
 * from tab count (a split contains several tabs but is one switchable slot). */
export function rendererActionContext(
  state: Pick<NativeBrowserShellTabsSourceSnapshot, 'tabs' | 'tabGroups' | 'tabSlots' | 'activeTabId'> | undefined,
  profiles: Pick<RendererProfilesSnapshot, 'profiles' | 'currentProfile'>,
  availableRendererCommands: ReadonlySet<BrowserShortcutId>,
  hasRecentlyClosed: boolean,
  spaceCount?: number,
): ActionContext {
  const tab = state?.tabs.find(tab => tab.tabId === state.activeTabId)
  const group = state?.tabGroups.find(group => tab && group.tabIds.includes(tab.tabId))
  const profile = profiles.currentProfile
  return {
    hasTab: Boolean(tab),
    hasGroup: Boolean(group),
    hasProject: group?.kind === 'project-chat' && Boolean(group.projectId),
    isChat: Boolean(tab && isChatComposerSurfaceUrl(tab.url)),
    isNewChat: Boolean(tab && isNewtabUrl(tab.url)),
    profileCount: profiles.profiles.length,
    spaceCount,
    tabCount: state?.tabs.length ?? 0,
    splitNavigation: { panes: state?.tabSlots.find(slot => slot.active)?.leaves ?? [], activeTabId: state?.activeTabId ?? null },
    tabSlotCount: state?.tabSlots.length ?? 0,
    activeTabIndex: state?.tabs.findIndex(tab => tab.tabId === state.activeTabId) ?? -1,
    canGoBack: tab?.canGoBack === true,
    canGoForward: tab?.canGoForward === true,
    isLoading: tab?.loading === true,
    canBookmark: isBookmarkableUrl(tab?.url),
    canOpenHistory: profile !== null && profile.allowChromeHistory !== false && profile.offTheRecord !== true,
    isPrivate: profile?.offTheRecord === true,
    hasRecentlyClosed,
    availableRendererCommands,
  }
}
