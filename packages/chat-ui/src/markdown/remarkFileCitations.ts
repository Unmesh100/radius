import { decodeString } from 'micromark-util-decode-string'

interface MarkdownNode {
  type: string
  value?: string
  url?: string
  children?: MarkdownNode[]
  position?: { start: { offset?: number }; end: { offset?: number } }
}

// Only the Codex file directive is recognized, not arbitrary UI directives.
// Parsing at the Markdown AST boundary keeps code examples and existing links
// inert and lets the normal host file-link component own navigation.
const DIRECTIVE = /(?<![:\\\w]):codex-file-citation\{((?:[a-z_]+="(?:[^"\\\r\n]|\\.)*"[ \t]*)+)\}/gu
const ATTRIBUTE = /([a-z_]+)=("(?:[^"\\\r\n]|\\.)*")[ \t]*/gy
const SKIP = new Set(['code', 'inlineCode', 'html', 'link', 'linkReference', 'image', 'imageReference'])

function fileLink(attributes: string): MarkdownNode | null {
  const values = new Map<string, string>()
  const parser = new RegExp(ATTRIBUTE)
  let offset = 0
  while (offset < attributes.length) {
    parser.lastIndex = offset
    const match = parser.exec(attributes)
    if (!match || values.has(match[1])) return null
    if (parser.lastIndex < attributes.length && !/[ \t]$/u.test(match[0])) return null
    try {
      values.set(match[1], JSON.parse(match[2]))
    } catch {
      return null
    }
    offset = parser.lastIndex
  }
  const path = values.get('path')
  // Accept absolute local paths only. Never turn a directive into an external
  // URL, protocol-relative link, traversal, or control-character-bearing href.
  if (!path?.startsWith('/') || path.startsWith('//') || path.endsWith('/')
    || /[\\\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(path)
    || path.split('/').some(part => part === '.' || part === '..')) return null
  try {
    return {
      type: 'link',
      // Encode each segment, including %, #, ?, and :, so the host resolver
      // does not interpret filename characters as routing/line parameters.
      url: path.split('/').map(encodeURIComponent).join('/'),
      children: [{ type: 'text', value: path.slice(path.lastIndexOf('/') + 1) }],
    }
  } catch {
    return null // Unpaired UTF-16 surrogates are not valid URI input.
  }
}

export function remarkFileCitations() {
  return (tree: MarkdownNode, file: { value?: unknown }) => {
    const source = typeof file.value === 'string' ? file.value : ''
    if (!source.includes(':codex-file-citation{')) return

    function visit(node: MarkdownNode): void {
      if (!node.children || SKIP.has(node.type)) return
      node.children = node.children.flatMap(child => {
        if (child.type !== 'text' || !child.value?.includes(':codex-file-citation{')) {
          visit(child)
          return [child]
        }
        const start = child.position?.start.offset, end = child.position?.end.offset
        if (start === undefined || end === undefined) return [child]
        const raw = source.slice(start, end)
        const result: MarkdownNode[] = []
        let cursor = 0
        let rawCursor = 0
        let decodedCursor = 0
        // Match original spelling, then map each match into the decoded text.
        // Decode intervening prose with Markdown's own decoder: an unrelated
        // &amp; or backslash escape must not invalidate the next citation.
        // Escaped/entity-created directives never match the original source.
        for (const match of raw.matchAll(new RegExp(DIRECTIVE))) {
          const before = decodeString(raw.slice(rawCursor, match.index))
          const index = decodedCursor + before.length
          const decodedMatch = decodeString(match[0])
          if (child.value.slice(decodedCursor, index) !== before
            || child.value.slice(index, index + decodedMatch.length) !== decodedMatch) break
          rawCursor = match.index + match[0].length
          decodedCursor = index + decodedMatch.length
          // Do not silently reinterpret escapes/entities inside a file path.
          if (decodedMatch !== match[0]) continue
          const link = fileLink(match[1])
          if (!link) continue
          if (index > cursor) result.push({ type: 'text', value: child.value.slice(cursor, index) })
          result.push(link)
          cursor = decodedCursor
        }
        if (cursor === 0) return [child]
        if (cursor < child.value.length) result.push({ type: 'text', value: child.value.slice(cursor) })
        return result
      })
    }
    visit(tree)
  }
}
