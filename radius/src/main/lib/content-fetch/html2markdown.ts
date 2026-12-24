/**
 * Self-contained HTML → Markdown converter — port of Dia's
 * `Scraping.HTML2Markdown` (custom Swift implementation, NOT Turndown).
 *
 * v1 priorities (in order):
 *   1. Correctness on the seed fixtures (github-issue, notion-page,
 *      generic-blog, reddit-thread, etc.)
 *   2. Determinism (same HTML → same markdown, same hash)
 *   3. Token efficiency (strip script/style/noscript by default,
 *      collapse whitespace, drop empty container divs)
 *   4. Reference-style links when `linkStyle === 'reference'` to keep
 *      inline text scannable
 *
 * No external deps so it runs under `node:test` without a build step.
 * Phase 2 may bring in `cheerio`/`turndown` if the regex parser hits
 * a wall on a specific site; the public surface stays the same.
 */

import type { ConversionStrategy, LinkStyle } from '../../../shared/content-fetch/content-fetch-models.ts'

export interface HTML2MarkdownOptions {
  /** Returned URL transform applied to every link/image href. */
  urlTransform?: (url: string) => string
  linkStyle?: LinkStyle
  strategy?: ConversionStrategy
  /** Skip <noscript> contents (Dia default: true). */
  skipNoscript?: boolean
  /** Keep <input> / <textarea> as-is (form pages). */
  passthroughInputElements?: boolean
  /** When set, only the first matching selector's content is converted. */
  contentSelectors?: string[]
  /** When true, prepend the page <title>. */
  includeTitle?: boolean
}

export interface HTML2MarkdownReference {
  index: number
  url: string
  title?: string
}

export interface HTML2MarkdownOutput {
  content: string
  references: HTML2MarkdownReference[]
  metaTags: Record<string, string>
  debug: {
    inputBytes: number
    outputBytes: number
    droppedTags: number
    /** Selector that matched when `contentSelectors` was provided. */
    matchedSelector?: string
  }
}

const VOID_ELEMENTS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
])

/**
 * Minimum text-content length for a `contentSelectors` match to be
 * accepted as the extraction target. Mirrors Dia's
 * `minimumCharacterCount` safeguard. ~100 chars ≈ a short paragraph;
 * tight enough to skip single-button "Delete" matches but loose
 * enough to keep deliberately-narrow widgets (calculator results,
 * weather cards, knowledge cards, etc.) when those are what the
 * rule explicitly asked for.
 */
const SELECTOR_MIN_CONTENT_CHARS = 100

const BLOCK_DROP_TAGS = new Set([
  'script', 'style', 'noscript', 'svg', 'canvas', 'template',
  'iframe', 'object', 'video', 'audio',
])

// Close-tag finders for BLOCK_DROP_TAGS, compiled once. `g` only so the
// scan can start at lastIndex; the parser sets it before every exec.
const BLOCK_DROP_CLOSE_PATTERNS = new Map<string, RegExp>(
  [...BLOCK_DROP_TAGS].map((tag): [string, RegExp] => [tag, new RegExp(`</${tag}\\s*>`, 'gi')]),
)

const HEADING_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6'])

interface Node {
  type: 'element' | 'text'
  tag?: string
  text?: string
  attrs?: Record<string, string>
  children?: Node[]
  droppedTags?: number
}

const ENTITY_MAP: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  copy: '(c)',
  reg: '(r)',
  trade: '(tm)',
  hellip: '...',
  mdash: '--',
  ndash: '-',
  lsquo: "'",
  rsquo: "'",
  ldquo: '"',
  rdquo: '"',
}

function decodeEntities(input: string): string {
  return input.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (_, body: string) => {
    if (body.startsWith('#x') || body.startsWith('#X')) {
      const code = Number.parseInt(body.slice(2), 16)
      return Number.isFinite(code) ? String.fromCodePoint(code) : ''
    }
    if (body.startsWith('#')) {
      const code = Number.parseInt(body.slice(1), 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : ''
    }
    return ENTITY_MAP[body.toLowerCase()] ?? `&${body};`
  })
}

function parseAttrs(raw: string): Record<string, string> {
  const out: Record<string, string> = {}
  const attrRe = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)\s*(?:=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g
  let match: RegExpExecArray | null
  while ((match = attrRe.exec(raw)) !== null) {
    const name = match[1].toLowerCase()
    const value = match[3] ?? match[4] ?? match[5] ?? ''
    out[name] = decodeEntities(value)
  }
  return out
}

/**
 * Forgiving HTML tokenizer. Built for speed + small footprint, not
 * for spec compliance. Handles the cases we see in scraped tabs;
 * intentionally degrades to plain text on malformed input.
 */
function parseHTML(html: string): Node {
  const root: Node = { type: 'element', tag: '#root', children: [] }
  const stack: Node[] = [root]
  let i = 0
  const len = html.length
  let droppedTags = 0

  const top = (): Node => stack[stack.length - 1]
  const append = (node: Node): void => {
    const parent = top()
    parent.children = parent.children ?? []
    parent.children.push(node)
  }

  while (i < len) {
    const ltIdx = html.indexOf('<', i)
    if (ltIdx === -1) {
      const tail = html.slice(i)
      if (tail) append({ type: 'text', text: decodeEntities(tail) })
      break
    }
    if (ltIdx > i) {
      const text = html.slice(i, ltIdx)
      if (text) append({ type: 'text', text: decodeEntities(text) })
    }
    // Comment / doctype.
    if (html.startsWith('<!--', ltIdx)) {
      const end = html.indexOf('-->', ltIdx + 4)
      i = end === -1 ? len : end + 3
      continue
    }
    if (html.startsWith('<!', ltIdx) || html.startsWith('<?', ltIdx)) {
      const end = html.indexOf('>', ltIdx + 2)
      i = end === -1 ? len : end + 1
      continue
    }
    const isClose = html[ltIdx + 1] === '/'
    const tagStart = isClose ? ltIdx + 2 : ltIdx + 1
    const gtIdx = html.indexOf('>', tagStart)
    if (gtIdx === -1) break
    const rawTag = html.slice(tagStart, gtIdx)
    const trimmed = rawTag.replace(/\/$/, '').trim()
    const spaceIdx = trimmed.search(/\s/)
    const name = (spaceIdx === -1 ? trimmed : trimmed.slice(0, spaceIdx)).toLowerCase()
    const attrsRaw = spaceIdx === -1 ? '' : trimmed.slice(spaceIdx + 1)
    if (!name) {
      i = gtIdx + 1
      continue
    }
    if (isClose) {
      // Close most recent matching tag if present; otherwise drop.
      for (let j = stack.length - 1; j > 0; j -= 1) {
        if (stack[j].tag === name) {
          stack.length = j
          break
        }
      }
      i = gtIdx + 1
      continue
    }
    const closeRe = BLOCK_DROP_CLOSE_PATTERNS.get(name)
    if (closeRe) {
      // Skip until matching close tag.
      closeRe.lastIndex = gtIdx + 1
      const closeMatch = closeRe.exec(html)
      droppedTags += 1
      i = closeMatch === null ? len : closeMatch.index + closeMatch[0].length
      continue
    }
    const attrs = parseAttrs(attrsRaw)
    const node: Node = { type: 'element', tag: name, attrs, children: [] }
    append(node)
    const isVoid = VOID_ELEMENTS.has(name) || rawTag.endsWith('/')
    if (!isVoid) stack.push(node)
    i = gtIdx + 1
  }

  root.droppedTags = droppedTags
  return root
}

function findFirstByTag(node: Node, tag: string): Node | null {
  if (node.tag === tag) return node
  if (!node.children) return null
  for (const child of node.children) {
    if (child.type !== 'element') continue
    const found = findFirstByTag(child, tag)
    if (found) return found
  }
  return null
}

function findFirstBySelector(node: Node, selector: string): Node | null {
  // Tiny selector matcher: tag, .class, #id, [attr], [attr=value],
  // [attr^=value] (prefix), [attr$=value] (suffix), [attr*=value]
  // (substring), [attr~=value] (whitespace-token), or combinations.
  // CSS attribute operators are required by the production scraping
  // rules (e.g. google-serp's `[data-attrid^='kc:']`,
  // `[class*='gsrt']`); without them those selectors silently fail
  // to parse and the matcher only sees bare `[attr]` selectors.
  const parts = selector.split(/\s+/).filter(Boolean)
  if (parts.length === 0) return null
  const matchPart = (n: Node, part: string): boolean => {
    if (n.type !== 'element') return false
    if (part.startsWith('.')) return (n.attrs?.class ?? '').split(/\s+/).includes(part.slice(1))
    if (part.startsWith('#')) return n.attrs?.id === part.slice(1)
    if (part.startsWith('[')) {
      const m = /^\[([a-zA-Z-]+)(?:([*^$~]?)=["']?([^"'\]]+)["']?)?\]$/.exec(part)
      if (!m) return false
      const [, attr, op, value] = m
      const have = n.attrs?.[attr.toLowerCase()]
      if (value === undefined) return have !== undefined
      if (have === undefined) return false
      switch (op) {
        case '': return have === value
        case '^': return have.startsWith(value)
        case '$': return have.endsWith(value)
        case '*': return have.includes(value)
        case '~': return have.split(/\s+/).includes(value)
        default: return false
      }
    }
    if (part.startsWith('//*')) {
      // Crude XPath: //*[@role='main']
      const xm = /\[@([a-zA-Z-]+)='([^']+)'\]/.exec(part)
      if (!xm) return false
      return n.attrs?.[xm[1].toLowerCase()] === xm[2]
    }
    if (part.startsWith('//')) {
      return n.tag === part.slice(2).toLowerCase()
    }
    return n.tag === part.toLowerCase()
  }
  const last = parts[parts.length - 1]
  let candidate: Node | null = null
  const visit = (n: Node): void => {
    if (candidate) return
    if (matchPart(n, last)) {
      candidate = n
      return
    }
    if (!n.children) return
    for (const child of n.children) {
      if (child.type === 'element') visit(child)
      if (candidate) return
    }
  }
  visit(node)
  return candidate
}

function collectMetaTags(root: Node): Record<string, string> {
  const out: Record<string, string> = {}
  const visit = (n: Node): void => {
    if (n.type === 'element' && n.tag === 'meta' && n.attrs) {
      const name = n.attrs.name ?? n.attrs.property
      const content = n.attrs.content
      if (name && content) out[name.toLowerCase()] = content
    }
    if (n.children) for (const c of n.children) visit(c)
  }
  visit(root)
  return out
}

function pageTitle(root: Node): string | undefined {
  const head = findFirstByTag(root, 'head')
  const title = head ? findFirstByTag(head, 'title') : findFirstByTag(root, 'title')
  if (!title?.children) return undefined
  return collapseWhitespace(renderText(title)).trim() || undefined
}

function renderText(node: Node): string {
  if (node.type === 'text') return node.text ?? ''
  if (!node.children) return ''
  return node.children.map(renderText).join('')
}

function collapseWhitespace(s: string): string {
  // Collapse 3+ blank lines to a single blank line, and strip trailing
  // whitespace from each line. Do NOT collapse leading spaces — they carry
  // semantic weight for list / code-block indentation.
  return s
    .split('\n')
    .map((line) => line.replace(/[\t\f\v ]+$/u, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
}

interface RenderState {
  out: string[]
  refs: HTML2MarkdownReference[]
  linkStyle: LinkStyle
  urlTransform: (url: string) => string
  listStack: { kind: 'ul' | 'ol'; index: number }[]
  /** Open code-block fence depth so nested <pre><code> renders once. */
  codeDepth: number
  passthroughInputElements: boolean
  /** Per-node chunk most-recently appended so we can emit blank lines between blocks. */
  blockBoundary: boolean
}

function appendBlock(state: RenderState, text: string): void {
  if (!text.trim()) return
  if (state.out.length > 0) {
    const tail = state.out[state.out.length - 1]
    if (!tail.endsWith('\n')) state.out.push('\n')
    state.out.push('\n')
  }
  state.out.push(text.replace(/\s+$/u, ''))
  state.blockBoundary = true
}

function appendInline(state: RenderState, text: string): void {
  state.out.push(text)
  state.blockBoundary = false
}

function refIndex(state: RenderState, url: string, title?: string): number {
  const existing = state.refs.find((ref) => ref.url === url)
  if (existing) return existing.index
  const index = state.refs.length + 1
  state.refs.push({ index, url, title })
  return index
}

function inlineString(node: Node, state: RenderState): string {
  if (node.type === 'text') {
    return state.codeDepth > 0 ? node.text ?? '' : node.text?.replace(/\s+/g, ' ') ?? ''
  }
  if (!node.tag) return ''
  if (state.codeDepth > 0) {
    if (node.tag === 'br') return '\n'
    if (node.tag === 'wbr') return ''
    // Inside <pre>, preserve child text verbatim rather than emitting
    // emphasis/link markdown syntax into the code block.
    return renderInlineChildren(node, state)
  }
  switch (node.tag) {
    case 'br':
      return '  \n'
    case 'wbr':
      return ''
    case 'strong':
    case 'b':
      return `**${renderInlineChildren(node, state)}**`
    case 'em':
    case 'i':
      return `*${renderInlineChildren(node, state)}*`
    case 'code':
      if (state.codeDepth > 0) return renderInlineChildren(node, state)
      return `\`${renderInlineChildren(node, state)}\``
    case 'kbd':
    case 'samp':
    case 'var':
      return `\`${renderInlineChildren(node, state)}\``
    case 'del':
    case 's':
      return `~~${renderInlineChildren(node, state)}~~`
    case 'a': {
      const href = state.urlTransform(node.attrs?.href ?? '').trim()
      const text = renderInlineChildren(node, state).trim() || href
      if (!href) return text
      if (state.linkStyle === 'reference') {
        const idx = refIndex(state, href, node.attrs?.title)
        return `[${text}][${idx}]`
      }
      const title = node.attrs?.title
      const titleSuffix = title ? ` "${title.replace(/"/g, '\\"')}"` : ''
      return `[${text}](${href}${titleSuffix})`
    }
    case 'img': {
      const src = state.urlTransform(node.attrs?.src ?? '').trim()
      const alt = node.attrs?.alt ?? ''
      if (!src) return alt
      const title = node.attrs?.title
      const titleSuffix = title ? ` "${title.replace(/"/g, '\\"')}"` : ''
      return `![${alt}](${src}${titleSuffix})`
    }
    case 'span':
    case 'mark':
    case 'small':
    case 'sub':
    case 'sup':
    case 'time':
    case 'cite':
    case 'q':
    case 'ins':
    case 'u':
      return renderInlineChildren(node, state)
    default:
      return renderInlineChildren(node, state)
  }
}

function renderInlineChildren(node: Node, state: RenderState): string {
  if (!node.children) return ''
  return node.children.map((child) => inlineString(child, state)).join('')
}

function renderBlock(node: Node, state: RenderState): void {
  if (node.type === 'text') {
    const text = node.text ?? ''
    if (text.trim()) appendInline(state, text.replace(/\s+/g, ' '))
    return
  }
  if (!node.tag) return

  if (HEADING_TAGS.has(node.tag)) {
    const level = Number.parseInt(node.tag.slice(1), 10)
    const text = renderInlineChildren(node, state).trim()
    if (text) appendBlock(state, `${'#'.repeat(level)} ${text}`)
    return
  }

  switch (node.tag) {
    case 'p':
    case 'section':
    case 'article':
    case 'main':
    case 'header':
    case 'footer':
    case 'div': {
      const inner = node.children ?? []
      const inline = inner.every((c) => isInlineNode(c))
      if (inline) {
        const text = renderInlineChildren(node, state).trim()
        if (text) appendBlock(state, text)
      } else {
        renderChildrenAsBlocks(node, state)
      }
      return
    }
    case 'pre': {
      const langCode = pickCodeLanguage(node)
      state.codeDepth += 1
      const text = renderInlineChildren(node, state).replace(/\n+$/u, '')
      state.codeDepth -= 1
      appendBlock(state, '```' + langCode + '\n' + text + '\n```')
      return
    }
    case 'blockquote': {
      const buf = collectBlockText(node, state)
      const quoted = buf
        .split('\n')
        .map((line) => `> ${line}`.trimEnd())
        .join('\n')
      if (quoted.trim()) appendBlock(state, quoted)
      return
    }
    case 'hr':
      appendBlock(state, '---')
      return
    case 'ul':
    case 'ol': {
      state.listStack.push({ kind: node.tag, index: 0 })
      const lines: string[] = []
      const indent = '  '.repeat(state.listStack.length - 1)
      for (const child of node.children ?? []) {
        if (child.type !== 'element' || child.tag !== 'li') continue
        const itemState: RenderState = {
          ...state,
          out: [],
          blockBoundary: false,
        }
        renderChildrenAsBlocks(child, itemState)
        const text = itemState.out.join('').trim()
        if (text) {
          state.refs.push(...itemState.refs.slice(state.refs.length))
          const marker = node.tag === 'ol' ? `${++state.listStack[state.listStack.length - 1].index}.` : '-'
          const continuation = ' '.repeat(marker.length + 1)
          const [first, ...rest] = text.split('\n')
          lines.push(`${indent}${marker} ${first}`)
          for (const line of rest) {
            if (line === '') {
              lines.push('')
            } else if (/^\s/.test(line)) {
              // Already-indented sub-block content (e.g. nested list). The
              // outer indent has been applied by the inner pass; only add
              // the parent's depth-indent, not the marker continuation.
              lines.push(`${indent}${line}`)
            } else {
              lines.push(`${indent}${continuation}${line}`)
            }
          }
        }
      }
      state.listStack.pop()
      if (lines.length) appendBlock(state, lines.join('\n'))
      return
    }
    case 'table': {
      const rendered = renderTable(node, state)
      if (rendered) appendBlock(state, rendered)
      return
    }
    case 'figure':
    case 'figcaption':
      renderChildrenAsBlocks(node, state)
      return
    case 'input':
    case 'textarea':
    case 'select':
      if (state.passthroughInputElements) {
        const placeholder = node.attrs?.placeholder ?? node.attrs?.value ?? node.attrs?.name ?? ''
        if (placeholder) appendInline(state, `[${node.tag}: ${placeholder}]`)
      }
      return
    default: {
      // Treat as inline-fallback if children all inline; else recurse.
      const children = node.children ?? []
      const inline = children.every(isInlineNode)
      if (inline) {
        const text = inlineString(node, state).trim()
        if (text) appendInline(state, text)
      } else {
        renderChildrenAsBlocks(node, state)
      }
    }
  }
}

function renderChildrenAsBlocks(node: Node, state: RenderState): void {
  if (!node.children) return
  let inlineBuffer = ''
  for (const child of node.children) {
    if (isInlineNode(child)) {
      inlineBuffer += inlineString(child, state)
    } else {
      if (inlineBuffer.trim()) appendBlock(state, inlineBuffer.trim())
      inlineBuffer = ''
      renderBlock(child, state)
    }
  }
  if (inlineBuffer.trim()) appendBlock(state, inlineBuffer.trim())
}

function isInlineNode(node: Node): boolean {
  if (node.type === 'text') return true
  switch (node.tag) {
    case 'a': case 'b': case 'strong': case 'i': case 'em': case 'code':
    case 'span': case 'small': case 'sub': case 'sup': case 'mark': case 'br':
    case 'wbr': case 'time': case 'cite': case 'q': case 'kbd': case 'samp':
    case 'var': case 'ins': case 'del': case 's': case 'u': case 'img':
      return true
    default:
      return false
  }
}

function pickCodeLanguage(preNode: Node): string {
  const code = findFirstByTag(preNode, 'code')
  const cls = (code?.attrs?.class ?? preNode.attrs?.class ?? '').trim()
  const m = /(?:^|\s)(?:lang|language)-([\w-]+)/.exec(cls)
  return m ? m[1] : ''
}

function renderTable(node: Node, state: RenderState): string {
  const rows: string[][] = []
  let headerRow: string[] | null = null
  const visitRow = (rowNode: Node, isHeader: boolean): void => {
    const cells: string[] = []
    for (const child of rowNode.children ?? []) {
      if (child.type !== 'element') continue
      if (child.tag !== 'td' && child.tag !== 'th') continue
      const text = renderInlineChildren(child, state).replace(/\|/g, '\\|').trim()
      cells.push(text)
    }
    if (cells.length === 0) return
    if (isHeader && !headerRow) headerRow = cells
    else rows.push(cells)
  }
  const visit = (n: Node): void => {
    if (!n.children) return
    for (const child of n.children) {
      if (child.type !== 'element') continue
      if (child.tag === 'thead') {
        for (const tr of child.children ?? []) {
          if (tr.type === 'element' && tr.tag === 'tr') visitRow(tr, true)
        }
      } else if (child.tag === 'tbody' || child.tag === 'tfoot') {
        for (const tr of child.children ?? []) {
          if (tr.type === 'element' && tr.tag === 'tr') visitRow(tr, false)
        }
      } else if (child.tag === 'tr') {
        const isHeader = !headerRow && (child.children ?? []).some((c) => c.type === 'element' && c.tag === 'th')
        visitRow(child, isHeader)
      } else {
        visit(child)
      }
    }
  }
  visit(node)
  if (!headerRow && rows.length === 0) return ''
  const header = headerRow ?? rows.shift() ?? []
  if (header.length === 0) return ''
  const sep = header.map(() => '---')
  const lines = [
    `| ${header.join(' | ')} |`,
    `| ${sep.join(' | ')} |`,
    ...rows.map((r) => `| ${r.concat(Array(Math.max(0, header.length - r.length)).fill('')).join(' | ')} |`),
  ]
  return lines.join('\n')
}

function collectBlockText(node: Node, state: RenderState): string {
  const tmp: RenderState = { ...state, out: [], blockBoundary: false }
  renderChildrenAsBlocks(node, tmp)
  state.refs.push(...tmp.refs.slice(state.refs.length))
  return tmp.out.join('').trim()
}

const IDENTITY_URL = (url: string): string => url

export function html2markdown(
  html: string,
  options: HTML2MarkdownOptions = {},
): HTML2MarkdownOutput {
  const root = parseHTML(html)
  const droppedTags = root.droppedTags ?? 0

  let target: Node | null = null
  let matchedSelector: string | undefined
  if (options.contentSelectors?.length) {
    // Dia-aligned `mainContentFirst` strategy: iterate selectors in
    // declared order, accept the first match whose text content meets
    // SELECTOR_MIN_CONTENT_CHARS. This preserves rule authors' intent
    // (narrowly-targeted selectors at the top of the list still win
    // when they actually contain substantive content) while skipping
    // incidental matches on tiny chrome elements — e.g. the bug where
    // Google SERP's `[data-attrid]` matched a 7-char "Delete" widget
    // ahead of the real `[id='search']` results container.
    //
    // If NO selector meets the threshold (e.g. a widget-only page or
    // a misconfigured rule), fall back to the largest sub-threshold
    // match instead of returning empty.
    let fallbackBest: { node: Node; selector: string; textLen: number } | null = null
    for (const selector of options.contentSelectors) {
      const found = findFirstBySelector(root, selector)
      if (!found) continue
      const textLen = renderText(found).length
      if (textLen >= SELECTOR_MIN_CONTENT_CHARS) {
        target = found
        matchedSelector = selector
        break
      }
      if (!fallbackBest || textLen > fallbackBest.textLen) {
        fallbackBest = { node: found, selector, textLen }
      }
    }
    if (!target && fallbackBest) {
      target = fallbackBest.node
      matchedSelector = fallbackBest.selector
    }
  }
  if (!target) {
    target =
      findFirstByTag(root, 'main') ??
      findFirstByTag(root, 'article') ??
      findFirstByTag(root, 'body') ??
      root
  }

  const state: RenderState = {
    out: [],
    refs: [],
    linkStyle: options.linkStyle ?? 'inline',
    urlTransform: options.urlTransform ?? IDENTITY_URL,
    listStack: [],
    codeDepth: 0,
    passthroughInputElements: options.passthroughInputElements ?? false,
    blockBoundary: true,
  }

  if (options.includeTitle) {
    const t = pageTitle(root)
    if (t) appendBlock(state, `# ${t}`)
  }

  renderChildrenAsBlocks(target, state)

  if (state.linkStyle === 'reference' && state.refs.length > 0) {
    const refLines = state.refs.map((ref) => `[${ref.index}]: ${ref.url}${ref.title ? ` "${ref.title}"` : ''}`)
    appendBlock(state, refLines.join('\n'))
  }

  const content = collapseWhitespace(state.out.join('').trim()) + '\n'
  return {
    content: content === '\n' ? '' : content,
    references: state.refs,
    metaTags: collectMetaTags(root),
    debug: {
      inputBytes: html.length,
      outputBytes: content.length,
      droppedTags,
      matchedSelector,
    },
  }
}
