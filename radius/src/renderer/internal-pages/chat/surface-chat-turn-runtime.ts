import type {
  AgentRunEntry,
  CanonicalRadiusAgentEvent,
  ChatTurnRenderManifest,
  ChatTurnRenderSource,
  RadiusReducedPlanProgress,
} from '@inspector/chat-core'
import type { ChatTurnLayoutPlan } from '../../../../../packages/chat-ui/src/shells/chatTurnDeterministicLayout.ts'
import * as chatTurnLayoutModule from '../../../../../packages/chat-ui/src/shells/chatTurnDeterministicLayout.ts'
import * as chatTurnRenderManifestModule from '../../../../../packages/chat-core/src/agent/chat-turn-render-manifest.ts'
import * as radiusEventReducerModule from '../../../../../packages/chat-core/src/agent/radius-event-reducer.ts'
import {
  CHAT_TURN_HYDRATE_MAX_EVENT_COUNT,
  CHAT_TURN_HYDRATE_MAX_PAYLOAD_BYTES,
  CHAT_TURN_HYDRATE_MAX_RECENT_TURNS,
  CHAT_TURN_VIEWPORT_MAX_EVENT_COUNT,
  CHAT_TURN_VIEWPORT_MAX_PAYLOAD_BYTES,
  type BrowserShellChatEndPayload,
  type BrowserShellChatTurnActiveForConversationResponse,
  type BrowserShellChatTurnEventsPayload,
  type BrowserShellChatTurnHydrateResponse,
  type BrowserShellChatTurnResumeResponse,
} from '@shared/chat/contracts'
import { scheduleCoalesced, type CoalescedSchedule } from '@renderer/features/chat/lib/coalesced-schedule'
import { createExternalStore, type ExternalStore } from '@renderer/shared/state/create-external-store'
import { chatStreamFailureReason, recordChatDeliveryDiagnostic } from '@shared/observability/chat-delivery-diagnostics'

import {
  isSurfaceStreaming,
  resolveSurfaceActiveTurnId,
} from './surface-chat-turn-lifecycle'

function resolveModuleNamespace<T extends object>(module: T): T {
  const moduleExports = Reflect.get(module, 'module.exports')
  if (moduleExports && typeof moduleExports === 'object') return moduleExports as T
  const defaultExport = Reflect.get(module, 'default')
  if (defaultExport && typeof defaultExport === 'object') return defaultExport as T
  return module
}

const { RadiusAgentEventReducer } = resolveModuleNamespace(radiusEventReducerModule)
const {
  buildChatTurnLayoutPlanFromSource,
  invalidateChatTurnLayoutCaches,
} = resolveModuleNamespace(chatTurnLayoutModule)
const { buildChatTurnRenderSource } = resolveModuleNamespace(chatTurnRenderManifestModule)

/**
 * Surface-owned chat turn runtime.
 *
 * The internal-page chat surface reduces agent runs locally from the RAW turn
 * event stream that main fans out and the host relays synchronously
 * (chrome.corona.agent.onTurnEvents). This is what lets agent events render live
 * without depending on the host renderer pushing a reduced snapshot — the
 * dependency that froze streaming whenever the host stopped painting.
 *
 * Ownership split:
 *  - main      : source of truth (journal) + raw-event fan-out + resume.
 *  - host      : starts/aborts turns, relays raw events, owns durable message
 *                history + tab chrome (favicon/title/project/git).
 *  - surface   : reduces raw events into agent runs and renders them (here).
 *
 * This module is the lifecycle "engine": a plain TS external store that owns the
 * long-lived stream lifecycle (hydrate + discovery + subscribe + resume + poll +
 * end + ended-guard) entirely outside React, exposing only a
 * `useSyncExternalStore`-shaped {@link subscribe}/{@link getSnapshot} pair. Keeping
 * this lifecycle out of the component is what makes every race we have to get
 * right — late-attach, end-before-resume, not resurrecting a stopped turn —
 * deterministically testable without a React renderer (see
 * surface-chat-turn-runtime.test.ts). The React binding is the thin hook in
 * use-surface-chat-turns.ts.
 */

const RESUME_POLL_INTERVAL_MS = 2_000
const VIEWPORT_PROJECTION_CACHE_MAX_RETAINED_BYTES = 64 * 1024 * 1024
const VIEWPORT_PROJECTION_CACHE_MAX_TURNS = 24
const VIEWPORT_PROJECTION_MIN_WEIGHT_BYTES = 64 * 1024
const VIEWPORT_RENDER_SOURCE_CACHE_MAX_RETAINED_BYTES = 64 * 1024 * 1024
const VIEWPORT_RENDER_SOURCE_CACHE_MAX_TURNS = 512
const VIEWPORT_PROJECTION_PUBLICATION_INTERVAL_MS = 16
const READONLY_MAP_OVERLAY_MAX_DEPTH = 8

type ProjectionLane = 'viewport' | 'layout'
type HydratedViewportTurn = BrowserShellChatTurnHydrateResponse['turns'][number]

/**
 * Immutable Map view that publishes only changed entries. Creating a new
 * external-store snapshot must change the map identity, but copying every
 * historical layout plan for a one-turn update makes scroll hydration scale
 * with the whole conversation. This overlay keeps publication O(delta) while
 * preserving normal ReadonlyMap lookup and iteration semantics.
 */
class ReadonlyMapOverlay<K, V> implements ReadonlyMap<K, V> {
  readonly size: number
  readonly depth: number

  constructor(
    private readonly base: ReadonlyMap<K, V>,
    private readonly delta: ReadonlyMap<K, V>,
  ) {
    this.depth = base instanceof ReadonlyMapOverlay ? base.depth + 1 : 1
    let addedKeyCount = 0
    for (const key of delta.keys()) {
      if (!base.has(key)) addedKeyCount += 1
    }
    this.size = base.size + addedKeyCount
  }

  get(key: K): V | undefined {
    return this.delta.has(key) ? this.delta.get(key) : this.base.get(key)
  }

  has(key: K): boolean {
    return this.delta.has(key) || this.base.has(key)
  }

  *entries(): MapIterator<[K, V]> {
    const replacedKeys = new Set<K>()
    for (const [key, value] of this.base) {
      if (this.delta.has(key)) {
        replacedKeys.add(key)
        yield [key, this.delta.get(key) as V]
      } else {
        yield [key, value]
      }
    }
    for (const [key, value] of this.delta) {
      if (!replacedKeys.has(key) && !this.base.has(key)) yield [key, value]
    }
  }

  *keys(): MapIterator<K> {
    for (const [key] of this.entries()) yield key
  }

  *values(): MapIterator<V> {
    for (const [, value] of this.entries()) yield value
  }

  [Symbol.iterator](): MapIterator<[K, V]> {
    return this.entries()
  }

  forEach(callbackfn: (value: V, key: K, map: ReadonlyMap<K, V>) => void, thisArg?: unknown): void {
    for (const [key, value] of this.entries()) callbackfn.call(thisArg, value, key, this)
  }
}

function publishReadonlyMapDelta<K, V>(
  current: ReadonlyMap<K, V>,
  entries: ReadonlyMap<K, V>,
): ReadonlyMap<K, V> {
  const changedEntries = new Map<K, V>()
  for (const [key, value] of entries) {
    if (!current.has(key) || current.get(key) !== value) changedEntries.set(key, value)
  }
  if (changedEntries.size === 0) return current
  if (current instanceof ReadonlyMapOverlay && current.depth >= READONLY_MAP_OVERLAY_MAX_DEPTH - 1) {
    const flattened = new Map(current)
    for (const [key, value] of changedEntries) flattened.set(key, value)
    return flattened
  }
  return new ReadonlyMapOverlay(current, changedEntries)
}

function waitForLayoutPlanBudget(): Promise<void> {
  if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
    return new Promise((resolve) => {
      window.requestIdleCallback(() => resolve(), { timeout: 100 })
    })
  }
  return new Promise((resolve) => setTimeout(resolve, 0))
}

export interface SurfaceRichTurnIntentOptions {
  /** Rows intersecting the viewport; the remaining requested rows are prefetch. */
  visibleTurnIndexes?: readonly number[]
  /** Prepare/cache projections, but do not publish new rich React rows yet. */
  deferPublication?: boolean
  /** Publish at most one newly prepared turn per browser task/frame. */
  incrementalPublication?: boolean
  /** Current transcript width used by the deterministic layout compiler. */
  layoutWidth?: number
  includeAgentRunActions?: boolean
}

export interface SurfaceChatTurns {
  agentRuns: AgentRunEntry[]
  planProgress: RadiusReducedPlanProgress[]
  /** Cached geometry is available before deferred rich-run publication. */
  viewportRenderManifestsByTurnIndex: ReadonlyMap<number, ChatTurnRenderManifest>
  /** Width-keyed deterministic geometry prepared from the exact rich runs. */
  viewportLayoutPlansByTurnIndex: ReadonlyMap<number, ChatTurnLayoutPlan>
  viewportProjectionUnavailableTurnIndexes: number[]
  isStreaming: boolean
  endedTurnId: string | null
  end: BrowserShellChatEndPayload | null
}

export interface RadiusCoreChatTurnApi {
  onTurnEvents(turnId: string, callback: (payload: unknown) => void): () => void
  onTurnEnd(turnId: string, callback: (payload: unknown) => void): () => void
  /**
   * Conversation-scoped push for turns this surface did not start (e.g. a
   * Claude Code background task finished and its follow-up turn is streaming).
   * Optional: older hosts don't expose it, and the runtime degrades to
   * hydrate-time discovery.
   */
  onConversationTurnStarted?(callback: (payload: unknown) => void): () => void
  resumeTurn(request: { turnId: string; afterSeq: number }): Promise<unknown>
  activeTurnForConversation(request: {
    conversationId: string
    sessionId?: string
  }): Promise<unknown>
  hydrateConversation(request: {
    conversationId: string
    recentTurnLimit?: number
    turnIndex?: number
    projectionOnly?: boolean
    maxEventCount?: number
    maxPayloadBytes?: number
  }): Promise<unknown>
}

export function getRadiusCoreChatTurnApi(): RadiusCoreChatTurnApi | null {
  const chat = (window as Window & {
    chrome?: { corona?: { agent?: Partial<RadiusCoreChatTurnApi> } }
  }).chrome?.corona?.agent
  if (
    !chat ||
    typeof chat.onTurnEvents !== 'function' ||
    typeof chat.onTurnEnd !== 'function' ||
    typeof chat.resumeTurn !== 'function' ||
    typeof chat.activeTurnForConversation !== 'function' ||
    typeof chat.hydrateConversation !== 'function'
  ) {
    return null
  }
  return chat as RadiusCoreChatTurnApi
}

function createContiguousTurnSequenceCursor(
  events: readonly CanonicalRadiusAgentEvent[],
  turnId: string,
): {
  afterSeq: () => number
  hasGap: () => boolean
  observe: (nextEvents: readonly CanonicalRadiusAgentEvent[]) => boolean
} {
  let contiguousSeq = 0
  const futureSeqs = new Set<number>()

  const observe = (nextEvents: readonly CanonicalRadiusAgentEvent[]): boolean => {
    for (const event of nextEvents) {
      if (event.turnId !== turnId || event.seq <= contiguousSeq) continue
      futureSeqs.add(event.seq)
    }

    while (futureSeqs.delete(contiguousSeq + 1)) contiguousSeq += 1
    return futureSeqs.size > 0
  }

  observe(events)
  return {
    afterSeq: () => contiguousSeq,
    hasGap: () => futureSeqs.size > 0,
    observe,
  }
}

function asEventsPayload(payload: unknown): BrowserShellChatTurnEventsPayload | null {
  if (!payload || typeof payload !== 'object') return null
  const candidate = payload as Partial<BrowserShellChatTurnEventsPayload>
  if (!Array.isArray(candidate.events)) return null
  return { turnId: String(candidate.turnId ?? ''), events: candidate.events }
}

function asEndPayload(payload: unknown): BrowserShellChatEndPayload | null {
  if (!payload || typeof payload !== 'object') return null
  const candidate = payload as Partial<BrowserShellChatEndPayload>
  if (typeof candidate.ok !== 'boolean') return null
  return candidate as BrowserShellChatEndPayload
}

function normalizeTurnIndex(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(0, Math.floor(value))
    : null
}

function projectAgentRunsWithTurnMetadata(
  agentRuns: readonly AgentRunEntry[],
  reducer: radiusEventReducerModule.RadiusAgentEventReducer,
  turnIndexByTurnId: ReadonlyMap<string, number>,
  previousRunsById: ReadonlyMap<string, ProjectedRunCacheEntry>,
): { runs: AgentRunEntry[]; cache: Map<string, ProjectedRunCacheEntry> } {
  if (agentRuns.length === 0) return { runs: EMPTY_AGENT_RUNS, cache: new Map() }

  const nextCache = new Map<string, ProjectedRunCacheEntry>()
  const runs = agentRuns.map((run) => {
    const metadata = reducer.getRunMetadata(run.runId, turnIndexByTurnId)
    const turnIndex = metadata?.turnIndex ?? run.turnIndex
    const turnId = metadata?.turnId ?? run.turnId
    const parentTurnIndex = metadata?.parentTurnIndex
    const revision = metadata?.revision ?? 0
    const eventCount = metadata?.eventCount ?? 0
    const previous = previousRunsById.get(run.runId)
    if (
      previous
      && previous.revision === revision
      && previous.eventCount === eventCount
      && previous.key === run.key
      && previous.turnIndex === turnIndex
      && previous.turnId === turnId
      && previous.parentTurnIndex === parentTurnIndex
    ) {
      nextCache.set(run.runId, previous)
      return previous.run
    }
    const projectedRun: AgentRunEntry = {
      ...run,
      turnIndex,
      turnId,
      ...(parentTurnIndex !== undefined
        ? { origin: 'agent' as const, parentTurnIndex }
        : {}),
      items: run.items.slice(),
    }
    nextCache.set(run.runId, {
      revision,
      eventCount,
      key: run.key,
      turnIndex,
      turnId,
      parentTurnIndex,
      run: projectedRun,
    })
    return projectedRun
  }).sort((left, right) => (
    (left.turnIndex ?? Number.MAX_SAFE_INTEGER) - (right.turnIndex ?? Number.MAX_SAFE_INTEGER)
  ))
  return { runs, cache: nextCache }
}

interface ProjectedRunCacheEntry {
  revision: number
  eventCount: number
  key: string
  turnIndex: number
  turnId?: string
  parentTurnIndex?: number
  run: AgentRunEntry
}

function sameEntries<T>(left: readonly T[], right: readonly T[]): boolean {
  return left.length === right.length && left.every((item, index) => item === right[index])
}

const EMPTY_AGENT_RUNS: AgentRunEntry[] = []
const EMPTY_PLAN_PROGRESS: RadiusReducedPlanProgress[] = []
const EMPTY_RENDER_MANIFESTS: ReadonlyMap<number, ChatTurnRenderManifest> = new Map()
const EMPTY_LAYOUT_PLANS: ReadonlyMap<number, ChatTurnLayoutPlan> = new Map()
const EMPTY_SNAPSHOT: SurfaceChatTurns = {
  agentRuns: EMPTY_AGENT_RUNS,
  planProgress: EMPTY_PLAN_PROGRESS,
  viewportRenderManifestsByTurnIndex: EMPTY_RENDER_MANIFESTS,
  viewportLayoutPlansByTurnIndex: EMPTY_LAYOUT_PLANS,
  viewportProjectionUnavailableTurnIndexes: [],
  isStreaming: false,
  endedTurnId: null,
  end: null,
}

/**
 * The lifecycle engine behind {@link useSurfaceChatTurns}. One instance backs one
 * mounted surface; the React hook drives it imperatively:
 *
 *  - {@link beginConversation}/{@link endConversation} bracket a conversation's
 *    lifetime (the imperative equivalent of remounting under a `key`): dispose
 *    the old reducer + subscription, build a fresh one, hydrate history and
 *    discover the live turn.
 *  - {@link setVolatileInputs} forwards the host-pushed active-turn hint and the
 *    session id, neither of which may reset the reducer mid-stream.
 *
 * All state transitions are synchronous and observable via {@link getSnapshot},
 * which is why the class can be exercised end-to-end with a fake IPC api and no
 * React.
 */
export class SurfaceChatTurnRuntime {
  private readonly store: ExternalStore<SurfaceChatTurns> =
    createExternalStore<SurfaceChatTurns>({ initial: EMPTY_SNAPSHOT })

  // `useSyncExternalStore` bindings. Stable for the instance's lifetime so the
  // hook never re-subscribes on re-render.
  readonly subscribe = this.store.subscribe
  readonly getSnapshot = this.store.getSnapshot

  // Inputs, forwarded from React.
  private chatId: string | null = null
  private activeTurnIdHint: string | null = null
  private activeTurnIndexHint: number | null = null
  // Scopes active-turn discovery so the surface never attaches to another
  // window's run for the same conversation. Read live inside the async hydrate
  // rather than captured, because it can arrive a frame after the conversation
  // id — capturing it would race the reset.
  private sessionId: string | null = null

  // Local reduction of the current conversation.
  private reducer = new RadiusAgentEventReducer()
  private reducedAgentRuns: AgentRunEntry[] = EMPTY_AGENT_RUNS
  private reducedRunsById = new Map<string, ProjectedRunCacheEntry>()
  private readonly reducedRootTurnIndexes = new Set<number>()
  private reducedPlanProgress: RadiusReducedPlanProgress[] = EMPTY_PLAN_PROGRESS
  private agentRuns: AgentRunEntry[] = EMPTY_AGENT_RUNS
  private planProgress: RadiusReducedPlanProgress[] = EMPTY_PLAN_PROGRESS
  private readonly turnIndexByTurnId = new Map<string, number>()
  private readonly rawHydratedTurnIndexes = new Set<number>()
  private readonly viewportAgentRunsByTurnIndex = new Map<number, AgentRunEntry[]>()
  private readonly viewportPlanProgressByTurnIndex = new Map<number, RadiusReducedPlanProgress[]>()
  private readonly viewportRenderManifestCache = new Map<number, ChatTurnRenderManifest>()
  private readonly viewportRenderSourceCache = new Map<number, ChatTurnRenderSource>()
  private readonly viewportRenderSourceWeightByTurnIndex = new Map<number, number>()
  private viewportRenderSourceRetainedBytes = 0
  private viewportRenderManifestsByTurnIndex: ReadonlyMap<number, ChatTurnRenderManifest> = EMPTY_RENDER_MANIFESTS
  private readonly viewportLayoutPlanCache = new Map<number, ChatTurnLayoutPlan>()
  private viewportLayoutPlansByTurnIndex: ReadonlyMap<number, ChatTurnLayoutPlan> = EMPTY_LAYOUT_PLANS
  private viewportLayoutWidth = 0
  private viewportLayoutIncludesAgentRunActions = true
  private readonly viewportProjectionWeightByTurnIndex = new Map<number, number>()
  private readonly publishedViewportTurnIndexes = new Set<number>()
  private readonly viewportProjectionUnavailableTurnIndexes = new Set<number>()
  private readonly transientViewportProjectionFailureTurnIndexes = new Set<number>()
  private desiredViewportTurnIndexes: number[] = []
  private readonly desiredViewportTurnIndexSet = new Set<number>()
  private readonly desiredVisibleViewportTurnIndexSet = new Set<number>()
  private readonly viewportProjectionHydrations = new Map<number, Promise<boolean>>()
  private projectionPumps: Partial<Record<ProjectionLane, Promise<number>>> = {}
  private desiredLayoutPlanTurnIndexes: number[] = []
  private viewportProjectionPublicationDeferred = false
  private viewportProjectionIncrementalPublication = false
  private viewportProjectionPublicationTimer: ReturnType<typeof setTimeout> | null = null
  private discoveredTurnId: string | null = null
  // The last turn we observed end for. Used to (a) stop the resume poll once a
  // turn ends and (b) avoid resurrecting an ended turn: after a stop the host
  // nulls activeTurnId, so the hint falls back to a stale discoveredTurnId —
  // guarding on endedTurnId keeps the turn from re-attaching/re-streaming.
  private endedTurnId: string | null = null
  private end: BrowserShellChatEndPayload | null = null

  // The turn we are currently resolved to (host hint ?? discovered, minus the
  // ended guard), or null. Drives both the live subscription and isStreaming.
  private activeTurnId: string | null = null
  private offEvents: (() => void) | null = null
  private offEnd: (() => void) | null = null
  /** Conversation-lifetime listener for turns started without this surface. */
  private offTurnStarted: (() => void) | null = null
  private poll: ReturnType<typeof setInterval> | null = null

  // Bumped on every conversation reset and teardown so a late hydrate for a
  // previous conversation drops its result — the generalization of the
  // `disposed` flag the two effects used to carry.
  private hydrateToken = 0
  // Bumped whenever the live subscription is torn down, so an in-flight resume
  // from a detached attachment can't apply events to the wrong turn.
  private attachEpoch = 0
  private cancelDeferredHydrate: (() => void) | null = null

  constructor(private readonly resolveApi: () => RadiusCoreChatTurnApi | null = getRadiusCoreChatTurnApi) {}

  /**
   * Enter (or re-enter) a conversation. Disposes the previous conversation's
   * reducer + subscription and builds a fresh one, then hydrates history and
   * discovers the live turn. Safe to call again for the same id (a remount):
   * it simply rebuilds from scratch, exactly as the old reset-effect did.
   */
  beginConversation(chatId: string | null): void {
    this.endConversation()
    this.chatId = chatId
    this.reducer = new RadiusAgentEventReducer()
    this.turnIndexByTurnId.clear()
    this.rawHydratedTurnIndexes.clear()
    this.viewportAgentRunsByTurnIndex.clear()
    this.viewportPlanProgressByTurnIndex.clear()
    this.viewportRenderManifestCache.clear()
    this.viewportRenderSourceCache.clear()
    this.viewportRenderSourceWeightByTurnIndex.clear()
    this.viewportRenderSourceRetainedBytes = 0
    this.viewportRenderManifestsByTurnIndex = EMPTY_RENDER_MANIFESTS
    this.viewportLayoutPlanCache.clear()
    this.viewportLayoutPlansByTurnIndex = EMPTY_LAYOUT_PLANS
    this.viewportLayoutWidth = 0
    this.viewportProjectionWeightByTurnIndex.clear()
    this.publishedViewportTurnIndexes.clear()
    this.viewportProjectionUnavailableTurnIndexes.clear()
    this.transientViewportProjectionFailureTurnIndexes.clear()
    this.viewportProjectionPublicationDeferred = false
    this.viewportProjectionIncrementalPublication = false
    this.discoveredTurnId = null
    this.endedTurnId = null
    this.end = null
    this.agentRuns = EMPTY_AGENT_RUNS
    this.planProgress = EMPTY_PLAN_PROGRESS
    this.reducedAgentRuns = EMPTY_AGENT_RUNS
    this.reducedRunsById.clear()
    this.reducedRootTurnIndexes.clear()
    this.reducedPlanProgress = EMPTY_PLAN_PROGRESS
    // setVolatileInputs supplies the new document's hints in the next effect.
    this.activeTurnIdHint = null
    this.activeTurnIndexHint = null
    this.sessionId = null
    this.commit()
    if (!chatId) return
    this.subscribeConversationTurnStarted(chatId)
    void this.hydrate(chatId, this.hydrateToken)
  }

  /** Tear down the live subscription and cancel any in-flight hydrate. */
  endConversation(): void {
    this.hydrateToken++
    this.chatId = null
    this.teardownSubscription()
    this.offTurnStarted?.()
    this.offTurnStarted = null
    this.cancelDeferredHydrate?.()
    this.cancelDeferredHydrate = null
    this.desiredViewportTurnIndexes = []
    this.desiredViewportTurnIndexSet.clear()
    this.desiredVisibleViewportTurnIndexSet.clear()
    this.viewportProjectionHydrations.clear()
    this.projectionPumps = {}
    this.desiredLayoutPlanTurnIndexes = []
    this.cancelViewportProjectionPublication()
  }

  /**
   * Watch for turns main starts without a renderer request (agent-initiated
   * background-task follow-ups) and attach to them like a discovered turn.
   */
  private subscribeConversationTurnStarted(chatId: string): void {
    const api = this.resolveApi()
    if (!api?.onConversationTurnStarted) return
    this.offTurnStarted = api.onConversationTurnStarted((payload) => {
      if (this.chatId !== chatId) return
      const started = payload as Partial<{
        conversationId: string
        turnId: string
        activeTurnIndex: number
      }> | null
      const turnId = typeof started?.turnId === 'string' && started.turnId ? started.turnId : null
      if (!turnId || started?.conversationId !== chatId) return
      const activeTurnIndex = normalizeTurnIndex(started?.activeTurnIndex ?? null)
      if (activeTurnIndex !== null) this.recordTurnIndex(turnId, activeTurnIndex, { prune: false })
      this.discoveredTurnId = turnId
      this.reconcileSubscription()
    })
  }

  /**
   * Forward the volatile inputs. The hint can name a turn that started after
   * mount; the session id can arrive a frame after the conversation id. Neither
   * resets the reducer — updating the session id mid-stream would otherwise wipe
   * live agent runs.
   */
  setVolatileInputs(
    activeTurnIdHint: string | null,
    sessionId: string | null,
    activeTurnIndexHint: number | null = null,
  ): void {
    this.sessionId = sessionId
    const normalizedTurnIndex = normalizeTurnIndex(activeTurnIndexHint)
    if (
      activeTurnIdHint === this.activeTurnIdHint &&
      normalizedTurnIndex === this.activeTurnIndexHint
    ) {
      return
    }
    this.activeTurnIdHint = activeTurnIdHint
    this.activeTurnIndexHint = normalizedTurnIndex
    if (normalizedTurnIndex !== null) {
      const replacementTurnId = activeTurnIdHint ?? `pending-replacement:${normalizedTurnIndex}`
      const pruned = this.recordTurnIndex(replacementTurnId, normalizedTurnIndex, { prune: true })
      if (pruned) this.commit()
    }
    this.reconcileSubscription()
  }

  private isStale(token: number): boolean {
    return token !== this.hydrateToken
  }

  private async hydrate(chatId: string, token: number): Promise<void> {
    const api = this.resolveApi()
    if (!api) return
    try {
      const response = (await api.hydrateConversation({
        conversationId: chatId,
        recentTurnLimit: CHAT_TURN_HYDRATE_MAX_RECENT_TURNS,
        maxEventCount: CHAT_TURN_HYDRATE_MAX_EVENT_COUNT,
        maxPayloadBytes: CHAT_TURN_HYDRATE_MAX_PAYLOAD_BYTES,
      })) as
        | BrowserShellChatTurnHydrateResponse
        | undefined
      if (this.isStale(token)) return
      if (!response?.ok) {
        recordChatDeliveryDiagnostic('stream.hydrate_failed', { conversationId: chatId, reason: 'rejected' })
        return
      }
      // Hydration backfills history (events) and the last end state. It is
      // scoped only by conversationId — the journal rows carry no sessionId —
      // so we must NOT adopt its `running` turn as the live one: a turn that
      // is live in another session sharing this conversation would surface
      // here. (A hydrated `running` turn is already known-live in main, since
      // hydrateConversation downgrades stale ones; it just isn't session-
      // scoped.) The live turn is resolved below from session-scoped sources.
      const events: CanonicalRadiusAgentEvent[] = []
      let latestEnd: BrowserShellChatEndPayload | null = null
      for (const turn of response.turns) {
        const activeTurnIndex = normalizeTurnIndex(turn.activeTurnIndex)
        if (activeTurnIndex !== null) {
          this.turnIndexByTurnId.set(turn.turnId, activeTurnIndex)
          this.rawHydratedTurnIndexes.add(activeTurnIndex)
        }
        // A resubmit hint can be recorded (via setVolatileInputs) before this
        // async hydrate resolves — the hook forwards it synchronously right
        // after beginConversation. In that window the hint's prune ran against
        // an empty reducer, so honor the replacement boundary here too: skip
        // any journaled turn at/after it except the replacement turn itself,
        // otherwise a superseded turn whose row main hasn't dropped yet would
        // resurface. If only the pending index is known, skip the whole
        // boundary until the concrete replacement turn id arrives via the live
        // subscription path. Without a pending hint this is a no-op.
        const isAtOrAfterReplacementBoundary = this.activeTurnIndexHint !== null &&
          activeTurnIndex !== null &&
          activeTurnIndex >= this.activeTurnIndexHint
        const isKnownReplacementTurn = this.activeTurnIdHint !== null &&
          turn.turnId === this.activeTurnIdHint
        if (isAtOrAfterReplacementBoundary && !isKnownReplacementTurn) {
          continue
        }
        for (const event of turn.events) events.push(event)
        if (turn.end) latestEnd = turn.end
      }
      // The bounded journal is one snapshot. Reduce its ordered events together
      // and project directly from the retained state before any subsequent apply.
      if (events.length) {
        this.updateAgentRunsFromReducer(this.reducer.applyRetained(events, { isStreaming: false }))
        this.commit()
      }

      // Discover the live turn to attach to from this surface's own session,
      // so we never render another session's run for the same conversation.
      // Without a session, rely on the host-pushed activeTurnId hint instead
      // of an unscoped query.
      const scopedSessionId = this.sessionId
      if (scopedSessionId) {
        const active = (await api.activeTurnForConversation({
          conversationId: chatId,
          sessionId: scopedSessionId,
        })) as BrowserShellChatTurnActiveForConversationResponse | undefined
        if (this.isStale(token) || this.sessionId !== scopedSessionId) return
        if (active?.ok && active.turnId) {
          const activeTurnIndex = normalizeTurnIndex(active.activeTurnIndex)
          if (activeTurnIndex !== null) {
            const pruned = this.recordTurnIndex(active.turnId, activeTurnIndex, { prune: true })
            if (pruned) this.commit()
          }
          this.discoveredTurnId = active.turnId
          this.reconcileSubscription()
        } else if (latestEnd) {
          this.setEnd(latestEnd)
        }
      } else if (latestEnd) {
        this.setEnd(latestEnd)
      }
    } catch (error) {
      if (!this.isStale(token)) {
        const reason = chatStreamFailureReason(error)
        if (reason === 'HOST_NOT_READY' && typeof document !== 'undefined' && document.visibilityState === 'hidden') {
          // Restored background tabs can outlive the initial host-ready
          // deadline while hidden. Defer hydration until the tab becomes
          // visible instead of reporting a startup failure.
          this.scheduleHydrateOnVisible(chatId, token)
          return
        }
        recordChatDeliveryDiagnostic('stream.hydrate_failed', {
          conversationId: chatId, reason,
        })
      }
      // Hydration is best-effort; live subscription still recovers state.
    }
  }

  private scheduleHydrateOnVisible(chatId: string, token: number): void {
    if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return
    this.cancelDeferredHydrate?.()
    const onVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return
      this.cancelDeferredHydrate?.()
      this.cancelDeferredHydrate = null
      if (!this.isStale(token)) void this.hydrate(chatId, token)
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    this.cancelDeferredHydrate = () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }

  /**
   * Keep a bounded rich projection for the measured virtualizer's current
   * overscan rows. Requests are random-access by transcript turn, so jumping to
   * turn 2 does not hydrate turns 3..50 first. Only one projection request is
   * in flight; newer viewport intent supersedes queued work.
   */
  readonly ensureRichTurns = (
    turnIndexes: readonly number[],
    options: SurfaceRichTurnIntentOptions = {},
  ): Promise<number> => {
    const normalized = [...new Set(turnIndexes
      .map(normalizeTurnIndex)
      .filter((turnIndex): turnIndex is number => turnIndex !== null))]
    // A transient projection failure becomes retryable when the turn leaves
    // and re-enters the rich-render runway. Layout prefetch may keep naming a
    // neighboring turn after it leaves the viewport, so including it here would
    // make a failed turn appear continuously desired and suppress the retry.
    const previouslyDesiredTurnIndexes = new Set(this.desiredViewportTurnIndexes)
    this.desiredViewportTurnIndexes = normalized
    this.desiredViewportTurnIndexSet.clear()
    for (const turnIndex of normalized) this.desiredViewportTurnIndexSet.add(turnIndex)
    const normalizedVisible = options.visibleTurnIndexes === undefined
      ? normalized
      : [...new Set(options.visibleTurnIndexes
          .map(normalizeTurnIndex)
          .filter((turnIndex): turnIndex is number => (
            turnIndex !== null && this.desiredViewportTurnIndexSet.has(turnIndex)
          )))]
    this.desiredVisibleViewportTurnIndexSet.clear()
    for (const turnIndex of normalizedVisible) {
      this.desiredVisibleViewportTurnIndexSet.add(turnIndex)
    }
    this.resetTransientProjectionFailuresForEnteredTurns(normalized, previouslyDesiredTurnIndexes)
    this.viewportProjectionPublicationDeferred = options.deferPublication === true
    this.viewportProjectionIncrementalPublication = options.incrementalPublication === true
    this.updateViewportLayout(options, normalized)
    const evictedPublishedProjection = this.touchViewportProjectionCache(normalized)
    if (evictedPublishedProjection) this.rebuildCombinedProjection()
    if (this.viewportProjectionPublicationDeferred) {
      this.cancelViewportProjectionPublication()
    } else {
      if (this.viewportProjectionIncrementalPublication) {
        this.scheduleViewportProjectionPublication()
      } else if (this.publishAllDesiredViewportProjectionsWithGeometry()) {
        this.rebuildCombinedProjection()
      }
    }
    this.commit()

    return normalized.length ? this.startProjectionPump('viewport') : Promise.resolve(0)
  }

  // Preload only compact geometry. The visible rows own the bounded rich cache.
  readonly preloadLayoutPlans = (
    turnIndexes: readonly number[],
    options: Pick<SurfaceRichTurnIntentOptions, 'layoutWidth' | 'includeAgentRunActions'> = {},
  ): Promise<number> => {
    const normalized = [...new Set(turnIndexes
      .map(normalizeTurnIndex)
      .filter((turnIndex): turnIndex is number => turnIndex !== null))]
    this.desiredLayoutPlanTurnIndexes = normalized
    // Clearing interest stops the serial pump after the in-flight request.
    // It must not change the visible rows' width or action settings.
    if (normalized.length === 0) return Promise.resolve(0)
    this.updateViewportLayout(options)

    return this.viewportLayoutWidth > 0 ? this.startProjectionPump('layout') : Promise.resolve(0)
  }

  private startProjectionPump(lane: ProjectionLane): Promise<number> {
    const pending = this.projectionPumps[lane]
    if (pending) return pending
    const chatId = this.chatId
    const api = this.resolveApi()
    if (!chatId || !api) return Promise.resolve(0)
    const token = this.hydrateToken
    const pump = this.pumpProjections(chatId, token, api, lane).finally(() => {
      if (this.isStale(token)) return
      delete this.projectionPumps[lane]
      // A newer intent may have arrived between the last iteration and finally.
      if (this.nextMissingProjection(lane) !== undefined) void this.startProjectionPump(lane)
    })
    this.projectionPumps[lane] = pump
    return pump
  }

  /**
   * Rebuild deterministic geometry after webfont metrics change. The compact
   * per-turn plans live outside chat-ui's module-level caches, so invalidating
   * only those shared caches would leave already-preloaded rows stale for the
   * rest of the conversation.
   */
  readonly refreshLayoutPlansForFontMetrics = (): void => {
    invalidateChatTurnLayoutCaches()
    this.viewportLayoutPlanCache.clear()
    // Rebuild only the bounded rich runway synchronously so mounted rows keep
    // exact geometry through the font swap. Retain older published plans until
    // the idle preload replaces them; clearing the whole public map here would
    // make a long transcript fall back to estimates all at once.
    for (const turnIndex of this.desiredViewportTurnIndexes) {
      if (!this.viewportRenderSourceCache.has(turnIndex)) {
        const runs = this.viewportAgentRunsByTurnIndex.get(turnIndex)
        if (runs) {
          this.rememberViewportRenderSource(
            turnIndex,
            buildChatTurnRenderSource(runs),
            this.viewportProjectionWeightByTurnIndex.get(turnIndex),
          )
        }
      }
      this.buildViewportLayoutPlan(turnIndex)
    }
    this.publishPreloadedViewportGeometry()
    this.commit()

    if (this.desiredLayoutPlanTurnIndexes.length) void this.startProjectionPump('layout')
  }

  private updateViewportLayout(
    options: Pick<SurfaceRichTurnIntentOptions, 'layoutWidth' | 'includeAgentRunActions'>,
    turnIndexes: readonly number[] = [],
  ): void {
    const width = typeof options.layoutWidth === 'number' && Number.isFinite(options.layoutWidth) && options.layoutWidth > 0
      ? Math.max(1, Math.round(options.layoutWidth))
      : this.viewportLayoutWidth
    const includeActions = options.includeAgentRunActions !== false
    if (width <= 0 || (width === this.viewportLayoutWidth && includeActions === this.viewportLayoutIncludesAgentRunActions)) return
    this.viewportLayoutWidth = width
    this.viewportLayoutIncludesAgentRunActions = includeActions
    this.rebuildViewportLayoutPlans(turnIndexes)
  }

  // Each lane stays serial. Overlap shares fetch, staging and layout work
  // until the turn is ready, even when both lanes request it in the same tick.
  private async pumpProjections(
    chatId: string,
    token: number,
    api: RadiusCoreChatTurnApi,
    lane: ProjectionLane,
  ): Promise<number> {
    let count = 0
    while (!this.isStale(token)) {
      const index = this.nextMissingProjection(lane)
      if (index === undefined) break
      let request = this.viewportProjectionHydrations.get(index)
      if (!request) {
        request = this.prepareProjection(chatId, token, api, index, lane).finally(() => {
          if (this.viewportProjectionHydrations.get(index) === request) {
            this.viewportProjectionHydrations.delete(index)
          }
        })
        this.viewportProjectionHydrations.set(index, request)
      }
      if (await request) count++
    }
    // Keep speculative geometry private until the layout batch completes.
    if (lane === 'layout' && !this.isStale(token) && !this.viewportProjectionPublicationDeferred) {
      this.publishPreloadedViewportGeometry()
      this.commit()
    }
    return count
  }

  private async prepareProjection(
    chatId: string,
    token: number,
    api: RadiusCoreChatTurnApi,
    turnIndex: number,
    lane: ProjectionLane,
  ): Promise<boolean> {
    try {
      if (lane === 'viewport' || !this.viewportRenderSourceCache.has(turnIndex)) {
        const response = (await api.hydrateConversation({
          conversationId: chatId,
          turnIndex,
          projectionOnly: true,
          recentTurnLimit: 1,
          maxEventCount: CHAT_TURN_VIEWPORT_MAX_EVENT_COUNT,
          maxPayloadBytes: CHAT_TURN_VIEWPORT_MAX_PAYLOAD_BYTES,
        })) as BrowserShellChatTurnHydrateResponse | undefined
        if (this.isStale(token) || this.isLocallyHydratedTurn(turnIndex)) return false
        const turn = response?.ok && response.turns.find(turn => turn.activeTurnIndex === turnIndex)
        if (!turn || !turn.agentRuns) {
          if (!response?.ok) this.transientViewportProjectionFailureTurnIndexes.add(turnIndex)
          this.viewportProjectionUnavailableTurnIndexes.add(turnIndex)
          this.commit()
          return false
        }
        if (this.stageViewportProjection(turnIndex, turn)) this.rebuildCombinedProjection()
      }
      if (!this.viewportLayoutPlanCache.has(turnIndex) && this.viewportLayoutWidth > 0) {
        await waitForLayoutPlanBudget()
        if (this.isStale(token) || this.isLocallyHydratedTurn(turnIndex)) return false
        if (!this.viewportLayoutPlanCache.has(turnIndex)) this.buildViewportLayoutPlan(turnIndex)
      }
      this.publishPreparedViewportProjection(turnIndex)
      if (lane === 'viewport' || this.desiredViewportTurnIndexSet.has(turnIndex)) this.commit()
      return true
    } catch {
      if (this.isStale(token) || this.isLocallyHydratedTurn(turnIndex)) return false
      this.transientViewportProjectionFailureTurnIndexes.add(turnIndex)
      this.viewportProjectionUnavailableTurnIndexes.add(turnIndex)
      this.commit()
      return false
    }
  }

  private stageViewportProjection(
    turnIndex: number,
    projectedTurn: HydratedViewportTurn,
  ): boolean {
    this.rememberViewportRenderSource(
      turnIndex,
      buildChatTurnRenderSource(projectedTurn.agentRuns ?? []),
      projectedTurn.projectionRetainedBytesEstimate,
    )
    if (projectedTurn.renderManifest) {
      this.viewportRenderManifestCache.set(turnIndex, projectedTurn.renderManifest)
    }
    if (this.desiredViewportTurnIndexSet.has(turnIndex)) {
      this.viewportAgentRunsByTurnIndex.set(turnIndex, projectedTurn.agentRuns ?? [])
      this.viewportPlanProgressByTurnIndex.set(turnIndex, projectedTurn.planProgress ?? [])
      this.viewportProjectionWeightByTurnIndex.set(
        turnIndex,
        Math.max(
          VIEWPORT_PROJECTION_MIN_WEIGHT_BYTES,
          projectedTurn.projectionRetainedBytesEstimate ?? VIEWPORT_PROJECTION_MIN_WEIGHT_BYTES,
        ),
      )
    }
    return this.touchViewportProjectionCache(this.desiredViewportTurnIndexes)
  }

  private publishPreparedViewportProjection(turnIndex: number): void {
    if (
      !this.desiredViewportTurnIndexSet.has(turnIndex)
      || this.viewportProjectionPublicationDeferred
      || !this.isViewportProjectionReadyToPublish(turnIndex)
    ) {
      return
    }
    if (this.viewportProjectionIncrementalPublication) {
      this.scheduleViewportProjectionPublication()
    } else if (this.publishViewportProjectionWithGeometry(turnIndex)) {
      this.rebuildCombinedProjection()
    }
  }

  private touchViewportProjectionCache(turnIndexes: readonly number[]): boolean {
    let evictedPublishedProjection = false
    for (const turnIndex of turnIndexes) {
      const runs = this.viewportAgentRunsByTurnIndex.get(turnIndex)
      if (!runs) continue
      const plans = this.viewportPlanProgressByTurnIndex.get(turnIndex) ?? []
      this.viewportAgentRunsByTurnIndex.delete(turnIndex)
      this.viewportPlanProgressByTurnIndex.delete(turnIndex)
      this.viewportAgentRunsByTurnIndex.set(turnIndex, runs)
      this.viewportPlanProgressByTurnIndex.set(turnIndex, plans)
      const weight = this.viewportProjectionWeightByTurnIndex.get(turnIndex)
      if (weight !== undefined) {
        this.viewportProjectionWeightByTurnIndex.delete(turnIndex)
        this.viewportProjectionWeightByTurnIndex.set(turnIndex, weight)
      }
    }
    const cacheWeight = (): number => [...this.viewportProjectionWeightByTurnIndex.values()]
      .reduce((total, weight) => total + weight, 0)
    while (
      this.viewportAgentRunsByTurnIndex.size > VIEWPORT_PROJECTION_CACHE_MAX_TURNS
      || cacheWeight() > VIEWPORT_PROJECTION_CACHE_MAX_RETAINED_BYTES
    ) {
      const oldest = [...this.viewportAgentRunsByTurnIndex.keys()]
        .find((turnIndex) => !this.desiredViewportTurnIndexSet.has(turnIndex))
      if (oldest === undefined) break
      this.viewportAgentRunsByTurnIndex.delete(oldest)
      this.viewportPlanProgressByTurnIndex.delete(oldest)
      // Render manifests and deterministic layout plans are compact geometry,
      // not the large rich projection. Keep them for the lifetime of the
      // conversation so revisiting an evicted turn does not fall back to a
      // coarse estimate and shift the prefix-sum scroll model again.
      this.viewportProjectionWeightByTurnIndex.delete(oldest)
      if (this.publishedViewportTurnIndexes.delete(oldest)) {
        evictedPublishedProjection = true
      }
    }
    return evictedPublishedProjection
  }

  private rememberViewportRenderSource(
    turnIndex: number,
    source: ChatTurnRenderSource,
    retainedBytesEstimate: number | undefined,
  ): void {
    this.viewportRenderSourceRetainedBytes -= this.viewportRenderSourceWeightByTurnIndex.get(turnIndex) ?? 0
    this.viewportRenderSourceCache.delete(turnIndex)
    this.viewportRenderSourceWeightByTurnIndex.delete(turnIndex)
    this.viewportRenderSourceCache.set(turnIndex, source)
    const retainedBytes = Math.max(
      VIEWPORT_PROJECTION_MIN_WEIGHT_BYTES,
      retainedBytesEstimate ?? VIEWPORT_PROJECTION_MIN_WEIGHT_BYTES,
    )
    this.viewportRenderSourceWeightByTurnIndex.set(turnIndex, retainedBytes)
    this.viewportRenderSourceRetainedBytes += retainedBytes
    while (
      this.viewportRenderSourceCache.size > VIEWPORT_RENDER_SOURCE_CACHE_MAX_TURNS
      || this.viewportRenderSourceRetainedBytes > VIEWPORT_RENDER_SOURCE_CACHE_MAX_RETAINED_BYTES
    ) {
      const oldest = this.viewportRenderSourceCache.keys().next().value
      if (oldest === undefined) break
      this.viewportRenderSourceRetainedBytes -= this.viewportRenderSourceWeightByTurnIndex.get(oldest) ?? 0
      this.viewportRenderSourceCache.delete(oldest)
      this.viewportRenderSourceWeightByTurnIndex.delete(oldest)
    }
  }

  private buildViewportLayoutPlan(turnIndex: number): boolean {
    const source = this.viewportRenderSourceCache.get(turnIndex)
    if (!source || this.viewportLayoutWidth <= 0) return false
    this.viewportRenderSourceCache.delete(turnIndex)
    this.viewportRenderSourceCache.set(turnIndex, source)
    const weight = this.viewportRenderSourceWeightByTurnIndex.get(turnIndex)
    if (weight !== undefined) {
      this.viewportRenderSourceWeightByTurnIndex.delete(turnIndex)
      this.viewportRenderSourceWeightByTurnIndex.set(turnIndex, weight)
    }
    this.viewportLayoutPlanCache.set(
      turnIndex,
      buildChatTurnLayoutPlanFromSource(source, this.viewportLayoutWidth, {
        includeAgentRunActions: this.viewportLayoutIncludesAgentRunActions,
      }),
    )
    return true
  }

  private isLocallyHydratedTurn(turnIndex: number): boolean {
    return this.rawHydratedTurnIndexes.has(turnIndex) || this.reducedRootTurnIndexes.has(turnIndex)
  }

  private resetTransientProjectionFailuresForEnteredTurns(
    turnIndexes: readonly number[],
    previouslyDesiredTurnIndexes: ReadonlySet<number>,
  ): void {
    for (const turnIndex of turnIndexes) {
      if (
        previouslyDesiredTurnIndexes.has(turnIndex)
        || !this.transientViewportProjectionFailureTurnIndexes.delete(turnIndex)
      ) continue
      this.viewportProjectionUnavailableTurnIndexes.delete(turnIndex)
    }
  }

  /**
   * Expose geometry that was prepared before its row entered the rich runway,
   * while keeping newly prepared geometry for pending runway rows private.
   * Those rows publish their exact plan and rich projection together below.
   */
  private publishPreloadedViewportGeometry(): void {
    const renderManifestDelta = new Map<number, ChatTurnRenderManifest>()
    for (const [turnIndex, renderManifest] of this.viewportRenderManifestCache) {
      const publishable = (
        !this.desiredVisibleViewportTurnIndexSet.has(turnIndex)
        || this.publishedViewportTurnIndexes.has(turnIndex)
        || this.viewportRenderManifestsByTurnIndex.has(turnIndex)
      )
      if (!publishable || this.viewportRenderManifestsByTurnIndex.get(turnIndex) === renderManifest) continue
      renderManifestDelta.set(turnIndex, renderManifest)
    }
    this.viewportRenderManifestsByTurnIndex = publishReadonlyMapDelta(
      this.viewportRenderManifestsByTurnIndex,
      renderManifestDelta,
    )

    const layoutPlanDelta = new Map<number, ChatTurnLayoutPlan>()
    for (const [turnIndex, layoutPlan] of this.viewportLayoutPlanCache) {
      const publishable = (
        !this.desiredVisibleViewportTurnIndexSet.has(turnIndex)
        || this.publishedViewportTurnIndexes.has(turnIndex)
        || this.viewportLayoutPlansByTurnIndex.has(turnIndex)
      )
      if (!publishable || this.viewportLayoutPlansByTurnIndex.get(turnIndex) === layoutPlan) continue
      layoutPlanDelta.set(turnIndex, layoutPlan)
    }
    this.viewportLayoutPlansByTurnIndex = publishReadonlyMapDelta(
      this.viewportLayoutPlansByTurnIndex,
      layoutPlanDelta,
    )
  }

  private rebuildViewportLayoutPlans(turnIndexes: readonly number[] = []): void {
    this.viewportLayoutPlanCache.clear()
    if (this.viewportLayoutWidth <= 0) {
      this.viewportLayoutPlansByTurnIndex = EMPTY_LAYOUT_PLANS
      return
    }
    for (const turnIndex of turnIndexes) this.buildViewportLayoutPlan(turnIndex)
    const publishedPlans = [...this.viewportLayoutPlanCache]
      .filter(([turnIndex]) => this.publishedViewportTurnIndexes.has(turnIndex))
    this.viewportLayoutPlansByTurnIndex = publishedPlans.length > 0
      ? new Map(publishedPlans)
      : EMPTY_LAYOUT_PLANS
  }

  private publishViewportProjectionWithGeometry(turnIndex: number): boolean {
    if (!this.isViewportProjectionReadyToPublish(turnIndex)) return false
    if (this.publishedViewportTurnIndexes.has(turnIndex)) return false

    const renderManifest = this.viewportRenderManifestCache.get(turnIndex)
    if (renderManifest) {
      this.viewportRenderManifestsByTurnIndex = publishReadonlyMapDelta(
        this.viewportRenderManifestsByTurnIndex,
        new Map([[turnIndex, renderManifest]]),
      )
    }
    const layoutPlan = this.viewportLayoutPlanCache.get(turnIndex)
    if (layoutPlan) {
      this.viewportLayoutPlansByTurnIndex = publishReadonlyMapDelta(
        this.viewportLayoutPlansByTurnIndex,
        new Map([[turnIndex, layoutPlan]]),
      )
    }
    this.publishedViewportTurnIndexes.add(turnIndex)
    return true
  }

  private publishAllDesiredViewportProjectionsWithGeometry(): boolean {
    let changed = false
    for (const turnIndex of this.desiredViewportTurnIndexes) {
      changed = this.publishViewportProjectionWithGeometry(turnIndex) || changed
    }
    return changed
  }

  private isViewportProjectionReadyToPublish(turnIndex: number): boolean {
    return this.viewportAgentRunsByTurnIndex.has(turnIndex)
      && (this.viewportLayoutWidth <= 0 || this.viewportLayoutPlanCache.has(turnIndex))
  }

  private scheduleViewportProjectionPublication(): void {
    if (
      this.viewportProjectionPublicationDeferred
      || this.viewportProjectionPublicationTimer !== null
    ) {
      return
    }
    const hasPreparedTurn = this.desiredViewportTurnIndexes.some((turnIndex) => (
      this.isViewportProjectionReadyToPublish(turnIndex)
      && !this.publishedViewportTurnIndexes.has(turnIndex)
    ))
    if (!hasPreparedTurn) return
    this.viewportProjectionPublicationTimer = setTimeout(() => {
      this.viewportProjectionPublicationTimer = null
      if (this.viewportProjectionPublicationDeferred) return
      const nextTurnIndex = this.desiredViewportTurnIndexes.find((turnIndex) => (
        this.isViewportProjectionReadyToPublish(turnIndex)
        && !this.publishedViewportTurnIndexes.has(turnIndex)
      ))
      if (
        nextTurnIndex !== undefined
        && this.publishViewportProjectionWithGeometry(nextTurnIndex)
      ) {
        this.rebuildCombinedProjection()
        this.commit()
      }
      this.scheduleViewportProjectionPublication()
    }, VIEWPORT_PROJECTION_PUBLICATION_INTERVAL_MS)
  }

  private cancelViewportProjectionPublication(): void {
    if (this.viewportProjectionPublicationTimer === null) return
    clearTimeout(this.viewportProjectionPublicationTimer)
    this.viewportProjectionPublicationTimer = null
  }

  private nextMissingProjection(lane: ProjectionLane): number | undefined {
    if (lane === 'layout' && this.viewportLayoutWidth <= 0) return undefined
    const indexes = lane === 'layout' ? this.desiredLayoutPlanTurnIndexes : this.desiredViewportTurnIndexes
    const cache = lane === 'layout' ? this.viewportLayoutPlanCache : this.viewportAgentRunsByTurnIndex
    return indexes.find(index => !this.isLocallyHydratedTurn(index)
      && !cache.has(index) && !this.viewportProjectionUnavailableTurnIndexes.has(index))
  }

  /**
   * Resolve the turn to attach to (guarding against resurrecting an ended turn)
   * and reconcile the live subscription to match: detach when the target is null
   * or changed, attach when it names a new live turn.
   */
  private reconcileSubscription(): void {
    const target = resolveSurfaceActiveTurnId(
      this.activeTurnIdHint,
      this.discoveredTurnId,
      this.endedTurnId,
    )
    if (target === this.activeTurnId) return
    this.teardownSubscription()
    this.activeTurnId = target
    if (this.chatId && target) {
      this.attachTurn(target)
    } else {
      // Detaching can flip isStreaming to false (e.g. the ended guard tripped).
      this.commit()
    }
  }

  private teardownSubscription(): void {
    this.attachEpoch++
    this.activeTurnId = null
    this.offEvents?.()
    this.offEvents = null
    this.offEnd?.()
    this.offEnd = null
    if (this.poll !== null) {
      clearInterval(this.poll)
      this.poll = null
    }
  }

  private attachTurn(turnId: string): void {
    const api = this.resolveApi()
    if (!api) return
    const conversationId = this.chatId
    recordChatDeliveryDiagnostic('stream.attached', { conversationId, turnId })
    const reducer = this.reducer
    const epoch = this.attachEpoch
    const live = (): boolean => this.attachEpoch === epoch
    const sequenceCursor = createContiguousTurnSequenceCursor(
      reducer.getState().events,
      turnId,
    )
    let reading = false
    let finalizing = false
    let pendingLiveEvents: CanonicalRadiusAgentEvent[] = []
    let firstPendingEventAt: number | null = null
    let eventFlushSchedule: CoalescedSchedule | null = null
    // Re-subscribing re-initializes the end state for this attachment.
    this.end = null
    this.commit()

    const takePendingEvents = (): CanonicalRadiusAgentEvent[] => {
      const events = pendingLiveEvents
      pendingLiveEvents = []
      const elapsedMs = firstPendingEventAt === null ? 0 : Date.now() - firstPendingEventAt
      firstPendingEventAt = null
      if (events.length > 0 && elapsedMs >= 5_000) {
        recordChatDeliveryDiagnostic('stream.flush_delayed', {
          conversationId, turnId, elapsedMs, eventCount: events.length, afterSeq: sequenceCursor.afterSeq(),
        })
      }
      return events
    }

    const flushPendingEvents = (publish = true): void => {
      eventFlushSchedule?.cancel()
      eventFlushSchedule = null
      if (!live() || pendingLiveEvents.length === 0) {
        pendingLiveEvents = []
        firstPendingEventAt = null
        return
      }
      const events = takePendingEvents()
      const state = reducer.applyRetained(events, { isStreaming: true })
      this.updateAgentRunsFromReducer(state)
      if (publish) this.commit()
    }

    const applyEvents = (events: CanonicalRadiusAgentEvent[]): void => {
      if (!live() || events.length === 0) return
      const hasSequenceGap = sequenceCursor.observe(events)
      if (pendingLiveEvents.length === 0) firstPendingEventAt = Date.now()
      pendingLiveEvents.push(...events)
      if (!eventFlushSchedule) {
        eventFlushSchedule = scheduleCoalesced(flushPendingEvents)
      }
      if (hasSequenceGap) {
        recordChatDeliveryDiagnostic('stream.sequence_gap', {
          conversationId, turnId, afterSeq: sequenceCursor.afterSeq(), eventCount: events.length,
        })
        void backfill()
      }
    }

    let hiddenBackfillTimeoutCount = 0
    const backfill = async (liveEnd?: BrowserShellChatEndPayload): Promise<void> => {
      // A live end is sent after the journal commits. It needs one fresh
      // read, even if an older poll is still in flight. Only that final read
      // may detach the subscription once we have received the end.
      if (!live() || finalizing || (reading && !liveEnd)) return
      reading = true
      finalizing = !!liveEnd
      const afterSeq = sequenceCursor.afterSeq()
      let end = liveEnd
      let progressed = false
      const failure = liveEnd ? 'stream.final_backfill_failed' : 'stream.backfill_failed'
      try {
        const response = (await api.resumeTurn({ turnId, afterSeq })) as BrowserShellChatTurnResumeResponse | undefined
        if (!live()) return
        if (response?.ok) {
          hiddenBackfillTimeoutCount = 0
          applyEvents(response.events)
          progressed = sequenceCursor.afterSeq() > afterSeq
          end ??= response.end
        } else {
          recordChatDeliveryDiagnostic(failure, { conversationId, turnId, afterSeq, reason: 'rejected' })
        }
      } catch (error) {
        if (!live()) return
        const reason = chatStreamFailureReason(error)
        const hiddenTimeout = !liveEnd && reason === 'REQUEST_TIMEOUT'
          && typeof document !== 'undefined' && document.visibilityState === 'hidden'
        hiddenBackfillTimeoutCount = hiddenTimeout ? hiddenBackfillTimeoutCount + 1 : 0
        if (!hiddenTimeout || hiddenBackfillTimeoutCount >= 2) {
          recordChatDeliveryDiagnostic(failure, { conversationId, turnId, afterSeq, reason })
        }
      }
      if (!live() || (finalizing && !liveEnd)) return
      reading = false
      if (end) {
        flushPendingEvents(false)
        this.markEnded(turnId, end)
      } else if (progressed && sequenceCursor.hasGap()) {
        // No-progress gaps wait for the poll so an incomplete journal cannot spin.
        void backfill()
      }
    }

    const offEvents = api.onTurnEvents(turnId, (payload) => {
      const parsed = asEventsPayload(payload)
      if (parsed && parsed.events.length > 0) applyEvents(parsed.events)
    })
    this.offEvents = () => {
      offEvents()
      eventFlushSchedule?.cancel()
      eventFlushSchedule = null
      // Events already received for this turn are journaled facts; a teardown
      // (hint change, end, conversation switch) must not throw them away just
      // because the coalesced flush had not run yet. In a hidden document the
      // flush could trail receipt by up to a second, and dropping that batch is
      // how a completed reply ended up missing its last sentences on return.
      if (pendingLiveEvents.length > 0) {
        const events = takePendingEvents()
        const state = reducer.applyRetained(events, { isStreaming: true })
        this.updateAgentRunsFromReducer(state)
      }
    }
    this.offEnd = api.onTurnEnd(turnId, (payload) => {
      const parsed = asEndPayload(payload)
      if (parsed) void backfill(parsed)
    })
    void backfill()
    this.poll = setInterval(() => { void backfill() }, RESUME_POLL_INTERVAL_MS)
  }

  /**
   * Record a turn's end. Marking it ended flips {@link resolveSurfaceActiveTurnId}
   * to null, so reconciling tears the subscription + poll down and prevents the
   * stopped turn from re-attaching.
   */
  private markEnded(turnId: string, endPayload: BrowserShellChatEndPayload): void {
    recordChatDeliveryDiagnostic('stream.ended', { conversationId: this.chatId, turnId })
    this.endedTurnId = turnId
    this.end = endPayload
    // Only the current attachment can call markEnded. Reconciliation
    // detaches that turn and publishes the final batch and end together.
    this.reconcileSubscription()
  }

  private setEnd(end: BrowserShellChatEndPayload): void {
    // A late history response must not settle a newer attachment or replace
    // a terminal payload already received from the live stream.
    if (this.activeTurnId || this.endedTurnId) return
    this.end = end
    this.commit()
  }

  private recordTurnIndex(
    turnId: string,
    turnIndex: number,
    options: { prune: boolean },
  ): boolean {
    const previous = this.turnIndexByTurnId.get(turnId)
    this.turnIndexByTurnId.set(turnId, turnIndex)
    if (!options.prune || previous === turnIndex) return false
    return this.pruneFromTurnIndex(turnIndex, turnId)
  }

  private pruneFromTurnIndex(replaceFromTurnIndex: number, replacementTurnId: string): boolean {
    const state = this.reducer.getState()
    const retainedEvents = state.events.filter((event) => {
      const eventTurnIndex = this.turnIndexByTurnId.get(event.turnId)
      // The stream can beat its index hint. Keep the replacement's own
      // events, even though their newly recorded index is at the boundary.
      return event.turnId === replacementTurnId || eventTurnIndex === undefined || eventTurnIndex < replaceFromTurnIndex
    })
    const retainedTurnIds = new Set(retainedEvents.map((event) => event.turnId))
    const prunedEvents = retainedEvents.length !== state.events.length
    let changed = prunedEvents || retainedTurnIds.has(replacementTurnId)

    for (const [turnId, turnIndex] of this.turnIndexByTurnId) {
      if (turnId === replacementTurnId) continue
      if (turnIndex >= replaceFromTurnIndex || !retainedTurnIds.has(turnId)) {
        this.turnIndexByTurnId.delete(turnId)
        changed = true
      }
    }
    for (const turnIndex of [...this.rawHydratedTurnIndexes]) {
      if (turnIndex >= replaceFromTurnIndex) this.rawHydratedTurnIndexes.delete(turnIndex)
    }
    for (const turnIndex of [...this.viewportAgentRunsByTurnIndex.keys()]) {
      if (turnIndex < replaceFromTurnIndex) continue
      this.viewportAgentRunsByTurnIndex.delete(turnIndex)
      this.viewportPlanProgressByTurnIndex.delete(turnIndex)
      this.viewportProjectionWeightByTurnIndex.delete(turnIndex)
      this.publishedViewportTurnIndexes.delete(turnIndex)
      changed = true
    }
    for (const turnIndex of [...this.viewportRenderManifestCache.keys()]) {
      if (turnIndex < replaceFromTurnIndex) continue
      this.viewportRenderManifestCache.delete(turnIndex)
      changed = true
    }
    for (const turnIndex of [...this.viewportRenderSourceCache.keys()]) {
      if (turnIndex < replaceFromTurnIndex) continue
      this.viewportRenderSourceRetainedBytes -= this.viewportRenderSourceWeightByTurnIndex.get(turnIndex) ?? 0
      this.viewportRenderSourceCache.delete(turnIndex)
      this.viewportRenderSourceWeightByTurnIndex.delete(turnIndex)
      changed = true
    }
    for (const turnIndex of [...this.viewportLayoutPlanCache.keys()]) {
      if (turnIndex < replaceFromTurnIndex) continue
      this.viewportLayoutPlanCache.delete(turnIndex)
      changed = true
    }
    const retainedPublishedRenderManifests = [...this.viewportRenderManifestsByTurnIndex]
      .filter(([turnIndex]) => turnIndex < replaceFromTurnIndex)
    this.viewportRenderManifestsByTurnIndex = retainedPublishedRenderManifests.length > 0
      ? new Map(retainedPublishedRenderManifests)
      : EMPTY_RENDER_MANIFESTS
    const retainedPublishedLayoutPlans = [...this.viewportLayoutPlansByTurnIndex]
      .filter(([turnIndex]) => turnIndex < replaceFromTurnIndex)
    this.viewportLayoutPlansByTurnIndex = retainedPublishedLayoutPlans.length > 0
      ? new Map(retainedPublishedLayoutPlans)
      : EMPTY_LAYOUT_PLANS
    this.turnIndexByTurnId.set(replacementTurnId, replaceFromTurnIndex)

    if (!changed) return false

    if (prunedEvents) {
      this.reducer.reset()
      this.updateAgentRunsFromReducer(this.reducer.applyRetained(retainedEvents, { isStreaming: false }))
    } else {
      this.updateAgentRunsFromReducer(state)
    }
    return true
  }

  private updateAgentRunsFromReducer(state: Readonly<radiusEventReducerModule.RadiusAgentEventReducerState>): void {
    const projected = projectAgentRunsWithTurnMetadata(
      state.agentRuns,
      this.reducer,
      this.turnIndexByTurnId,
      this.reducedRunsById,
    )
    this.reducedAgentRuns = projected.runs
    this.reducedRunsById = projected.cache
    this.reducedPlanProgress = state.planProgress
    this.rebuildCombinedProjection()
  }

  private rebuildCombinedProjection(): void {
    this.reducedRootTurnIndexes.clear()
    for (const run of this.reducedAgentRuns) {
      if (run.origin !== 'agent') this.reducedRootTurnIndexes.add(run.turnIndex)
    }
    const viewportRuns: AgentRunEntry[] = []
    for (const [turnIndex, runs] of this.viewportAgentRunsByTurnIndex) {
      if (!this.publishedViewportTurnIndexes.has(turnIndex)) continue
      for (const run of runs) {
        if (!this.reducedRootTurnIndexes.has(run.turnIndex)) viewportRuns.push(run)
      }
    }
    // Array.sort is stable. Keep agent-initiated runs adjacent to their
    // parent without allocating a wrapper per run on each streaming commit.
    const turnOrder = (run: AgentRunEntry) => run.origin === 'agent'
      ? run.parentTurnIndex ?? run.turnIndex
      : run.turnIndex
    const runs = [...viewportRuns, ...this.reducedAgentRuns].sort((a, b) => turnOrder(a) - turnOrder(b))
    // Journal backfill can replay an already-published live batch.
    if (!sameEntries(this.agentRuns, runs)) this.agentRuns = runs

    const planProgressByKey = new Map<string, RadiusReducedPlanProgress>()
    for (const [turnIndex, progressEntries] of this.viewportPlanProgressByTurnIndex) {
      if (!this.publishedViewportTurnIndexes.has(turnIndex)) continue
      for (const progress of progressEntries) {
        planProgressByKey.set(`${progress.turnId}:${progress.key}`, progress)
      }
    }
    for (const progress of this.reducedPlanProgress) {
      planProgressByKey.set(`${progress.turnId}:${progress.key}`, progress)
    }
    const plans = [...planProgressByKey.values()]
    if (!sameEntries(this.planProgress, plans)) this.planProgress = plans
  }

  private commit(): void {
    const isStreaming = isSurfaceStreaming(this.activeTurnId, this.end)
    const prev = this.store.getSnapshot()
    const unavailable = this.viewportProjectionUnavailableTurnIndexes.size
      ? [...new Set([...this.desiredViewportTurnIndexes, ...this.desiredLayoutPlanTurnIndexes])]
          .filter(index => this.viewportProjectionUnavailableTurnIndexes.has(index))
      : []
    const viewportProjectionUnavailableTurnIndexes = sameEntries(prev.viewportProjectionUnavailableTurnIndexes, unavailable)
      ? prev.viewportProjectionUnavailableTurnIndexes : unavailable
    if (
      prev.agentRuns === this.agentRuns &&
      prev.planProgress === this.planProgress &&
      prev.viewportRenderManifestsByTurnIndex === this.viewportRenderManifestsByTurnIndex &&
      prev.viewportLayoutPlansByTurnIndex === this.viewportLayoutPlansByTurnIndex &&
      prev.viewportProjectionUnavailableTurnIndexes === viewportProjectionUnavailableTurnIndexes &&
      prev.isStreaming === isStreaming &&
      prev.endedTurnId === this.endedTurnId &&
      prev.end === this.end
    ) {
      return
    }
    this.store.setState({
      agentRuns: this.agentRuns,
      planProgress: this.planProgress,
      viewportRenderManifestsByTurnIndex: this.viewportRenderManifestsByTurnIndex,
      viewportLayoutPlansByTurnIndex: this.viewportLayoutPlansByTurnIndex,
      viewportProjectionUnavailableTurnIndexes,
      isStreaming,
      endedTurnId: this.endedTurnId,
      end: this.end,
    })
  }
}
