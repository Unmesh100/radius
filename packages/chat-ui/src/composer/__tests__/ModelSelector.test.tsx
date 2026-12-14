// @vitest-environment jsdom

import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ChatInputModelGroup } from '../composerTypes'
import { ModelSelector } from '../ModelSelector'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true

const groupedModels: ReadonlyArray<ChatInputModelGroup> = [
  {
    id: 'claude-code',
    label: 'Claude Code',
    icon: <span data-testid="claude-provider-icon">C</span>,
    defaultModelId: 'opus-5',
    presentationPolicy: {
      maxPrimaryModels: 3,
      primaryCanonicalModelIds: ['claude-fable-5-1', 'claude-opus-5', 'claude-sonnet-5'],
    },
    options: [
      { id: 'opus-4.8', label: 'Opus 4.8' },
      { id: 'fable-5-1', canonicalModelId: 'claude-fable-5-1', label: 'Fable 5.1', rank: 'Featured' },
      { id: 'fable-5', canonicalModelId: 'claude-fable-5', label: 'Fable 5', rank: 'Featured' },
      { id: 'opus-5', canonicalModelId: 'claude-opus-5', label: 'Opus 5', rank: 'Default' },
      { id: 'sonnet-5', canonicalModelId: 'claude-sonnet-5', label: 'Sonnet 5', rank: 'Featured' },
      { id: 'haiku-4.5', label: 'Haiku 4.5' },
    ],
  },
  {
    id: 'codex',
    label: 'Codex',
    icon: <span data-testid="codex-provider-icon">O</span>,
    defaultModelId: 'gpt-5.5',
    presentationPolicy: {
      maxPrimaryModels: 3,
      primaryCanonicalModelIds: ['gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna'],
    },
    options: [
      { id: 'gpt-5.5', label: 'GPT-5.5', rank: 'Default' },
      { id: 'gpt-5.6-sol', canonicalModelId: 'gpt-5.6-sol', label: 'GPT-5.6 Sol', description: 'Sol model' },
      { id: 'gpt-5.6-terra', canonicalModelId: 'gpt-5.6-terra', label: 'GPT-5.6 Terra' },
      { id: 'gpt-5.6-luna', canonicalModelId: 'gpt-5.6-luna', label: 'GPT-5.6 Luna' },
      { id: 'gpt-5.4', label: 'GPT-5.4' },
      { id: 'gpt-5.3', label: 'GPT-5.3' },
    ],
  },
]

function createRect({
  left,
  right,
  top = 0,
  bottom = top,
}: {
  left: number
  right: number
  top?: number
  bottom?: number
}): DOMRect {
  return {
    x: left,
    y: top,
    left,
    right,
    top,
    bottom,
    width: right - left,
    height: bottom - top,
    toJSON: () => ({}),
  } as DOMRect
}

describe('ModelSelector', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: vi.fn(),
    })
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
    vi.restoreAllMocks()
  })

  it('scrolls for keyboard navigation without moving hovered rows across menu openings', async () => {
    await act(async () => root.render(
      <ModelSelector value="gpt-5.5" options={[]} groups={groupedModels} />,
    ))
    const trigger = container.querySelector('button[aria-label="Select model"]')!
    const clickTrigger = () => act(async () => {
      trigger.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    const pressKey = (key: string) => act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
    })
    const scroll = vi.mocked(HTMLElement.prototype.scrollIntoView)
    for (let cycle = 0; cycle < 3; cycle += 1) {
      await clickTrigger()
      const menu = document.querySelector('#model-selector-dropdown')!
      const more = [...menu.querySelectorAll('button')].find((button) => button.textContent === 'More Models')!
      scroll.mockClear()
      await act(async () => {
        more.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      })
      expect(scroll).not.toHaveBeenCalled()
      expect(document.body.textContent).toContain('Opus 4.8') // Hover still opens the flyout.

      // Keyboard return must reveal even the same row previously highlighted by hover.
      await pressKey('ArrowLeft')
      expect(scroll).toHaveBeenLastCalledWith({ block: 'nearest' })
      expect(scroll.mock.contexts.at(-1)).toBe(more)
      await pressKey('ArrowDown')
      expect(scroll).toHaveBeenCalledTimes(2)
      scroll.mockClear()
      const model = [...menu.querySelectorAll('button')].find((button) => button.textContent?.includes('Fable 5.1'))!
      await act(async () => {
        model.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      })
      expect(scroll).not.toHaveBeenCalled() // Switching back to the mouse stops automatic scrolling.
      await clickTrigger()
      expect(document.querySelector('#model-selector-dropdown')).toBeNull()
    }
  })

  it('selects grouped model rows by their visible number shortcuts', async () => {
    const onChange = vi.fn()

    await act(async () => {
      root.render(
        <ModelSelector
          value="opus-4.8"
          options={[]}
          groups={groupedModels}
          onChange={onChange}
          enableShortcut={false}
        />,
      )
    })

    const button = container.querySelector<HTMLButtonElement>('button[aria-label="Select model"]')
    expect(button).not.toBeNull()

    await act(async () => {
      button?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    expect(document.body.textContent).toContain('More Models')
    const menuText = document.body.querySelector('#model-selector-dropdown')?.textContent ?? ''
    expect(menuText.indexOf('Fable 5.1')).toBeLessThan(menuText.indexOf('Opus 5'))
    expect(menuText.indexOf('Opus 5')).toBeLessThan(menuText.indexOf('Sonnet 5'))
    expect(menuText.indexOf('GPT-5.6 Sol')).toBeLessThan(menuText.indexOf('GPT-5.6 Terra'))
    expect(menuText.indexOf('GPT-5.6 Terra')).toBeLessThan(menuText.indexOf('GPT-5.6 Luna'))
    expect(menuText).not.toContain('Opus 4.8')
    expect(menuText).not.toContain('GPT-5.5')

    const shortcutEvent = new KeyboardEvent('keydown', {
      key: '4',
      bubbles: true,
      cancelable: true,
    })

    await act(async () => {
      document.dispatchEvent(shortcutEvent)
    })

    expect(shortcutEvent.defaultPrevented).toBe(true)
    expect(onChange).toHaveBeenCalledWith('gpt-5.6-sol', {
      model: 'gpt-5.6-sol',
      provider: 'codex',
      credentialSource: undefined,
      groupId: 'codex',
    })
  })

  it('uses the leading model-icon slot for the selected checkmark', async () => {
    await act(async () => {
      root.render(
        <ModelSelector
          value="gpt-5.6-sol"
          options={[]}
          groups={groupedModels}
          enableShortcut={false}
        />,
      )
    })

    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Select model"]')
    await act(async () => {
      trigger?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    const dropdown = document.body.querySelector<HTMLElement>('#model-selector-dropdown')
    expect(dropdown).not.toBeNull()
    expect(dropdown!.querySelectorAll('[data-testid="codex-provider-icon"]')).toHaveLength(1)

    const modelButtons = Array.from(dropdown!.querySelectorAll<HTMLButtonElement>('button'))
    const selectedButton = modelButtons.find((button) => button.textContent?.includes('GPT-5.6 Sol'))
    const unselectedButton = modelButtons.find((button) => button.textContent?.includes('GPT-5.6 Terra'))

    expect(selectedButton?.querySelector('[data-model-selection-indicator] svg')).not.toBeNull()
    expect(unselectedButton?.querySelector('[data-model-selection-indicator]')).not.toBeNull()
    expect(unselectedButton?.querySelector('[data-model-selection-indicator] svg')).toBeNull()
  })

  it('sets the grouped default model from a row star without selecting the model', async () => {
    const onChange = vi.fn()
    const onDefaultModelChange = vi.fn()

    await act(async () => {
      root.render(
        <ModelSelector
          value="opus-4.8"
          defaultModel="opus-4.8"
          options={[]}
          groups={groupedModels}
          onChange={onChange}
          onDefaultModelChange={onDefaultModelChange}
          enableShortcut={false}
        />,
      )
    })

    const button = container.querySelector<HTMLButtonElement>('button[aria-label="Select model"]')
    expect(button).not.toBeNull()

    await act(async () => {
      button?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    const starButton = document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="Set GPT-5.6 Sol as default model"]',
    )
    expect(starButton).not.toBeNull()

    await act(async () => {
      starButton?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })

    expect(onDefaultModelChange).toHaveBeenCalledWith('gpt-5.6-sol', {
      model: 'gpt-5.6-sol',
      provider: 'codex',
      credentialSource: undefined,
      groupId: 'codex',
    })
    expect(onChange).not.toHaveBeenCalled()
    expect(document.body.querySelector('#model-selector-dropdown')).not.toBeNull()
    expect(document.body.querySelector('button[aria-label="GPT-5.6 Sol is the default model"]')).not.toBeNull()
  })

  it('keeps grouped menus inside the configured horizontal boundary', async () => {
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 1200,
    })
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      value: 900,
    })

    await act(async () => {
      root.render(
        <div data-model-boundary="">
          <ModelSelector
            value="opus-4.8"
            options={[]}
            groups={groupedModels}
            enableShortcut={false}
            menuBoundarySelector="[data-model-boundary]"
          />
        </div>,
      )
    })

    const boundary = container.querySelector<HTMLElement>('[data-model-boundary]')
    const button = container.querySelector<HTMLButtonElement>('button[aria-label="Select model"]')
    expect(boundary).not.toBeNull()
    expect(button).not.toBeNull()

    vi.spyOn(boundary!, 'getBoundingClientRect').mockReturnValue(createRect({
      left: 700,
      right: 1100,
      top: 0,
      bottom: 900,
    }))
    vi.spyOn(button!, 'getBoundingClientRect').mockReturnValue(createRect({
      left: 930,
      right: 1010,
      top: 700,
      bottom: 732,
    }))

    await act(async () => {
      button?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    const dropdown = document.body.querySelector<HTMLElement>('#model-selector-dropdown')
    expect(dropdown).not.toBeNull()
    const dropdownLeft = Number.parseFloat(dropdown!.style.left)
    expect(dropdownLeft).toBe(800)

    const moreModelsButton = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button'))
      .find((candidate) => candidate.textContent?.includes('More Models'))
    expect(moreModelsButton).not.toBeNull()

    vi.spyOn(moreModelsButton!, 'getBoundingClientRect').mockReturnValue(createRect({
      left: 800,
      right: 1088,
      top: 760,
      bottom: 796,
    }))

    await act(async () => {
      moreModelsButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    const submenu = document.body.querySelector<HTMLElement>('#model-settings-submenu')
    expect(submenu).not.toBeNull()
    const submenuLeft = Number.parseFloat(submenu!.style.left)
    expect(submenuLeft).toBeGreaterThanOrEqual(708)
    expect(submenuLeft + 264).toBeLessThanOrEqual(1092)
  })

  it('places model detail cards above rows when the boundary has no horizontal room', async () => {
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 1200,
    })
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      value: 900,
    })

    await act(async () => {
      root.render(
        <div data-model-boundary="">
          <ModelSelector
            value="opus-4.8"
            options={[]}
            groups={groupedModels}
            enableShortcut={false}
            menuBoundarySelector="[data-model-boundary]"
          />
        </div>,
      )
    })

    const boundary = container.querySelector<HTMLElement>('[data-model-boundary]')
    const button = container.querySelector<HTMLButtonElement>('button[aria-label="Select model"]')
    expect(boundary).not.toBeNull()
    expect(button).not.toBeNull()

    vi.spyOn(boundary!, 'getBoundingClientRect').mockReturnValue(createRect({
      left: 700,
      right: 1100,
      top: 0,
      bottom: 900,
    }))
    vi.spyOn(button!, 'getBoundingClientRect').mockReturnValue(createRect({
      left: 930,
      right: 1010,
      top: 700,
      bottom: 732,
    }))

    await act(async () => {
      button?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    const detailRowButton = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button'))
      .find((candidate) => candidate.textContent?.includes('GPT-5.6 Sol'))
    expect(detailRowButton).not.toBeNull()
    const detailRow = detailRowButton!.parentElement as HTMLElement | null
    expect(detailRow).not.toBeNull()

    vi.spyOn(detailRow!, 'getBoundingClientRect').mockReturnValue(createRect({
      left: 800,
      right: 1088,
      top: 620,
      bottom: 656,
    }))

    await act(async () => {
      detailRow?.dispatchEvent(new MouseEvent('mouseover', {
        bubbles: true,
        relatedTarget: document.body,
      }))
    })

    const tooltip = document.body.querySelector<HTMLElement>('#model-selector-tooltip')
    expect(tooltip).not.toBeNull()
    expect(Number.parseFloat(tooltip!.style.top)).toBe(472)
    expect(Number.parseFloat(tooltip!.style.left)).toBe(800)
  })

  it('ignores Return, Esc, arrow, and digit shortcuts while an input method is composing', async () => {
    const onChange = vi.fn()
    const scroll = vi.mocked(HTMLElement.prototype.scrollIntoView)
    await act(async () => {
      root.render(
        <ModelSelector
          value="sonnet-5"
          options={[
            { id: 'opus-5', label: 'Opus 5' },
            { id: 'sonnet-5', label: 'Sonnet 5' },
          ]}
          onChange={onChange}
          onDefaultModelChange={() => {}}
          enableShortcut={false}
        />,
      )
    })

    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Select model"]')!
    await act(async () => {
      trigger.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    const input = document.body.querySelector<HTMLInputElement>('input[placeholder="Search models"]')!
    expect(input).not.toBeNull()

    const press = (target: EventTarget, key: string, isComposing: boolean) => act(() => {
      target.dispatchEvent(new KeyboardEvent('keydown', {
        key,
        isComposing,
        keyCode: isComposing ? 229 : 0,
        bubbles: true,
        cancelable: true,
      }))
    })

    const opusStar = document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="Set Opus 5 as default model"]',
    )!
    const sonnetStar = document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="Set Sonnet 5 as default model"]',
    )!
    scroll.mockClear()

    press(input, 'ArrowDown', false)
    expect(scroll).toHaveBeenCalledTimes(1)
    expect((scroll.mock.contexts.at(-1) as HTMLElement | undefined)?.textContent).toContain('Opus 5')
    expect(opusStar.tabIndex).toBe(0)
    expect(sonnetStar.tabIndex).toBe(-1)

    // Composing arrow keys must leave the highlighted row unchanged.
    press(input, 'ArrowDown', true)
    press(input, 'ArrowUp', true)
    expect(scroll).toHaveBeenCalledTimes(1)
    expect(opusStar.tabIndex).toBe(0)
    expect(sonnetStar.tabIndex).toBe(-1)

    press(input, 'Enter', true)
    expect(onChange).not.toHaveBeenCalled()
    press(input, 'Escape', true)
    expect(document.body.querySelector('#model-selector-dropdown')).not.toBeNull()

    // Non-composing Enter confirms the highlight never moved away from Opus 5.
    press(input, 'Enter', false)
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange.mock.calls[0]?.[0]).toBe('opus-5')
    expect(document.body.querySelector('#model-selector-dropdown')).toBeNull()

    await act(async () => {
      trigger.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    const reopenedInput = document.body.querySelector<HTMLInputElement>('input[placeholder="Search models"]')!
    press(reopenedInput, 'Escape', false)
    expect(document.body.querySelector('#model-selector-dropdown')).toBeNull()

    // Grouped menu: composing arrows and digit shortcuts must also be ignored.
    onChange.mockClear()
    await act(async () => {
      root.render(
        <ModelSelector
          value="gpt-5.5"
          options={[]}
          groups={groupedModels}
          onChange={onChange}
          enableShortcut={false}
        />,
      )
    })

    const groupedTrigger = container.querySelector<HTMLButtonElement>('button[aria-label="Select model"]')!
    await act(async () => {
      groupedTrigger.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(document.body.querySelector('#model-selector-dropdown')).not.toBeNull()
    scroll.mockClear()

    press(document, 'ArrowDown', false)
    expect(scroll).toHaveBeenCalledTimes(1)
    const firstHighlightedRow = scroll.mock.contexts.at(-1)

    press(document, 'ArrowDown', true)
    expect(scroll).toHaveBeenCalledTimes(1)
    expect(scroll.mock.contexts.at(-1)).toBe(firstHighlightedRow)

    press(document, '1', true)
    press(document, '2', true)
    expect(onChange).not.toHaveBeenCalled()
    expect(document.body.querySelector('#model-selector-dropdown')).not.toBeNull()

    press(document, '1', false)
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(document.body.querySelector('#model-selector-dropdown')).toBeNull()
  })
})
