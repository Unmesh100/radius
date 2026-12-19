// @vitest-environment jsdom

import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { isMacKeyboard } from '../../../packages/chat-core/src/composerKeybindings'
import { ModelSelector } from '../../../packages/chat-ui/src/composer/ModelSelector'
import { applyAgentHarnessModelPresentationPolicy } from '../../src/shared/agent-runtime/harness-model-presentation-policy'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it('shows CLI-ordered GPT-6 models and lets users select every discovered Luna variant', async () => {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const onChange = vi.fn()
  const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView')
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
  const models = ['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-terra', 'gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-luna'].map((id) => ({
    id: `codex-bridge/${id}`, runtimeModelId: id, label: id,
  }))
  const render = async (extraModels = [] as typeof models) => {
    const catalog = applyAgentHarnessModelPresentationPolicy({
      provider: 'codex-bridge', label: 'Codex', shortLabel: 'Codex', defaultModel: models[0].id,
      // Cached presentation metadata must not reintroduce the older shortlist.
      presentationPolicy: { maxPrimaryModels: 3, primaryCanonicalModelIds: ['gpt-5.6-luna'] },
      models: [...models, ...extraModels, { id: 'hidden-model', label: 'Hidden model', hidden: true }, { id: 'unavailable-model', label: 'Unavailable model', available: false }],
    })
    await act(async () => root.render(<ModelSelector value={models[0].id} options={[]} groups={[{
      id: catalog.provider, label: catalog.label, defaultModelId: catalog.defaultModel,
      presentationPolicy: catalog.presentationPolicy, options: catalog.models,
    }]} onChange={onChange} enableShortcut={false} />))
  }
  const click = async (element: Element | null | undefined) => {
    expect(element).toBeTruthy()
    await act(async () => element?.dispatchEvent(new MouseEvent('click', { bubbles: true })))
  }
  try {
    await render()
    await click(container.querySelector('button[aria-label="Select model"]'))
    const primary = document.querySelector('#model-selector-dropdown')
    expect(primary?.textContent).toContain('GPT-6.2 Sol')
    expect(primary?.textContent).toContain('GPT-6.2 Astra')
    expect(primary?.textContent).toContain('GPT-6.1 Terra')
    expect(primary?.textContent).not.toContain('GPT-5.6 Luna')
    expect(primary?.textContent).toContain('More Models')
    const initialRows = primary?.textContent
    // A later snapshot can add a model without a code change or remount.
    await render([{ id: 'codex-bridge/gpt-6.1-luna', runtimeModelId: 'gpt-6.1-luna', label: 'gpt-6.1-luna' }])
    expect(primary?.textContent).toBe(initialRows)
    await click([...document.querySelectorAll('button')].find((button) => button.textContent?.includes('More Models')))
    expect(document.body.textContent).not.toContain('GPT-6.1 Luna')
    for (const [label, id] of [['GPT-6 Luna', 'gpt-6-luna'], ['GPT-5.6 Luna', 'gpt-5.6-luna'], ['GPT-6.1 Luna', 'gpt-6.1-luna']]) {
      if (!document.querySelector('#model-selector-dropdown')) await click(container.querySelector('button[aria-label="Select model"]'))
      await click([...document.querySelectorAll('button')].find((button) => button.textContent?.includes('More Models')))
      expect(document.body.textContent).not.toContain('Hidden model')
      expect(document.body.textContent).not.toContain('Unavailable model')
      await click([...document.querySelectorAll('button')].find((button) => button.textContent?.trim() === label))
      expect(onChange).toHaveBeenLastCalledWith(`codex-bridge/${id}`, expect.objectContaining({ model: `codex-bridge/${id}`, provider: 'codex-bridge' }))
    }
  } finally {
    act(() => root.unmount())
    container.remove()
    if (scroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', scroll)
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
  }
})

it('applies revoked models and credential changes while holding additions until the next open', async () => {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const onChange = vi.fn()
  const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView')
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
  const models = ['One', 'Two', 'Three', 'Four'].map((label) => ({
    id: `codex-bridge/${label}`, label, provider: 'codex-bridge', credentialSource: 'account-a',
  }))
  const render = (options: typeof models) => act(() => root.render(<ModelSelector
    value={models[0].id} options={[]} groups={[{
      id: 'codex-bridge', label: 'Codex', options, presentationPolicy: { maxPrimaryModels: 3 },
    }]} onChange={onChange} />))
  const click = (element: Element | null | undefined) => {
    expect(element).toBeTruthy()
    act(() => element?.dispatchEvent(new MouseEvent('click', { bubbles: true })))
  }
  const key = (key: string, extra = {}) => act(() => document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...extra })))
  try {
    render(models)
    // ⌘P on Mac keyboards, Ctrl+P elsewhere (jsdom on Linux CI reports a non-Mac platform).
    key('p', isMacKeyboard() ? { metaKey: true } : { ctrlKey: true })
    expect(document.querySelector('#model-selector-dropdown')?.textContent).toContain('More Models')
    const added = { ...models[0], id: 'codex-bridge/Five', label: 'Five' }
    render([added, ...models])
    expect(document.querySelector('#model-selector-dropdown')?.textContent).not.toContain('Five')
    key('Escape')
    click(container.querySelector('button[aria-label="Select model"]'))
    expect(document.querySelector('#model-selector-dropdown')?.textContent).toContain('Five')

    render(models.filter((option) => option.id !== models[1].id))
    expect(document.querySelector('#model-selector-dropdown')?.textContent).not.toContain('Two')
    expect(document.querySelector('#model-selector-dropdown')?.textContent).not.toContain('Five')
    render(models.slice(0, 3).map((option) => ({ ...option, credentialSource: 'account-b' })))
    click([...document.querySelectorAll('#model-selector-dropdown button')].find((button) => button.textContent?.trim() === 'One'))
    expect(onChange).toHaveBeenLastCalledWith(models[0].id, expect.objectContaining({ credentialSource: 'account-b' }))
    render(models.map((option) => ({ ...option, disabled: true })))
    click(container.querySelector('button[aria-label="Select model"]'))
    const firstModel = () => [...document.querySelectorAll<HTMLButtonElement>('#model-selector-dropdown button')].find((button) => button.textContent?.trim() === 'One')
    expect(firstModel()?.disabled).toBe(true)
    render(models)
    expect(firstModel()?.disabled).toBe(false)
  } finally {
    act(() => root.unmount())
    container.remove()
    if (scroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', scroll)
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
  }
})
