type ShellWord = { value: string; quoted: boolean; dynamic?: boolean }

const SEARCH_COMMANDS = new Set(['rg', 'grep', 'ag', 'ack', 'find', 'pgrep', 'egrep', 'fgrep', 'mdfind'])
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash'])
const WRAPPERS = new Set(['env', 'command', 'exec', 'sudo', 'then', 'do', 'else', '!'])
const WRAPPER_VALUE_OPTIONS = new Set(['-u', '-g', '-C', '--unset', '--user', '--group', '--chdir'])
// Options that consume the next word, per tool. -e/--regexp and -f/--file are
// handled before this lookup. The ripgrep list follows `rg --help` (ripgrep 14).
const RIPGREP_VALUE_OPTIONS = new Set([
  '-g', '--glob', '--iglob', '-t', '--type', '-T', '--type-not', '--type-add', '--type-clear',
  '-A', '--after-context', '-B', '--before-context', '-C', '--context',
  '-m', '--max-count', '-M', '--max-columns', '-j', '--threads', '-d', '--max-depth',
  '-E', '--encoding', '-r', '--replace', '--max-filesize', '--engine', '--color', '--colors',
  '--sort', '--sortr', '--ignore-file', '--path-separator', '--pre', '--pre-glob',
  '--dfa-size-limit', '--regex-size-limit', '--context-separator', '--field-context-separator',
  '--field-match-separator', '--hostname-bin', '--hyperlink-format', '--generate',
])
// grep, egrep, fgrep and git grep. Unlike ripgrep: -r recurses, -E and -T take
// no value, -d and -D take an action, and --color takes one only as --color=WHEN.
const GREP_VALUE_OPTIONS = new Set([
  '-A', '--after-context', '-B', '--before-context', '-C', '--context',
  '-m', '--max-count', '-d', '--directories', '-D', '--devices',
  '--include', '--exclude', '--exclude-dir', '--exclude-from', '--max-depth', '--threads',
  '--binary-files', '--label', '--group-separator', '--include-dir',
])
// Not checked against ag or ack: the list this parser used for every tool before.
const OTHER_SEARCH_VALUE_OPTIONS = new Set([
  '-g', '--glob', '--iglob', '-t', '--type', '-T', '--type-not',
  '-A', '--after-context', '-B', '--before-context', '-C', '--context',
  '-m', '--max-count', '-M', '--max-columns', '-j', '--threads',
  '--max-depth', '--max-filesize', '--encoding', '--engine', '--color', '--colors',
  '--sort', '--sortr', '--ignore-file', '--path-separator', '--pre', '--pre-glob',
  '--include', '--exclude', '--exclude-dir', '--exclude-from',
])
const SEARCH_VALUE_OPTIONS: Record<string, ReadonlySet<string>> = {
  rg: RIPGREP_VALUE_OPTIONS,
  grep: GREP_VALUE_OPTIONS,
  egrep: GREP_VALUE_OPTIONS,
  fgrep: GREP_VALUE_OPTIONS,
  ag: OTHER_SEARCH_VALUE_OPTIONS,
  ack: OTHER_SEARCH_VALUE_OPTIONS,
}
function searchOptionTakesValue(executable: string, option: string): boolean {
  return SEARCH_VALUE_OPTIONS[executable]?.has(option) ?? false
}
const PROCESS_VALUE_OPTIONS = new Set(['-u', '-U', '-g', '-G', '-P', '-s', '-t', '-F', '-d', '--ns', '--nslist'])
const FIND_PATTERNS = new Set(['-name', '-iname', '-path', '-ipath', '-regex', '-iregex', '-wholename', '-iwholename'])

// Skip substitutions as opaque arguments, so a later literal query survives
// but commands inside $(...) or backticks never become display candidates.
function substitutionEnd(command: string, start: number): number | undefined {
  const backtick = command[start] === '`'
  let depth = 1
  let quote = ''
  for (let index = start + (backtick ? 1 : 2); index < command.length; index++) {
    const char = command[index]
    if (char === '\\') { index++; continue }
    if (backtick) {
      if (char === '`') return index + 1
    } else if (quote) {
      if (char === quote) quote = ''
    } else if (char === '"' || char === "'" || char === '`') {
      quote = char
    } else if (char === '(') {
      if (++depth > 32) return undefined
    } else if (char === ')' && --depth === 0) {
      return index + 1
    }
  }
  return undefined
}

// Presentation only: never expand or execute shell input. Limit work even for
// huge tool arguments; uncertain syntax gets the existing generic label.
function shellSegments(command: string): ShellWord[][] | null {
  if (command.length > 64 * 1024) return null
  const segments: ShellWord[][] = []
  let words: ShellWord[] = []
  let wordCount = 0
  let index = 0
  while (index < command.length) {
    const char = command[index]
    if (char === '\n' || ';|&()'.includes(char)) {
      if (words.length) segments.push(words)
      words = []
      if (segments.length > 128) return null
      index++
      continue
    }
    if (/\s/.test(char)) { index++; continue }
    if (char === '#') {
      while (index < command.length && command[index] !== '\n') index++
      continue
    }
    // Stop before heredoc/here-string data. In particular, never interpret
    // executable-looking text inside an apply_patch or Python heredoc.
    if (command.startsWith('<<', index)) break
    let value = ''
    let quoted = false
    let dynamic = false
    while (index < command.length && !/[\s;|&()]/.test(command[index])) {
      if (command.startsWith('<<', index)) {
        if (value || quoted) words.push({ value, quoted, dynamic })
        if (words.length) segments.push(words)
        return segments
      }
      const char = command[index++]
      if (char === '`' || (char === '$' && command[index] === '(')) {
        const end = substitutionEnd(command, index - 1)
        if (end === undefined) return null
        value += command.slice(index - 1, end)
        dynamic = true
        index = end
      } else if (char === '\\') {
        if (index === command.length) return null
        const next = command[index++]
        if (next !== '\n') value += next
      } else if (char === '"' || char === "'") {
        quoted = true
        const quote = char
        while (index < command.length && command[index] !== quote) {
          const next = command[index++]
          if (quote === '"' && next === '\\' && /["\\$`\n]/.test(command[index] ?? '')) {
            const escaped = command[index++]
            if (escaped !== '\n') value += escaped
          } else {
            value += next
          }
        }
        if (index === command.length) return null
        index++
      } else {
        value += char
      }
    }
    words.push({ value, quoted, dynamic })
    if (++wordCount > 2048) return null
  }
  if (words.length) segments.push(words)
  return segments
}

function queryFromSegment(words: ShellWord[], depth: number): ShellWord | undefined {
  let index = 0
  while (index < words.length) {
    if (/^[A-Za-z_]\w*=/.test(words[index].value)) { index++; continue }
    if (!WRAPPERS.has(words[index].value)) break
    index++
    while (words[index]?.value.startsWith('-')) {
      index += WRAPPER_VALUE_OPTIONS.has(words[index].value) ? 2 : 1
    }
  }
  let executable = words[index++]?.value.split('/').pop()
  if (!executable) return undefined
  if (SHELLS.has(executable)) {
    while (words[index]?.value.startsWith('-')) {
      if (/^-[a-z]*c[a-z]*$/.test(words[index++].value)) {
        return words[index] ? shellSearchQuery(words[index].value, depth + 1) : undefined
      }
    }
    return undefined
  }
  if (executable === 'git') {
    while (words[index]?.value.startsWith('-')) {
      index += ['-C', '-c', '--git-dir', '--work-tree'].includes(words[index].value) ? 2 : 1
    }
    executable = words[index++]?.value
    if (executable !== 'grep') return undefined
  }
  if (!SEARCH_COMMANDS.has(executable)) return undefined

  let positional: ShellWord | undefined
  let patternsFromFile = false
  let optionsEnded = false
  for (; index < words.length; index++) {
    const word = words[index]
    const value = word.value
    if (optionsEnded || !value.startsWith('-')) {
      positional ??= word
      continue
    }
    if (value === '--') { optionsEnded = true; continue }
    if (value === '--files' && executable === 'rg') return undefined
    if (executable === 'find') {
      if (FIND_PATTERNS.has(value)) return words[index + 1]
      continue
    }
    if (executable === 'mdfind') {
      if (value === '-name') return words[index + 1]
      if (value === '-onlyin') index++
      continue
    }
    if (executable === 'pgrep') {
      if (PROCESS_VALUE_OPTIONS.has(value)) index++
      continue
    }
    if (value === '--regexp') return words[index + 1]
    if (value.startsWith('--regexp=')) return { ...word, value: value.slice('--regexp='.length) }
    if (value === '--file' || value.startsWith('--file=')) {
      patternsFromFile = true
      if (!value.includes('=')) index++
      continue
    }
    if (value.startsWith('--')) {
      if (searchOptionTakesValue(executable, value)) index++
      continue
    }
    // Scan short flags left to right. Once a flag takes a value, the rest
    // of this word is that value (e.g. -nrreplacement), not more flags.
    for (let flagIndex = 1; flagIndex < value.length; flagIndex++) {
      const option = `-${value[flagIndex]}`
      const attached = value.slice(flagIndex + 1)
      if (option === '-e') return attached ? { ...word, value: attached } : words[index + 1]
      if (option === '-f') patternsFromFile = true
      if (option === '-f' || searchOptionTakesValue(executable, option)) {
        if (!attached) index++
        break
      }
    }
  }
  return patternsFromFile ? undefined : positional
}

/** Extract a literal query at a shell command boundary with bounded, linear scans. */
export function shellSearchQuery(command: string, depth = 0): ShellWord | undefined {
  if (depth > 3) return undefined
  const segments = shellSegments(command)
  if (!segments) return undefined
  for (const words of segments) {
    const query = queryFromSegment(words, depth)
    if (query?.value && !query.dynamic) return query
  }
  return undefined
}
