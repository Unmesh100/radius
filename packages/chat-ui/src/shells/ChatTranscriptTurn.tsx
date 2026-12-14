import * as React from 'react'
import clsx from 'clsx'
import type { AgentEventItem, AgentRunEntry, InterleavedItem } from '@inspector/chat-core'
import { type UndoBaseline } from '../contexts/UndoBaselineContext'
import type { ChatTranscriptUserEntry } from '../contexts/ChatTranscriptUserEntry'
import { buildChatHistoryString } from './copyChatHistory'
import { type ChatFileChangeSummaryActionContext, type ChatFileChangeSummaryFile } from './ChatFileChangesSummary'
import { type ChatScrollableTranscriptUserMessageRenderArgs } from './ChatScrollableTranscript'
import { type TurnGroup, MIN_MEASURED_TURN_GROUP_HEIGHT_PX } from './chatTranscriptLayout'
import { AgentMessageContent } from './ChatAgentMessage'

const OFFSCREEN_TURN_GROUP_INTRINSIC_SIZE = 'auto 28rem'

function parseTimestampMs(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (value instanceof Date) {
    const timestampMs = value.getTime()
    return Number.isFinite(timestampMs) ? timestampMs : undefined
  }
  if (typeof value === 'string') {
    const timestampMs = Date.parse(value)
    return Number.isFinite(timestampMs) ? timestampMs : undefined
  }
  return undefined
}

function maxTimestampMs(current: number | undefined, ...values: unknown[]): number | undefined {
  let next = current
  for (const value of values) {
    const timestampMs = parseTimestampMs(value)
    if (timestampMs === undefined) continue
    next = next === undefined ? timestampMs : Math.max(next, timestampMs)
  }
  return next
}

function getAgentItemLatestTimestampMs(item: AgentEventItem | InterleavedItem): number | undefined {
  let latest = maxTimestampMs(
    undefined,
    (item as { startedAtMs?: unknown }).startedAtMs,
    (item as { completedAtMs?: unknown }).completedAtMs,
  )

  if (item.kind === 'thinking') {
    for (const child of item.children ?? []) {
      latest = maxTimestampMs(latest, getAgentItemLatestTimestampMs(child))
    }
  } else if (item.kind === 'explore' || item.kind === 'interleaved-explore') {
    for (const child of item.items) {
      latest = maxTimestampMs(latest, getAgentItemLatestTimestampMs(child))
    }
  } else if (item.kind === 'tool') {
    for (const content of item.contentHistory ?? []) {
      latest = maxTimestampMs(latest, content.startedAtMs, content.completedAtMs)
    }
  }

  return latest
}

function getAgentRunLatestTimestampMs(run: AgentRunEntry): number | undefined {
  return run.items.reduce<number | undefined>(
    (latest, item) => maxTimestampMs(latest, getAgentItemLatestTimestampMs(item)),
    undefined,
  )
}

function getUserEntrySentAtMs(entry: ChatTranscriptUserEntry): number | undefined {
  return parseTimestampMs((entry as { sentAt?: unknown }).sentAt)
}

function formatTranscriptTime(timestampMs: number | undefined): string | null {
  if (timestampMs === undefined) return null
  return new Date(timestampMs).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

function AgentContentPlaceholder({
  visualStyle,
  minHeight,
}: {
  visualStyle: 'default' | 'inline-start'
  minHeight: string
}) {
  return (
    <div
      data-chat-suspended-agent-content="true"
      aria-hidden="true"
      className={clsx(
        visualStyle === 'inline-start' ? 'pl-3.5 pr-2' : 'px-2',
        'pb-2',
      )}
      style={{ minHeight }}
    />
  )
}

// ----------------------------------------------------------------------------
// TurnGroupContent — user message + agent run with dim/undo cascade.
// ----------------------------------------------------------------------------

interface TurnGroupContentProps<TUser extends ChatTranscriptUserEntry> {
  group: TurnGroup<TUser>
  measurementIdentity: string
  lastRunFileChanges?: ChatFileChangeSummaryFile[]
  index: number
  editingIndex: number | null
  undoBaseline: UndoBaseline | null
  visualStyle: 'default' | 'inline-start'
  isLastGroup: boolean
  containOffscreenTurnGroups: boolean
  measuredIntrinsicHeight?: number
  suspended: boolean
  placeholderMinHeight: string
  animateUserMessageEntrance: boolean
  onUndoFileChanges?: (context: ChatFileChangeSummaryActionContext) => void | Promise<void>
  onReviewFileChanges?: (context: ChatFileChangeSummaryActionContext) => void | Promise<void>
  fileChangeSummaryActionsDisabled?: boolean
  suppressAgentRunCopyButton: boolean
  onTurnGroupMeasuredHeightChange: (key: string, height: number, measurementIdentity: string) => void
  renderUserMessage: (entry: TUser, args: ChatScrollableTranscriptUserMessageRenderArgs) => React.ReactNode
  renderAgentItem: (item: AgentEventItem, isLast: boolean) => React.ReactNode
}

function resolveTurnGroupIntrinsicSize(measuredHeight: number | undefined): string {
  if (
    measuredHeight !== undefined &&
    Number.isFinite(measuredHeight) &&
    measuredHeight >= MIN_MEASURED_TURN_GROUP_HEIGHT_PX
  ) {
    return `auto ${Math.ceil(measuredHeight)}px`
  }
  return OFFSCREEN_TURN_GROUP_INTRINSIC_SIZE
}

/**
 * When a turn body is replaced by a suspended placeholder we must keep the turn
 * group occupying the same vertical space it had with real content, otherwise
 * the transcript collapses, the browser clamps `scrollTop`, and the saved scroll
 * anchor is corrupted on the next visibility flip.
 *
 * `containIntrinsicSize` (from `containOffscreen`) only reserves height while the
 * element is *off-screen*; `content-visibility: auto` lays the element out
 * normally once it is at/near the viewport — which is precisely where the user's
 * anchor sits. A real `min-height` reserves the measured height on-screen too, so
 * suspending is height-stable regardless of scroll position.
 */
function resolveSuspendedReservedHeight(measuredHeight: number | undefined): number | undefined {
  if (
    measuredHeight !== undefined &&
    Number.isFinite(measuredHeight) &&
    measuredHeight >= MIN_MEASURED_TURN_GROUP_HEIGHT_PX
  ) {
    return Math.ceil(measuredHeight)
  }
  return undefined
}

export function measureTurnGroupElementHeight(element: HTMLElement): number {
  return Math.max(
    element.offsetHeight,
    element.getBoundingClientRect().height,
  )
}

function buildTurnGroupStyle(
  minHeight: number | undefined,
  containOffscreen: boolean,
  measuredIntrinsicHeight: number | undefined,
): React.CSSProperties | undefined {
  if (!minHeight && !containOffscreen) return undefined
  return {
    ...(minHeight ? { minHeight } : {}),
    ...(containOffscreen
      ? {
          contentVisibility: 'auto',
          containIntrinsicSize: resolveTurnGroupIntrinsicSize(measuredIntrinsicHeight),
        }
      : {}),
  }
}

function TurnGroupContent<TUser extends ChatTranscriptUserEntry>({
  group,
  measurementIdentity,
  lastRunFileChanges,
  index,
  editingIndex,
  undoBaseline,
  visualStyle,
  isLastGroup,
  containOffscreenTurnGroups,
  measuredIntrinsicHeight,
  suspended,
  placeholderMinHeight,
  animateUserMessageEntrance,
  onUndoFileChanges,
  onReviewFileChanges,
  fileChangeSummaryActionsDisabled,
  suppressAgentRunCopyButton,
  onTurnGroupMeasuredHeightChange,
  renderUserMessage,
  renderAgentItem,
}: TurnGroupContentProps<TUser>) {
  const turnGroupRef = React.useRef<HTMLDivElement | null>(null)

  const isBelowEditing = editingIndex !== null && index > editingIndex
  const isBelowUndoBaseline =
    undoBaseline !== null &&
    (group.userEntry.turnIndex > undoBaseline.turnIndex ||
      (group.userEntry.turnIndex === undoBaseline.turnIndex && index > undoBaseline.listIndex))
  const isAgentContentAtUndoBaseline =
    undoBaseline !== null &&
    group.userEntry.turnIndex === undoBaseline.turnIndex &&
    index === undoBaseline.listIndex &&
    Boolean(group.agentItem)

  const isUserDimmed = isBelowEditing || isBelowUndoBaseline
  const isAgentDimmed = isBelowEditing || isBelowUndoBaseline || isAgentContentAtUndoBaseline
  const userDimmedOpacity = isBelowUndoBaseline ? 0.22 : isBelowEditing ? 0.4 : 1
  const agentDimmedOpacity =
    isBelowUndoBaseline || isAgentContentAtUndoBaseline ? 0.22 : isBelowEditing ? 0.4 : 1

  const userDimmedClasses = clsx('transition-opacity duration-150', {
    'pointer-events-none': isUserDimmed,
  })
  const userDimmedStyle = isUserDimmed ? { opacity: userDimmedOpacity } : undefined
  const agentDimmedClasses = clsx('transition-opacity duration-150', {
    'pointer-events-none': isAgentDimmed,
  })
  const agentDimmedStyle = isAgentDimmed ? { opacity: agentDimmedOpacity } : undefined

  const itemKey = `user-${group.userEntry.key}`
  const getTurnCopyText = React.useCallback(() => {
    return buildChatHistoryString(
      [group.userEntry],
      group.agentItem ? [group.agentItem.entry] : [],
    ) ?? undefined
  }, [group.agentItem, group.userEntry])
  const agentRunTimeLabel = React.useMemo(() => {
    if (!group.agentItem) return null
    return formatTranscriptTime(
      maxTimestampMs(
        getAgentRunLatestTimestampMs(group.agentItem.entry),
        getUserEntrySentAtMs(group.userEntry),
      ),
    )
  }, [group.agentItem, group.userEntry])
  const containOffscreen = containOffscreenTurnGroups && !isLastGroup
  // A suspended body does not reflect the turn's real
  // height, so it must never overwrite the measured height the layout relies on.
  const suspendedReservedHeight =
    suspended
      ? resolveSuspendedReservedHeight(measuredIntrinsicHeight)
      : undefined
  const turnGroupStyle = React.useMemo(
    () => buildTurnGroupStyle(suspendedReservedHeight, containOffscreen, measuredIntrinsicHeight),
    [containOffscreen, suspendedReservedHeight, measuredIntrinsicHeight],
  )

  const reportTurnGroupHeight = React.useCallback((element: HTMLElement) => {
    const measuredHeight = measureTurnGroupElementHeight(element)
    if (measuredHeight >= MIN_MEASURED_TURN_GROUP_HEIGHT_PX) {
      onTurnGroupMeasuredHeightChange(group.userEntry.key, measuredHeight, measurementIdentity)
    }
  }, [group.userEntry.key, measurementIdentity, onTurnGroupMeasuredHeightChange])

  React.useLayoutEffect(() => {
    if (containOffscreen || suspended) return undefined
    const element = turnGroupRef.current
    if (!element) return undefined

    reportTurnGroupHeight(element)

    if (typeof ResizeObserver === 'undefined') return undefined
    const resizeObserver = new ResizeObserver(() => reportTurnGroupHeight(element))
    resizeObserver.observe(element)
    return () => resizeObserver.disconnect()
  }, [
    containOffscreen,
    suspended,
    reportTurnGroupHeight,
  ])

  return (
    <div
      ref={turnGroupRef}
      data-message-key={itemKey}
      data-chat-turn-group="true"
      data-chat-turn-measurement-identity={measurementIdentity}
      data-chat-turn-offscreen-contained={containOffscreen ? 'true' : undefined}
      style={turnGroupStyle}
    >
      <div
        className={clsx(
          visualStyle === 'inline-start' ? 'pl-2 pr-0.5 pb-1 pt-1.5' : 'px-1 pb-2',
          userDimmedClasses,
        )}
        style={userDimmedStyle}
      >
        <div
          data-first-user-message-entrance={animateUserMessageEntrance ? '' : undefined}
        >
          {renderUserMessage(group.userEntry, {
            index,
            isDimmed: isUserDimmed,
            dimOpacity: userDimmedOpacity,
            visualStyle,
            getCopyText: getTurnCopyText,
          })}
        </div>
      </div>

      {/* Keep this frame mounted while the pending run becomes a real run, so
          its first-submit reveal shares the user message's original timeline. */}
      <div data-chat-agent-response="" className="contents">
        {group.agentItem && suspended ? (
          <AgentContentPlaceholder
            visualStyle={visualStyle}
            minHeight={placeholderMinHeight}
          />
        ) : group.agentItem ? (
          <AgentMessageContent
            item={group.agentItem}
            lastRunFileChanges={lastRunFileChanges}
            dimmedClasses={agentDimmedClasses}
            dimmedStyle={agentDimmedStyle}
            visualStyle={visualStyle}
            onUndoFileChanges={onUndoFileChanges}
            onReviewFileChanges={onReviewFileChanges}
            fileChangeSummaryActionsDisabled={fileChangeSummaryActionsDisabled}
            renderAgentItem={renderAgentItem}
            intraTurnUserEntries={group.intraTurnUserEntries}
            renderUserMessage={renderUserMessage}
            userMessageIndex={index}
            userMessageDimmed={isAgentDimmed}
            userMessageDimOpacity={agentDimmedOpacity}
            timeLabel={agentRunTimeLabel}
            suppressCopyResponseButton={suppressAgentRunCopyButton}
          />
        ) : null}
      </div>
    </div>
  )
}

export function areTranscriptEntriesShallowEqual<TUser extends object>(
  left: TUser,
  right: TUser,
): boolean {
  if (left === right) return true
  const leftKeys = Object.keys(left) as Array<keyof TUser>
  const rightKeys = Object.keys(right) as Array<keyof TUser>
  return leftKeys.length === rightKeys.length
    && leftKeys.every((key) => Object.is(left[key], right[key]))
}

function areTranscriptEntryListsEqual<TUser extends object>(
  left: readonly TUser[],
  right: readonly TUser[],
): boolean {
  return left === right
    || (
      left.length === right.length
      && left.every((entry, index) => areTranscriptEntriesShallowEqual(entry, right[index]!))
    )
}

function areTurnGroupContentPropsEqual<TUser extends ChatTranscriptUserEntry>(
  prev: TurnGroupContentProps<TUser>,
  next: TurnGroupContentProps<TUser>,
): boolean {
  const agentEntryEqual =
    prev.group.agentItem?.entry === next.group.agentItem?.entry ||
    (
      prev.suspended &&
      next.suspended &&
      Boolean(prev.group.agentItem) === Boolean(next.group.agentItem)
    )

  return (
    areTranscriptEntriesShallowEqual(prev.group.userEntry, next.group.userEntry) &&
    prev.measurementIdentity === next.measurementIdentity &&
    agentEntryEqual &&
    areTranscriptEntryListsEqual(prev.lastRunFileChanges ?? [], next.lastRunFileChanges ?? []) &&
    areTranscriptEntryListsEqual(
      prev.group.intraTurnUserEntries,
      next.group.intraTurnUserEntries,
    ) &&
    prev.index === next.index &&
    prev.editingIndex === next.editingIndex &&
    prev.undoBaseline === next.undoBaseline &&
    prev.visualStyle === next.visualStyle &&
    prev.isLastGroup === next.isLastGroup &&
    prev.containOffscreenTurnGroups === next.containOffscreenTurnGroups &&
    prev.measuredIntrinsicHeight === next.measuredIntrinsicHeight &&
    prev.suspended === next.suspended &&
    prev.placeholderMinHeight === next.placeholderMinHeight &&
    prev.animateUserMessageEntrance === next.animateUserMessageEntrance &&
    prev.onUndoFileChanges === next.onUndoFileChanges &&
    prev.onReviewFileChanges === next.onReviewFileChanges &&
    prev.fileChangeSummaryActionsDisabled === next.fileChangeSummaryActionsDisabled &&
    prev.suppressAgentRunCopyButton === next.suppressAgentRunCopyButton &&
    prev.onTurnGroupMeasuredHeightChange === next.onTurnGroupMeasuredHeightChange &&
    prev.renderUserMessage === next.renderUserMessage &&
    prev.renderAgentItem === next.renderAgentItem
  )
}

export const MemoizedTurnGroupContent = React.memo(
  TurnGroupContent,
  areTurnGroupContentPropsEqual,
) as typeof TurnGroupContent
