/**
 * PDF top-level orchestration — port of Dia's `PDFContentFetchController`.
 *
 * Method ordering (mirrors Dia):
 *   1. Native pdfjs-dist text extraction (fast, hits ~95% of PDFs)
 *   2. OCR fallback (slow, only when native yields < N tokens or
 *      extractPDFContentOverride is set)
 *
 * Gated by `PDFExtractionOptions.enableOCR` (defaults to true).
 */

import { ContentFetchError } from '../../../../shared/content-fetch/content-fetch-models.ts'
import {
  getPDFTextBackend,
  hasMostlyEmptyPages,
  type PDFPageText,
} from './pdf-utilities.ts'
import { performPDFOCR, getOCRBackend } from './pdf-ocr-extractor.ts'
import { downloadPDF } from './pdf-web-content-loader.ts'
import { loadPDFFromPath } from './pdf-file-loader.ts'
import { tabContextDebugLog } from '../debug-log.ts'
import { runContentFetch } from '../content-fetch-admission.ts'

export type PDFExtractionMethod = 'native-pdfjs' | 'ocr'

export interface PDFExtractionResult {
  pages: PDFPageText[]
  /** Concatenated plaintext (page-form-feed separator). */
  fullText: string
  methodsUsed: PDFExtractionMethod[]
  pageCount: number
  hadOCR: boolean
}

export interface PDFExtractionOptions {
  /** Permit the OCR fallback. Defaults true. */
  enableOCR?: boolean
  /** Concurrent OCR jobs. Defaults 2. */
  ocrConcurrency?: number
  /** Per-page OCR timeout. Defaults 30s. */
  ocrTimeoutMs?: number
  /** When to OCR even after native extraction. */
  forceOCR?: boolean
  /**
   * Map of page number → page-image bytes for OCR. Required when
   * OCR is reachable; main-process wiring rasterises pages via the
   * native helper before invoking the controller.
   */
  pageImages?: Map<number, Uint8Array>
  pageWidthByPage?: Map<number, number>
}

export async function extractFromPDFBytes(
  bytes: Uint8Array,
  options: PDFExtractionOptions = {},
): Promise<PDFExtractionResult> {
  return runContentFetch(() => extractFromPDFBytesReady(bytes, options))
}

async function extractFromPDFBytesReady(bytes: Uint8Array, options: PDFExtractionOptions): Promise<PDFExtractionResult> {
  const enableOCR = options.enableOCR ?? true
  const textBackend = getPDFTextBackend()
  if (!textBackend.available) {
    throw new ContentFetchError('PDFUtilitiesNotAvailable', textBackend.describe?.() ?? 'no PDF text backend')
  }

  const startedAt = Date.now()
  const { pages } = await textBackend.extractText(bytes)
  const methodsUsed: PDFExtractionMethod[] = ['native-pdfjs']
  tabContextDebugLog('[OCR] native-extract pages=', pages.length, 'in', Date.now() - startedAt, 'ms')

  let final = pages
  let hadOCR = false
  const shouldOCR = options.forceOCR || (enableOCR && hasMostlyEmptyPages(pages))
  if (shouldOCR) {
    const backend = getOCRBackend()
    if (!backend.available) {
      throw new ContentFetchError('NoPDFExtractionMethodsError', 'OCR fallback requested but no OCR backend available')
    }
    if (!options.pageImages || options.pageImages.size === 0) {
      throw new ContentFetchError(
        'NoPDFExtractionMethodsError',
        'OCR fallback requires page images; rasteriser not wired',
      )
    }
    const ocrPages = await performPDFOCR({
      imagesByPage: options.pageImages,
      pageWidthByPage: options.pageWidthByPage,
      concurrency: options.ocrConcurrency ?? 2,
      timeoutMs: options.ocrTimeoutMs ?? 30_000,
    })
    // Merge: prefer OCR text for pages whose native pass was empty.
    const byNumber = new Map<number, PDFPageText>()
    for (const p of pages) byNumber.set(p.pageNumber, p)
    for (const ocr of ocrPages) {
      const native = byNumber.get(ocr.pageNumber)
      if (!native || native.empty || native.text.trim().length < 8) {
        byNumber.set(ocr.pageNumber, ocr)
      }
    }
    final = Array.from(byNumber.values()).sort((a, b) => a.pageNumber - b.pageNumber)
    methodsUsed.push('ocr')
    hadOCR = true
  }

  const fullText = final.map((p) => p.text.trimEnd()).join('\n\n\f\n\n')
  return {
    pages: final,
    fullText,
    methodsUsed,
    pageCount: final.length,
    hadOCR,
  }
}

export async function extractFromPDFUrl(url: string, options: PDFExtractionOptions = {}): Promise<PDFExtractionResult> {
  return runContentFetch(async () => {
    const downloaded = await downloadPDF(url)
    return extractFromPDFBytesReady(downloaded.bytes, options)
  })
}

export async function extractFromPDFPath(filePath: string, options: PDFExtractionOptions = {}): Promise<PDFExtractionResult> {
  return runContentFetch(async () => {
    const loaded = await loadPDFFromPath(filePath)
    return extractFromPDFBytesReady(loaded.bytes, options)
  })
}
