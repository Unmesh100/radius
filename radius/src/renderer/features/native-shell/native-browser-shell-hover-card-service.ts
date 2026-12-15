import type {
  TabHoverCardActionEvent,
  TabHoverCardController,
  TabHoverCardPayload,
  TabHoverCardShowAnchorRect,
} from '@renderer/features/tabs/runtime/tab-hover-card-controller'
import { getBrowserTabChromeTitle } from '@renderer/features/tabs/lib/browser-tab-title'
import { isBookmarkableUrl } from '@renderer/features/bookmarks/lib/url'
import {
  dispatchTabHoverCardAction,
  isTabBookmarked,
  shouldDirectSplitOpenNewTab,
  SPLIT_MENU_HOVER_DELAY_MS,
  type HoverCardBookmarksHost,
} from '@renderer/features/tabs/lib/tab-hover-card-actions'
import {
  buildTabHoverCardPreviewItems,
  getTabHoverCardDisplayHost,
} from '@renderer/features/tabs/lib/tab-hover-card-preview-items'
import type { NativeBrowserShellIntent } from '@shared/native-shell/contracts'
import { splitPaneLayout } from '@shared/tabs/split-pane-layout'
import type { TabHoverPreviewPane } from '@shared/tab-hover-card/contracts'
import {
  ensureTabPreviewSource,
  getCachedTabPreviewSource,
  hasRealTabPreviewSource,
  isTabPreviewIdentityForTab,
  TAB_PREVIEW_SIZE,
} from '@renderer/features/tabs/lib/web-contents-preview'
import type { NativeBrowserShellTabsSourceSnapshot } from './native-browser-shell-tabs-source'
import type { NativeBrowserShellSplitMenuService } from './native-browser-shell-split-menu-service'

type HoverTabIntent = Extract<NativeBrowserShellIntent, { action: 'hover-tab' }>
type HoverCardTab = NativeBrowserShellTabsSourceSnapshot['tabs'][number]
type HoverCardActionPayload = Pick<
  TabHoverCardPayload,
  | 'onActionButton'
  | 'pinned'
  | 'resolveBookmarkFilled'
  | 'showBookmarkAction'
>

export type NativeBrowserShellHoverCardActions = Pick<
  NativeBrowserShellTabsSourceSnapshot,
  | 'activeTabId'
  | 'getWebContentsById'
  | 'setActiveTab'
  | 'setTabPinned'
  | 'splitTabWithNewTab'
  | 'splitTabWithTab'
  | 'tabSlots'
  | 'tabs'
>

export type NativeBrowserShellHoverCardPresenter = Pick<
  TabHoverCardController,
  'hide' | 'requestShowAtRect' | 'scheduleHide'
> & {
  dispose: () => void
  start: () => void
}

export interface NativeBrowserShellHoverCardScheduler {
  clearTimer: (timer: ReturnType<typeof setTimeout>) => void
  reportError: (error: unknown) => void
  setTimer: (
    callback: () => void,
    delayMs: number,
  ) => ReturnType<typeof setTimeout>
}

function createWindowNativeBrowserShellHoverCardScheduler(): NativeBrowserShellHoverCardScheduler {
  return {
    clearTimer: (timer) => clearTimeout(timer),
    reportError: (error) => console.error('[native-browser-shell] hover-card action failed', error),
    setTimer: (callback, delayMs) => setTimeout(callback, delayMs),
  }
}

/**
 * Framework-independent hover-card coordinator for the native sidebar.
 *
 * It derives presentation from the latest Electron-backed tab projection and
 * forwards transient hover lifecycle to the existing native panel presenter.
 * It never owns or mutates committed tab, split, group, or selection state.
 */
export class NativeBrowserShellHoverCardService {
  private hoveredTabId: number | null = null
  private splitMenuTimer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly getActions: () => NativeBrowserShellHoverCardActions,
    private readonly presenter: NativeBrowserShellHoverCardPresenter,
    private readonly splitMenu: Pick<NativeBrowserShellSplitMenuService, 'dispose' | 'openAt'>,
    private readonly scheduler: NativeBrowserShellHoverCardScheduler =
      createWindowNativeBrowserShellHoverCardScheduler(),
  ) {}

  start(): void {
    this.presenter.start()
  }

  hover(intent: HoverTabIntent): void {
    const actions = this.getActions()
    const tab = actions.tabs.find((candidate) => candidate.tabId === intent.tabId)
    if (!tab) return
    this.hoveredTabId = tab.tabId

    const slot = actions.tabSlots.find((candidate) =>
      candidate.leaves.some((leaf) => leaf.tabId === intent.tabId),
    )
    const previewTabs = slot && slot.leaves.length > 1
      ? slot.leaves.flatMap((leaf) => {
          const candidate = actions.tabs.find((entry) => entry.tabId === leaf.tabId)
          return candidate ? [candidate] : []
        })
      : [tab]
    const stacked = previewTabs.length > 1
    const previewTab = { ...tab }
    const cachedPreview = getCachedTabPreviewSource(previewTab)
    const layout = stacked && slot ? splitPaneLayout(slot.root) : null
    const layoutKey = JSON.stringify(layout)
    const splitTabs = previewTabs.map(candidate => ({ ...candidate }))
    const isCurrentSplit = () => {
      const latest = this.getActions()
      const currentSlot = latest.tabSlots.find(candidate => candidate.slotId === slot?.slotId)
      return Boolean(currentSlot && JSON.stringify(splitPaneLayout(currentSlot.root)) === layoutKey &&
        splitTabs.every(saved => latest.tabs.some(current => current.tabId === saved.tabId && current.url === saved.url)))
    }
    const panes = (): TabHoverPreviewPane[] => (layout ?? []).map(pane => {
      const candidate = splitTabs.find(entry => entry.tabId === pane.tabId)
      const source = candidate ? getCachedTabPreviewSource(candidate) : undefined
      return { ...pane, title: candidate ? getBrowserTabChromeTitle(candidate) : 'New Tab',
        previewDataUri: hasRealTabPreviewSource(source) ? source?.previewDataUri ?? null : null }
    })

    this.presenter.requestShowAtRect(intent.anchorRect, {
      tabId: tab.tabId,
      title: getBrowserTabChromeTitle(tab),
      url: tab.url || '',
      displayHost: stacked ? undefined : getTabHoverCardDisplayHost(tab),
      favicon: tab.favicons[0],
      previewDataUri: !stacked && hasRealTabPreviewSource(cachedPreview) ? cachedPreview?.previewDataUri : null,
      ...(layout ? {
        previewPanes: panes(),
        resolvePreviewPanes: async () => {
          if (!isCurrentSplit()) return null
          await Promise.all(splitTabs.map(candidate => {
            const pane = layout.find(entry => entry.tabId === candidate.tabId)
            if (!pane) return null
            return ensureTabPreviewSource(this.getActions().getWebContentsById(candidate.tabId), candidate, {
              upgradeCachedPreview: true,
              isCurrentIdentity: identity => isCurrentSplit() && isTabPreviewIdentityForTab(candidate, identity),
              previewSize: { width: Math.max(2, Math.round(TAB_PREVIEW_SIZE.width * pane.rect.width)),
                height: Math.max(2, Math.round(TAB_PREVIEW_SIZE.height * pane.rect.height)) },
            })
          }))
          return isCurrentSplit() ? panes() : null
        },
      } : {}),
      resolvePreviewImage: stacked ? undefined : async () => {
        const currentTab = () => this.getActions().tabs.find(candidate => candidate.tabId === previewTab.tabId)
        const current = currentTab()
        if (!current || current.url !== previewTab.url) return null
        const preview = await ensureTabPreviewSource(
          this.getActions().getWebContentsById(previewTab.tabId), previewTab,
          { upgradeCachedPreview: true, isCurrentIdentity: identity => {
            const latest = currentTab()
            return Boolean(latest && isTabPreviewIdentityForTab(latest, identity))
          } },
        )
        const latest = currentTab()
        return latest && latest.url === previewTab.url && hasRealTabPreviewSource(preview ?? undefined)
          ? preview?.previewDataUri ?? null : null
      },
      items: buildTabHoverCardPreviewItems(previewTabs, { includeDefaultRows: true }),
      placement: 'right',
      // Pinned tiles open at their lower-right corner, not beside their top edge.
      anchorOffsetY: tab.pinned ? 'anchor-height' : undefined,
      presentationTarget: 'native-shell-sidebar',
      ...this.getActionPayload(tab),
    })
  }

  leave(intent: Extract<NativeBrowserShellIntent, { action: 'leave-tab' }>): void {
    if (this.hoveredTabId !== intent.tabId) return
    this.hoveredTabId = null
    this.presenter.scheduleHide()
  }

  hide(): void {
    this.hoveredTabId = null
    this.clearSplitMenuTimer()
    this.presenter.hide({ resetDelay: true })
  }

  dispose(): void {
    this.hoveredTabId = null
    this.clearSplitMenuTimer()
    this.presenter.dispose()
  }

  runAction(
    tabId: number,
    buttonId: 'split',
    anchorRect: TabHoverCardShowAnchorRect,
  ): void {
    const actions = this.getActions()
    const tab = actions.tabs.find((candidate) => candidate.tabId === tabId)
    if (!tab) return
    const event: TabHoverCardActionEvent = {
      action: 'click',
      anchorRect,
      anchorCoordinateSpace: 'view',
      buttonId,
      splitMenuPlacement: 'left',
      tabId,
    }
    this.handleActionButton(event)
  }

  private getActionPayload(tab: HoverCardTab): HoverCardActionPayload {
    const showBookmarkAction = isBookmarkableUrl(tab.url)
    return {
      onActionButton: this.handleActionButton,
      pinned: tab.pinned === true,
      showBookmarkAction,
      resolveBookmarkFilled: showBookmarkAction
        ? () => isTabBookmarked(
            this.getActions().getWebContentsById(tab.tabId) as HoverCardBookmarksHost | null,
            tab,
          )
        : () => false,
    }
  }

  private readonly handleActionButton = (event: TabHoverCardActionEvent): void => {
    void dispatchTabHoverCardAction(event, {
      clearSplitMenuTimer: this.clearSplitMenuTimer,
      getTabs: () => this.getActions().tabs,
      getTabSlots: () => this.getActions().tabSlots,
      getWebContentsById: (tabId) => (
        this.getActions().getWebContentsById(tabId) as HoverCardBookmarksHost | null
      ),
      hideOpenSplitMenu: () => this.splitMenu.dispose(),
      scheduleSplitMenu: this.scheduleSplitMenu,
      setActiveTab: (tabId) => this.getActions().setActiveTab(tabId),
      setTabPinned: (tabId, pinned) => this.getActions().setTabPinned(tabId, pinned),
      splitSourceWithActiveTab: this.splitSourceWithActiveTab,
      splitSourceWithNewTab: this.splitSourceWithNewTab,
    }).catch(this.scheduler.reportError)
  }

  private readonly clearSplitMenuTimer = (): void => {
    if (this.splitMenuTimer === null) return
    this.scheduler.clearTimer(this.splitMenuTimer)
    this.splitMenuTimer = null
  }

  private readonly scheduleSplitMenu = (event: TabHoverCardActionEvent): void => {
    this.clearSplitMenuTimer()
    this.splitMenuTimer = this.scheduler.setTimer(() => {
      this.splitMenuTimer = null
      void this.splitMenu.openAt({
        anchorRect: event.anchorRect,
        coordinateSpace: event.anchorCoordinateSpace,
        includeCommands: false,
        placement: event.splitMenuPlacement,
        tabId: event.tabId,
      })
    }, SPLIT_MENU_HOVER_DELAY_MS)
  }

  private readonly splitSourceWithNewTab = async (sourceTabId: number): Promise<void> => {
    const actions = this.getActions()
    await actions.setActiveTab(sourceTabId)
    await actions.splitTabWithNewTab('right')
  }

  private readonly splitSourceWithActiveTab = async (sourceTabId: number): Promise<void> => {
    const actions = this.getActions()
    if (shouldDirectSplitOpenNewTab(sourceTabId, actions.tabSlots, actions.activeTabId)) {
      await this.splitSourceWithNewTab(sourceTabId)
      return
    }
    await actions.splitTabWithTab(sourceTabId, 'right')
  }
}
