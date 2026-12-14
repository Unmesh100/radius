import assert from 'node:assert/strict'
import test from 'node:test'
import { JSDOM } from 'jsdom'
import React, { act, StrictMode, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { useChatPageRouteChange } from '../../src/renderer/internal-pages/chat/use-chat-page-route-change'

test('route restoration runs once per identity, not per snapshot, attachment render or StrictMode effect', async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>')
  const globals = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
  const previous = { window: globalThis.window, document: globalThis.document, act: globals.IS_REACT_ACT_ENVIRONMENT }
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })
  const transitions: Array<[string | null, string | null]> = []
  function Probe({ chatId, surfaceId }: { chatId: string | null; surfaceId: string | null }) {
    const [restored, setRestored] = useState({ chatId: null as string | null })
    // Like restoreStoredPageState, this callback changes every render and
    // restores array/object state. An unfenced effect loops immediately.
    useChatPageRouteChange(chatId, (previousChatId) => {
      transitions.push([previousChatId, chatId])
      setRestored({ chatId })
    }, surfaceId)
    return <span>{restored.chatId ?? 'start'}</span>
  }
  const root = createRoot(dom.window.document.getElementById('root')!)
  const render = (chatId: string | null, surfaceId: string | null = null) => act(async () => {
    root.render(<StrictMode><Probe chatId={chatId} surfaceId={surfaceId} /></StrictMode>)
  })
  try {
    await render(null)
    assert.deepEqual(transitions, [])
    await render('first')
    for (let index = 0; index < 20; index++) await render('first')
    assert.deepEqual(transitions, [[null, 'first']])
    await render('second')
    await render(null)
    await render('first')
    assert.deepEqual(transitions, [[null, 'first'], ['first', 'second'], ['second', null], [null, 'first']])
    assert.equal(dom.window.document.querySelector('span')?.textContent, 'first')
    await render('first', 'side')
    await render('first', 'side')
    assert.deepEqual(transitions.slice(4), [['first', 'first']])
  } finally {
    await act(async () => root.unmount())
    Object.assign(globalThis, { window: previous.window, document: previous.document, IS_REACT_ACT_ENVIRONMENT: previous.act })
    dom.window.close()
  }
})
