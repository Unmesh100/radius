import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import {
  respondToBrowserSurfacePrompt,
  type BrowserSurfacePromptRequest,
} from '../../src/renderer/features/browser-surfaces/browser-surface-prompt-router.ts'
import { forgetSelectionTranslation, showSelectionTranslationResult } from '../../src/renderer/features/translation/selection-translation.ts'
import { selectionAnchor, captureSelectionScript, clearSelectionScript } from '../../src/main/features/translation/selection-translation-anchor.ts'
import {
  createSelectionTranslationResultHandler,
  selectionTranslationOfferOptions,
  selectionTranslationResultOptions,
} from '../../src/main/features/translation/selection-translation-dialog.ts'
import type { TranslationSelectionResult } from '../../src/shared/translation/contracts.ts'

function installBridge(browserShell: Record<string, unknown>): void {
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { browserShell } })
}

function selectionPrompt(selectedText: unknown = 'Bonjour') {
  const responses: unknown[] = []
  const prompt = Object.assign(new Event('prompt-request'), {
    kind: 'translation-offer',
    origin: 'https://example.test',
    payload: { pageLanguage: 'fr', suggestedTarget: 'en', selectedText },
    respond: async (response: unknown) => { responses.push(response) },
  }) as BrowserSurfacePromptRequest
  return { prompt, responses }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

test('selected-text translation reaches the existing offer bridge instead of being declined', async () => {
  const requests: unknown[] = []
  const responses: unknown[] = []
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { browserShell: {
      showTranslationOffer: async (request: unknown) => {
        requests.push(request)
        return { action: 'translate', targetLanguage: 'en' }
      },
    } },
  })
  const prompt = Object.assign(new Event('prompt-request'), {
    kind: 'translation-offer',
    origin: 'https://example.test',
    payload: {
      pageLanguage: 'fr', suggestedTarget: 'en', selectedText: 'Bonjour',
      availableLanguages: ['en', 'fr'], anchorHint: 'context-menu',
    },
    respond: async (response: unknown) => { responses.push(response) },
  }) as BrowserSurfacePromptRequest

  assert.equal(respondToBrowserSurfacePrompt(prompt), true)
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(requests.length, 1)
  assert.equal((requests[0] as { selectedText: string }).selectedText, 'Bonjour')
  assert.deepEqual(responses, [{ action: 'translate', targetLanguage: 'en' }])
})

for (const action of ['dismiss', 'never-translate-language', 'never-translate-site', 'always-translate-language']) {
  test(`selection ${action} does not start translation or change page preferences`, async () => {
    installBridge({ showTranslationOffer: async () => ({ action, targetLanguage: 'en' }) })
    const { prompt, responses } = selectionPrompt()
    respondToBrowserSurfacePrompt(prompt)
    await flush()
    assert.deepEqual(responses, [{ action: 'dismiss' }])
  })
}

test('duplicate delivery of the same selection offer shows and responds only once', async () => {
  let offers = 0
  installBridge({ showTranslationOffer: async () => { offers++; return { action: 'translate', targetLanguage: 'en' } } })
  const { prompt, responses } = selectionPrompt()
  respondToBrowserSurfacePrompt(prompt)
  respondToBrowserSurfacePrompt(prompt)
  await flush()
  respondToBrowserSurfacePrompt(prompt)
  assert.equal(offers, 1)
  assert.equal(responses.length, 1)
})

for (const bridge of [
  {},
  { showTranslationOffer: async () => { throw new Error('unavailable') } },
  { showTranslationOffer: async () => ({ action: 'translate', targetLanguage: '' }) },
  { showTranslationOffer: async () => undefined },
]) {
  test('missing, failed or invalid offer bridge fails closed', async () => {
    installBridge(bridge)
    const { prompt, responses } = selectionPrompt()
    respondToBrowserSurfacePrompt(prompt)
    await flush()
    assert.deepEqual(responses, [{ action: 'dismiss' }])
  })
}

test('native prompt acknowledgement failure is not retried', async () => {
  installBridge({ showTranslationOffer: async () => ({ action: 'translate', targetLanguage: 'en' }) })
  const { prompt } = selectionPrompt()
  let attempts = 0
  prompt.respond = async () => { attempts++; throw new Error('prompt cancelled by navigation') }
  respondToBrowserSurfacePrompt(prompt)
  await flush()
  assert.equal(attempts, 1)
})

test('full-page and malformed selection offers preserve the existing conservative policy', async () => {
  let offers = 0
  installBridge({ showTranslationOffer: async () => { offers++; return { action: 'translate', targetLanguage: 'en' } } })
  for (const selectedText of ['', null, 42]) {
    const { prompt, responses } = selectionPrompt(selectedText)
    respondToBrowserSurfacePrompt(prompt)
    await flush()
    assert.deepEqual(responses, [{ translate: false }])
  }
  assert.equal(offers, 0)
})

test('selection confirmation is explicitly selection-only and has no always/never policy controls', () => {
  const options = selectionTranslationOfferOptions({
    origin: 'https://example.test', pageLanguage: 'fr', suggestedTarget: 'en', selectedText: 'Bonjour',
  })
  assert.deepEqual(options.buttons, ['Not Now', 'Translate'])
  assert.match(options.detail!, /only the selected text to English/)
  assert.equal(options.cancelId, 0)
  assert.equal(options.defaultId, 1)
})

for (const [code, label] of [['en', 'English'], ['fr', 'French'], ['en-GB', 'British English'], ['zh-Hant', 'Traditional Chinese']]) {
  test(`translation labels expand ${code} into ${label}`, () => {
    const options = selectionTranslationResultOptions({ success: true, translatedText: 'Hello', targetLanguage: code })
    assert.equal(options?.message, `Translated to ${label}`)
    const preview = selectionTranslationResultOptions({ success: true, translatedText: 'a'.repeat(2001), targetLanguage: code })
    assert.equal(preview?.message, `Translation preview (${label})`)
  })
}

test('unknown language codes do not leak machine labels into the title', () => {
  const options = selectionTranslationResultOptions({ success: true, translatedText: 'Hello', targetLanguage: 'zz' })
  assert.equal(options?.message, 'Translated to the selected language')
})

for (const fixture of [
  { success: true, translatedText: 'Hello', expectedSuccess: true },
  { success: false, translatedText: '', expectedSuccess: false },
  { success: true, translatedText: '', expectedSuccess: false },
  { success: true, translatedText: '   ', expectedSuccess: false },
  { success: false, translatedText: 'not a translation', expectedSuccess: false },
]) {
  test(`native selection result ${JSON.stringify(fixture)} is surfaced truthfully`, async () => {
    const results: TranslationSelectionResult[] = []
    installBridge({ showTranslationSelectionResult: async (result: TranslationSelectionResult) => { results.push(result) } })
    showSelectionTranslationResult(Object.assign(new Event('selection-translated'), {
      ...fixture, targetLanguage: 'en', selectedText: 'Bonjour', sourceLanguage: 'fr',
      error: fixture.expectedSuccess ? undefined : 'Selected text translation failed',
    }))
    await flush()
    assert.equal(results.length, 1)
    assert.equal(results[0].success, fixture.expectedSuccess)
    assert.equal('selectedText' in results[0], false, 'do not forward the original browsing text unnecessarily')
    const options = selectionTranslationResultOptions(results[0])
    assert.ok(options)
    assert.equal(options.type, fixture.expectedSuccess ? 'info' : 'warning')
    if (fixture.expectedSuccess) assert.equal(options.detail, 'Hello')
    else assert.match(options.detail!, /service may be unavailable/)
  })
}

test('a missing result bridge is contained without an unhandled rejection', async () => {
  installBridge({})
  showSelectionTranslationResult(new Event('selection-translated'))
  await flush()
})

test('main result options reject null and malformed IPC payloads without throwing', () => {
  for (const payload of [null, undefined, [], 1, 'text', {},
    { success: 'true', translatedText: 'Hello', targetLanguage: 'en' },
    { success: true, translatedText: {}, targetLanguage: 'en' },
    { success: true, translatedText: 'Hello', targetLanguage: null },
    { success: true, translatedText: 'Hello', targetLanguage: 'en', error: {} },
  ]) {
    assert.equal(selectionTranslationResultOptions(payload), null)
  }
})

test('main result options reject unbounded or non-language target labels', () => {
  for (const targetLanguage of ['en'.repeat(100_000), 'en\nFake title', '<English>', '']) {
    assert.equal(selectionTranslationResultOptions({ success: true, translatedText: 'Hello', targetLanguage }), null)
  }
})

test('long translations are bounded and explicitly labeled as incomplete previews', () => {
  const options = selectionTranslationResultOptions({
    success: true, translatedText: 'x'.repeat(100_000), targetLanguage: 'en',
  })
  assert.ok(options)
  assert.ok(options.detail!.length <= 2200)
  assert.match(options.message!, /preview/i)
  assert.match(options.detail!, /remaining.*omitted/i)
})

test('newline-heavy translations cannot grow an unbounded native dialog', () => {
  for (const newline of ['\n', '\r\n', '\r', '\u0085', '\u2028', '\u2029']) {
    const options = selectionTranslationResultOptions({
      success: true, translatedText: `x${newline}`.repeat(5000), targetLanguage: 'en',
    })
    assert.ok(options)
    assert.ok(options.detail!.split(/\r\n|[\r\n\u0085\u2028\u2029]/).length <= 24)
    assert.match(options.detail!, /remaining.*omitted/i)
  }
})

test('display limits preserve short translations and never split a surrogate pair', () => {
  for (const targetLanguage of ['en', 'zh-CN', 'zh-Hant', 'sr-Latn']) {
    const complete = selectionTranslationResultOptions({ success: true, translatedText: 'Hello', targetLanguage })
    assert.ok(complete)
    assert.equal(complete.detail, 'Hello')
    assert.equal(complete.message, `Translated to ${new Intl.DisplayNames(['en'], { type: 'language' }).of(targetLanguage)}`)
  }
  const preview = selectionTranslationResultOptions({ success: true, translatedText: 'a'.repeat(1999) + '😀more', targetLanguage: 'en' })
  assert.ok(preview)
  assert.equal(preview.detail!.startsWith('a'.repeat(1999) + '\n\n['), true)
  assert.match(preview.detail!, /omitted/)
})

test('exact display boundary is complete, but one additional character is an explicit preview', () => {
  const complete = selectionTranslationResultOptions({ success: true, translatedText: 'a'.repeat(2000), targetLanguage: 'en' })
  assert.ok(complete)
  assert.equal(complete.detail, 'a'.repeat(2000))
  const preview = selectionTranslationResultOptions({ success: true, translatedText: 'a'.repeat(2001), targetLanguage: 'en' })
  assert.ok(preview)
  assert.match(preview.title!, /preview/)
  assert.match(preview.detail!, /omitted/)
})

for (const state of ['missing-owner', 'destroyed-owner', 'destroyed-sender']) {
  test(`main result handler drops ${state} without showing an ownerless dialog`, async () => {
    const sender = { isDestroyed: () => state === 'destroyed-sender' }
    const owner = { isDestroyed: () => state === 'destroyed-owner' }
    let lookups = 0
    let dialogs = 0
    const handler = createSelectionTranslationResultHandler(
      () => { lookups++; return state === 'missing-owner' ? null : owner },
      async () => { dialogs++ },
    )
    await handler({ sender }, { success: true, translatedText: 'Hello', targetLanguage: 'en' })
    assert.equal(dialogs, 0)
    assert.equal(lookups, state === 'destroyed-sender' ? 0 : 1)
  })
}

test('main result handler validates unknown payloads before invoking the native dialog', async () => {
  const sender = { isDestroyed: () => false }
  const owner = { isDestroyed: () => false }
  let dialogs = 0
  const handler = createSelectionTranslationResultHandler(() => owner, async () => { dialogs++ })
  for (const payload of [null, undefined, [], {}, 'text',
    { success: true, translatedText: 'Hello', targetLanguage: 'e'.repeat(100_000) },
  ]) await handler({ sender }, payload)
  assert.equal(dialogs, 0)
})

test('main result handler passes only bounded display options to the live originating owner', async () => {
  const sender = { isDestroyed: () => false }
  const owner = { isDestroyed: () => false }
  let dialogs = 0
  const handler = createSelectionTranslationResultHandler((actualSender) => {
    assert.equal(actualSender, sender)
    return owner
  }, async (actualOwner, options) => {
    dialogs++
    assert.equal(actualOwner, owner)
    assert.ok(options.detail!.length <= 2200)
    assert.match(options.message!, /preview/)
    assert.match(options.detail!, /omitted/)
    assert.equal('error' in options, false)
  })
  await handler({ sender }, { success: true, translatedText: 'x'.repeat(100_000), targetLanguage: 'en', error: 'private'.repeat(100_000) })
  assert.equal(dialogs, 1)
})

test('owner lost between result messages never falls back to an ownerless dialog', async () => {
  const sender = { isDestroyed: () => false }
  let destroyed = false
  const owner = { isDestroyed: () => destroyed }
  let dialogs = 0
  const handler = createSelectionTranslationResultHandler(() => owner, async () => { dialogs++ })
  const payload = { success: true, translatedText: 'Hello', targetLanguage: 'en' }
  await handler({ sender }, payload)
  destroyed = true
  await handler({ sender }, payload)
  assert.equal(dialogs, 1)
})

test('a closing owner that rejects presentation is never retried without an owner', async () => {
  const sender = { isDestroyed: () => false }
  let destroyed = false
  const owner = { isDestroyed: () => destroyed }
  let dialogs = 0
  const handler = createSelectionTranslationResultHandler(() => owner, async () => {
    dialogs++
    destroyed = true
    throw new Error('owner closed')
  })
  await assert.rejects(handler({ sender }, { success: true, translatedText: 'Hello', targetLanguage: 'en' }), /owner closed/)
  assert.equal(dialogs, 1)
})

test('result event and IPC are scoped to the tab lifetime and native popover', () => {
  const read = (path: string) => readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8')
  const manager = read('renderer/features/tabs/runtime/tab-manager.ts')
  assert.match(manager, /showSelectionTranslationResult\(event, wc.id\)/)
  assert.match(manager, /wc\.addEventListener\('selection-translated', onSelectionTranslated\)/)
  assert.match(manager, /\(\) => wc\.removeEventListener\('selection-translated', onSelectionTranslated\)/)
  const preload = read('preload/lib/browser-shell.ts')
  assert.match(preload, /ipcRenderer\.invoke\(TRANSLATION_SELECTION_RESULT_CHANNEL, result\)/)
  const main = read('main/features/translation/translation-offers.ts')
  assert.match(main, /ipcMain\.handle\(TRANSLATION_SELECTION_RESULT_CHANNEL/)
  assert.match(main, /updateSelectionTranslationPopover\(owner, payload\)/)
  assert.match(main, /if \(!sourceWindow \|\| sourceWindow\.isDestroyed\(\)\) return \{ action: 'dismiss' \}/)
  assert.match(main, /return showSelectionTranslationPopover\(sourceWindow, request\)/)
})

test('popover anchors scale and clip the selection inside its own split pane', () => {
  const viewport = { x: 300, y: 80, width: 500, height: 600 }
  assert.deepEqual(selectionAnchor(viewport, { x: 10, y: 20, width: 100, height: 15 }, 2), { x: 320, y: 120, width: 200, height: 30 })
  assert.deepEqual(selectionAnchor(viewport, { x: -5, y: 590, width: 600, height: 30 }, 1), { x: 300, y: 670, width: 500, height: 10 })
  for (const rect of [null, {}, { x: NaN, y: 1, width: 2, height: 3 }, { x: 900, y: 0, width: 10, height: 5 }, { x: 0, y: 0, width: -1, height: 4 }]) assert.equal(selectionAnchor(viewport, rect, 1), null)
  assert.equal(selectionAnchor(viewport, { x: 0, y: 0, width: 2, height: 3 }, 0), null)
})

test('selection scripts quote browsing text and remove only their own highlight', () => {
  const script = captureSelectionScript('test-highlight', '"; throw new Error("injected") //\nBonjour')
  assert.doesNotThrow(() => new Function(script))
  assert.match(script, /new Highlight\(range\)/)
  assert.doesNotMatch(script, /innerHTML|window.find/)
  assert.match(clearSelectionScript('test-highlight'), /highlights\?\.delete\(key\)/)
})

test('selection results carry a request ID, reject other text, and cannot reopen after navigation', async () => {
  const requests: Array<{ requestId: string }> = []
  const results: TranslationSelectionResult[] = []
  installBridge({
    showTranslationOffer: async (request: { requestId: string }) => { requests.push(request); return { action: 'translate', targetLanguage: 'en' } },
    showTranslationSelectionResult: async (result: TranslationSelectionResult) => { results.push(result) },
  })
  respondToBrowserSurfacePrompt(selectionPrompt().prompt, { ownerTabId: 41 })
  await flush()
  const event = (selectedText: string) => Object.assign(new Event('selection-translated'), { selectedText, translatedText: 'Hello', targetLanguage: 'en', success: true })
  showSelectionTranslationResult(event('Different text'), 41)
  await flush()
  assert.equal(results.length, 0)
  const duplicate = selectionPrompt()
  respondToBrowserSurfacePrompt(duplicate.prompt, { ownerTabId: 41 })
  await flush()
  assert.deepEqual(duplicate.responses, [{ action: 'dismiss' }])
  showSelectionTranslationResult(event('Bonjour'), 41)
  await flush()
  assert.equal(results[0].requestId, requests[0].requestId)
  assert.equal(results[0].ownerTabId, 41)
  assert.equal('selectedText' in results[0], false)
  respondToBrowserSurfacePrompt(selectionPrompt().prompt, { ownerTabId: 41 })
  await flush()
  forgetSelectionTranslation(41)
  showSelectionTranslationResult(event('Bonjour'), 41)
  await flush()
  assert.equal(results.length, 1)
})
