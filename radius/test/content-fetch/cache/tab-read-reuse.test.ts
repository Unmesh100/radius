import assert from 'node:assert/strict'
import test, { afterEach } from 'node:test'

import type { BrowserTabAttachmentDescriptor } from '@inspector/contracts'

import { resetTabReadCache } from '../../../src/main/lib/content-fetch/content-fetch-cache.ts'
import {
  fetchTabAttachment,
  getRendererTransport,
  setRendererTransport,
  type ExtractorContext,
} from '../../../src/main/lib/content-fetch/content-fetch-controller.ts'
import { buildSiteExtractor } from '../../../src/main/lib/content-fetch/extractors/site-extractor-factory.ts'
import { resetTabContextFlags, setTabContextFlag } from '../../../src/main/lib/content-fetch/feature-flags.ts'
import { ContentFetchError, type ContentFetchOptions } from '../../../src/shared/content-fetch/content-fetch-models.ts'
import type { ExtractRequest, ExtractResponse } from '../../../src/shared/content-fetch/tab-attachment-contracts.ts'

const URL_A = 'https://example.test/article'
const CHAT: ContentFetchOptions = { source: 'user-attached-tab', callSource: 'chat' }
const PREFETCH: ContentFetchOptions = { source: 'prefetcher', callSource: 'prefetch' }

function descriptor(overrides: Partial<BrowserTabAttachmentDescriptor> = {}): BrowserTabAttachmentDescriptor {
  return { kind: 'browser-tab', tabId: 'tab:42', tabIds: ['tab:42'], url: URL_A, title: 'Mention label', ...overrides }
}

/** A tab whose page can be read and probed, recording what main asked for. */
function fakeTab(initial: { url?: string; text?: string; readyState?: string; truncated?: boolean } = {}) {
  const page = { url: URL_A, text: 'Body text', readyState: 'complete', truncated: false, ...initial }
  const requests: ExtractRequest[] = []
  const fingerprint = (): string => `${page.text.length}:${page.text}`
  const base = (request: ExtractRequest) => ({
    ok: true as const,
    requestId: request.requestId,
    tabId: request.tabId,
    url: page.url,
    title: 'Page title',
    conversionStrategy: 'convertHTMLToMarkdown' as const,
    linkStyle: 'inline' as const,
    durationMs: 1,
    fingerprint: fingerprint(),
    readyState: page.readyState,
  })
  setRendererTransport(async (request): Promise<ExtractResponse> => {
    requests.push(request)
    if (request.mode === 'fingerprint') {
      return { ...base(request), payload: '', payloadKind: 'fingerprint', payloadBytes: 0 }
    }
    return {
      ...base(request),
      payload: `# ${page.text}`,
      payloadKind: 'markdown',
      payloadBytes: page.text.length,
      truncated: page.truncated,
    }
  })
  return { page, requests, modes: () => requests.map((request) => request.mode) }
}

afterEach(() => {
  setRendererTransport(null)
  resetTabReadCache()
  resetTabContextFlags()
})

test('a page is read as markdown in the page, with nothing converted in main', async () => {
  const tab = fakeTab()

  const { resolved } = await fetchTabAttachment(descriptor(), CHAT)

  assert.deepEqual(tab.modes(), ['markdown'])
  assert.deepEqual(tab.requests[0].landmarkSelectors, ['[role=main]', '[role=article]', 'main', 'article'])
  assert.equal(tab.requests[0].linkStyle, 'text')
  assert.equal(resolved.contentMarkdown, '# Body text')
  assert.equal(resolved.title, 'Page title')
  assert.deepEqual(resolved.methods, ['generic'])
})

test('a chat turn reuses the stored read of a page that has not changed', async () => {
  const tab = fakeTab()

  const first = await fetchTabAttachment(descriptor(), PREFETCH)
  const second = await fetchTabAttachment(descriptor(), CHAT)
  const third = await fetchTabAttachment(descriptor({ tabId: 'tab_42', tabIds: ['tab_42'] }), CHAT)

  assert.deepEqual(tab.modes(), ['markdown', 'fingerprint', 'fingerprint'])
  // The probe asks the page for the same read it is being compared with.
  assert.deepEqual(tab.requests[1].landmarkSelectors, tab.requests[0].landmarkSelectors)
  assert.equal(tab.requests[1].linkStyle, tab.requests[0].linkStyle)
  assert.equal(second.resolved.contentMarkdown, first.resolved.contentMarkdown)
  assert.deepEqual(second.resolved.methods, ['generic', 'reused'])
  assert.equal(second.resolved.title, 'Page title')
  assert.equal(second.resolved.fetchedAt, first.resolved.fetchedAt)
  assert.equal(third.resolved.descriptor.tabId, 'tab_42')
})

test('a read with a different link style is extracted again instead of reusing stale markdown', async () => {
  const requests: ExtractRequest[] = []
  const page = { url: URL_A, text: 'Body text' }
  setRendererTransport(async (request): Promise<ExtractResponse> => {
    requests.push(request)
    const base = {
      ok: true as const,
      requestId: request.requestId,
      tabId: request.tabId,
      url: page.url,
      title: 'Page title',
      conversionStrategy: 'convertHTMLToMarkdown' as const,
      linkStyle: 'inline' as const,
      durationMs: 1,
      fingerprint: `${page.text.length}:${page.text}`,
      readyState: 'complete',
    }
    if (request.mode === 'fingerprint') {
      return { ...base, payload: '', payloadKind: 'fingerprint', payloadBytes: 0 }
    }
    const markdown = `# ${request.linkStyle}`
    return {
      ...base,
      payload: markdown,
      payloadKind: 'markdown',
      payloadBytes: markdown.length,
      truncated: false,
    }
  })

  const first = await fetchTabAttachment(descriptor(), CHAT)
  assert.equal(first.resolved.contentMarkdown, '# text')

  const second = await fetchTabAttachment(descriptor(), { ...CHAT, linkStyle: 'reference' })
  assert.equal(second.resolved.contentMarkdown, '# reference')
  assert.equal(second.resolved.linkStyle, 'reference')
  assert.deepEqual(requests.map((request) => `${request.mode}:${request.linkStyle ?? ''}`), [
    'markdown:text',
    'markdown:reference',
  ])
})

test('a page whose text changed is read again', async () => {
  const tab = fakeTab()
  await fetchTabAttachment(descriptor(), CHAT)

  tab.page.text = 'Edited text'
  const second = await fetchTabAttachment(descriptor(), CHAT)
  const third = await fetchTabAttachment(descriptor(), CHAT)

  assert.deepEqual(tab.modes(), ['markdown', 'fingerprint', 'markdown', 'fingerprint'])
  assert.equal(second.resolved.contentMarkdown, '# Edited text')
  assert.deepEqual(third.resolved.methods, ['generic', 'reused'])
})

test('a tab that navigated is read again and filed under the page it now shows', async () => {
  const tab = fakeTab()
  await fetchTabAttachment(descriptor(), CHAT)

  tab.page.url = 'https://example.test/next'
  tab.page.text = 'Next page'
  const stale = await fetchTabAttachment(descriptor(), CHAT)
  const current = await fetchTabAttachment(descriptor({ url: 'https://example.test/next' }), CHAT)

  assert.equal(stale.resolved.contentMarkdown, '# Next page')
  assert.equal(stale.resolved.canonicalUrl, 'https://example.test/next')
  assert.deepEqual(current.resolved.methods, ['generic', 'reused'])
  assert.deepEqual(tab.modes(), ['markdown', 'fingerprint', 'markdown', 'fingerprint'])
})

test('a read taken while the document was still arriving is not kept', async () => {
  const tab = fakeTab({ readyState: 'loading' })
  await fetchTabAttachment(descriptor(), CHAT)

  tab.page.readyState = 'complete'
  await fetchTabAttachment(descriptor(), CHAT)

  assert.deepEqual(tab.modes(), ['markdown', 'markdown'])
})

test('a prefetch and a chat turn for the same page share one read', async () => {
  const tab = fakeTab()

  const [prefetched, chat] = await Promise.all([
    fetchTabAttachment(descriptor({ title: undefined }), PREFETCH),
    fetchTabAttachment(descriptor(), CHAT),
  ])

  assert.deepEqual(tab.modes(), ['markdown'])
  assert.equal(chat.resolved.contentMarkdown, prefetched.resolved.contentMarkdown)
  assert.equal(chat.resolved.descriptor.title, 'Mention label')
})

test('a read that must be current skips the stored one', async () => {
  const tab = fakeTab()
  await fetchTabAttachment(descriptor(), CHAT)

  await fetchTabAttachment(descriptor(), { ...CHAT, refreshMode: 'alwaysUpToDate' })

  assert.deepEqual(tab.modes(), ['markdown', 'markdown'])
})

test('with the cache flag off every call reads the page', async () => {
  setTabContextFlag('tab-context-cache', false)
  const tab = fakeTab()

  await fetchTabAttachment(descriptor(), CHAT)
  await fetchTabAttachment(descriptor(), CHAT)

  assert.deepEqual(tab.modes(), ['markdown', 'markdown'])
})

test('a failed freshness probe falls back to reading the page', async () => {
  const tab = fakeTab()
  await fetchTabAttachment(descriptor(), CHAT)
  const working = getRendererTransport()
  assert.ok(working)
  let probes = 0
  setRendererTransport(async (request) => {
    if (request.mode !== 'fingerprint') return await working(request)
    probes += 1
    return { ok: false, requestId: request.requestId, tabId: request.tabId, code: 'extractorTimeout', message: 'slow' }
  })

  const { resolved } = await fetchTabAttachment(descriptor(), CHAT)

  assert.equal(probes, 1)
  assert.deepEqual(tab.modes(), ['markdown', 'markdown'])
  assert.deepEqual(resolved.methods, ['generic'])
})

test('reads are kept per tab, so two tabs on one address do not share', async () => {
  const tab = fakeTab()

  await fetchTabAttachment(descriptor(), CHAT)
  await fetchTabAttachment(descriptor({ tabId: 'tab:43', tabIds: ['tab:43'] }), CHAT)

  assert.deepEqual(tab.modes(), ['markdown', 'markdown'])
})

test('a descriptor without a real tab id is read every time', async () => {
  const tab = fakeTab()
  const implicit = descriptor({ tabId: `tab:${URL_A}`, tabIds: [`tab:${URL_A}`] })

  await fetchTabAttachment(implicit, CHAT)
  await fetchTabAttachment(implicit, CHAT)

  assert.deepEqual(tab.modes(), ['markdown', 'markdown'])
})

test('a cut-off read is reported as truncated, also when reused', async () => {
  fakeTab({ truncated: true })

  const first = await fetchTabAttachment(descriptor(), CHAT)
  const second = await fetchTabAttachment(descriptor(), CHAT)

  assert.equal(first.resolved.truncated, true)
  assert.equal(second.resolved.truncated, true)
})

test('a reply that is not a page read is an error, not content', async () => {
  setRendererTransport(async (request) => ({
    ok: true,
    requestId: request.requestId,
    tabId: request.tabId,
    url: URL_A,
    title: 'Not markdown',
    payload: '<html><body><main><h1>Raw HTML</h1></main></body></html>',
    payloadBytes: 10,
    conversionStrategy: 'convertHTMLToMarkdown',
    linkStyle: 'inline',
    durationMs: 1,
  }))

  await assert.rejects(
    fetchTabAttachment(descriptor(), CHAT),
    (error: unknown) => error instanceof ContentFetchError && error.code === 'invalidResponseData',
  )
})

test('a rule that acts on the page is not run ahead of time', async () => {
  const notion = buildSiteExtractor({ name: 'notion', ruleName: 'notion' })
  const acquired: unknown[] = []
  const context = (options: ContentFetchOptions): ExtractorContext => ({
    descriptor: descriptor({ url: 'https://www.notion.so/workspace/page' }),
    options,
    acquire: async (request) => {
      acquired.push(request)
      return {
        ok: true,
        requestId: 'r',
        tabId: request.tabId,
        url: 'https://www.notion.so/workspace/page',
        title: 'Notion',
        payload: '# Notion page',
        payloadKind: 'markdown',
        payloadBytes: 13,
        conversionStrategy: 'convertHTMLToMarkdown',
        linkStyle: 'inline',
        durationMs: 1,
      }
    },
  })

  await assert.rejects(
    notion.run(context(PREFETCH)),
    (error: unknown) => error instanceof ContentFetchError && error.code === 'unsupportedURL',
  )
  assert.equal(acquired.length, 0)

  const read = await notion.run(context(CHAT))
  assert.equal(read.markdown, '# Notion page')
  assert.equal(acquired.length, 1)
})
