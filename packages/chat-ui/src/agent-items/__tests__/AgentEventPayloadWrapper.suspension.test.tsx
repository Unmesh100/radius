// @vitest-environment jsdom

import * as React from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AgentEventPayloadWrapper } from '../AgentEventPayloadWrapper'
import { AgentStreamingContext } from '../../contexts/AgentStreamingContext'
import { createAgentItemAnimationState } from '../../hooks/useAgentItemAnimationState'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true

describe('AgentEventPayloadWrapper', () => {
  const writeText = vi.fn()
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })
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
    vi.useRealTimers()
    writeText.mockReset()
  })

  it('leaves right-click to the native context menu without copying the raw event payload', async () => {
    await act(async () => {
      root.render(
        <AgentEventPayloadWrapper
          item={{
            kind: 'tool',
            payload: { args: { command: 'secret debug command' } },
          }}
        >
          <div>Tool result</div>
        </AgentEventPayloadWrapper>,
      )
    })

    const wrapper = container.querySelector<HTMLElement>('[data-agent-event-kind="tool"]')
    expect(wrapper).not.toBeNull()

    const contextMenu = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      button: 2,
    })
    wrapper?.dispatchEvent(contextMenu)

    expect(contextMenu.defaultPrevented).toBe(false)
    expect(writeText).not.toHaveBeenCalled()
    expect(container.textContent).not.toContain('Copied')
  })

  it('does not replay an entrance when the same segment remounts under a new run key', async () => {
    vi.useFakeTimers()
    const itemAnimations = createAgentItemAnimationState()
    itemAnimations.update([], false)
    const item = { kind: 'assistant', key: 'run-one-row', segmentId: 'same-segment' }
    const render = (key: string) => (
      <React.StrictMode>
        <AgentStreamingContext.Provider value={{
          isStreaming: true,
          isAwaitingAgentEvent: false,
          isCompacting: false,
          lastAgentRunKey: null,
          itemAnimations,
        }}>
          <AgentEventPayloadWrapper key={key} item={{ ...item, key }}>
            <p>Existing paragraph</p>
          </AgentEventPayloadWrapper>
        </AgentStreamingContext.Provider>
      </React.StrictMode>
    )
    await act(async () => root.render(render('run-one-row')))
    expect(container.querySelector('.agent-item-fade-in')).not.toBeNull()
    await act(async () => vi.advanceTimersByTime(150))
    expect(container.querySelector('.agent-item-fade-in')).toBeNull()
    await act(async () => root.render(render('run-two-row')))
    expect(container.textContent).toBe('Existing paragraph')
    expect(container.querySelector('.agent-item-fade-in')).toBeNull()
  })

  it.each([false, true])('settles entrances across document visibility changes (initially hidden: %s)', async (initiallyHidden) => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(initiallyHidden ? 'hidden' : 'visible')
    await act(async () => root.render(
      <AgentStreamingContext.Provider value={{
        isStreaming: true,
        isAwaitingAgentEvent: false,
        isCompacting: false,
        lastAgentRunKey: null,
      }}>
        <AgentEventPayloadWrapper item={{ kind: 'tool', key: 'fresh-tool' }}>
          <p>Ran one command</p>
        </AgentEventPayloadWrapper>
      </AgentStreamingContext.Provider>,
    ))
    expect(Boolean(container.querySelector('.agent-item-fade-in'))).toBe(!initiallyHidden)
    await act(async () => document.dispatchEvent(new Event('visibilitychange')))
    expect(container.querySelector('.agent-item-fade-in')).toBeNull()
  })
})
