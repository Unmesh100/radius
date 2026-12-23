import { recordBrowserMetric } from '../telemetry/scope.ts'
import type { WebContents } from 'electron'

import type { RadiusAgentHostBrowserHarnessContext } from '@shared/agent-runtime/agent-host-contracts'
import { agentTabOwnerId } from '@shared/tabs/agent-tabs'

import type { AgentPage, AgentPagePresentation } from './agent-page.ts'
import { isAllowedAgentTabTargetUrl } from '../agent-tabs/agent-tab-target-policy.ts'
import { isChatSurfaceUrl } from './chat-surface-url.ts'
import { browserTabIdentityOf, urlCorroborates } from './page-factory.ts'

export type AgentBrowserSessionDisposeReason =
  | 'conversation-closed'
  | 'conversation-deleted'
  | 'idle'
  | 'quit'

export type CreateOwnedPageOptions = {
  url?: string
  groupTitle?: string
  presentation?: AgentPagePresentation
}

/**
 * Production wiring lives in `session/index.ts`; tests inject fakes. The
 * session itself stays free of Electron value imports so it can be driven
 * behaviorally under `tsx --test`.
 */
// Same budget as the owned-page resolver (page-factory.ts): production traces
// showed a freshly opened native tab materializing its WebContents up to ~3 s
// after the renderer reports it, and the eval's first-call failures all sat
// between the old 1.8 s window and browser_claim_tab succeeding a turn later.
const SEED_RETRY_ATTEMPTS = 12
const SEED_RETRY_DELAY_MS = 150

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Does the context name a real browser tab to seed from — a browser tab id
 * on a non-chat URL — rather than only the chat page hosting the conversation?
 * Gates the seed retry window and the tab-specific failure text; a fullscreen
 * chat whose only "current tab" is itself keeps the CLI-policy guidance.
 */
function contextNamesBrowserTab(context: RadiusAgentHostBrowserHarnessContext | undefined): boolean {
  const browserTabId = contextBrowserTabId(context)
  return browserTabId !== undefined && browserTabId !== null
    && isAllowedAgentTabTargetUrl(context?.currentBrowserTab?.url ?? '')
}

function contextBrowserTabId(context: RadiusAgentHostBrowserHarnessContext | undefined): string | undefined {
  const current = context?.currentBrowserTab
  const twin = current && current.browserTabId === undefined
    ? (context?.visibleBrowserTabs ?? []).find((tab) => tab.tabId === current.tabId)
    : undefined
  // Native snapshots carry only the canonical tabId. Accept the older alias
  // when present, but never use identity.browserTabId (the chat host's tab).
  return current?.browserTabId ?? twin?.browserTabId ?? current?.tabId
}

export const NO_TARGET_SELECTED_ERROR =
  'No browser target is selected. From a full-screen chat, open a background tab with the Radius CLI policy, then call browser_claim_tab with the returned tab_... id before using browser_navigate or browser_run.'

export type AgentBrowserSessionDeps = {
  /**
   * Main-owned page creation (page factory). Receives the triggering call's
   * context so the factory can use the live turn's renderer transport.
   */
  createOwnedPage(
    options: CreateOwnedPageOptions,
    context: RadiusAgentHostBrowserHarnessContext | undefined,
  ): Promise<AgentPage>
  /** Wrap an existing (user) WebContents as a borrowed page. */
  wrapBorrowedPage(wc: WebContents): AgentPage
  /** Live, non-destroyed WebContents lookup by id. */
  findWebContentsById(id: number): WebContents | null
  /**
   * Browser tab id → live WebContents. Seeding resolves only the explicit
   * currentBrowserTab's canonical id (or its legacy browserTabId alias).
   * identity.browserTabId belongs to the chat host and is never a candidate.
   */
  findWebContentsByBrowserTabId(id: number): WebContents | null
  /**
   * All live tracked WebContents. A tab the browser-tab map does not know yet
   * (still registering) can already be found here by its fork identity.
   */
  candidates?(): WebContents[]
  /** Diagnostic snapshot of every lookup for a browserTabId that did not resolve (logged, never parsed). */
  describeLookup?(id: number): Record<string, unknown> | null
  /**
   * Optional: one-line description of the tabs the agent could claim right
   * now, appended to the no-target error so the agent can go straight to
   * `browser_claim_tab` instead of spending a `browser_tabs` round trip.
   */
  describeClaimableTabs?(context: RadiusAgentHostBrowserHarnessContext | undefined): Promise<string | null>
  /**
   * Record the renderer shell behind the current leased call. Disposal runs
   * after the turn's lease is gone, so the wiring needs a shell noted on
   * EVERY session entry point (seed, bind, create) — not just owned-page
   * creation — or claim-only sessions can never release their tab UI.
   */
  noteShell(context: RadiusAgentHostBrowserHarnessContext | undefined): void
  /**
   * Release a renderer-managed page: clear borrowed claimed-tab chrome, or
   * close/hand-over an owned tab. Must tolerate already-destroyed pages and a
   * missing context (session disposal runs after the turn's lease is gone).
   */
  releaseRendererPage(
    page: AgentPage,
    options: { closeOwned: boolean },
    context?: RadiusAgentHostBrowserHarnessContext,
  ): Promise<void>
  /** Before a write-capable operation prepares or drives the tab. */
  claimControl?(page: AgentPage, context: RadiusAgentHostBrowserHarnessContext | undefined): void
  /** True while the page is the natively selected tab of a window. */
  isPresented?(page: AgentPage): boolean
}

type SeedMiss = {
  reason: 'lookup-miss' | 'url-mismatch' | 'chat-surface' | 'unsupported-target' | 'wrong-tab'
  browserTabId?: number
  liveUrl?: string
}

function parseWebContentsId(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? value : null
  }
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!/^\d+$/.test(trimmed)) return null
  const parsed = Number(trimmed)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
}

/**
 * One conversation's browser working set. `activePage` is THE target identity
 * for every browser tool call — there is no per-call resolution, no cache, and
 * renderer-managed pages are released at turn end so their claimed-tab chrome
 * cannot linger. Borrowed user tabs are unbound; owned agent-created tabs are
 * handed to the user without closing, while their live page stays selectable
 * for this session until identity changes or the page is destroyed.
 */
export class AgentBrowserSession {
  readonly key: string
  activePage: AgentPage | null = null
  // Set when the active target dies underneath the session (tab closed,
  // renderer crashed) rather than being deliberately released. While set, a
  // bare ensure (browser_run with no navigation intent) refuses to invent a
  // replacement tab: the old fallback silently adopted the newtab page — a
  // chat-shaped surface that assertions then graded against. Cleared by any
  // explicit target acquisition (claim, open, navigate, create).
  lostActivePage: { targetId: string; url: string; title: string } | null = null
  readonly pages = new Map<number, AgentPage>()
  // Domains whose saved skill has already been surfaced to the agent in this
  // session, so mid-run navigation disclosures fire once per domain.
  readonly disclosedSkillDomains = new Set<string>()
  // Set once the captcha-solver skill body has been attached to a tool result
  // in this session; later challenges get a one-line reminder instead.
  captchaSkillInjected = false
  lastUsedAt: number

  private readonly deps: AgentBrowserSessionDeps
  private disposed = false
  /** Advances at each turn-end cleanup; pages record the turn that last took control. */
  private controlTurn = 0

  constructor(key: string, deps: AgentBrowserSessionDeps) {
    this.key = key
    this.deps = deps
    this.lastUsedAt = Date.now()
  }

  isDisposed(): boolean {
    return this.disposed
  }

  touch(): void {
    this.lastUsedAt = Date.now()
  }

  /**
   * Resolve-or-seed the active page:
   * 1. A live `activePage` wins — identity is durable.
   * 2. Side chat: the context's hosting tab is a real, non-chat page — bind it
   *    as `borrowed`.
   * 3. Full-screen chat (hosting tab is the chat surface) or no usable host:
   *    fail closed until the caller explicitly opens and claims a tab.
   */
  async ensureActivePage(
    context: RadiusAgentHostBrowserHarnessContext | undefined,
    options: CreateOwnedPageOptions & { readOnly?: boolean } = {},
  ): Promise<AgentPage> {
    const { page } = await this.ensureActivePageWithInfo(context, {
      ...options,
      allowCreate: false,
    })
    return page
  }

  async ensureActivePageWithInfo(
    context: RadiusAgentHostBrowserHarnessContext | undefined,
    options: CreateOwnedPageOptions & {
      allowCreate?: boolean
      allowCreateOnLostTarget?: boolean
      readOnly?: boolean
    } = {},
  ): Promise<{ page: AgentPage; created: boolean }> {
    recordBrowserMetric('target_attempts')
    try {
      const result = await this.resolveActivePageWithInfo(context, options)
      recordBrowserMetric('target_selected')
      return result
    } catch (error) {
      recordBrowserMetric('target_refused')
      throw error
    }
  }

  private async resolveActivePageWithInfo(
    context: RadiusAgentHostBrowserHarnessContext | undefined,
    options: CreateOwnedPageOptions & {
      allowCreate?: boolean
      allowCreateOnLostTarget?: boolean
      readOnly?: boolean
    } = {},
  ): Promise<{ page: AgentPage; created: boolean }> {
    const { allowCreate = !options.readOnly, allowCreateOnLostTarget, readOnly, ...createOptions } = options
    if (this.disposed) {
      throw new Error('Browser session has been disposed; start a new conversation turn to browse.')
    }
    this.touch()
    this.deps.noteShell(context)
    if (this.activePage?.isLive()) {
      const page = this.activePage
      if (!readOnly) await this.prepareActivePage(page, context)
      return { page, created: false }
    }
    if (this.activePage) {
      // The target died underneath the session (closed tab / crashed renderer),
      // as opposed to a deliberate release which nulls activePage first.
      this.lostActivePage = {
        targetId: this.activePage.targetId,
        url: this.activePage.url,
        title: this.activePage.title,
      }
    }
    this.activePage = null

    // A dead explicit claim must not fall back to the still-live initial
    // context tab. That context is a seed for a fresh session, not permission
    // to retarget a conversation after its chosen page disappears.
    if (this.lostActivePage && !allowCreateOnLostTarget) {
      const lost = this.lostActivePage
      throw new Error(
        `The browser target this session was driving (${lost.targetId}${lost.url ? `, ${lost.url}` : ''}) is gone — the tab was closed or its renderer crashed. No replacement tab was created. Re-acquire a target explicitly: use the Radius CLI tab-opening policy for a new tab, then browser_claim_tab, or claim an existing user tab.`,
      )
    }

    let seeded = this.seedFromContext(context)
    let seedRetries = 0
    let firstMiss: { miss: SeedMiss | null; probe: Record<string, unknown> | null } | null = null
    const seedStartedAt = Date.now()
    // The context names a browser tab (not merely the chat page hosting the
    // conversation) when it carries a browser tab id for a non-chat URL.
    const namesBrowserTab = contextNamesBrowserTab(context)
    if (!seeded && !allowCreate && namesBrowserTab) {
      // A tab the renderer already reports (fresh `radius tab open`, a tab
      // still attaching) lags the fork/WebContents lookups while it
      // materializes. When we would otherwise refuse, give the lookup the same
      // window the owned-page resolver has instead of failing the agent's
      // first call and forcing a browser_claim_tab turn.
      firstMiss = { miss: this.lastSeedMiss, probe: this.probeLookup(this.lastSeedMiss) }
      for (let attempt = 0; attempt < SEED_RETRY_ATTEMPTS && !seeded; attempt += 1) {
        await sleep(SEED_RETRY_DELAY_MS)
        if (this.disposed) break
        seedRetries += 1
        seeded = this.seedFromContext(context)
      }
    }
    if (seeded) {
      if (seedRetries > 0) {
        console.info('[browser-harness:session] seeded after retry', JSON.stringify({
          retries: seedRetries,
          elapsedMs: Date.now() - seedStartedAt,
          firstMiss,
        }))
      }
      this.lostActivePage = null
      if (!readOnly) await this.prepareActivePage(seeded, context)
      return { page: seeded, created: false }
    }

    if (!allowCreate) {
      // Failure-path diagnostic: which tab ids (and namespaces) the context
      // offered, so a "no target" report can be traced to a missing or
      // mismatched id instead of guessed at from the transcript.
      const current = context?.currentBrowserTab
      const miss = this.lastSeedMiss
      console.info('[browser-harness:session] no target to seed', JSON.stringify({
        identityBrowserTabId: context?.identity?.browserTabId ?? null,
        currentTabId: current?.tabId ?? null,
        currentBrowserTabId: current?.browserTabId ?? null,
        currentUrl: current?.url ?? null,
        visibleBrowserTabs: (context?.visibleBrowserTabs ?? []).map((tab) => `${tab.tabId}/${tab.browserTabId ?? '-'}`),
        surfaceMode: context?.surfaceMode ?? null,
        seedMiss: miss,
        seedRetries,
        elapsedMs: Date.now() - seedStartedAt,
        firstMiss,
        finalProbe: this.probeLookup(miss),
      }))
      // The context names a tab: say what is actually wrong with it instead
      // of the full-screen-chat instructions, which never apply here. With no
      // recorded miss (the id did not parse, or the lookups threw) the tab is
      // reported as unresolved rather than absent.
      if (miss || namesBrowserTab) {
        const named = miss?.browserTabId ?? current?.browserTabId ?? '?'
        const detail = miss?.reason === 'url-mismatch'
          ? `The current browser tab (browserTabId ${named}) is on ${miss.liveUrl || 'an unknown URL'} while the chat context describes ${current?.url ?? 'another URL'}, so it was not bound automatically.`
          : miss?.reason === 'chat-surface'
            ? `The current browser tab (browserTabId ${named}) is the chat page, which cannot be driven.`
            : miss?.reason === 'unsupported-target'
              ? `The current browser tab (browserTabId ${named}${miss.liveUrl ? `, ${miss.liveUrl}` : ''}) is not an http(s) page the browser harness can drive.`
            : `The current browser tab (browserTabId ${named}${current?.url ? `, ${current.url}` : ''}) is still materializing in the main process after ${SEED_RETRY_ATTEMPTS * SEED_RETRY_DELAY_MS} ms.`
        throw new Error(`${detail} Retry in a moment, or call browser_claim_tab with browserTabId ${named} to bind it explicitly.${await this.claimableTabsHint(context)}`)
      }
      throw new Error(`${NO_TARGET_SELECTED_ERROR}${await this.claimableTabsHint(context)}`)
    }

    const created = await this.deps.createOwnedPage(createOptions, context)
    if (this.disposed) {
      await this.discardPageAfterDisposal(created, context)
      throw new Error('Browser session was disposed while creating its page; start a new conversation turn to browse.')
    }
    this.lostActivePage = null
    this.adoptPage(created)
    this.bind(created)
    return { page: created, created: true }
  }

  /** Create an agent-owned page and make it the active target. */
  async createPage(
    options: CreateOwnedPageOptions = {},
    context?: RadiusAgentHostBrowserHarnessContext,
  ): Promise<AgentPage> {
    if (this.disposed) {
      throw new Error('Browser session has been disposed; start a new conversation turn to browse.')
    }
    this.touch()
    this.deps.noteShell(context)
    const page = await this.deps.createOwnedPage(options, context)
    if (this.disposed) {
      await this.discardPageAfterDisposal(page, context)
      throw new Error('Browser session was disposed while creating its page; start a new conversation turn to browse.')
    }
    this.lostActivePage = null
    this.adoptPage(page)
    this.bind(page)
    return page
  }

  /** Wrap an existing user tab as a borrowed page and make it the active target. */
  bindWebContents(
    wc: WebContents,
    options: { rendererManaged?: boolean; claimControl?: boolean; context?: RadiusAgentHostBrowserHarnessContext } = {},
  ): AgentPage {
    this.touch()
    this.deps.noteShell(options.context)
    const existing = this.pages.get(wc.id)
    if (existing?.isLive()) {
      if (options.claimControl) this.deps.claimControl?.(existing, options.context)
      if (options.rendererManaged) {
        existing.rendererManaged = true
        existing.rendererOwnerId = agentTabOwnerId(options.context?.controlLease)
      }
      this.lostActivePage = null
      this.bind(existing)
      return existing
    }
    const page = this.deps.wrapBorrowedPage(wc)
    if (options.claimControl) this.deps.claimControl?.(page, options.context)
    if (options.rendererManaged) page.rendererManaged = true
    if (options.rendererManaged) page.rendererOwnerId = agentTabOwnerId(options.context?.controlLease)
    this.lostActivePage = null
    this.adoptPage(page)
    this.bind(page)
    return page
  }

  /**
   * Claim-only binding for lazily restored tabs. Prepare the page before it is
   * adopted into the session so a failed/slow restore cannot leave a phantom
   * active target behind. The renderer claim is rolled back by the caller.
   */
  async bindWebContentsForControl(
    wc: WebContents,
    options: {
      rendererManaged?: boolean
      context?: RadiusAgentHostBrowserHarnessContext
      expectedUrl?: string
      emulateBackground?: boolean
    } = {},
  ): Promise<AgentPage> {
    recordBrowserMetric('target_attempts')
    try {
      const page = await this.prepareWebContentsForControl(wc, options)
      recordBrowserMetric('target_selected')
      return page
    } catch (error) {
      recordBrowserMetric('target_refused')
      throw error
    }
  }

  private async prepareWebContentsForControl(
    wc: WebContents,
    options: {
      rendererManaged?: boolean
      context?: RadiusAgentHostBrowserHarnessContext
      expectedUrl?: string
      emulateBackground?: boolean
    } = {},
  ): Promise<AgentPage> {
    if (this.disposed) {
      throw new Error('Browser session has been disposed; start a new conversation turn to browse.')
    }
    this.touch()
    this.deps.noteShell(options.context)
    const existing = this.pages.get(wc.id)
    if (existing?.isLive()) {
      await existing.prepareForControl({
        expectedUrl: options.expectedUrl,
        emulateBackground: options.emulateBackground,
      })
      if (this.disposed) {
        throw new Error('Browser session was disposed while preparing the claim target.')
      }
      if (options.rendererManaged) existing.rendererManaged = true
      this.lostActivePage = null
      this.bind(existing)
      return existing
    }

    const page = this.deps.wrapBorrowedPage(wc)
    if (options.rendererManaged) page.rendererManaged = true
    try {
      await page.prepareForControl({
        expectedUrl: options.expectedUrl,
        emulateBackground: options.emulateBackground,
      })
    } catch (error) {
      await page.detachCdp().catch(() => undefined)
      throw error
    }
    if (this.disposed) {
      await page.detachCdp().catch(() => undefined)
      throw new Error('Browser session was disposed while preparing the claim target.')
    }
    this.lostActivePage = null
    this.adoptPage(page)
    this.bind(page)
    return page
  }

  bind(page: AgentPage): void {
    this.activePage = page
    page.controlTurn = this.controlTurn
  }

  listPages(): AgentPage[] {
    return [...this.pages.values()].filter((page) => page.isLive())
  }

  findPageByWebContentsId(id: number): AgentPage | null {
    const page = this.pages.get(id)
    return page?.isLive() ? page : null
  }

  /**
   * Release one page from the session. Renderer-managed pages get their tab
   * UI released (claimed chrome clear / close-owned); the page is unbound
   * either way. A released active page leaves `activePage` null so the next
   * tool call re-seeds.
   */
  async releasePage(
    page: AgentPage,
    options: { closeOwned?: boolean } = {},
    context?: RadiusAgentHostBrowserHarnessContext,
  ): Promise<void> {
    this.pages.delete(page.wc.id)
    if (this.activePage === page) this.activePage = null
    // The user gets their real layout back the moment the agent lets go.
    await page.clearDesktopViewport()
    await page.releaseBackgroundControl()
    if (page.rendererManaged) {
      await this.deps.releaseRendererPage(page, {
        closeOwned: options.closeOwned === true && page.kind === 'owned',
      }, context)
    }
  }

  async releaseAgentControlledTabsAtTurnEnd(context?: RadiusAgentHostBrowserHarnessContext): Promise<number> {
    // The turn service does not await this cleanup, so the next turn can
    // resume a page while it waits on renderer replies. Only release pages no
    // later turn has taken.
    const endingTurn = this.controlTurn++
    const idle = (page: AgentPage) => page.controlTurn <= endingTurn && page.isLive()
    const live = this.listPages()
    const pages = live.filter((page) => page.rendererManaged)
    try {
      for (const page of pages) {
        if (!idle(page)) continue
        if (page.kind === 'borrowed') {
          await this.releasePage(page, { closeOwned: false }, context)
          continue
        }
        await page.releaseBackgroundControl()
        if (!idle(page)) continue
        await this.deps.releaseRendererPage(page, { closeOwned: false }, context)
        if (idle(page)) page.rendererManaged = false
      }
    } finally {
      // Context-seeded borrowed pages and owned pages retained from an earlier
      // turn hold a rendering handle without renderer-owned tab UI. The next
      // turn's resolve reacquires it.
      for (const page of live) {
        if (idle(page)) await page.releaseBackgroundControl()
      }
    }
    return pages.length
  }

  /**
   * Dispose the whole session.
   * - `conversation-deleted`: owned pages close (their conversation is gone).
   * - `conversation-closed` / `idle`: owned projected tabs are HANDED TO THE
   *   USER (ownership released, tab survives) — a tab the user may be reading
   *   must not vanish because a conversation went quiet.
   * - `quit`: detach CDP only; Electron tears the rest down.
   */
  async dispose(reason: AgentBrowserSessionDisposeReason): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    const pages = [...this.pages.values()]
    this.pages.clear()
    this.activePage = null

    for (const page of pages) {
      if (reason === 'quit') {
        await page.detachCdp()
        continue
      }
      await page.clearDesktopViewport()
      await page.releaseBackgroundControl()
      if (page.rendererManaged) {
        await this.deps
          .releaseRendererPage(page, {
            closeOwned: reason === 'conversation-deleted' && page.kind === 'owned',
          })
          .catch(() => undefined)
      }
      // The WebContents' CDP session is shared. Disposing this conversation
      // must not detach another conversation's reads or actions.
    }
  }

  /**
   * Borrowed pages are the user's own visible tabs, usually beside a docked
   * chat that leaves them phone-width. Give them a desktop layout while the
   * agent drives. Owned pages run under background emulation.
   */
  private async prepareActivePage(
    page: AgentPage,
    context: RadiusAgentHostBrowserHarnessContext | undefined,
  ): Promise<void> {
    this.deps.claimControl?.(page, context)
    page.controlTurn = this.controlTurn
    await page.acquireBackgroundControl()
    if (page.kind === 'owned') {
      await this.restoreOwnedBackgroundEmulation(page)
      return
    }
    await page.ensureDesktopViewport().catch(() => undefined)
  }

  /**
   * Turn end clears an owned page's emulation, so a later turn would drive a
   * background tab without focus. Reapply it unless the user is looking at the
   * tab. A tab the user has laid out keeps its real viewport.
   */
  private async restoreOwnedBackgroundEmulation(page: AgentPage): Promise<void> {
    if (this.deps.isPresented?.(page)) {
      page.userPresented = true
      return
    }
    if (!page.userPresented && !page.hasBackgroundEmulation()) await page.applyBackgroundEmulation()
    else await page.applyBackgroundInputEmulation()
  }

  private adoptPage(page: AgentPage): void {
    this.pages.set(page.wc.id, page)
    page.onDestroyed(() => {
      this.pages.delete(page.wc.id)
      if (this.activePage === page) {
        // Destroyed while still the active target: the tab died underneath the
        // session (user closed it, renderer crashed). Deliberate releases unbind
        // before any destruction, so they never take this branch.
        this.lostActivePage = { targetId: page.targetId, url: page.url, title: page.title }
        this.activePage = null
      }
    })
  }

  /**
   * A page that finished creating after dispose() already ran would leak: the
   * dispose pass cleared `pages` before this page existed. Close it instead
   * of adopting it into a dead session.
   */
  private async discardPageAfterDisposal(
    page: AgentPage,
    context: RadiusAgentHostBrowserHarnessContext | undefined,
  ): Promise<void> {
    if (page.rendererManaged) {
      await this.deps
        .releaseRendererPage(page, { closeOwned: true }, context)
        .catch(() => undefined)
    }
    await page.detachCdp()
  }

  private async claimableTabsHint(context: RadiusAgentHostBrowserHarnessContext | undefined): Promise<string> {
    if (!this.deps.describeClaimableTabs) return ''
    try {
      const described = await this.deps.describeClaimableTabs(context)
      return described ? ` ${described}` : ''
    } catch {
      return ''
    }
  }

  /** Why the last seedFromContext() returned null, for the failure path's message and log. */
  private lastSeedMiss: SeedMiss | null = null

  private probeLookup(miss: SeedMiss | null): Record<string, unknown> | null {
    if (!miss || miss.browserTabId === undefined || !this.deps.describeLookup) return null
    try {
      return this.deps.describeLookup(miss.browserTabId)
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) }
    }
  }

  private seedFromContext(context: RadiusAgentHostBrowserHarnessContext | undefined): AgentPage | null {
    this.lastSeedMiss = null
    const current = context?.currentBrowserTab
    if (!current || isChatSurfaceUrl(current.url) || !isAllowedAgentTabTargetUrl(current.url)) return null
    // The card URL the context carries can lag the tab (redirect, uncommitted
    // start page); `browserUrl` follows the live tab. Either corroborates.
    const expectedUrls = [current?.url, context?.browserUrl]
      .map((url) => url?.trim() ?? '')
      .filter((url, index, all) => url && all.indexOf(url) === index)
    const nativeBrowserTabId = contextBrowserTabId(context)
    const byBrowserTab = (id: number) => this.deps.findWebContentsByBrowserTabId(id)
    // A tab the fork's browser-tab map has not registered yet can already be
    // tracked by the session layer; its fork identity names it just as
    // authoritatively (this is how the owned-page resolver finds new tabs).
    const byIdentity = (id: number): WebContents | null => {
      for (const candidate of this.deps.candidates?.() ?? []) {
        try {
          if (candidate.isDestroyed()) continue
        } catch {
          continue
        }
        if (browserTabIdentityOf(candidate) === id) return candidate
      }
      return null
    }
    // Resolve the selected page through the authoritative browser-tab registry
    // or fork identity. Never fall back to a bare WebContents id or chat host.
    const candidates: Array<{ id: number | null; lookups: Array<(id: number) => WebContents | null> }> = [
      { id: parseWebContentsId(nativeBrowserTabId), lookups: [byBrowserTab, byIdentity] },
    ]
    for (const { id, lookups } of candidates) {
      if (id === null) continue
      let miss: SeedMiss = { reason: 'lookup-miss', browserTabId: id }
      for (const lookup of lookups) {
        const wc = lookup(id)
        if (!wc) { recordBrowserMetric('native_target_lookup_miss'); continue }
        const liveUrl = safeUrl(wc)
        if (isChatSurfaceUrl(liveUrl)) {
          recordBrowserMetric('native_target_refused')
          miss = { reason: 'chat-surface', browserTabId: id, liveUrl }
          continue
        }
        if (!isAllowedAgentTabTargetUrl(liveUrl)) {
          recordBrowserMetric('native_target_refused')
          miss = { reason: 'unsupported-target', browserTabId: id, liveUrl }
          continue
        }
        // A lookup can go stale and point at a different page than the
        // context describes. Seeding is the one place identity is inferred
        // from the context rather than bound by an explicit claim, so the
        // live page must corroborate it. The WebContents' own fork identity is
        // authoritative when present; otherwise the URL is the guard — with
        // room for what a freshly opened tab legitimately looks like: still on
        // its initial empty document, or already redirected within the same
        // site (craigslist.org → sfbay.craigslist.org, ups.com → /us/en/home).
        // Anything on another site falls through to an owned page instead of
        // durably binding the wrong tab.
        const identity = browserTabIdentityOf(wc)
        if (identity !== null && identity !== id) {
          recordBrowserMetric('native_target_refused')
          miss = { reason: 'wrong-tab', browserTabId: id, liveUrl }
          continue
        }
        if (identity !== id && expectedUrls.length > 0 && !expectedUrls.some((expected) => urlCorroborates(liveUrl, expected))) {
          recordBrowserMetric('native_target_refused')
          miss = { reason: 'url-mismatch', browserTabId: id, liveUrl }
          continue
        }
        recordBrowserMetric('native_target_selected')
        const page = this.bindWebContents(wc, { context })
        page.rendererTab ??= { tabId: String(id), browserTabId: String(id) }
        return page
      }
      this.lastSeedMiss = miss
    }
    return null
  }
}

function safeUrl(wc: WebContents): string {
  try {
    return wc.getURL()
  } catch {
    return ''
  }
}
