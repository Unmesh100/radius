// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { MarkdownMessage } from '../MarkdownMessage'
import { MemoizedMarkdownMessage } from '../MemoizedMarkdownMessage'

vi.mock('@inspector/ui', () => ({ cn: (...values: unknown[]) => values.filter(Boolean).join(' ') }))
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

it('leaves completed thinking paragraphs alone when the last block grows', async () => {
  const container = document.createElement('div')
  const root = createRoot(container)
  const paragraph = vi.fn(({ children }: React.PropsWithChildren) => <p>{children}</p>)
  const components = { p: paragraph }
  const render = (tail: string) => act(async () => root.render(
    <MarkdownMessage text={'Complete.\n\n' + tail} variant="thinking" components={components} isStreaming />,
  ))
  try {
    await render('In')
    const first = container.querySelector('p')
    expect(first?.textContent).toBe('Complete.')
    paragraph.mockClear()
    await render('In progress')
    expect(container.textContent).toContain('In progress')
    expect(container.querySelector('p')).toBe(first)
    expect(paragraph).toHaveBeenCalledTimes(1)
  } finally {
    await act(async () => root.unmount())
  }
})

it('shows same-length replacements with the default assistant paragraph', async () => {
  const container = document.createElement('div')
  const root = createRoot(container)
  try {
    for (const text of ['Version 10', 'Version 50']) {
      await act(async () => root.render(<MemoizedMarkdownMessage id="answer" text={text} isStreaming />))
      expect(container.textContent).toBe(text)
    }
  } finally {
    await act(async () => root.unmount())
  }
})

it.each([
  ['list', '- Value 00'],
  ['table', '| Heading |\n| --- |\n| Value 00 |'],
  ['paragraph', 'Value 00'],
])('updates same-length corrections in each assistant %s', async (_, markdown) => {
  const { createAssistantMarkdownComponents } = await import('../assistantMarkdownComponents')
  for (const components of [createAssistantMarkdownComponents(), undefined]) {
    const container = document.createElement('div')
    const root = createRoot(container)
    try {
      for (const value of ['12', '34']) {
        const text = markdown.replace('00', value)
        await act(async () => root.render(
          <MemoizedMarkdownMessage id="answer" text={text} components={components} isStreaming />,
        ))
        expect(container.textContent).toContain('Value ' + value)
      }
    } finally {
      await act(async () => root.unmount())
    }
  }
})
