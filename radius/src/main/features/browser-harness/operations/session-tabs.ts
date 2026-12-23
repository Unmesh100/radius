import type { RadiusAgentHostBrowserHarnessContext } from '@shared/agent-runtime/agent-host-contracts'
import type { AgentTabSnapshot } from '@shared/tabs/agent-tabs'
import { agentTabOwnerId } from '@shared/tabs/agent-tabs'
import { hideBrowserHarnessCursorForLease } from '../cursor/browser-harness-cursor.ts'

import { agentTabsController } from '../agent-tabs/agent-tabs-controller.ts'
import {
  AGENT_TAB_TARGET_POLICY_ERROR,
  isAllowedAgentTabTargetUrl,
} from '../agent-tabs/agent-tab-target-policy.ts'
import type { AgentPage } from '../session/agent-page.ts'
import type { AgentBrowserSession } from '../session/agent-browser-session.ts'
import {
  browserSessions,
  isChatSurfaceUrl,
  rendererTabIdentity,
  resolveSnapshotWebContents,
} from '../session/index.ts'

import { normalizeAgentTabSnapshot } from './shared.ts'

export type NormalizedTabRow = ReturnType<typeof normalizeAgentTabSnapshot>

/**
 * Binds a renderer claim/focus snapshot to the conversation session: resolves
 * the live WebContents from authoritative identity keys, refuses chat
 * surfaces, and makes the page the durable active target.
 */
export async function bindSnapshotToSession(
  context: RadiusAgentHostBrowserHarnessContext | undefined,
  snapshot: AgentTabSnapshot,
  options: { attempts?: number } = {},
): Promise<AgentPage> {
  // Capture the session BEFORE the async resolution: if the conversation is
  // disposed mid-resolve, calling for() afterwards would mint a phantom
  // session the disposal IPC (already fired) can never clean up — it would
  // survive to the idle sweep holding a tab that should have been closed or
  // released. The post-await disposed check makes the race a clean failure,
  // and bindClaimedSnapshotToSession rolls the renderer claim back.
  const session = browserSessions.for(context)
  const wc = await resolveSnapshotWebContents(snapshot, options)
  if (session.isDisposed()) {
    throw new Error('Browser session was disposed while resolving the claim target.')
  }
  if (isChatSurfaceUrl(wc.getURL())) {
    throw new Error('browser_claim_tab cannot claim the chat page target.')
  }
  if (!isAllowedAgentTabTargetUrl(wc.getURL() || snapshot.url)) {
    throw new Error(AGENT_TAB_TARGET_POLICY_ERROR)
  }
  const page = await session.bindWebContentsForControl(wc, {
    rendererManaged: true,
    context,
    expectedUrl: snapshot.url,
  })
  page.rendererTab = rendererTabIdentity(snapshot)
  page.rendererOwnerId = agentTabOwnerId(context?.controlLease)
  // A claimed tab that is not the visible one must keep answering input.
  if (!snapshot.active) await page.applyBackgroundInputEmulation()
  return page
}

/**
 * Claim-path binding. By the time this runs the renderer has already
 * committed borrowed ownership for the tab, so a binding failure must roll
 * that commit back — otherwise a failed claim leaves durable claimed-tab
 * chrome behind. The rollback is best-effort; the original binding error is
 * what the caller sees.
 */
export async function bindClaimedSnapshotToSession(
  context: RadiusAgentHostBrowserHarnessContext | undefined,
  snapshot: AgentTabSnapshot,
): Promise<AgentPage> {
  try {
    return await bindSnapshotToSession(context, snapshot)
  } catch (error) {
    const identity = rendererTabIdentity(snapshot)
    const rollback = await agentTabsController
      .release(context, { ...identity, closeOwned: false })
      .catch(() => null)
    if (!rollback?.ok) {
      console.warn('[browser-harness:session] claim rollback failed after binding error', {
        tabId: identity.tabId,
        browserTabId: identity.browserTabId,
        rollbackError: rollback && !rollback.ok ? rollback.error : 'release rejected',
      })
    }
    throw error
  }
}

/** The session page (if any) a renderer tab row refers to. */
export function sessionPageForTabRow(
  session: AgentBrowserSession | null,
  row: NormalizedTabRow,
): AgentPage | null {
  if (!session) return null
  for (const page of session.listPages()) {
    if (page.rendererTab && (
      page.rendererTab.tabId === row.tabId ||
      page.rendererTab.browserTabId === row.browserTabId
    )) {
      return page
    }
    if (typeof row.webContentsId === 'number' && page.wc.id === row.webContentsId) {
      return page
    }
  }
  return null
}

/**
 * Overlays durable session identity (targetId, agentSelected) onto renderer
 * tab rows and appends any session pages the renderer list does not know
 * about (e.g. headless pages).
 */
export function annotateTabRowsWithSession(
  session: AgentBrowserSession | null,
  rows: NormalizedTabRow[],
): Array<Record<string, unknown>> {
  const matched = new Set<AgentPage>()
  const activePage = session?.activePage?.isLive() ? session.activePage : null
  const annotated: Array<Record<string, unknown>> = rows.map((row) => {
    const page = sessionPageForTabRow(session, row)
    if (!page) return row
    matched.add(page)
    return {
      ...row,
      targetId: page.targetId,
      targetWebContentsId: page.wc.id,
      agentSelected: page === activePage,
      ownership: row.ownership ?? page.kind,
    }
  })

  for (const page of session?.listPages() ?? []) {
    if (matched.has(page)) continue
    annotated.push(tabRowForSessionPage(page, page === activePage))
  }
  return annotated
}

/**
 * The one description of how a session page renders as a tab row. The three
 * view builders below (plain row, opened-page response, full AgentTabSnapshot)
 * differ only in flags and the identity/control envelope — they must not
 * restate these fields or they drift apart.
 */
function sessionPageTabFields(page: AgentPage) {
  return {
    tabId: page.rendererTab?.tabId ?? String(page.wc.id),
    browserTabId: page.rendererTab?.browserTabId ?? String(page.wc.id),
    targetId: page.targetId,
    targetWebContentsId: page.wc.id,
    webContentsId: page.wc.id,
    title: page.title,
    url: page.url,
    ...(page.rendererTab?.favicon ? { favicon: page.rendererTab.favicon } : {}),
    active: false,
    ownership: page.kind,
    groupId: null,
  }
}

export function tabRowForSessionPage(page: AgentPage, agentSelected: boolean): Record<string, unknown> {
  return {
    ...sessionPageTabFields(page),
    current: false,
    agentSelected,
  }
}

/**
 * Tool-response shape for a session page the current call brought into
 * existence (`opened` in browser_navigate/browser_run responses). Mirrors the
 * Agent Tab snapshot fields the Pi tool copy documents.
 */
export function normalizedOpenedPage(page: AgentPage): Record<string, unknown> {
  return {
    ...sessionPageTabFields(page),
    current: true,
    agentSelected: true,
  }
}

/** Full Agent Tab snapshot for a session page — for AgentTabsResponse surfaces. */
export function agentTabSnapshotForPage(page: AgentPage, agentSelected: boolean): AgentTabSnapshot {
  const fields = sessionPageTabFields(page)
  return {
    identity: {
      tabId: fields.tabId,
      browserTabId: fields.browserTabId,
      browserWindowId: null,
      targetId: page.targetId,
      targetWebContentsId: page.wc.id,
    },
    ...fields,
    browserWindowId: null,
    agentSelected,
    control: {
      status: 'ready' as const,
      targetId: page.targetId,
      targetWebContentsId: page.wc.id,
    },
  }
}

type TabReleaseIdentity = { tabId?: string; browserTabId?: string; targetId?: string }

function releaseTargetPages(session: AgentBrowserSession, input: TabReleaseIdentity): AgentPage[] {
  const ids = [input.tabId, input.browserTabId, input.targetId]
    .filter((id): id is string => Boolean(id))
    .map(id => id.replace(/^(?:wc:|tab_)/, ''))
  if (ids.length === 0) return []
  return session.listPages().filter(page => {
    const pageIds = [page.rendererTab?.tabId, page.rendererTab?.browserTabId, String(page.wc.id)]
    return ids.every(id => pageIds.includes(id))
  })
}

/** Session-powered `browser.tabs.*` bridge for browser_run user code. */
export function createSessionAgentTabsBridge(context: RadiusAgentHostBrowserHarnessContext | undefined) {
  return {
    open: async (input: { url?: string; background?: boolean; groupTitle?: string }) => {
      try {
        const page = await browserSessions.for(context).createPage(
          {
            ...(input?.url ? { url: input.url } : {}),
            ...(input?.groupTitle ? { groupTitle: input.groupTitle } : {}),
          },
          context,
        )
        return {
          ok: true as const,
          requestId: 'session-open',
          tab: agentTabSnapshotForPage(page, true),
        }
      } catch (error) {
        return {
          ok: false as const,
          requestId: 'session-open',
          error: error instanceof Error ? error.message : String(error),
        }
      }
    },
    claim: async (input: { tabId?: string; browserTabId?: string; targetId?: string; url?: string }) => {
      const response = await agentTabsController.claim(context, input)
      if (response.ok && response.tab) {
        try {
          const page = await bindClaimedSnapshotToSession(context, response.tab)
          return {
            ...response,
            tab: { ...response.tab, ...agentTabSnapshotForPage(page, true) },
          }
        } catch (error) {
          return {
            ok: false as const,
            requestId: response.requestId,
            error: error instanceof Error ? error.message : String(error),
          }
        }
      }
      return response
    },
    release: async (input: { tabId?: string; browserTabId?: string; targetId?: string; closeOwned?: boolean }) => {
      const session = browserSessions.peek(context)
      const pages = session ? releaseTargetPages(session, input) : []
      const ownerId = agentTabOwnerId(context?.controlLease)
      // Restore presentation while this turn still owns the tab. A new agent
      // can take control immediately after the native release.
      for (const page of pages) {
        if (page.rendererOwnerId !== ownerId) continue
        await page.clearDesktopViewport()
        await page.releaseBackgroundControl()
      }
      const response = await agentTabsController.release(context, input)
      if (response.ok && session) {
        for (const page of pages) {
          hideBrowserHarnessCursorForLease(context?.controlLease)
          page.rendererManaged = false
          await session.releasePage(page, {}, context)
        }
      }
      return response
    },
    list: async () => {
      const response = await agentTabsController.list(context)
      if (!response.ok || !Array.isArray(response.tabs)) return response
      const session = browserSessions.peek(context)
      const activePage = session?.activePage?.isLive() ? session.activePage : null
      const tabs = response.tabs.map((tab) => {
        const page = sessionPageForTabRow(session, normalizeAgentTabSnapshot(tab))
        if (!page) return tab
        return { ...tab, ...agentTabSnapshotForPage(page, page === activePage) }
      })
      return { ...response, tabs }
    },
  }
}
