// @vitest-environment jsdom

import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@lobehub/icons', () => ({ Claude: () => null }))

import type { AgentRunEntry } from '@inspector/chat-core'
import { AgentStreamingContext } from '../../contexts/AgentStreamingContext'
import * as layout from '../chatTurnDeterministicLayout'
import * as virtualization from '../chatTurnVirtualization'
import { ChatScrollableTranscript } from '../ChatScrollableTranscript'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('scroll follow rejoin threshold', () => {
  const CLIENT_HEIGHT = 400
  const INITIAL_SCROLL_HEIGHT = 4400
  const MAX_SCROLL_TOP = INITIAL_SCROLL_HEIGHT - CLIENT_HEIGHT

  let container: HTMLDivElement
  let root: Root
  let scrollHeight: number
  let rafCallbacks: Map<number, FrameRequestCallback>
  let nextRafId: number

  const users = Array.from({ length: 30 }, (_, index) => ({
    key: `user-${index}`,
    turnIndex: index,
    messageIndex: index,
    text: `Prompt ${index}`,
  }))

  const makeRuns = (tailText = 'Answer 29', isFinal = true): AgentRunEntry[] =>
    users.map(({ turnIndex }) => ({
      key: `run-${turnIndex}`,
      runId: `run-${turnIndex}`,
      turnIndex,
      items: [{
        kind: 'assistant',
        key: `answer-${turnIndex}`,
        runId: `run-${turnIndex}`,
        segmentId: `answer-${turnIndex}`,
        text: turnIndex === users.length - 1 ? tailText : `Answer ${turnIndex}`,
        isFinal: turnIndex === users.length - 1 ? isFinal : true,
      }],
    }))

  const renderUser = (entry: typeof users[number]) => <p>{entry.text}</p>
  const renderAgent = (item: AgentRunEntry['items'][number]) => <p>{'text' in item ? item.text : ''}</p>
  const virtualize = { overscanPx: 500 }

  function render(options: { isStreaming?: boolean; tailText?: string } = {}) {
    const { isStreaming = false, tailText = 'Answer 29' } = options
    root.render(
      <ChatScrollableTranscript
        userMessageEntries={users}
        agentRunEntries={makeRuns(tailText, !isStreaming)}
        renderUserMessage={renderUser}
        renderAgentItem={renderAgent}
        isStreaming={isStreaming}
        scrollToBottomOnMount
        virtualizeTurnGroups={virtualize}
        containOffscreenTurnGroups={false}
        suppressEmptyState
      />,
    )
  }

  function installClampedScrollTop(scroll: HTMLElement) {
    let currentTop = scroll.scrollTop
    const clamp = (value: number) => Math.max(0, Math.min(value, Math.max(0, scrollHeight - CLIENT_HEIGHT)))
    currentTop = clamp(currentTop)
    Object.defineProperty(scroll, 'scrollTop', {
      configurable: true,
      get: () => currentTop,
      set: (value: number) => {
        currentTop = clamp(Number(value))
      },
    })
  }

  function flushFrames(count = 1) {
    for (let i = 0; i < count; i++) {
      const pending = [...rafCallbacks.entries()]
      rafCallbacks.clear()
      for (const [, callback] of pending) {
        callback(performance.now())
      }
    }
  }

  beforeEach(() => {
    scrollHeight = INITIAL_SCROLL_HEIGHT
    rafCallbacks = new Map()
    nextRafId = 1

    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      const id = nextRafId++
      rafCallbacks.set(id, callback)
      return id
    })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => {
      rafCallbacks.delete(id)
    })

    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(CLIENT_HEIGHT)
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(() => scrollHeight)

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function mountAtBottom(isStreaming = false) {
    await act(async () => render({ isStreaming }))
    const scroll = container.querySelector<HTMLElement>('[data-streaming-style-part="chat-scroll-container"]')!
    installClampedScrollTop(scroll)
    await act(async () => {
      flushFrames(2)
    })
    expect(scroll.scrollTop).toBe(MAX_SCROLL_TOP)
    return scroll
  }

  it('starts observing the viewport when the empty state is replaced by history', async () => {
    await act(async () => {
      root.render(<ChatScrollableTranscript
        userMessageEntries={[]}
        agentRunEntries={[]}
        renderUserMessage={renderUser}
        renderAgentItem={renderAgent}
        renderEmptyState={() => <p>Empty</p>}
        virtualizeTurnGroups={virtualize}
        scrollToBottomOnMount
      />)
    })
    expect(container.textContent).toBe('Empty')
    const scroll = await mountAtBottom()
    scrollHeight += 200
    await act(async () => { scroll.appendChild(document.createElement('div')) })
    await act(async () => flushFrames())
    expect(scroll.scrollTop).toBe(MAX_SCROLL_TOP + 200)
  })

  it('honors a wheel gesture between a structural update and its scheduled bottom pin', async () => {
    const scroll = await mountAtBottom()
    await act(async () => { scroll.appendChild(document.createElement('div')) })
    await act(async () => {
      scroll.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }))
      scroll.scrollTop = MAX_SCROLL_TOP - 100
      scroll.dispatchEvent(new Event('scroll'))
      flushFrames(2)
    })
    expect(scroll.scrollTop).toBe(MAX_SCROLL_TOP - 100)
  })

  it('isolates streamed text from mounted replies and offscreen layout, then accepts history replacement', async () => {
    const estimate = vi.spyOn(layout, 'getCachedChatUserMessageHeight')
    const offsets = vi.spyOn(virtualization.ChatRowOffsets, 'fromHeights')
    const rendered = vi.fn()
    function Reply({ text }: { text: string }) {
      const { isStreaming } = React.useContext(AgentStreamingContext)
      rendered(text)
      return <p>{text} {isStreaming ? 'busy' : 'idle'}</p>
    }
    const renderReply = (item: AgentRunEntry['items'][number]) =>
      item.kind === 'assistant' ? <Reply text={item.text} /> : null
    const runs = makeRuns('first', false)
    const update = async (text: string, isStreaming = true) => {
      const next = [...runs.slice(0, -1), makeRuns(text, !isStreaming).at(-1)!]
      await act(async () => root.render(<ChatScrollableTranscript
        userMessageEntries={users}
        agentRunEntries={next}
        renderUserMessage={renderUser}
        renderAgentItem={renderReply}
        isStreaming={isStreaming}
        virtualizeTurnGroups={virtualize}
        scrollToBottomOnMount
        suppressEmptyState
      />))
    }
    await update('first')
    expect(container.textContent).toContain('Answer 28 busy')
    expect(estimate).toHaveBeenCalled()
    rendered.mockClear()
    estimate.mockClear()
    offsets.mockClear()
    await update('next token')
    expect(container.textContent).toContain('next token busy')
    expect(rendered.mock.calls.flat()).toEqual(['next token'])
    expect(estimate).not.toHaveBeenCalled()
    expect(offsets).not.toHaveBeenCalled()

    const replacement = makeRuns()[28]!
    runs[28] = { ...replacement, items: [{ kind: 'assistant', runId: replacement.runId,
      segmentId: 'answer-28', key: 'answer-28', text: 'Restored!', isFinal: true }] }
    await update('more')
    expect(container.textContent).toContain('Restored! busy')
    expect(container.textContent).toContain('more busy')
    await update('complete', false)
    expect(container.textContent).toContain('Restored! idle')
    expect(container.textContent).toContain('complete idle')
  })

  it('reuses row offsets while only the viewport moves', async () => {
    const offsets = vi.spyOn(virtualization.ChatRowOffsets, 'fromHeights')
    const scroll = await mountAtBottom()
    expect(offsets).toHaveBeenCalled()
    offsets.mockClear()
    await act(async () => {
      scroll.dispatchEvent(new WheelEvent('wheel', { deltaY: -600 }))
      scroll.scrollTop -= 600
      scroll.dispatchEvent(new Event('scroll'))
      flushFrames(2)
    })
    expect(offsets).not.toHaveBeenCalled()
  })

  it('does not snap back to the bottom on a small downward scroll 30px above the bottom when idle', async () => {
    const scroll = await mountAtBottom(false)

    // Scroll up 30px (inside the old 50px threshold).
    await act(async () => {
      scroll.dispatchEvent(new WheelEvent('wheel', { deltaY: -30 }))
      scroll.scrollTop = MAX_SCROLL_TOP - 30
      scroll.dispatchEvent(new Event('scroll'))
      flushFrames(2)
    })
    expect(scroll.scrollTop).toBe(MAX_SCROLL_TOP - 30)

    // A 1px downward scroll event (29px from bottom) must not rejoin follow mode or snap to bottom.
    await act(async () => {
      scroll.scrollTop = MAX_SCROLL_TOP - 29
      scroll.dispatchEvent(new Event('scroll'))
      flushFrames(3)
    })
    expect(scroll.scrollTop).toBe(MAX_SCROLL_TOP - 29)
  })

  it('does not pull the viewport down during streaming when scrolled 30px above the bottom', async () => {
    const scroll = await mountAtBottom(true)

    await act(async () => {
      scroll.dispatchEvent(new WheelEvent('wheel', { deltaY: -30 }))
      scroll.scrollTop = MAX_SCROLL_TOP - 30
      scroll.dispatchEvent(new Event('scroll'))
    })

    // Even after a 1px downward scroll jitter and multiple easing frames, stay put.
    await act(async () => {
      scroll.scrollTop = MAX_SCROLL_TOP - 29
      scroll.dispatchEvent(new Event('scroll'))
      flushFrames(12)
    })
    expect(scroll.scrollTop).toBe(MAX_SCROLL_TOP - 29)

    // New streaming output arrives; viewport must still stay where the user left it.
    scrollHeight = INITIAL_SCROLL_HEIGHT + 120
    await act(async () => {
      render({ isStreaming: true, tailText: 'Answer 29 with more streamed text' })
      flushFrames(12)
    })
    expect(scroll.scrollTop).toBe(MAX_SCROLL_TOP - 29)
  })

  it('rejoins follow mode when scrolled back to the bottom and follows new output', async () => {
    const scroll = await mountAtBottom(true)

    // Disengage by scrolling up 30px.
    await act(async () => {
      scroll.dispatchEvent(new WheelEvent('wheel', { deltaY: -30 }))
      scroll.scrollTop = MAX_SCROLL_TOP - 30
      scroll.dispatchEvent(new Event('scroll'))
      flushFrames(2)
    })
    expect(scroll.scrollTop).toBe(MAX_SCROLL_TOP - 30)

    // Scroll all the way back down to within 1px of the bottom.
    await act(async () => {
      scroll.scrollTop = MAX_SCROLL_TOP - 1
      scroll.dispatchEvent(new Event('scroll'))
      flushFrames(4)
    })
    expect(scroll.scrollTop).toBe(MAX_SCROLL_TOP)

    // Subsequent streaming growth is followed to the new bottom.
    const nextScrollHeight = INITIAL_SCROLL_HEIGHT + 200
    scrollHeight = nextScrollHeight
    await act(async () => {
      render({ isStreaming: true, tailText: 'Answer 29 continued' })
      flushFrames(40)
    })
    expect(scroll.scrollTop).toBeCloseTo(nextScrollHeight - CLIENT_HEIGHT, 0)
  })

  describe('visual-bottom zone (composer floats over the transcript)', () => {
    // Mirrors the measured fullscreen layout: 148px of bottom padding, of which
    // the floating composer covers 107px, so the last line still sits fully
    // above the composer anywhere within 41px of the scroll end.
    const ZONE_PX = 41

    function applyFloatingComposerLayout(scroll: HTMLElement) {
      scroll.style.paddingBottom = '148px'
      scroll.style.setProperty('--chat-transcript-bottom-occlusion', '107px')
    }

    async function detachBy(scroll: HTMLElement, px: number) {
      await act(async () => {
        scroll.dispatchEvent(new WheelEvent('wheel', { deltaY: -px }))
        scroll.scrollTop = scroll.scrollTop - px
        scroll.dispatchEvent(new Event('scroll'))
        flushFrames(2)
      })
    }

    async function scrollDownTo(scroll: HTMLElement, top: number, steps = 1) {
      const start = scroll.scrollTop
      for (let step = 1; step <= steps; step++) {
        await act(async () => {
          scroll.scrollTop = start + ((top - start) * step) / steps
          scroll.dispatchEvent(new Event('scroll'))
        })
      }
    }

    it('keeps a 1px jitter inside the zone from re-arming follow mode', async () => {
      const scroll = await mountAtBottom(true)
      applyFloatingComposerLayout(scroll)
      await detachBy(scroll, 30)

      await scrollDownTo(scroll, MAX_SCROLL_TOP - 29)
      scrollHeight = INITIAL_SCROLL_HEIGHT + 120
      await act(async () => {
        render({ isStreaming: true, tailText: 'Answer 29 with more streamed text' })
        flushFrames(12)
      })
      expect(scroll.scrollTop).toBe(MAX_SCROLL_TOP - 29)
    })

    it('rejoins when a deliberate scroll down stops 20px short of the end during streaming', async () => {
      const scroll = await mountAtBottom(true)
      applyFloatingComposerLayout(scroll)
      await detachBy(scroll, 300)

      // Scroll back down in a few steps and stop 20px short: the last line is
      // already above the composer, so this reads as "at the bottom".
      await scrollDownTo(scroll, MAX_SCROLL_TOP - 20, 4)
      // Re-arming never writes scrollTop under the user's gesture.
      expect(scroll.scrollTop).toBe(MAX_SCROLL_TOP - 20)

      // The first frame after rejoining eases (a quarter of the gap) instead of
      // snapping: the viewport-sync render that follows the rejoin must not
      // jump the virtual tail to the bottom ahead of the glide.
      await act(async () => {
        flushFrames(1)
      })
      expect(scroll.scrollTop).toBeGreaterThan(MAX_SCROLL_TOP - 20)
      expect(scroll.scrollTop).toBeLessThanOrEqual(MAX_SCROLL_TOP - 15)

      // The follow loop glides the rest of the way, then tracks new output.
      await act(async () => {
        flushFrames(40)
      })
      expect(scroll.scrollTop).toBeCloseTo(MAX_SCROLL_TOP, 0)

      const nextScrollHeight = INITIAL_SCROLL_HEIGHT + 200
      scrollHeight = nextScrollHeight
      await act(async () => {
        render({ isStreaming: true, tailText: 'Answer 29 continued' })
        flushFrames(40)
      })
      expect(scroll.scrollTop).toBeCloseTo(nextScrollHeight - CLIENT_HEIGHT, 0)
    })

    it('never snaps an idle transcript when a slow scroll drifts into the zone', async () => {
      const scroll = await mountAtBottom(false)
      applyFloatingComposerLayout(scroll)
      await detachBy(scroll, 60)

      // A slow trackpad drift: 1px per event, ending 10px short of the end.
      const start = scroll.scrollTop
      for (let top = start + 1; top <= MAX_SCROLL_TOP - 10; top++) {
        await act(async () => {
          scroll.scrollTop = top
          scroll.dispatchEvent(new Event('scroll'))
        })
        expect(scroll.scrollTop).toBe(top)
      }

      // A later layout pass (new turn chrome, a re-render) must not pull the
      // parked reader down either.
      await act(async () => {
        render({ isStreaming: false, tailText: 'Answer 29 settled' })
        flushFrames(12)
      })
      expect(scroll.scrollTop).toBe(MAX_SCROLL_TOP - 10)
    })

    it('does not rejoin outside the zone, even after scrolling down', async () => {
      const scroll = await mountAtBottom(true)
      applyFloatingComposerLayout(scroll)
      await detachBy(scroll, 300)

      await scrollDownTo(scroll, MAX_SCROLL_TOP - (ZONE_PX + 10), 4)
      scrollHeight = INITIAL_SCROLL_HEIGHT + 120
      await act(async () => {
        render({ isStreaming: true, tailText: 'Answer 29 with more streamed text' })
        flushFrames(12)
      })
      expect(scroll.scrollTop).toBe(MAX_SCROLL_TOP - (ZONE_PX + 10))
    })

    it('never lets the followed tail trail the scroll end by more than the zone', async () => {
      const scroll = await mountAtBottom(true)
      applyFloatingComposerLayout(scroll)

      // A large chunk lays out between two frames of the streaming follow
      // loop (no re-render of the transcript tail in between).
      await act(async () => {
        flushFrames(2)
      })
      scrollHeight = INITIAL_SCROLL_HEIGHT + 600
      await act(async () => {
        flushFrames(1)
      })
      const target = scrollHeight - CLIENT_HEIGHT
      expect(target - scroll.scrollTop).toBeLessThanOrEqual(ZONE_PX)

      await act(async () => {
        flushFrames(40)
      })
      expect(scroll.scrollTop).toBeCloseTo(target, 0)
    })
  })

  describe('tail growth larger than the visible gap (a stopped turn flushing its buffer)', () => {
    type Observed = { callback: ResizeObserverCallback; targets: Set<Element> }
    let observers: Observed[]

    beforeEach(() => {
      observers = []
      vi.stubGlobal('ResizeObserver', class {
        private readonly entry: Observed
        constructor(callback: ResizeObserverCallback) {
          this.entry = { callback, targets: new Set() }
          observers.push(this.entry)
        }
        observe(target: Element) { this.entry.targets.add(target) }
        unobserve(target: Element) { this.entry.targets.delete(target) }
        disconnect() { this.entry.targets.clear() }
      })
      // jsdom has no layout: report each virtual row's reserved height.
      const nativeRect = HTMLElement.prototype.getBoundingClientRect
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        if (this.dataset.chatVirtualRow === 'true') {
          const height = Number.parseFloat(this.style.height) || 0
          return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: height, width: 0, height, toJSON: () => ({}) } as DOMRect
        }
        return nativeRect.call(this)
      })
    })

    function tailRow(scroll: HTMLElement): HTMLElement {
      const rows = scroll.querySelectorAll<HTMLElement>('[data-chat-virtual-row="true"]')
      return rows[rows.length - 1]!
    }

    function reportTailHeight(scroll: HTMLElement, height: number) {
      const measurement = tailRow(scroll).querySelector('[data-chat-virtual-row-measurement="true"]')!
      const observer = observers.find((entry) => entry.targets.has(measurement))!
      observer.callback(
        [{ target: measurement, borderBoxSize: [{ blockSize: height, inlineSize: 0 }] } as unknown as ResizeObserverEntry],
        {} as ResizeObserver,
      )
    }

    async function settle(scroll: HTMLElement) {
      // Let the tail row's reservation commit before growing it.
      await act(async () => {
        flushFrames(4)
      })
      return Number.parseFloat(tailRow(scroll).style.height) || 0
    }

    it('remeasures a growing reply without estimating historical turns again', async () => {
      const scroll = await mountAtBottom(true)
      await settle(scroll)
      const estimate = vi.spyOn(layout, 'getCachedChatUserMessageHeight')
      const turn = tailRow(scroll).querySelector<HTMLElement>('[data-chat-turn-group="true"]')!
      const observer = observers.find(entry => entry.targets.has(turn))!
      Object.defineProperty(turn, 'offsetHeight', { configurable: true, value: 850 })
      await act(async () => {
        observer.callback([{ target: turn } as ResizeObserverEntry], {} as ResizeObserver)
        reportTailHeight(scroll, 850)
      })
      expect(tailRow(scroll).style.height).toBe('850px')
      expect(estimate).not.toHaveBeenCalled()
    })

    it('reserves the grown tail and pins the bottom before paint when a stopped turn flushes', async () => {
      const scroll = await mountAtBottom(true)
      const reserved = await settle(scroll)

      // Stop: the turn ends and every buffered line lands in the tail at once.
      await act(async () => render({ isStreaming: false, tailText: 'Answer 29 flushed in full' }))
      const grown = reserved + 500
      scrollHeight += 500
      reportTailHeight(scroll, grown)

      // Synchronously, inside the ResizeObserver callback: no frame drained.
      expect(tailRow(scroll).style.height).toBe(`${Math.ceil(grown)}px`)
      expect(scroll.scrollTop).toBe(scrollHeight - CLIENT_HEIGHT)
    })

    it('reserves the grown tail before paint while streaming too', async () => {
      const scroll = await mountAtBottom(true)
      const reserved = await settle(scroll)

      scrollHeight += 300
      reportTailHeight(scroll, reserved + 300)

      expect(tailRow(scroll).style.height).toBe(`${Math.ceil(reserved + 300)}px`)
      expect(scroll.scrollTop).toBe(scrollHeight - CLIENT_HEIGHT)
    })

    it('leaves ordinary streamed lines to the eased follow loop', async () => {
      const scroll = await mountAtBottom(true)
      const reserved = await settle(scroll)
      const top = scroll.scrollTop

      scrollHeight += 20
      reportTailHeight(scroll, reserved + 20)

      // A single line fits in the visible gap: no pre-paint reservation or
      // snap; the next frames ease it into view.
      expect(tailRow(scroll).style.height).toBe(`${reserved}px`)
      expect(scroll.scrollTop).toBe(top)
    })

    it('does not pin a reader who scrolled away when the tail grows', async () => {
      const scroll = await mountAtBottom(true)
      const reserved = await settle(scroll)
      await act(async () => {
        scroll.dispatchEvent(new WheelEvent('wheel', { deltaY: -300 }))
        scroll.scrollTop = scroll.scrollTop - 300
        scroll.dispatchEvent(new Event('scroll'))
        flushFrames(2)
      })
      const top = scroll.scrollTop

      scrollHeight += 500
      reportTailHeight(scroll, reserved + 500)

      expect(scroll.scrollTop).toBe(top)
    })
  })
})
