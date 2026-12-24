/**
 * Main-process orchestration for tab attachments. Mirrors Dia's
 * `ContentFetchController._fetchContent`: takes a descriptor, routes
 * by URL pattern, dispatches the renderer extraction and returns a
 * `FetchedContent` (and a wrapped `ResolvedAttachmentContent` for the
 * prompt-builder).
 *
 * The page is read as markdown inside the page, so nothing is converted
 * here. A read is kept in memory per tab and URL and reused, by a prefetch
 * and by every chat turn after it, for as long as the page's fingerprint
 * says a read now would return the same content.
 *
 * Phase 1 ships the generic path only. Phases 2/3/4 register their
 * extractors via `registerExtractor` so the routing layer stays in one
 * file.
 */

import type {
  BrowserTabAttachmentDescriptor,
  ResolvedAttachmentContent,
} from '@inspector/contracts'
import {
  ContentFetchError,
  type ContentFetchOptions,
  type FetchedContent,
} from '../../../shared/content-fetch/content-fetch-models.ts'
import {
  CONTENT_FETCH_EXTRACT_CHANNEL,
  type ExtractRequest,
  type ExtractResponse,
} from '../../../shared/content-fetch/tab-attachment-contracts.ts'
import { getTabReadCache, type CacheKey } from './content-fetch-cache.ts'
import { tabContextDebugLog } from './debug-log.ts'
import { GENERIC_SELECTORS, genericExtract } from './extractors/generic-extractor.ts'
import { getTabContextFlag } from './feature-flags.ts'
import { getURLRateLimiters } from './url-rate-limiters.ts'
import { emitFetch, emitTelemetry } from './telemetry.ts'
import { runContentFetch } from './content-fetch-admission.ts'

export type ExtractorName =
  | 'generic'
  | 'notion'
  | 'github'
  | 'reddit'
  | 'linkedin'
  | 'google-serp'
  | 'youtube-transcript'
  | 'youtube-video-details'
  | 'canvas-file-url'
  | 'canvas-lms'
  | 'google-docs'
  | 'google-sheets'
  | 'google-slides'
  | 'pdf'

export interface ExtractorContext {
  descriptor: BrowserTabAttachmentDescriptor
  options: ContentFetchOptions
  /**
   * Acquire raw page content from the renderer. Throws `ContentFetchError`
   * on transport failures or payload-cap violations.
   */
  acquire: (req: Omit<ExtractRequest, 'requestId'>) => Promise<ExtractResponse & { ok: true }>
}

/** What the page reported about itself when it was read as markdown. */
export interface PageRead {
  /** The document's own URL, which is the one the content belongs to. */
  url: string
  /** Changes when the page's text does; lets a later caller reuse the read. */
  fingerprint?: string
  readyState?: string
  truncated: boolean
}

/** The markdown of a page read. Anything else in its place is a broken reply. */
export function pageMarkdownOf(response: ExtractResponse & { ok: true }): string {
  if (response.payloadKind !== 'markdown') {
    throw new ContentFetchError('invalidResponseData', 'the page read did not return markdown')
  }
  return response.payload
}

export function pageReadOf(response: ExtractResponse & { ok: true }): PageRead | undefined {
  if (response.payloadKind !== 'markdown') return undefined
  return {
    url: response.url,
    fingerprint: response.fingerprint,
    readyState: response.readyState,
    truncated: response.truncated === true,
  }
}

export interface Extractor {
  name: ExtractorName
  /** Returns a numeric priority when this extractor handles `url`; undefined otherwise. */
  match(url: string): number | undefined
  run(context: ExtractorContext): Promise<{
    markdown: string
    methods: string[]
    title?: string
    references?: { index: number; url: string; title?: string }[]
    /** Set when the markdown came from an in-page read. */
    page?: PageRead
  }>
}

const extractors: Map<ExtractorName, Extractor> = new Map()

export function registerExtractor(extractor: Extractor): void {
  extractors.set(extractor.name, extractor)
  tabContextDebugLog('[CF] registered extractor', extractor.name)
}

export function listExtractors(): ExtractorName[] {
  return Array.from(extractors.keys())
}

export function clearExtractors(): void {
  extractors.clear()
}

/**
 * Resolve the matching extractor for `url`. The generic extractor
 * always wins ties as the lowest-priority fallback.
 */
export function pickExtractor(url: string): Extractor | undefined {
  let best: { extractor: Extractor; priority: number } | null = null
  for (const extractor of extractors.values()) {
    const p = extractor.match(url)
    if (p === undefined) continue
    if (!best || p > best.priority) best = { extractor, priority: p }
  }
  return best?.extractor
}

const DEFAULT_TIMEOUT_MS = 15_000

/**
 * Renderer transport. The Electron main process sets this at startup
 * via `setRendererTransport`. Tests inject a mock.
 */
export type RendererTransport = (request: ExtractRequest) => Promise<ExtractResponse>
let rendererTransport: RendererTransport | null = null

export function setRendererTransport(transport: RendererTransport | null): void {
  rendererTransport = transport
}

export function getRendererTransport(): RendererTransport | null {
  return rendererTransport
}

let nextRequestId = 0

function makeRequestId(): string {
  nextRequestId += 1
  return `cf-${Date.now()}-${nextRequestId}`
}

async function transportAcquire(
  base: Omit<ExtractRequest, 'requestId'>,
): Promise<ExtractResponse & { ok: true }> {
  if (!rendererTransport) {
    throw new ContentFetchError('invalidState', 'Renderer transport not initialised; call setRendererTransport()')
  }
  const requestId = makeRequestId()
  tabContextDebugLog(
    '[CF] dispatch tabId=', base.tabId,
    'channel=', CONTENT_FETCH_EXTRACT_CHANNEL,
    'reqId=', requestId,
    'timeoutMs=', base.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  )
  const response = await rendererTransport({ ...base, requestId })
  if (!response.ok) {
    tabContextDebugLog('[CF] extract failed code=', response.code, 'tabId=', base.tabId)
    throw new ContentFetchError(
      (response.code as ContentFetchError['code']) ?? 'extractorThrew',
      response.message,
      response.context,
    )
  }
  return response
}

export interface FetchTabAttachmentResult {
  fetched: FetchedContent
  resolved: ResolvedAttachmentContent
}

/** v1 url-transform: identity. Phase 5 swaps in URLRewritingUtilities. */
export function defaultUrlTransform(url: string): string {
  return url
}

/** v1 url-hash: stable djb2 of the URL; Phase 5 mixes in rule version. */
export function defaultUrlHash(url: string): string {
  let h = 5381
  for (let i = 0; i < url.length; i += 1) {
    h = ((h << 5) + h + url.charCodeAt(i)) | 0
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

/** How long a page read stays reusable without being confirmed again. */
const TAB_READ_TTL_MS = 5 * 60 * 1000
/** The freshness probe is a read without its reply; a slow one is not worth waiting for. */
const FINGERPRINT_TIMEOUT_MS = 2_000
const REUSED_METHOD = 'reused'

/** Reads in progress, so a prefetch and a chat turn for the same page share one. */
const inflightReads = new Map<string, Promise<FetchTabAttachmentResult>>()

/**
 * Cache scope for a tab. Scoping by tab keeps profiles apart without the
 * caller having to name one: a tab belongs to exactly one profile.
 */
function tabReadScope(tabId: string | undefined): string | null {
  const match = /^(?:tab[:_])?(\d+)$/.exec(tabId?.trim() ?? '')
  return match ? `tab:${match[1]}` : null
}

function tabReadKey(
  scope: string,
  url: string,
  options: ContentFetchOptions,
  extractor = options.forceExtractor ?? pickExtractor(url)?.name ?? 'generic',
): CacheKey {
  return {
    partition: scope,
    urlTransformHash: defaultUrlHash(defaultUrlTransform(url)),
    conversionStrategy: options.conversionStrategy ?? 'convertHTMLToMarkdown',
    extractionKey: defaultUrlHash(JSON.stringify({
      linkStyle: options.linkStyle ?? 'text',
      extractor,
    })),
  }
}

function withDescriptor(
  result: FetchTabAttachmentResult,
  descriptor: BrowserTabAttachmentDescriptor,
): FetchTabAttachmentResult {
  return { fetched: result.fetched, resolved: { ...result.resolved, descriptor } }
}

/** The parts of a read request that decide what the read contains. */
type ReadShape = Pick<ExtractRequest, 'contentSelectors' | 'landmarkSelectors' | 'linkStyle' | 'maxMarkdownChars'>

function readShapeOf(request: Omit<ExtractRequest, 'requestId'>): ReadShape {
  return {
    contentSelectors: request.contentSelectors,
    landmarkSelectors: request.landmarkSelectors,
    linkStyle: request.linkStyle,
    maxMarkdownChars: request.maxMarkdownChars,
  }
}

/**
 * Return the stored read of this tab if a read now would return the same
 * content. The page does the read again and answers with its hash only, so
 * asking costs a few milliseconds in the page and sends no content.
 */
async function reuseStoredRead(
  descriptor: BrowserTabAttachmentDescriptor,
  options: ContentFetchOptions,
  scope: string,
  url: string,
): Promise<FetchTabAttachmentResult | null> {
  const cache = getTabReadCache()
  const key = tabReadKey(scope, url, options)
  const stored = cache.get(key)
  const fingerprint = stored?.debug?.fingerprint
  const readShape = stored?.debug?.readShape as ReadShape | undefined
  if (!stored || typeof fingerprint !== 'string' || !readShape) return null
  let probe: ExtractResponse & { ok: true }
  try {
    probe = await transportAcquire({
      ...readShape,
      tabId: descriptor.tabId ?? descriptor.tabIds[0],
      mode: 'fingerprint',
      timeoutMs: FINGERPRINT_TIMEOUT_MS,
      partition: options.partition,
    })
  } catch {
    return null
  }
  if (probe.payloadKind !== 'fingerprint' || probe.fingerprint !== fingerprint || probe.url !== url) {
    tabContextDebugLog('[CF] stored read is stale', url)
    cache.invalidate(key)
    return null
  }
  tabContextDebugLog('[CF] reusing stored read', url)
  cache.set(key, { ...stored, prefetchExpiry: Date.now() + TAB_READ_TTL_MS })
  return {
    fetched: stored,
    resolved: {
      descriptor,
      canonicalUrl: defaultUrlTransform(url),
      urlTransformHash: stored.urlTransformHash,
      title: typeof stored.debug?.title === 'string'
        ? stored.debug.title
        : descriptor.title ?? descriptor.label ?? url,
      contentMarkdown: stored.webContent,
      methods: [...stored.methods, REUSED_METHOD],
      conversionStrategy: stored.conversionStrategy,
      linkStyle: stored.linkStyle,
      fetchedAt: typeof stored.debug?.fetchedAt === 'number' ? stored.debug.fetchedAt : Date.now(),
      truncated: stored.debug?.truncated === true,
    },
  }
}

/**
 * Resolve a single tab attachment to its rendered markdown content:
 * reuse a stored read of an unchanged page, else route by URL and read.
 */
export async function fetchTabAttachment(
  descriptor: BrowserTabAttachmentDescriptor,
  options: ContentFetchOptions,
): Promise<FetchTabAttachmentResult> {
  return runContentFetch(() => fetchTabAttachmentReady(descriptor, options))
}

async function fetchTabAttachmentReady(
  descriptor: BrowserTabAttachmentDescriptor,
  options: ContentFetchOptions,
): Promise<FetchTabAttachmentResult> {
  const url = descriptor.url ?? ''
  if (!url) {
    throw new ContentFetchError('invalidState', 'descriptor.url is required for fetchTabAttachment')
  }

  const scope = getTabContextFlag('tab-context-cache')
    ? tabReadScope(descriptor.tabId ?? descriptor.tabIds[0])
    : null
  if (!scope) return await readTabAttachment(descriptor, options, null)

  const extractorName = options.forceExtractor ?? pickExtractor(url)?.name ?? 'generic'
  const flightKey = `${scope}|${url}|${options.conversionStrategy ?? ''}|${options.linkStyle ?? ''}|${extractorName}|${options.refreshMode ?? ''}`
  const inflight = inflightReads.get(flightKey)
  if (inflight) return withDescriptor(await inflight, descriptor)

  const read = (async () => {
    if (options.refreshMode !== 'alwaysUpToDate') {
      const reused = await reuseStoredRead(descriptor, options, scope, url)
      if (reused) return reused
    }
    return await readTabAttachment(descriptor, options, scope)
  })()
  inflightReads.set(flightKey, read)
  try {
    return await read
  } finally {
    inflightReads.delete(flightKey)
  }
}

async function readTabAttachment(
  descriptor: BrowserTabAttachmentDescriptor,
  options: ContentFetchOptions,
  scope: string | null,
): Promise<FetchTabAttachmentResult> {
  const url = descriptor.url ?? ''
  const limiter = getURLRateLimiters().tryAcquire(url)
  if (!limiter.ok) {
    throw new ContentFetchError('domainBlockedForScrapes', limiter.reason, { url })
  }

  const extractor = options.forceExtractor
    ? extractors.get(options.forceExtractor as ExtractorName)
    : pickExtractor(url) ?? extractors.get('generic')
  if (!extractor) {
    throw new ContentFetchError('NoPDFExtractionMethodsError', 'No extractor registered for ' + url)
  }

  tabContextDebugLog('[CF] route', url, '→', extractor.name)

  // The shape of the page read the extractor asks for; a later freshness
  // probe has to ask the page the same question.
  let readShape: ReadShape | undefined
  const ctx: ExtractorContext = {
    descriptor,
    options,
    acquire: async (request) => {
      if (request.mode !== 'fingerprint') readShape = readShapeOf(request)
      return await transportAcquire(request)
    },
  }

  const startedAt = Date.now()
  let out: Awaited<ReturnType<Extractor['run']>>
  try {
    out = await extractor.run(ctx)
  } catch (err) {
    if (err instanceof ContentFetchError) {
      // The code is in the event name. Fetcher messages can quote the page URL.
      emitTelemetry({
        name: `inspector.tab-context.error.${err.code}` as Parameters<typeof emitTelemetry>[0]['name'],
        attributes: { extractor: extractor.name },
      })
    }
    throw err
  }
  const elapsed = Date.now() - startedAt
  emitFetch({
    extractor: extractor.name,
    elapsedMs: elapsed,
    bytes: out.markdown.length,
    methods: out.methods.join(','),
  })

  // The tab can have navigated since it was attached. The content belongs to
  // the document that was read, so that is the URL it is filed and shown under.
  const pageUrl = out.page?.url || url
  const canonicalUrl = defaultUrlTransform(pageUrl)
  const urlTransformHash = defaultUrlHash(canonicalUrl)
  const title = out.title ?? descriptor.title ?? descriptor.label ?? canonicalUrl
  const truncated = out.page?.truncated === true
  const fetchedAt = Date.now()
  const fetched: FetchedContent = {
    methods: out.methods,
    conversionStrategy: options.conversionStrategy ?? 'convertHTMLToMarkdown',
    urlTransformHash,
    linkStyle: options.linkStyle ?? 'text',
    webContent: out.markdown,
    prefetchExpiry: fetchedAt + TAB_READ_TTL_MS,
    maxRefreshPeriod: 60 * 60 * 1000,
    maxAliveRefreshPeriod: 24 * 60 * 60 * 1000,
    debug: {
      elapsedMs: elapsed,
      extractor: extractor.name,
      title,
      truncated,
      fetchedAt,
      ...(out.page?.fingerprint ? { fingerprint: out.page.fingerprint, readShape } : {}),
    },
  }
  // Only a finished, non-empty read is worth keeping: one taken while the
  // document was still arriving would be reused as if it were the page.
  if (scope && readShape && out.page?.fingerprint && out.page.readyState !== 'loading' && out.markdown.trim()) {
    getTabReadCache().set(tabReadKey(scope, pageUrl, options, extractor.name), fetched)
  }
  const resolved: ResolvedAttachmentContent = {
    descriptor,
    canonicalUrl,
    urlTransformHash,
    title,
    contentMarkdown: out.markdown,
    methods: out.methods,
    conversionStrategy: fetched.conversionStrategy,
    linkStyle: fetched.linkStyle,
    fetchedAt,
    truncated,
  }
  return { fetched, resolved }
}

/* -------------------------------------------------------------------------- */
/* Built-in generic extractor (always available).                             */
/* -------------------------------------------------------------------------- */

const GENERIC_EXTRACTOR: Extractor = {
  name: 'generic',
  match: () => 0,
  async run(ctx) {
    const response = await ctx.acquire({
      tabId: ctx.descriptor.tabId ?? ctx.descriptor.tabIds[0],
      timeoutMs: ctx.options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      conversionStrategy: ctx.options.conversionStrategy ?? 'convertHTMLToMarkdown',
      linkStyle: ctx.options.linkStyle ?? 'text',
      partition: ctx.options.partition,
      mode: 'markdown',
      landmarkSelectors: [...GENERIC_SELECTORS],
    })
    return {
      markdown: pageMarkdownOf(response),
      methods: ['generic'],
      title: response.title,
      page: pageReadOf(response),
    }
  },
}

registerExtractor(GENERIC_EXTRACTOR)

/**
 * Run the built-in generic extractor against the same `ExtractorContext`
 * a site-specific extractor received. Used by the fetcher adapter to
 * fall back to a plain read of the page when a site fetcher
 * returns `ok:false` benign — so users always get some page context
 * for an @-mentioned tab even when the specialized extractor decides
 * the page shape isn't its flavor (e.g., reddit homepage feed vs.
 * thread page).
 */
export function runGenericExtractor(ctx: ExtractorContext): ReturnType<Extractor['run']> {
  return GENERIC_EXTRACTOR.run(ctx)
}

/**
 * Convenience for tests: run the generic extractor against a raw HTML
 * blob without going through the renderer transport.
 */
export function fetchTabAttachmentFromHTML(
  descriptor: BrowserTabAttachmentDescriptor,
  html: string,
  options: ContentFetchOptions = { source: 'user-attached-tab', callSource: 'chat' },
): FetchTabAttachmentResult {
  const url = descriptor.url ?? 'about:blank'
  const result = genericExtract({
    html,
    url,
    title: descriptor.title,
    linkStyle: options.linkStyle ?? 'inline',
  })
  const canonicalUrl = defaultUrlTransform(url)
  const urlTransformHash = defaultUrlHash(canonicalUrl)
  const fetched: FetchedContent = {
    methods: ['generic-from-html'],
    conversionStrategy: options.conversionStrategy ?? 'convertHTMLToMarkdown',
    urlTransformHash,
    linkStyle: options.linkStyle ?? 'inline',
    webContent: result.markdown,
    prefetchExpiry: Date.now() + 5 * 60 * 1000,
    maxRefreshPeriod: 60 * 60 * 1000,
    maxAliveRefreshPeriod: 24 * 60 * 60 * 1000,
    debug: result.debug,
  }
  const resolved: ResolvedAttachmentContent = {
    descriptor,
    canonicalUrl,
    urlTransformHash,
    title: descriptor.title ?? descriptor.label ?? canonicalUrl,
    contentMarkdown: result.markdown,
    methods: fetched.methods,
    conversionStrategy: fetched.conversionStrategy,
    linkStyle: fetched.linkStyle,
    fetchedAt: Date.now(),
    truncated: false,
  }
  return { fetched, resolved }
}
