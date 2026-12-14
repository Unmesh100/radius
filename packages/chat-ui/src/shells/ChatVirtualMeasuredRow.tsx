import * as React from 'react'
import { ChatVirtualRowGeometryContext, type ChatVirtualRowGeometry } from '../contexts/ChatVirtualRowGeometryContext'

const CHAT_VIRTUAL_DISCLOSURE_LAYOUT_SETTLE_MS = 650

// Matches the largest visible gap between the last line and the composer
// (MAX_VISUAL_BOTTOM_ZONE_PX is the cap; the fullscreen layout measures ~32).
const TAIL_URGENT_GROWTH_PX = 32

export type ChatVirtualRowMeasureOptions = {
  measurementIdentity: string
  urgent?: boolean
}

export function ChatVirtualMeasuredRow({
  rowKey,
  reservedHeight,
  projectionPlaceholderHeight,
  projectionPlaceholderContentHeight,
  measurementIdentity,
  allowOverflow = false,
  anchorToBottom = false,
  isTail = false,
  onDisclosureToggle,
  onMeasure,
  children,
}: {
  rowKey: string
  reservedHeight: number
  projectionPlaceholderHeight?: number
  projectionPlaceholderContentHeight?: number
  measurementIdentity: string
  allowOverflow?: boolean
  anchorToBottom?: boolean
  isTail?: boolean
  onDisclosureToggle: (element: HTMLElement) => void
  onMeasure: (key: string, height: number, options: ChatVirtualRowMeasureOptions) => void
  children: React.ReactNode
}) {
  const rowRef = React.useRef<HTMLDivElement | null>(null)
  const measurementRef = React.useRef<HTMLDivElement | null>(null)
  const disclosureLayoutUrgentUntilRef = React.useRef(0)
  const disclosureSettleTimerRef = React.useRef<number | null>(null)
  const [cullingSuspended, setCullingSuspended] = React.useState(false)

  const beginDisclosureTransition = React.useCallback(() => {
    disclosureLayoutUrgentUntilRef.current = Date.now() + CHAT_VIRTUAL_DISCLOSURE_LAYOUT_SETTLE_MS
    setCullingSuspended(true)
    if (disclosureSettleTimerRef.current !== null) {
      window.clearTimeout(disclosureSettleTimerRef.current)
    }
    disclosureSettleTimerRef.current = window.setTimeout(() => {
      disclosureSettleTimerRef.current = null
      setCullingSuspended(false)
    }, CHAT_VIRTUAL_DISCLOSURE_LAYOUT_SETTLE_MS)
  }, [])

  React.useEffect(() => () => {
    if (disclosureSettleTimerRef.current !== null) {
      window.clearTimeout(disclosureSettleTimerRef.current)
    }
  }, [])

  const geometry = React.useMemo<ChatVirtualRowGeometry>(() => ({
    beginDisclosureTransition,
    syncDisclosureState(disclosure) {
      // The disclosure body may animate for several frames. Keep the row's
      // item subtree mounted and let ResizeObserver publish the real animated
      // height instead of clipping directly to the final semantic height.
      beginDisclosureTransition()
      onDisclosureToggle(disclosure)
    },
    cullingSuspended,
    projectionPlaceholderHeight,
    projectionPlaceholderContentHeight,
  }), [beginDisclosureTransition, cullingSuspended, onDisclosureToggle, projectionPlaceholderHeight, projectionPlaceholderContentHeight])

  React.useLayoutEffect(() => {
    const row = rowRef.current
    const element = measurementRef.current
    if (!row || !element) return undefined
    const measure = (urgent = false, observedHeight?: number) => {
      const height = observedHeight
        ?? Math.max(element.offsetHeight, element.getBoundingClientRect().height)
      if (height <= 0) return
      // The tail growing past its reservation (a turn ending flushes every
      // buffered line at once) must be reserved before paint, like a
      // disclosure: a deferred React commit paints one frame with the new
      // lines overflowing behind the composer before the follow snap lands.
      // Ordinary streamed lines fit in the visible gap above the composer and
      // keep easing; only a jump larger than that gap takes this path.
      if (
        !urgent
        && isTail
        && height - row.getBoundingClientRect().height > TAIL_URGENT_GROWTH_PX
      ) {
        urgent = true
      }
      if (urgent) {
        // Reserve the animated height before paint. The scroll owner applies
        // the matching correction synchronously, without forcing a React
        // reconciliation of the transcript from inside ResizeObserver.
        row.style.height = `${Math.ceil(height)}px`
        onMeasure(rowKey, height, { measurementIdentity, urgent })
        return
      }
      onMeasure(rowKey, height, { measurementIdentity, urgent })
    }
    const isDisclosureLayoutUrgent = () => (
      Date.now() <= disclosureLayoutUrgentUntilRef.current
    )

    measure()
    const resizeObserver = typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver((entries) => {
        const entry = entries[0]
        const height = entry?.borderBoxSize?.[0]?.blockSize
          ?? Math.max(element.offsetHeight, element.getBoundingClientRect().height)
        measure(isDisclosureLayoutUrgent(), height)
      })
    resizeObserver?.observe(element)

    return () => {
      resizeObserver?.disconnect()
    }
  }, [isTail, measurementIdentity, onMeasure, rowKey])

  // A replacement subtree can be taller than its reservation for the one
  // frame before ResizeObserver commits the new measured height. Clip that
  // transient mismatch so it can never paint over the next logical row.
  return (
    <div
      ref={rowRef}
      data-chat-virtual-row="true"
      data-chat-virtual-row-key={rowKey}
      data-chat-virtual-row-overflow={allowOverflow ? 'visible' : 'clip'}
      data-chat-virtual-row-culling-suspended={cullingSuspended ? 'true' : undefined}
      style={{
        height: reservedHeight,
        overflow: allowOverflow ? 'visible' : 'clip',
        // The reservation is rounded, while the drawer inside it animates
        // through fractional heights.
        // When following the bottom, put that rounding remainder above the
        // content: its bottom then moves exactly with the scroll correction.
        // Keep overflowing replacements top-aligned until they are measured.
        display: 'flex',
        flexDirection: 'column',
        justifyContent: anchorToBottom ? 'safe flex-end' : 'flex-start',
      } as React.CSSProperties}
    >
      <ChatVirtualRowGeometryContext.Provider value={geometry}>
        <div ref={measurementRef} data-chat-virtual-row-measurement="true" style={{ flexShrink: 0 }}>
          {children}
        </div>
      </ChatVirtualRowGeometryContext.Provider>
    </div>
  )
}
