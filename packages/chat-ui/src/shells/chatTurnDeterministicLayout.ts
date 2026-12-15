import {
  buildChatTurnRenderSource,
  type AgentRunEntry,
  type ChatTurnRenderBlockManifest,
  type ChatTurnRenderSource,
} from '@inspector/chat-core'

import { normalizeCodeFences } from '../markdown/normalizeCodeFences'

export const CHAT_TURN_LAYOUT_PLAN_VERSION = 7
export const CHAT_AGENT_RUN_ACTIONS_HEIGHT_PX = 40
export const CHAT_INLINE_TRANSCRIPT_MAX_WIDTH_PX = 768
export const CHAT_FILE_SUMMARY_VISIBLE_LIMIT = 3

const CHAT_FILE_SUMMARY_WRAPPER_VERTICAL_PADDING_PX = 16
const CHAT_FILE_SUMMARY_OUTER_BORDER_PX = 2
const CHAT_FILE_SUMMARY_HEADER_HEIGHT_PX = 56
const CHAT_FILE_SUMMARY_HEADER_DIVIDER_PX = 1
const CHAT_FILE_SUMMARY_ROW_HEIGHT_PX = 36
const CHAT_FILE_SUMMARY_OVERFLOW_TOGGLE_HEIGHT_PX = 36

const CHAT_INLINE_TRANSCRIPT_HORIZONTAL_PADDING_PX = 32
const CHAT_INLINE_AGENT_HORIZONTAL_PADDING_PX = 22
const CHAT_INLINE_USER_BUBBLE_MAX_WIDTH_PX = 576
const CHAT_INLINE_USER_BUBBLE_HORIZONTAL_PADDING_PX = 32
const CHAT_INLINE_USER_TEXT_LINE_HEIGHT_PX = 24
const CHAT_INLINE_USER_TEXT_TOP_INSET_PX = 2
const CHAT_INLINE_USER_COLLAPSED_LINE_COUNT = 20
const CHAT_INLINE_USER_BUBBLE_VERTICAL_PADDING_PX = 20
const CHAT_INLINE_USER_ACTIONS_HEIGHT_PX = 24
const CHAT_INLINE_USER_TOP_LEVEL_PADDING_PX = 10
const CHAT_INLINE_USER_STEERING_PADDING_PX = 12
const CHAT_INLINE_SINGLE_ATTACHMENT_HEIGHT_PX = 67
const CHAT_INLINE_ATTACHMENT_STACK_HEIGHT_PX = 126

const ASSISTANT_FONT_SIZE_PX = 14
const ASSISTANT_LINE_HEIGHT_PX = 22.75
const STATUS_LINE_HEIGHT_PX = 24
const MONO_FONT_SIZE_PX = 13
const MONO_LINE_HEIGHT_PX = 20
const MAX_CODE_BODY_HEIGHT_PX = 288

export function layoutChatFileSummaryHeight(fileCount: number): number {
  const normalizedFileCount = Math.max(0, Math.floor(fileCount))
  if (normalizedFileCount === 0) return 0

  const visibleFileCount = Math.min(normalizedFileCount, CHAT_FILE_SUMMARY_VISIBLE_LIMIT)
  const hasOverflowFiles = normalizedFileCount > CHAT_FILE_SUMMARY_VISIBLE_LIMIT
  // Every visible row except the last has a divider. When the overflow toggle
  // follows the visible rows, all three visible rows retain their divider.
  const visibleDividerCount = hasOverflowFiles
    ? visibleFileCount
    : Math.max(0, visibleFileCount - 1)

  return CHAT_FILE_SUMMARY_WRAPPER_VERTICAL_PADDING_PX
    + CHAT_FILE_SUMMARY_OUTER_BORDER_PX
    + CHAT_FILE_SUMMARY_HEADER_HEIGHT_PX
    + CHAT_FILE_SUMMARY_HEADER_DIVIDER_PX
    + visibleFileCount * CHAT_FILE_SUMMARY_ROW_HEIGHT_PX
    + visibleDividerCount
    + (hasOverflowFiles ? CHAT_FILE_SUMMARY_OVERFLOW_TOGGLE_HEIGHT_PX : 0)
}

export interface ChatTextMeasurer {
  measure(text: string, font: string): number
}

export interface ChatTurnLayoutBlockPlan {
  kind: ChatTurnRenderBlockManifest['kind']
  blockIndex?: number
  /** Height of the rendered block including its transcript wrapper spacing. */
  height: number
  /** Expanded body geometry for Failed Worked disclosures. */
  workBodyHeight?: number
  workSegmentHeights?: number[]
}

export interface ChatTurnLayoutPlan {
  version: typeof CHAT_TURN_LAYOUT_PLAN_VERSION
  width: number
  includeAgentRunActions: boolean
  height: number
  blocks: ChatTurnLayoutBlockPlan[]
}

export interface BuildChatTurnLayoutPlanOptions {
  includeAgentRunActions?: boolean
  measurer?: ChatTextMeasurer
  fontFamily?: string
  monoFontFamily?: string
}

export interface ChatUserMessageLayoutInput {
  text: string
  contentAsHTML?: boolean
  attachments?: readonly unknown[]
  imageAttachments?: readonly unknown[]
  quoteAttachments?: readonly unknown[]
  pageReferences?: readonly unknown[]
}

export interface BuildChatUserMessageLayoutOptions {
  intraTurn?: boolean
  measurer?: ChatTextMeasurer
  fontFamily?: string
}

type MarkdownBlock =
  | { kind: 'text'; text: string; style: 'paragraph' | 'heading-1' | 'heading-2' | 'heading-3' | 'heading-4' | 'heading-5' | 'heading-6' | 'blockquote' }
  | { kind: 'inline-flow'; runs: InlineRun[] }
  | { kind: 'list'; items: Array<{ text: string; depth: number }> }
  | { kind: 'table'; rows: string[][] }
  | { kind: 'code'; text: string; language: string }
  | { kind: 'image' }
  | { kind: 'rule' }

const fallbackMeasurer: ChatTextMeasurer = {
  measure(text, font) {
    const sizeMatch = font.match(/(\d+(?:\.\d+)?)px/)
    const size = sizeMatch ? Number(sizeMatch[1]) : ASSISTANT_FONT_SIZE_PX
    let width = 0
    for (const character of text) {
      if (/\s/u.test(character)) width += size * 0.32
      else if (/^[ilI.,'`:;!|]$/u.test(character)) width += size * 0.28
      else if (/^[MW@#%&]$/u.test(character)) width += size * 0.86
      else if (/^\p{Extended_Pictographic}$/u.test(character)) width += size
      else if (/^\p{Script=Han}$/u.test(character)) width += size
      else width += size * 0.54
    }
    return width
  },
}

let browserMeasurer: ChatTextMeasurer | null | undefined
let cachedWordSegmenter: Intl.Segmenter | null | undefined
let cachedGraphemeSegmenter: Intl.Segmenter | null | undefined
const cachedFontFamilies = new Map<string, string>()

let turnLayoutPlanCache = new WeakMap<object, Map<string, ChatTurnLayoutPlan>>()
const structuralTurnLayoutPlanCache = new Map<string, ChatTurnLayoutPlan>()
const STRUCTURAL_TURN_LAYOUT_PLAN_CACHE_MAX_ENTRIES = 256
// A sequential pass over a long transcript evicts the next entry from a
// bounded string-keyed LRU. Keep just the latest measurement per live entry.
type UserHeightMeasurement = {
  width: number
  text: string
  html: boolean
  attachments: number
  intraTurn: boolean
  measurer: ChatTextMeasurer
  fontFamily: string
  height: number
}
let userHeights = new WeakMap<ChatUserMessageLayoutInput, UserHeightMeasurement>()
let textMeasurerIds = new WeakMap<ChatTextMeasurer, number>()
let nextTextMeasurerId = 1

export function invalidateChatTurnLayoutCaches(): void {
  browserMeasurer = undefined
  cachedWordSegmenter = undefined
  cachedGraphemeSegmenter = undefined
  cachedFontFamilies.clear()
  turnLayoutPlanCache = new WeakMap()
  structuralTurnLayoutPlanCache.clear()
  userHeights = new WeakMap()
  textMeasurerIds = new WeakMap()
  nextTextMeasurerId = 1
}

export function getBrowserChatTextMeasurer(): ChatTextMeasurer {
  if (browserMeasurer !== undefined) return browserMeasurer ?? fallbackMeasurer
  if (typeof document === 'undefined') {
    browserMeasurer = null
    return fallbackMeasurer
  }
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d')
  if (!context) {
    browserMeasurer = null
    return fallbackMeasurer
  }
  const cache = new Map<string, number>()
  browserMeasurer = {
    measure(text, font) {
      const key = `${font}\n${text}`
      const cached = cache.get(key)
      if (cached !== undefined) return cached
      context.font = font
      const width = context.measureText(text).width
      if (cache.size >= 20_000) cache.clear()
      cache.set(key, width)
      return width
    },
  }
  return browserMeasurer
}

function cssFontFamily(variable: string, fallback: string): string {
  const cached = cachedFontFamilies.get(variable)
  if (cached) return cached
  if (typeof document === 'undefined' || typeof getComputedStyle === 'undefined') return fallback
  const value = getComputedStyle(document.documentElement).getPropertyValue(variable).trim()
  if (value) {
    cachedFontFamilies.set(variable, value)
    return value
  }
  const bodyFont = document.body ? getComputedStyle(document.body).fontFamily.trim() : ''
  const resolved = bodyFont || fallback
  cachedFontFamilies.set(variable, resolved)
  return resolved
}

function visibleInlineText(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1')
    .replace(/<[^>]+>/gu, '')
    .replace(/(`+)(.*?)\1/gu, '$2')
    .replace(/(\*\*|__|~~)(.*?)\1/gu, '$2')
    .replace(/(^|[^\\])[*_](.*?)[*_]/gu, '$1$2')
    .replace(/\\([\\`*{}\[\]()#+\-.!_>])/gu, '$1')
}

type InlineRun = { text: string; code: boolean; bold?: boolean }

/**
 * Split inline Markdown into measurable runs. Inline code renders in the mono
 * font at 0.9em with px-1 padding and bold text in weight 600; measuring the
 * visible text in the plain sans font under-counts wrapped lines for the
 * code-dense list items and paragraphs agents write (measured on the dev
 * instance: 5 of 60 elements lost a line with plain text, 1 with runs).
 */
function inlineRuns(text: string): InlineRun[] {
  // Code spans are literal and split the text into prose slices. Each slice
  // loses link, image and HTML syntax (which render as their labels). Bold
  // markers are paired across slices so `**prose `code` prose**` stays
  // semibold on both sides, while an unmatched `**` or an intraword `__`
  // (as in `__init__`) renders literally and is measured as text.
  type Piece = { kind: 'code'; text: string } | { kind: 'prose'; text: string }
  const pieces: Piece[] = []
  const stripProse = (prose: string) => prose
    .replace(/!\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1')
    .replace(/<[^>]+>/gu, '')
  const code = /(`+)(.*?)\1/gu
  let cursor = 0
  for (let match = code.exec(text); match; match = code.exec(text)) {
    if (match.index > cursor) pieces.push({ kind: 'prose', text: stripProse(text.slice(cursor, match.index)) })
    pieces.push({ kind: 'code', text: match[2] ?? '' })
    cursor = match.index + match[0].length
  }
  if (cursor < text.length) pieces.push({ kind: 'prose', text: stripProse(text.slice(cursor)) })

  // Pair markers of the same kind in document order; only pairs toggle.
  const markers = /\*\*|__/gu
  const paired = new Set<string>()
  const open: Record<string, string | null> = { '**': null, '__': null }
  pieces.forEach((piece, pieceIndex) => {
    if (piece.kind !== 'prose') return
    for (let match = markers.exec(piece.text); match; match = markers.exec(piece.text)) {
      const marker = match[0]
      if (marker === '__') {
        const before = piece.text[match.index - 1] ?? ' '
        const after = piece.text[match.index + 2] ?? ' '
        if (/\w/u.test(before) && /\w/u.test(after)) continue
      }
      const key = `${pieceIndex}:${match.index}`
      const opened = open[marker]
      if (opened) {
        paired.add(opened)
        paired.add(key)
        open[marker] = null
      } else {
        open[marker] = key
      }
    }
  })

  const runs: InlineRun[] = []
  let bold = false
  const push = (slice: string) => {
    const plain = visibleInlineText(slice)
    if (plain) runs.push(bold ? { text: plain, code: false, bold: true } : { text: plain, code: false })
  }
  pieces.forEach((piece, pieceIndex) => {
    if (piece.kind === 'code') {
      runs.push({ text: piece.text, code: true })
      return
    }
    let from = 0
    for (let match = markers.exec(piece.text); match; match = markers.exec(piece.text)) {
      if (!paired.has(`${pieceIndex}:${match.index}`)) continue
      push(piece.text.slice(from, match.index))
      bold = !bold
      from = match.index + match[0].length
    }
    push(piece.text.slice(from))
  })
  return runs.length > 0 ? runs : [{ text: visibleInlineText(text), code: false }]
}

function leadingInlineCodeRuns(text: string): InlineRun[] | null {
  const trimmed = text.trim()
  if (!/^`/u.test(trimmed)) return null
  const runs = inlineRuns(trimmed)
  return runs[0]?.code ? runs : null
}

function visibleUserText(input: ChatUserMessageLayoutInput): string {
  if (!input.contentAsHTML) return input.text
  return input.text
    .replace(/<br\s*\/?>/giu, '\n')
    .replace(/<\/(?:p|div|li|blockquote|h[1-6])>/giu, '\n')
    .replace(/<[^>]+>/gu, '')
    .replace(/&nbsp;/giu, ' ')
    .replace(/&amp;/giu, '&')
    .replace(/&lt;/giu, '<')
    .replace(/&gt;/giu, '>')
    .replace(/&quot;/giu, '"')
    .replace(/&#39;/giu, "'")
}

/** Width of the centered transcript row rendered by the inline chat surface. */
export function resolveInlineChatTranscriptRowWidth(viewportWidth: number): number {
  const availableWidth = Math.max(0, viewportWidth - CHAT_INLINE_TRANSCRIPT_HORIZONTAL_PADDING_PX)
  return Math.min(CHAT_INLINE_TRANSCRIPT_MAX_WIDTH_PX, availableWidth)
}

function userAttachmentCount(input: ChatUserMessageLayoutInput): number {
  const messageAttachments = input.attachments ?? input.imageAttachments ?? []
  return messageAttachments.length
    + (input.quoteAttachments?.length ?? 0)
    + (input.pageReferences?.length ?? 0)
}

function userTextWidth(viewportWidth: number): number {
  const rowWidth = resolveInlineChatTranscriptRowWidth(viewportWidth)
  const bubbleWidth = Math.min(
    CHAT_INLINE_USER_BUBBLE_MAX_WIDTH_PX,
    Math.max(1, rowWidth - 10),
  )
  return Math.max(1, bubbleWidth - CHAT_INLINE_USER_BUBBLE_HORIZONTAL_PADDING_PX)
}

/**
 * Deterministic height of the inline read-only user bubble, including the
 * always-present timestamp/copy/edit action row. This mirrors UserMessage's
 * concrete Tailwind geometry without mounting TipTap just to measure it.
 */
export function layoutChatUserMessageHeight(
  input: ChatUserMessageLayoutInput,
  viewportWidth: number,
  options: BuildChatUserMessageLayoutOptions = {},
): number {
  const textWidth = userTextWidth(viewportWidth)
  const measurer = options.measurer ?? getBrowserChatTextMeasurer()
  const fontFamily = options.fontFamily ?? cssFontFamily('--radius-font-sans', 'Arial, sans-serif')
  const text = visibleUserText(input).trim() || ' '
  const lineCount = wrappedLineCount(text, textWidth, `400 15px ${fontFamily}`, measurer)
  const visibleLineCount = Math.min(CHAT_INLINE_USER_COLLAPSED_LINE_COUNT, lineCount)
  const editorHeight = CHAT_INLINE_USER_TEXT_TOP_INSET_PX
    + visibleLineCount * CHAT_INLINE_USER_TEXT_LINE_HEIGHT_PX
  const showMoreHeight = lineCount > CHAT_INLINE_USER_COLLAPSED_LINE_COUNT ? 28 : 0
  const attachmentCount = userAttachmentCount(input)
  const attachmentHeight = attachmentCount === 0
    ? 0
    : attachmentCount === 1
      ? CHAT_INLINE_SINGLE_ATTACHMENT_HEIGHT_PX
      : CHAT_INLINE_ATTACHMENT_STACK_HEIGHT_PX
  const outerPadding = options.intraTurn
    ? CHAT_INLINE_USER_STEERING_PADDING_PX
    : CHAT_INLINE_USER_TOP_LEVEL_PADDING_PX

  return Math.ceil(
    outerPadding
    + attachmentHeight
    + CHAT_INLINE_USER_BUBBLE_VERTICAL_PADDING_PX
    + editorHeight
    + showMoreHeight
    + CHAT_INLINE_USER_ACTIONS_HEIGHT_PX,
  )
}

export function getCachedChatUserMessageHeight(
  input: ChatUserMessageLayoutInput,
  viewportWidth: number,
  options: BuildChatUserMessageLayoutOptions = {},
): number {
  const measurer = options.measurer ?? getBrowserChatTextMeasurer()
  const fontFamily = options.fontFamily ?? cssFontFamily('--radius-font-sans', 'Arial, sans-serif')
  const width = userTextWidth(viewportWidth)
  const attachments = userAttachmentCount(input)
  const intraTurn = options.intraTurn === true
  const html = input.contentAsHTML === true
  const previous = userHeights.get(input)
  if (previous && previous.width === width && previous.text === input.text && previous.html === html
    && previous.attachments === attachments && previous.intraTurn === intraTurn
    && previous.fontFamily === fontFamily && previous.measurer === measurer) {
    return previous.height
  }
  const height = layoutChatUserMessageHeight(input, viewportWidth, { intraTurn, measurer, fontFamily })
  userHeights.set(input, { width, text: input.text, html, attachments, intraTurn, measurer, fontFamily, height })
  return height
}

// Closing-fence matchers for the two opening markers splitMarkdownBlocks accepts.
const CODE_FENCE_CLOSE: Record<string, RegExp> = { '```': /^\s*```/, '~~~': /^\s*~~~/ }

function splitMarkdownBlocks(markdown: string): MarkdownBlock[] {
  const lines = normalizeCodeFences(markdown).split('\n')
  const blocks: MarkdownBlock[] = []
  let index = 0
  while (index < lines.length) {
    const line = lines[index] ?? ''
    if (!line.trim()) {
      index += 1
      continue
    }

    const fence = line.match(/^\s*(```|~~~)(.*)$/u)
    if (fence) {
      const marker = fence[1]
      const language = fence[2]?.trim().split(/\s+/u)[0] ?? ''
      const code: string[] = []
      index += 1
      while (index < lines.length && !CODE_FENCE_CLOSE[marker].test(lines[index] ?? '')) {
        code.push(lines[index] ?? '')
        index += 1
      }
      if (index < lines.length) index += 1
      blocks.push({ kind: 'code', text: code.join('\n'), language })
      continue
    }

    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/u.test(line)) {
      blocks.push({ kind: 'rule' })
      index += 1
      continue
    }

    const heading = line.match(/^\s{0,3}(#{1,6})\s+(.*)$/u)
    if (heading) {
      blocks.push({
        kind: 'text',
        text: visibleInlineText(heading[2] ?? ''),
        style: `heading-${heading[1].length}` as Extract<MarkdownBlock, { kind: 'text' }>['style'],
      })
      index += 1
      continue
    }

    if (/^\s*>/u.test(line)) {
      const quote: string[] = []
      while (index < lines.length && /^\s*>/u.test(lines[index] ?? '')) {
        quote.push((lines[index] ?? '').replace(/^\s*>\s?/u, ''))
        index += 1
      }
      blocks.push({ kind: 'text', text: visibleInlineText(quote.join(' ')), style: 'blockquote' })
      continue
    }

    if (/^\s*(?:[-+*]|\d+[.)])\s+/u.test(line)) {
      // Nested items indent by two or four spaces depending on the marker
      // width, so rank the distinct indents seen in this list instead of
      // assuming a fixed step. The renderer indents each level by ml-6.
      const rawItems: Array<{ text: string; indent: number }> = []
      while (index < lines.length && /^\s*(?:[-+*]|\d+[.)])\s+/u.test(lines[index] ?? '')) {
        const raw = lines[index] ?? ''
        const indent = (raw.match(/^[ \t]*/u)?.[0] ?? '').replace(/\t/gu, '    ').length
        rawItems.push({ text: raw.replace(/^\s*(?:[-+*]|\d+[.)])\s+/u, ''), indent })
        index += 1
      }
      // Children of "1." and "10." items sit one column apart, so track the
      // open levels as a stack with a one-space tolerance instead of ranking
      // every distinct indent as its own level.
      const open: number[] = []
      const items = rawItems.map((item) => {
        while (open.length > 0 && item.indent < (open[open.length - 1] ?? 0) - 1) open.pop()
        if (open.length === 0 || item.indent > (open[open.length - 1] ?? 0) + 1) open.push(item.indent)
        return { text: item.text, depth: Math.min(open.length - 1, 3) }
      })
      blocks.push({ kind: 'list', items })
      continue
    }

    if (/^\s*\|.*\|\s*$/u.test(line)) {
      const rows: string[][] = []
      while (index < lines.length && /^\s*\|.*\|\s*$/u.test(lines[index] ?? '')) {
        // Keep the raw cell Markdown so inline code and bold are measured as runs.
        const cells = (lines[index] ?? '').trim().slice(1, -1).split('|').map((cell) => cell.trim())
        if (!cells.every((cell) => /^:?-{3,}:?$/u.test(cell))) rows.push(cells)
        index += 1
      }
      blocks.push({ kind: 'table', rows })
      continue
    }

    if (/!\[[^\]]*\]\([^)]*\)/u.test(line.trim()) && line.trim().replace(/!\[[^\]]*\]\([^)]*\)/gu, '').trim() === '') {
      blocks.push({ kind: 'image' })
      index += 1
      continue
    }

    const paragraph: string[] = [line.trim()]
    index += 1
    while (index < lines.length) {
      const next = lines[index] ?? ''
      if (!next.trim()
        || /^\s*(```|~~~)/u.test(next)
        || /^\s{0,3}#{1,6}\s+/u.test(next)
        || /^\s*(?:[-+*]|\d+[.)])\s+/u.test(next)
        || /^\s*>/u.test(next)
        || /^\s*\|.*\|\s*$/u.test(next)) break
      paragraph.push(next.trim())
      index += 1
    }
    const paragraphText = paragraph.join(' ')
    const inlineFlowRuns = leadingInlineCodeRuns(paragraphText)
    // Keep the raw inline Markdown: the height pass splits it into sans, bold
    // and mono runs, so stripping the markers here would hide inline code.
    blocks.push(inlineFlowRuns
      ? { kind: 'inline-flow', runs: inlineFlowRuns }
      : { kind: 'text', text: paragraphText, style: 'paragraph' })
  }
  return blocks.reduce<MarkdownBlock[]>((merged, block) => {
    const previous = merged[merged.length - 1]
    if (block.kind === 'inline-flow' && previous?.kind === 'inline-flow') {
      previous.runs.push({ text: ' ', code: false }, ...block.runs)
    } else {
      merged.push(block)
    }
    return merged
  }, [])
}

function splitWrapUnits(text: string): string[] {
  if (!text) return []
  // For plain alphanumeric words and spaces these are the same wrap units
  // as the word segmenter. Keep Unicode and punctuation on its full path.
  if (!/[^a-zA-Z0-9 ]/.test(text)) return text.match(/[a-zA-Z0-9]+| +/g) ?? []
  if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
    cachedWordSegmenter ??= new Intl.Segmenter(undefined, { granularity: 'word' })
    return Array.from(cachedWordSegmenter.segment(text), (part) => part.segment)
  }
  return text.split(/(\s+)/u).filter(Boolean)
}

function splitGraphemes(text: string): string[] {
  if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
    cachedGraphemeSegmenter ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    return Array.from(cachedGraphemeSegmenter.segment(text), (part) => part.segment)
  }
  return Array.from(text)
}

function wrappedLineCount(
  text: string,
  width: number,
  font: string,
  measurer: ChatTextMeasurer,
): number {
  const maxWidth = Math.max(1, width)
  let lines = 1
  let lineWidth = 0
  for (const hardLine of text.split('\n')) {
    if (lineWidth > 0) {
      lines += 1
      lineWidth = 0
    }
    for (const unit of splitWrapUnits(hardLine)) {
      const isWhitespace = /^\s+$/u.test(unit)
      if (isWhitespace && lineWidth === 0) continue
      const unitWidth = measurer.measure(unit, font)
      if (lineWidth > 0 && lineWidth + unitWidth > maxWidth) {
        lines += 1
        lineWidth = 0
        if (isWhitespace) continue
      }
      if (unitWidth <= maxWidth) {
        lineWidth += unitWidth
        continue
      }
      for (const grapheme of splitGraphemes(unit)) {
        const graphemeWidth = measurer.measure(grapheme, font)
        if (lineWidth > 0 && lineWidth + graphemeWidth > maxWidth) {
          lines += 1
          lineWidth = 0
        }
        lineWidth += graphemeWidth
      }
    }
  }
  return Math.max(1, lines)
}

function wrappedInlineFlowLineCount(
  runs: readonly InlineRun[],
  width: number,
  fontFamily: string,
  monoFontFamily: string,
  measurer: ChatTextMeasurer,
  fontSize = ASSISTANT_FONT_SIZE_PX,
  fontWeight = 400,
): number {
  const maxWidth = Math.max(1, width)
  let lines = 1
  let lineWidth = 0
  for (const run of runs) {
    const font = run.code
      ? `400 ${fontSize * 0.9}px ${monoFontFamily}`
      : `${run.bold ? Math.max(fontWeight, 600) : fontWeight} ${fontSize}px ${fontFamily}`
    // Inline code has px-1 on both sides. Model those in the same inline flow
    // instead of turning the fragment into a separate paragraph.
    if (run.code) lineWidth += 8
    for (const unit of splitWrapUnits(run.text)) {
      const isWhitespace = /^\s+$/u.test(unit)
      if (isWhitespace && lineWidth === 0) continue
      const unitWidth = measurer.measure(unit, font)
      if (lineWidth > 0 && lineWidth + unitWidth > maxWidth) {
        lines += 1
        lineWidth = 0
        if (isWhitespace) continue
      }
      if (unitWidth <= maxWidth) {
        lineWidth += unitWidth
        continue
      }
      for (const grapheme of splitGraphemes(unit)) {
        const graphemeWidth = measurer.measure(grapheme, font)
        if (lineWidth > 0 && lineWidth + graphemeWidth > maxWidth) {
          lines += 1
          lineWidth = 0
        }
        lineWidth += graphemeWidth
      }
    }
  }
  return Math.max(1, lines)
}

function textBlockMetrics(style: Extract<MarkdownBlock, { kind: 'text' }>['style']): {
  fontSize: number
  fontWeight: number
  lineHeight: number
  marginBefore: number
  marginAfter: number
  inset: number
} {
  switch (style) {
    case 'heading-1': return { fontSize: 18, fontWeight: 600, lineHeight: 28, marginBefore: 16, marginAfter: 8, inset: 0 }
    case 'heading-2': return { fontSize: 16, fontWeight: 600, lineHeight: 24, marginBefore: 16, marginAfter: 8, inset: 0 }
    case 'heading-3': return { fontSize: 14, fontWeight: 600, lineHeight: 20, marginBefore: 12, marginAfter: 8, inset: 0 }
    case 'heading-4': return { fontSize: 12, fontWeight: 600, lineHeight: 16, marginBefore: 12, marginAfter: 4, inset: 0 }
    case 'heading-5':
    case 'heading-6': return { fontSize: 11, fontWeight: 600, lineHeight: 18, marginBefore: 8, marginAfter: 4, inset: 0 }
    case 'blockquote': return { fontSize: 14, fontWeight: 400, lineHeight: ASSISTANT_LINE_HEIGHT_PX, marginBefore: 8, marginAfter: 8, inset: 16 }
    default: return { fontSize: 14, fontWeight: 400, lineHeight: ASSISTANT_LINE_HEIGHT_PX, marginBefore: 10, marginAfter: 0, inset: 0 }
  }
}

export function layoutChatMarkdownHeight(
  markdown: string,
  width: number,
  options: Pick<BuildChatTurnLayoutPlanOptions, 'measurer' | 'fontFamily' | 'monoFontFamily'> = {},
): number {
  if (!markdown.trim()) return 0
  const measurer = options.measurer ?? getBrowserChatTextMeasurer()
  const fontFamily = options.fontFamily ?? cssFontFamily('--radius-font-sans', 'Arial, sans-serif')
  const monoFontFamily = options.monoFontFamily ?? cssFontFamily('--radius-font-mono', 'Menlo, monospace')
  const blocks = splitMarkdownBlocks(markdown)
  let height = 0
  let previousMarginAfter = 0
  blocks.forEach((block, blockIndex) => {
    let contentHeight = 0
    let marginBefore = 0
    let marginAfter = 0
    const inlineLines = (text: string, lineWidth: number, fontSize = ASSISTANT_FONT_SIZE_PX, fontWeight = 400) => (
      wrappedInlineFlowLineCount(inlineRuns(text), lineWidth, fontFamily, monoFontFamily, measurer, fontSize, fontWeight)
    )
    if (block.kind === 'text') {
      const metrics = textBlockMetrics(block.style)
      marginBefore = block.style === 'paragraph' && blockIndex === 0 ? 0 : metrics.marginBefore
      marginAfter = metrics.marginAfter
      contentHeight = inlineLines(block.text, width - metrics.inset, metrics.fontSize, metrics.fontWeight)
        * metrics.lineHeight
    } else if (block.kind === 'inline-flow') {
      contentHeight = wrappedInlineFlowLineCount(
        block.runs,
        width,
        fontFamily,
        monoFontFamily,
        measurer,
      ) * ASSISTANT_LINE_HEIGHT_PX
    } else if (block.kind === 'list') {
      // ul/ol: my-1 ml-6 space-y-0.5; a nested list sits inside its parent
      // item and brings its own my-1, so entering a level adds the inner
      // list's top margin and leaving it adds the bottom margin.
      marginBefore = 4
      marginAfter = 4
      let previousDepth = 0
      block.items.forEach((item, itemIndex) => {
        if (itemIndex > 0) {
          if (item.depth > previousDepth) contentHeight += 4
          else contentHeight += 2 + (previousDepth - item.depth) * 4
        }
        contentHeight += inlineLines(item.text, width - 24 * (item.depth + 1)) * ASSISTANT_LINE_HEIGHT_PX
        previousDepth = item.depth
      })
      contentHeight += previousDepth * 4
    } else if (block.kind === 'table') {
      // Rendered as border-separate cells with px-4 py-2 and 0.5px borders
      // inside a my-4 wrapper with its own 0.5px border. Column widths follow
      // CSS auto layout: columns size to their content when it fits and share
      // the width in proportion to their widest content when it does not,
      // so an equal split would wrap the wide column far more than the page.
      marginBefore = 16
      marginAfter = 16
      const columnCount = Math.max(1, ...block.rows.map((row) => row.length))
      const cellFont = `400 ${ASSISTANT_FONT_SIZE_PX}px ${fontFamily}`
      const columnCells = Array.from({ length: columnCount }, (_, columnIndex) => (
        block.rows.map((row) => visibleInlineText(row[columnIndex] ?? ''))
      ))
      // Auto layout gives every column at least its longest unbreakable word
      // (min-content) and shares the remaining width in proportion to how much
      // more each column could use (max-content minus min-content).
      const maxContentWidths = columnCells.map((cells) => (
        32 + Math.max(0, ...cells.map((cell) => measurer.measure(cell, cellFont)))
      ))
      const minContentWidths = columnCells.map((cells) => (
        32 + Math.max(0, ...cells.flatMap((cell) => splitWrapUnits(cell)
          .filter((unit) => !/^\s+$/u.test(unit))
          .map((unit) => measurer.measure(unit, cellFont))))
      ))
      const totalMaxContent = maxContentWidths.reduce((total, columnWidth) => total + columnWidth, 0)
      const totalMinContent = minContentWidths.reduce((total, columnWidth) => total + columnWidth, 0)
      const stretch = maxContentWidths.map((columnWidth, columnIndex) => columnWidth - (minContentWidths[columnIndex] ?? 0))
      const totalStretch = stretch.reduce((total, extra) => total + extra, 0)
      // When even the longest words do not fit, the table keeps min-content
      // widths and scrolls horizontally inside its overflow-x-auto wrapper.
      const columnWidths = totalMaxContent <= width
        ? maxContentWidths
        : totalMinContent >= width || totalStretch <= 0
          ? minContentWidths
          : minContentWidths.map((columnWidth, columnIndex) => (
            columnWidth + (width - totalMinContent) * (stretch[columnIndex] ?? 0) / totalStretch
          ))
      for (const row of block.rows) {
        const rowLines = Math.max(1, ...row.map((cell, columnIndex) => inlineLines(
          cell,
          Math.max(1, (columnWidths[columnIndex] ?? columnWidths[0] ?? width) - 32),
        )))
        contentHeight += rowLines * ASSISTANT_LINE_HEIGHT_PX + 17
      }
      contentHeight += 2
    } else if (block.kind === 'code') {
      marginBefore = 8
      marginAfter = 8
      const codeLines = Math.max(1, block.text.split('\n').length)
      const shellLike = /^(?:bash|sh|shell|zsh|terminal|console)$/iu.test(block.language)
      const lineCount = shellLike
        ? block.text.split('\n').reduce((count, line) => count + wrappedLineCount(
            line,
            width - 24,
            `400 ${MONO_FONT_SIZE_PX}px ${monoFontFamily}`,
            measurer,
          ), 0)
        : codeLines
      contentHeight = 60 + Math.min(MAX_CODE_BODY_HEIGHT_PX, lineCount * MONO_LINE_HEIGHT_PX)
    } else if (block.kind === 'image') {
      // Assistant images use a width-bounded, deterministic 16:9 reservation.
      marginBefore = 8
      marginAfter = 8
      contentHeight = Math.min(360, width * 9 / 16)
    } else {
      // The assistant renderer gives horizontal rules my-4 and a one-pixel
      // border. Adjacent CSS block margins collapse to the larger edge.
      marginBefore = 16
      marginAfter = 16
      contentHeight = 1
    }

    height += (blockIndex === 0 ? marginBefore : Math.max(previousMarginAfter, marginBefore))
      + contentHeight
    previousMarginAfter = marginAfter
  })
  return Math.ceil(height + previousMarginAfter)
}

function layoutTurnSource(
  source: ChatTurnRenderSource,
  width: number,
  options: BuildChatTurnLayoutPlanOptions,
): ChatTurnLayoutPlan {
  const includeAgentRunActions = options.includeAgentRunActions !== false
  const rowWidth = resolveInlineChatTranscriptRowWidth(width)
  const contentWidth = Math.max(160, rowWidth - CHAT_INLINE_AGENT_HORIZONTAL_PADDING_PX)
  const blocks: ChatTurnLayoutBlockPlan[] = []
  for (const blockRef of source.orderedBlocks) {
    if (blockRef.kind === 'work') {
      const block = source.workBlocks[blockRef.blockIndex]
      if (!block) continue
      const workSegmentHeights = block.segments.map((segment): number => {
        if (segment.kind === 'work') return 56
        if (segment.kind === 'context-compaction') return 64
        if (segment.kind === 'compaction-tool') return 56
        // Reconnects are one truncated 20px line with 8px above it, including
        // the first row below the disclosure header/divider.
        if (segment.kind === 'reconnecting') return 28
        // Question answers only position the bubble. Ordinary steering also
        // has a 24px status line inside a pb-1 shell.
        if (!segment.status) return 0
        return 4 + wrappedLineCount(
          segment.status,
          contentWidth,
          `400 ${ASSISTANT_FONT_SIZE_PX}px ${options.fontFamily ?? cssFontFamily('--radius-font-sans', 'Arial, sans-serif')}`,
          options.measurer ?? getBrowserChatTextMeasurer(),
        ) * STATUS_LINE_HEIGHT_PX
      })
      const workBodyHeight = block.toolRowCount * 38 + block.expandedTextBlocks.reduce(
        (total, text) => total + 16 + layoutChatMarkdownHeight(text, contentWidth, options),
        0,
      )
      const pinnedHeight = workSegmentHeights.reduce((total, segmentHeight, index) => (
        block.segments[index]?.kind === 'work' ? total : total + segmentHeight
      ), 0)
      blocks.push({
        kind: 'work',
        blockIndex: blockRef.blockIndex,
        // 24px disclosure title + 8px disclosure padding + 8px transcript-shell
        // padding. These are shared with WorkedActivityDisclosure below.
        height: (block.itemCount > 0 ? 40 : 0) + pinnedHeight + (block.hasError ? 8 + workBodyHeight : 0),
        workBodyHeight,
        workSegmentHeights,
      })
      continue
    }

    let height = 56
    if (blockRef.kind === 'final-assistant') {
      height = 4 + layoutChatMarkdownHeight(source.finalAssistantBlocks[blockRef.blockIndex] ?? '', contentWidth, options)
    } else if (blockRef.kind === 'top-level-status') {
      const text = source.topLevelStatusBlocks[blockRef.blockIndex] ?? ''
      height = 28 + wrappedLineCount(
        text,
        contentWidth,
        `400 ${ASSISTANT_FONT_SIZE_PX}px ${options.fontFamily ?? cssFontFamily('--radius-font-sans', 'Arial, sans-serif')}`,
        options.measurer ?? getBrowserChatTextMeasurer(),
      ) * STATUS_LINE_HEIGHT_PX
    } else if (blockRef.kind === 'plan-document') {
      height = 80 + layoutChatMarkdownHeight(source.planDocumentBlocks[blockRef.blockIndex] ?? '', contentWidth - 16, options)
    } else if (blockRef.kind === 'context-compaction') {
      height = 64
    } else if (blockRef.kind === 'compaction-tool') {
      height = 56
    } else if (blockRef.kind === 'file-summary') {
      const fileCount = source.fileSummaryCounts[blockRef.blockIndex] ?? 0
      height = layoutChatFileSummaryHeight(fileCount)
    }
    blocks.push({ kind: blockRef.kind, blockIndex: 'blockIndex' in blockRef ? blockRef.blockIndex : undefined, height })
  }
  const height = blocks.reduce((total, block) => total + block.height, 0)
    + (includeAgentRunActions ? CHAT_AGENT_RUN_ACTIONS_HEIGHT_PX : 0)
  return {
    version: CHAT_TURN_LAYOUT_PLAN_VERSION,
    width: Math.round(rowWidth),
    includeAgentRunActions,
    height: Math.max(56, Math.ceil(height)),
    blocks,
  }
}

export function buildChatTurnLayoutPlanFromSource(
  source: ChatTurnRenderSource,
  width: number,
  options: BuildChatTurnLayoutPlanOptions = {},
): ChatTurnLayoutPlan {
  return layoutTurnSource(source, width, options)
}

export function buildChatTurnLayoutPlan(
  runs: readonly AgentRunEntry[],
  width: number,
  options: BuildChatTurnLayoutPlanOptions = {},
): ChatTurnLayoutPlan {
  return buildChatTurnLayoutPlanFromSource(buildChatTurnRenderSource(runs), width, options)
}

function hashChatTurnRenderSource(source: ChatTurnRenderSource): string {
  let first = 0x811c9dc5
  let second = 0x9e3779b9
  let length = 0
  const append = (value: string | number | boolean | undefined) => {
    const text = `${value ?? ''}\u0000`
    length += text.length
    for (let index = 0; index < text.length; index += 1) {
      const code = text.charCodeAt(index)
      first = Math.imul(first ^ code, 0x01000193)
      second = Math.imul(second + code, 0x5bd1e995) ^ (second >>> 13)
    }
  }
  for (const block of source.orderedBlocks) {
    append(block.kind)
    append('blockIndex' in block ? block.blockIndex : undefined)
  }
  for (const text of source.finalAssistantBlocks) append(text)
  for (const text of source.topLevelStatusBlocks) append(text)
  for (const text of source.planDocumentBlocks) append(text)
  for (const block of source.workBlocks) {
    append(block.itemCount)
    append(block.toolRowCount)
    append(block.hasError)
    append(block.durationMs)
    for (const text of block.expandedTextBlocks) append(text)
    for (const text of block.pinnedStatusBlocks) append(text)
    for (const segment of block.segments) {
      append(segment.kind)
      if ('status' in segment) append(segment.status)
      if (segment.kind === 'steering') append(segment.steerOrdinal)
    }
  }
  for (const count of source.fileSummaryCounts) append(count)
  append(source.contextCompactionCount)
  append(source.compactionToolCount)
  return `${length}:${first >>> 0}:${second >>> 0}`
}

function textMeasurerId(measurer: ChatTextMeasurer): number {
  const existing = textMeasurerIds.get(measurer)
  if (existing !== undefined) return existing
  const next = nextTextMeasurerId
  nextTextMeasurerId += 1
  textMeasurerIds.set(measurer, next)
  return next
}

function rememberStructuralLayoutPlan(key: string, plan: ChatTurnLayoutPlan): void {
  if (structuralTurnLayoutPlanCache.has(key)) structuralTurnLayoutPlanCache.delete(key)
  structuralTurnLayoutPlanCache.set(key, plan)
  if (structuralTurnLayoutPlanCache.size > STRUCTURAL_TURN_LAYOUT_PLAN_CACHE_MAX_ENTRIES) {
    const oldest = structuralTurnLayoutPlanCache.keys().next().value
    if (oldest !== undefined) structuralTurnLayoutPlanCache.delete(oldest)
  }
}

export function getCachedChatTurnLayoutPlan(
  runs: readonly AgentRunEntry[],
  width: number,
  options: BuildChatTurnLayoutPlanOptions = {},
): ChatTurnLayoutPlan {
  return getCachedLayoutPlan(runs.length === 1 ? runs[0] : runs, () => buildChatTurnRenderSource(runs), width, options)
}

export function getCachedChatTurnLayoutPlanFromSource(
  source: ChatTurnRenderSource,
  width: number,
  options: BuildChatTurnLayoutPlanOptions = {},
): ChatTurnLayoutPlan {
  return getCachedLayoutPlan(source, () => source, width, options)
}

function getCachedLayoutPlan(
  cacheOwner: object,
  getSource: () => ChatTurnRenderSource,
  width: number,
  options: BuildChatTurnLayoutPlanOptions,
): ChatTurnLayoutPlan {
  const roundedWidth = Math.max(1, Math.round(width))
  const measurer = options.measurer ?? getBrowserChatTextMeasurer()
  const fontFamily = options.fontFamily ?? cssFontFamily('--radius-font-sans', 'Arial, sans-serif')
  const monoFontFamily = options.monoFontFamily ?? cssFontFamily('--radius-font-mono', 'Menlo, monospace')
  const identityKey = `${roundedWidth}:${options.includeAgentRunActions === false ? 0 : 1}:${textMeasurerId(measurer)}:${fontFamily}:${monoFontFamily}`
  let plans = turnLayoutPlanCache.get(cacheOwner)
  if (!plans) {
    plans = new Map()
    turnLayoutPlanCache.set(cacheOwner, plans)
  }
  const cached = plans.get(identityKey)
  if (cached) return cached

  const source = getSource()
  const structuralKey = `${identityKey}:${hashChatTurnRenderSource(source)}`
  const structurallyCached = structuralTurnLayoutPlanCache.get(structuralKey)
  if (structurallyCached) {
    structuralTurnLayoutPlanCache.delete(structuralKey)
    structuralTurnLayoutPlanCache.set(structuralKey, structurallyCached)
    plans.set(identityKey, structurallyCached)
    return structurallyCached
  }

  const plan = layoutTurnSource(source, roundedWidth, {
    ...options,
    measurer,
    fontFamily,
    monoFontFamily,
  })
  plans.set(identityKey, plan)
  rememberStructuralLayoutPlan(structuralKey, plan)
  return plan
}
