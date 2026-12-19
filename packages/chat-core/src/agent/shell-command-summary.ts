import { shellSearchQuery } from './shell-search-query'

export type ShellCommandKind = 'read' | 'ls' | 'search' | 'command'

const GENERIC_TOOL_LABELS = new Set([
  'running command',
  'ran command',
  'command',
  'running tool',
  'tool',
  'reading',
  'read',
  'searching',
  'searched',
  'listing',
  'listed',
])

export function shellArgCommand(args?: Record<string, unknown>): string {
  return typeof args?.command === 'string'
    ? args.command
    : typeof args?.cmd === 'string'
      ? args.cmd
      : ''
}

export function shellArgPath(args?: Record<string, unknown>): string | undefined {
  for (const key of ['path', 'file', 'filename', 'file_path', 'filePath', 'target_file']) {
    const value = args?.[key]
    if (typeof value === 'string') return value
  }
  return undefined
}

export function basenameFromPath(value: string): string {
  return value.split('/').filter(Boolean).pop() || value
}

export function stripShellWrapper(command: string): string {
  const shellMatch = command.match(/(?:\/bin\/(?:zsh|bash|sh)|zsh|bash|sh)\s+(?:-[a-z]+\s+)*['"]?(.+?)['"]?$/)
  return (shellMatch?.[1] ?? command).trim()
}

export function meaningfulToolLabel(label: string): string {
  const cleaned = label.trim()
  if (!cleaned || GENERIC_TOOL_LABELS.has(cleaned.toLowerCase())) return ''
  return cleaned
}

export function stripToolLabelPrefix(label: string, pattern: RegExp): string {
  return meaningfulToolLabel(label.replace(pattern, '').trim())
}

export function unquoteShellToken(value: string | undefined): string {
  return (value ?? '').trim().replace(/^['"]|['"]$/g, '').replace(/[;|]+$/g, '')
}

const READ_COMMAND_NAMES: ReadonlySet<string> = new Set(['cat', 'head', 'tail', 'less', 'more'])
// flags whose value is the next word, e.g. the 50 in `head -n 50 file`. cat -n only numbers lines.
const READ_VALUE_FLAGS: Partial<Record<string, ReadonlySet<string>>> = {
  head: new Set(['-n', '-c', '--lines', '--bytes']),
  tail: new Set(['-n', '-c', '--lines', '--bytes']),
}
const SHELL_SEGMENT_ENDS: ReadonlySet<string> = new Set(['|', '||', '&&', ';'])
// output redirects (`>`, `>>`, `2>`, `&>`, `2>&1`) never name the file being read
const OUTPUT_REDIRECT = /^(?:\d*|&)>/

// the file a cat/head/tail/less/more call reads. scans word by word instead of
// matching one big regex, so flag values, redirects and heredocs stay out of the
// result and the cost stays linear in the command length.
function readTargetFromShellCommand(inner: string): string {
  const words = Array.from(inner.matchAll(/'([^']*)'|"([^"]*)"|(\S+)/g), (match) => ({
    value: match[1] ?? match[2] ?? match[3],
    quoted: match[3] === undefined,
  }))
  const commandIndex = words.findIndex((word) => !word.quoted && READ_COMMAND_NAMES.has(basenameFromPath(word.value)))
  if (commandIndex === -1) return ''
  const valueFlags = READ_VALUE_FLAGS[basenameFromPath(words[commandIndex].value)]
  for (let i = commandIndex + 1; i < words.length; i++) {
    const { value, quoted } = words[i]
    if (quoted) return value
    if (SHELL_SEGMENT_ENDS.has(value)) return ''
    // heredoc or herestring: the input is inline text, not a file
    if (value.startsWith('<<')) return ''
    if (value === '<') return unquoteShellToken(words[i + 1]?.value)
    if (value.startsWith('<')) return unquoteShellToken(value.slice(1))
    if (OUTPUT_REDIRECT.test(value)) {
      if (/^(?:\d*|&)>>?$/.test(value)) i++
      continue
    }
    if (valueFlags?.has(value)) {
      i++
      continue
    }
    // a lone `-` means stdin
    if (value === '-') return ''
    if (value.startsWith('-')) continue
    return unquoteShellToken(value)
  }
  return ''
}

function containsShellSedCommand(inner: string): boolean {
  return /(?:^|\|\s*|&&\s*|;\s*)sed\b/.test(inner)
}

export function isShellSedCommand(command: string): boolean {
  return containsShellSedCommand(stripShellWrapper(command))
}

function summarizeRunningCommand(inner: string): string {
  const truncated = inner.length > 72 ? `${inner.slice(0, 69)}...` : inner
  return `Running ${truncated || 'command'}`
}

export function shellCommandKind(command: string): ShellCommandKind {
  const inner = stripShellWrapper(command)
  if (containsShellSedCommand(inner)) return 'command'
  if (/^\s*(cat|head|tail|less|more|nl)\b/.test(inner)) return 'read'
  if (/^\s*(ls|tree|pwd)\b/.test(inner)) return 'ls'
  if (/^\s*(rg|grep|ag|ack|find)\b/.test(inner)) return 'search'
  return 'command'
}

export function fileFromShellReadCommand(command: string): string {
  const inner = stripShellWrapper(command)
  if (containsShellSedCommand(inner)) return ''
  const nlMatch = inner.match(/\bnl\s+(?:-[^\s]+\s+)*(?:"([^"]+)"|'([^']+)'|([^\s|<>]+))/)
  if (nlMatch) return unquoteShellToken(nlMatch[1] ?? nlMatch[2] ?? nlMatch[3])
  return readTargetFromShellCommand(inner)
}

export function searchQueryFromShellCommand(command: string): string {
  return shellSearchQuery(command)?.value ?? ''
}

export function summarizeShellCommand(command: string): string {
  const inner = stripShellWrapper(command)
  if (containsShellSedCommand(inner)) return summarizeRunningCommand(inner)

  const nlMatch = inner.match(/\bnl\s+(?:-[^\s]+\s+)*(?:"([^"]+)"|'([^']+)'|([^\s|<>]+))/)
  if (nlMatch) return `Reading ${basenameFromPath(nlMatch[1] ?? nlMatch[2] ?? nlMatch[3] ?? '')}`

  const readTarget = readTargetFromShellCommand(inner)
  if (readTarget) return `Reading ${basenameFromPath(readTarget)}`

  if (/^\s*(ls|tree|pwd)\b/.test(inner)) return 'Listing files'

  const search = shellSearchQuery(command)
  if (search?.quoted) {
    const query = search.value
    return `Searching for ${query.length > 32 ? `${query.slice(0, 29)}...` : query}`
  }
  if (/^\s*(rg|grep|ag|ack|find)\b/.test(inner)) return 'Searching files'

  return summarizeRunningCommand(inner)
}
