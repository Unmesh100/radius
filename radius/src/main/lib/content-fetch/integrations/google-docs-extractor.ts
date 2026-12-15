/**
 * Google Docs integration — fallback chain mirroring Dia:
 *   1. mobilebasic (`https://docs.google.com/document/d/<id>/mobilebasic`)
 *      controlled by `runtimeOptions.useMobileBasic` (defaults to true).
 *   2. native markdown export (`?format=md`) — fallback.
 *
 * Both run in the main process via `fetchWithSession`; cookies travel
 * with the request so authenticated docs work.
 */

import {
  IntegrationError,
  registerIntegration,
  type Integration,
  type IntegrationContext,
} from './integration-controller.ts'

export interface GoogleDocsResponse {
  /** Raw HTML (mobilebasic) or markdown (export) — caller normalises. */
  body: string
  variant: 'mobilebasic' | 'export-md'
  docId: string
}

const DOC_ID_RE = /\/document\/d\/([a-zA-Z0-9_-]+)/

function parseDocId(url: string): string | null {
  const m = DOC_ID_RE.exec(url)
  return m ? m[1] : null
}

export interface GoogleDocsRuntimeOptions {
  /** Default true. Toggle via `setGoogleDocsRuntimeOptions`. */
  useMobileBasic?: boolean
}

let runtimeOptions: GoogleDocsRuntimeOptions = { useMobileBasic: true }

export function setGoogleDocsRuntimeOptions(opts: GoogleDocsRuntimeOptions): void {
  runtimeOptions = { ...runtimeOptions, ...opts }
}

export function getGoogleDocsRuntimeOptions(): GoogleDocsRuntimeOptions {
  return runtimeOptions
}

const INTEGRATION: Integration<GoogleDocsResponse> = {
  name: 'google-docs',
  version: 1,
  match(url: string): number | undefined {
    return /^https?:\/\/docs\.google\.com\/document\//.test(url) ? 100 : undefined
  },
  async run(ctx: IntegrationContext): Promise<GoogleDocsResponse> {
    const docId = parseDocId(ctx.url)
    if (!docId) {
      throw new IntegrationError('VALIDATION', 'mobileBasicURLConstructionFailed', { url: ctx.url })
    }
    const headers: Record<string, string> = {}
    if (ctx.cookieHeader) headers['Cookie'] = ctx.cookieHeader

    if (runtimeOptions.useMobileBasic) {
      const mobileURL = `https://docs.google.com/document/d/${docId}/mobilebasic`
      let resp: Response
      try {
        resp = await ctx.fetchWithSession(mobileURL, { headers })
      } catch (err) {
        throw new IntegrationError(
          'NETWORK',
          'mobileBasicRequestFailed: ' + (err instanceof Error ? err.message : String(err)),
          { url: mobileURL },
        )
      }
      if (!resp.ok) {
        throw new IntegrationError('NETWORK', `mobileBasicResponseError: status=${resp.status}`, {
          url: mobileURL,
          status: resp.status,
        })
      }
      const body = await resp.text()
      if (!body || body.trim().length === 0) {
        // Fall through to export.
      } else {
        return { body, variant: 'mobilebasic', docId }
      }
    }

    const exportURL = `https://docs.google.com/feeds/download/documents/export/Export?format=md&id=${docId}`
    let resp: Response
    try {
      resp = await ctx.fetchWithSession(exportURL, { headers })
    } catch (err) {
      throw new IntegrationError('NETWORK', 'export request failed: ' + (err instanceof Error ? err.message : String(err)), {
        url: exportURL,
      })
    }
    if (!resp.ok) {
      throw new IntegrationError('NETWORK', `export response error status=${resp.status}`, {
        url: exportURL,
        status: resp.status,
      })
    }
    const body = await resp.text()
    if (!body || body.trim().length === 0) {
      throw new IntegrationError('VALIDATION', 'mobileBasicResponseEmpty (export also empty)', { docId })
    }
    return { body, variant: 'export-md', docId }
  },
}

registerIntegration(INTEGRATION)

export const __test = { parseDocId }
