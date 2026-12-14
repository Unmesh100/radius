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

  normalized = normalized.replace(/([^\n])(```(?:\d+:\d+:[^\n`]+|[a-zA-Z]*))/g, '$1\n$2')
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

