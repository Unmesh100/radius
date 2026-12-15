import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { getStartGreetingBottomInsetPx, syncChatInputFrameGeometry } from '../../src/renderer/features/chat/components/chat-input-backing-geometry.ts'

test('the start greeting is centered above the composer, not above the default-browser suggestion', () => {
  // Same composer stack with and without the 40px row and its 12px gap.
  const withoutSuggestion = getStartGreetingBottomInsetPx(182, 0)
  const withSuggestion = getStartGreetingBottomInsetPx(182 + 52, 52)
  assert.equal(withSuggestion, withoutSuggestion)
  assert.equal(getStartGreetingBottomInsetPx(181.2, 0), 182)
  assert.equal(getStartGreetingBottomInsetPx(40, 52), 0)
  assert.equal(getStartGreetingBottomInsetPx(182, -5), 182)
})

test('boot shell and React publish the same greeting inset and the greeting uses it', () => {
  const read = (path: string) => readFileSync(new URL(`../../src/renderer/${path}`, import.meta.url), 'utf8')
  const publish = /syncChatInputFrameGeometry\(surface, inputFrame(?:, bottomInsetExtra)?\)/
  assert.match(read('internal-pages/chat/boot-shell.ts'), publish)
  assert.match(read('features/chat/host/hooks/use-input-frame-height-var.ts'), publish)
  assert.match(
    read('shared/styles/browser-shell.css'),
    /\.internal-chat-start-greeting \{[^}]*inset: 0 24px var\(--chat-start-greeting-bottom-inset, var\(--chat-input-frame-height, 140px\)\);/,
  )
})

test('one frame measurement supplies the backing, greeting and transcript insets before any style writes', () => {
  const values = new Map<string, string>()
  let reads = 0
  const surface = { style: { setProperty: (key: string, value: string) => values.set(key, value) } }
  const frame = {
    getBoundingClientRect() {
      assert.equal(values.size, 0)
      reads++
      return { height: 130.2, bottom: 700 }
    },
    querySelector(selector: string) {
      assert.equal(values.size, 0)
      if (selector === '[data-chat-input-shell-anchor]') {
        return { getBoundingClientRect: () => ({ bottom: 683.5 }) }
      }
      return null
    },
  }
  syncChatInputFrameGeometry(surface as unknown as HTMLElement, frame as unknown as HTMLElement, 40)
  assert.equal(reads, 1)
  assert.deepEqual(Object.fromEntries(values), {
    '--chat-input-frame-height': '131px',
    '--chat-start-greeting-bottom-inset': '131px',
    '--chat-input-backing-bottom-extension': '17px',
    '--chat-transcript-bottom-inset': '187px',
  })
})
