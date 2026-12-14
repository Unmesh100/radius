// @vitest-environment jsdom

import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useStreamingDrain, type UseStreamingDrainOptions } from '../useStreamingDrain'
import { TranscriptPlaybackContext } from '../../contexts/TranscriptPlaybackContext'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true

function StreamingDrainProbe({
  text,
  isFinal,
  opts,
  segmentKey = 'test-segment',
}: UseStreamingDrainOptions) {
  const { displayText, settledVersion } = useStreamingDrain({
    text,
    isFinal,
    segmentKey,
    opts,
  })
  return <div data-settled-version={settledVersion}>{displayText}</div>
}

describe('useStreamingDrain', () => {
  let container: HTMLDivElement
  let root: Root
  let requestAnimationFrameSpy: ReturnType<typeof vi.fn>

  beforeEach(() => {
    requestAnimationFrameSpy = vi.fn(() => 1)
    window.requestAnimationFrame = requestAnimationFrameSpy as typeof window.requestAnimationFrame
    window.cancelAnimationFrame = vi.fn() as typeof window.cancelAnimationFrame
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('replay uses supplied prefixes, supports seeking, and never starts its own clock', async () => {
    for (const text of ['', 'Greptile flagged', 'Greptile flagged two fixes', 'Greptile', '']) {
      await act(async () => {
        root.render(<TranscriptPlaybackContext.Provider value={{ elapsedMs: 1000, disclosureOpenFraction: 0, textIsPlaybackControlled: true }}>
          <StreamingDrainProbe text={text} isFinal={false} />
        </TranscriptPlaybackContext.Provider>)
      })
      expect(container.textContent).toBe(text)
      expect(requestAnimationFrameSpy).not.toHaveBeenCalled()
      expect(container.firstElementChild?.getAttribute('data-settled-version')).toBe('0')
    }
  })

  it('does not schedule a drain frame for already-complete historical text', async () => {
    await act(async () => {
      root.render(
        <StreamingDrainProbe
          text="Already rendered historical assistant text."
          isFinal
        />,
      )
    })

    expect(container.textContent).toBe('Already rendered historical assistant text.')
    expect(requestAnimationFrameSpy).not.toHaveBeenCalled()
  })

  it('keeps long bursts progressive while finishing a short tail in one frame', async () => {
    await act(async () => root.render(<StreamingDrainProbe text="" isFinal={false} />))
    await act(async () => root.render(<StreamingDrainProbe text="123456789" isFinal={false} />))
    // A frame timestamp can precede the effect that armed it.
    await act(async () => requestAnimationFrameSpy.mock.calls[0][0](0))
    expect(container.textContent).toBe('1')
    await act(async () => requestAnimationFrameSpy.mock.calls[1][0](16))
    expect(container.textContent).toBe('123456789')
  })

  it('settles a pending reveal when reduced motion turns on and resumes on the next foreground update', async () => {
    const media = Object.assign(new EventTarget(), { matches: false })
    vi.stubGlobal('matchMedia', () => media)
    const render = (text: string) => act(async () => root.render(<StreamingDrainProbe text={text} isFinal={false} />))
    await render('')
    const burst = 'a'.repeat(2003)
    await render(burst)
    expect(requestAnimationFrameSpy).toHaveBeenCalledTimes(1)
    await act(async () => {
      media.matches = true
      media.dispatchEvent(new Event('change'))
    })
    expect(container.textContent).toBe(burst)
    expect(window.cancelAnimationFrame).toHaveBeenCalledTimes(1)
    await render(burst + ' immediate words')
    expect(container.textContent).toBe(burst + ' immediate words')
    expect(requestAnimationFrameSpy).toHaveBeenCalledTimes(1)
    await act(async () => {
      media.matches = false
      media.dispatchEvent(new Event('change'))
    })
    await render(burst + ' immediate words and more text')
    expect(requestAnimationFrameSpy).toHaveBeenCalledTimes(2)
  })

  it('drops old pacing on segment changes and accepts a shorter authoritative final answer', async () => {
    await act(async () => root.render(<StreamingDrainProbe text="" isFinal={false} />))
    await act(async () => root.render(<StreamingDrainProbe text={'a'.repeat(2003)} isFinal={false} />))
    await act(async () => requestAnimationFrameSpy.mock.calls[0][0](performance.now() + 16))
    expect(container.textContent!.length).toBeGreaterThan(0)
    await act(async () => root.render(<StreamingDrainProbe text="🌱 more words" segmentKey="b" isFinal={false} />))
    expect(container.textContent).toBe('')
    const frame = requestAnimationFrameSpy.mock.calls.at(-1)![0]
    await act(async () => frame(0))
    expect(container.textContent).toBe('🌱')
    await act(async () => root.render(<StreamingDrainProbe text="Done" segmentKey="b" isFinal />))
    expect(container.textContent).toBe('Done')
  })

  it('honors an explicitly configured drain rate even on short tails', async () => {
    await act(async () => root.render(<StreamingDrainProbe text="" isFinal={false} />))
    await act(async () => root.render(<StreamingDrainProbe text="1234" isFinal={false} opts={{ minRate: 1, maxRate: 1 }} />))
    await act(async () => requestAnimationFrameSpy.mock.calls[0][0](performance.now() + 10))
    expect(container.textContent).toBe('1')
  })

  it('sleeps when caught up and only schedules one clock across successive live updates', async () => {
    await act(async () => {
      root.render(
        <StreamingDrainProbe
          text="Live stream text"
          isFinal={false}
        />,
      )
    })

    expect(container.textContent).toBe('Live stream text')
    expect(requestAnimationFrameSpy).not.toHaveBeenCalled()
    for (const suffix of [' a', ' ab', ' abc']) {
      await act(async () => root.render(<StreamingDrainProbe text={'Live stream text' + suffix} isFinal={false} />))
    }
    expect(requestAnimationFrameSpy).toHaveBeenCalledTimes(1)
    expect(window.cancelAnimationFrame).not.toHaveBeenCalled()
    await act(async () => requestAnimationFrameSpy.mock.calls[0][0](performance.now()))
    expect(container.textContent).toBe('Live stream text abc')
    expect(window.cancelAnimationFrame).toHaveBeenCalledTimes(1)
    requestAnimationFrameSpy.mockClear()
    await act(async () => root.render(<StreamingDrainProbe text="Live stream text abc more" isFinal={false} />))
    expect(requestAnimationFrameSpy).toHaveBeenCalledTimes(1)
  })

  it('settles text that arrived while the document was hidden instead of replaying it', async () => {
    const setVisibility = (state: DocumentVisibilityState) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
      document.dispatchEvent(new Event('visibilitychange'))
    }

    await act(async () => {
      root.render(<StreamingDrainProbe text="Calls one and two" isFinal={false} />)
    })
    expect(container.textContent).toBe('Calls one and two')

    // Tab hidden: no animation frames run, but the source keeps growing and
    // the model finishes the paragraph.
    await act(async () => setVisibility('hidden'))
    await act(async () => {
      root.render(
        <StreamingDrainProbe
          text="Calls one and two are complete, each as its own foreground Bash invocation."
          isFinal
        />,
      )
    })
    // The hidden DOM carries the finished paragraph in the same commit that
    // delivered it, so the frame Chromium paints first on return is current.
    // Consumers are told so they can skip the per-token fade for it.
    expect(container.textContent).toBe(
      'Calls one and two are complete, each as its own foreground Bash invocation.',
    )
    expect(container.firstElementChild?.getAttribute('data-settled-version')).toBe('1')

    // Becoming visible with nothing pending is a no-op.
    await act(async () => setVisibility('visible'))
    expect(container.textContent).toBe(
      'Calls one and two are complete, each as its own foreground Bash invocation.',
    )
    expect(container.firstElementChild?.getAttribute('data-settled-version')).toBe('1')
  })

  it('settles the full backlog for a segment that is still streaming on return', async () => {
    const setVisibility = (state: DocumentVisibilityState) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
      document.dispatchEvent(new Event('visibilitychange'))
    }
    const head = 'Sailors wanted something else entirely. '
    const backlog = 'x'.repeat(400)

    await act(async () => {
      root.render(<StreamingDrainProbe text={head} isFinal={false} />)
    })
    await act(async () => setVisibility('hidden'))
    await act(async () => {
      root.render(<StreamingDrainProbe text={head + backlog} isFinal={false} />)
    })
    expect(container.textContent).toBe(head + backlog)
    expect(container.firstElementChild?.getAttribute('data-settled-version')).toBe('1')

    // No work is pending when a hidden backlog was already settled.
    await act(async () => setVisibility('visible'))
    expect(container.textContent).toBe(head + backlog)
    expect(container.firstElementChild?.getAttribute('data-settled-version')).toBe('1')
    expect(requestAnimationFrameSpy).not.toHaveBeenCalled()
  })

  it('lands a reveal still in flight when the document becomes hidden', async () => {
    const setVisibility = (state: DocumentVisibilityState) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
      document.dispatchEvent(new Event('visibilitychange'))
    }
    setVisibility('visible')
    const head = 'Visible prefix. '
    const pending = 'y'.repeat(300)

    await act(async () => {
      root.render(<StreamingDrainProbe text={head} isFinal={false} />)
    })
    // Source grows while visible; no animation frame has run yet, so the
    // typewriter still shows the prefix.
    await act(async () => {
      root.render(<StreamingDrainProbe text={head + pending} isFinal={false} />)
    })
    expect(container.textContent).toBe(head)
    expect(container.firstElementChild?.getAttribute('data-settled-version')).toBe('0')

    // Hiding with a backlog: no frame will ever drain it, so it lands now and
    // the hidden DOM is current for the compositor's last frame.
    await act(async () => setVisibility('hidden'))
    expect(container.textContent).toBe(head + pending)
    expect(container.firstElementChild?.getAttribute('data-settled-version')).toBe('1')
  })
})
