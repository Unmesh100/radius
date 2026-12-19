// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'

import {
  formatStaleSessionTokens,
  useStaleResumeGate,
  type StaleResumeGate,
} from '../../src/renderer/features/chat/hooks/use-stale-resume-gate'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type Held = { text: string }

const cleanups: Array<() => void> = []
afterEach(() => {
  while (cleanups.length) cleanups.pop()?.()
})

function mountGate(advice: { warn: boolean; summarizeCommand?: string }) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const onProceed = vi.fn<(held: Held) => void>()
  const onSummarizeFirst = vi.fn<(held: Held, command: string) => void>()
  const adviceResponse = { idleMinutes: 600, estimatedTokens: 250_000, ...advice }
  const requestAdvice = vi.fn(async () => adviceResponse)
  const dismissWarning = vi.fn(async () => undefined)
  let gate!: StaleResumeGate<Held>
  function Harness() {
    gate = useStaleResumeGate<Held>({ requestAdvice, dismissWarning, onProceed, onSummarizeFirst })
    return null
  }
  act(() => { root.render(<Harness />) })
  cleanups.push(() => {
    act(() => root.unmount())
    container.remove()
  })
  return {
    onProceed,
    onSummarizeFirst,
    requestAdvice,
    adviceResponse,
    gate: () => gate,
    hold: async (held: Held) => {
      let result = false
      await act(async () => { result = await gate.gate(held, 'chat-1', 'claude-code') })
      return result
    },
    cancel: () => act(() => { gate.cancel() }),
    select: (id: string) => act(() => {
      const notice = gate.notice
      if (notice) notice.onSelect(id)
    }),
  }
}

it('holds a send behind the warning and delivers it when the user resumes', async () => {
  const view = mountGate({ warn: true })

  expect(await view.hold({ text: 'hello' })).toBe(true)
  const notice = view.gate().notice
  expect(notice && notice.visible).toBe(true)

  const proceed = notice ? notice.options.find(option => /as-is/.test(option.label)) : undefined
  view.select(proceed!.id)

  expect(view.onProceed).toHaveBeenCalledWith({ text: 'hello' })
  expect(view.gate().notice).toBe(false)
})

it('gives up the held send and closes the warning when the draft changes', async () => {
  const view = mountGate({ warn: true, summarizeCommand: '/compact' })
  await view.hold({ text: 'hello' })
  expect(view.gate().notice).not.toBe(false)

  // The surface reports an edit: the held send no longer matches the composer.
  view.cancel()

  expect(view.gate().notice).toBe(false)
  expect(view.onProceed).not.toHaveBeenCalled()
  expect(view.onSummarizeFirst).not.toHaveBeenCalled()

  // Sending the edited draft brings the warning back for the new send.
  expect(await view.hold({ text: 'hello again' })).toBe(true)
  const notice = view.gate().notice
  const proceed = notice ? notice.options.find(option => /as-is/.test(option.label)) : undefined
  view.select(proceed!.id)
  expect(view.onProceed).toHaveBeenCalledTimes(1)
  expect(view.onProceed).toHaveBeenCalledWith({ text: 'hello again' })
})

it('ignores a cancel when nothing is held', async () => {
  const view = mountGate({ warn: false })
  view.cancel()
  expect(await view.hold({ text: 'hello' })).toBe(false)
  expect(view.gate().notice).toBe(false)
})

it('does not bring back a send whose draft changed while the advice was looked up', async () => {
  const view = mountGate({ warn: true })
  let answer!: (advice: typeof view.adviceResponse) => void
  view.requestAdvice.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
  let stopped = false
  let pending!: Promise<boolean>
  await act(async () => { pending = view.gate().gate({ text: 'hello' }, 'chat-1', 'claude-code') })

  // The user edits before the advice arrives.
  view.cancel()
  await act(async () => {
    answer(view.adviceResponse)
    stopped = await pending
  })

  // Stopped, with no warning to resume the old message from.
  expect(stopped).toBe(true)
  expect(view.gate().notice).toBe(false)
  expect(view.onProceed).not.toHaveBeenCalled()
})

it('still lets a send through when no warning is due, even if the draft changed meanwhile', async () => {
  const view = mountGate({ warn: false })
  let answer!: (advice: typeof view.adviceResponse) => void
  view.requestAdvice.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
  let stopped = true
  let pending!: Promise<boolean>
  await act(async () => { pending = view.gate().gate({ text: 'hello' }, 'chat-1', 'claude-code') })

  // Typing the next message right after Enter must not swallow the send.
  view.cancel()
  await act(async () => {
    answer(view.adviceResponse)
    stopped = await pending
  })

  expect(stopped).toBe(false)
  expect(view.gate().notice).toBe(false)
})

it('formatStaleSessionTokens promotes to the next unit after rounding', () => {
  expect(formatStaleSessionTokens(999499)).toBe('999k')
  expect(formatStaleSessionTokens(999500)).toBe('1M')
  expect(formatStaleSessionTokens(1000000)).toBe('1M')
  expect(formatStaleSessionTokens(1500000)).toBe('1.5M')
})
