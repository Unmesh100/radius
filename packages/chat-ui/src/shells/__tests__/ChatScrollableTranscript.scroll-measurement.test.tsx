// @vitest-environment jsdom

import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@lobehub/icons', () => ({ Claude: () => null }))

import type { AgentRunEntry } from '@inspector/chat-core'
import { ChatRowOffsets } from '../chatTurnVirtualization'
import * as layout from '../chatTurnDeterministicLayout'
import { ChatScrollableTranscript } from '../ChatScrollableTranscript'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('transcript measurements during scrollback', () => {
  let container: HTMLDivElement
  let root: Root
  let callbacks: Map<Element, ResizeObserverCallback>
  let heights: Map<Element, number>
  const users = Array.from({ length: 30 }, (_, index) => ({
    key: `user-${index}`, turnIndex: index, messageIndex: index, text: `Prompt ${index}`,
  }))
  const runs: AgentRunEntry[] = users.map(({ turnIndex }) => ({
    key: `run-${turnIndex}`, runId: `run-${turnIndex}`, turnIndex,
    items: [{ kind: 'assistant', key: `answer-${turnIndex}`, runId: `run-${turnIndex}`,
      segmentId: `answer-${turnIndex}`, text: `Answer ${turnIndex}`, isFinal: true }],
  }))
  const renderUser = (entry: typeof users[number]) => <p>{entry.text}</p>
  const renderAgent = () => <p>Answer</p>
  const virtualize = { overscanPx: 500 }

  function render(nextRuns = runs, suspended = false) {
    root.render(
      <ChatScrollableTranscript
        userMessageEntries={users}
        agentRunEntries={nextRuns}
        renderUserMessage={renderUser}
        renderAgentItem={renderAgent}
        virtualizeTurnGroups={virtualize}
        containOffscreenTurnGroups={false}
        suspendAgentContent={suspended ? { placeholderMinHeight: '1px' } : undefined}
        suppressEmptyState
      />,
    )
  }

  beforeEach(() => {
    vi.useFakeTimers()
    callbacks = new Map()
    heights = new Map()
    vi.stubGlobal('ResizeObserver', class {
      private targets = new Set<Element>()
      constructor(private callback: ResizeObserverCallback) {}
      observe(element: Element) {
        this.targets.add(element)
        callbacks.set(element, this.callback)
      }
      unobserve(element: Element) {
        callbacks.delete(element)
        this.targets.delete(element)
      }
      disconnect() { this.targets.forEach((element) => callbacks.delete(element)) }
    })
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return heights.get(this) ?? 0
    })
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(400)
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(10_000)
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  function report(element: Element, height: number) {
    heights.set(element, height)
    const callback = callbacks.get(element)
    expect(callback).toBeDefined()
    callback?.([{ target: element, borderBoxSize: [{ blockSize: height }] } as unknown as ResizeObserverEntry], {} as ResizeObserver)
  }

  async function startScroll() {
    await act(async () => render())
    const scroll = container.querySelector<HTMLElement>('[data-streaming-style-part="chat-scroll-container"]')!
    await act(async () => {
      scroll.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }))
      scroll.scrollTop = 1000
      scroll.dispatchEvent(new Event('scroll'))
      vi.advanceTimersByTime(20)
    })
    const row = container.querySelector<HTMLElement>('[data-chat-virtual-row="true"]')!
    const turn = row.querySelector<HTMLElement>('[data-chat-turn-group="true"]')!
    const measurement = row.querySelector<HTMLElement>('[data-chat-virtual-row-measurement="true"]')!
    return { scroll, row, turn, measurement }
  }

  it.each(['turn only', 'turn then row', 'row then turn'] as const)(
    'retains new heights without changing the scroll model until settlement: %s', async (order) => {
      const { scroll, row, turn, measurement } = await startScroll()
      const rebuild = vi.spyOn(ChatRowOffsets, 'fromHeights')
      const estimate = vi.spyOn(layout, 'getCachedChatUserMessageHeight')
      const beforeHeight = row.style.height
      const beforeScrollTop = scroll.scrollTop
      await act(async () => {
        if (order === 'row then turn') report(measurement, 900)
        report(turn, 900)
        if (order === 'turn then row') report(measurement, 900)
      })
      expect(row.style.height).toBe(beforeHeight)
      expect(scroll.scrollTop).toBe(beforeScrollTop)

      // A second report replaces the first; the final one-pixel change is kept.
      await act(async () => {
        report(turn, 901)
        if (order !== 'turn only') report(measurement, 901)
      })
      expect(row.style.height).toBe(beforeHeight)
      expect(scroll.scrollTop).toBe(beforeScrollTop)
      await act(async () => { vi.advanceTimersByTime(140) })
      expect(row.style.height).toBe('901px')
      expect(rebuild).not.toHaveBeenCalled()
      expect(estimate.mock.calls.every(([user]) => user === users.at(-1))).toBe(true)
      expect(scroll.scrollTop).toBeCloseTo(beforeScrollTop + 901 - Number.parseFloat(beforeHeight))

      // The retained turn measurement must also survive a background suspension.
      await act(async () => render(runs, true))
      expect(turn.style.minHeight).toBe('901px')
    },
  )

  it('does not apply a queued height to a replacement presentation of the same turn', async () => {
    const { row, turn, measurement } = await startScroll()
    await act(async () => {
      report(turn, 900)
      report(measurement, 900)
    })
    // The incoming tree has not been measured yet. A queued report from the
    // outgoing tree must not become a measurement for its replacement.
    heights.delete(turn)
    heights.delete(measurement)
    const turnIndex = Number(row.dataset.chatVirtualRowKey!.split('-').at(-1))
    const nextRuns = runs.map((run) => run.turnIndex === turnIndex
      ? { ...run, items: [{ ...run.items[0], text: 'A different final answer with different geometry' }] } as AgentRunEntry
      : run)
    await act(async () => render(nextRuns))
    const replacementHeight = row.style.height
    await act(async () => { vi.advanceTimersByTime(140) })
    expect(row.style.height).toBe(replacementHeight)
    expect(row.style.height).not.toBe('900px')
    await act(async () => render(nextRuns, true))
    expect(turn.style.minHeight).not.toBe('900px')
  })

  it('retains queued measurements when their row leaves the mounted viewport', async () => {
    const { scroll, row, turn, measurement } = await startScroll()
    const rowKey = row.dataset.chatVirtualRowKey
    await act(async () => {
      report(turn, 901)
      report(measurement, 901)
      scroll.scrollTop = 3000
      scroll.dispatchEvent(new Event('scroll'))
      vi.advanceTimersByTime(20)
    })
    expect(row.isConnected).toBe(false)
    await act(async () => { vi.advanceTimersByTime(140) })
    await act(async () => {
      scroll.scrollTop = 1000
      scroll.dispatchEvent(new Event('scroll'))
      vi.advanceTimersByTime(20)
    })
    const restoredRow = container.querySelector<HTMLElement>(`[data-chat-virtual-row-key="${rowKey}"]`)
    expect(restoredRow?.style.height).toBe('901px')
    await act(async () => render(runs, true))
    expect(restoredRow?.querySelector<HTMLElement>('[data-chat-turn-group="true"]')?.style.minHeight).toBe('901px')
  })
})
