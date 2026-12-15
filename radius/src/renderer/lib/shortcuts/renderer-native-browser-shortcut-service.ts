import type { BrowserShortcutId } from '@shared/shortcuts/contracts'
import { CHROME_HISTORY_URL, FOCUSED_NEWTAB_URL } from '@shared/internal-pages/urls'
import {
  rendererFindInPageService,
  type RendererFindInPageService,
} from '@renderer/features/find-in-page/renderer-find-in-page-service'
import {
  rendererOmniboxFocusedSessionService,
  type RendererOmniboxFocusedSessionService,
} from '@renderer/features/navigation/services/renderer-omnibox-focused-session-service'
import type { NativeBrowserShellTabsSource } from '@renderer/features/native-shell/native-browser-shell-tabs-source'
import { getWindowNativeBrowserShellApplicationController } from '@renderer/features/native-shell/native-browser-shell-application-controller'
import {
  rendererBrowserShortcutRegistry,
  type RendererBrowserShortcutRegistry,
} from './renderer-browser-shortcut-registry'

const OWNED_SHORTCUTS = [
  'address-bar.focus',
  'history.open',
  'nav.back',
  'nav.forward',
  'page.find',
  'page.find-next',
  'page.find-prev',
  'tabs.reload',
  'tabs.reload-bypass-cache',
  'tabs.reopen-closed',
  'tabs.split-right',
  'tabs.split-down',
  'tabs.focus-pane-above',
  'tabs.focus-pane-below',
  'tabs.focus-previous-pane',
  'tabs.focus-next-pane',
] as const satisfies readonly BrowserShortcutId[]

export interface RendererNativeBrowserShortcutServiceHost {
  openNewTabSearch: () => Promise<boolean>
  reportFailure: (operation: BrowserShortcutId, error: unknown) => void
}

/**
 * Native-mode command owner for browser actions whose durable behavior already
 * lives in framework-independent services. React keeps lower-priority fallback
 * registrations only for explicit legacy and page-popup layouts.
 */
export class RendererNativeBrowserShortcutService {
  private readonly owner = {}
  private source: Pick<NativeBrowserShellTabsSource, 'getSnapshot'> | null = null
  private releases: Array<() => void> = []

  constructor(
    private readonly registry: Pick<RendererBrowserShortcutRegistry, 'register'>,
    private readonly findInPage: Pick<RendererFindInPageService, 'runCommand'>,
    private readonly omnibox: Pick<RendererOmniboxFocusedSessionService, 'requestFocus'>,
    private readonly host: RendererNativeBrowserShortcutServiceHost,
  ) {}

  update(source: Pick<NativeBrowserShellTabsSource, 'getSnapshot'>): void {
    this.source = source
    if (this.releases.length > 0) return
    this.releases = OWNED_SHORTCUTS.map((id) => (
      this.registry.register(id, this.owner, () => this.execute(id))
    ))
  }

  stop(): void {
    this.source = null
    for (const release of this.releases.splice(0)) release()
  }

  private execute(id: (typeof OWNED_SHORTCUTS)[number]): void {
    const snapshot = this.source?.getSnapshot()
    if (!snapshot) return
    const activeTabId = snapshot.activeTabId

    switch (id) {
      case 'address-bar.focus':
        if (activeTabId !== null) this.omnibox.requestFocus(activeTabId)
        else if (snapshot.tabs.length === 0) this.runAsync(id, this.host.openNewTabSearch())
        return
      case 'history.open':
        this.runAsync(id, snapshot.addTab(CHROME_HISTORY_URL))
        return
      case 'nav.back':
        if (activeTabId === null) return
        snapshot.goBack({ tabId: activeTabId })
        return
      case 'nav.forward':
        if (activeTabId === null) return
        snapshot.goForward({ tabId: activeTabId })
        return
      case 'page.find':
        this.findInPage.runCommand('open')
        return
      case 'page.find-next':
        this.findInPage.runCommand('next')
        return
      case 'page.find-prev':
        this.findInPage.runCommand('previous')
        return
      case 'tabs.reload':
        if (activeTabId === null) return
        snapshot.reload({ tabId: activeTabId })
        return
      case 'tabs.reload-bypass-cache':
        if (activeTabId === null) return
        snapshot.reload({ bypassCache: true, tabId: activeTabId })
        return
      case 'tabs.reopen-closed':
        this.runAsync(id, snapshot.restoreLastRecentlyClosedEntry())
        return
      case 'tabs.focus-pane-above':
        this.runAsync(id, snapshot.focusAdjacentSplitPane('up'))
        return
      case 'tabs.focus-pane-below':
        this.runAsync(id, snapshot.focusAdjacentSplitPane('down'))
        return
      case 'tabs.focus-previous-pane':
      case 'tabs.focus-next-pane':
        this.runAsync(id, snapshot.focusAdjacentSplitPane(id === 'tabs.focus-previous-pane' ? 'previous' : 'next'))
        return
      case 'tabs.split-right':
      case 'tabs.split-down':
        if (activeTabId === null || !snapshot.tabs.some((tab) => tab.tabId === activeTabId)) return
        this.runAsync(id, id === 'tabs.split-down'
          ? snapshot.splitTabWithNewTab('down', { anchorTabId: activeTabId })
          : snapshot.splitTabWithUrl(FOCUSED_NEWTAB_URL, 'right', { anchorTabId: activeTabId }))
    }
  }

  private runAsync(id: BrowserShortcutId, operation: Promise<unknown>): void {
    void operation.catch((error) => this.host.reportFailure(id, error))
  }
}

export const rendererNativeBrowserShortcutService =
  new RendererNativeBrowserShortcutService(
    rendererBrowserShortcutRegistry,
    rendererFindInPageService,
    rendererOmniboxFocusedSessionService,
    {
      openNewTabSearch: () => getWindowNativeBrowserShellApplicationController().openNewTabSearch(),
      reportFailure: (operation, error) => {
        console.error(`[browser-shortcuts] ${operation} failed`, error)
      },
    },
  )
