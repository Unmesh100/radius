// @vitest-environment jsdom

import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { PreSendNoticePanel } from '../PreSendNoticePanel'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true

describe('PreSendNoticePanel keys', () => {
  let container: HTMLDivElement
  let root: Root
  let composer: HTMLDivElement
  const onSelect = vi.fn()
  const onDismiss = vi.fn()

  const press = (target: EventTarget, init: KeyboardEventInit) => act(() => {
    target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))
  })

  beforeEach(() => {
    onSelect.mockReset()
    onDismiss.mockReset()
    composer = document.createElement('div')
    composer.setAttribute('contenteditable', 'true')
    document.body.appendChild(composer)
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => {
      root.render(
        <PreSendNoticePanel
          notice={{
            visible: true,
            title: 'Resume an older session?',
            options: [
              { id: 'summary', label: 'Resume from summary' },
              { id: 'full', label: 'Resume full session as-is' },
              { id: 'never', label: "Don't ask me again" },
            ],
            onSelect,
            onDismiss,
          }}
        />,
      )
    })
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    composer.remove()
  })

  it('picks an option from a digit pressed outside text fields', () => {
    press(document.body, { key: '2' })
    expect(onSelect).toHaveBeenCalledWith('full')
  })

  it('leaves digits typed into the composer as text', () => {
    press(composer, { key: '2' })
    press(composer, { key: '3' })
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('ignores digits with a modifier held', () => {
    press(document.body, { key: '2', metaKey: true })
    press(document.body, { key: '3', ctrlKey: true })
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('dismisses once on Esc outside text fields', () => {
    press(document.body, { key: 'Escape' })
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('lets Esc close an open @ or / menu before the notice', () => {
    let menuOpen = true
    // stands in for the suggestion menu, which handles esc in the editor
    composer.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !menuOpen) return
      menuOpen = false
      event.preventDefault()
    })
    press(composer, { key: 'Escape' })
    expect(menuOpen).toBe(false)
    expect(onDismiss).not.toHaveBeenCalled()
    press(composer, { key: 'Escape' })
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('lets Esc cancel an input method composition', () => {
    press(composer, { key: 'Escape', isComposing: true })
    expect(onDismiss).not.toHaveBeenCalled()
    press(composer, { key: 'Escape' })
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })
})
