export interface StreamingDrainOptions {
  minRate?: number
  /** An explicit cap for callers with a fixed playback speed. */
  maxRate?: number
  /** Extra characters per second per character waiting to be shown. */
  proportionalK?: number
  /** By default completion reveals the authoritative text immediately. */
  flushTimeMs?: number
}

export const DEFAULT_STREAMING_DRAIN_OPTIONS: Required<StreamingDrainOptions> = {
  minRate: 30,
  maxRate: Infinity,
  proportionalK: 5,
  flushTimeMs: 0,
}

export interface NextDisplayLenArgs {
  displayLen: number
  sourceLen: number
  isFinal: boolean
  dtMs: number
  previous?: NextDisplayLenResult
  opts?: StreamingDrainOptions
}

export interface NextDisplayLenResult {
  nextLen: number
  drainRate: number
  sourceLen: number
  arrivalRate: number
}

// Estimate input over a short time window. Sampling once per frame coalesces
// synchronous deltas and keeps the estimate independent of the refresh rate.
const ARRIVAL_WINDOW_MS = 100

export function nextDisplayLen({
  displayLen, sourceLen, isFinal, dtMs, previous, opts,
}: NextDisplayLenArgs): NextDisplayLenResult {
  const pending = sourceLen - displayLen
  if (pending <= 0 || dtMs <= 0) {
    return { nextLen: displayLen, drainRate: 0, arrivalRate: 0, sourceLen }
  }

  const { minRate, maxRate, proportionalK, flushTimeMs } = { ...DEFAULT_STREAMING_DRAIN_OPTIONS, ...opts }
  const seconds = dtMs / 1000
  const arrived = Math.max(0, sourceLen - (previous?.sourceLen ?? displayLen))
  const weight = -Math.expm1(-dtMs / ARRIVAL_WINDOW_MS)
  const arrivalRate = (previous?.arrivalRate ?? 0) * (1 - weight) + weight * arrived / seconds
  // Match the producer, then spend extra capacity on the backlog. A burst
  // raises both terms and the arrival estimate decays naturally during gaps.
  const drainRate = isFinal
    ? Math.max(minRate, pending * 1000 / (flushTimeMs || dtMs))
    : Math.min(maxRate, Math.max(minRate, arrivalRate + pending * proportionalK))
  const step = Math.max(1, Math.ceil(drainRate * seconds))
  return { nextLen: Math.min(sourceLen, displayLen + step), drainRate, arrivalRate, sourceLen }
}
