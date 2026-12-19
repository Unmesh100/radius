/** Coordinates viewport state, scroll following and the mounted turn window. */
import * as React from 'react'
import clsx from 'clsx'
import { Box } from 'lucide-react'
import type { AgentEventItem, AgentRunEntry } from '@inspector/chat-core'
import { useTranscriptRuns } from '../hooks/useTranscriptRuns'
import { useAgentItemAnimationState } from '../hooks/useAgentItemAnimationState'
import { TranscriptLayoutAnimationContext } from '../contexts/TranscriptLayoutAnimationContext'
import { ChatEmptyState } from './ChatEmptyState'
import { invalidateChatTurnLayoutCaches } from './chatTurnDeterministicLayout'
import { AgentStreamingContext, type AgentStreamingContextValue } from '../contexts/AgentStreamingContext'
import { ChatMessageEditingContext, type ChatMessageEditingState } from '../contexts/ChatMessageEditingContext'
import { UndoBaselineContext, type UndoBaseline } from '../contexts/UndoBaselineContext'
import { UserMessageEditingStateContext, type UserMessageEditingState } from '../contexts/UserMessageEditingStateContext'
import type { ChatTranscriptUserEntry } from '../contexts/ChatTranscriptUserEntry'
import { computePlanningStatusOverride } from '../helpers/computePlanningStatusOverride'
import type { SessionLifecycleLike } from '../UserMessage/UserMessage.types'
import { setUserMessageEditingState } from './chatEditingStateCache'
import { expandInterleavedWorkInArrivalOrder } from './interleavedWorkOrder'
import { useChatRowLayout } from './useChatRowLayout'
import { createTranscriptDisplayTurns } from './transcriptDisplayTurn'
import {
  ChatVirtualAnchorCorrectionGuard,
  DEFAULT_CHAT_TURN_OVERSCAN_PX,
  findChatVirtualPrefetchRange,
  findChatVirtualVisibleRange,
  resolveChatVirtualAnchorScrollTop,
  type ChatVirtualLayoutSnapshot,
  type ChatVirtualMeasuredHeightSnapshot,
  type ChatVirtualMeasurementSnapshot,
  type ChatVirtualRow,
} from './chatTurnVirtualization'
import { useLastChatFileChanges, type ChatFileChangeSummaryActionContext } from './ChatFileChangesSummary'
import { type ChatVirtualRowMeasureOptions, ChatVirtualMeasuredRow } from './ChatVirtualMeasuredRow'
import {
  type TurnGroup,
  MIN_MEASURED_TURN_GROUP_HEIGHT_PX,
  estimateAgentItemHeight,
  estimateProjectionPlaceholderHeight,
  estimateTurnGroupHeight,
  turnGroupMeasurementIdentity,
  prepareTurnGroup,
  mergeAgentRunIntoTurn,
} from './chatTranscriptLayout'
import {
  measureTurnGroupElementHeight,
  areTranscriptEntriesShallowEqual,
  MemoizedTurnGroupContent,
} from './ChatTranscriptTurn'
import { isDocumentHidden } from '../helpers/isDocumentHidden'

export { agentItemMeasurementIdentity } from './chatTranscriptLayout'
export { collectChatFileChanges, type ChatFileChangeSummaryActionContext, type ChatFileChangeSummaryFile } from './ChatFileChangesSummary'

// ----------------------------------------------------------------------------
// Public API
// ----------------------------------------------------------------------------

export interface ChatScrollableTranscriptUserMessageRenderArgs {
  index: number
  isDimmed: boolean
  dimOpacity: number
  visualStyle: 'default' | 'inline-start'
  copyText?: string
  getCopyText?: () => string | undefined
}

export interface ChatTranscriptModelChangeEvent {
  key: string
  beforeUserMessageKey: string
  fromModelLabel: string
  toModelLabel: string
}

export interface ChatVirtualTurnRangeIntent {
  /** Exact viewport rows, excluding mounted and data-only overscan. */
  visibleTurnIndexes: readonly number[]
  /** Directional data runway to prepare; this is not the mounted DOM window. */
  prefetchTurnIndexes: readonly number[]
  direction: 'up' | 'down' | 'idle'
  isScrolling: boolean
  layoutWidth: number
  includeAgentRunActions: boolean
}

export interface ChatScrollableTranscriptProps<TUser extends ChatTranscriptUserEntry = ChatTranscriptUserEntry> {
  userMessageEntries: TUser[]
  agentRunEntries: AgentRunEntry[]
  modelChangeEvents?: readonly ChatTranscriptModelChangeEvent[]
  /** Render the host-specific UserMessage for one entry. */
  renderUserMessage: (entry: TUser, args: ChatScrollableTranscriptUserMessageRenderArgs) => React.ReactNode
  /** Render one agent item (tool, assistant text, thinking, system, etc.). */
  renderAgentItem: (item: AgentEventItem, isLast: boolean) => React.ReactNode
  /** Optional override for the empty state. Defaults to `<ChatEmptyState />`. */
  renderEmptyState?: () => React.ReactNode

  suppressEmptyState?: boolean
  visualStyle?: 'default' | 'inline-start'
  isAwaitingAgentEvent?: boolean
  isStreaming?: boolean
  isCompacting?: boolean
  sessionLifecycle?: SessionLifecycleLike
  scrollToBottomOnMount?: boolean
  onUndoFileChanges?: (context: ChatFileChangeSummaryActionContext) => void | Promise<void>
  onReviewFileChanges?: (context: ChatFileChangeSummaryActionContext) => void | Promise<void>
  fileChangeSummaryActionsDisabled?: boolean
  suppressAgentRunCopyButton?: boolean
  /**
   * Render only the most recent turn groups. Intended for hidden/background
   * chat surfaces where state should stay fresh but historical markdown/tool
   * rows should not keep reconciling on every stream tick.
   */
  renderWindow?: {
    maxTurnGroups: number
    label?: string
  }
  /**
   * Apply `content-visibility: auto` to historical turn groups. Keep this on
   * for large/background transcripts, but disable it for a foreground window
   * that is already bounded by hydration: estimated heights otherwise change
   * under the user's scroll gesture as agent bodies become visible.
   */
  containOffscreenTurnGroups?: boolean
  /**
   * Mount only turn groups inside the viewport overscan window. Unlike CSS
   * containment this releases off-screen React/DOM subtrees while preserving
   * their measured height and the reader's exact logical scroll anchor.
   */
  virtualizeTurnGroups?: {
    overscanPx?: number
    /**
     * Reports the transcript turn indexes intersecting the viewport. Callers
     * can hydrate rich historical primitives for those rows (and optionally
     * prefetch their neighbors) without retaining the full event journal.
     */
    onVisibleTurnIndexesChange?: (intent: ChatVirtualTurnRangeIntent) => void
  }
  /**
   * Keep turn structure mounted while replacing agent bodies with cheap
   * placeholders. Intended for hidden/background chat surfaces: state can keep
   * updating, but hidden panes do not parse streaming markdown on every tick.
   */
  suspendAgentContent?: {
    placeholderMinHeight?: string
  }
}

// ----------------------------------------------------------------------------
// Internal types
// ----------------------------------------------------------------------------

type TranscriptScrollAnchor =
  | { kind: 'bottom' }
  | { kind: 'turn'; key: string; offsetTop: number }

interface TranscriptLayoutContinuityState {
  renderWindowTurnCount: number | null
  agentContentSuspended: boolean
}

const EMPTY_MODEL_CHANGE_EVENTS: readonly ChatTranscriptModelChangeEvent[] = []
const EMPTY_INTRA_TURN_USER_ENTRIES: readonly never[] = []
const MIN_RENDER_WINDOW_TURN_GROUPS = 1
const OFFSCREEN_TURN_GROUP_FALLBACK_HEIGHT_PX = 448
const DEFAULT_SUSPENDED_AGENT_PLACEHOLDER_MIN_HEIGHT = '10rem'

type ChatVirtualViewport = {
  scrollTop: number
  height: number
  width: number
}

const INITIAL_CHAT_VIRTUAL_VIEWPORT: ChatVirtualViewport = {
  scrollTop: 0,
  height: 0,
  width: 0,
}

type ChatVirtualScrollActivity = {
  direction: ChatVirtualTurnRangeIntent['direction']
  isScrolling: boolean
  /** Number of viewport lengths to prepare in the active direction. */
  runwayViewports: number
}

const CHAT_VIRTUAL_SCROLL_SETTLE_MS = 120
const CHAT_VIRTUAL_MIN_RUNWAY_VIEWPORTS = 3
const CHAT_VIRTUAL_MAX_RUNWAY_VIEWPORTS = 8
const CHAT_VIRTUAL_TRAILING_RUNWAY_VIEWPORTS = 1
const CHAT_VIRTUAL_IDLE_RUNWAY_VIEWPORTS = 2

const WORKED_DISCLOSURE_ANCHOR_MS = 250

function ModelChangeDivider({
  event,
  visualStyle,
}: {
  event: ChatTranscriptModelChangeEvent
  visualStyle: 'default' | 'inline-start'
}) {
  return (
    <div
      data-chat-model-change-event="true"
      className={clsx(
        visualStyle === 'inline-start' ? 'px-0 py-4' : 'px-2 py-3',
        'flex items-center gap-3 text-[13px] leading-none text-neutral-500 dark:text-neutral-400',
      )}
      aria-label={`Model changed from ${event.fromModelLabel} to ${event.toModelLabel}`}
    >
      <div className="h-px min-w-0 flex-1 bg-neutral-200 dark:bg-neutral-800" />
      <div className="flex shrink-0 items-center gap-1.5">
        <Box className="size-4" strokeWidth={1.75} aria-hidden="true" />
        <span>
          Model changed from {event.fromModelLabel} to {event.toModelLabel}.
        </span>
      </div>
      <div className="h-px min-w-0 flex-1 bg-neutral-200 dark:bg-neutral-800" />
    </div>
  )
}

function resolveRenderWindowTurnCount(renderWindow: ChatScrollableTranscriptProps['renderWindow']): number | null {
  const maxTurnGroups = Math.floor(Number(renderWindow?.maxTurnGroups))
  if (!Number.isFinite(maxTurnGroups) || maxTurnGroups < MIN_RENDER_WINDOW_TURN_GROUPS) {
    return null
  }
  return maxTurnGroups
}

// ----------------------------------------------------------------------------
// Scroll helpers
// ----------------------------------------------------------------------------

/** At (or within sub-pixel rounding of) the true scroll end: always rejoin. */
const HARD_BOTTOM_PX = 2
/** Upper bound for the visual-bottom zone, whatever the layout reports. */
const MAX_VISUAL_BOTTOM_ZONE_PX = 64
/**
 * Downward travel since follow mode broke that counts as a deliberate return
 * to the bottom. Keeps trackpad jitter (a 1px settle after scrolling up) from
 * re-arming follow mode while the user is still reading the tail.
 */
const REJOIN_MIN_DOWNWARD_TRAVEL_PX = 16

function isAtBottom(container: HTMLElement): boolean {
  const threshold = 50
  return container.scrollHeight - container.scrollTop - container.clientHeight <= threshold
}

function getDistanceFromBottom(container: HTMLElement): number {
  return container.scrollHeight - container.scrollTop - container.clientHeight
}

/**
 * How far above the true scroll end the transcript still *looks* scrolled to
 * the bottom. The host reserves `--chat-transcript-bottom-inset` of bottom
 * padding and, when the composer floats over the transcript, publishes how much
 * of that padding it covers as `--chat-transcript-bottom-occlusion`. Whatever
 * padding remains visible is breathing room: anywhere inside it the last line
 * still sits fully above the composer, so the user reads it as "the bottom".
 */
function getVisualBottomZonePx(container: HTMLElement): number {
  if (typeof window === 'undefined') return HARD_BOTTOM_PX
  const style = window.getComputedStyle(container)
  const paddingBottom = Number.parseFloat(style.paddingBottom)
  if (!Number.isFinite(paddingBottom)) return HARD_BOTTOM_PX
  const occlusion = Number.parseFloat(style.getPropertyValue('--chat-transcript-bottom-occlusion'))
  const visiblePadding = paddingBottom - (Number.isFinite(occlusion) ? occlusion : 0)
  return Math.min(MAX_VISUAL_BOTTOM_ZONE_PX, Math.max(HARD_BOTTOM_PX, visiblePadding))
}

/**
 * Pin the transcript to its maximum scroll offset without first reading
 * `scrollHeight`.
 *
 * Historical turn groups use `content-visibility: auto`. When a row mounts, Blink can have a dirty descendant behind that display lock;
 * reading the outer container's `scrollHeight` from the mutation observer's
 * animation frame then forces a full subtree layout and trips
 * LayoutObject::AssertSubtreeIsLaidOut in DCHECK builds. The scrollTop setter
 * clamps an oversized finite value to the same bottom offset without the
 * eager CSSOM layout read.
 */
function scrollTranscriptToBottom(container: HTMLElement): void {
  container.scrollTop = Number.MAX_SAFE_INTEGER
}

function getTurnGroupKeyFromElement(element: HTMLElement): string | null {
  const messageKey = element.dataset.messageKey
  return messageKey?.startsWith('user-') ? messageKey.slice('user-'.length) : null
}

function getTurnGroupElementTop(container: HTMLElement, element: HTMLElement): number {
  const containerRect = container.getBoundingClientRect()
  const elementRect = element.getBoundingClientRect()
  return elementRect.top - containerRect.top + container.scrollTop
}

function readTranscriptScrollAnchor(container: HTMLElement): TranscriptScrollAnchor | null {
  if (isAtBottom(container)) return { kind: 'bottom' }

  const containerRect = container.getBoundingClientRect()
  let closestBeforeViewport: { key: string; top: number } | null = null

  for (const element of container.querySelectorAll<HTMLElement>('[data-chat-turn-group="true"]')) {
    const key = getTurnGroupKeyFromElement(element)
    if (!key) continue

    const elementRect = element.getBoundingClientRect()
    if (elementRect.bottom < containerRect.top) {
      closestBeforeViewport = {
        key,
        top: elementRect.top,
      }
      continue
    }

    return {
      kind: 'turn',
      key,
      offsetTop: elementRect.top - containerRect.top,
    }
  }

  return closestBeforeViewport
    ? {
        kind: 'turn',
        key: closestBeforeViewport.key,
        offsetTop: closestBeforeViewport.top - containerRect.top,
      }
    : null
}

function restoreTranscriptScrollAnchor(
  container: HTMLElement,
  anchor: TranscriptScrollAnchor,
): boolean {
  if (anchor.kind === 'bottom') {
    scrollTranscriptToBottom(container)
    return true
  }

  const selectorKey = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(`user-${anchor.key}`)
    : `user-${anchor.key}`.replace(/"/g, '\\"')
  const element = container.querySelector<HTMLElement>(`[data-message-key="${selectorKey}"]`)
  if (!element) {
    return false
  }

  container.scrollTop = getTurnGroupElementTop(container, element) - anchor.offsetTop
  return true
}

function shouldRestoreTranscriptLayoutContinuity(
  previous: TranscriptLayoutContinuityState | null,
  next: TranscriptLayoutContinuityState,
): boolean {
  if (!previous) return false
  return previous.renderWindowTurnCount !== next.renderWindowTurnCount ||
    previous.agentContentSuspended !== next.agentContentSuspended
}

function captureTranscriptScrollAnchor(
  container: HTMLElement,
  anchorRef: React.MutableRefObject<TranscriptScrollAnchor | null>,
  shouldAutoScrollRef: React.MutableRefObject<boolean>,
): void {
  const anchor = readTranscriptScrollAnchor(container)
  anchorRef.current = anchor
  shouldAutoScrollRef.current = anchor?.kind === 'bottom'
}

// ----------------------------------------------------------------------------
// Main component
// ----------------------------------------------------------------------------

export function ChatScrollableTranscript<TUser extends ChatTranscriptUserEntry = ChatTranscriptUserEntry>({
  userMessageEntries,
  agentRunEntries,
  modelChangeEvents = EMPTY_MODEL_CHANGE_EVENTS,
  renderUserMessage,
  renderAgentItem,
  renderEmptyState,
  suppressEmptyState = false,
  visualStyle = 'default',
  isAwaitingAgentEvent = false,
  isStreaming = false,
  isCompacting = false,
  sessionLifecycle,
  scrollToBottomOnMount = false,
  suppressAgentRunCopyButton = false,
  onUndoFileChanges,
  onReviewFileChanges,
  fileChangeSummaryActionsDisabled = false,
  renderWindow,
  suspendAgentContent,
  containOffscreenTurnGroups = true,
  virtualizeTurnGroups,
}: ChatScrollableTranscriptProps<TUser>) {
  const itemAnimations = useAgentItemAnimationState(
    agentRunEntries,
    Boolean(suspendAgentContent),
    expandInterleavedWorkInArrivalOrder,
  )
  const prevUserMessageCountRef = React.useRef<number>(0)
  const firstUserMessageEntranceKeyRef = React.useRef<string | null>(null)
  const prevCountsForUndoBaselineRef = React.useRef<{ user: number; agent: number }>({ user: 0, agent: 0 })
  const turnGroupMeasuredHeightByUserKeyRef = React.useRef<Map<string, number>>(new Map())
  const queuedMeasurementScope = React.useRef<'tail' | 'all' | null>(null)
  const turnGroupMeasurementLifecycleRef = React.useRef(0)
  const changedRowHeights = React.useRef(new Map<string, ChatVirtualMeasuredHeightSnapshot>())
  const virtualRowMeasuredHeightByUserKeyRef = React.useRef<
    Map<string, ChatVirtualMeasuredHeightSnapshot>
  >(new Map())
  // ResizeObserver can report several height changes while the compositor is
  // consuming a wheel gesture. Mutating the prefix-sum model for every report
  // makes React re-render and the anchor effect write scrollTop mid-gesture,
  // which presents as a dropped frame or a jump back down the transcript.
  // Keep the active model immutable while scrolling and reconcile all observed
  // sizes in one commit after scrollend's debounce fires.
  const pendingVirtualRowMeasuredHeightByUserKeyRef = React.useRef<
    Map<string, ChatVirtualMeasuredHeightSnapshot>
  >(new Map())
  // Turn-group heights also feed virtualRows' estimates and background
  // reservations. They must share the virtual measurement settle boundary.
  const pendingTurnGroupMeasuredHeightByUserKeyRef = React.useRef<
    Map<string, ChatVirtualMeasuredHeightSnapshot>
  >(new Map())
  const virtualRowMeasurementSnapshotByUserKeyRef = React.useRef<
    Map<string, ChatVirtualMeasurementSnapshot>
  >(new Map())
  const previousVirtualLayoutRef = React.useRef<Pick<ChatVirtualLayoutSnapshot, 'offsets' | 'rowKeys'> | null>(null)
  const virtualAnchorCorrectionGuardRef = React.useRef<ChatVirtualAnchorCorrectionGuard | null>(null)
  const virtualAnchorSettleRafRef = React.useRef<number | null>(null)
  const virtualViewportSyncRafRef = React.useRef<number | null>(null)
  const lastEmittedVisibleTurnIntentRef = React.useRef<{
    callback: NonNullable<NonNullable<ChatScrollableTranscriptProps<TUser>['virtualizeTurnGroups']>['onVisibleTurnIndexesChange']>
    signature: string
  } | null>(null)
  const deferredVisibleTurnIntentRef = React.useRef<(() => void) | null>(null)
  const virtualScrollSettleTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const virtualScrollSampleRef = React.useRef<{ scrollTop: number; timestamp: number } | null>(null)

  const scrollContainerRef = React.useRef<HTMLDivElement | null>(null)
  const disclosureAnchorRef = React.useRef<{
    element: HTMLElement
    top: number
  } | null>(null)
  const disclosureAnchorTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const shouldAutoScrollRef = React.useRef(true)
  /** User-driven downward scroll distance since follow mode last broke. */
  const downwardTravelSinceDetachRef = React.useRef(0)
  /**
   * Set when follow mode re-arms short of the scroll end while streaming. The
   * streaming loop owns closing that gap with its easing; the bottom snaps
   * (virtual tail layout, mutation observer) hold off until it lands, so the
   * transcript never jumps ahead of the user's gesture.
   */
  const rejoinGlideRef = React.useRef(false)
  const disclosureAnimationsRef = React.useRef(new Set<symbol>())
  const isStreamingRef = React.useRef(isStreaming)
  React.useLayoutEffect(() => {
    isStreamingRef.current = isStreaming
  }, [isStreaming])
  // Match the actual clamped position. A gesture coalesced with a scroll
  // write lands elsewhere and must win, even within the same frame.
  const lastProgrammaticScrollTopRef = React.useRef<number | null>(null)
  const prevScrollTopRef = React.useRef(0)
  // While a continuity restore is settling we re-assert the saved anchor across a
  // few frames: off-screen turns lay out from their intrinsic-size estimate to
  // their real height just after we set `scrollTop`, which would otherwise leave
  // the anchor a few hundred px off. `isRestoringRef` makes the scroll handler
  // ignore these programmatic scrolls so they don't capture a half-settled anchor.
  const isRestoringRef = React.useRef(false)
  const restoreSettleRafRef = React.useRef<number | null>(null)
  const transcriptScrollAnchorRef = React.useRef<TranscriptScrollAnchor | null>(null)
  const showEmptyState = !suppressEmptyState && !userMessageEntries.length && !agentRunEntries.length
  const recordScrollPosition = React.useCallback((container: HTMLElement) => {
    const top = container.scrollTop
    prevScrollTopRef.current = top
    lastProgrammaticScrollTopRef.current = top
  }, [])
  const pinToBottom = React.useCallback((container: HTMLElement) => {
    if (!shouldAutoScrollRef.current || rejoinGlideRef.current) return
    scrollTranscriptToBottom(container)
    recordScrollPosition(container)
    transcriptScrollAnchorRef.current = { kind: 'bottom' }
  }, [recordScrollPosition])
  const stopFollowing = React.useCallback(() => {
    shouldAutoScrollRef.current = false
    downwardTravelSinceDetachRef.current = 0
    rejoinGlideRef.current = false
  }, [])
  const previousLayoutContinuityStateRef = React.useRef<TranscriptLayoutContinuityState | null>(null)
  const cancelTranscriptScrollRestore = React.useCallback(() => {
    if (restoreSettleRafRef.current !== null) {
      cancelAnimationFrame(restoreSettleRafRef.current)
      restoreSettleRafRef.current = null
    }
    isRestoringRef.current = false
  }, [])
  const [measurements, setMeasurements] = React.useState({ history: 0, tail: 0 })
  const publishTurnMeasurements = React.useCallback((scope: 'tail' | 'all') => {
    setMeasurements(previous => ({
      history: scope === 'all' ? previous.history + 1 : previous.history,
      tail: previous.tail + 1,
    }))
  }, [])
  const [virtualRowMeasurementVersion, bumpVirtualRowMeasurementVersion] = React.useState(0)
  const [fontMetricsVersion, bumpFontMetricsVersion] = React.useState(0)
  const virtualViewportRef = React.useRef<ChatVirtualViewport>(INITIAL_CHAT_VIRTUAL_VIEWPORT)
  const [virtualViewport, setVirtualViewport] = React.useState<ChatVirtualViewport>(
    INITIAL_CHAT_VIRTUAL_VIEWPORT,
  )
  const [virtualScrollActivity, setVirtualScrollActivity] = React.useState<ChatVirtualScrollActivity>({
    direction: 'idle',
    isScrolling: false,
    runwayViewports: CHAT_VIRTUAL_IDLE_RUNWAY_VIEWPORTS,
  })
  const virtualScrollActivityRef = React.useRef<ChatVirtualScrollActivity>({
    direction: 'idle',
    isScrolling: false,
    runwayViewports: CHAT_VIRTUAL_IDLE_RUNWAY_VIEWPORTS,
  })
  const virtualizeTurnGroupsEnabled = virtualizeTurnGroups !== undefined
  const virtualizeTurnGroupsEnabledRef = React.useRef(virtualizeTurnGroupsEnabled)
  virtualizeTurnGroupsEnabledRef.current = virtualizeTurnGroupsEnabled

  React.useEffect(() => {
    const fonts = typeof document === 'undefined' ? undefined : document.fonts
    if (!fonts) return undefined
    const refreshFontMetrics = () => {
      invalidateChatTurnLayoutCaches()
      bumpFontMetricsVersion((version) => version + 1)
    }
    fonts.addEventListener('loadingdone', refreshFontMetrics)
    return () => fonts.removeEventListener('loadingdone', refreshFontMetrics)
  }, [])

  const [undoBaseline, setUndoBaseline] = React.useState<UndoBaseline | null>(null)

  const syncVirtualViewport = React.useCallback((container: HTMLElement): boolean => {
    if (!virtualizeTurnGroupsEnabledRef.current) return false
    const next: ChatVirtualViewport = {
      scrollTop: container.scrollTop,
      height: container.clientHeight,
      width: container.clientWidth,
    }
    const previous = virtualViewportRef.current
    if (
      Math.abs(previous.scrollTop - next.scrollTop) <= 0.5
      && Math.abs(previous.height - next.height) <= 0.5
      && Math.abs(previous.width - next.width) <= 0.5
    ) {
      return false
    }
    virtualViewportRef.current = next
    setVirtualViewport(next)
    return true
  }, [])

  const cancelVirtualAnchorSettle = React.useCallback(() => {
    if (virtualAnchorSettleRafRef.current !== null) {
      cancelAnimationFrame(virtualAnchorSettleRafRef.current)
      virtualAnchorSettleRafRef.current = null
    }
  }, [])

  const resetVirtualAnchorCorrectionGuard = React.useCallback((flushDeferred = true) => {
    cancelVirtualAnchorSettle()
    virtualAnchorCorrectionGuardRef.current?.reset()
    if (!flushDeferred || !virtualizeTurnGroupsEnabledRef.current) {
      deferredVisibleTurnIntentRef.current = null
      return
    }
    if (virtualViewportSyncRafRef.current === null) {
      const deferred = deferredVisibleTurnIntentRef.current
      deferredVisibleTurnIntentRef.current = null
      deferred?.()
    }
  }, [cancelVirtualAnchorSettle])

  const scheduleVirtualAnchorGuardReset = React.useCallback(() => {
    cancelVirtualAnchorSettle()
    // Keep the guard active across two quiet frames after a viewport sync so
    // any ResizeObserver or effect-driven geometry bounce still hits it, then
    // clear it so subsequent legitimate layout changes anchor normally.
    virtualAnchorSettleRafRef.current = requestAnimationFrame(() => {
      virtualAnchorSettleRafRef.current = requestAnimationFrame(() => {
        virtualAnchorSettleRafRef.current = null
        virtualAnchorCorrectionGuardRef.current?.reset()
        const deferred = deferredVisibleTurnIntentRef.current
        deferredVisibleTurnIntentRef.current = null
        deferred?.()
      })
    })
  }, [cancelVirtualAnchorSettle])

  const scheduleVirtualViewportSync = React.useCallback((container: HTMLElement) => {
    if (!virtualizeTurnGroupsEnabledRef.current || virtualViewportSyncRafRef.current !== null) return
    virtualViewportSyncRafRef.current = requestAnimationFrame(() => {
      virtualViewportSyncRafRef.current = null
      const liveContainer = scrollContainerRef.current
      const synced = liveContainer
        ? syncVirtualViewport(liveContainer)
        : container.isConnected
          ? syncVirtualViewport(container)
          : false
      if (!synced) {
        const deferred = deferredVisibleTurnIntentRef.current
        deferredVisibleTurnIntentRef.current = null
        deferred?.()
      }
      if (virtualAnchorCorrectionGuardRef.current?.hasHistory) {
        scheduleVirtualAnchorGuardReset()
      }
    })
  }, [scheduleVirtualAnchorGuardReset, syncVirtualViewport])

  const flushPendingTranscriptMeasurements = React.useCallback(() => {
    let turnGroupsChanged = false
    const pendingTurnGroups = pendingTurnGroupMeasuredHeightByUserKeyRef.current
    for (const [key, measurement] of pendingTurnGroups) {
      const currentIdentity = virtualRowMeasurementSnapshotByUserKeyRef.current.get(key)?.measurementIdentity
      if (currentIdentity !== measurement.measurementIdentity) continue
      if (turnGroupMeasuredHeightByUserKeyRef.current.get(key) === measurement.height) continue
      turnGroupMeasuredHeightByUserKeyRef.current.set(key, measurement.height)
      changedRowHeights.current.set(key, measurement)
      turnGroupsChanged = true
    }
    pendingTurnGroups.clear()

    const pendingMeasurements = pendingVirtualRowMeasuredHeightByUserKeyRef.current
    let changed = false
    for (const [key, nextMeasurement] of pendingMeasurements) {
      const currentIdentity = virtualRowMeasurementSnapshotByUserKeyRef.current.get(key)?.measurementIdentity
      if (currentIdentity !== nextMeasurement.measurementIdentity) continue
      const previousMeasurement = virtualRowMeasuredHeightByUserKeyRef.current.get(key)
      if (
        previousMeasurement?.measurementIdentity === nextMeasurement.measurementIdentity
        && previousMeasurement.height === nextMeasurement.height
      ) continue
      virtualRowMeasuredHeightByUserKeyRef.current.set(key, nextMeasurement)
      changedRowHeights.current.set(key, nextMeasurement)
      changed = true
    }
    pendingMeasurements.clear()
    // Both maps are ready before React reconciles the offsets and the anchor.
    if (turnGroupsChanged) publishTurnMeasurements('all')
    if (changed) bumpVirtualRowMeasurementVersion((version) => version + 1)
  }, [publishTurnMeasurements])

  const markVirtualScrollActive = React.useCallback((
    direction: Exclude<ChatVirtualTurnRangeIntent['direction'], 'idle'>,
    velocityPxPerMs: number,
  ) => {
    if (!virtualizeTurnGroupsEnabledRef.current) return
    const runwayViewports = Math.min(
      CHAT_VIRTUAL_MAX_RUNWAY_VIEWPORTS,
      Math.max(
        CHAT_VIRTUAL_MIN_RUNWAY_VIEWPORTS,
        Math.ceil(CHAT_VIRTUAL_MIN_RUNWAY_VIEWPORTS + Math.max(0, velocityPxPerMs) / 1.5),
      ),
    )
    const nextActivity: ChatVirtualScrollActivity = {
      direction,
      isScrolling: true,
      runwayViewports,
    }
    virtualScrollActivityRef.current = nextActivity
    setVirtualScrollActivity((previous) => (
      previous.isScrolling
      && previous.direction === direction
      && previous.runwayViewports === runwayViewports
        ? previous
        : nextActivity
    ))
    if (virtualScrollSettleTimerRef.current !== null) {
      clearTimeout(virtualScrollSettleTimerRef.current)
    }
    virtualScrollSettleTimerRef.current = setTimeout(() => {
      virtualScrollSettleTimerRef.current = null
      virtualScrollSampleRef.current = null
      const idleActivity: ChatVirtualScrollActivity = {
        direction: 'idle',
        isScrolling: false,
        runwayViewports: CHAT_VIRTUAL_IDLE_RUNWAY_VIEWPORTS,
      }
      virtualScrollActivityRef.current = idleActivity
      flushPendingTranscriptMeasurements()
      setVirtualScrollActivity(idleActivity)
    }, CHAT_VIRTUAL_SCROLL_SETTLE_MS)
  }, [flushPendingTranscriptMeasurements])

  React.useEffect(() => () => {
    if (virtualViewportSyncRafRef.current !== null) {
      cancelAnimationFrame(virtualViewportSyncRafRef.current)
      virtualViewportSyncRafRef.current = null
    }
    if (virtualAnchorSettleRafRef.current !== null) {
      cancelAnimationFrame(virtualAnchorSettleRafRef.current)
      virtualAnchorSettleRafRef.current = null
    }
    if (virtualScrollSettleTimerRef.current !== null) {
      clearTimeout(virtualScrollSettleTimerRef.current)
      virtualScrollSettleTimerRef.current = null
    }
    pendingVirtualRowMeasuredHeightByUserKeyRef.current.clear()
    pendingTurnGroupMeasuredHeightByUserKeyRef.current.clear()
    deferredVisibleTurnIntentRef.current = null
  }, [])

  React.useEffect(() => {
    const prev = prevCountsForUndoBaselineRef.current
    const next = { user: userMessageEntries.length, agent: agentRunEntries.length }

    const historyShrank = next.user < prev.user || next.agent < prev.agent
    const historyGrew = next.user > prev.user
    if (undoBaseline && (historyShrank || historyGrew)) {
      setUndoBaseline(null)
    }

    prevCountsForUndoBaselineRef.current = next
  }, [undoBaseline, userMessageEntries.length, agentRunEntries.length])

  // ----- Editing state shared via context -----

  const editingStateMapRef = React.useRef<Map<string, UserMessageEditingState>>(new Map())
  const [, setEditingStateUpdateCounter] = React.useState(0)

  const editingStateContextValue = React.useMemo(
    () => ({
      getEditingState: (messageKey: string) => editingStateMapRef.current.get(messageKey) ?? null,
      setEditingState: (messageKey: string, state: UserMessageEditingState | null) => {
        if (setUserMessageEditingState(editingStateMapRef.current, messageKey, state)) {
          setEditingStateUpdateCounter((prev) => prev + 1)
        }
      },
    }),
    [],
  )

  const requestedRenderWindowTurnCount = React.useMemo(
    () => resolveRenderWindowTurnCount(renderWindow),
    [renderWindow],
  )
  const [renderWindowAnchorCaptured, setRenderWindowAnchorCaptured] = React.useState(
    () => requestedRenderWindowTurnCount !== null,
  )
  const renderWindowTurnCount =
    requestedRenderWindowTurnCount !== null && renderWindowAnchorCaptured
      ? requestedRenderWindowTurnCount
      : null
  React.useLayoutEffect(() => {
    if (requestedRenderWindowTurnCount === null) {
      if (renderWindowAnchorCaptured) setRenderWindowAnchorCaptured(false)
      return
    }

    if (renderWindowAnchorCaptured) return

    const container = scrollContainerRef.current
    if (container) {
      captureTranscriptScrollAnchor(container, transcriptScrollAnchorRef, shouldAutoScrollRef)
      prevScrollTopRef.current = container.scrollTop
    }

    setRenderWindowAnchorCaptured(true)
  }, [renderWindowAnchorCaptured, requestedRenderWindowTurnCount])

  const { topLevel, steering } = React.useMemo(() => {
    const topLevel: TUser[] = []
    const steering: TUser[] = []
    for (const user of userMessageEntries) {
      if (user.delivery === 'steer') steering.push(user)
      else topLevel.push(user)
    }
    topLevel.sort((a, b) => a.turnIndex - b.turnIndex || a.messageIndex - b.messageIndex)
    steering.sort((a, b) => a.messageIndex - b.messageIndex)
    return { topLevel, steering }
  }, [userMessageEntries])

  const hiddenTurnGroupCount = React.useMemo(() => {
    if (renderWindowTurnCount === null || topLevel.length <= renderWindowTurnCount) return 0
    const tailStart = topLevel.length - renderWindowTurnCount
    const anchor = transcriptScrollAnchorRef.current
    const anchorIndex = anchor?.kind === 'turn' ? topLevel.findIndex(user => user.key === anchor.key) : -1
    return anchorIndex < 0 ? tailStart : Math.min(anchorIndex, tailStart)
  }, [renderWindowTurnCount, topLevel])

  const renderWindowSpacerHeight = React.useMemo(() => {
    void measurements.history
    const heights = turnGroupMeasuredHeightByUserKeyRef.current
    let height = 0
    for (let i = 0; i < hiddenTurnGroupCount; i++) {
      height += heights.get(topLevel[i].key) ?? OFFSCREEN_TURN_GROUP_FALLBACK_HEIGHT_PX
    }
    return height
  }, [hiddenTurnGroupCount, topLevel, measurements.history])

  // A settled reply can still change during restoration and final delivery.
  // Keep it separate under the same single-root rules as a streaming reply.
  const { history: groupedRuns, live } = useTranscriptRuns(agentRunEntries, topLevel.at(-1)?.turnIndex)
  const liveTurnId = live?.turnId
  const liveTurnIndex = live?.turnIndex
  const placeholderTurnIndex = isAwaitingAgentEvent || isCompacting || isStreaming
    || sessionLifecycle?.phase === 'preflighting' || sessionLifecycle?.phase === 'submitted'
    ? sessionLifecycle?.activeTurnIndex ?? userMessageEntries.at(-1)?.turnIndex
    : undefined
  const renderedTurnGroups = React.useMemo(() => {
    void fontMetricsVersion
    const displayTurns = createTranscriptDisplayTurns(userMessageEntries, groupedRuns)
    const steersByTurn = new Map<number, TUser[]>()
    for (const user of steering) {
      const turn = liveTurnId && liveTurnIndex !== undefined && user.turnId === liveTurnId
        ? liveTurnIndex : displayTurns.user(user)
      const entries = steersByTurn.get(turn)
      if (entries) entries.push(user)
      else steersByTurn.set(turn, [user])
    }

    // The last message at a given turn owns its runs. Continuations can
    // point far back into history, so resolve their parent by index.
    const groups: TurnGroup<TUser>[] = []
    const byTurn = new Map<number, TurnGroup<TUser>>()
    for (let i = hiddenTurnGroupCount; i < topLevel.length; i++) {
      const userEntry = topLevel[i]
      const group = {
        userEntry,
        intraTurnUserEntries: steersByTurn.get(userEntry.turnIndex) ?? EMPTY_INTRA_TURN_USER_ENTRIES,
      }
      groups.push(group)
      byTurn.set(userEntry.turnIndex, group)
    }
    // Stable sorting keeps the original order of runs sharing a turn.
    for (const entry of [...groupedRuns].sort((a, b) => a.turnIndex - b.turnIndex)) {
      const group = byTurn.get(displayTurns.agent(entry))
      if (group) group.agentItem = mergeAgentRunIntoTurn(group.agentItem, { kind: 'agent', entry })
    }
    if (placeholderTurnIndex !== undefined && placeholderTurnIndex !== liveTurnIndex) {
      const group = byTurn.get(placeholderTurnIndex)
      if (group && !group.agentItem?.entry.items.length) {
        group.agentItem = mergeAgentRunIntoTurn(group.agentItem, {
          kind: 'agent',
          entry: { key: 'pending-agent-run', runId: 'pending', turnIndex: group.userEntry.turnIndex, items: [] },
        })
      }
    }

    return groups.map(group => prepareTurnGroup(group, virtualViewport.width, !suppressAgentRunCopyButton))
  }, [
    topLevel, steering, hiddenTurnGroupCount, userMessageEntries, groupedRuns, liveTurnIndex, liveTurnId,
    placeholderTurnIndex,
    fontMetricsVersion, virtualViewport.width, suppressAgentRunCopyButton,
  ])

  const lastGroup = React.useMemo(() => {
    const group = renderedTurnGroups.at(-1)
    if (!group || !live) return group
    return prepareTurnGroup({
      ...group, agentItem: { kind: 'agent', entry: live },
    }, virtualViewport.width, !suppressAgentRunCopyButton)
  }, [renderedTurnGroups, live, virtualViewport.width, suppressAgentRunCopyButton])

  const modelChangeEventsByUserKey = React.useMemo(() => {
    const eventsByUserKey = new Map<string, ChatTranscriptModelChangeEvent>()
    for (const event of modelChangeEvents) {
      eventsByUserKey.set(event.beforeUserMessageKey, event)
    }
    return eventsByUserKey
  }, [modelChangeEvents])

  const renderedTurnGroupKeysSignature = React.useMemo(
    () => containOffscreenTurnGroups && !virtualizeTurnGroupsEnabled
      ? renderedTurnGroups.map((group) => group.userEntry.key).join('\u001f')
      : null,
    [containOffscreenTurnGroups, virtualizeTurnGroupsEnabled, renderedTurnGroups],
  )
  const buildVirtualRow = React.useCallback((group: TurnGroup<TUser>, isStreamingTail: boolean): ChatVirtualRow => {
    const hasModelChangeDivider = modelChangeEventsByUserKey.has(group.userEntry.key)
    const measurementIdentity = turnGroupMeasurementIdentity(group, hasModelChangeDivider)
    const previousMeasurement = virtualRowMeasurementSnapshotByUserKeyRef.current.get(group.userEntry.key)
    const measuredTurnHeight = (
      previousMeasurement?.measurementIdentity === measurementIdentity || isStreamingTail
    )
      ? turnGroupMeasuredHeightByUserKeyRef.current.get(group.userEntry.key)
      : undefined
    const pendingProjection = group.agentItem?.entry.items.some((item) => (
      item.kind === 'system' && item.details?.projectionPending === true
    )) === true
    const needsAgentPlaceholderGeometry = pendingProjection
      || suspendAgentContent !== undefined
    const fallbackItem = group.agentItem?.entry.items.find((item) => item.kind === 'system'
      && item.details?.projectionPending === true
      && !item.details.projectionPendingRenderManifest
      && !item.details.projectionPendingLayoutPlan)
    const fallbackContentHeight = fallbackItem
      ? estimateAgentItemHeight(fallbackItem, Math.max(32, Math.floor((Math.max(320, virtualViewport.width || 760) - 48) / 8)), false) - 4
      : undefined
    const deterministicHeight = measuredTurnHeight === undefined
      ? isStreamingTail && previousMeasurement
        ? previousMeasurement.estimatedHeight
        : estimateTurnGroupHeight(
          group,
          virtualViewport.width,
          hasModelChangeDivider,
          !suppressAgentRunCopyButton,
        )
      : measuredTurnHeight + (hasModelChangeDivider ? 52 : 0)
    return {
      key: group.userEntry.key,
      estimatedHeight: deterministicHeight,
      dividerHeight: hasModelChangeDivider ? 52 : 0,
      measurementIdentity,
      projectionPlaceholderContentHeight: fallbackContentHeight,
      projectionPlaceholderHeight: needsAgentPlaceholderGeometry
        ? estimateProjectionPlaceholderHeight(
            group,
            virtualViewport.width,
            !suppressAgentRunCopyButton,
          )
        : undefined,
    }
  }, [
    modelChangeEventsByUserKey, virtualViewport.width, suppressAgentRunCopyButton,
    suspendAgentContent,
  ])
  const historyRows = React.useMemo(() => {
    void fontMetricsVersion
    return renderedTurnGroups.slice(0, -1).map(group => buildVirtualRow(group, false))
  }, [renderedTurnGroups, buildVirtualRow, fontMetricsVersion])
  // Streaming text changes more often than its measured size. Keep the
  // prefix sums and scroll anchor stable until the actual row geometry changes.
  const previousTailRow = React.useRef<ChatVirtualRow | undefined>(undefined)
  const tailRow = React.useMemo(() => {
    void measurements.tail
    if (!lastGroup) return undefined
    const next = buildVirtualRow(lastGroup, isStreaming)
    const previous = previousTailRow.current
    return previous && areTranscriptEntriesShallowEqual(previous, next) ? previous : next
  }, [lastGroup, buildVirtualRow, isStreaming, measurements.tail])
  React.useLayoutEffect(() => { previousTailRow.current = tailRow }, [tailRow])
  const { keys: virtualRowKeys, offsets: virtualRowOffsets } = useChatRowLayout(
    historyRows, tailRow, virtualRowMeasurementVersion + measurements.history, changedRowHeights,
    virtualRowMeasuredHeightByUserKeyRef, virtualRowMeasurementSnapshotByUserKeyRef,
  )
  const virtualTotalHeight = virtualRowOffsets.at(renderedTurnGroups.length)
  const shouldRenderVirtualTail = scrollToBottomOnMount
    && shouldAutoScrollRef.current
  const virtualRangeScrollTop = shouldRenderVirtualTail
    ? Math.max(0, virtualTotalHeight - Math.max(1, virtualViewport.height))
    : Math.max(0, virtualViewport.scrollTop)
  // A measurement can move the anchor past the entire overscan before the
  // next viewport sync. Mount around its new position in the same commit.
  // Subsequent measurements in this frame use the last applied scrollTop.
  const previousLayout = previousVirtualLayoutRef.current
  const anchorTop = virtualizeTurnGroupsEnabled && previousLayout
    && !shouldAutoScrollRef.current && !disclosureAnchorRef.current
    && !virtualAnchorCorrectionGuardRef.current?.isTripped
    ? resolveChatVirtualAnchorScrollTop(
        { ...previousLayout, scrollTop: prevScrollTopRef.current },
        virtualRowOffsets,
        virtualRowKeys,
      )
    : null
  const overscan = virtualizeTurnGroups?.overscanPx ?? DEFAULT_CHAT_TURN_OVERSCAN_PX
  const shouldPredictMountedTop = anchorTop !== null
    && Math.abs(anchorTop - virtualRangeScrollTop) > overscan
    && (
      !virtualAnchorCorrectionGuardRef.current
      || virtualAnchorCorrectionGuardRef.current.wouldApply({
        currentScrollTop: prevScrollTopRef.current,
        target: anchorTop,
        rowKeys: virtualRowKeys,
        clamped: false,
      })
    )
  const mountedTop = shouldPredictMountedTop
    ? Math.min(anchorTop, Math.max(0, virtualTotalHeight - virtualViewport.height))
    : virtualRangeScrollTop
  const virtualVisibleRange = virtualizeTurnGroupsEnabled
    ? findChatVirtualVisibleRange(virtualRowOffsets, mountedTop, virtualViewport.height, overscan)
    : {
        startIndex: 0,
        endIndex: renderedTurnGroups.length - 1,
      }
  const lastRunFileChanges = useLastChatFileChanges(
    !suspendAgentContent && virtualVisibleRange.endIndex === renderedTurnGroups.length - 1
      ? lastGroup?.agentItem?.entry.items : undefined,
    isStreaming,
  )
  const virtualTopSpacerHeight = virtualizeTurnGroupsEnabled && virtualVisibleRange.startIndex > 0
    ? virtualRowOffsets.at(virtualVisibleRange.startIndex)
    : 0
  const virtualBottomSpacerHeight = virtualizeTurnGroupsEnabled && virtualVisibleRange.endIndex >= 0
    ? Math.max(0, virtualTotalHeight - virtualRowOffsets.at(virtualVisibleRange.endIndex + 1))
    : 0
  const visibleTurnGroups = renderedTurnGroups
    .slice(virtualVisibleRange.startIndex, virtualVisibleRange.endIndex + 1)
    .map((group, visibleIndex) => {
      const renderedIndex = virtualVisibleRange.startIndex + visibleIndex
      return { group: lastGroup && renderedIndex === renderedTurnGroups.length - 1 ? lastGroup : group, renderedIndex }
    })
  const virtualExactVisibleRange = virtualizeTurnGroupsEnabled
    ? findChatVirtualVisibleRange(
      virtualRowOffsets,
      virtualRangeScrollTop,
      virtualViewport.height,
      0,
    )
    : virtualVisibleRange
  const virtualRunwayPx = Math.max(1, virtualViewport.height) * virtualScrollActivity.runwayViewports
  const virtualTrailingRunwayPx = Math.max(1, virtualViewport.height) * (
    virtualScrollActivity.isScrolling
      ? CHAT_VIRTUAL_TRAILING_RUNWAY_VIEWPORTS
      : CHAT_VIRTUAL_IDLE_RUNWAY_VIEWPORTS
  )
  const virtualPrefetchRange = virtualizeTurnGroupsEnabled
    ? findChatVirtualPrefetchRange(
      virtualRowOffsets,
      virtualRangeScrollTop,
      virtualViewport.height,
      virtualScrollActivity.direction === 'down' ? virtualTrailingRunwayPx : virtualRunwayPx,
      virtualScrollActivity.direction === 'up' ? virtualTrailingRunwayPx : virtualRunwayPx,
    )
    : virtualVisibleRange
  const virtualDataRange = {
    // Data preparation must always cover the mounted DOM overscan even when a
    // zero-height test/bootstrap viewport makes the velocity runway smaller.
    startIndex: Math.min(virtualPrefetchRange.startIndex, virtualVisibleRange.startIndex),
    endIndex: Math.max(virtualPrefetchRange.endIndex, virtualVisibleRange.endIndex),
  }
  const virtualExactVisibleTurnIndexes = renderedTurnGroups
    .slice(virtualExactVisibleRange.startIndex, virtualExactVisibleRange.endIndex + 1)
    .map((group) => group.userEntry.turnIndex)
  const virtualPrefetchBeforeTurnIndexes = renderedTurnGroups
    .slice(virtualDataRange.startIndex, virtualExactVisibleRange.startIndex)
    .map((group) => group.userEntry.turnIndex)
    .reverse()
  const virtualPrefetchAfterTurnIndexes = renderedTurnGroups
    .slice(virtualExactVisibleRange.endIndex + 1, virtualDataRange.endIndex + 1)
    .map((group) => group.userEntry.turnIndex)
  // The projection pump is serial. Put visible rows first, followed by the
  // nearest rows in the active direction, so a far trailing row can never
  // delay the row the user is about to reveal.
  const virtualPrefetchTurnIndexes = virtualScrollActivity.direction === 'down'
    ? [
        ...virtualExactVisibleTurnIndexes,
        ...virtualPrefetchAfterTurnIndexes,
        ...virtualPrefetchBeforeTurnIndexes,
      ]
    : [
        ...virtualExactVisibleTurnIndexes,
        ...virtualPrefetchBeforeTurnIndexes,
        ...virtualPrefetchAfterTurnIndexes,
      ]
  const virtualExactVisibleTurnIndexesSignature = virtualExactVisibleTurnIndexes.join(',')
  const virtualPrefetchTurnIndexesSignature = virtualPrefetchTurnIndexes.join(',')

  React.useEffect(() => {
    const onVisibleTurnIndexesChange = virtualizeTurnGroups?.onVisibleTurnIndexesChange
    if (!virtualizeTurnGroupsEnabled || !onVisibleTurnIndexesChange) {
      lastEmittedVisibleTurnIntentRef.current = null
      deferredVisibleTurnIntentRef.current = null
      return
    }
    const intentSignature = [
      virtualExactVisibleTurnIndexesSignature,
      virtualPrefetchTurnIndexesSignature,
      virtualScrollActivity.direction,
      virtualScrollActivity.isScrolling ? '1' : '0',
      String(virtualViewport.width),
      suppressAgentRunCopyButton ? '0' : '1',
    ].join('|')
    const emit = () => {
      const lastEmitted = lastEmittedVisibleTurnIntentRef.current
      if (
        lastEmitted?.callback === onVisibleTurnIndexesChange
        && lastEmitted.signature === intentSignature
      ) {
        return
      }
      lastEmittedVisibleTurnIntentRef.current = {
        callback: onVisibleTurnIndexesChange,
        signature: intentSignature,
      }
      onVisibleTurnIndexesChange({
        visibleTurnIndexes: virtualExactVisibleTurnIndexes,
        prefetchTurnIndexes: virtualPrefetchTurnIndexes,
        direction: virtualScrollActivity.direction,
        isScrolling: virtualScrollActivity.isScrolling,
        layoutWidth: virtualViewport.width,
        includeAgentRunActions: !suppressAgentRunCopyButton,
      })
    }
    // Wait until a queued viewport sync finishes (or an active oscillation
    // latch settles) before reporting visible turn indexes so a transient
    // layout-vs-scrollTop mismatch cannot bounce host hydration back and forth.
    if (
      virtualViewportSyncRafRef.current !== null
      || virtualAnchorCorrectionGuardRef.current?.isTripped
    ) {
      deferredVisibleTurnIntentRef.current = emit
      return
    }
    deferredVisibleTurnIntentRef.current = null
    emit()
    // Revisit deferred work after every viewport sync, even when the turn
    // ranges are unchanged. The intent signature deduplicates notifications.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    virtualExactVisibleTurnIndexesSignature,
    virtualPrefetchTurnIndexesSignature,
    virtualScrollActivity.direction,
    virtualScrollActivity.isScrolling,
    virtualViewport,
    suppressAgentRunCopyButton,
    virtualizeTurnGroups?.onVisibleTurnIndexesChange,
    virtualizeTurnGroupsEnabled,
  ])

  const restoreDisclosureAnchor = React.useCallback((container: HTMLElement) => {
    const anchor = disclosureAnchorRef.current
    if (!anchor) return false
    if (!anchor.element.isConnected) {
      disclosureAnchorRef.current = null
      return false
    }
    const delta = anchor.element.getBoundingClientRect().top - anchor.top
    if (Math.abs(delta) > 1 / 64) {
      container.scrollTop += delta
      recordScrollPosition(container)
    }
    return true
  }, [recordScrollPosition])

  const handleDisclosureToggle = React.useCallback((element: HTMLElement) => {
    // An explicit toggle is a reading action. Keep the control under the
    // pointer rather than moving the whole work log to follow the answer.
    disclosureAnchorRef.current = {
      element,
      top: element.getBoundingClientRect().top,
    }
    stopFollowing()
    // Publish the new alignment once, before the drawer begins animating.
    bumpVirtualRowMeasurementVersion((version) => version + 1)
    if (disclosureAnchorTimerRef.current !== null) clearTimeout(disclosureAnchorTimerRef.current)
    disclosureAnchorTimerRef.current = setTimeout(() => {
      disclosureAnchorTimerRef.current = null
      if (disclosureAnchorRef.current?.element !== element) return
      disclosureAnchorRef.current = null
      const container = scrollContainerRef.current
      // Collapsing back to the bottom should resume following future output.
      // An expanded log or a reader's scroll gesture keeps follow disabled.
      if (container && container.scrollHeight - container.clientHeight - container.scrollTop <= 1) {
        shouldAutoScrollRef.current = true
        syncVirtualViewport(container)
        bumpVirtualRowMeasurementVersion((version) => version + 1)
      }
    }, WORKED_DISCLOSURE_ANCHOR_MS)
  }, [stopFollowing, syncVirtualViewport])

  React.useEffect(() => () => {
    if (disclosureAnchorTimerRef.current !== null) clearTimeout(disclosureAnchorTimerRef.current)
    disclosureAnchorRef.current = null
  }, [])

  const handleVirtualRowMeasured = React.useCallback((
    key: string,
    height: number,
    options: ChatVirtualRowMeasureOptions,
  ) => {
    if (!Number.isFinite(height) || height < MIN_MEASURED_TURN_GROUP_HEIGHT_PX) return
    if (options.urgent) {
      const container = scrollContainerRef.current
      if (container && !restoreDisclosureAnchor(container)
        && scrollToBottomOnMount && shouldAutoScrollRef.current) {
        rejoinGlideRef.current = false
        pinToBottom(container)
      }
    }
    const nextHeight = Math.ceil(height)
    const nextMeasurement: ChatVirtualMeasuredHeightSnapshot = {
      height: nextHeight,
      measurementIdentity: options.measurementIdentity,
    }
    if (virtualScrollActivityRef.current.isScrolling && options.urgent !== true) {
      pendingVirtualRowMeasuredHeightByUserKeyRef.current.set(key, nextMeasurement)
      return
    }
    pendingVirtualRowMeasuredHeightByUserKeyRef.current.delete(key)
    const previousMeasurement = virtualRowMeasuredHeightByUserKeyRef.current.get(key)
    if (
      previousMeasurement?.measurementIdentity === nextMeasurement.measurementIdentity
      // These heights are already rounded. Dropping a one-pixel change leaves
      // the prefix sums and scroll anchor behind the visible row reservation.
      && previousMeasurement.height === nextMeasurement.height
    ) return
    virtualRowMeasuredHeightByUserKeyRef.current.set(key, nextMeasurement)
    changedRowHeights.current.set(key, nextMeasurement)
    bumpVirtualRowMeasurementVersion((version) => version + 1)
  }, [pinToBottom, restoreDisclosureAnchor, scrollToBottomOnMount])

  React.useLayoutEffect(() => {
    if (!virtualizeTurnGroupsEnabled) {
      previousVirtualLayoutRef.current = null
      resetVirtualAnchorCorrectionGuard(false)
      return
    }
    const container = scrollContainerRef.current
    if (!container) return
    const previous = previousVirtualLayoutRef.current
    if (restoreDisclosureAnchor(container)) {
      // The explicit disclosure anchor owns this transition, including any
      // range/measurement commit that lands between animation frames.
      resetVirtualAnchorCorrectionGuard()
    } else if (shouldRenderVirtualTail) {
      resetVirtualAnchorCorrectionGuard()
      pinToBottom(container)
      syncVirtualViewport(container)
    } else if (previous && !shouldAutoScrollRef.current) {
      // Prefer a wheel delta that hasn't emitted a scroll event yet. If the
      // shorter DOM already clamped us to its new end, the last observed
      // position still belongs to the previous layout.
      const liveTop = Math.max(0, container.scrollTop)
      const clamped = prevScrollTopRef.current > liveTop
        && (previous.offsets.at(previous.rowKeys.length) ?? 0) > virtualTotalHeight
        && container.scrollHeight - container.clientHeight - liveTop <= 1
      const target = resolveChatVirtualAnchorScrollTop(
        { ...previous, scrollTop: clamped ? prevScrollTopRef.current : liveTop },
        virtualRowOffsets,
        virtualRowKeys,
      )
      const guard = virtualAnchorCorrectionGuardRef.current
        ?? (virtualAnchorCorrectionGuardRef.current = new ChatVirtualAnchorCorrectionGuard())
      if (target !== null && Math.abs(target - container.scrollTop) > 0.5) {
        if (guard.shouldApply({
          currentScrollTop: liveTop,
          target,
          rowKeys: virtualRowKeys,
          clamped,
        })) {
          cancelVirtualAnchorSettle()
          container.scrollTop = target
          recordScrollPosition(container)
          guard.recordApplied({
            previousScrollTop: liveTop,
            target,
            appliedScrollTop: container.scrollTop,
            rowKeys: virtualRowKeys,
          })
          // Keep scrollTop synchronous so there is no visible jump, while
          // coalescing viewport-state reconciliation to the next animation
          // frame so layout measurements cannot recurse synchronously.
          scheduleVirtualViewportSync(container)
        } else {
          if (shouldPredictMountedTop) {
            // Render shifted the mounted window toward the rejected anchor
            // (e.g. due to a scroll clamp between render and layout). Force a
            // fresh viewport snapshot so the live scrollTop is remounted.
            const nextViewport: ChatVirtualViewport = {
              scrollTop: container.scrollTop,
              height: container.clientHeight,
              width: container.clientWidth,
            }
            virtualViewportRef.current = nextViewport
            setVirtualViewport(nextViewport)
          }
          if (virtualViewportSyncRafRef.current === null) {
            scheduleVirtualAnchorGuardReset()
          }
        }
      } else if (clamped) {
        guard.noteClampedScrollTop(liveTop)
      }
    } else {
      resetVirtualAnchorCorrectionGuard()
    }
    previousVirtualLayoutRef.current = { offsets: virtualRowOffsets, rowKeys: virtualRowKeys }
  }, [
    cancelVirtualAnchorSettle,
    pinToBottom,
    recordScrollPosition,
    resetVirtualAnchorCorrectionGuard,
    restoreDisclosureAnchor,
    scheduleVirtualAnchorGuardReset,
    scheduleVirtualViewportSync,
    shouldPredictMountedTop,
    shouldRenderVirtualTail,
    syncVirtualViewport,
    virtualizeTurnGroupsEnabled,
    virtualRowKeys,
    virtualRowOffsets,
    virtualTotalHeight,
  ])

  const suspendedAgentPlaceholderMinHeight =
    suspendAgentContent?.placeholderMinHeight ?? DEFAULT_SUSPENDED_AGENT_PLACEHOLDER_MIN_HEIGHT
  const tailKey = lastGroup?.userEntry.key
  const handleTurnGroupMeasuredHeightChange = React.useCallback((key: string, height: number, measurementIdentity: string) => {
    if (!Number.isFinite(height) || height < MIN_MEASURED_TURN_GROUP_HEIGHT_PX) return
    const nextHeight = Math.ceil(height)
    if (virtualizeTurnGroupsEnabledRef.current && virtualScrollActivityRef.current.isScrolling) {
      pendingTurnGroupMeasuredHeightByUserKeyRef.current.set(key, { height: nextHeight, measurementIdentity })
      return
    }
    pendingTurnGroupMeasuredHeightByUserKeyRef.current.delete(key)
    const heightByUserKey = turnGroupMeasuredHeightByUserKeyRef.current
    const prevHeight = heightByUserKey.get(key)
    // Keep real one-pixel changes: these heights also reserve suspended turns
    // and background spacers. Stable effect keys and coalesced invalidation
    // break the measurement feedback loop without sacrificing layout accuracy.
    if (prevHeight === nextHeight) return
    heightByUserKey.set(key, nextHeight)
    changedRowHeights.current.set(key, { height: nextHeight, measurementIdentity })
    // Coalesce reports, widening the scope if any older turn also resized.
    const queued = queuedMeasurementScope.current
    queuedMeasurementScope.current = key === tailKey && queued !== 'all' ? 'tail' : 'all'
    if (queued) return
    const lifecycle = turnGroupMeasurementLifecycleRef.current
    queueMicrotask(() => {
      if (turnGroupMeasurementLifecycleRef.current !== lifecycle) return
      const scope = queuedMeasurementScope.current
      queuedMeasurementScope.current = null
      if (scope) publishTurnMeasurements(scope)
    })
  }, [publishTurnMeasurements, tailKey])

  React.useLayoutEffect(() => () => {
    turnGroupMeasurementLifecycleRef.current += 1
    queuedMeasurementScope.current = null
  }, [])

  // Only content-visibility rows need a measurement when they enter the viewport.
  // Virtual and uncontained rows already report their own size on mount and resize.
  React.useEffect(() => {
    if (!containOffscreenTurnGroups || virtualizeTurnGroupsEnabled) return
    const container = scrollContainerRef.current
    if (!container || typeof IntersectionObserver === 'undefined') return

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          const element = entry.target as HTMLElement
          if (
            element.querySelector(
              '[data-chat-suspended-agent-content="true"]',
            )
          ) {
            continue
          }
          const key = getTurnGroupKeyFromElement(element)
          if (!key) continue
          handleTurnGroupMeasuredHeightChange(
            key,
            measureTurnGroupElementHeight(element),
            element.dataset.chatTurnMeasurementIdentity ?? '',
          )
        }
      },
      { root: container, rootMargin: '400px 0px' },
    )

    container
      .querySelectorAll<HTMLElement>('[data-chat-turn-offscreen-contained="true"]')
      .forEach((element) => observer.observe(element))

    return () => observer.disconnect()
  }, [containOffscreenTurnGroups, virtualizeTurnGroupsEnabled, handleTurnGroupMeasuredHeightChange, renderedTurnGroupKeysSignature])

  // ----- Scroll: handle user scroll events -----

  const handleScroll = React.useCallback(() => {
    const container = scrollContainerRef.current
    if (!container) return

    const top = container.scrollTop
    const delta = top - prevScrollTopRef.current
    prevScrollTopRef.current = top
    const expected = lastProgrammaticScrollTopRef.current
    lastProgrammaticScrollTopRef.current = null
    if (expected !== null && Math.abs(top - expected) <= 0.5) return
    if (isRestoringRef.current) cancelTranscriptScrollRestore()
    disclosureAnchorRef.current = null
    resetVirtualAnchorCorrectionGuard()

    if (virtualizeTurnGroupsEnabledRef.current) {
      const timestamp = performance.now()
      const previousSample = virtualScrollSampleRef.current
      if (previousSample && Math.abs(top - previousSample.scrollTop) > 0.5) {
        const elapsedMs = Math.max(1, timestamp - previousSample.timestamp)
        markVirtualScrollActive(
          top < previousSample.scrollTop ? 'up' : 'down',
          Math.abs(top - previousSample.scrollTop) / elapsedMs,
        )
      }
      virtualScrollSampleRef.current = { scrollTop: top, timestamp }
      // Scroll events can outnumber display refreshes. Publish at most one
      // viewport snapshot per frame so React never performs redundant range
      // calculations for positions the user could not have seen.
      scheduleVirtualViewportSync(container)
    }

    if (delta < 0) {
      // Even a small upward gesture must win over the streaming loop.
      stopFollowing()
    } else if (shouldAutoScrollRef.current) {
      if (getDistanceFromBottom(container) > getVisualBottomZonePx(container)) stopFollowing()
    } else {
      // Only a deliberate downward gesture can rejoin short of the true end.
      // Let the streaming loop close the remaining gap after the gesture.
      downwardTravelSinceDetachRef.current += delta
      const distance = getDistanceFromBottom(container)
      const nearStreamingTail = isStreamingRef.current
        && downwardTravelSinceDetachRef.current >= REJOIN_MIN_DOWNWARD_TRAVEL_PX
        && distance <= getVisualBottomZonePx(container)
      if (distance <= HARD_BOTTOM_PX || nearStreamingTail) {
        shouldAutoScrollRef.current = true
        downwardTravelSinceDetachRef.current = 0
        rejoinGlideRef.current = isStreamingRef.current && distance > 0.5
      }
    }

  }, [
    cancelTranscriptScrollRestore,
    markVirtualScrollActive,
    resetVirtualAnchorCorrectionGuard,
    scheduleVirtualViewportSync,
    stopFollowing,
  ])

  // Wheel-up is unambiguous user intent to leave the bottom: it fires before
  // the scroll position changes and is never produced by the programmatic
  // scrollers, so it can break follow mode without any position bookkeeping —
  // even while the streaming loop is writing scrollTop every frame.
  const handleWheel = React.useCallback((event: WheelEvent) => {
    // Pinch-zoom and ctrl+wheel zoom arrive as wheel events with ctrlKey set;
    // they express zoom intent, not scroll intent.
    if (event.ctrlKey) return
    if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return
    disclosureAnchorRef.current = null
    resetVirtualAnchorCorrectionGuard()
    cancelTranscriptScrollRestore()
    markVirtualScrollActive(
      event.deltaY < 0 ? 'up' : 'down',
      Math.abs(event.deltaY) / 16,
    )
    if (event.deltaY >= 0) return
    const container = scrollContainerRef.current
    if (!container) return
    // With no scrollable overflow there is nothing to disengage from, and no
    // scroll event would ever fire to re-arm follow mode.
    if (container.scrollHeight - container.clientHeight <= 1) return
    // A wheel-up consumed by a nested scrollable (an expanded terminal/diff/task
    // pane mid-scroll) does not move the transcript. Only when every scrollable
    // between the target and the container is already at its top does scroll
    // chaining reach the transcript and express intent to leave the bottom.
    for (
      let node = event.target instanceof Element ? event.target : null;
      node && node !== container;
      node = node.parentElement
    ) {
      if (node.scrollTop > 0) {
        const { overflowY } = getComputedStyle(node)
        if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') return
      }
    }
    stopFollowing()
  }, [
    cancelTranscriptScrollRestore,
    markVirtualScrollActive,
    resetVirtualAnchorCorrectionGuard,
    stopFollowing,
  ])

  const handlePointerDown = React.useCallback(() => {
    disclosureAnchorRef.current = null
    resetVirtualAnchorCorrectionGuard()
    cancelTranscriptScrollRestore()
  }, [cancelTranscriptScrollRestore, resetVirtualAnchorCorrectionGuard])

  React.useEffect(() => {
    const container = scrollContainerRef.current
    if (!container) return

    prevScrollTopRef.current = container.scrollTop
    container.addEventListener('scroll', handleScroll, { passive: true })
    container.addEventListener('wheel', handleWheel, { passive: true })
    container.addEventListener('pointerdown', handlePointerDown, { passive: true })

    return () => {
      container.removeEventListener('scroll', handleScroll)
      container.removeEventListener('wheel', handleWheel)
      container.removeEventListener('pointerdown', handlePointerDown)
    }
  }, [handlePointerDown, handleScroll, handleWheel, showEmptyState])

  // Share one viewport observer between virtualization and bottom following.
  React.useLayoutEffect(() => {
    const container = scrollContainerRef.current
    if (!container || (!virtualizeTurnGroupsEnabled && !scrollToBottomOnMount)) return
    if (virtualizeTurnGroupsEnabled) syncVirtualViewport(container)
    else pinToBottom(container)

    if (typeof ResizeObserver === 'undefined') return
    let height = container.clientHeight
    const observer = new ResizeObserver(() => {
      const nextHeight = container.clientHeight
      if (scrollToBottomOnMount && nextHeight !== height) pinToBottom(container)
      height = nextHeight
      syncVirtualViewport(container)
    })
    observer.observe(container, { box: 'border-box' })
    return () => observer.disconnect()
  }, [pinToBottom, scrollToBottomOnMount, showEmptyState, syncVirtualViewport, virtualizeTurnGroupsEnabled])

  React.useLayoutEffect(() => {
    const container = scrollContainerRef.current
    if (!container || !scrollToBottomOnMount) return
    let frame: number | null = null
    const observer = new MutationObserver((mutations) => {
      if (!shouldAutoScrollRef.current || rejoinGlideRef.current) return
      // Hidden tabs have no animation loop to follow text growth.
      if (isDocumentHidden()) {
        if (mutations.some(m => m.type === 'characterData' || m.addedNodes.length)) pinToBottom(container)
      } else if (frame === null && mutations.some(m => m.addedNodes.length)) {
        frame = requestAnimationFrame(() => {
          frame = null
          // A wheel gesture may have detached the reader since this was queued.
          pinToBottom(container)
        })
      }
    })
    observer.observe(container, { childList: true, subtree: true, characterData: true })
    const handleVisibilityChange = () => {
      if (!isDocumentHidden()) pinToBottom(container)
    }
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => {
      if (frame !== null) cancelAnimationFrame(frame)
      observer.disconnect()
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [pinToBottom, scrollToBottomOnMount, showEmptyState])

  React.useLayoutEffect(() => {
    const container = scrollContainerRef.current
    if (!container) return

    const nextContinuityState: TranscriptLayoutContinuityState = {
      renderWindowTurnCount,
      agentContentSuspended: Boolean(suspendAgentContent),
    }
    const previousContinuityState = previousLayoutContinuityStateRef.current
    previousLayoutContinuityStateRef.current = nextContinuityState

    // The virtual layout owns prepend/measurement anchoring with prefix-sum
    // arithmetic. Running the legacy DOM-anchor settle loop as well would make
    // two independent systems write scrollTop for the same layout change.
    if (virtualizeTurnGroupsEnabled) return

    if (shouldRestoreTranscriptLayoutContinuity(previousContinuityState, nextContinuityState)) {
      // Entering background suspend (no render window): the per-scroll anchor scan
      // is skipped during steady-state foreground scrolling, so capture the user's
      // settled position now before restoring. A background tab is not being
      // scrolled, so reading current scroll here is correct. Render-window transitions
      // keep their already-fresh anchor untouched.
      if (
        nextContinuityState.agentContentSuspended &&
        !previousContinuityState?.agentContentSuspended &&
        nextContinuityState.renderWindowTurnCount === null
      ) {
        transcriptScrollAnchorRef.current = readTranscriptScrollAnchor(container)
      }
      const anchor = transcriptScrollAnchorRef.current
      if (anchor && restoreTranscriptScrollAnchor(container, anchor)) {
        recordScrollPosition(container)
        shouldAutoScrollRef.current = anchor.kind === 'bottom'

        // Re-assert across the settle window: off-screen turns finish laying out
        // (intrinsic-size estimate -> real height) over the next few frames and
        // would otherwise drift the anchor. Re-apply until the position holds for
        // two consecutive frames or the window elapses.
        if (restoreSettleRafRef.current !== null) {
          cancelAnimationFrame(restoreSettleRafRef.current)
        }
        isRestoringRef.current = true
        let frames = 0
        let stableFrames = 0
        let lastTop = container.scrollTop
        const MAX_SETTLE_FRAMES = 6
        const step = () => {
          restoreSettleRafRef.current = null
          const live = scrollContainerRef.current
          if (!live || !restoreTranscriptScrollAnchor(live, anchor)) {
            isRestoringRef.current = false
            return
          }
          const top = live.scrollTop
          lastProgrammaticScrollTopRef.current = top
          frames += 1
          stableFrames = Math.abs(top - lastTop) <= 1 ? stableFrames + 1 : 0
          lastTop = top
          prevScrollTopRef.current = top
          if (stableFrames >= 2 || frames >= MAX_SETTLE_FRAMES) {
            isRestoringRef.current = false
            return
          }
          restoreSettleRafRef.current = requestAnimationFrame(step)
        }
        restoreSettleRafRef.current = requestAnimationFrame(step)
        return
      }
    }

    if (renderWindowTurnCount === null && transcriptScrollAnchorRef.current === null && container.scrollTop > 0) {
      transcriptScrollAnchorRef.current = readTranscriptScrollAnchor(container)
    }
  }, [
    recordScrollPosition,
    renderWindowTurnCount,
    renderedTurnGroups,
    suspendAgentContent,
    virtualizeTurnGroupsEnabled,
  ])

  React.useEffect(
    () => cancelTranscriptScrollRestore,
    [cancelTranscriptScrollRestore],
  )

  React.useEffect(() => {
    prevUserMessageCountRef.current = userMessageEntries.length
  }, [userMessageEntries.length])

  // ----- Scroll: auto-scroll during streaming -----

  // Follow the drawer's height in its animation callback, without a second
  // easing loop chasing it. Existing virtualization still measures each row.
  const beginDisclosureAnimation = React.useCallback(() => {
    const id = Symbol('disclosure')
    disclosureAnimationsRef.current.add(id)
    let following = isStreamingRef.current && shouldAutoScrollRef.current
    const update = () => {
      const container = scrollContainerRef.current
      if (!shouldAutoScrollRef.current) following = false
      if (!following || !container || isRestoringRef.current) return
      container.scrollTop = Math.max(0, container.scrollHeight - container.clientHeight)
      recordScrollPosition(container)
    }
    return {
      update,
      finish: () => { disclosureAnimationsRef.current.delete(id) },
    }
  }, [recordScrollPosition])

  React.useEffect(() => {
    if (!isStreaming) return
    const container = scrollContainerRef.current
    if (!container) return

    let rafId: number

    const loop = () => {
      if (!shouldAutoScrollRef.current || disclosureAnimationsRef.current.size > 0) {
        rafId = requestAnimationFrame(loop)
        return
      }

      const target = container.scrollHeight - container.clientHeight
      const current = container.scrollTop
      const distance = target - current
      if (distance > 0.5) {
        // Ease toward the bottom, but never trail it by more than the
        // visual-bottom zone: past that, freshly streamed lines would be
        // drawn behind the composer while the easing catches up.
        container.scrollTop = Math.max(
          current + distance * 0.25,
          target - getVisualBottomZonePx(container),
        )
        recordScrollPosition(container)
      }
      // The glide after a rejoin is over once the bottom is reached; the
      // regular bottom snaps take over from here.
      if (target - container.scrollTop <= 0.5) rejoinGlideRef.current = false

      rafId = requestAnimationFrame(loop)
    }

    rafId = requestAnimationFrame(loop)
    return () => {
      cancelAnimationFrame(rafId)
      // With no loop left to finish it, an unfinished glide hands back to the
      // regular bottom snaps.
      rejoinGlideRef.current = false
    }
  }, [isStreaming, recordScrollPosition, showEmptyState])

  // ----- Editing state context -----

  const [editingState, setEditingState] = React.useState<{ key: string | null; index: number | null }>({
    key: null,
    index: null,
  })
  const [requestedEdit, setRequestedEdit] = React.useState<{ key: string; nonce: number }>()
  const editRequestSequence = React.useRef(0)
  const acknowledgeEditRequest = React.useCallback((nonce: number) => {
    setRequestedEdit((current) => current?.nonce === nonce ? undefined : current)
  }, [])
  const requestEditMessage = React.useCallback((key: string) => {
    const entry = userMessageEntries.find((candidate) => candidate.key === key)
    if (!entry) return
    // Requests address transcript entries; the editor uses the rendered row key.
    setRequestedEdit({ key: `user-${key}`, nonce: ++editRequestSequence.current })
    const container = scrollContainerRef.current
    if (container) {
      const index = renderedTurnGroups.findIndex((group) => group.userEntry.turnIndex === entry.turnIndex)
      if (index >= 0 && virtualizeTurnGroupsEnabled) {
        container.scrollTop = virtualRowOffsets.at(index)
      } else {
        const element = container.querySelector<HTMLElement>(`[data-message-key="user-${CSS.escape(key)}"]`)
        element?.scrollIntoView({ block: 'center' })
      }
      container.dispatchEvent(new Event('scroll'))
    }
  }, [userMessageEntries, renderedTurnGroups, virtualizeTurnGroupsEnabled, virtualRowOffsets])

  const setEditingStateStable = React.useCallback(
    (state: { key: string | null; index: number | null }) => {
      setEditingState((prev) => {
        if (prev.key === state.key && prev.index === state.index) {
          return prev
        }
        return state
      })
    },
    [],
  )

  const editingContextValue = React.useMemo<ChatMessageEditingState>(
    () => ({
      editingKey: editingState.key,
      editingIndex: editingState.index,
      setEditingState: setEditingStateStable,
      requestedEdit,
      requestEditMessage,
      acknowledgeEditRequest,
      canEditMessage: (key) => userMessageEntries.some((entry) => entry.key === key),
    }),
    [editingState, setEditingStateStable, requestedEdit, requestEditMessage, acknowledgeEditRequest, userMessageEntries],
  )

  const undoBaselineContextValue = React.useMemo(
    () => ({
      baseline: undoBaseline,
      setBaseline: setUndoBaseline,
    }),
    [undoBaseline],
  )

  // ----- AgentStreamingContext -----

  const lastAgentRunKey = React.useMemo(() => {
    if (placeholderTurnIndex !== undefined && placeholderTurnIndex !== liveTurnIndex
      && !groupedRuns.find(run => run.turnIndex === placeholderTurnIndex)?.items.length) {
      return 'agent-pending-agent-run'
    }
    const last = live ?? groupedRuns.at(-1)
    return last ? `agent-${last.key}` : null
  }, [placeholderTurnIndex, groupedRuns, live, liveTurnIndex])

  const planningStatusOverride = React.useMemo(
    () => computePlanningStatusOverride(isCompacting, isStreaming, agentRunEntries),
    [isStreaming, isCompacting, agentRunEntries],
  )

  // A pending user /compact turn can only compact: the planning gap (which is
  // long when the session must respawn on a resumed conversation) renders the
  // compaction divider the real row will replace, never the "Thinking" shimmer.
  const isAwaitingCompaction =
    (isAwaitingAgentEvent || isStreaming) &&
    userMessageEntries[userMessageEntries.length - 1]?.text.trim() === '/compact'

  const agentStreamingContextValue = React.useMemo<AgentStreamingContextValue>(
    () => ({
      isAwaitingAgentEvent,
      isStreaming,
      isCompacting,
      isAwaitingCompaction,
      lastAgentRunKey,
      planningStatusOverride,
      itemAnimations,
    }),
    [
      isAwaitingAgentEvent,
      isStreaming,
      isCompacting,
      isAwaitingCompaction,
      lastAgentRunKey,
      planningStatusOverride,
      itemAnimations,
    ],
  )

  const shouldAnimateFirstUserMessageEntrance =
    sessionLifecycle?.phase === 'preflighting' ||
    sessionLifecycle?.phase === 'submitted' ||
    sessionLifecycle?.phase === 'streaming' ||
    isAwaitingAgentEvent ||
    isStreaming
  if (userMessageEntries.length === 0) {
    firstUserMessageEntranceKeyRef.current = null
  } else if (
    visualStyle === 'inline-start' &&
    shouldAnimateFirstUserMessageEntrance &&
    prevUserMessageCountRef.current === 0 &&
    userMessageEntries.length === 1 &&
    firstUserMessageEntranceKeyRef.current === null
  ) {
    firstUserMessageEntranceKeyRef.current = userMessageEntries[0].key
  }
  const firstUserMessageEntranceKey = firstUserMessageEntranceKeyRef.current

  return (
    <ChatMessageEditingContext.Provider value={editingContextValue}>
      <UserMessageEditingStateContext.Provider value={editingStateContextValue}>
        <UndoBaselineContext.Provider value={undoBaselineContextValue}>
          <AgentStreamingContext.Provider value={agentStreamingContextValue}>
            <TranscriptLayoutAnimationContext.Provider value={beginDisclosureAnimation}>
            <div className="relative flex h-full w-full flex-col overflow-x-hidden">
              <div className="flex min-h-0 flex-1 flex-col">
                {showEmptyState ? (
                  <div
                    className={clsx(
                      'min-h-0 flex-1',
                      visualStyle === 'inline-start'
                        && 'mx-auto w-full max-w-3xl px-4 pb-[var(--chat-transcript-bottom-inset,6rem)]',
                    )}
                  >
                    {renderEmptyState ? renderEmptyState() : <ChatEmptyState />}
                  </div>
                ) : (
                  <div
                    ref={scrollContainerRef}
                    data-streaming-style-part="chat-scroll-container"
                    className={clsx(
                      'flex-1 overflow-y-auto overflow-x-hidden scrollbar-transparent',
                      visualStyle === 'inline-start' && 'px-4 pt-0 pb-[var(--chat-transcript-bottom-inset,6rem)]',
                    )}
                    style={{
                      overflowAnchor: 'none',
                      scrollbarGutter: 'stable',
                    }}
                  >
                    <div
                      className={
                        visualStyle === 'inline-start'
                          ? 'mx-auto w-full max-w-3xl'
                          : 'px-1 -mr-2 w-[calc(100%+8px)]'
                      }
                    >
                      {hiddenTurnGroupCount > 0 ? (
                        <div
                          data-chat-transcript-render-window="true"
                          data-chat-transcript-hidden-turn-group-count={hiddenTurnGroupCount}
                          data-chat-transcript-render-window-spacer-height={renderWindowSpacerHeight}
                          className="relative shrink-0 overflow-hidden text-xs leading-5 text-neutral-400 dark:text-neutral-500"
                          style={{ height: renderWindowSpacerHeight }}
                        >
                          <div className={visualStyle === 'inline-start' ? 'px-2 py-3' : 'px-2 py-2'}>
                            {renderWindow?.label ?? `${hiddenTurnGroupCount} older turns not mounted while this chat is in the background.`}
                          </div>
                        </div>
                      ) : null}
                      {virtualTopSpacerHeight > 0 ? (
                        <div
                          aria-hidden="true"
                          data-chat-virtual-top-spacer="true"
                          style={{ height: virtualTopSpacerHeight }}
                        />
                      ) : null}
                      {visibleTurnGroups.map(({ group, renderedIndex }) => {
                        const index = hiddenTurnGroupCount + renderedIndex
                        const isLastGroup = renderedIndex === renderedTurnGroups.length - 1
                        const virtualRow = isLastGroup ? tailRow : historyRows[renderedIndex]
                        const modelChangeEvent = modelChangeEventsByUserKey.get(group.userEntry.key)
                        const content = (
                          <>
                            {modelChangeEvent ? (
                              <ModelChangeDivider
                                event={modelChangeEvent}
                                visualStyle={visualStyle}
                              />
                            ) : null}
                            <MemoizedTurnGroupContent
                              group={group}
                              measurementIdentity={virtualRow?.measurementIdentity ?? group.userEntry.key}
                              lastRunFileChanges={isLastGroup ? lastRunFileChanges : undefined}
                              index={index}
                              editingIndex={editingState.index}
                              undoBaseline={undoBaseline}
                              visualStyle={visualStyle}
                              isLastGroup={isLastGroup}
                              containOffscreenTurnGroups={
                                containOffscreenTurnGroups && !virtualizeTurnGroupsEnabled
                              }
                              measuredIntrinsicHeight={turnGroupMeasuredHeightByUserKeyRef.current.get(
                                group.userEntry.key,
                              )}
                              suspended={Boolean(suspendAgentContent)}
                              placeholderMinHeight={virtualRow?.projectionPlaceholderHeight === undefined
                                ? suspendedAgentPlaceholderMinHeight
                                : Math.ceil(virtualRow.projectionPlaceholderHeight) + 'px'}
                              animateUserMessageEntrance={group.userEntry.key === firstUserMessageEntranceKey}
                              onUndoFileChanges={onUndoFileChanges}
                              onReviewFileChanges={onReviewFileChanges}
                              fileChangeSummaryActionsDisabled={fileChangeSummaryActionsDisabled}
                              suppressAgentRunCopyButton={suppressAgentRunCopyButton}
                              onTurnGroupMeasuredHeightChange={handleTurnGroupMeasuredHeightChange}
                              renderUserMessage={renderUserMessage}
                              renderAgentItem={renderAgentItem}
                            />
                          </>
                        )
                        return virtualizeTurnGroupsEnabled ? (
                          <ChatVirtualMeasuredRow
                            key={`turn-${group.userEntry.key}`}
                            rowKey={group.userEntry.key}
                            reservedHeight={virtualRowOffsets.height(renderedIndex)}
                            projectionPlaceholderHeight={
                              virtualRow?.projectionPlaceholderHeight
                            }
                            projectionPlaceholderContentHeight={
                              virtualRow?.projectionPlaceholderContentHeight
                            }
                            measurementIdentity={
                              virtualRow?.measurementIdentity
                              ?? group.userEntry.key
                            }
                            allowOverflow={
                              // The first message travels outside its reserved row.
                              // Keep that path open across host acceptance/cleanup;
                              // restore clipping before any following turn appears.
                              isLastGroup && (
                                isStreaming || group.userEntry.key === firstUserMessageEntranceKey
                              )
                            }
                            anchorToBottom={
                              shouldRenderVirtualTail
                              && virtualTotalHeight > virtualViewport.height
                              && virtualRowMeasuredHeightByUserKeyRef.current.get(group.userEntry.key)
                                ?.measurementIdentity === virtualRow?.measurementIdentity
                            }
                            isTail={isLastGroup && shouldRenderVirtualTail}
                            onMeasure={handleVirtualRowMeasured}
                            onDisclosureToggle={handleDisclosureToggle}
                          >
                            {content}
                          </ChatVirtualMeasuredRow>
                        ) : (
                          <React.Fragment key={`turn-${group.userEntry.key}`}>
                            {content}
                          </React.Fragment>
                        )
                      })}
                      {virtualBottomSpacerHeight > 0 ? (
                        <div
                          aria-hidden="true"
                          data-chat-virtual-bottom-spacer="true"
                          style={{ height: virtualBottomSpacerHeight }}
                        />
                      ) : null}
                    </div>
                  </div>
                )}
              </div>
            </div>
            </TranscriptLayoutAnimationContext.Provider>
          </AgentStreamingContext.Provider>
        </UndoBaselineContext.Provider>
      </UserMessageEditingStateContext.Provider>
    </ChatMessageEditingContext.Provider>
  )
}
