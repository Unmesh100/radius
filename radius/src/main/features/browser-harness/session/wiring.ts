import { BrowserWindow, webContents, type WebContents } from 'electron'

import type { RadiusAgentHostBrowserHarnessContext, RadiusAgentHostBrowserHarnessControlLease } from '@shared/agent-runtime/agent-host-contracts'
import type { AgentTabSnapshot } from '@shared/tabs/agent-tabs'
import { agentTabOwnerId } from '@shared/tabs/agent-tabs'

import { agentTabsController } from '../agent-tabs/agent-tabs-controller.ts'
import { browserTabControlId, nativeAgentTabOwnership } from '../agent-tabs/native-agent-tab-ownership.ts'
import { assertBrowserHarnessControlLeaseActive } from '../rpc/browser-harness-control-lease.ts'
import { getBrowserPageSession } from '../page-session/browser-page-session.ts'
import { getBrowserHarnessTurn } from '../rpc/browser-harness-turn-registry.ts'

import { AgentPage } from './agent-page.ts'
import { isAllowedAgentTabTargetUrl } from '../agent-tabs/agent-tab-target-policy.ts'
import { isChatSurfaceUrl } from './chat-surface-url.ts'
import { onBrowserHarnessPaneResized } from './pane-resize-events.ts'
import type { AgentBrowserSessionDeps, CreateOwnedPageOptions } from './agent-browser-session.ts'
import {
  browserTabIdentityOf,
  rendererTabIdentity,
  resolveOwnedPageWebContents,
  type OwnedPageResolveProviders,
} from './page-factory.ts'
import { AgentBrowserSessionRegistry } from './session-registry.ts'
import { findLiveWebContentsById, getAllTrackedWebContents } from './web-contents-tracker.ts'

/**
 * Production composition root for the session layer: Electron-backed
 * providers, the visibility/emulation wiring, and the singleton session
 * registry. Everything here has Electron value imports; the session classes
 * themselves stay Electron-free so tests can drive them with fakes. Import
 * from `session/index.ts` (the barrel), not from this module directly.
 */

/**
 * Resolve a renderer Agent Tab snapshot to its live main-process WebContents
 * using the same authoritative keys as owned-page creation.
 */
export function resolveSnapshotWebContents(
  snapshot: AgentTabSnapshot,
  options: { attempts?: number; delayMs?: number } = {},
): Promise<WebContents> {
  return resolveOwnedPageWebContents(snapshot, resolveProviders, options)
}

type ForkBrowserTabDetails = {
  active?: boolean
  webContents?: WebContents | null
  webContentsHandleId?: number
  materialized?: boolean
  discarded?: boolean
  loading?: boolean
  url?: string
}

type BrowserWindowWithBrowserTabs = BrowserWindow & {
  getBrowserTab?: (tabId: number) => ForkBrowserTabDetails | null
}

/**
 * Failure-path diagnostic for a browserTabId the session could not resolve:
 * what each lookup the seed path relies on actually returned, so a
 * "still materializing" report can be traced to the fork's tab model state
 * (tab unknown vs. known-but-no-wrapper vs. wrapper on another id) instead
 * of inferred from timing.
 */
export function describeBrowserTabLookup(browserTabId: number): Record<string, unknown> {
  const direct = webContents.fromId(browserTabId)
  let directState: Record<string, unknown> | null = null
  if (direct) {
    try {
      directState = {
        destroyed: direct.isDestroyed(),
        identity: direct.isDestroyed() ? null : browserTabIdentityOf(direct),
        url: direct.isDestroyed() ? null : direct.getURL(),
      }
    } catch {
      directState = { destroyed: true }
    }
  }
  const forkTabs: Array<Record<string, unknown>> = []
  if (typeof BrowserWindow?.getAllWindows === 'function') {
    for (const window of BrowserWindow.getAllWindows()) {
      if (window.isDestroyed()) continue
      let details: ForkBrowserTabDetails | null = null
      try {
        details = (window as BrowserWindowWithBrowserTabs).getBrowserTab?.(browserTabId) ?? null
      } catch (error) {
        forkTabs.push({ windowId: window.id, error: error instanceof Error ? error.message : String(error) })
        continue
      }
      if (!details) continue
      const wc = details.webContents ?? null
      forkTabs.push({
        windowId: window.id,
        webContentsHandleId: details.webContentsHandleId ?? null,
        materialized: details.materialized ?? null,
        discarded: details.discarded ?? null,
        loading: details.loading ?? null,
        url: details.url ?? null,
        webContents: wc ? (wc.isDestroyed() ? 'destroyed' : `id:${wc.id}`) : null,
      })
    }
  }
  return { fromId: directState, forkTabs, trackedCandidates: getAllTrackedWebContents().length }
}

/**
 * Authoritative lookup: browserTabId → main-process WebContents.
 *
 * A browser tab id is globally unique (Chromium's SessionID), so, as in
 * Chrome's own tab lookup, the window is not part of the key. The fork's
 * `BrowserWindow.getBrowserTab` is the authority for that id: whatever it
 * returns IS the tab, whether or not the WebContents exposes its identity.
 * `webContents.fromId` indexes Electron WebContents ids, a namespace the fork
 * numbers alongside browser tab ids but does not guarantee to align (the
 * renderer handle id and the SessionID differ by one on some builds), so its
 * answer is accepted only when the WebContents itself carries this browser
 * tab identity. A WebContents that matches by number alone is never a tab.
 */
function forkBrowserTabTarget(browserTabId: number): WebContents | null {
  if (typeof BrowserWindow?.getAllWindows === 'function') {
    for (const window of BrowserWindow.getAllWindows()) {
      if (window.isDestroyed()) continue
      const wc = (window as BrowserWindowWithBrowserTabs).getBrowserTab?.(browserTabId)?.webContents
      if (wc && !wc.isDestroyed()) return wc
    }
  }
  const direct = webContents.fromId(browserTabId)
  if (direct && !direct.isDestroyed() && browserTabIdentityOf(direct) === browserTabId) return direct
  return null
}

const resolveProviders: OwnedPageResolveProviders = {
  browserTabTarget: forkBrowserTabTarget,
  candidates: getAllTrackedWebContents,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}

/**
 * Once the user focuses an agent page (expanding its task group and activating
 * the tab), drop the offscreen emulation so they see real layout.
 * A page that has been laid out once keeps a usable viewport when
 * backgrounded again, so the override is not re-applied on blur.
 */
function isSelectedBrowserTab(wc: WebContents): boolean {
  const id = browserTabIdentityOf(wc)
  if (id === null) return false
  return BrowserWindow.getAllWindows().some((window) => {
    if (window.isDestroyed()) return false
    const tab = (window as BrowserWindowWithBrowserTabs).getBrowserTab?.(id)
    return tab?.active === true && tab.webContents === wc
  })
}

function wireVisibilityEmulation(page: AgentPage): void {
  const onFocus = (): void => {
    // CDP input also emits WebContents focus. Only the native selected tab is
    // evidence of user-visible presentation; a synthetic focus must not undo
    // the claim's background emulation.
    if (!isSelectedBrowserTab(page.wc)) return
    page.userPresented = true
    if (page.hasBackgroundControl()) void page.clearBackgroundEmulation()
  }
  page.wc.on('focus', onFocus)
  page.onDestroyed(() => {
    try {
      page.wc.removeListener('focus', onFocus)
    } catch {
      // Destroyed WebContents drop their listeners anyway.
    }
  })
}

export function assertBrowserTabControlHeld(
  webContentsId: number,
  lease: RadiusAgentHostBrowserHarnessControlLease | undefined,
): void {
  const wc = webContents.fromId(webContentsId)
  if (!wc || wc.isDestroyed()) throw new Error('The browser input target is gone.')
  const ownerId = agentTabOwnerId(lease)
  if (!ownerId || nativeAgentTabOwnership.get(browserTabControlId(wc), ownerId)?.controlState !== 'active') {
    throw new Error('This agent no longer controls the browser tab. Claim it again before interacting with it.')
  }
}

function createSessionDeps(): AgentBrowserSessionDeps {
  // The renderer shell that hosts this conversation's tab strip. Refreshed on
  // every leased call; session disposal runs after the lease is gone and falls
  // back to the last known shell.
  let lastShellWebContents: WebContents | null = null

  const noteShell = (context: RadiusAgentHostBrowserHarnessContext | undefined): void => {
    const turn = getBrowserHarnessTurn(context?.controlLease)
    if (turn) lastShellWebContents = turn.webContents
  }

  return {
    noteShell,

    async createOwnedPage(
      options: CreateOwnedPageOptions,
      context: RadiusAgentHostBrowserHarnessContext | undefined,
    ): Promise<AgentPage> {
      noteShell(context)
      const response = await agentTabsController.openOwnedTab(context, {
        background: true,
        ...(options.url ? { url: options.url } : {}),
        ...(options.groupTitle ? { groupTitle: options.groupTitle } : {}),
      })
      if (!response.ok) {
        throw new Error(`Could not open an agent browser page: ${response.error}`)
      }
      if (!response.tab) {
        throw new Error('Could not open an agent browser page: the renderer returned no tab snapshot.')
      }

      const wc = await resolveOwnedPageWebContents(response.tab, resolveProviders)
      const page = new AgentPage({
        wc,
        kind: 'owned',
        presentation: options.presentation ?? 'projected',
        cdp: getBrowserPageSession(wc),
        rendererManaged: true,
      })
      page.rendererTab = rendererTabIdentity(response.tab)
      page.rendererOwnerId = agentTabOwnerId(context?.controlLease)
      wireVisibilityEmulation(page)
      await page.applyBackgroundEmulation()
      page.markReady()
      return page
    },

    wrapBorrowedPage(wc: WebContents): AgentPage {
      const page = new AgentPage({
        wc,
        kind: 'borrowed',
        presentation: 'projected',
        cdp: getBrowserPageSession(wc),
        onPaneResize: (listener) => {
          // Two signals. The shell reports the pane's real size whenever its
          // ContentView box changes (docked chat toggled, divider dragged):
          // that carries the size, so the page re-plans without re-measuring.
          const unsubscribePane = onBrowserHarnessPaneResized(wc.id, (pane) => listener(pane))
          // A window resize also moves the pane; without a size attached the
          // page re-measures it in its real layout.
          const window = BrowserWindow.fromWebContents(wc)
            ?? (lastShellWebContents && !lastShellWebContents.isDestroyed()
              ? BrowserWindow.fromWebContents(lastShellWebContents)
              : null)
          const onWindowResize = () => listener()
          if (window && !window.isDestroyed()) window.on('resize', onWindowResize)
          return () => {
            unsubscribePane()
            try {
              window?.removeListener('resize', onWindowResize)
            } catch {
              // A destroyed window already dropped its listeners.
            }
          }
        },
      })
      wireVisibilityEmulation(page)
      page.markReady()
      return page
    },

    isPresented: (page) => isSelectedBrowserTab(page.wc),

    findWebContentsById: findLiveWebContentsById,

    findWebContentsByBrowserTabId: (id) => forkBrowserTabTarget(id),

    candidates: getAllTrackedWebContents,

    describeLookup: describeBrowserTabLookup,

    async describeClaimableTabs(context) {
      const live = await agentTabsController.list(context)
      if (!live.ok || !Array.isArray(live.tabs)) return null
      const rows = live.tabs.filter((tab) => tab.url && isAllowedAgentTabTargetUrl(tab.url) && !isChatSurfaceUrl(tab.url)).slice(0, 6)
      if (rows.length === 0) return null
      const lines = rows.map((tab) => (
        `browserTabId=${tab.browserTabId}${tab.active ? ' (current)' : ''} ${JSON.stringify(tab.title || 'Untitled')} ${tab.url}`
      ))
      return `Claimable tabs right now (pass one browserTabId to browser_claim_tab): ${lines.join('; ')}.`
    },

    claimControl(page, context): void {
      const lease = context?.controlLease
      const ownerId = agentTabOwnerId(lease)
      if (!ownerId) return
      assertBrowserHarnessControlLeaseActive(lease, 'Browser interaction')
      const tabId = browserTabControlId(page.wc)
      nativeAgentTabOwnership.claimControl(tabId, ownerId, { ownership: 'borrowed', controlLease: lease })
      page.rendererManaged = true
      page.rendererOwnerId = ownerId
    },

    async releaseRendererPage(page, options, context): Promise<void> {
      noteShell(context)
      const nativeId = browserTabControlId(page.wc)
      const ownerId = page.rendererOwnerId
      if (!page.rendererTab || !options.closeOwned) {
        if (ownerId) nativeAgentTabOwnership.delete(nativeId, ownerId)
        return
      }
      const input = {
        tabId: page.rendererTab.tabId,
        browserTabId: page.rendererTab.browserTabId,
        closeOwned: options.closeOwned,
        ...(page.rendererOwnerId ? { ownerId: page.rendererOwnerId } : {}),
      }
      const turn = getBrowserHarnessTurn(context?.controlLease)
      if (turn) {
        await agentTabsController.release(context, input)
        return
      }
      if (lastShellWebContents && !lastShellWebContents.isDestroyed()) {
        await agentTabsController.sendTo(lastShellWebContents, { kind: 'release', ...input })
        return
      }
      // No renderer shell reachable. Closing the WebContents directly still
      // honors the "deleted conversations close their pages" contract; the
      // renderer tab UI follows the destroyed WebContents.
      if (options.closeOwned && !page.wc.isDestroyed()) {
        page.wc.close()
      }
    },
  }
}

export const browserSessions = new AgentBrowserSessionRegistry(() => createSessionDeps())
