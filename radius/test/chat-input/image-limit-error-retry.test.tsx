import assert from 'node:assert/strict'
import test from 'node:test'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { classifyChatError } from './chat-core-error-banner-test-entry.ts'
import { BrowserShellChatErrorBanner } from '../../src/renderer/features/chat/components/chat-error-banner.tsx'
import { harness } from './image-limit-page-fixture.ts'

const failure = 'Exceeded maximum number of images (50) allowed in the request.'

test('image-limit errors with provider prefixes never schedule an automatic replay', () => {
  for (const message of [failure, `[provider:codex-bridge] ${failure}`,
    `HTTP 400: ${JSON.stringify({ error: { message: failure, type: 'invalid_request_error' } })}`]) {
    const classified = classifyChatError(new Error(message))
    assert.equal(classified.category, 'image_limit')
    assert.equal(classified.autoRetry, false)
  }
  assert.notEqual(classifyChatError(new Error('Could not open image file')).category, 'image_limit')
})

test('Try again and its shortcut preserve failed work and append one Codex recovery continuation', async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>')
  const previous = new Map<string, PropertyDescriptor | undefined>()
  for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document,
    Node: dom.window.Node, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement,
    SVGElement: dom.window.SVGElement, IS_REACT_ACT_ENVIRONMENT: true })) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  }
  dom.window.requestAnimationFrame = (callback) => dom.window.setTimeout(() => callback(Date.now()), 0)
  dom.window.cancelAnimationFrame = (id) => dom.window.clearTimeout(id)
  const element = dom.window.document.getElementById('root')!
  const root = createRoot(element)
  const h = harness()
  h.sandbox.snapshot.session.errorMessage = JSON.stringify({ error: { message: failure, type: 'invalid_request_error' } })
  const original = JSON.stringify(h.history)
  function Surface() {
    return <BrowserShellChatErrorBanner error={h.visibleError()!} onRetry={h.sandbox.retry} onDismiss={() => {}} />
  }
  try {
    await act(async () => { root.render(<Surface />) })
    assert.equal(element.querySelector('[role="alert"]')?.textContent, failure)
    const button = Array.from(element.querySelectorAll('button')).find((b) => b.textContent?.startsWith('Try again'))!
    assert.ok(button)
    await act(async () => {
      button.click()
      button.click()
      window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', metaKey: true }))
    })
    assert.equal(h.sends.length, 1, 'duplicate clicks and shortcuts cannot start competing recoveries')
    assert.equal(h.resubmits.length, 0, 'does not replace the turn or invoke the revert/resubmit path')
    assert.equal(JSON.stringify(h.history), original)
    assert.equal(h.sends[0]!.input.metadata.codexContextRecovery, 'image-limit')
    assert.equal(h.commands[0]?.preserveDraft, true)
    assert.match(h.sends[0]!.input.text, /do not repeat actions that already succeeded/)
    await act(async () => { h.accept() })
    await act(async () => {
      window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true }))
    })
    assert.equal(h.sends.length, 2, 'the shortcut uses the same recovery action')

    await act(async () => { h.accept() })
    for (const [provider, error] of [['claude-code', failure], ['codex-bridge', 'An unrelated failure']]) {
      h.sandbox.runtime.provider = provider!
      h.sandbox.snapshot.session.errorMessage = error!
      await act(async () => { root.render(<Surface />) })
      await act(async () => { button.click() })
    }
    assert.equal(h.sends.length, 2)
    assert.equal(h.resubmits.length, 2, 'other errors retain the existing retry behavior')
  } finally {
    h.waiter.dispose()
    await act(async () => root.unmount())
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
    dom.window.close()
  }
})
