export type PreparedFilePickerQuery = {
  query: string
  tokens: string[]
  asciiMask: number
  /** Precomputed code-point length for the subsequence score upper bound. */
  charCount: number
}

export type PreparedFilePickerEntry = {
  path: string
  key: string
  basename: string
  depth: number
  asciiMask: number
}

// 31-bit alphanumeric presence mask (a-z -> bits 0..25, 0-9 -> bits 26..30).
// Every matching branch (exact, prefix, substring, multi-token, subsequence)
// requires every alphanumeric character of the query to appear in the candidate
// path, so `(entry.asciiMask & query.asciiMask) !== query.asciiMask` rejects
// non-matches in O(1) with zero false negatives (including multi-token queries
// with spaces or Unicode accented characters).
function computeAlphanumericMask(normalizedLower: string): number {
  let mask = 0
  for (let i = 0; i < normalizedLower.length; i++) {
    const code = normalizedLower.charCodeAt(i)
    if (code >= 97 && code <= 122) {
      mask |= 1 << (code - 97)
    } else if (code >= 48 && code <= 57) {
      mask |= 1 << (26 + ((code - 48) >> 1))
    }
  }
  return mask
}

function isPureAscii(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) >= 128) return false
  }
  return true
}

// The filesystem and keyboard can encode the same accent differently.
// Normalize only the comparison key, not the path used to open the file.
function filePickerMatchKey(value: string): string {
  const path = value.includes('\\') ? value.replace(/\\/g, '/') : value
  return (isPureAscii(path) ? path : path.normalize('NFC')).toLowerCase()
}

/** Precompute normalized key, basename, depth, and char mask once per cached path. */
export function prepareFilePickerEntry(path: string): PreparedFilePickerEntry {
  const key = filePickerMatchKey(path)
  const lastSlash = key.lastIndexOf('/')
  let depth = 0
  for (let i = 0; i < key.length; i++) {
    if (key.charCodeAt(i) === 47) depth++
  }
  return {
    path,
    key,
    basename: lastSlash < 0 ? key : key.slice(lastSlash + 1),
    depth,
    asciiMask: computeAlphanumericMask(key),
  }
}

/** Normalize a query once so a search can score many paths against it. */
export function prepareFilePickerQuery(rawQuery: string): PreparedFilePickerQuery {
  const query = filePickerMatchKey(rawQuery.trim())
  const ascii = isPureAscii(query)
  let charCount = query.length
  if (!ascii) {
    charCount = 0
    for (const _ of query) charCount++
  }
  return {
    query,
    tokens: query.split(/[\s/]+/).filter(Boolean),
    asciiMask: computeAlphanumericMask(query),
    charCount,
  }
}

/** Filename matches beat directory matches; gaps and depth break ties. */
export function scoreFilePickerPath(path: string, rawQuery: string): number | null {
  return scorePreparedFilePickerPath(path, prepareFilePickerQuery(rawQuery))
}

function scoreNormalizedEntry(
  candidate: string,
  basename: string,
  depth: number,
  query: string,
  tokens: string[],
  charCount: number,
  minScore = -Infinity,
): number | null {
  if (!query) return 100 - depth * 4 - candidate.length / 100
  if (basename === query) return 1000 - depth
  if (basename.startsWith(query)) return 900 - basename.length / 10 - depth
  // Subsequence starts at 350 and gains at most +4 per matched code point
  // (and loses >= 0 per gap), so `350 + charCount * 4 - depth` is a safe
  // upper bound. Include it in every earlier cutoff so long queries whose
  // subsequence score beats 500/650/800 are never pruned prematurely.
  const subsequenceUpperBound = 350 + charCount * 4 - depth
  if (Math.max(800 - depth, subsequenceUpperBound) < minScore) return null
  const basenameIndex = basename.indexOf(query)
  if (basenameIndex >= 0) return 800 - basenameIndex * 4 - depth
  if (Math.max(650 - depth, subsequenceUpperBound) < minScore) return null
  const candidateIndex = candidate.indexOf(query)
  if (candidateIndex >= 0) return 650 - candidateIndex - depth
  if (Math.max(500 - depth, subsequenceUpperBound) < minScore) return null
  if (tokens.length > 1 && tokens.every(token => candidate.includes(token))) return 500 - depth - candidate.length / 100
  if (subsequenceUpperBound < minScore) return null
  const subsequence = (value: string) => {
    let next = 0, previous = -1, score = 350
    for (const char of query) {
      const index = value.indexOf(char, next)
      if (index < 0) return null
      score -= (index - next) * 2
      if (index === previous + 1) score += 4
      previous = index + char.length - 1; next = index + char.length
    }
    return score - depth
  }
  return subsequence(basename) ?? subsequence(candidate)
}

export function scorePreparedFilePickerEntry(
  entry: PreparedFilePickerEntry,
  { query, tokens, asciiMask, charCount }: PreparedFilePickerQuery,
  minScore = -Infinity,
): number | null {
  if (asciiMask !== 0 && (entry.asciiMask & asciiMask) !== asciiMask) return null
  return scoreNormalizedEntry(entry.key, entry.basename, entry.depth, query, tokens, charCount, minScore)
}

export function scorePreparedFilePickerPath(path: string, { query, tokens, charCount }: PreparedFilePickerQuery): number | null {
  const candidate = filePickerMatchKey(path)
  const lastSlash = candidate.lastIndexOf('/')
  const basename = lastSlash < 0 ? candidate : candidate.slice(lastSlash + 1)
  let depth = 0
  for (let i = 0; i < candidate.length; i++) {
    if (candidate.charCodeAt(i) === 47) depth++
  }
  return scoreNormalizedEntry(candidate, basename, depth, query, tokens, charCount)
}

export function parseFilePickerQuery(value: string): { query: string; line?: number; column?: number } {
  const match = /^(.*?):([1-9]\d*)(?::([1-9]\d*))?$/.exec(value.trim())
  if (!match) return { query: value.trim() }
  const line = Number(match[2]), column = match[3] ? Number(match[3]) : undefined
  if (!Number.isSafeInteger(line) || (column !== undefined && !Number.isSafeInteger(column))) return { query: value.trim() }
  return { query: match[1].trim(), line, column }
}
