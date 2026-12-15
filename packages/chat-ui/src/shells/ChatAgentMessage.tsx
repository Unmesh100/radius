import * as React from 'react'
import clsx from 'clsx'
import { Redo2 } from 'lucide-react'
import type { AgentEventItem, AgentRunEntry, ChatTurnRenderManifest, ToolItem } from '@inspector/chat-core'
import { ContextCompactionDivider } from '../agent-items/ContextCompactionDivider'
import { AgentEventPayloadWrapper } from '../agent-items/AgentEventPayloadWrapper'
import { ProjectionTextSkeleton } from '../components/ProjectionTextSkeleton'
import { extractPlanDocumentPayload } from '../tools/PlanDocument/payload'
import { isCompactionTool, isQuestionTool } from '../tools/helpers'
import { useAsyncQuestionControls } from '../tools/AsyncQuestionChip'
import { isQuestionAnswerSteering } from './chatTurnSteeringPresentation'
import { CopyAgentResponseButton } from './CopyAgentResponseButton'
import { PlanningTransition } from '../agent-items/PlanningTransition'
import { CHAT_TURN_LAYOUT_PLAN_VERSION, type ChatTurnLayoutPlan } from './chatTurnDeterministicLayout'
import { AgentStreamingContext } from '../contexts/AgentStreamingContext'
import { ChatVirtualRowGeometryContext } from '../contexts/ChatVirtualRowGeometryContext'
import type { ChatTranscriptUserEntry } from '../contexts/ChatTranscriptUserEntry'
import { expandInterleavedWorkInArrivalOrder } from './interleavedWorkOrder'
import { CHAT_AGENT_RUN_ACTIONS_HEIGHT_PX, estimateChatTurnRenderManifestHeight } from './chatTurnVirtualization'
import {
  collectChatFileChanges,
  fileChangeSummaryDebugDetails,
  FileChangesSummaryCard,
  isReviewDebugEnabled,
  isTurnWorktreeDiffSnapshotSurface,
  logChatReviewDiffTranscript,
  type ChatFileChangeSummaryActionContext,
  type ChatFileChangeSummaryFile,
} from './ChatFileChangesSummary'
import { type ChatScrollableTranscriptUserMessageRenderArgs } from './ChatScrollableTranscript'
import { type WorkDisclosureSegment, WorkedActivityDisclosure } from './WorkedActivityDisclosure'

// ----------------------------------------------------------------------------
// AgentRunContent — wraps an agent run and shows the hover Copy button.
// ----------------------------------------------------------------------------

const AgentRunCopyButton: React.FC<{
  itemKey: string
  responseText: string
  dimmedClasses: string
  dimmedStyle?: React.CSSProperties
  visualStyle: 'default' | 'inline-start'
  timeLabel?: string | null
  suppressCopyResponseButton?: boolean
}> = ({
  itemKey,
  responseText,
  dimmedClasses,
  dimmedStyle,
  visualStyle,
  timeLabel,
  suppressCopyResponseButton = false,
}) => {
  const { isAwaitingAgentEvent, isCompacting, isStreaming, lastAgentRunKey } =
    React.useContext(AgentStreamingContext)

  const isPendingPlaceholder = itemKey === 'agent-pending-agent-run'
  const isMostRecentMessage = lastAgentRunKey === itemKey && !isPendingPlaceholder
  const isActiveMostRecentMessage = isMostRecentMessage && (isAwaitingAgentEvent || isCompacting || isStreaming)
  const showCopyButton = !isPendingPlaceholder && !isActiveMostRecentMessage && responseText.length > 0

  if (suppressCopyResponseButton) return null

  return (
    <div
      data-chat-agent-run-actions="true"
      data-chat-agent-run-actions-current={isMostRecentMessage ? 'true' : undefined}
      className={clsx(
        visualStyle === 'inline-start' ? 'pl-3.5 pr-2' : 'px-2',
        'pb-2 pt-1 flex items-center justify-start gap-1.5 text-xs text-neutral-400 transition-opacity duration-150 dark:text-neutral-500',
        dimmedClasses,
        {
          'opacity-100 pointer-events-auto': showCopyButton && isMostRecentMessage,
          'opacity-0 pointer-events-none group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100':
            showCopyButton && !isMostRecentMessage,
          'opacity-0 pointer-events-none': !showCopyButton,
        },
      )}
      style={{ ...dimmedStyle, minHeight: CHAT_AGENT_RUN_ACTIONS_HEIGHT_PX }}
    >
      <CopyAgentResponseButton text={responseText} />
      {timeLabel ? (
        <span
          data-chat-agent-run-time="true"
          className="max-w-0 overflow-hidden whitespace-nowrap text-[13.5px] opacity-0 transition-[max-width,opacity] duration-150 group-hover:max-w-[5rem] group-hover:opacity-100 group-focus-within:max-w-[5rem] group-focus-within:opacity-100"
        >
          {timeLabel}
        </span>
      ) : null}
    </div>
  )
}

const AgentRunContent: React.FC<{
  itemKey: string
  responseText: string
  children: React.ReactNode
  dimmedClasses: string
  dimmedStyle?: React.CSSProperties
  visualStyle: 'default' | 'inline-start'
  timeLabel?: string | null
  suppressCopyResponseButton?: boolean
  renderTrailingCopyButton?: boolean
}> = ({
  itemKey,
  responseText,
  children,
  dimmedClasses,
  dimmedStyle,
  visualStyle,
  timeLabel,
  suppressCopyResponseButton = false,
  renderTrailingCopyButton = true,
}) => {
  return (
    <div className="group">
      {children}
      {renderTrailingCopyButton ? (
        <AgentRunCopyButton
          itemKey={itemKey}
          responseText={responseText}
          dimmedClasses={dimmedClasses}
          dimmedStyle={dimmedStyle}
          visualStyle={visualStyle}
          timeLabel={timeLabel}
          suppressCopyResponseButton={suppressCopyResponseButton}
        />
      ) : null}
    </div>
  )
}

function hasRenderableAgentItemSurface(item: AgentEventItem): boolean {
  if (isTurnWorktreeDiffSnapshotSurface(item)) return false

  switch (item.kind) {
    case 'assistant':
      return Boolean(item.asyncQuestions?.length) || item.text.trim().length > 0
    case 'thinking':
      return item.text.trim().length > 0 || Boolean(item.children?.some(hasRenderableAgentItemSurface))
    case 'interleaved-explore':
      return item.items.some((interleavedItem) => {
        if (interleavedItem.kind === 'thinking-segment') {
          return interleavedItem.text.trim().length > 0
        }
        return hasRenderableAgentItemSurface(interleavedItem)
      })
    case 'explore':
      return item.items.some(hasRenderableAgentItemSurface)
    case 'system':
      return item.message.trim().length > 0
    case 'error':
      return item.message.trim().length > 0
    case 'log':
      return item.text.trim().length > 0
    case 'tool':
      return true
  }
}

/**
 * Compaction tool rows (Pi's PiCompaction, Claude Code's Compaction) are
 * context markers, not work: like the ContextCompactionDivider they stay
 * visible in the transcript instead of collapsing into "Worked for Xs".
 */
function isCompactionToolItem(item: AgentEventItem): boolean {
  return item.kind === 'tool' && isCompactionTool(item)
}

function isContextCompactionItem(item: AgentEventItem): boolean {
  if (item.kind !== 'system') return false
  const normalizedMessage = item.message.trim().toLowerCase()
  return (
    normalizedMessage === '[compacting]' ||
    normalizedMessage === '[compacted]' ||
    normalizedMessage === 'automatically compacting context' ||
    normalizedMessage === 'context automatically compacted'
  )
}

function isTranscriptStatusItem(item: AgentEventItem): boolean {
  return item.kind === 'system' && item.display === 'status'
}

function isSteeringTranscriptStatusItem(item: AgentEventItem): boolean {
  return (
    isTranscriptStatusItem(item) &&
    item.kind === 'system' &&
    (item.presentation === 'steering' || item.message.trim() === 'Steered conversation')
  )
}

function isReconnectTranscriptStatusItem(item: AgentEventItem): boolean {
  return (
    isTranscriptStatusItem(item) &&
    item.kind === 'system' &&
    item.presentation === 'reconnecting'
  )
}

/**
 * Plan documents (plan-mode proposals) are turn results, not work activity:
 * they must stay visible after the run completes instead of collapsing into
 * the "Worked for Xs" disclosure alongside tool calls.
 */
function isPlanDocumentItem(item: AgentEventItem): boolean {
  return item.kind === 'tool' && extractPlanDocumentPayload(item) !== null
}

function isLiveToolStatus(status: ToolItem['status']): boolean {
  return status === 'started' || status === 'streaming'
}

/**
 * True while the item contains a tool that is still running — e.g. a
 * background subagent row that outlives the text streamed after it. A block
 * holding such a tool must not read "Worked"/collapse, whatever its position.
 */
function workItemHasLiveTool(item: AgentEventItem): boolean {
  if (item.kind === 'tool') return isLiveToolStatus(item.status)
  if (item.kind === 'explore' || item.kind === 'interleaved-explore') {
    return item.items.some((child) => child.kind === 'tool' && isLiveToolStatus(child.status))
  }
  return false
}

function hasRenderableWorkSurface(item: AgentEventItem): boolean {
  // Transition notices stay in the collapsible work region alongside tool calls.
  if (isSteeringTranscriptStatusItem(item) || isReconnectTranscriptStatusItem(item)) return true
  return (
    hasRenderableAgentItemSurface(item) &&
    !isTranscriptStatusItem(item) &&
    !isContextCompactionItem(item) &&
    !isCompactionToolItem(item) &&
    !isPlanDocumentItem(item) &&
    item.kind !== 'assistant'
  )
}

function hasLaterRenderableWorkItem(
  items: AgentEventItem[],
  originalIdx: number,
  orderedIdx: number,
  orderedAgentItems: AgentEventItem[],
): boolean {
  for (let idx = orderedIdx + 1; idx < orderedAgentItems.length; idx += 1) {
    if (hasRenderableWorkSurface(orderedAgentItems[idx])) return true
  }

  for (let idx = originalIdx + 1; idx < items.length; idx += 1) {
    const laterItems = expandInterleavedWorkInArrivalOrder(items[idx])
    if (laterItems.some(hasRenderableWorkSurface)) return true
  }

  return false
}

function ProjectionPendingSkeletonBlock({
  minHeight,
  compact = false,
}: {
  minHeight: number
  compact?: boolean
}) {
  return (
    <div
      data-chat-projection-pending-block="true"
      aria-hidden="true"
      className="relative animate-pulse overflow-hidden"
      style={{ height: minHeight, minHeight }}
    >
      <ProjectionTextSkeleton minHeight={minHeight} compact={compact} />
    </div>
  )
}

function projectionPendingManifest(item: AgentRunEntry): ChatTurnRenderManifest | null {
  const pending = item.items.find((candidate) => (
    candidate.kind === 'system' && candidate.details?.projectionPending === true
  ))
  const manifest = pending?.kind === 'system'
    ? pending.details?.projectionPendingRenderManifest as ChatTurnRenderManifest | undefined
    : undefined
  return manifest?.version === 2 && Array.isArray(manifest.orderedBlocks) ? manifest : null
}

function projectionPendingLayoutPlan(item: AgentRunEntry): ChatTurnLayoutPlan | null {
  const pending = item.items.find((candidate) => (
    candidate.kind === 'system' && candidate.details?.projectionPending === true
  ))
  const layoutPlan = pending?.kind === 'system'
    ? pending.details?.projectionPendingLayoutPlan as ChatTurnLayoutPlan | undefined
    : undefined
  return layoutPlan?.version === CHAT_TURN_LAYOUT_PLAN_VERSION ? layoutPlan : null
}

// ----------------------------------------------------------------------------
// AgentMessageContent — render an agent run with planning transition.
// ----------------------------------------------------------------------------

interface AgentItemContentShellProps {
  agentItem: AgentEventItem
  isLast: boolean
  allowOffscreenCulling: boolean
  visualStyle: 'default' | 'inline-start'
  dimmedClasses: string
  dimmedStyle?: React.CSSProperties
  renderAgentItem: (item: AgentEventItem, isLast: boolean) => React.ReactNode
}

// Distance (px) outside the viewport within which an agent item stays mounted.
// Generous so normal scrolling never reveals a culled placeholder, while a
// single very long turn (hundreds of assistant/tool items — the byte-heavy,
// turn-light crash profile) still unmounts the items the user has scrolled far
// past, freeing their DOM/V8 footprint.
const AGENT_ITEM_CULL_ROOT_MARGIN_PX = 1200
// Below this measured height culling is not worth the remount churn.
const AGENT_ITEM_CULL_MIN_HEIGHT_PX = 24

/**
 * Item-level off-screen culling.
 *
 * `content-visibility` (turn-group level) skips layout/paint for off-screen
 * turns but keeps their DOM and retained JS allocations resident. A single turn
 * with hundreds of items is one on-screen turn group, so that mechanism never
 * helps it. This hook unmounts an individual item once it scrolls far past the
 * viewport, replacing it with a fixed-height spacer, and remounts it when the
 * user scrolls back — true item-level virtualization.
 *
 * It only culls an item *after* it has been measured while on-screen, so the
 * reserved height is always exact and remounting never shifts the scroll
 * position. Items that have never been on-screen (and the live last item) are
 * left mounted.
 */
function useAgentItemOffscreenCulling(isLast: boolean, enabled: boolean): {
  ref: React.RefObject<HTMLDivElement | null>
  isMounted: boolean
  culledHeight: number | null
} {
  const ref = React.useRef<HTMLDivElement | null>(null)
  const measuredHeightRef = React.useRef(0)
  const [isMounted, setIsMounted] = React.useState(true)
  const [culledHeight, setCulledHeight] = React.useState<number | null>(null)

  // Measure the rendered height while mounted so we can reserve it on cull.
  React.useLayoutEffect(() => {
    if (!isMounted) return undefined
    const element = ref.current
    if (!element) return undefined
    const measure = () => {
      const height = element.offsetHeight
      if (height > 0) measuredHeightRef.current = height
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return undefined
    const resizeObserver = new ResizeObserver(measure)
    resizeObserver.observe(element)
    return () => resizeObserver.disconnect()
  }, [isMounted])

  // The live last item is always changing and on-screen; never cull it. Final
  // responses and other top-level transcript primitives are already protected
  // by turn-row virtualization, so applying a second asynchronous observer to
  // them creates a visible blank frame when their row enters the viewport.
  React.useEffect(() => {
    if (isLast || !enabled) {
      setIsMounted(true)
      setCulledHeight(null)
      return undefined
    }
    const element = ref.current
    if (!element || typeof IntersectionObserver === 'undefined') return undefined
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setIsMounted(true)
          } else if (measuredHeightRef.current >= AGENT_ITEM_CULL_MIN_HEIGHT_PX) {
            setCulledHeight(measuredHeightRef.current)
            setIsMounted(false)
          }
        }
      },
      {
        rootMargin: `${AGENT_ITEM_CULL_ROOT_MARGIN_PX}px 0px ${AGENT_ITEM_CULL_ROOT_MARGIN_PX}px 0px`,
      },
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [enabled, isLast])

  return {
    ref,
    isMounted: enabled ? isMounted : true,
    culledHeight: enabled ? culledHeight : null,
  }
}

const AgentItemContentShell = React.memo(function AgentItemContentShell({
  agentItem,
  isLast,
  allowOffscreenCulling,
  visualStyle,
  dimmedClasses,
  dimmedStyle,
  renderAgentItem,
}: AgentItemContentShellProps) {
  const virtualRowGeometry = React.useContext(ChatVirtualRowGeometryContext)
  const cullingEnabled = allowOffscreenCulling && !virtualRowGeometry?.cullingSuspended
  const { ref, isMounted, culledHeight } = useAgentItemOffscreenCulling(
    isLast,
    cullingEnabled,
  )
  const rendered = isMounted ? renderAgentItem(agentItem, isLast) : null
  // Only bail out (render nothing) when mounted and there is genuinely nothing
  // to show. While culled we always render the height-reserving spacer.
  if (isMounted && !rendered) return null
  // Reconnect boundaries get their spacing from the disclosure segment so the
  // first row has the same inset below the divider as subsequent rows.
  // Other work items use bottom-only padding so the
  // gap between any two items (paired with the container's space-y-1) is
  // consistent. Block events previously used symmetric py-1.5, which left a
  // visibly larger gap after a collapsed tool row than after text.
  const itemClassName = clsx(
    visualStyle === 'inline-start' ? 'pl-3.5 pr-2' : 'px-2',
    !isReconnectTranscriptStatusItem(agentItem) && 'pb-1',
    dimmedClasses,
  )

  return (
    <div
      ref={ref}
      data-chat-agent-item-key={(agentItem as { key?: string }).key}
      data-chat-agent-item-culled={isMounted ? undefined : 'true'}
      className={itemClassName}
      style={isMounted ? dimmedStyle : { ...dimmedStyle, height: culledHeight ?? undefined }}
    >
      {isMounted ? (
        <AgentEventPayloadWrapper item={agentItem}>
          {rendered}
        </AgentEventPayloadWrapper>
      ) : null}
    </div>
  )
})

export function AgentMessageContent<TUser extends ChatTranscriptUserEntry>({
  item,
  lastRunFileChanges,
  dimmedClasses,
  dimmedStyle,
  visualStyle,
  onUndoFileChanges,
  onReviewFileChanges,
  fileChangeSummaryActionsDisabled,
  renderAgentItem,
  intraTurnUserEntries,
  renderUserMessage,
  userMessageIndex,
  userMessageDimmed,
  userMessageDimOpacity,
  timeLabel,
  suppressCopyResponseButton = false,
}: {
  item: { kind: 'agent'; entry: AgentRunEntry }
  lastRunFileChanges?: ChatFileChangeSummaryFile[]
  dimmedClasses: string
  dimmedStyle?: React.CSSProperties
  visualStyle: 'default' | 'inline-start'
  onUndoFileChanges?: (context: ChatFileChangeSummaryActionContext) => void | Promise<void>
  onReviewFileChanges?: (context: ChatFileChangeSummaryActionContext) => void | Promise<void>
  fileChangeSummaryActionsDisabled?: boolean
  renderAgentItem: (item: AgentEventItem, isLast: boolean) => React.ReactNode
  intraTurnUserEntries: readonly TUser[]
  renderUserMessage: (entry: TUser, args: ChatScrollableTranscriptUserMessageRenderArgs) => React.ReactNode
  userMessageIndex: number
  userMessageDimmed: boolean
  userMessageDimOpacity: number
  timeLabel?: string | null
  suppressCopyResponseButton?: boolean
}) {
  const { isAwaitingAgentEvent, isCompacting, isStreaming, lastAgentRunKey } = React.useContext(AgentStreamingContext)
  const asyncQuestionControls = useAsyncQuestionControls()

  const itemCount = item.entry.items.length
  const itemKey = `agent-${item.entry.key}`
  const isLastAgentRun = lastAgentRunKey === itemKey
  const workShellClassName = clsx(
    visualStyle === 'inline-start' ? 'pl-3.5 pr-2' : 'px-2',
    'pb-2',
    dimmedClasses,
  )
  const lastAssistantTextIndex = React.useMemo(() => {
    for (let idx = item.entry.items.length - 1; idx >= 0; idx -= 1) {
      const agentItem = item.entry.items[idx]
      if (agentItem.kind === 'assistant' && agentItem.text.trim().length > 0) return idx
    }
    return -1
  }, [item.entry.items])
  // Contract: the `isLast` flag we pass to `renderAgentItem` is gated on
  // `isStreaming` here so callers can safely forward it as their own
  // `isStreaming` prop without re-anding it (and without taking a dep on
  // `isStreaming` in their `useCallback`). Browser-shell's `chat-surface.tsx`
  // relies on this — if you change this gating, audit consumers of
  // `renderAgentItem` for code shaped like `isStreaming={isLast}`.
  const renderedEntries: Array<{
    key: string | number
    content: React.ReactElement
    agentItem: AgentEventItem
    isWorkItem: boolean
  }> = []

  for (let originalIdx = 0; originalIdx < item.entry.items.length; originalIdx += 1) {
    const agentItem = item.entry.items[originalIdx]
    if (!hasRenderableAgentItemSurface(agentItem)) continue

    if (isContextCompactionItem(agentItem)) {
      const hasLaterVisibleActivity = item.entry.items
        .slice(originalIdx + 1)
        .some((laterItem) => !isContextCompactionItem(laterItem) && hasRenderableAgentItemSurface(laterItem))
      const isActiveCompaction =
        isLastAgentRun &&
        (isCompacting || (isStreaming && !hasLaterVisibleActivity))
      const itemReactKey = (agentItem as { key?: string }).key ?? originalIdx
      const content = (
        <div
          key={itemReactKey}
          className={clsx(
            visualStyle === 'inline-start' ? 'px-0 py-4' : 'px-2 py-3',
            dimmedClasses,
          )}
          style={dimmedStyle}
        >
          <ContextCompactionDivider state={isActiveCompaction ? 'active' : 'completed'} />
        </div>
      )

      renderedEntries.push({
        key: itemReactKey,
        content,
        agentItem,
        isWorkItem: false,
      })
      continue
    }

    const orderedAgentItems = expandInterleavedWorkInArrivalOrder(agentItem)

    for (let orderedIdx = 0; orderedIdx < orderedAgentItems.length; orderedIdx += 1) {
      const orderedAgentItem = orderedAgentItems[orderedIdx]
      if (!hasRenderableAgentItemSurface(orderedAgentItem)) continue

      const isLastOrderedItem = originalIdx === itemCount - 1 && orderedIdx === orderedAgentItems.length - 1

      // Only an explicit provider final-answer phase can settle live work.
      // isFinal means this text segment completed, which is also true for
      // commentary. Untagged messages retain the completed-turn fallback.
      const isFinalAssistantText =
        orderedAgentItem.kind === 'assistant' &&
        !orderedAgentItem.asyncQuestions?.length &&
        orderedAgentItem.delivery !== 'async' &&
        orderedAgentItem.text.trim().length > 0 &&
        (orderedAgentItem.isFinal || originalIdx === lastAssistantTextIndex) &&
        !hasLaterRenderableWorkItem(item.entry.items, originalIdx, orderedIdx, orderedAgentItems) &&
        (!(isStreaming && isLastAgentRun) ||
          (orderedAgentItem.phase === 'final_answer' && originalIdx === lastAssistantTextIndex))
      const isWorkItem =
        !isFinalAssistantText &&
        !(orderedAgentItem.kind === 'assistant' && orderedAgentItem.phase === 'partial_answer'
          && orderedAgentItem.delivery !== 'async' && !orderedAgentItem.asyncQuestions?.length
          && orderedAgentItem.text.trim().length > 0) &&
        // Only the recovery action stays outside work. Open and answered
        // questions are normal activity, not permanent transcript badges.
        !(orderedAgentItem.kind === 'assistant' && orderedAgentItem.asyncQuestions?.length
          && asyncQuestionControls?.state(orderedAgentItem) === 'pending') &&
        !isPlanDocumentItem(orderedAgentItem) &&
        !isCompactionToolItem(orderedAgentItem) &&
        // Steering and reconnect notices belong to the active work region;
        // other status notices (stopped, provider-backoff) stay top-level.
        (!isTranscriptStatusItem(orderedAgentItem) ||
          isSteeringTranscriptStatusItem(orderedAgentItem) ||
          isReconnectTranscriptStatusItem(orderedAgentItem))
      const itemReactKey = (orderedAgentItem as { key?: string }).key ?? `${originalIdx}-${orderedIdx}`
      const content = (
        <AgentItemContentShell
          key={itemReactKey}
          agentItem={orderedAgentItem}
          isLast={isStreaming && isLastAgentRun && isLastOrderedItem}
          allowOffscreenCulling={isWorkItem}
          visualStyle={visualStyle}
          dimmedClasses={dimmedClasses}
          dimmedStyle={dimmedStyle}
          renderAgentItem={renderAgentItem}
        />
      )

      renderedEntries.push({
        key: itemReactKey,
        content,
        agentItem: orderedAgentItem,
        isWorkItem,
      })
    }
  }

  const workEntries = renderedEntries.filter((entry) => entry.isWorkItem && !isSteeringTranscriptStatusItem(entry.agentItem))
  const finalEntries = renderedEntries.filter((entry) => !entry.isWorkItem)
  const finalAgentResponseParts: string[] = []
  let finalAnswerStartedAtMs: number | undefined
  let hasFinalText = false
  for (const entry of finalEntries) {
    if (entry.agentItem.kind !== 'assistant' || entry.agentItem.asyncQuestions?.length || entry.agentItem.delivery === 'async') continue
    const responsePart = entry.agentItem.text.trim()
    if (responsePart) {
      finalAgentResponseParts.push(responsePart)
      // A visible partial answer contributes to copy/review, but must not stop
      // the live work timer or collapse the following tool activity.
      if (entry.agentItem.phase !== 'partial_answer' || !(isStreaming && isLastAgentRun)) {
        hasFinalText = true
        if (entry.agentItem.phase !== 'partial_answer') {
          finalAnswerStartedAtMs = entry.agentItem.startedAtMs ?? finalAnswerStartedAtMs
        }
      }
    }
  }
  const finalAgentResponseText = finalAgentResponseParts.join('\n\n')
  const hasErrorWorkItem = workEntries.some((entry) => entry.agentItem.kind === 'error')
  const hasCompactionBoundary = finalEntries.some(
    (entry) => isContextCompactionItem(entry.agentItem) || isCompactionToolItem(entry.agentItem),
  )
  const fileChanges = React.useMemo(
    () => lastRunFileChanges ?? collectChatFileChanges(item.entry.items),
    [lastRunFileChanges, item.entry.items],
  )
  const reviewSummaryAvailable = hasFinalText && fileChanges.length > 0

  React.useEffect(() => {
    if (!isReviewDebugEnabled() || (!isLastAgentRun && fileChanges.length === 0)) return
    const hasReviewHandler = isLastAgentRun && Boolean(onReviewFileChanges)
    logChatReviewDiffTranscript('review-summary-state', {
      runId: item.entry.runId,
      turnId: item.entry.turnId ?? null,
      itemKey,
      isLastAgentRun,
      isStreaming,
      hasFinalText,
      ...fileChangeSummaryDebugDetails(fileChanges),
      available: reviewSummaryAvailable,
      enabled: reviewSummaryAvailable && hasReviewHandler && !fileChangeSummaryActionsDisabled,
      hasReviewHandler,
      actionsDisabled: Boolean(fileChangeSummaryActionsDisabled),
      hiddenReason: reviewSummaryAvailable
        ? null
        : !hasFinalText
          ? 'waiting-for-final-text'
          : 'no-file-changes',
    })
  }, [
    fileChangeSummaryActionsDisabled,
    fileChanges,
    hasFinalText,
    isLastAgentRun,
    isStreaming,
    item.entry.runId,
    item.entry.turnId,
    itemKey,
    onReviewFileChanges,
    reviewSummaryAvailable,
  ])

  const fileChangeSummary = reviewSummaryAvailable
    ? (
        <div
          key={`${itemKey}-files-changed`}
          className={clsx(
            visualStyle === 'inline-start' ? 'pl-3.5 pr-2' : 'px-2',
            'pb-3 pt-1',
            dimmedClasses,
          )}
          style={dimmedStyle}
        >
          <FileChangesSummaryCard
            run={item.entry}
            files={fileChanges}
            onUndoFileChanges={isLastAgentRun ? onUndoFileChanges : undefined}
            onReviewFileChanges={isLastAgentRun ? onReviewFileChanges : undefined}
            actionsDisabled={fileChangeSummaryActionsDisabled}
          />
        </div>
      )
    : null

  const renderedItems: React.ReactNode[] = []
  type PendingWorkSegment =
    | { kind: 'work'; entry: (typeof renderedEntries)[number] }
    | { kind: 'pinned'; key: string; node: React.ReactNode }
    | { kind: 'boundary'; entry: (typeof renderedEntries)[number] }
  const pendingSegments: PendingWorkSegment[] = []
  let workBlockIndex = 0
  let nextIntraTurnUserEntryIndex = 0
  let lastRenderedContentKind: 'agent' | 'intra-turn-user' | null = null

  const lastWorkEntry = workEntries.length > 0 ? workEntries[workEntries.length - 1] : undefined

  const flushWorkEntries = (hasFollowingContent: boolean) => {
    if (pendingSegments.length === 0) return
    const segs = pendingSegments.splice(0, pendingSegments.length)
    const workEntriesInBlock = segs.flatMap((seg) =>
      seg.kind === 'work' || seg.kind === 'boundary' ? [seg.entry] : [])

    if (workEntriesInBlock.length === 0) {
      // Only pinned transition content accumulated (no work yet) — render top-level.
      for (const seg of segs) {
        if (seg.kind === 'pinned') {
          renderedItems.push(seg.node)
          lastRenderedContentKind = 'intra-turn-user'
        }
      }
      return
    }

    // A known final answer settles the last work block before hooks finish.
    // Commentary and async questions cannot settle it. Earlier blocks superseded by later work do
    // collapse once their successor block exists — unless they still contain a
    // live tool (a background subagent keeps its block "Working" from a prior
    // position within the current run). Only the last run can be active: a
    // background row left 'started' by a cancelled turn must not re-expand its
    // block whenever a later turn streams. The isStreaming gate protects
    // against stuck-started items on history rehydration.
    const containsLastWorkEntry = lastWorkEntry !== undefined && workEntriesInBlock.includes(lastWorkEntry)
    const blockHasLiveToolChild = workEntriesInBlock.some((entry) => workItemHasLiveTool(entry.agentItem))
    const isActiveWorkBlock = isStreaming && isLastAgentRun &&
      ((containsLastWorkEntry && !hasFinalText) || blockHasLiveToolChild)

    // Coalesce consecutive work entries into one collapsible body; pinned
    // transition content breaks the body run but keeps one shared header/toggle.
    const disclosureSegments: WorkDisclosureSegment[] = []
    let workRun: typeof workEntriesInBlock = []
    const flushWorkRun = () => {
      if (workRun.length === 0) return
      disclosureSegments.push({
        kind: 'work',
        key: `work-${workRun[0].key}`,
        node: workRun.map((entry) => entry.content),
      })
      workRun = []
    }
    for (const seg of segs) {
      if (seg.kind === 'work') {
        workRun.push(seg.entry)
      } else {
        flushWorkRun()
        disclosureSegments.push(seg.kind === 'boundary'
          ? {
              kind: 'pinned',
              key: `boundary-${seg.entry.key}`,
              node: seg.entry.content,
              isCompaction: isContextCompactionItem(seg.entry.agentItem) || isCompactionToolItem(seg.entry.agentItem),
              // The disclosure shell already supplies the transcript inset;
              // cancel the boundary item's nested AgentItemContentShell inset.
              className: clsx(
                visualStyle === 'inline-start' ? '-ml-3.5 -mr-2' : '-mx-2',
                isReconnectTranscriptStatusItem(seg.entry.agentItem) && 'pt-2',
              ),
            }
          : { kind: 'pinned', key: seg.key, node: seg.node })
      }
    }
    flushWorkRun()

    renderedItems.push(
      <div
        key={`${itemKey}-worked-${workBlockIndex++}`}
        className={workShellClassName}
        style={dimmedStyle}
      >
        <WorkedActivityDisclosure
          workItems={workEntriesInBlock.map((entry) => entry.agentItem)}
          finalAnswerStartedAtMs={containsLastWorkEntry ? finalAnswerStartedAtMs : undefined}
          isActive={isActiveWorkBlock}
          defaultOpen={isActiveWorkBlock}
          hasError={hasErrorWorkItem}
          hasFollowingContent={hasFollowingContent}
          bodyClassName={visualStyle === 'inline-start' ? '-ml-3.5 -mr-2' : '-mx-2'}
          segments={disclosureSegments}
        />
      </div>,
    )
    lastRenderedContentKind = 'agent'
  }

  const renderIntraTurnUserEntry = (entry: TUser, showSteerIntent = false): React.ReactNode => (
    <div
      key={`user-${entry.key}`}
      data-message-key={`user-${entry.key}`}
      className={clsx(
        visualStyle === 'inline-start' ? 'pl-2 pr-0.5 pb-2 pt-1' : 'px-1 pb-2',
        dimmedClasses,
      )}
      style={dimmedStyle}
    >
      {showSteerIntent && entry.delivery === 'steer' && !isQuestionAnswerSteering(undefined, entry) ? (
        <div data-chat-steer-intent className="mb-1 flex items-center gap-1.5 text-xs text-muted-foreground">
          <Redo2 size={12} aria-hidden="true" />
          <span>Steer</span>
        </div>
      ) : null}
      {renderUserMessage(entry, {
        index: userMessageIndex,
        isDimmed: userMessageDimmed,
        dimOpacity: userMessageDimOpacity,
        visualStyle,
      })}
    </div>
  )

  const renderNextIntraTurnUserEntry = () => {
    const entry = intraTurnUserEntries[nextIntraTurnUserEntryIndex]
    if (!entry) return
    nextIntraTurnUserEntryIndex += 1
    renderedItems.push(renderIntraTurnUserEntry(entry, true))
    lastRenderedContentKind = 'intra-turn-user'
  }

  const takeNextIntraTurnUserEntry = (): TUser | null => {
    const entry = intraTurnUserEntries[nextIntraTurnUserEntryIndex]
    if (!entry) return null
    nextIntraTurnUserEntryIndex += 1
    return entry
  }

  // Pin status rows that mark an in-progress transition inside one continuous
  // work region. Steering additionally pins its user bubble; reconnecting stays
  // visible while the surrounding tool activity shares one Working/Worked
  // header and timer.
  for (const entry of renderedEntries) {
    // Compaction is a visible context marker, not the end of this turn's
    // activity. Pin it without flushing the shared header/timer. A standalone
    // /compact still stays top-level and must not manufacture a work drawer.
    if ((isContextCompactionItem(entry.agentItem) || isCompactionToolItem(entry.agentItem))
      && pendingSegments.some((segment) => segment.kind === 'work' || segment.kind === 'boundary')) {
      pendingSegments.push({ kind: 'boundary', entry })
      continue
    }
    if (entry.isWorkItem) {
      if (isSteeringTranscriptStatusItem(entry.agentItem)) {
        const bubble = takeNextIntraTurnUserEntry()
        if (bubble) {
          pendingSegments.push({
            kind: 'pinned',
            key: `user-${bubble.key}`,
            node: renderIntraTurnUserEntry(bubble),
          })
        }
        // Question replies retain their bubble and ordering without a redundant
        // steering label. Ordinary steering keeps its confirmation visible.
        const steeringSource = entry.agentItem.kind === 'system' ? entry.agentItem.details?.steeringSource : undefined
        const isQuestionAnswer = isQuestionAnswerSteering(steeringSource, bubble)
        if (!isQuestionAnswer) {
          pendingSegments.push({ kind: 'boundary', entry })
        }
        continue
      }
      if (isReconnectTranscriptStatusItem(entry.agentItem)) {
        pendingSegments.push({ kind: 'boundary', entry })
        continue
      }
      pendingSegments.push({ kind: 'work', entry })
      continue
    }

    flushWorkEntries(true)
    renderedItems.push(entry.content)
    lastRenderedContentKind = 'agent'
  }

  flushWorkEntries(Boolean(fileChangeSummary))
  // Steer bubbles whose "Steered conversation" notice has not arrived yet
  // (optimistic, pre-round-trip) render top-level at the tail.
  while (nextIntraTurnUserEntryIndex < intraTurnUserEntries.length) {
    renderNextIntraTurnUserEntry()
  }
  if (fileChangeSummary) {
    renderedItems.push(fileChangeSummary)
    lastRenderedContentKind = 'agent'
  }

  const pendingManifest = projectionPendingManifest(item.entry)
  const pendingLayoutPlan = projectionPendingLayoutPlan(item.entry)
  if (pendingManifest) {
    // A prepared response has one geometry owner. Do not reconstruct Worked,
    // reconnect, or file-card UI during loading: its wrappers/minimum heights
    // create a second layout that can disagree with the prepared reservation.
    const pendingItems: React.ReactNode[] = []
    const usedSteerOrdinals = new Set<number>()
    let nextPendingSteerOrdinal = 0
    const contentHeight = Math.max(0, pendingLayoutPlan
      ? pendingLayoutPlan.height - (pendingLayoutPlan.includeAgentRunActions ? CHAT_AGENT_RUN_ACTIONS_HEIGHT_PX : 0)
      : estimateChatTurnRenderManifestHeight(pendingManifest, 72, { includeAgentRunActions: false }) ?? 56)
    let skeletonStart = 0
    let blockTop = 0
    const appendSkeletonThrough = (offset: number) => {
      const end = Math.min(contentHeight, Math.max(skeletonStart, offset))
      if (end > skeletonStart) {
        pendingItems.push(<ProjectionPendingSkeletonBlock key={`skeleton-${pendingItems.length}`}
          minHeight={end - skeletonStart} compact={end - skeletonStart <= 64} />)
      }
      skeletonStart = end
    }
    pendingManifest.orderedBlocks.forEach((blockRef, orderedIndex) => {
      const layoutBlock = pendingLayoutPlan?.blocks[orderedIndex]
      if (blockRef.kind === 'work') {
        const block = pendingManifest.workBlocks[blockRef.blockIndex]
        let segmentTop = blockTop + 24
        const workCount = block?.segments.filter((segment) => segment.kind === 'work').length ?? 0
        block?.segments.forEach((segment, segmentIndex) => {
          if (segment.kind === 'steering') {
            // A pending continuation can start after hydrated parent steers.
            // Keep their bubbles before this run's skeleton and reply instead
            // of moving them to the unmatched-reply tail below.
            while (nextPendingSteerOrdinal < Math.min(segment.steerOrdinal, intraTurnUserEntries.length)) {
              const preceding = intraTurnUserEntries[nextPendingSteerOrdinal]
              if (preceding) pendingItems.push(renderIntraTurnUserEntry(preceding))
              usedSteerOrdinals.add(nextPendingSteerOrdinal++)
            }
            const bubble = intraTurnUserEntries[segment.steerOrdinal]
            if (bubble && !usedSteerOrdinals.has(segment.steerOrdinal)) {
              appendSkeletonThrough(segmentTop)
              usedSteerOrdinals.add(segment.steerOrdinal)
              pendingItems.push(renderIntraTurnUserEntry(bubble))
            }
            nextPendingSteerOrdinal = Math.max(nextPendingSteerOrdinal, segment.steerOrdinal + 1)
          }
          if (segment.kind === 'work') {
            if (block.hasError) segmentTop += (8 + (layoutBlock?.workBodyHeight ?? 0)) / Math.max(1, workCount)
          } else {
            segmentTop += layoutBlock?.workSegmentHeights?.[segmentIndex] ?? 28
          }
        })
      }
      blockTop += layoutBlock?.height ?? 0
    })
    appendSkeletonThrough(contentHeight)
    intraTurnUserEntries.forEach((entry, steerOrdinal) => {
      if (!usedSteerOrdinals.has(steerOrdinal)) pendingItems.push(renderIntraTurnUserEntry(entry, true))
    })
    // Contain the absolute sr-only label in its row so it cannot add overflow
    // to the outer transcript wrapper and create a second scrollbar.
    renderedItems.splice(0, renderedItems.length,
      <div key="projection-pending" data-chat-projection-pending="true" role="status"
        aria-label="Loading earlier response…"
        className={clsx('relative', visualStyle === 'inline-start' ? 'pl-3.5 pr-2' : 'px-2', dimmedClasses)}
        style={dimmedStyle}>
        {pendingItems}
        <span className="sr-only">Loading earlier response…</span>
      </div>,
    )
    lastRenderedContentKind = 'agent'
  }

  const hasIntraTurnUserEntries = intraTurnUserEntries.length > 0
  if (hasIntraTurnUserEntries && lastRenderedContentKind === 'agent') {
    renderedItems.push(
      <AgentRunCopyButton
        key={`${itemKey}-copy-response`}
        itemKey={itemKey}
        responseText={finalAgentResponseText}
        dimmedClasses={dimmedClasses}
        dimmedStyle={dimmedStyle}
        visualStyle={visualStyle}
        timeLabel={timeLabel}
        suppressCopyResponseButton={suppressCopyResponseButton}
      />,
    )
  }

  const hasPendingQuestion = workEntries.some(({ agentItem }) =>
    agentItem.kind === 'tool' && agentItem.status === 'pending' && isQuestionTool(agentItem))
  const showPlanningDuringGap = isLastAgentRun && (isAwaitingAgentEvent || isCompacting) && !hasCompactionBoundary && !hasPendingQuestion

  return (
    <AgentRunContent
      itemKey={itemKey}
      responseText={finalAgentResponseText}
      dimmedClasses={dimmedClasses}
      dimmedStyle={dimmedStyle}
      visualStyle={visualStyle}
      timeLabel={timeLabel}
      suppressCopyResponseButton={suppressCopyResponseButton}
      renderTrailingCopyButton={!hasIntraTurnUserEntries}
    >
      <PlanningTransition
        hasContent={renderedItems.length > 0}
        isAwaitingMore={showPlanningDuringGap}
        planningShellClassName={workShellClassName}
        planningShellStyle={dimmedStyle}
      >
        {renderedItems}
      </PlanningTransition>
    </AgentRunContent>
  )
}
