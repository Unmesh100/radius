const FENCE_LINE = /^([ \t]*(?:>[ \t]*)*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?)(`{3,})([^\n]*)$/
// Indentation, then any `>` blockquote markers, then an optional list marker.
const FENCE_CONTAINER_PREFIX = /^[ \t]*(?:>[ \t]*)*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?$/

export function normalizeCodeFences(text: string): string {
  // Every rewrite below anchors on an existing fence; streaming deltas re-run
  // this over the whole message, so skip the six passes for fence-free text.
  if (!text || !text.includes('```')) return text

  let normalized = text.replace(/```\n(\d+:\d+:[^\n`]+)\n/g, (_match, ref) => {
    return '```' + encodeCodeReferenceSpaces(ref) + '\n'
  })

  normalized = normalized.replace(/```(\d+:\d+:[^\n`]+)/g, (_match, ref) => {
    return '```' + encodeCodeReferenceSpaces(ref)
  })

  // Split a fence glued to prose ("Here is code:```ts") onto its own line, but
  // leave fences that only follow indentation, blockquote markers or a list
  // marker: those already open or close a block nested in a list item or quote.
  normalized = normalized.replace(
    /([^\n`])(```(?:\d+:\d+:[^\n`]+|[a-zA-Z]*))/g,
    (match, before: string, fence: string, offset: number, source: string) => {
      const lineStart = source.lastIndexOf('\n', offset) + 1
      const linePrefix = source.slice(lineStart, offset) + before
      return FENCE_CONTAINER_PREFIX.test(linePrefix) ? match : before + '\n' + fence
    },
  )
  normalized = splitProseAfterClosingFences(normalized)
  normalized = normalized.replace(/(```)\n([-*#]|\d+\.)/g, '$1\n\n$2')
  return normalized
}

// Only text after a closing fence can be glued prose; what follows an opening
// fence is its info string or code ("```Python", "```\nHello world").
function splitProseAfterClosingFences(text: string): string {
  const lines = text.split('\n')
  const out: string[] = []
  let openLength = 0
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    const fence = FENCE_LINE.exec(line)
    if (!fence) {
      out.push(line)
      continue
    }
    const run = fence[2]
    if (openLength === 0) {
      openLength = run.length
      out.push(line)
      continue
    }
    if (run.length < openLength) {
      out.push(line)
      continue
    }
    openLength = 0
    const head = fence[1] + run
    const rest = fence[3]
    const next = index + 1 < lines.length ? lines[index + 1] : undefined
    if (/^[A-Z][a-zA-Z]*(\s|$)/.test(rest) && (next !== undefined || /^[A-Z][a-zA-Z]*\s/.test(rest))) {
      out.push(head, '', rest)
    } else if (/^[A-Z]/.test(rest)) {
      out.push(head, rest)
    } else if (rest === '' && next !== undefined && /^[A-Z][a-zA-Z]*\s/.test(next)) {
      out.push(head, '')
    } else {
      out.push(line)
    }
  }
  return out.join('\n')
}

function encodeCodeReferenceSpaces(infoString: string): string {
  const match = infoString.match(/^(\d+:\d+:)(.+)$/)
  if (!match) return infoString
  return match[1] + match[2].replace(/ /g, '%20')
}

