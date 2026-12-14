import assert from 'node:assert/strict'
import test from 'node:test'
import { JSDOM } from 'jsdom'
import React, { act, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { loadChatPageState } from '../../src/renderer/internal-pages/chat/chat-page-state'
import { useChatPageDraft } from '../../src/renderer/internal-pages/chat/use-chat-page-draft'

test('typing updates only the composer and flushes to the editing surface across navigation', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://example.test/' })
  const globals = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
  const previous = { window: globalThis.window, document: globalThis.document, IS_REACT_ACT_ENVIRONMENT: globals.IS_REACT_ACT_ENVIRONMENT }
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })
  const posts: unknown[] = []
  let controls!: ReturnType<typeof useChatPageDraft>
  let renders = 0
  function Composer({ draft }: Pick<typeof controls, 'draft'>) {
    return <span>{useSyncExternalStore(draft.subscribe, draft.getSnapshot)}</span>
  }
  function Page({ id, surface }: { id: string; surface?: string }) {
    renders++
    controls = useChatPageDraft(id, surface ?? null, command => posts.push(command))
    return <Composer draft={controls.draft} />
  }

  const root = createRoot(document.getElementById('root')!)
  try {
    await act(async () => root.render(<Page id="a" />))
    for (const text of ['h', 'hi', 'hi!']) {
      await act(async () => {
        controls.edit(text)
        assert.equal(controls.draft.getSnapshot(), text)
      })
    }
    assert.equal(renders, 1)
    assert.equal(document.querySelector('span')?.textContent, 'hi!')
    assert.equal(loadChatPageState('a')?.composer.draft, 'hi!', 'durable before any close event')
    assert.equal(posts.length, 0)
    window.dispatchEvent(new dom.window.Event('pagehide'))
    controls.draft.flush()
    assert.deepEqual(posts, [{ type: 'set-draft', chatId: 'a', value: 'hi!' }])
    await act(async () => controls.edit('leaving'))
    await act(async () => root.render(<Page id="b" surface="side" />))
    assert.equal(loadChatPageState('a')?.composer.draft, 'leaving')
    await act(async () => controls.edit('private'))
    assert.equal(loadChatPageState('b', 'side')?.composer.draft, 'private')
    assert.equal(loadChatPageState('b')?.composer.draft, '')
    await act(async () => {
      controls.edit('stale')
      controls.edit('')
    })
    assert.equal(loadChatPageState('b', 'side')?.composer.draft, '')
    assert.equal(posts.length, 2)
  } finally {
    await act(async () => root.unmount())
    Object.assign(globalThis, previous)
    dom.window.close()
  }
})
