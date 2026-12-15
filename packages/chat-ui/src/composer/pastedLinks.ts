import type { Editor } from '@tiptap/react'

const PASTED_LINK_PATTERN = /\b(?:https?:\/\/|www\.)[^\s<>"']+/gi
const EXPLICIT_WEB_LINK_PREFIX_PATTERN = /^(?:https?:\/\/|www\.)/i
const TRAILING_LINK_PUNCTUATION_PATTERN = /[)\]}`,.;:!?]$/
const OPENING_BRACKET_BY_CLOSING: Record<string, string> = { ')': '(', ']': '[', '}': '{' }

/**
 * Only autolink typed tokens with an explicit web prefix so bare filenames
 * like `README.md`, `setup.py`, or `main.rs` are not turned into `http://` links.
 */
export function shouldAutoLinkComposerUrl(url: string): boolean {
  return EXPLICIT_WEB_LINK_PREFIX_PATTERN.test(url)
}

type PastedLinkRange = {
  from: number
  to: number
  href: string
}

export type PastedLinkContent = {
  text: string
  ranges: PastedLinkRange[]
}

type MarkdownLinkMatch = {
  from: number
  to: number
  label: string
  href: string
}

export type ComposerFileLink = {
  filePath: string
  line?: number
}

function normalizePastedLinkHref(value: string): string | null {
  const href = /^www\./i.test(value) ? `https://${value}` : value

  try {
    const parsed = new URL(href)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : null
  } catch {
    return null
  }
}

function decodeLinkPath(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function parseFilePathLineSuffix(value: string): ComposerFileLink | null {
  const lineColumnMatch = /^(.+):(\d+):(\d+)$/u.exec(value)
  const lineMatch = lineColumnMatch ? null : /^(.+):(\d+)$/u.exec(value)
  const filePath = decodeLinkPath(lineColumnMatch?.[1] ?? lineMatch?.[1] ?? value)
  if (!filePath.startsWith('/')) return null
  const lineText = lineColumnMatch?.[2] ?? lineMatch?.[2]
  const line = lineText ? Number.parseInt(lineText, 10) : undefined
  return {
    filePath,
    ...(line && line > 0 ? { line } : {}),
  }
}

export function composerFileLinkFromHref(value: string): ComposerFileLink | null {
  const href = value.trim()
  if (!href) return null

  const directPath = parseFilePathLineSuffix(href)
  if (directPath) return directPath

  try {
    const url = new URL(href)
    if (url.protocol === 'file:') {
      const fileLink = parseFilePathLineSuffix(url.pathname)
      if (!fileLink) return null
      const queryLine = Number.parseInt(url.searchParams.get('line') ?? '', 10)
      return {
        ...fileLink,
        ...(queryLine > 0 ? { line: queryLine } : {}),
      }
    }
    if (url.protocol === 'radius:' && url.hostname === 'files') {
      const fileLink = parseFilePathLineSuffix(url.searchParams.get('path') ?? '')
      if (!fileLink) return null
      const queryLine = Number.parseInt(url.searchParams.get('line') ?? '', 10)
      return {
        ...fileLink,
        ...(queryLine > 0 ? { line: queryLine } : {}),
      }
    }
  } catch {
    return null
  }

  return null
}

function escapeMarkdownLinkLabel(value: string): string {
  return value.replace(/[\\[\]]/g, '\\$&')
}

function escapeMarkdownLinkHref(value: string): string {
  return value.replace(/[\\()]/g, '\\$&')
}

export function getEditorTextWithMarkdownLinks(editor: Editor): string {
  return editor.getText({
    textSerializers: {
      text: ({ node }) => {
        const text = node.text ?? ''
        const linkMark = node.marks.find((mark) => mark.type.name === 'link')
        const href = typeof linkMark?.attrs.href === 'string' ? linkMark.attrs.href : ''
        if (!text || !href || normalizePastedLinkHref(text) === href) return text

        return `[${escapeMarkdownLinkLabel(text)}](${escapeMarkdownLinkHref(href)})`
      },
    },
  })
}

function countCharacter(value: string, character: string): number {
  let count = 0
  for (const current of value) {
    if (current === character) count += 1
  }
  return count
}

// Strips sentence punctuation and wrappers that trail a pasted URL, but keeps
// a closing bracket that balances one inside the URL, so `https://en.wikipedia.org/wiki/Rust_(programming_language)`
// stays intact while `(see https://radius.dev)` still drops the outer paren.
// A trailing backtick is always dropped: the opening one is never part of the
// match, so `` `https://radius.dev` `` links to https://radius.dev.
function trimPastedLinkText(value: string): string {
  let text = value
  const unmatchedClosingBrackets = new Map(
    Object.entries(OPENING_BRACKET_BY_CLOSING).map(([closing, opening]) => [
      closing,
      countCharacter(text, closing) - countCharacter(text, opening),
    ]),
  )
  while (TRAILING_LINK_PUNCTUATION_PATTERN.test(text)) {
    const last = text.at(-1) ?? ''
    const unmatched = unmatchedClosingBrackets.get(last)
    if (unmatched !== undefined) {
      if (unmatched <= 0) break
      unmatchedClosingBrackets.set(last, unmatched - 1)
    }
    text = text.slice(0, -1)
  }
  return text
}

function findPastedLinkRanges(text: string): PastedLinkRange[] {
  const ranges: PastedLinkRange[] = []

  for (const match of text.matchAll(PASTED_LINK_PATTERN)) {
    const rawValue = match[0] ?? ''
    const start = match.index ?? 0
    const linkText = trimPastedLinkText(rawValue)
    if (!linkText) continue

    const href = normalizePastedLinkHref(linkText)
    if (!href) continue

    ranges.push({
      from: start,
      to: start + linkText.length,
      href,
    })
  }

  return ranges
}

function findUnescapedCharacter(text: string, character: string, from: number): number {
  for (let index = from; index < text.length; index += 1) {
    if (text[index] !== character) continue

    let escapeCount = 0
    for (let cursor = index - 1; cursor >= 0 && text[cursor] === '\\'; cursor -= 1) {
      escapeCount += 1
    }
    if (escapeCount % 2 === 0) return index
  }
  return -1
}

function unescapeMarkdownLinkValue(value: string): string {
  return value.replace(/\\([\\[\]()<>])/g, '$1')
}

export function normalizeComposerLinkHref(value: string): string | null {
  const unescaped = unescapeMarkdownLinkValue(value.trim())
  const href = unescaped.startsWith('<') && unescaped.endsWith('>')
    ? unescaped.slice(1, -1).trim()
    : unescaped
  const hasControlCharacters = Array.from(href).some((character) => {
    const characterCode = character.charCodeAt(0)
    return characterCode <= 0x1f || characterCode === 0x7f
  })
  if (!href || hasControlCharacters) return null

  // Absolute local paths are the file-link form emitted by agent responses.
  // Keep them intact so the sent HTML and host file-link routing retain line
  // suffixes such as `/repo/src/index.ts:6192`.
  if (href.startsWith('/') && !href.startsWith('//')) return href

  const webHref = normalizePastedLinkHref(href)
  if (webHref) return webHref

  try {
    const parsed = new URL(href)
    return parsed.protocol === 'file:' || parsed.protocol === 'radius:' ? parsed.href : null
  } catch {
    return null
  }
}

function findMarkdownLinkAt(text: string, from: number): MarkdownLinkMatch | null {
  if (text[from] !== '[' || text[from - 1] === '!') return null

  const labelEnd = findUnescapedCharacter(text, ']', from + 1)
  if (labelEnd < 0 || text[labelEnd + 1] !== '(') return null

  let depth = 1
  let destinationEnd = -1
  for (let index = labelEnd + 2; index < text.length; index += 1) {
    const character = text[index]
    if (character === '\\') {
      index += 1
      continue
    }
    if (character === '(') {
      depth += 1
    } else if (character === ')') {
      depth -= 1
      if (depth === 0) {
        destinationEnd = index
        break
      }
    }
  }
  if (destinationEnd < 0) return null

  const label = unescapeMarkdownLinkValue(text.slice(from + 1, labelEnd))
  const href = normalizeComposerLinkHref(text.slice(labelEnd + 2, destinationEnd))
  if (!label || !href) return null

  return {
    from,
    to: destinationEnd + 1,
    label,
    href,
  }
}

/**
 * Converts pasted Markdown links into the visible label plus a TipTap link
 * mark. Raw web URLs keep their existing auto-link behavior.
 */
export function parsePastedLinkContent(text: string): PastedLinkContent {
  let parsedText = ''
  const ranges: PastedLinkRange[] = []
  let plainTextStart = 0

  const appendPlainText = (value: string) => {
    const offset = parsedText.length
    parsedText += value
    ranges.push(
      ...findPastedLinkRanges(value).map((range) => ({
        ...range,
        from: offset + range.from,
        to: offset + range.to,
      })),
    )
  }

  for (let index = 0; index < text.length; index += 1) {
    const markdownLink = findMarkdownLinkAt(text, index)
    if (!markdownLink) continue

    appendPlainText(text.slice(plainTextStart, markdownLink.from))
    const from = parsedText.length
    parsedText += markdownLink.label
    ranges.push({
      from,
      to: parsedText.length,
      href: markdownLink.href,
    })
    index = markdownLink.to - 1
    plainTextStart = markdownLink.to
  }

  appendPlainText(text.slice(plainTextStart))
  return { text: parsedText, ranges }
}
