import test from 'node:test'
import assert from 'node:assert/strict'

import { parseBrowserObserveInput } from '../../src/main/features/browser-harness/operations/browser-harness-inputs.ts'
import { BrowserObserveParams } from '../../src/main/lib/browser-use/parameter-schemas.ts'
import { prepareBrowserObserveArguments } from '../../src/main/lib/browser-use/prepare-arguments.ts'

// browser_observe({ quietMs }): the evidence capture's settle budget (replaces
// the decisive checkpoint's settled proof frame for the judge).

test('browser_observe parses quietMs, defaulting to immediate and clamping to 5 s', () => {
  assert.equal(parseBrowserObserveInput({}).quietMs, 0)
  assert.equal(parseBrowserObserveInput({ quietMs: 2000 }).quietMs, 2000)
  assert.equal(parseBrowserObserveInput({ quietMs: 99_000 }).quietMs, 5000)
  assert.equal(parseBrowserObserveInput({ quietMs: -5 }).quietMs, 0)
  assert.equal(parseBrowserObserveInput({ quietMs: 'soon' }).quietMs, 0)
})

test('the browser_observe tool schema declares quietMs', () => {
  const props = (BrowserObserveParams as { properties: Record<string, unknown> }).properties
  assert.ok('quietMs' in props)
})

test('the browser_observe argument gate keeps quietMs for harness tool calls', () => {
  assert.deepEqual(prepareBrowserObserveArguments({ quietMs: 1500, screenshot: false }), {
    quietMs: 1500,
    screenshot: false,
  })
  assert.equal('quietMs' in prepareBrowserObserveArguments({ quietMs: 'soon' }), false)
})
