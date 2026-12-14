// Sub-line slop (paragraph margins, padding) shouldn't surface a show-more toggle
// that reveals nothing, so only treat content as overflowing past this margin.
const READ_ONLY_OVERFLOW_TOLERANCE_PX = 8

// Measure whether read-only content overflows the collapsed clamp and report it to
// the consumer. `scrollHeight` reflects full content height regardless of the applied
// clamp, so this stays correct whether the message is currently collapsed or expanded.
// A ResizeObserver catches viewport/unclamped size changes; a childList MutationObserver
// catches content replacement that grows past the clamp (which the ResizeObserver can't
// see while the box is clamped). Neither observes attributes, so our own style writes
// don't feed back into a measurement loop.
export function observeReadOnlyOverflow(
  element: HTMLElement,
  collapsedHeight: number,
  onChange: (overflowing: boolean) => void,
): () => void {
  let frame = 0
  let resizeObserver: ResizeObserver | null = null
  let mutationObserver: MutationObserver | null = null
  let measurementActive = false
  const measureOverflow = () => {
    const overflowing =
      element.scrollHeight - collapsedHeight > READ_ONLY_OVERFLOW_TOLERANCE_PX
    onChange(overflowing)
  }
  const scheduleMeasure = () => {
    if (typeof window.requestAnimationFrame !== 'function') {
      measureOverflow()
      return
    }
    window.cancelAnimationFrame(frame)
    frame = window.requestAnimationFrame(measureOverflow)
  }

  const startMeasurement = () => {
    if (measurementActive) return
    measurementActive = true
    resizeObserver =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(scheduleMeasure) : null
    mutationObserver =
      typeof MutationObserver !== 'undefined' ? new MutationObserver(scheduleMeasure) : null
    resizeObserver?.observe(element)
    mutationObserver?.observe(element, { childList: true, subtree: true })
    scheduleMeasure()
  }

  const stopMeasurement = () => {
    if (!measurementActive) return
    measurementActive = false
    if (frame) {
      window.cancelAnimationFrame(frame)
      frame = 0
    }
    resizeObserver?.disconnect()
    mutationObserver?.disconnect()
    resizeObserver = null
    mutationObserver = null
  }

  const containedTurn = element.closest<HTMLElement>(
    '[data-chat-turn-offscreen-contained="true"]',
  )
  let intersectionObserver: IntersectionObserver | null = null

  if (containedTurn && typeof IntersectionObserver !== 'undefined') {
    // Historical turns use content-visibility:auto. Reading layout from a
    // skipped descendant can force Blink through a dirty display-locked
    // subtree (and DCHECK in debug Electron builds). IntersectionObserver
    // delivers after the turn becomes relevant and its layout is available.
    intersectionObserver = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        startMeasurement()
      } else {
        stopMeasurement()
      }
    })
    intersectionObserver.observe(containedTurn)
  } else if (!containedTurn) {
    startMeasurement()
  }

  return () => {
    intersectionObserver?.disconnect()
    stopMeasurement()
  }
}
