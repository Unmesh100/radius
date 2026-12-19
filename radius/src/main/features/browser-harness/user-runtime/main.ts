import { recordBrowserCellDeadline, recordBrowserCellFailure, recordBrowserLateCompletion, recordBrowserMetric } from '../telemetry/scope.ts'
import type { WebContents } from 'electron'
import { Script } from 'node:vm'

import type { RadiusAgentHostBrowserHarnessContext } from '@shared/agent-runtime/agent-host-contracts'

import {
  BrowserOperationCanceledError,
  runWithBrowserOperation,
} from '../page-session/operation-scope.ts'
import { browserNetworkBufferEnabled, getBrowserPageSession } from '../page-session/index.ts'
import { withTimeout } from '../operations/browser-harness-utils.ts'
import { ExtendableCellDeadline, settleWithin } from './cell-deadline.ts'
import { captureFailureSnapshot, type FailureSnapshotReason } from './failure-snapshot.ts'
import { createCellGuard, guardTabLifecycleMethods, type CellGuard } from './cell-guard.ts'
import { inspectRouteBudget } from './inspect-routes-budget.ts'
import { afterActionEnabled, collectAfterActionObservation, shouldObserveAfterAction, type AfterActionObservation } from './after-action.ts'
import { createConstraintStore } from './constraint-store.ts'
import {
  applyCheckpointToReleaseGuard,
  installReleaseGate,
  resetReleaseGuard,
  type ReleaseGuardState,
  evaluateFinalCheck,
  type FinalCheckNotice,
} from './release-gate.ts'
import { normalizeBrowserRunErrorMessage } from './run-error-message.ts'
import { createOperationReview } from './operation-review.ts'
import { describePartialCell } from './partial-cell.ts'
import { describePendingAtDeadline } from './deadline-pending.ts'

import {
  reviewContextForEntry,
  type BrowserRunActionTraceEntry,
  type BrowserRunActionTraceMode,
  type BrowserRunActionTraceRecorder,
  type BrowserRunReviewRecorder,
} from './action-trace.ts'
import { browserRunTabCapabilities } from './capabilities.ts'
import { describeNewPageData, type PageDataNotice } from './page-data-notice.ts'
import { takeAgentKeyNotes } from '../page-session/agent-keypress.ts'
import {
  BROWSER_RUN_NAVIGATE_TIMEOUT_MS,
  BROWSER_RUN_VISIBLE_DOM_LIMIT,
  BROWSER_RUN_WAIT_TIMEOUT_MS,
} from './constants.ts'
import { createAutofillFacades } from './facades/autofill.ts'
import { createDialogsFacade } from './facades/dialogs.ts'
import { createBrowserMetaFacade, type AgentTabsBridge } from './facades/browser.ts'
import { createCaptchaFacade } from './facades/captcha.ts'
import { createBrowserRunClipboardFacade } from './facades/clipboard.ts'
import { createAxFacade } from './facades/ax.ts'
import { createCuaFacade } from './facades/cua.ts'
import { publishBrowserCursorActivity } from '../cursor/activity-scope.ts'
import { createDomCuaFacade } from './facades/dom-cua.ts'
import { createBrowserRunPageFetch } from './facades/fetch.ts'
import { createBrowserRunHistoryFacade } from './facades/history.ts'
import { createNetworkFacade } from './facades/network.ts'
import { createPageFacade } from './facades/page.ts'
import { createPdfFacade } from './facades/pdf.ts'
import { createPlaywrightFacade } from './facades/playwright.ts'
import { createBrowserRunQueryFacade } from './facades/query.ts'
import { createRadiuswrightFacade } from './facades/radiuswright.ts'
import { createBrowserRunStorageFacade } from './facades/storage.ts'
import {
  createVerifyFacade,
  type BrowserRunVerificationEntry,
  type BrowserRunVerificationRecorder,
  type ConstraintStore,
} from './facades/verify.ts'
import {
  clampTimeout,
  parseBrowserRunNavigateInput,
} from './inputs.ts'
import {
  discoverBrowserRunInspectRouteUrls,
  inspectBrowserRunPage,
  normalizeBrowserRunInspectRoutesOptions,
  resolveBrowserRunInspectRouteUrls,
} from './inspection.ts'
import type { BrowserRunCursorMove } from './native-input.ts'
import { createBrowserRunConsole } from './sandbox/console.ts'
import { serializeBrowserRunResult } from './sandbox/result.ts'
import { ensureBrowserRunCommandAllowed } from './security/command-guard.ts'
import {
  browserRunSessionKey,
  createBrowserRunTimers,
  getBrowserRunSession,
} from './sandbox/session.ts'
import { createBrowserRunWebPrimitives } from './sandbox/web-primitives.ts'

export type BrowserRunRuntimeOptions = {
  code: string
  timeoutMs: number
  wc: WebContents
  /**
   * Session-page navigation (AgentPage.goto): superseded-abort tolerant,
   * genuine load failures thrown. When provided, `tab.navigate` routes
   * through it so user-code navigation shares the harness error contract.
   */
  gotoUrl?: (url: string, timeoutMs: number, label: string, waitUntil: 'commit' | 'domcontentloaded' | 'load') => Promise<void>
  context: RadiusAgentHostBrowserHarnessContext | undefined
  helpers: Record<string, unknown>
  getDomSummary: () => Promise<unknown>
  getVisibleDom: (maxChars: number) => Promise<Record<string, unknown>>
  getObservation: () => Promise<Record<string, unknown>>
  captureScreenshot: (input: unknown, label: string) => Promise<Record<string, unknown>>
  captureTargetDelta: (action: () => unknown | Promise<unknown>) => Promise<Record<string, unknown>>
  agentTabs?: AgentTabsBridge
  cursor?: {
    move: BrowserRunCursorMove
  }
  actionTraceMode?: BrowserRunActionTraceMode
  // `full` trace mode: directory for failure snapshots (MHTML + page state
  // sidecars written when a cell fails). Absent in every other mode.
  failureSnapshotDir?: string
}

// Timeout semantics for a cell: deadline (extendable for checkpoint work, hard
// capped) → natural settle grace → abort cooperative waiters → abort grace →
// epoch fence for whatever still refuses to die.
const CELL_DEADLINE_MAX_EXTENSION_MS = 20_000
const CELL_TIMEOUT_NATURAL_GRACE_MS = 1_500
const CELL_TIMEOUT_ABORT_GRACE_MS = 1_000

type BrowserRuntimeApiOptions = BrowserRunRuntimeOptions & {
  recordAction?: BrowserRunActionTraceRecorder
  recordReview?: BrowserRunReviewRecorder
  recordCheckpoint?: BrowserRunVerificationRecorder
  releaseGuard?: ReleaseGuardState
  // Fired when the gate defers a release. User code routinely discards the
  // release call's return value, so the runtime surfaces the deferral at the
  // top of the browser_run result — the model must see the gate to act on it.
  onReleaseDeferred?: (reason: string) => void
  constraintStore?: ConstraintStore
  cellGuard?: CellGuard
  /** Fresh page facts for the release gate's page-state veto (see release-gate.ts). */
  observePage?: () => Promise<Record<string, unknown> | undefined>
}

/**
 * Builds the `tab.*`, `browser.*`, `agent.*`, `page.*`, `cdp.*` API surface
 * exposed to user code inside the vm context. Composition is the only
 * pattern here: every distinct concern lives in its own facade module.
 */
function createBrowserRuntimeApi(
  options: BrowserRuntimeApiOptions,
  sleepFn: (delayMs?: number) => Promise<void>,
): Record<string, unknown> {
  const { wc, context, helpers } = options
  const publicContext = context
    ? structuredClone({
        identity: context.identity,
        currentBrowserTab: context.currentBrowserTab,
        visibleBrowserTabs: context.visibleBrowserTabs,
        browserViewContext: context.browserViewContext,
        openBrowserTabs: context.openBrowserTabs,
        browserUrl: context.browserUrl,
      })
    : undefined
  const cdp = {
    send: async (method: string, params?: Record<string, unknown>) => {
      if (typeof method !== 'string' || !method.includes('.')) {
        throw new Error('cdp.send requires a CDP method name such as Runtime.evaluate.')
      }
      return getBrowserPageSession(wc).send(method, params ?? {}, undefined, 'cdp.send')
    },
  }
  const playwright = createPlaywrightFacade({
    wc,
    cursor: options.cursor,
    getVisibleDom: options.getVisibleDom,
    recordAction: options.recordAction,
    recordReview: options.recordReview,
    cellGuard: options.cellGuard,
  })
  const radiuswright = createRadiuswrightFacade({
    wc,
    cursor: options.cursor,
    getObservation: options.getObservation,
    getVisibleDom: options.getVisibleDom,
    captureTargetDelta: options.captureTargetDelta,
    recordAction: options.recordAction,
    recordReview: options.recordReview,
  })
  const cua = createCuaFacade({ wc, cursor: options.cursor, recordAction: options.recordAction })
  const ax = createAxFacade({ wc, cursor: options.cursor, recordAction: options.recordAction, recordReview: options.recordReview })
  const dom_cua = createDomCuaFacade({
    wc,
    cursor: options.cursor,
    getVisibleDom: options.getVisibleDom,
    recordAction: options.recordAction,
  })
  const autofillFacades = createAutofillFacades({
    wc,
    cursor: options.cursor,
  })
  const clipboardFacade = createBrowserRunClipboardFacade()
  const browserFetch = createBrowserRunPageFetch({
    wc,
    recordAction: options.recordAction,
  })
  const query = createBrowserRunQueryFacade({
    wc,
    recordAction: options.recordAction,
  })
  const network = createNetworkFacade({
    wc,
    recordAction: options.recordAction,
  })
  const storage = createBrowserRunStorageFacade({ wc })
  const captcha = createCaptchaFacade({
    wc,
    cursor: options.cursor,
    getObservation: options.getObservation,
    captureScreenshot: options.captureScreenshot,
    recordAction: options.recordAction,
    signal: options.cellGuard?.signal,
  })
  const verify = options.recordCheckpoint
    ? createVerifyFacade({
        wc,
        captureScreenshot: options.captureScreenshot,
        compactObserve: () => getBrowserPageSession(wc).compactObserve(),
        recordCheckpoint: options.recordCheckpoint,
        constraintStore: options.constraintStore,
        signal: options.cellGuard?.signal,
        extendDeadline: options.cellGuard?.extendDeadline,
      })
    : undefined
  const tabCapabilities = browserRunTabCapabilities(browserNetworkBufferEnabled())
  const waitForLoad = playwright.waitForLoadState as (state?: 'load' | 'domcontentloaded', options?: { timeoutMs?: number }) => Promise<void>
  // Navigation resolves once the new document is usable (`domcontentloaded`),
  // not at the load event: heavy pages keep loading ads long after they are
  // readable, and a timeout there used to misreport a landed navigation.
  const loadUrlForRuntime = async (
    url: string,
    label: string,
    timeoutMs = BROWSER_RUN_NAVIGATE_TIMEOUT_MS,
    waitUntil: 'commit' | 'load' | 'domcontentloaded' = 'domcontentloaded',
  ) => {
    const parsed = parseBrowserRunNavigateInput({ url, timeoutMs })
    await ensureBrowserRunCommandAllowed({ kind: 'targetUrl', action: label, url: parsed.url })
    if (options.gotoUrl) {
      await options.gotoUrl(parsed.url, parsed.timeoutMs, label, waitUntil)
    } else {
      await withTimeout(wc.loadURL(parsed.url), parsed.timeoutMs, label)
      if (waitUntil !== 'commit') await waitForLoad(waitUntil, { timeoutMs: parsed.timeoutMs }).catch(() => undefined)
    }
    await options.recordAction?.({
      action: 'NAVIGATE',
      source: label,
      ok: true,
      target: parsed.url,
    })
    return { ok: true, id: wc.id, url: wc.getURL(), title: wc.getTitle() }
  }
  const legacyPage = createPageFacade({
    wc,
    playwrightFacade: playwright,
    getDomSummary: options.getDomSummary,
  })
  const runTabScreenshot = async (screenshotOptions: unknown, source: string) => {
    const startedAtMs = Date.now()
    try {
      const shot = await options.captureScreenshot(screenshotOptions, source)
      const savedFile = shot?.savedFile && typeof shot.savedFile === 'object'
        ? structuredClone(shot.savedFile) as Record<string, unknown>
        : undefined
      const screenshotMeta = shot?.screenshot && typeof shot.screenshot === 'object'
        ? structuredClone(shot.screenshot) as Record<string, unknown>
        : undefined
      if (!options.cellGuard || options.cellGuard.isCurrent()) {
        await options.recordAction?.({
          action: 'SCREENSHOT',
          source,
          ok: true,
          startedAtMs,
          ...(savedFile && typeof savedFile.relativePath === 'string' ? { target: savedFile.relativePath } : {}),
          ...(savedFile ? { savedFile } : {}),
          ...(screenshotMeta ? { screenshot: screenshotMeta } : {}),
        })
      }
      return shot
    } catch (error) {
      const targetPath = screenshotOptions && typeof screenshotOptions === 'object'
        ? (screenshotOptions as Record<string, unknown>).path ?? (screenshotOptions as Record<string, unknown>).savePath
        : undefined
      if (!options.cellGuard || options.cellGuard.isCurrent()) {
        await options.recordAction?.({
          action: 'SCREENSHOT',
          source,
          ok: false,
          startedAtMs,
          ...(typeof targetPath === 'string' && targetPath.trim() ? { target: targetPath.trim() } : {}),
          error: error instanceof Error ? error.message : String(error),
        })
      }
      throw error
    }
  }
  const currentTab: Record<string, unknown> = {
    id: wc.id,
    webContentsId: wc.id,
    targetId: `wc:${wc.id}`,
    browserTabId: context?.currentBrowserTab?.tabId ?? context?.identity?.browserTabId ?? null,
    // Async so the surface is uniform with the rest of tab.* (goto/observe/
    // screenshot/cua/…). They return strings, so `await tab.url()` already
    // worked, but the sync form meant `tab.title().catch(...)` / `.then(...)`
    // threw "is not a function". getURL() stays sync as the explicit escape hatch.
    url: async () => wc.getURL(),
    getURL: () => wc.getURL(),
    title: async () => wc.getTitle(),
    // Page-observed state (URL params, applied filters, result count): the
    // same reading the result's `observed` block carries, on demand.
    pageFacts: async () => getBrowserPageSession(wc).pageFacts(),
    goto: async (url: string, gotoOptions: { timeout?: number; timeoutMs?: number; waitUntil?: unknown } = {}) => loadUrlForRuntime(
      url,
      'tab.goto',
      clampTimeout(gotoOptions.timeoutMs ?? gotoOptions.timeout, BROWSER_RUN_NAVIGATE_TIMEOUT_MS, BROWSER_RUN_NAVIGATE_TIMEOUT_MS),
      gotoOptions.waitUntil === 'load' || gotoOptions.waitUntil === 'commit' || gotoOptions.waitUntil === 'domcontentloaded'
        ? gotoOptions.waitUntil
        : 'domcontentloaded',
    ),
    ...createBrowserRunHistoryFacade(wc, (timeoutMs) => waitForLoad('load', { timeoutMs }), options.recordAction),
    inspect: (inspectOptions: unknown = {}) => inspectBrowserRunPage(wc, inspectOptions),
    inspectRoutes: async (inspectOptions: unknown = {}) => {
      const routeOptions = normalizeBrowserRunInspectRoutesOptions(inspectOptions)
      const startUrl = wc.getURL()
      let urls = resolveBrowserRunInspectRouteUrls(routeOptions.urls, startUrl, routeOptions.sameOrigin, routeOptions.limit)
      if (urls.length === 0) {
        const currentInspection = await inspectBrowserRunPage(wc, routeOptions.page)
        urls = discoverBrowserRunInspectRouteUrls(currentInspection, routeOptions.sameOrigin, routeOptions.limit)
      }

      const pages: Record<string, unknown>[] = []
      const skipped: string[] = []
      let restoreError: string | undefined
      let stoppedEarly: { reason: string; remainingMs: number; error?: string } | null = null
      // Several navigations in one cell must share the cell's budget. Each
      // route gets at most what the cell has left (minus a reserve for the
      // inspection and the result), and once that runs out the routes already
      // inspected are returned instead of the whole cell timing out empty
      // (speedo in fleet-50-1006-b-fixes-r1 lost 18 s + 26 s this way).
      try {
        for (const [index, url] of urls.entries()) {
          const budget = inspectRouteBudget(cellGuard?.remainingMs?.() ?? null, BROWSER_RUN_NAVIGATE_TIMEOUT_MS)
          if (!budget.proceed) {
            stoppedEarly = { reason: budget.reason, remainingMs: budget.remainingMs }
            skipped.push(...urls.slice(index))
            break
          }
          try {
            if (wc.getURL() !== url) {
              await loadUrlForRuntime(url, 'tab.inspectRoutes.goto', budget.timeoutMs, routeOptions.waitUntil)
            } else {
              await waitForLoad(routeOptions.waitUntil, { timeoutMs: Math.min(BROWSER_RUN_WAIT_TIMEOUT_MS, budget.timeoutMs) }).catch(() => undefined)
            }
            const remaining = cellGuard?.remainingMs() ?? budget.timeoutMs
            if (remaining <= 0) throw new Error('Cell budget exhausted before route inspection')
            pages.push(await withTimeout(inspectBrowserRunPage(wc, routeOptions.page), Math.max(1, remaining - 100), 'Route inspection'))
          } catch (error) {
            stoppedEarly = { reason: 'route-failed', remainingMs: cellGuard?.remainingMs() ?? 0, error: error instanceof Error ? error.message : String(error) }
            skipped.push(...urls.slice(index))
            break
          }
        }
      } finally {
        if (routeOptions.restoreStartUrl && startUrl && wc.getURL() !== startUrl) {
          try {
            const restoreBudget = inspectRouteBudget(cellGuard?.remainingMs?.() ?? null, BROWSER_RUN_NAVIGATE_TIMEOUT_MS)
            if (!restoreBudget.proceed) restoreError = 'Start URL not restored: cell budget exhausted'
            else await loadUrlForRuntime(startUrl, 'tab.inspectRoutes.restore', restoreBudget.timeoutMs, routeOptions.waitUntil)
          } catch (error) {
            restoreError = error instanceof Error ? error.message : String(error)
          }
        }
      }

      return {
        startUrl,
        pageCount: pages.length,
        pages,
        restoredUrl: wc.getURL(),
        ...(restoreError ? { restoreError } : {}),
        ...(stoppedEarly
          ? {
              incomplete: {
                ...stoppedEarly,
                skipped,
                note: `Stopped after ${pages.length} of ${urls.length} routes: ${stoppedEarly.reason}. Inspect the remaining routes in a new cell (one navigation per cell).`,
              },
            }
          : {}),
      }
    },
    screenshot: (screenshotOptions: unknown = {}) => runTabScreenshot(screenshotOptions, 'tab.screenshot'),
    frames: legacyPage.frames,
    pdf: createPdfFacade({ wc, recordReview: options.recordReview }),
    fetch: browserFetch,
    state: () => options.getDomSummary(),
    observe: () => options.getObservation(),
    visibleDom: (visibleOptions: { maxChars?: number } = {}) => options.getVisibleDom(visibleOptions.maxChars ?? BROWSER_RUN_VISIBLE_DOM_LIMIT),
    query,
    network,
    storage,
    capabilities: tabCapabilities,
    ax,
    radiuswright,
    playwright,
    cdp,
    cua,
    dom_cua,
    autofill: autofillFacades.autofill,
    dialogs: createDialogsFacade(wc),
    passwords: autofillFacades.passwords,
    clipboard: clipboardFacade,
    ...(verify ? { expect: verify.expect, checkpoint: verify.checkpoint, constraints: verify.constraints } : {}),
  }

  // Playwright-shaped history aliases so `page.goBack()` / `page.reload()` resolve.
  Object.assign(legacyPage, {
    goBack: currentTab.goBack,
    goForward: currentTab.goForward,
    reload: currentTab.reload,
    goto: currentTab.goto,
  })

  const { browser, agent } = createBrowserMetaFacade({
    wc,
    context,
    currentTab,
    agentTabs: options.agentTabs,
  })

  // Release gate: the first release of a session is always deferred once, with a
  // message keyed to the verification state. This forces the model to confront
  // the task text and its ledger at teardown — the moment it has stopped
  // re-reading the task — instead of ending the turn on "I saw the answer".
  // One-shot: the second release call goes through, so a tab is never stranded.
  const releaseGuard = options.releaseGuard
  const cellGuard = options.cellGuard
  const tabs = (browser as { tabs?: Record<string, unknown> & { release?: (input?: unknown) => Promise<unknown> } }).tabs
  if (cellGuard && tabs) {
    guardTabLifecycleMethods(tabs, cellGuard)
  }
  if (releaseGuard && tabs) {
    installReleaseGate({
      tabs,
      releaseGuard,
      cellGuard,
      constraintStore: options.constraintStore,
      onReleaseDeferred: options.onReleaseDeferred,
      observePage: options.observePage,
    })
  }

  return {
    agent,
    browser,
    fetch: browserFetch,
    tab: currentTab,
    page: legacyPage,
    cdp,
    radiuswright,
    helpers,
    context: publicContext,
    sleep: sleepFn,
    captcha,
    snapshot: () => options.getObservation(),
    annotatedScreenshot: (input?: unknown) => runTabScreenshot(
      input ?? {},
      'annotatedScreenshot',
    ),
  }
}

/**
 * Entry point for the `browser_run` tool. Assembles the per-call API surface,
 * binds it into a persistent vm context, and runs the user-supplied async
 * body with a global timeout.
 */
/** Bounded page-facts read (never fatal, ≤1.5 s): what the page itself shows as applied. */
async function observePageFacts(wc: WebContents, remainingMs: () => number): Promise<Record<string, unknown> | undefined> {
  const budget = Math.min(1_500, remainingMs())
  if (wc.isDestroyed() || budget <= 0) return undefined
  let active = true
  try {
    return await withTimeout(runWithBrowserOperation({
      assertActive: () => { if (!active || remainingMs() <= 0) throw new Error('Page-facts budget ended') },
    }, () => getBrowserPageSession(wc).pageFacts()), budget, 'Page facts')
  } catch { return undefined } finally { active = false }
}

export async function runBrowserHarnessCode(options: BrowserRunRuntimeOptions): Promise<Record<string, unknown>> {
  const timers = createBrowserRunTimers(options.timeoutMs)
  const logs: string[] = []
  const actionTraceMode = options.actionTraceMode ?? 'off'
  const shouldRecordActionTrace = actionTraceMode !== 'off'
  const shouldCaptureActionEvidence = actionTraceMode === 'evidence'
  const shouldSnapshotFailures = actionTraceMode === 'full' && Boolean(options.failureSnapshotDir)
  const actionTrace: BrowserRunActionTraceEntry[] = []
  let actionTraceDropped = 0
  let actionTraceReserved = 0
  // At most one failure snapshot per cell: the first failing action, or the
  // cell-level throw when no action recorded a failure first.
  let failureSnapshotTaken = false
  const snapshotFailure = async (reason: FailureSnapshotReason, error: string): Promise<string | null> => {
    if (!shouldSnapshotFailures || failureSnapshotTaken || !options.failureSnapshotDir) return null
    failureSnapshotTaken = true
    const record = await captureFailureSnapshot(options.wc, {
      method: 'browser_run',
      reason,
      error,
      conversationId: options.context?.identity?.conversationId ?? null,
      turnId: options.context?.controlLease?.turnId ?? null,
      actionTrace: actionTrace.map((traced) => ({ ...traced, observation: undefined, screenshot: undefined, image: undefined })),
    }, options.failureSnapshotDir, {
      send: (method, params) => getBrowserPageSession(options.wc).send(method, params ?? {}),
      getVisibleDom: options.getVisibleDom,
    })
    return record?.mhtml ?? null
  }
  const recordAction: BrowserRunActionTraceRecorder = async (entry) => {
    // Live info events are independent of recording/evidence collection.
    if (['QUERY', 'READ', 'OBSERVE', 'SNAPSHOT', 'EVALUATE'].includes(entry.action)) {
      publishBrowserCursorActivity(options.wc.id, { action: 'read' })
    }
    if (!shouldRecordActionTrace) return
    // Reserve synchronously: concurrent actions must not all pass the cap
    // before their screenshot promises settle.
    if (actionTraceReserved >= 200) { actionTraceDropped += 1; return }
    actionTraceReserved += 1
    const traced: BrowserRunActionTraceEntry = {
      ...entry,
      url: entry.url ?? options.wc.getURL(),
      title: entry.title ?? options.wc.getTitle(),
      ...(actionTraceMode === 'full' && entry.startedAtMs !== undefined && entry.elapsedMs === undefined
        ? { elapsedMs: Math.max(0, Date.now() - entry.startedAtMs) }
        : {}),
      review: await reviewContextForEntry(entry, () => getBrowserPageSession(options.wc).getViewport()),
    }
    if (actionTraceMode === 'full' && traced.ok === false) {
      const snapshotPath = await snapshotFailure('locator', traced.error ?? `${traced.action} failed`)
      if (snapshotPath) traced.snapshotPath = snapshotPath
    }
    if (shouldCaptureActionEvidence && !['MOVE', 'SCREENSHOT'].includes(entry.action)) {
      try {
        const evidence = await options.captureScreenshot({}, `browser_run ${entry.action.toLowerCase()} evidence`)
        if (evidence.observation && typeof evidence.observation === 'object') {
          traced.observation = evidence.observation as Record<string, unknown>
        }
        if (evidence.screenshot && typeof evidence.screenshot === 'object') {
          traced.screenshot = evidence.screenshot as Record<string, unknown>
        }
        if (evidence.image && typeof evidence.image === 'object') {
          traced.image = evidence.image as Record<string, unknown>
        }
      } catch (error) {
        traced.evidenceError = error instanceof Error ? error.message : String(error)
      }
    }
    actionTrace.push(traced)
  }
  // Bounded: a cell that loops over hundreds of elements keeps its first reads.
  const REVIEW_TRACE_LIMIT = 200
  const reviewTrace: BrowserRunActionTraceEntry[] = []
  let reviewTraceDropped = 0
  const operationReview = createOperationReview(() => options.wc.getURL(), shouldRecordActionTrace ? undefined : { calls: 100, chars: 50_000 })
  const recordReview: BrowserRunReviewRecorder | undefined = shouldRecordActionTrace ? (entry) => {
    if (reviewTrace.length >= REVIEW_TRACE_LIMIT) { reviewTraceDropped += 1; return }
    try {
      reviewTrace.push({ ...entry, url: entry.url ?? options.wc.getURL(), review: { ...entry.review, atMs: Date.now() } })
    } catch {
      // Reviewer context only: never fail the read it describes.
    }
  } : undefined
  const verificationLedger: BrowserRunVerificationEntry[] = []
  const session = getBrowserRunSession(options.context)
  const sessionKey = browserRunSessionKey(options.context)
  let releaseGateNotice: string | null = null
  // Verification gate shared across all cells of this session (not per-call): a
  // failed *decisive* checkpoint means the agent's claimed end state is not
  // actually true, so we must not let it tear the page down and end the turn on
  // red — even when the release comes from a later browser_run call. A later
  // green decisive checkpoint supersedes the red and stands the guard down.
  const releaseGuard: ReleaseGuardState = session.releaseGuard
  // The session outlives turns; re-arm the gate and reset the constraint
  // checklist whenever a new turn starts so state consumed (or abandoned) in a
  // previous turn cannot leak into this one. When there is no turnId we cannot
  // scope a turn, so we reset every cell: that forfeits cross-cell gate
  // persistence (unachievable without a turn identity anyway) but is the safe
  // default — never let gateSatisfied/releaseDeferred or stale constraints from
  // an earlier task carry into an unrelated one.
  const currentTurnId = options.context?.controlLease?.turnId ?? null
  if (!currentTurnId || session.guardTurnId !== currentTurnId) {
    session.guardTurnId = currentTurnId
    resetReleaseGuard(releaseGuard)
    session.taskConstraints = []
  }
  // Fence for this cell's continuations: a newer cell's start marks this one
  // stale, and the abort signal stops its assertion polling promptly.
  const cellAbort = new AbortController()
  // Start consuming expected cancellation rejections as soon as the cell aborts
  // (before the abort grace window or failure snapshot await) so unawaited
  // late inputs waking during teardown cannot surface as unhandled rejections.
  cellAbort.signal.addEventListener('abort', () => {
    operationReview.suppressLateCancellations()
  }, { once: true })
  const cellDeadline = new ExtendableCellDeadline(options.timeoutMs, CELL_DEADLINE_MAX_EXTENSION_MS)
  const cellGuard = createCellGuard(session, cellDeadline, cellAbort.signal)
  const constraintStore = createConstraintStore(session, cellGuard)
  const recordCheckpoint: BrowserRunVerificationRecorder = (entry) => {
    if (!cellGuard.isCurrent()) {
      // A checkpoint that lands after its cell timed out must not satisfy (or
      // trip) the release gate the current cell is negotiating with.
      cellGuard.noteStale(`Blocked checkpoint "${entry.claim}" recorded by timed-out cell #${cellGuard.epoch}.`)
      return
    }
    recordBrowserMetric(entry.ok ? 'checkpoint_passed' : 'checkpoint_failed')
    if (entry.decisive && !entry.ok) recordBrowserMetric('decisive_checkpoint_failed')
    verificationLedger.push(entry)
    applyCheckpointToReleaseGuard(releaseGuard, entry)
  }
  const api = createBrowserRuntimeApi({
    ...options,
    recordAction,
    recordReview,
    recordCheckpoint,
    releaseGuard,
    onReleaseDeferred: (reason) => { releaseGateNotice = reason },
    constraintStore,
    cellGuard,
    observePage: process.env.RADIUS_HARNESS_OBSERVED_FACTS?.trim() !== '0' ? () => observePageFacts(options.wc, () => cellGuard.isCurrent() ? cellDeadline.remainingMs() : 0) : undefined,
  }, timers.sleep)
  Object.assign(session.sandbox, {
    ...timers.sandboxTimers,
    ...createBrowserRunWebPrimitives(),
    ...operationReview.wrap(api),
    console: createBrowserRunConsole(logs),
    __browserHarness: {
      sessionKey,
      cellCount: session.cellCount + 1,
      tabId: options.wc.id,
      webContentsId: options.wc.id,
      targetId: `wc:${options.wc.id}`,
    },
  })

  let result: unknown
  let failure: string | undefined
  const inputDispatch = { count: 0, lastMethod: undefined as string | undefined }
  let lateCompletion: 'after-deadline' | 'after-abort' | null = null
  try {
    const script = new Script(`(async () => { ${options.code}\n })()`)
    session.cellCount += 1
    session.lastUsedAt = Date.now()
    // The vm timeout only bounds the synchronous pass; the async body races the
    // extendable deadline. `expired()` re-arms across checkpoint extensions.
    const invokeCell = () => runWithBrowserOperation({
      assertActive: () => {
        if (!cellGuard.isCurrent()) {
          throw new BrowserOperationCanceledError('browser_run cell ended; pending input was canceled. Previously dispatched input may still complete; observe before retrying.')
        }
      },
      onDispatch: method => { inputDispatch.count += 1; inputDispatch.lastMethod = method },
    }, () => script.runInContext(session.vmContext, { timeout: 1_000 }))
    const cellPromise = Promise.resolve(operationReview.run(invokeCell))
    // Swallow late rejections of a promise we may stop awaiting below.
    cellPromise.catch(() => undefined)
    const TIMED_OUT = Symbol('browser_run-timed-out')
    const raced = await Promise.race([
      cellPromise,
      cellDeadline.expired().then(() => TIMED_OUT),
    ])
    if (raced !== TIMED_OUT) {
      result = raced
      // A busy event loop can resolve the cell's promise before the expired
      // deadline timer gets its turn. Record elapsed-deadline completion too.
      if (cellDeadline.remainingMs() <= 0) {
        lateCompletion = 'after-deadline'
        // Same sample the timer branch takes, so the result does not depend on
        // which of the two promises the event loop settled first.
        const pendingAtDeadline = describePendingAtDeadline(operationReview.pendingOperations())
        recordBrowserCellDeadline(pendingAtDeadline.pending, pendingAtDeadline.pendingMs)
        recordBrowserLateCompletion(lateCompletion)
      }
    } else {
      // Telemetry only: what the cell was waiting on as the deadline passed,
      // read before the grace windows let those calls settle or be aborted.
      const pendingAtDeadline = describePendingAtDeadline(operationReview.pendingOperations())
      recordBrowserCellDeadline(pendingAtDeadline.pending, pendingAtDeadline.pendingMs)
      // Grace 1 — natural settle: a deliberate tail (a release, a click commit)
      // usually lands within moments of the deadline. Effects that complete
      // here are applied and reported truthfully instead of blocked-and-retried.
      const natural = await settleWithin(cellPromise, CELL_TIMEOUT_NATURAL_GRACE_MS)
      if (natural.settled === 'resolved') {
        result = natural.value
        lateCompletion = 'after-deadline'
        recordBrowserLateCompletion(lateCompletion)
      } else if (natural.settled === 'rejected') {
        // A real cell error that lost the race by a hair — surface it as such.
        throw natural.error
      } else {
        // Still stuck: collapse cooperative waiters (assertion polling) and give
        // the unwind a beat to finish deliberate work already past its await.
        // Name the page the cell died on: when the pending operation was a
        // navigation this tells the model whether it already landed.
        const pageNow = options.wc.isDestroyed() ? '' : options.wc.getURL()
        const timeoutError = new BrowserOperationCanceledError(
          `browser_run timed out after ${options.timeoutMs}ms. Pending input was canceled. Previously dispatched input may still complete; observe the page before retrying.${pageNow ? ` Current page URL: ${pageNow}.` : ''}`,
        )
        cellAbort.abort(timeoutError)
        const afterAbort = await settleWithin(cellPromise, CELL_TIMEOUT_ABORT_GRACE_MS)
        if (afterAbort.settled === 'resolved') {
          result = afterAbort.value
          lateCompletion = 'after-abort'
          recordBrowserLateCompletion(lateCompletion)
        } else {
          // A rejection here is almost always the abort unwinding, not new
          // information — report the timeout. The epoch fence owns the rest.
          throw timeoutError
        }
      }
    }
  } catch (error) {
    // The cell's promise cannot be canceled, but its cooperative waiters can:
    // signal-aware loops (assertion polling) stop, and the epoch fence blocks
    // any state mutation it attempts from here on.
    cellAbort.abort(error instanceof Error ? error : new Error(String(error)))
    // Guarantee a textful failure so the cause always reaches the model and the
    // artifact log instead of collapsing to a generic "Tool failed". Errors
    // from locator/browser layers retain their messages in the failed envelope,
    // alongside the successful prefix. Backfill non-Error/empty throws.
    const thrown = error instanceof Error && (error.message || '').trim()
      ? error
      : new Error(normalizeBrowserRunErrorMessage(error))
    // A cell that ran past its deadline and then threw (or hit the vm's
    // synchronous timeout) still outlived its budget. No-op when the timer
    // branch already took the sample. Read before the failure snapshot, whose
    // own wait must not count against the cell.
    if (cellDeadline.remainingMs() <= 0) {
      const pendingAtDeadline = describePendingAtDeadline(operationReview.pendingOperations())
      recordBrowserCellDeadline(pendingAtDeadline.pending, pendingAtDeadline.pendingMs)
    }
    // Full trace mode: capture the page as the cell died (timeout or throw) so
    // the failure can be replayed offline. Bounded inside; never masks `thrown`.
    if (shouldSnapshotFailures) {
      const reason: FailureSnapshotReason = /^browser_run timed out after/.test(thrown.message) ? 'cell-timeout' : 'cell-error'
      await snapshotFailure(reason, thrown.message).catch(() => null)
    }
    recordBrowserCellFailure(thrown)
    failure = thrown.message
  } finally {
    operationReview.close()
    // A cell's authority ends the moment its result is delivered, on EVERY
    // path — normal completion, grace-window late completion, or error. Without
    // this, fire-and-forget work the cell launched (un-awaited checkpoints,
    // releases) stays "current" until the next cell starts and can mutate the
    // release state the model is about to reason over. No-op when the catch
    // path already aborted.
    cellAbort.abort(new BrowserOperationCanceledError('browser_run cell ended; post-completion work is fenced.'))
    timers.cleanup()
  }

  // Surface a failed decisive checkpoint loudly at the top of the result so the
  // model cannot miss it (the per-assertion detail lives in the ledger, which the
  // redaction layer renders compactly). A red decisive checkpoint means the task
  // is not done — the agent should keep acting, not stop here.
  const failedDecisive = verificationLedger.filter((entry) => entry.decisive && !entry.ok)
  const decisiveCheckpointFailed = failedDecisive.length > 0
    ? {
        passed: false,
        message: 'A decisive checkpoint did not pass — the claimed end state is not verified. Do NOT stop; take the next action to satisfy the failed assertions, then re-verify.',
        claims: failedDecisive.map((entry) => entry.claim),
        failedAssertions: failedDecisive.flatMap((entry) => (entry.assertions ?? [])
          .filter((assertion) => !assertion.ok)
          .map((assertion) => ({ claim: entry.claim, matcher: assertion.matcher, target: assertion.target }))),
        ...(releaseGuard.releaseDeferred ? { releaseDeferred: true } : {}),
      }
    : undefined

  const staleCellEffects = session.staleCellNotices.splice(0, session.staleCellNotices.length)
  // Browser shortcuts the harness ran for the page and modified keypresses
  // that did nothing (agent-keypress.ts). Carried on the envelope so the model
  // sees them even when the script dropped the keypress's return value.
  const keyNotes = options.wc.isDestroyed() ? [] : takeAgentKeyNotes(options.wc.id)
  const reviewSnapshot = operationReview.snapshot()
  const hostIsCurrent = () => session.cellEpoch === cellGuard.epoch
  const evidenceRemainingMs = () => hostIsCurrent() ? cellDeadline.remainingMs() : 0

  // Page-observed state after the cell (bounded, never fatal): what the page
  // itself shows as applied, independent of the agent's own claims.
  // Default ON since the Oct 6 fleet-250 review: the constraint checklist is
  // now graded against this (taskConstraints.pageEvidence), not against the
  // agent's own covers. RADIUS_HARNESS_OBSERVED_FACTS=0 disables it.
  let observed: Record<string, unknown> | undefined
  if (!failure && process.env.RADIUS_HARNESS_OBSERVED_FACTS?.trim() !== '0') {
    observed = await observePageFacts(options.wc, evidenceRemainingMs)
    constraintStore.observeHost(observed)
  }

  // With the network buffer on, name the JSON the page loaded during this
  // cell: nothing else tells the agent that data arrived. See page-data-notice.ts.
  let pageData: PageDataNotice | undefined
  if (!failure && hostIsCurrent() && browserNetworkBufferEnabled()) {
    pageData = await describeNewPageData(options.wc, evidenceRemainingMs())
  }

  // Final check without a release call: the host releases agent tabs when the
  // turn ends, so the page-state veto that used to ride on the agent's
  // `browser.tabs.release` runs here, at the cell that recorded a green
  // decisive checkpoint (the moment the agent is about to stop). One-shot per
  // turn; see release-gate.ts.
  let finalCheck: FinalCheckNotice | null = null
  if (!failure && hostIsCurrent() && verificationLedger.some((entry) => entry.decisive && entry.ok)) {
    finalCheck = evaluateFinalCheck({ releaseGuard, constraintStore })
  }

  // Post-action view (bounded): the tree diff, URL and title after the cell's
  // last action when the script did not read the page itself, so the model
  // does not spend its next step on a bare `tab.ax.get()`. See after-action.ts.
  let afterAction: AfterActionObservation | undefined
  if (afterActionEnabled() && shouldObserveAfterAction(reviewSnapshot.operations, inputDispatch.count, reviewSnapshot.progress)) {
    afterAction = await collectAfterActionObservation(options.wc, recordReview, { remainingMs: evidenceRemainingMs, isCurrent: hostIsCurrent })
  }

  // Lead a failed envelope with what already completed (and the consumed-
  // control case) so the model does not redo a click because a read after it
  // threw. `ok` stays false: the cell's contract did not hold.
  const progressOperations = [...reviewSnapshot.progress.recentActions, ...(reviewSnapshot.progress.lastFailure ? [reviewSnapshot.progress.lastFailure] : [])].sort((a, b) => a.id - b.id)
  const partial = failure ? describePartialCell(progressOperations, failure, reviewSnapshot.progress.completedActionCount) : null
  return {
    ok: !failure,
    observedAt: new Date().toISOString(),
    ...(failure ? {
      error: partial ? `${partial.message} Failure: ${failure}` : failure,
      // What the model needs to avoid redoing work, and nothing else: which
      // actions landed (already named in `error`; listed here in full) and
      // whether any input reached the page. The per-operation list, the generic
      // message and the completeness counters were dropped after the Nov 12
      // fleet-250 review (the message repeated `error`, omittedOperations was 0
      // in 217 of 217 failed cells); reviewers still get every operation in
      // `reviewEvidence`.
      partialProgress: {
        ...(partial ? { completedActions: partial.completedActions, ...(partial.consumedTarget ? { consumedTarget: partial.consumedTarget } : {}) } : {}),
        inputDispatched: inputDispatch.count > 0,
      },
    } : { result: serializeBrowserRunResult(result) }),
    ...(lateCompletion
      ? {
          lateCompletion: {
            message: lateCompletion === 'after-deadline'
              ? 'This cell finished shortly AFTER its timeoutMs deadline. The result below is complete and its effects are applied — do NOT re-issue them. Budget more time or split the cell next time.'
              : 'This cell finished after its deadline, after in-flight waits were aborted. The result below is what completed and its effects are applied — do NOT re-issue them; aborted assertions read as failed and should be re-run if still needed.',
          },
        }
      : {}),
    ...(staleCellEffects.length > 0
      ? { staleCellEffects: { message: 'An earlier timed-out cell kept running and attempted the following; the runtime blocked them. Re-issue any that are still intended.', blocked: staleCellEffects } }
      : {}),
    ...(shouldRecordActionTrace ? { actionTrace: [...actionTrace], actionTraceDropped } : {}),
    ...(reviewTrace.length > 0 ? { reviewTrace: [...reviewTrace] } : {}),
    ...((shouldRecordActionTrace || failure) ? { reviewEvidence: { ...reviewSnapshot, geometry: { status: 'partial', dropped: reviewTraceDropped, note: 'Geometry is sampled. A script may read properties not covered by DOM instrumentation.' } } } : {}),
    ...(verificationLedger.length > 0 ? { verificationLedger } : {}),
    ...(decisiveCheckpointFailed ? { decisiveCheckpointFailed } : {}),
    ...(releaseGateNotice ? { releaseGate: { released: false, message: releaseGateNotice } } : {}),
    ...(finalCheck ? { finalCheck } : {}),
    ...(observed ? { observed } : {}),
    ...(pageData ? { pageData } : {}),
    ...(keyNotes.length > 0 ? { keyNotes } : {}),
    ...(afterAction ? { afterAction } : {}),
    // Echo the constraint checklist every cell so it lives in context, not in
    // the model's working memory (which demonstrably drops entries under load).
    ...((() => {
      const snapshot = constraintStore.snapshot()
      if (snapshot) {
        recordBrowserMetric('constraint_total', snapshot.total)
        recordBrowserMetric('constraint_unmet', snapshot.unmet.length)
      }
      return snapshot ? { taskConstraints: snapshot } : {}
    })()),
    logs: [...logs],
  }
}
