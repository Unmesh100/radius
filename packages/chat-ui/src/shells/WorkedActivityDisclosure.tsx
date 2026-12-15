import { isDocumentHidden } from '../helpers/isDocumentHidden'
import * as React from 'react'
import clsx from 'clsx'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { ChevronRight } from 'lucide-react'
import type { AgentEventItem } from '@inspector/chat-core'
import { TranscriptPlaybackContext } from '../contexts/TranscriptPlaybackContext'
import { ChatVirtualRowGeometryContext } from '../contexts/ChatVirtualRowGeometryContext'
import { formatDurationShort } from '../helpers/streamingTextUtils'
import { isTurnWorktreeDiffTool } from './ChatFileChangesSummary'

function getAgentItemStartedAtMs(item: AgentEventItem): number | undefined {
  if (
    (item.kind === 'thinking' || item.kind === 'interleaved-explore' || item.kind === 'tool' || item.kind === 'assistant') &&
    typeof item.startedAtMs === 'number'
  ) {
    return item.startedAtMs
  }
  return undefined
}

function getAgentItemCompletedAtMs(item: AgentEventItem): number | undefined {
  if (
    (item.kind === 'thinking' || item.kind === 'interleaved-explore' || item.kind === 'tool') &&
    typeof item.completedAtMs === 'number'
  ) {
    return item.completedAtMs
  }
  return undefined
}

function getWorkTiming(items: AgentEventItem[], isActive: boolean, finalAnswerStartedAtMs?: number): {
  startedAtMs?: number
  completedAtMs?: number
} {
  let startedAtMs: number | undefined
  let completedAtMs: number | undefined

  const visitItem = (item: AgentEventItem): void => {
    if (item.kind === 'tool' && isTurnWorktreeDiffTool(item)) return
    const itemStartedAtMs = getAgentItemStartedAtMs(item)
    const itemCompletedAtMs = getAgentItemCompletedAtMs(item)
    if (itemStartedAtMs !== undefined) {
      startedAtMs = startedAtMs === undefined ? itemStartedAtMs : Math.min(startedAtMs, itemStartedAtMs)
    }
    if (itemCompletedAtMs !== undefined) {
      completedAtMs = completedAtMs === undefined ? itemCompletedAtMs : Math.max(completedAtMs, itemCompletedAtMs)
    }
    // Assistant text closes a group's interval before its background tools
    // necessarily finish. Include their own timestamps when work settles.
    if (item.kind === 'thinking') {
      item.children?.forEach(visitItem)
    } else if (item.kind === 'explore' || item.kind === 'interleaved-explore') {
      for (const child of item.items) {
        if (child.kind === 'tool') visitItem(child)
      }
    }
  }
  items.forEach(visitItem)

  if (isActive && startedAtMs !== undefined) {
    completedAtMs = undefined
  } else if (finalAnswerStartedAtMs !== undefined) {
    // A tool can outlive the answer; otherwise the answer's start closes the
    // work interval, independently of provider hooks and turn finalization.
    completedAtMs = Math.max(completedAtMs ?? finalAnswerStartedAtMs, finalAnswerStartedAtMs)
  }

  return { startedAtMs, completedAtMs }
}

export type WorkDisclosureSegment =
  | { kind: 'work'; key: string; node: React.ReactNode }
  | { kind: 'pinned'; key: string; node: React.ReactNode; className?: string; isCompaction?: boolean }

export const WorkedActivityDisclosure: React.FC<{
  workItems: AgentEventItem[]
  durationMsOverride?: number
  finalAnswerStartedAtMs?: number
  isActive: boolean
  defaultOpen: boolean
  hasError: boolean
  hasFollowingContent: boolean
  bodyClassName?: string
  segments: WorkDisclosureSegment[]
}> = ({
  workItems,
  durationMsOverride,
  finalAnswerStartedAtMs,
  isActive,
  defaultOpen,
  hasError,
  hasFollowingContent,
  bodyClassName,
  segments,
}) => {
  const [open, setOpen] = React.useState(defaultOpen)
  const playback = React.useContext(TranscriptPlaybackContext)
  const [settledClosed, setSettledClosed] = React.useState(false)
  const [presenceGeneration, setPresenceGeneration] = React.useState(0)
  const reducedMotion = useReducedMotion()
  const openRef = React.useRef(defaultOpen)
  const settledClosedRef = React.useRef(false)
  const collapsePendingRef = React.useRef(false)
  const collapseFrameIdsRef = React.useRef<number[]>([])
  const [activeNowMs, setActiveNowMs] = React.useState<number | undefined>(() => (isActive ? Date.now() : undefined))
  const virtualRowGeometry = React.useContext(ChatVirtualRowGeometryContext)
  const beginDisclosureTransition = virtualRowGeometry?.beginDisclosureTransition
  const cancelPendingCollapseFrames = React.useCallback(() => {
    for (const frameId of collapseFrameIdsRef.current) cancelAnimationFrame(frameId)
    collapseFrameIdsRef.current = []
  }, [])
  const clearSettledClosed = React.useCallback(() => {
    if (!settledClosedRef.current) return
    settledClosedRef.current = false
    setSettledClosed(false)
  }, [])
  const setOpenForTransition = React.useCallback((nextOpen: boolean) => {
    if (nextOpen) {
      collapsePendingRef.current = false
      clearSettledClosed()
    } else if (openRef.current) {
      collapsePendingRef.current = true
    }
    if (openRef.current === nextOpen) return
    openRef.current = nextOpen
    beginDisclosureTransition?.()
    setOpen(nextOpen)
  }, [beginDisclosureTransition, clearSettledClosed])
  // A hidden document runs no animation frames, so an armed or in-flight
  // collapse would otherwise resume on the first frame after tab return.
  // Remount AnimatePresence under a new generation for this closed state
  // instead of merely asking Framer for a zero-duration exit: discarding
  // the old presence makes the exiting body unmount in the same hidden
  // render, while the fresh empty presence stays mounted so the next
  // visible reopen is a post-mount insertion and keeps its enter animation.
  const settleClosedNow = React.useCallback(() => {
    cancelPendingCollapseFrames()
    const wasCollapsePending = collapsePendingRef.current
    collapsePendingRef.current = false
    if (openRef.current) {
      openRef.current = false
      beginDisclosureTransition?.()
      setOpen(false)
    } else if (wasCollapsePending) {
      beginDisclosureTransition?.()
    }
    setPresenceGeneration((generation) => generation + 1)
    if (!settledClosedRef.current) {
      settledClosedRef.current = true
      setSettledClosed(true)
    }
  }, [beginDisclosureTransition, cancelPendingCollapseFrames])

  // Active work stays expanded. A final answer can settle this disclosure
  // before the provider finishes its hooks and ends the actual turn.
  const wasActiveRef = React.useRef(isActive)
  React.useEffect(() => {
    const wasActive = wasActiveRef.current
    wasActiveRef.current = isActive

    if (isActive || hasError) {
      cancelPendingCollapseFrames()
      setOpenForTransition(true)
      return
    }

    if (wasActive) {
      if (isDocumentHidden()) {
        collapsePendingRef.current = true
        settleClosedNow()
        return
      }

      // active -> done. The parent has, in this same render, reorganized the run
      // (the final answer is split out into its own block below this one). If we
      // collapse now, the reorg and the height animation land in the same frame
      // and framer never gets a painted expanded frame to animate *from*, so it
      // just snaps shut. Hold the work detail open for one painted frame so the
      // reorganized-but-still-expanded layout settles, then animate the drawer
      // closed on the next frame.
      setOpenForTransition(true)
      collapsePendingRef.current = true
      cancelPendingCollapseFrames()
      const forgetCollapseFrame = (frameId: number) => {
        collapseFrameIdsRef.current = collapseFrameIdsRef.current.filter(
          (candidate) => candidate !== frameId,
        )
      }
      const firstRaf = requestAnimationFrame(() => {
        forgetCollapseFrame(firstRaf)
        const secondRaf = requestAnimationFrame(() => {
          forgetCollapseFrame(secondRaf)
          setOpenForTransition(false)
        })
        collapseFrameIdsRef.current.push(secondRaf)
      })
      collapseFrameIdsRef.current.push(firstRaf)
      return cancelPendingCollapseFrames
    }

    setOpenForTransition(false)
    return undefined
  }, [cancelPendingCollapseFrames, hasError, isActive, setOpenForTransition, settleClosedNow])

  React.useEffect(() => {
    if (isActive || hasError || typeof document === 'undefined') return undefined
    const handleVisibilityChange = () => {
      if (!isDocumentHidden()) return
      if (collapsePendingRef.current || !openRef.current) settleClosedNow()
    }
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange)
  }, [hasError, isActive, settleClosedNow])

  React.useEffect(() => {
    if (!isActive || playback) return
    setActiveNowMs(Date.now())
    const timer = window.setInterval(() => setActiveNowMs(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [isActive, playback])

  const { startedAtMs, completedAtMs } = React.useMemo(
    () => getWorkTiming(workItems, isActive, finalAnswerStartedAtMs),
    [finalAnswerStartedAtMs, isActive, workItems],
  )
  const resolvedCompletedAtMs = completedAtMs ?? activeNowMs
  const measuredDurationMs =
    startedAtMs !== undefined && resolvedCompletedAtMs !== undefined
      ? Math.max(0, resolvedCompletedAtMs - startedAtMs)
      : undefined
  const durationMs = playback?.elapsedMs ?? durationMsOverride ?? measuredDurationMs
  const isWorking = isActive && !completedAtMs
  const labelPrefix = isWorking ? 'Working' : hasError ? 'Failed' : 'Worked'
  let label = labelPrefix
  const displayDurationMs = isWorking ? Math.max(durationMs ?? 0, 1000) : durationMs
  if (displayDurationMs !== undefined && displayDurationMs >= 1000) {
    // Active turns still show a duration immediately, but use the same rounded
    // value completed turns will show so the label never steps backward.
    label = `${labelPrefix} for ${formatDurationShort(displayDurationMs)}`
  }

  // Active turns render a static, non-collapsible status header (no chevron).
  // Completed turns expose a re-expandable disclosure toggle instead.
  const isInteractive = !isActive
  const bodyVisible = isActive || open
  const lastVisibleSegment = [...segments].reverse()
    .find(segment => bodyVisible || segment.kind === 'pinned')
  // Pinned compaction already supplies the boundary while later work is hidden.
  const endsWithCompaction = lastVisibleSegment?.kind === 'pinned' && lastVisibleSegment.isCompaction
  const showFooter = !isActive && hasFollowingContent && !endsWithCompaction

  return (
    <div
      data-streaming-style-part="worked-disclosure"
      className={clsx('pb-1', showFooter && 'border-b border-neutral-200/80 dark:border-neutral-800/80')}
    >
      {isInteractive ? (
        <button
          type="button"
          data-streaming-style-part="worked-disclosure-button"
          aria-expanded={open}
          className="group/work inline-flex max-w-full cursor-pointer cursor-interaction items-center gap-1 text-left text-[15px] leading-6 text-neutral-500 transition-colors hover:text-neutral-800 focus-visible:outline-none dark:text-neutral-500 dark:hover:text-neutral-100"
          onClick={(event) => {
            const nextOpen = !open
            cancelPendingCollapseFrames()
            collapsePendingRef.current = !nextOpen && openRef.current
            if (nextOpen) clearSettledClosed()
            virtualRowGeometry?.syncDisclosureState(event.currentTarget.parentElement ?? event.currentTarget, nextOpen)
            openRef.current = nextOpen
            setOpen(nextOpen)
          }}
        >
          <span data-streaming-style-part="worked-disclosure-title" className="min-w-0 truncate font-normal">
            {label}
          </span>
          <ChevronRight
            className={clsx(
              'size-4 shrink-0 text-current opacity-70',
              settledClosed ? 'transition-none' : 'transition-transform duration-200',
              open && 'rotate-90',
            )}
            strokeWidth={1.8}
          />
        </button>
      ) : (
        <div
          data-streaming-style-part="worked-disclosure-status"
          className="inline-flex max-w-full items-center gap-1 text-[15px] leading-6 text-neutral-500 dark:text-neutral-500"
        >
          <span data-streaming-style-part="worked-disclosure-title" className="min-w-0 truncate font-normal">
            {label}
          </span>
        </div>
      )}

      {/* One header, multiple body segments. Work segments collapse as a drawer
          (shared toggle); pinned reply bubbles stay visible in arrival order. */}
      {segments.map((segment) =>
        segment.kind === 'pinned' ? (
          <div
            key={segment.key}
            data-streaming-style-part="worked-disclosure-pinned"
            className={segment.className}
          >
            {segment.node}
          </div>
        ) : playback ? (
          <div key={segment.key} data-streaming-style-part="worked-disclosure-body"
            style={{ display: 'grid', gridTemplateRows: `${playback.disclosureOpenFraction}fr`,
              opacity: playback.disclosureOpenFraction }}>
            <div style={{ minHeight: 0, overflow: 'hidden' }}>
              <div className={clsx('mt-2', bodyClassName)}>
                <div className="space-y-1">{segment.node}</div>
              </div>
            </div>
          </div>
        ) : (
          <AnimatePresence
            key={`${segment.key}:${presenceGeneration}`}
            initial={false}
            onExitComplete={() => { collapsePendingRef.current = false }}
          >
            {bodyVisible && (
              <motion.div
                key="body"
                data-streaming-style-part="worked-disclosure-body"
                initial={{ height: reducedMotion ? 'auto' : 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={{
                  height: reducedMotion ? 'auto' : 0,
                  opacity: 0,
                  transition: { duration: reducedMotion ? 0 : 0.15, ease: [0.33, 1, 0.68, 1] },
                }}
                transition={{ duration: reducedMotion ? 0 : 0.22, ease: [0.33, 1, 0.68, 1] }}
                style={{ overflow: 'hidden' }}
              >
                <div className={clsx('mt-2', bodyClassName)}>
                  <div className="space-y-1">{segment.node}</div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        ),
      )}
    </div>
  )
}
