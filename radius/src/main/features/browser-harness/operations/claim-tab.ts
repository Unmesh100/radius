import type { RadiusAgentHostBrowserHarnessContext } from '@shared/agent-runtime/agent-host-contracts'

import { agentTabsController } from '../agent-tabs/agent-tabs-controller.ts'
import {
  AGENT_TAB_TARGET_POLICY_ERROR,
  isAllowedAgentTabTargetUrl,
} from '../agent-tabs/agent-tab-target-policy.ts'
import {
  browserSessions,
  findLiveWebContentsById,
  isChatSurfaceUrl,
} from '../session/index.ts'

import {
  parseBrowserClaimTabInput,
  parseBrowserHarnessTargetId,
} from './browser-harness-inputs.ts'
import { normalizeBrowserHarnessTab } from './browser-harness-observation.ts'

import { bindClaimedSnapshotToSession } from './session-tabs.ts'
import {
  agentTabsUnavailable,
  normalizeAgentTabSnapshot,
  observe,
} from './shared.ts'
import { statePart } from './browser-harness-utils.ts'

async function claimObservation(
  webContents: Parameters<typeof observe>[0],
  context: RadiusAgentHostBrowserHarnessContext | undefined,
): Promise<Awaited<ReturnType<typeof observe>> | { error: string }> {
  // Claiming establishes target ownership and identity. A slow page snapshot
  // must not turn that successful state transition into an RPC timeout, which
  // also drops the claimed tab's title/favicon metadata from the transcript.
  return statePart('browser_claim_tab observation', observe(webContents, context))
}

/**
 * Backing implementation for the `browser_claim_tab` tool. One claim path:
 * the renderer resolves and commits borrowed ownership in-place, then the
 * session binds the resolved WebContents as the durable active target. Chat
 * surfaces are refused at claim time — the only URL-based target guard left in
 * the harness. Without an active turn, an explicit `targetId` can still bind a
 * live WebContents directly.
 */
export async function claimTab(
  context: RadiusAgentHostBrowserHarnessContext | undefined,
  input: unknown,
): Promise<Record<string, unknown>> {
  const { tabId, browserTabId, targetId, url } = parseBrowserClaimTabInput(input)
  const live = await agentTabsController.claim(context, { tabId, browserTabId, targetId, url })
  if (live.ok && live.tab) {
    // The renderer resolves ids in its own namespaces and will happily commit
    // the chat page itself (a renderer tab handle that collides with the chat
    // tab's native id does exactly that). The chat surface is never a valid
    // browser target: undo the commit and refuse, as the no-turn path does.
    if (isChatSurfaceUrl(live.tab.url)) {
      await agentTabsController.release(context, { tabId: live.tab.tabId }).catch(() => {})
      throw new Error('browser_claim_tab cannot claim the chat page target. Pick a page tab from browser_tabs (or open one with the Radius CLI) and claim that tab\'s targetId.')
    }
    if (!isAllowedAgentTabTargetUrl(live.tab.url)) {
      await agentTabsController.release(context, { tabId: live.tab.tabId }).catch(() => {})
      throw new Error(AGENT_TAB_TARGET_POLICY_ERROR)
    }
    const page = await bindClaimedSnapshotToSession(context, live.tab)
    const target = normalizeBrowserHarnessTab(context, page.wc)
    return {
      ok: true,
      claimed: {
        ...normalizeAgentTabSnapshot(live.tab),
        targetId: page.targetId,
        targetWebContentsId: page.wc.id,
        agentSelected: true,
      },
      target,
      ...(page.restoredDocumentPending
        ? {
            documentReady: false,
            note: 'The tab is claimed but its document is still loading (not ready after 10 s — slow origin or deferred restore). Wait with tab.playwright.waitForLoadState() or re-observe before acting; do not treat the current observation as the page.',
          }
        : {}),
      observation: await claimObservation(page.wc, context),
    }
  }
  if (!live.ok) {
    if (!agentTabsUnavailable(live)) throw new Error(live.error)
  }

  // No active turn: claim by explicit target id against tracked WebContents.
  if (targetId) {
    const webContentsId = parseBrowserHarnessTargetId(targetId)
    if (webContentsId === null) {
      throw new Error('browser_claim_tab targetId must be a target id such as wc:123.')
    }
    const resolved = findLiveWebContentsById(webContentsId)
    if (!resolved) {
      throw new Error('browser_claim_tab could not find a matching targetId.')
    }
    if (isChatSurfaceUrl(resolved.getURL())) {
      throw new Error('browser_claim_tab cannot claim the chat page target.')
    }
    if (!isAllowedAgentTabTargetUrl(resolved.getURL())) {
      throw new Error(AGENT_TAB_TARGET_POLICY_ERROR)
    }
    const page = browserSessions.for(context).bindWebContents(resolved, { context, claimControl: true })
    const target = normalizeBrowserHarnessTab(context, page.wc)
    return {
      ok: true,
      claimed: {
        targetId: target.targetId,
        webContentsId: target.webContentsId,
        browserTabId: target.browserTabId,
        title: target.title,
        url: target.url,
        ...(target.favicon ? { favicon: target.favicon } : {}),
      },
      target,
      observation: await claimObservation(page.wc, context),
    }
  }
  if (!context) {
    throw new Error('browser_claim_tab requires an active browser context.')
  }

  // No active turn and no targetId: fall back to the context's open-tab
  // snapshot. Tab ids in that snapshot are WebContents ids.
  const openTabs = context.openBrowserTabs ?? []
  const requested = openTabs.find((tab) => (
    (tabId && String(tab.tabId) === tabId) ||
    (browserTabId && String(tab.tabId) === browserTabId) ||
    (url && typeof tab.url === 'string' && tab.url === url)
  ))
  if (!requested) {
    throw new Error('browser_claim_tab could not find a matching tab in the current Radius context.')
  }
  if (isChatSurfaceUrl(requested.url)) {
    throw new Error('browser_claim_tab cannot claim the chat page target.')
  }
  if (!isAllowedAgentTabTargetUrl(requested.url)) {
    throw new Error(AGENT_TAB_TARGET_POLICY_ERROR)
  }

  const requestedId = Number(requested.tabId)
  const resolved = Number.isSafeInteger(requestedId) && requestedId > 0
    ? findLiveWebContentsById(requestedId)
    : null
  if (!resolved || isChatSurfaceUrl(resolved.getURL())) {
    throw new Error('browser_claim_tab found the tab context but could not resolve a live target for it. Run browser_tabs to refresh available targets or claim by targetId from a current observation.')
  }
  if (!isAllowedAgentTabTargetUrl(resolved.getURL())) {
    throw new Error(AGENT_TAB_TARGET_POLICY_ERROR)
  }
  const claimContext: RadiusAgentHostBrowserHarnessContext = {
    ...context,
    currentBrowserTab: requested,
    browserUrl: requested.url ?? context.browserUrl,
  }
  const page = browserSessions.for(context).bindWebContents(resolved, { context, claimControl: true })
  const target = normalizeBrowserHarnessTab(claimContext, page.wc)
  return {
    ok: true,
    claimed: {
      tabId: requested.tabId,
      browserTabId: target.browserTabId,
      targetId: target.targetId,
      webContentsId: target.webContentsId,
      title: target.title,
      url: target.url,
      ...(target.favicon ? { favicon: target.favicon } : {}),
    },
    target,
    observation: await claimObservation(page.wc, claimContext),
  }
}
