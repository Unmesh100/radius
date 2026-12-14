import { describe, expect, it } from 'vitest'

import {
  DEFAULT_STREAMING_DRAIN_OPTIONS,
  nextDisplayLen,
  type NextDisplayLenResult,
} from '../helpers/streamingDrainController'

describe('streamingDrainController.nextDisplayLen', () => {
  it('returns displayLen unchanged when sourceLen <= displayLen', () => {
    const result = nextDisplayLen({
      displayLen: 10,
      sourceLen: 10,
      isFinal: false,
      dtMs: 16,
    })
    expect(result.nextLen).toBe(10)
    expect(result.drainRate).toBe(0)
  })

  it('returns displayLen unchanged when dtMs <= 0', () => {
    const result = nextDisplayLen({
      displayLen: 10,
      sourceLen: 100,
      isFinal: false,
      dtMs: 0,
    })
    expect(result.nextLen).toBe(10)
    expect(result.drainRate).toBe(0)
  })

  it('retains the floor on tiny arrivals and honors an explicit ceiling on bursts', () => {
    const tiny = nextDisplayLen({ displayLen: 0, sourceLen: 1, isFinal: false, dtMs: 16 })
    expect(tiny.nextLen).toBe(1)
    expect(tiny.drainRate).toBe(DEFAULT_STREAMING_DRAIN_OPTIONS.minRate)
    const capped = nextDisplayLen({ displayLen: 0, sourceLen: 300, isFinal: false, dtMs: 16, opts: { maxRate: 300 } })
    expect(capped.drainRate).toBe(300)
    expect(capped.nextLen).toBe(5)
  })

  it.each([30, 60, 120])('catches up to a 2,003-character burst while still streaming at %i Hz', (hz) => {
    const dtMs = 1000 / hz
    let previous: NextDisplayLenResult | undefined
    let displayLen = 0
    for (let frame = 1; frame * dtMs <= 300; frame++) {
      previous = nextDisplayLen({ displayLen, sourceLen: 2003, isFinal: false, dtMs, previous })
      if (frame === 1) {
        expect(previous.nextLen).toBeGreaterThan(0)
        expect(previous.nextLen).toBeLessThan(2003)
      }
      displayLen = previous.nextLen
      if (displayLen === 2003) break
    }
    expect(displayLen).toBe(2003)
  })

  it('uses recent arrivals to choose the pace at the same backlog', () => {
    const tick = { displayLen: 100, sourceLen: 200, dtMs: 16, isFinal: false }
    const slow = nextDisplayLen({ ...tick, previous: { nextLen: 100, sourceLen: 200, arrivalRate: 0, drainRate: 0 } })
    const fast = nextDisplayLen({ ...tick, previous: { nextLen: 100, sourceLen: 100, arrivalRate: 0, drainRate: 0 } })
    expect(fast.nextLen).toBeGreaterThan(slow.nextLen)
    expect(nextDisplayLen({ ...tick, previous: fast }).arrivalRate).toBeLessThan(fast.arrivalRate)
  })

  it('settles final text immediately unless a flush speed was requested', () => {
    const tick = { displayLen: 0, sourceLen: 60, isFinal: true, dtMs: 16 }
    expect(nextDisplayLen(tick).nextLen).toBe(60)
    expect(nextDisplayLen({ ...tick, opts: { flushTimeMs: 200 } }).nextLen).toBe(5)
    expect(nextDisplayLen({ ...tick, sourceLen: 1, opts: { flushTimeMs: 200 } }).drainRate)
      .toBe(DEFAULT_STREAMING_DRAIN_OPTIONS.minRate)
  })

  it('never advances past sourceLen', () => {
    // dt = 100ms at floor would step ceil(30*100/1000) = 3 chars. Cap to source.
    const result = nextDisplayLen({
      displayLen: 8,
      sourceLen: 9,
      isFinal: false,
      dtMs: 100,
    })
    expect(result.nextLen).toBe(9)
  })

  it('is monotonic — successive calls only advance forward and reach sourceLen', () => {
    let displayLen = 0
    const sourceLen = 200
    let lastLen = displayLen
    for (let i = 0; i < 200; i += 1) {
      const result = nextDisplayLen({
        displayLen,
        sourceLen,
        isFinal: false,
        dtMs: 16,
      })
      expect(result.nextLen).toBeGreaterThanOrEqual(lastLen)
      expect(result.nextLen).toBeLessThanOrEqual(sourceLen)
      lastLen = result.nextLen
      displayLen = result.nextLen
      if (displayLen === sourceLen) break
    }
    expect(displayLen).toBe(sourceLen)
  })

  it('honours custom opts overriding defaults', () => {
    const result = nextDisplayLen({
      displayLen: 0,
      sourceLen: 1000,
      isFinal: false,
      dtMs: 16,
      opts: { maxRate: 50 },
    })
    expect(result.drainRate).toBe(50)
    expect(result.nextLen).toBe(1) // ceil(50 * 16 / 1000) = 1
  })
})
