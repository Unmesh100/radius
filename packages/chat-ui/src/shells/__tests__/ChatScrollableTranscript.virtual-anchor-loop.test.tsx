// @vitest-environment jsdom

import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const viewportUpdateTracker = vi.hoisted(() => ({
  calls: 0,
  syncCallsInCurrentCommit: 0,
  maxSyncCallsInSingleCommit: 0,
  trackViewportSetter: false,
}))

vi.mock('@lobehub/icons', () => ({ Claude: () => null }))
vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>()
  return {
    ...actual,
    useState: <T,>(initialValue: T | (() => T)) => {
      const [value, setValue] = actual.useState(initialValue)
      const isVirtualViewport = typeof initialValue === 'object'
        && initialValue !== null
        && 'scrollTop' in initialValue
        && 'height' in initialValue
        && 'width' in initialValue
      if (!isVirtualViewport) {
        return [value, setValue] as const
      }
      const trackedSetValue = actual.useCallback((next: React.SetStateAction<T>) => {
        if (viewportUpdateTracker.trackViewportSetter) {
          viewportUpdateTracker.calls += 1
          viewportUpdateTracker.syncCallsInCurrentCommit += 1
          if (
            viewportUpdateTracker.syncCallsInCurrentCommit
            > viewportUpdateTracker.maxSyncCallsInSingleCommit
          ) {
            viewportUpdateTracker.maxSyncCallsInSingleCommit =
              viewportUpdateTracker.syncCallsInCurrentCommit
          }
        }
        setValue(next)
      }, [setValue])
      return [value, trackedSetValue] as const
    },
  }
})

import type { AgentRunEntry } from '@inspector/chat-core'
import {
  ChatScrollableTranscript,
  type ChatVirtualTurnRangeIntent,
} from '../ChatScrollableTranscript'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true

function makeTurns(count: number, longText = false) {
  const users = Array.from({ length: count }, (_, index) => ({
    key: `user-${index}`,
    turnIndex: index,
    messageIndex: index,
    text: longText
      ? `Prompt ${index}: ${'longer deterministic prompt text '.repeat(12)}`
      : `Prompt ${index}`,
  }))
  const runs: AgentRunEntry[] = users.map(({ turnIndex }) => ({
    key: `run-${turnIndex}`,
    runId: `run-${turnIndex}`,
    turnIndex,
    items: [{
      kind: 'assistant',
      key: `answer-${turnIndex}`,
      runId: `run-${turnIndex}`,
      segmentId: `answer-${turnIndex}`,
      text: longText
        ? `Answer ${turnIndex}:\n\n${'Detailed response paragraph with enough text for a taller estimate. '.repeat(14)}`
        : `Answer ${turnIndex}`,
      isFinal: true,
    }],
  }))
  return { users, runs }
}

describe('ChatScrollableTranscript virtual scroll-anchor correction loop', () => {
  let container: HTMLDivElement
  let root: Root
  let callbacks: Map<Element, ResizeObserverCallback>
  let rafQueue: Map<number, FrameRequestCallback>
  let nextRafId: number
  let clientHeightValue: number
  let clientWidthValue: number
  let scrollHeightGetter: (el: HTMLElement) => number
  let clampScrollTop: boolean
  let scrollTopStore: WeakMap<HTMLElement, number>
  let scrollTopWrites: number
  let rowMeasurementHeightFn: (rowKey: string, element: HTMLElement) => number

  const renderUser = (entry: { text: string }) => <p>{entry.text}</p>
  const renderAgent = (item: { kind: string; text?: string }) => (
    item.kind === 'assistant' ? <p>{item.text}</p> : null
  )

  function computeContentHeight(scrollEl: HTMLElement): number {
    const inner = scrollEl.firstElementChild
    if (!(inner instanceof HTMLElement)) return 0
    return Array.from(inner.children).reduce((sum, child) => {
      if (!(child instanceof HTMLElement)) return sum
      return sum + (Number.parseFloat(child.style.height) || 0)
    }, 0)
  }

  function flushOneFrame() {
    const pending = [...rafQueue.entries()]
    rafQueue.clear()
    viewportUpdateTracker.syncCallsInCurrentCommit = 0
    for (const [, callback] of pending) {
      callback(performance.now())
    }
    return pending.length
  }

  async function pumpFrames(maxFrames: number): Promise<number> {
    let executed = 0
    for (let i = 0; i < maxFrames; i += 1) {
      if (rafQueue.size === 0) break
      await act(async () => {
        flushOneFrame()
      })
      executed += 1
    }
    return executed
  }

  function reportRowResize(rowKey: string, height: number) {
    const row = container.querySelector<HTMLElement>(`[data-chat-virtual-row-key="${rowKey}"]`)
    const mounted = Array.from(container.querySelectorAll<HTMLElement>('[data-chat-virtual-row="true"]'))
      .map((el) => `${el.dataset.chatVirtualRowKey}:${el.style.height}`)
    const scrollEl = container.querySelector<HTMLElement>('[data-streaming-style-part="chat-scroll-container"]')
    expect(row, `row ${rowKey} missing; scrollTop=${scrollEl?.scrollTop}, mounted=[${mounted.join(',')}]`).not.toBeNull()
    const measurement = row!.querySelector<HTMLElement>('[data-chat-virtual-row-measurement="true"]')
    expect(measurement).not.toBeNull()
    const callback = measurement ? callbacks.get(measurement) : undefined
    expect(callback, `callback missing for ${rowKey}`).toBeDefined()
    callback?.(
      [{ target: measurement!, borderBoxSize: [{ blockSize: height }] } as unknown as ResizeObserverEntry],
      {} as ResizeObserver,
    )
  }

  function resetTracking() {
    viewportUpdateTracker.calls = 0
    viewportUpdateTracker.syncCallsInCurrentCommit = 0
    viewportUpdateTracker.maxSyncCallsInSingleCommit = 0
    viewportUpdateTracker.trackViewportSetter = true
    scrollTopWrites = 0
  }

  async function detachAndSettle(scroll: HTMLElement, scrollTop: number) {
    await act(async () => {
      scroll.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }))
      scroll.scrollTop = scrollTop
      scroll.dispatchEvent(new Event('scroll'))
    })
    await pumpFrames(4)
    await act(async () => {
      vi.advanceTimersByTime(150)
    })
    await pumpFrames(4)
  }

  let originalScrollTop: PropertyDescriptor | undefined

  beforeEach(() => {
    vi.useFakeTimers()
    callbacks = new Map()
    rafQueue = new Map()
    nextRafId = 0
    clientHeightValue = 400
    clientWidthValue = 800
    clampScrollTop = false
    scrollTopStore = new WeakMap()
    scrollTopWrites = 0
    rowMeasurementHeightFn = () => 0
    scrollHeightGetter = (el) => (
      el.dataset.streamingStylePart === 'chat-scroll-container'
        ? Math.max(100_000, computeContentHeight(el))
        : 0
    )

    viewportUpdateTracker.calls = 0
    viewportUpdateTracker.syncCallsInCurrentCommit = 0
    viewportUpdateTracker.maxSyncCallsInSingleCommit = 0
    viewportUpdateTracker.trackViewportSetter = false

    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      const id = ++nextRafId
      rafQueue.set(id, callback)
      return id
    })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => {
      rafQueue.delete(id)
    })
    vi.stubGlobal('ResizeObserver', class {
      private targets = new Set<Element>()
      constructor(private callback: ResizeObserverCallback) {}
      observe(element: Element) {
        this.targets.add(element)
        callbacks.set(element, this.callback)
      }
      unobserve(element: Element) {
        this.targets.delete(element)
        callbacks.delete(element)
      }
      disconnect() {
        this.targets.forEach((element) => callbacks.delete(element))
        this.targets.clear()
      }
    })

    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      if (this.dataset.chatVirtualRowMeasurement === 'true') {
        const rowKey = this.parentElement?.dataset.chatVirtualRowKey ?? ''
        return rowMeasurementHeightFn(rowKey, this)
      }
      return 0
    })
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.dataset.streamingStylePart === 'chat-scroll-container' ? clientHeightValue : 0
    })
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.dataset.streamingStylePart === 'chat-scroll-container' ? clientWidthValue : 0
    })
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return scrollHeightGetter(this)
    })

    originalScrollTop = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollTop')
    Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
      configurable: true,
      get(this: HTMLElement) {
        return scrollTopStore.get(this) ?? 0
      },
      set(this: HTMLElement, raw: number) {
        const numeric = Math.max(0, Number(raw) || 0)
        if (this.dataset.streamingStylePart === 'chat-scroll-container') {
          scrollTopWrites += 1
          const next = clampScrollTop
            ? Math.min(numeric, Math.max(0, this.scrollHeight - this.clientHeight))
            : numeric
          scrollTopStore.set(this, next)
          return
        }
        scrollTopStore.set(this, numeric)
      },
    })

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    viewportUpdateTracker.trackViewportSetter = false
    try {
      await act(async () => root.unmount())
    } catch {
      // Keep cleanup resilient if a test catches an update-depth crash.
    }
    container.remove()
    if (originalScrollTop) {
      Object.defineProperty(HTMLElement.prototype, 'scrollTop', originalScrollTop)
    } else {
      Reflect.deleteProperty(HTMLElement.prototype, 'scrollTop')
    }
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('does not hit Maximum update depth exceeded when newly entering rows shrink above the anchor', async () => {
    const { users, runs } = makeTurns(120, true)
    await act(async () => {
      root.render(
        <ChatScrollableTranscript
          userMessageEntries={users}
          agentRunEntries={runs}
          renderUserMessage={renderUser}
          renderAgentItem={renderAgent}
          virtualizeTurnGroups={{}}
          containOffscreenTurnGroups={false}
          suppressEmptyState
        />,
      )
    })

    const scroll = container.querySelector<HTMLElement>('[data-streaming-style-part="chat-scroll-container"]')!
    // Position reader deep into the transcript with ~95 unmeasured turns above.
    const totalEstimatedHeight = computeContentHeight(scroll)
    const startScrollTop = Math.floor(totalEstimatedHeight * 0.8)
    await detachAndSettle(scroll, startScrollTop)

    // Pick a mounted row above the viewport top edge so shrinking it shifts
    // the anchor up and pulls unmeasured rows above into the default 1200px overscan.
    const mountedKeys = Array.from(container.querySelectorAll<HTMLElement>('[data-chat-virtual-row="true"]'))
      .map((el) => el.dataset.chatVirtualRowKey!)
    expect(mountedKeys.length).toBeGreaterThanOrEqual(2)
    const triggerKey = mountedKeys[0]

    // Every newly mounted row above measures much shorter than its deterministic estimate.
    rowMeasurementHeightFn = () => 36
    resetTracking()

    let crash: unknown
    try {
      await act(async () => {
        reportRowResize(triggerKey, 36)
      })
    } catch (error) {
      crash = error
    }

    expect(crash).toBeUndefined()
    // Anchor correction must NOT call setVirtualViewport synchronously inside useLayoutEffect.
    expect(viewportUpdateTracker.maxSyncCallsInSingleCommit).toBe(0)

    // Pumping frames lets viewport syncs settle without hitting React's depth limit.
    await pumpFrames(80)
    expect(scrollTopWrites).toBeGreaterThanOrEqual(2)
    expect(viewportUpdateTracker.maxSyncCallsInSingleCommit).toBeLessThanOrEqual(1)
    expect(rafQueue.size).toBe(0)
  })

  it('breaks cross-frame oscillation when a row above the anchor alternates between two heights across range shifts', async () => {
    const { users, runs } = makeTurns(40, false)
    let activeRuns = runs
    let hydrationToggle = false
    let visibleCallbackCount = 0

    function renderWithRuns(nextRuns: AgentRunEntry[], onVisible: (intent: ChatVirtualTurnRangeIntent) => void) {
      root.render(
        <ChatScrollableTranscript
          userMessageEntries={users}
          agentRunEntries={nextRuns}
          renderUserMessage={renderUser}
          renderAgentItem={renderAgent}
          virtualizeTurnGroups={{
            overscanPx: 200,
            onVisibleTurnIndexesChange: onVisible,
          }}
          containOffscreenTurnGroups={false}
          suppressEmptyState
        />,
      )
    }

    let enableOscillation = false
    let oscillatingTurnIndex = -1
    let watchedEdgeTurnIndex = -1

    // Model a host that hydrates/evicts an upper turn whenever a boundary turn
    // moves into or out of the reported visible set.
    const handleVisibleChange = (intent: ChatVirtualTurnRangeIntent) => {
      if (!enableOscillation || oscillatingTurnIndex < 0 || watchedEdgeTurnIndex < 0) return
      const shouldExpand = intent.visibleTurnIndexes.includes(watchedEdgeTurnIndex)
      if (shouldExpand === hydrationToggle) return
      visibleCallbackCount += 1
      if (visibleCallbackCount > 60) return
      hydrationToggle = shouldExpand
      const nextHeight = hydrationToggle ? 340 : 120
      const targetKey = `user-${oscillatingTurnIndex}`
      rowMeasurementHeightFn = (key) => (key === targetKey ? nextHeight : 0)
      activeRuns = runs.map((run) => (
        run.turnIndex === oscillatingTurnIndex
          ? {
              ...run,
              items: [{
                ...run.items[0],
                text: hydrationToggle
                  ? `Expanded rich answer ${'content '.repeat(40)}`
                  : `Compact answer ${oscillatingTurnIndex}`,
              }],
            } as AgentRunEntry
          : run
      ))
      renderWithRuns(activeRuns, handleVisibleChange)
    }

    await act(async () => {
      renderWithRuns(activeRuns, handleVisibleChange)
    })

    const scroll = container.querySelector<HTMLElement>('[data-streaming-style-part="chat-scroll-container"]')!
    await detachAndSettle(scroll, 1800)

    const mountedRows = Array.from(container.querySelectorAll<HTMLElement>('[data-chat-virtual-row="true"]'))
    const topKey = mountedRows[0].dataset.chatVirtualRowKey!
    oscillatingTurnIndex = Number(topKey.replace('user-', ''))
    watchedEdgeTurnIndex = oscillatingTurnIndex + 4
    expect(oscillatingTurnIndex).toBeGreaterThanOrEqual(0)

    enableOscillation = true
    resetTracking()

    await act(async () => {
      reportRowResize(topKey, 340)
    })
    const framesExecuted = await pumpFrames(25)

    // Must settle quickly instead of throwing or bouncing back and forth across all 25 frames.
    expect(scrollTopWrites).toBeGreaterThanOrEqual(1)
    expect(scrollTopWrites).toBeLessThanOrEqual(4)
    expect(framesExecuted).toBeLessThan(10)
    expect(viewportUpdateTracker.calls).toBeLessThanOrEqual(4)
    expect(rafQueue.size).toBe(0)
  })

  it('settles when mount-dependent row measurements alternate between two heights on remount', async () => {
    const { users, runs } = makeTurns(40, false)
    await act(async () => {
      root.render(
        <ChatScrollableTranscript
          userMessageEntries={users}
          agentRunEntries={runs}
          renderUserMessage={renderUser}
          renderAgentItem={renderAgent}
          virtualizeTurnGroups={{ overscanPx: 0 }}
          containOffscreenTurnGroups={false}
          suppressEmptyState
        />,
      )
    })

    const scroll = container.querySelector<HTMLElement>('[data-streaming-style-part="chat-scroll-container"]')!
    await detachAndSettle(scroll, 2200)

    const mountedRows = Array.from(container.querySelectorAll<HTMLElement>('[data-chat-virtual-row="true"]'))
    expect(mountedRows.length).toBeGreaterThanOrEqual(2)
    const anchorKey = mountedRows[0].dataset.chatVirtualRowKey!
    const anchorIndex = Number(anchorKey.replace('user-', ''))
    const aboveKey = `user-${anchorIndex - 1}`

    // Whenever rows above mount/remount or re-measure, alternate their height
    // between two values to force opposing anchor corrections.
    const measureCounts = new Map<string, number>()
    rowMeasurementHeightFn = (key) => {
      if (key !== aboveKey && key !== anchorKey) return 0
      const count = (measureCounts.get(key) ?? 0) + 1
      measureCounts.set(key, count)
      return count % 2 === 1 ? 60 : 320
    }

    resetTracking()
    let crash: unknown
    try {
      await act(async () => {
        reportRowResize(anchorKey, 60)
      })
      for (let step = 0; step < 10; step += 1) {
        await act(async () => {
          flushOneFrame()
        })
        const currentAnchor = container.querySelector<HTMLElement>(`[data-chat-virtual-row-key="${anchorKey}"]`)
        if (currentAnchor) {
          await act(async () => {
            reportRowResize(anchorKey, step % 2 === 0 ? 320 : 60)
          })
        }
      }
      await pumpFrames(10)
    } catch (error) {
      crash = error
    }

    expect(crash).toBeUndefined()
    expect(viewportUpdateTracker.maxSyncCallsInSingleCommit).toBeLessThanOrEqual(1)
    expect(scrollTopWrites).toBeGreaterThanOrEqual(1)
    expect(scrollTopWrites).toBeLessThanOrEqual(3)
    expect(rafQueue.size).toBe(0)
  })

  it('breaks oscillation when bottom clamping interacts with alternating row heights', async () => {
    clampScrollTop = true
    scrollHeightGetter = (el) => (
      el.dataset.streamingStylePart === 'chat-scroll-container'
        ? computeContentHeight(el)
        : 0
    )
    const { users, runs } = makeTurns(30, false)
    await act(async () => {
      root.render(
        <ChatScrollableTranscript
          userMessageEntries={users}
          agentRunEntries={runs}
          renderUserMessage={renderUser}
          renderAgentItem={renderAgent}
          virtualizeTurnGroups={{ overscanPx: 120 }}
          containOffscreenTurnGroups={false}
          suppressEmptyState
        />,
      )
    })

    const scroll = container.querySelector<HTMLElement>('[data-streaming-style-part="chat-scroll-container"]')!
    const maxScroll = Math.max(0, scroll.scrollHeight - scroll.clientHeight)
    await detachAndSettle(scroll, Math.max(0, maxScroll - 20))

    const mountedRows = Array.from(container.querySelectorAll<HTMLElement>('[data-chat-virtual-row="true"]'))
    const topKey = mountedRows[0].dataset.chatVirtualRowKey!
    const topIndex = Number(topKey.replace('user-', ''))

    // Trigger alternating heights near the clamped bottom edge.
    resetTracking()
    let crash: unknown
    try {
      for (let i = 0; i < 12; i += 1) {
        const nextHeight = i % 2 === 0 ? 480 : 90
        rowMeasurementHeightFn = (key) => (key === `user-${topIndex}` ? nextHeight : 0)
        await act(async () => {
          reportRowResize(`user-${topIndex}`, nextHeight)
        })
        await act(async () => {
          flushOneFrame()
        })
      }
    } catch (error) {
      crash = error
    }

    expect(crash).toBeUndefined()
    // After the initial A -> B -> A round-trip, subsequent bounces must be skipped.
    expect(scrollTopWrites).toBeGreaterThanOrEqual(2)
    expect(scrollTopWrites).toBeLessThanOrEqual(3)
    await pumpFrames(10)
    expect(rafQueue.size).toBe(0)
  })

  it('still breaks upper-row oscillation while the tail row grows during streaming', async () => {
    const { users, runs } = makeTurns(30, false)
    const renderTranscript = (nextRuns: AgentRunEntry[]) => {
      root.render(
        <ChatScrollableTranscript
          userMessageEntries={users}
          agentRunEntries={nextRuns}
          renderUserMessage={renderUser}
          renderAgentItem={renderAgent}
          isStreaming
          virtualizeTurnGroups={{ overscanPx: 200 }}
          containOffscreenTurnGroups={false}
          suppressEmptyState
        />,
      )
    }

    await act(async () => {
      renderTranscript(runs)
    })
    const scroll = container.querySelector<HTMLElement>('[data-streaming-style-part="chat-scroll-container"]')!
    await detachAndSettle(scroll, 1400)

    const mountedRows = Array.from(container.querySelectorAll<HTMLElement>('[data-chat-virtual-row="true"]'))
    const topKey = mountedRows[0].dataset.chatVirtualRowKey!
    const lastIndex = runs.length - 1

    resetTracking()
    for (let step = 0; step < 10; step += 1) {
      const bouncingHeight = step % 2 === 0 ? 360 : 120
      const updatedRuns = runs.map((run, idx) => (
        idx === lastIndex
          ? {
              ...run,
              items: [{
                ...run.items[0],
                text: `Streaming tail ${'token '.repeat((step + 1) * 20)}`,
                isFinal: false,
              }],
            } as AgentRunEntry
          : run
      ))
      await act(async () => {
        renderTranscript(updatedRuns)
        reportRowResize(topKey, bouncingHeight)
      })
      await act(async () => {
        flushOneFrame()
      })
    }

    // Even with virtualTotalHeight growing every step, the repeating upper anchor target stops bouncing.
    expect(scrollTopWrites).toBeGreaterThanOrEqual(2)
    expect(scrollTopWrites).toBeLessThanOrEqual(3)
  })

  async function mountDetachedTranscript(intents: ChatVirtualTurnRangeIntent[]) {
    const { users, runs } = makeTurns(100)
    await act(async () => {
      root.render(
        <ChatScrollableTranscript
          userMessageEntries={users}
          agentRunEntries={runs}
          renderUserMessage={renderUser}
          renderAgentItem={renderAgent}
          virtualizeTurnGroups={{ onVisibleTurnIndexesChange: (intent) => intents.push(intent) }}
          containOffscreenTurnGroups={false}
          suppressEmptyState
        />,
      )
    })
    const scroll = container.querySelector<HTMLElement>('[data-streaming-style-part="chat-scroll-container"]')
    if (!scroll) throw new Error('Transcript did not mount')
    await detachAndSettle(scroll, 5010)
    const visible = intents.at(-1)?.visibleTurnIndexes
    if (!visible?.length) throw new Error('Expected visible turns after settling')
    return { scroll, visible }
  }

  it('publishes a deferred scrolling intent even when only scrollTop changes on sync', async () => {
    const intents: ChatVirtualTurnRangeIntent[] = []
    const { scroll, visible } = await mountDetachedTranscript(intents)
    intents.length = 0
    await act(async () => {
      scroll.dispatchEvent(new WheelEvent('wheel', { deltaY: 2 }))
      scroll.scrollTop += 2
      scroll.dispatchEvent(new Event('scroll'))
    })
    expect(intents).toHaveLength(0)
    await pumpFrames(3)
    expect(intents).toMatchObject([{ isScrolling: true, visibleTurnIndexes: visible }])
    await act(async () => { vi.advanceTimersByTime(150) })
    expect(intents.map(intent => intent.isScrolling)).toEqual([true, false])
  })

  it('keeps the corrected viewport mounted before the next frame when growth exceeds overscan', async () => {
    const intents: ChatVirtualTurnRangeIntent[] = []
    const { scroll, visible } = await mountDetachedTranscript(intents)
    const first = scroll.querySelector<HTMLElement>('[data-chat-virtual-row="true"]')
    const key = first?.dataset.chatVirtualRowKey
    if (!first || !key) throw new Error('Missing first mounted turn')
    const initialTop = scroll.scrollTop
    resetTracking()
    await act(async () => {
      reportRowResize(key, Number.parseFloat(first.style.height) + 2900)
    })
    expect(scroll.scrollTop).toBe(initialTop + 2900)
    expect(viewportUpdateTracker.calls).toBe(0)
    for (const turn of visible) {
      expect(scroll.querySelector(`[data-chat-virtual-row-key="user-${turn}"]`)).not.toBeNull()
    }
    await pumpFrames(5)
    expect(scroll.scrollTop).toBe(initialTop + 2900)
    expect(intents.at(-1)?.visibleTurnIndexes).toEqual(visible)
  })

  it('preserves synchronous scrollTop correction, defers viewport sync to rAF, and re-arms after settling or user scroll', async () => {
    const { users, runs } = makeTurns(30, false)
    await act(async () => {
      root.render(
        <ChatScrollableTranscript
          userMessageEntries={users}
          agentRunEntries={runs}
          renderUserMessage={renderUser}
          renderAgentItem={renderAgent}
          virtualizeTurnGroups={{ overscanPx: 200 }}
          containOffscreenTurnGroups={false}
          suppressEmptyState
        />,
      )
    })

    const scroll = container.querySelector<HTMLElement>('[data-streaming-style-part="chat-scroll-container"]')!
    await detachAndSettle(scroll, 1400)

    const topRow = container.querySelector<HTMLElement>('[data-chat-virtual-row="true"]')!
    const topKey = topRow.dataset.chatVirtualRowKey!
    const initialRowHeight = Number.parseFloat(topRow.style.height)
    const initialScrollTop = scroll.scrollTop

    resetTracking()

    // 1. Single growth above the anchor updates container.scrollTop synchronously
    // (no visible jump) and defers virtualViewport sync to requestAnimationFrame.
    await act(async () => {
      reportRowResize(topKey, initialRowHeight + 250)
    })
    expect(scroll.scrollTop).toBeCloseTo(initialScrollTop + 250, 5)
    expect(viewportUpdateTracker.calls).toBe(0)
    expect(rafQueue.size).toBeGreaterThanOrEqual(1)

    // Flushing rAF syncs virtualViewport once.
    await act(async () => {
      flushOneFrame()
    })
    expect(viewportUpdateTracker.calls).toBe(1)

    // 2. A legitimate one-time revert back to original height still anchors accurately.
    await act(async () => {
      reportRowResize(topKey, initialRowHeight)
    })
    expect(scroll.scrollTop).toBeCloseTo(initialScrollTop, 5)

    // 3. After quiet frames settle (or after user scrolls), the guard resets so
    // a later height change to the same value anchors accurately again.
    await pumpFrames(6)
    await act(async () => {
      reportRowResize(topKey, initialRowHeight + 250)
    })
    expect(scroll.scrollTop).toBeCloseTo(initialScrollTop + 250, 5)
  })

  it('keeps the live viewport mounted when a >overscan oscillation trips the guard and flushes deferred intents on pointerdown', async () => {
    const intents: ChatVirtualTurnRangeIntent[] = []
    const { scroll, visible } = await mountDetachedTranscript(intents)
    const first = scroll.querySelector<HTMLElement>('[data-chat-virtual-row="true"]')
    const key = first?.dataset.chatVirtualRowKey
    if (!first || !key) throw new Error('Missing first mounted turn')
    const baseHeight = Number.parseFloat(first.style.height)
    const initialTop = scroll.scrollTop

    // 1. Grow by >overscan (+2900px) and flush one rAF so virtualViewport syncs.
    await act(async () => {
      reportRowResize(key, baseHeight + 2900)
    })
    await act(async () => { flushOneFrame() })
    expect(scroll.scrollTop).toBe(initialTop + 2900)

    // 2. Shrink back to baseHeight (one-time revert is allowed) and flush one rAF.
    await act(async () => {
      reportRowResize(key, baseHeight)
    })
    await act(async () => { flushOneFrame() })
    expect(scroll.scrollTop).toBe(initialTop)

    // 3. Grow by +2900px again BEFORE the 2-frame settle clears the guard:
    //    guard trips and rejects the jump, leaving scrollTop at initialTop.
    //    The rows visible at initialTop must stay mounted (not blank inside a spacer).
    intents.length = 0
    await act(async () => {
      reportRowResize(key, baseHeight + 2900)
    })
    expect(scroll.scrollTop).toBe(initialTop)
    const mountedRowsAfterTrip = Array.from(
      scroll.querySelectorAll<HTMLElement>('[data-chat-virtual-row="true"]'),
    )
    expect(mountedRowsAfterTrip.length).toBeGreaterThan(0)
    // Verify the live viewport [scrollTop, scrollTop + clientHeight] actually overlaps mounted rows.
    const inner = scroll.firstElementChild as HTMLElement
    const topSpacer = Number.parseFloat((inner.firstElementChild as HTMLElement)?.style.height || '0')
    const mountedHeight = mountedRowsAfterTrip.reduce(
      (sum, row) => sum + (Number.parseFloat(row.style.height) || 0),
      0,
    )
    expect(topSpacer).toBeLessThanOrEqual(scroll.scrollTop)
    expect(topSpacer + mountedHeight).toBeGreaterThanOrEqual(scroll.scrollTop + scroll.clientHeight)

    // While tripped, a pointerdown resets the guard and flushes any deferred intent
    // rather than dropping it silently.
    await act(async () => {
      scroll.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
      scroll.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    })
    await pumpFrames(4)
    expect(intents.length).toBeGreaterThanOrEqual(1)
    expect(visible.length).toBeGreaterThan(0)
  })
})
