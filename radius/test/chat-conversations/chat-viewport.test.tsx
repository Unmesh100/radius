import assert from 'node:assert/strict'
import test from 'node:test'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { useChatViewport } from '../../src/renderer/internal-pages/chat/use-chat-viewport'

test('visible turns load immediately while speculative work follows only the last settled viewport', async (t) => {
  const dom = new JSDOM('<div id="root"></div>')
  const globals = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
  const previous = { window: globalThis.window, document: globalThis.document, IS_REACT_ACT_ENVIRONMENT: globals.IS_REACT_ACT_ENVIRONMENT }
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })
  const timers = new Map<number, () => void>()
  let timerId = 0
  t.mock.method(window, 'setTimeout', (callback: () => void) => {
    timers.set(++timerId, callback)
    return timerId
  })
  t.mock.method(window, 'clearTimeout', (id: number) => timers.delete(id))
  const visible: number[] = []
  const preloads: Array<{ first: number; count: number; width?: number }> = []
  const entries = Array.from({ length: 200 }, (_, turnIndex) => ({ turnIndex }))
  let notify!: ReturnType<typeof useChatViewport>
  function Page({ chatId, active }: { chatId: string; active: boolean }) {
    notify = useChatViewport({
      chatId, entries, canPreloadLayoutPlans: active,
      ensureRichSurfaceTurns: async indexes => visible.push(indexes[0]),
      preloadSurfaceTurnLayoutPlans: async (indexes, options) => {
        if (indexes.length) preloads.push({ first: indexes[0], count: indexes.length, width: options?.layoutWidth })
        return indexes.length
      },
    })
    return null
  }
  const root = createRoot(document.getElementById('root')!)
  const render = (id: string, active = true) => act(async () => root.render(<Page chatId={id} active={active} />))
  const move = (index: number, isScrolling = false, width = 760) => notify({
    visibleTurnIndexes: [index], prefetchTurnIndexes: [index, index + 1],
    direction: 'up', layoutWidth: width, isScrolling, includeAgentRunActions: true,
  })
  try {
    await render('a')
    move(190)
    move(101, true)
    assert.deepEqual(visible, [190, 101])
    assert.equal(timers.size, 0)
    move(100)
    move(99, false, 540)
    assert.equal(timers.size, 1)
    for (const callback of timers.values()) callback()
    timers.clear()
    assert.deepEqual(preloads, [{ first: 99, count: 14, width: 540 }])
    move(90)
    await render('a', false)
    assert.equal(timers.size, 0)
    await render('a')
    move(70)
    await render('b')
    assert.equal(timers.size, 0)
    move(10)
  } finally {
    await act(async () => root.unmount())
    Object.assign(globalThis, previous)
    dom.window.close()
  }
  assert.equal(timers.size, 0)
})
