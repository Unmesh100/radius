/**
 * IPC contracts between main (`ContentFetchController`) and the renderer
 * extraction worker. The renderer hosts the JS-injection primitive
 * (`WebContentsHandle.executeJavaScript`); main owns everything else.
 */

import type { ConversionStrategy, LinkStyle } from './content-fetch-models'

/**
 * IPC channel: main → renderer (invoke). Asks the renderer to read a tab.
 * The renderer replies with the page's content (markdown produced in the
 * page, by default) or an error envelope; main keeps the read for reuse.
 */
export const CONTENT_FETCH_EXTRACT_CHANNEL = 'browser-shell:content-fetch:extract'

/**
 * IPC channel: renderer → main (send). Renderer hints that a tab is now
 * a likely candidate for attachment (a loaded page on screen beside a chat
 * that is given page content). Main's prefetcher reads it and keeps the
 * result, so the eventual `fetchTabAttachment` call reuses that read
 * instead of paying for one live.
 */
export const CONTENT_FETCH_PREFETCH_HINT_CHANNEL =
  'browser-shell:content-fetch:prefetch-hint'

export interface PrefetchHintPayload {
  tabId: string
  url: string
  partition?: string
  reason: 'tab-focus' | 'chat-context' | 'composer-keystroke' | 'manual'
}

/**
 * IPC channel: renderer → main (invoke). Returns the per-conversation
 * citation source snapshot so the chat surface can hydrate `[src:N]`
 * markers in agent text without a fresh IPC per render.
 */
export const CONTENT_FETCH_SOURCES_GET_CHANNEL =
  'browser-shell:content-fetch:sources:get'

export interface SourcesGetRequest {
  conversationId: string
}

export interface SourcesGetResponse {
  conversationId: string
  sources: Array<{
    sourceId: number
    title: string
    canonicalUrl: string
    favicon?: string
    snippet: string
  }>
}

/**
 * What the renderer returns for a tab:
 *   - `markdown`: markdown produced inside the page from its live DOM (the default).
 *   - `fingerprint`: only a hash of what that read would return now, no content.
 *     It is comparable with a read's fingerprint when the request carries the
 *     same selectors, link style and character limit.
 */
export type ExtractMode = 'markdown' | 'fingerprint'

export interface ExtractRequest {
  requestId: string
  tabId: string
  mode?: ExtractMode
  /**
   * `markdown` mode: content containers a site rule names, tried in order.
   * The first with enough text is read.
   */
  contentSelectors?: string[]
  /**
   * `markdown` mode: generic landmarks tried after `contentSelectors`. One is
   * read only if it holds a real share of the page's text; without a match
   * the whole body is read.
   */
  landmarkSelectors?: string[]
  /** `markdown` mode: cut the markdown at this many characters. */
  maxMarkdownChars?: number
  /**
   * Optional readiness XPath; the renderer polls until it resolves before
   * reading the page. Mirrors Dia `HTMLScrapingRules.IsReady`.
   */
  isReadyXPath?: string
  /**
   * Optional pre-injection JS run before the readiness poll. Use for
   * site integrations that need to click open a panel (e.g. Notion).
   */
  preInjectionJS?: string
  /**
   * Optional integration script: a fully-formed JS module that defines
   * `__runtimeMainFunction()`. The renderer evaluates it and returns the
   * function's resolved result instead of the page's markdown.
   */
  integrationScript?: string
  /** Hard timeout for the renderer-side extraction step. */
  timeoutMs?: number
  /** Soft cap for an integration's JSON payload (bytes). Defaults to 5 MB. */
  maxPayloadBytes?: number
  /** Conversion strategy hint; controls how the response is shaped. */
  conversionStrategy?: ConversionStrategy
  linkStyle?: LinkStyle
  /** Echoed back to main for tracing / cache key composition. */
  partition?: string
}

export type ExtractResponse =
  | {
      ok: true
      requestId: string
      tabId: string
      /**
       * The tab's URL. In `markdown` and `fingerprint` modes this is the
       * document's own URL, which is the one the content belongs to.
       */
      url: string
      title: string
      /** In-page markdown, or JSON for integrations. Empty for a fingerprint. */
      payload: string
      /** What `payload` holds. Absent for an integration's JSON. */
      payloadKind?: ExtractMode
      payloadBytes: number
      /** `markdown` and `fingerprint` modes: changes when what a read returns does. */
      fingerprint?: string
      /** `markdown` and `fingerprint` modes: `document.readyState` at the read. */
      readyState?: string
      /** `markdown` mode: the markdown was cut at `maxMarkdownChars`. */
      truncated?: boolean
      /** `markdown` mode: the content selector that was read, if any. */
      matchedSelector?: string
      conversionStrategy: ConversionStrategy
      linkStyle: LinkStyle
      durationMs: number
      /** True when the readiness XPath hit before timeout. */
      readinessHit?: boolean
      /** Set when integrations returned a structured object. */
      integrationResult?: unknown
    }
  | {
      ok: false
      requestId: string
      tabId: string
      code: string
      message: string
      context?: Record<string, unknown>
    }

