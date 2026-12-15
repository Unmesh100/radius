import {
  cloneTabSlotsState,
  tabSlotsStateEqual,
  type TabSlotsState,
} from './tab-slots'

export type NativeTabLayoutSnapshot = {
  layout: TabSlotsState
  revision: number
}

export type NativeTabLayoutDecision = {
  status: 'accepted' | 'stale'
  eventRevision: number
  acceptedRevision: number
  nextAcceptedRevision: number
  wouldChangeState: boolean
  /**
   * True when the event's revision skips at least one revision past the
   * accepted high-water (`eventRevision > acceptedRevision + 1`), meaning
   * one or more layout events were missed (dropped IPC, coalescing bug).
   * The event itself still carries a full layout so it is applied, but
   * callers should treat the gap as a resync signal for derived state.
   */
  gapDetected: boolean
}

export function normalizeNativeTabLayoutRevision(value: unknown): number {
  const revision = typeof value === 'number'
    ? value
    : typeof value === 'string'
      ? Number(value)
      : 0
  return Number.isFinite(revision) && revision > 0 ? Math.trunc(revision) : 0
}

export function cloneNativeTabLayoutSnapshot(
  snapshot: BrowserShellElectronWebContentsTabLayoutSnapshot | null | undefined,
): NativeTabLayoutSnapshot {
  return {
    layout: cloneTabSlotsState(snapshot?.layout as TabSlotsState | null | undefined),
    revision: normalizeNativeTabLayoutRevision(snapshot?.revision),
  }
}

export function evaluateNativeTabLayoutEvent(options: {
  currentLayout: TabSlotsState
  nextLayout: TabSlotsState
  eventRevision: unknown
  acceptedRevision: number
}): NativeTabLayoutDecision {
  const eventRevision = normalizeNativeTabLayoutRevision(options.eventRevision)
  const acceptedRevision = normalizeNativeTabLayoutRevision(options.acceptedRevision)
  const wouldChangeState = !tabSlotsStateEqual(options.currentLayout, options.nextLayout)
  const gapDetected =
    eventRevision > 0 &&
    acceptedRevision > 0 &&
    eventRevision > acceptedRevision + 1
  if (eventRevision > 0 && eventRevision < acceptedRevision) {
    return {
      status: 'stale',
      eventRevision,
      acceptedRevision,
      nextAcceptedRevision: acceptedRevision,
      wouldChangeState,
      gapDetected,
    }
  }
  return {
    status: 'accepted',
    eventRevision,
    acceptedRevision,
    nextAcceptedRevision: Math.max(acceptedRevision, eventRevision),
    wouldChangeState,
    gapDetected,
  }
}
