/**
 * `fetch_web_content` agent tool — port of Dia's
 * `FetchWebContentFunctionCall`. The model can call it mid-stream to
 * pull a new URL it found in search results / tool responses. The tool:
 *   1. Gates by `allowed_fetch_web_content_url_patterns` allowlist.
 *   2. Dedupes against URLs the cache already has content for (so the
 *      model can't burn budget re-fetching the same thing).
 *   3. Routes through the same content-fetch controller a user-attached
 *      tab uses; the result lands in the agent's tool-result message.
 *
 * Tool description matches Dia VERBATIM so the model has identical
 * priors:
 *
 *   - Purpose: Fetch and extract content from one or more web URLs.
 *      - Full URLs from search results, tool responses, or fetched page content
 *   - Never re-fetch a URL whose content has already been provided or that previously failed.
 */

import type { BrowserTabAttachmentDescriptor } from '@inspector/contracts'
import {
  fetchTabAttachment,
  fetchTabAttachmentFromHTML,
} from '../../content-fetch/content-fetch-controller.ts'
import { ContentFetchError } from '../../../../shared/content-fetch/content-fetch-models.ts'
import { tabContextDebugLog } from '../../content-fetch/debug-log.ts'
import { emitTelemetry } from '../../content-fetch/telemetry.ts'

export const FETCH_WEB_CONTENT_DESCRIPTION = [
  'Purpose: Fetch and extract content from one or more web URLs.',
  '   - Full URLs from search results, tool responses, or fetched page content',
  'Never re-fetch a URL whose content has already been provided or that previously failed.',
].join('\n')

export type AllowlistMatcher = (url: string) => boolean

export interface FetchWebContentOptions {
  /** Allowlist matcher; when none provided, a default permits any https URL. */
  isAllowed?: AllowlistMatcher
  /**
   * Tracks URLs the model has already received content for OR previously
   * failed on. The tool refuses to re-fetch them, mirroring Dia's
   * "Never re-fetch" rule.
   */
  remembered?: Set<string>
  /** Optional partition (profile) used for cache scoping. */
  partition?: string
  /** Allow tests to inject a fixed clock. */
  now?: () => number
}

export interface FetchWebContentArgs {
  urls: string[]
}

export type FetchWebContentItem =
  | {
      url: string
      ok: true
      title: string
      contentMarkdown: string
      methods: string[]
      tokenEstimate?: number
    }
  | {
      url: string
      ok: false
      reason:
        | 'allowlist-miss'
        | 'duplicate'
        | 'fetch-failed'
        | 'tool-disabled'
      message?: string
      code?: string
    }

export interface FetchWebContentResult {
  items: FetchWebContentItem[]
  newRememberedURLs: string[]
}

const DEFAULT_ALLOWLIST: AllowlistMatcher = (url) => /^https:\/\//i.test(url)

export function defaultAllowlistFromPatterns(patterns: readonly string[]): AllowlistMatcher {
  if (patterns.length === 0) return DEFAULT_ALLOWLIST
  const compiled = patterns.map((p) => globToRegex(p))
  return (url) => compiled.some((re) => re.test(url))
}

const REGEX_SPECIAL_CHARS = /[.*+?^${}()|[\]\\]/g

function escapeRegexLiteral(text: string): string {
  return text.replace(REGEX_SPECIAL_CHARS, '\\$&')
}

export function globToRegex(pattern: string): RegExp {
  // Match URL components separately: a `*` in the authority cannot cross
  // `/`, `?`, or `#`, so a pattern for one host cannot match a URL whose
  // path or query merely contains that host.
  const schemeEnd = pattern.indexOf('://')
  let source = '^'
  let index = 0
  let inAuthority = false
  if (schemeEnd >= 0) {
    source += `${escapeRegexLiteral(pattern.slice(0, schemeEnd))}://`
    index = schemeEnd + 3
    inAuthority = true
  }
  for (; index < pattern.length; index += 1) {
    const char = pattern[index]
    if (char === '*') {
      source += inAuthority ? '[^/?#]*' : '[^?#]*'
      continue
    }
    if (inAuthority && (char === '/' || char === '?' || char === '#')) {
      inAuthority = false
    }
    source += escapeRegexLiteral(char)
  }
  return new RegExp(`${source}$`, 'i')
}

function isSiteHost(url: string, host: string): boolean {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' &&
      (parsed.hostname === host || parsed.hostname.endsWith(`.${host}`))
  } catch {
    return false
  }
}

export async function runFetchWebContent(
  args: FetchWebContentArgs,
  options: FetchWebContentOptions = {},
): Promise<FetchWebContentResult> {
  const isAllowed = options.isAllowed ?? DEFAULT_ALLOWLIST
  const remembered = options.remembered ?? new Set<string>()
  const newRememberedURLs: string[] = []
  const items: FetchWebContentItem[] = []

  for (const rawUrl of args.urls) {
    const url = rawUrl.trim()
    if (!url) {
      items.push({ url: rawUrl, ok: false, reason: 'fetch-failed', message: 'empty url' })
      continue
    }
    if (remembered.has(url)) {
      tabContextDebugLog('[TOOL] dedup', url)
      items.push({ url, ok: false, reason: 'duplicate', message: 'already attached or previously failed' })
      continue
    }
    if (!isAllowed(url)) {
      tabContextDebugLog('[TOOL] allowlist-miss', url)
      emitTelemetry({ name: 'inspector.tab-context.tool.allowlist_miss' })
      items.push({ url, ok: false, reason: 'allowlist-miss', message: 'URL not in fetch_web_content allowlist' })
      // Important: remember the URL so the model can't try the same one twice.
      remembered.add(url)
      newRememberedURLs.push(url)
      continue
    }
    emitTelemetry({ name: 'inspector.tab-context.tool.fetch_web_content' })
    const descriptor: BrowserTabAttachmentDescriptor = {
      kind: 'browser-tab',
      tabId: 'fwc:' + url,
      tabIds: ['fwc:' + url],
      url,
      partition: options.partition,
    }
    try {
      const { resolved } = await fetchTabAttachment(descriptor, {
        source: 'agent-tool-fetch-web-content',
        callSource: 'tool',
        partition: options.partition,
      })
      items.push({
        url,
        ok: true,
        title: resolved.title,
        contentMarkdown: resolved.contentMarkdown,
        methods: resolved.methods,
        tokenEstimate: resolved.tokenCount,
      })
      remembered.add(url)
      newRememberedURLs.push(url)
    } catch (err) {
      const code = err instanceof ContentFetchError ? err.code : 'extractorThrew'
      const message = err instanceof Error ? err.message : String(err)
      tabContextDebugLog('[TOOL] fetch-failed', url, code, message)
      items.push({ url, ok: false, reason: 'fetch-failed', code, message })
      remembered.add(url)
      newRememberedURLs.push(url)
    }
  }
  return { items, newRememberedURLs }
}

/* -------------------------------------------------------------------------- */
/* Sibling specialised tools — chain into fetch_web_content                   */
/* -------------------------------------------------------------------------- */

export const FETCH_LINKEDIN_FIRST_PAGE_DESCRIPTION =
  'Fetch the first page of a LinkedIn profile or post. Use only when you need LinkedIn-specific content the user has linked.'
export const FETCH_GITHUB_FIRST_PAGE_DESCRIPTION =
  'Fetch the first page of a GitHub issue / PR / discussion / repo README.'
export const FETCH_LINEAR_FIRST_PAGE_DESCRIPTION =
  'Fetch the first page of a Linear issue or document.'

export function fetchLinkedinFirstPage(
  url: string,
  options?: FetchWebContentOptions,
): Promise<FetchWebContentResult> {
  if (!isSiteHost(url, 'linkedin.com')) {
    return Promise.resolve({
      items: [{ url, ok: false, reason: 'allowlist-miss', message: 'not a LinkedIn URL' }],
      newRememberedURLs: [],
    })
  }
  return runFetchWebContent({ urls: [url] }, options)
}

export function fetchGithubFirstPage(
  url: string,
  options?: FetchWebContentOptions,
): Promise<FetchWebContentResult> {
  if (!isSiteHost(url, 'github.com')) {
    return Promise.resolve({
      items: [{ url, ok: false, reason: 'allowlist-miss', message: 'not a GitHub URL' }],
      newRememberedURLs: [],
    })
  }
  return runFetchWebContent({ urls: [url] }, options)
}

export function fetchLinearFirstPage(
  url: string,
  options?: FetchWebContentOptions,
): Promise<FetchWebContentResult> {
  if (!isSiteHost(url, 'linear.app')) {
    return Promise.resolve({
      items: [{ url, ok: false, reason: 'allowlist-miss', message: 'not a Linear URL' }],
      newRememberedURLs: [],
    })
  }
  return runFetchWebContent({ urls: [url] }, options)
}

/* -------------------------------------------------------------------------- */
/* Test convenience: synchronous in-memory variant                            */
/* -------------------------------------------------------------------------- */

/**
 * Test-only entry point: runs the same tool, but resolves URLs against a
 * caller-provided HTML map instead of dispatching to the renderer. Used
 * by `tool-allowlist` test slices.
 */
export function runFetchWebContentFromMap(
  args: FetchWebContentArgs,
  htmlByUrl: Map<string, string>,
  options: FetchWebContentOptions = {},
): FetchWebContentResult {
  const isAllowed = options.isAllowed ?? DEFAULT_ALLOWLIST
  const remembered = options.remembered ?? new Set<string>()
  const newRememberedURLs: string[] = []
  const items: FetchWebContentItem[] = []
  for (const rawUrl of args.urls) {
    const url = rawUrl.trim()
    if (remembered.has(url)) {
      items.push({ url, ok: false, reason: 'duplicate' })
      continue
    }
    if (!isAllowed(url)) {
      emitTelemetry({ name: 'inspector.tab-context.tool.allowlist_miss' })
      items.push({ url, ok: false, reason: 'allowlist-miss' })
      remembered.add(url)
      newRememberedURLs.push(url)
      continue
    }
    emitTelemetry({ name: 'inspector.tab-context.tool.fetch_web_content' })
    const html = htmlByUrl.get(url)
    if (!html) {
      items.push({ url, ok: false, reason: 'fetch-failed', message: 'no html in map' })
      remembered.add(url)
      newRememberedURLs.push(url)
      continue
    }
    const { resolved } = fetchTabAttachmentFromHTML(
      { kind: 'browser-tab', tabId: 'fwc:' + url, tabIds: ['fwc:' + url], url },
      html,
    )
    items.push({
      url,
      ok: true,
      title: resolved.title,
      contentMarkdown: resolved.contentMarkdown,
      methods: resolved.methods,
    })
    remembered.add(url)
    newRememberedURLs.push(url)
  }
  return { items, newRememberedURLs }
}
