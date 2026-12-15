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
    /([^\n])(```(?:\d+:\d+:[^\n`]+|[a-zA-Z]*))/g,
    (match, before: string, fence: string, offset: number, source: string) => {
      const lineStart = source.lastIndexOf('\n', offset) + 1
      const linePrefix = source.slice(lineStart, offset) + before
      return FENCE_CONTAINER_PREFIX.test(linePrefix) ? match : before + '\n' + fence
    },
  )
  normalized = normalized.replace(/(\n```)([A-Z])/g, '$1\n$2')
  normalized = normalized.replace(/(```\n?)([A-Z][a-zA-Z]*\s)/g, '$1\n$2')
  normalized = normalized.replace(/(```)\n([-*#]|\d+\.)/g, '$1\n\n$2')
  return normalized
}

function encodeCodeReferenceSpaces(infoString: string): string {
  const match = infoString.match(/^(\d+:\d+:)(.+)$/)
  if (!match) return infoString
  return match[1] + match[2].replace(/ /g, '%20')
}

