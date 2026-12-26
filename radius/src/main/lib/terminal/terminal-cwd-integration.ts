import { basename } from 'node:path'

const MAX_CWD_OSC_BUFFER_CHARS = 4_096
const MAX_COMMAND_OSC_BUFFER_CHARS = 512
const MAX_TITLE_OSC_BUFFER_CHARS = 1_024
const MAX_PROJECT_SCRIPT_OSC_BUFFER_CHARS = 1_024
const MAX_STARTUP_INTEGRATION_STATUS_BUFFER_CHARS = 128
export const CWD_INTEGRATION_ENV = 'RADIUS_CWD_INTEGRATION'
const CWD_INTEGRATION_READY_PRINTF = "printf '\\033]777;radius-cwd-ready\\007'"
const CWD_INTEGRATION_FAILED_PRINTF = "printf '\\033]777;radius-cwd-failed\\007'"
const CWD_INTEGRATION_FAILURE_MESSAGE = '\r\nRadius terminal integration failed to initialize.\r\n'
const OSC_ESCAPE = '\\x1b'
const OSC_BEL = '\\x07'
const OSC_TERMINATOR_PATTERN = new RegExp(`(?:${OSC_BEL}|${OSC_ESCAPE}\\\\)`)
const CWD_INTEGRATION_STATUS_PATTERN = new RegExp(
  `${OSC_ESCAPE}\\]777;radius-cwd-(ready|failed)${OSC_TERMINATOR_PATTERN.source}`,
)
const CWD_OSC_PATTERN = new RegExp(`${OSC_ESCAPE}\\]7;([^${OSC_BEL}${OSC_ESCAPE}]*)(?:${OSC_BEL}|${OSC_ESCAPE}\\\\)`, 'g')
const COMMAND_OSC_PREFIX = '\x1b]777;radius-command:'
const COMMAND_OSC_PREFIXES = [COMMAND_OSC_PREFIX] as const
const COMMAND_OSC_PATTERN = new RegExp(
  `${OSC_ESCAPE}\\]777;radius-command:(start|end)(?:;([^${OSC_BEL}${OSC_ESCAPE}]*))?${OSC_TERMINATOR_PATTERN.source}`,
  'g',
)
const TITLE_OSC_PATTERN = new RegExp(
  `${OSC_ESCAPE}\\][02];([^${OSC_BEL}${OSC_ESCAPE}]*)${OSC_TERMINATOR_PATTERN.source}`,
  'g',
)
const PROJECT_SCRIPT_OSC_PREFIX = '\x1b]777;radius-project-script:'
const PROJECT_SCRIPT_OSC_PREFIXES = [PROJECT_SCRIPT_OSC_PREFIX] as const
const PROJECT_SCRIPT_OSC_PATTERN = new RegExp(
  `${OSC_ESCAPE}\\]777;radius-project-script:([a-zA-Z0-9-]+):(-?\\d+)${OSC_TERMINATOR_PATTERN.source}`,
  'g',
)
// The `g` patterns above are shared by every tracker instance. That is safe:
// each consume() resets lastIndex before its exec loop, the loop is
// synchronous and runs to the final null exec (which zeroes lastIndex again),
// and its callbacks only update session state, never re-enter a tracker.
//
// Every tracked sequence starts with OSC_START. With nothing buffered from an
// earlier chunk, a chunk without it can match nothing and leaves no partial
// sequence to buffer, so consume() returns it untouched (the common case).
// A chunk may still end inside the escape introducer itself (for example a
// lone ESC before ']' arrives in the next PTY read), so trackers also retain
// any trailing proper prefix of their sequence intros.
const OSC_START = '\x1b]'
const CWD_OSC_PREFIXES = ['\x1b]7;'] as const
const TITLE_OSC_PREFIXES = ['\x1b]0;', '\x1b]2;'] as const

/** Index of a suffix that could become one of the prefixes once more data arrives. */
function trailingPartialOscStart(input: string, prefixes: readonly string[]): number {
  let start = -1
  for (const prefix of prefixes) {
    const maxLength = Math.min(prefix.length - 1, input.length)
    for (let length = maxLength; length > 0; length -= 1) {
      if (input.endsWith(prefix.slice(0, length))) {
        start = Math.max(start, input.length - length)
        break
      }
    }
  }
  return start
}

/**
 * Start of an unfinished tracked OSC sequence that should stay buffered until
 * the next chunk. `after` restricts candidates to text following the last
 * complete regex match so earlier complete matches are never re-buffered.
 */
function pendingOscStart(
  input: string,
  prefixes: readonly string[],
  after: number,
): number {
  let start = trailingPartialOscStart(input, prefixes)
  if (start < after) start = -1
  for (const prefix of prefixes) {
    const fullStart = input.lastIndexOf(prefix)
    if (
      fullStart >= after
      && !OSC_TERMINATOR_PATTERN.test(input.slice(fullStart))
    ) {
      start = Math.max(start, fullStart)
    }
  }
  return start
}

function shellCommand(lines: string[]): string {
  return `${lines.join('; ')}\r`
}

export function createCwdIntegrationCommand(shellCommandPath: string): string | null {
  const shellName = basename(shellCommandPath)
  if (shellName === 'zsh') {
    // Put OSC 133 in the prompt itself so SIGWINCH redraws carry the marker,
    // too. Ghostty can then clear only the live prompt before resize/reflow.
    // zsh's %{...%} keeps these nonprinting bytes out of its width accounting.
    return shellCommand([
      '__radius_emit_command_start() { local cmd="${3:-$1}"; cmd="${cmd%%[[:space:]]*}"; cmd="${cmd##*/}"; printf \'\\033]133;C\\007\\033]777;radius-command:start;%s\\007\' "${cmd//[^a-zA-Z0-9_.-]/}"; }',
      '__radius_emit_command_end() { printf \'\\033]777;radius-command:end\\007\'; printf \'\\033]7;file://%s%s\\007\' "${HOST:-localhost}" "$PWD"; local mark=$\'%{\\e]133;A\\a%}\'; if [[ -o promptpercent && $PS1 != *$mark* ]]; then PS1="${mark}${PS1}"; fi; }',
      'unfunction __radius_emit_cwd 2>/dev/null || true',
      'autoload -Uz add-zsh-hook 2>/dev/null',
      'add-zsh-hook -d preexec __radius_emit_command_start 2>/dev/null || true',
      'add-zsh-hook -d precmd __radius_emit_command_end 2>/dev/null || true',
      'add-zsh-hook preexec __radius_emit_command_start 2>/dev/null || {',
      '  case " ${preexec_functions[*]} " in *" __radius_emit_command_start "*) ;; *) preexec_functions+=(__radius_emit_command_start);; esac',
      '}',
      'add-zsh-hook precmd __radius_emit_command_end 2>/dev/null || {',
      '  case " ${precmd_functions[*]} " in *" __radius_emit_command_end "*) ;; *) precmd_functions+=(__radius_emit_command_end);; esac',
      '}',
      '__radius_integration_ok=1',
      '(( $+functions[__radius_emit_command_start] )) || __radius_integration_ok=0',
      '(( $+functions[__radius_emit_command_end] )) || __radius_integration_ok=0',
      'case " ${preexec_functions[*]} " in *" __radius_emit_command_start "*) ;; *) __radius_integration_ok=0;; esac',
      'case " ${precmd_functions[*]} " in *" __radius_emit_command_end "*) ;; *) __radius_integration_ok=0;; esac',
      `if (( __radius_integration_ok )); then __radius_emit_command_end; ${CWD_INTEGRATION_READY_PRINTF}; else printf '\\033]777;radius-command:end\\007'; ${CWD_INTEGRATION_FAILED_PRINTF}; fi`,
      'unset __radius_integration_ok',
    ])
  }
  if (shellName === 'bash') {
    return shellCommand([
      '__radius_emit_command_start() { case "$BASH_COMMAND" in __radius_emit_command_start*|__radius_emit_command_end*|printf*radius-cwd-*) return;; esac; if [ "${__radius_command_running:-0}" != "1" ]; then __radius_command_running=1; local cmd="${BASH_COMMAND%%[[:space:]]*}"; cmd="${cmd##*/}"; printf \'\\033]777;radius-command:start;%s\\007\' "${cmd//[^a-zA-Z0-9_.-]/}"; fi; }',
      '__radius_emit_command_end() { __radius_command_running=0; printf \'\\033]777;radius-command:end\\007\'; printf \'\\033]7;file://%s%s\\007\' "${HOSTNAME:-localhost}" "$PWD"; }',
      'unset -f __radius_emit_cwd 2>/dev/null || true',
      'case ";${PROMPT_COMMAND:-};" in *";__radius_emit_command_end;"*) ;; *) PROMPT_COMMAND="${PROMPT_COMMAND:+$PROMPT_COMMAND;}__radius_emit_command_end";; esac',
      "trap '__radius_emit_command_start' DEBUG",
      '__radius_integration_ok=1',
      'declare -F __radius_emit_command_start >/dev/null || __radius_integration_ok=0',
      'declare -F __radius_emit_command_end >/dev/null || __radius_integration_ok=0',
      'case ";${PROMPT_COMMAND:-};" in *";__radius_emit_command_end;"*) ;; *) __radius_integration_ok=0;; esac',
      'case "$(trap -p DEBUG)" in *"__radius_emit_command_start"*) ;; *) __radius_integration_ok=0;; esac',
      `if [ "$__radius_integration_ok" = "1" ]; then __radius_emit_command_end; ${CWD_INTEGRATION_READY_PRINTF}; else printf '\\033]777;radius-command:end\\007'; ${CWD_INTEGRATION_FAILED_PRINTF}; fi`,
      'unset __radius_integration_ok',
    ])
  }
  if (shellName === 'fish') {
    return shellCommand([
      'functions --erase __radius_emit_command_start __radius_emit_command_end __radius_emit_cwd 2>/dev/null',
      'function __radius_emit_command_start --on-event fish_preexec; set -l cmd (string match -r \'^\\S+\' -- "$argv[1]"); set cmd (string replace -r \'^.*/\' \'\' -- "$cmd"); printf \'\\033]777;radius-command:start;%s\\007\' (string replace -ra \'[^a-zA-Z0-9_.-]\' \'\' -- "$cmd"); end',
      'function __radius_emit_command_end --on-event fish_prompt; printf \'\\033]777;radius-command:end\\007\'; printf \'\\033]7;file://%s%s\\007\' (hostname) "$PWD"; end',
      `if functions -q __radius_emit_command_start; and functions -q __radius_emit_command_end; __radius_emit_command_end; ${CWD_INTEGRATION_READY_PRINTF}; else; printf '\\033]777;radius-command:end\\007'; ${CWD_INTEGRATION_FAILED_PRINTF}; end`,
    ])
  }
  return null
}

export function createCwdIntegrationBootstrapCommand(shellCommandPath: string): string | null {
  const shellName = basename(shellCommandPath)
  if (shellName === 'zsh' || shellName === 'bash') {
    return `eval "$${CWD_INTEGRATION_ENV}"; unset ${CWD_INTEGRATION_ENV}\r`
  }
  if (shellName === 'fish') {
    return `eval "$${CWD_INTEGRATION_ENV}"; set -e ${CWD_INTEGRATION_ENV}\r`
  }
  return null
}

export class TerminalStartupIntegrationOutputFilter {
  private isFiltering = false
  private statusBuffer = ''

  get active(): boolean { return this.isFiltering }

  start(): void {
    this.isFiltering = true
    this.statusBuffer = ''
  }

  removeSetupOutput(data: string): string {
    if (!this.isFiltering) return data

    const bufferedData = `${this.statusBuffer}${data}`
    const statusMatch = CWD_INTEGRATION_STATUS_PATTERN.exec(bufferedData)
    if (!statusMatch) {
      this.statusBuffer = bufferedData.slice(-MAX_STARTUP_INTEGRATION_STATUS_BUFFER_CHARS)
      return ''
    }

    this.isFiltering = false
    this.statusBuffer = ''
    const visibleData = bufferedData.slice(statusMatch.index + statusMatch[0].length)
    return statusMatch[1] === 'failed'
      ? `${CWD_INTEGRATION_FAILURE_MESSAGE}${visibleData}`
      : visibleData
  }
}

export class TerminalCwdOscTracker {
  private buffer = ''

  consume(data: string, onCwd: (cwd: string) => void): void {
    if (
      !this.buffer
      && !data.includes(OSC_START)
      && trailingPartialOscStart(data, CWD_OSC_PREFIXES) < 0
    ) return
    const input = `${this.buffer}${data}`
    CWD_OSC_PATTERN.lastIndex = 0
    let lastMatchEnd = 0
    let match: RegExpExecArray | null

    while ((match = CWD_OSC_PATTERN.exec(input))) {
      lastMatchEnd = CWD_OSC_PATTERN.lastIndex
      const cwd = cwdFromOscPayload(match[1])
      if (cwd) onCwd(cwd)
    }

    const pendingStart = pendingOscStart(input, CWD_OSC_PREFIXES, lastMatchEnd)
    this.buffer = pendingStart >= 0
      ? input.slice(pendingStart, pendingStart + MAX_CWD_OSC_BUFFER_CHARS)
      : ''
  }
}

export class TerminalCommandOscTracker {
  private buffer = ''

  consume(data: string, onCommandRunning: (running: boolean, commandName: string | null) => void): string {
    if (
      !this.buffer
      && !data.includes(OSC_START)
      && trailingPartialOscStart(data, COMMAND_OSC_PREFIXES) < 0
    ) return data
    const input = `${this.buffer}${data}`
    this.buffer = ''
    COMMAND_OSC_PATTERN.lastIndex = 0

    let visibleData = ''
    let lastMatchEnd = 0
    let match: RegExpExecArray | null

    while ((match = COMMAND_OSC_PATTERN.exec(input))) {
      visibleData += input.slice(lastMatchEnd, match.index)
      lastMatchEnd = COMMAND_OSC_PATTERN.lastIndex
      const running = match[1] === 'start'
      onCommandRunning(running, running ? match[2]?.trim() || null : null)
    }

    visibleData += input.slice(lastMatchEnd)

    const partialStart = pendingOscStart(visibleData, COMMAND_OSC_PREFIXES, 0)
    if (partialStart >= 0) {
      this.buffer = visibleData.slice(partialStart, partialStart + MAX_COMMAND_OSC_BUFFER_CHARS)
      visibleData = visibleData.slice(0, partialStart)
    }

    return visibleData
  }
}

export class TerminalTitleOscTracker {
  private buffer = ''

  consume(data: string, onTitle: (title: string) => void): void {
    if (
      !this.buffer
      && !data.includes(OSC_START)
      && trailingPartialOscStart(data, TITLE_OSC_PREFIXES) < 0
    ) return
    const input = `${this.buffer}${data}`
    TITLE_OSC_PATTERN.lastIndex = 0
    let lastMatchEnd = 0
    let match: RegExpExecArray | null

    while ((match = TITLE_OSC_PATTERN.exec(input))) {
      lastMatchEnd = TITLE_OSC_PATTERN.lastIndex
      onTitle(match[1])
    }

    const pendingStart = pendingOscStart(input, TITLE_OSC_PREFIXES, lastMatchEnd)
    this.buffer = pendingStart >= 0
      ? input.slice(pendingStart, pendingStart + MAX_TITLE_OSC_BUFFER_CHARS)
      : ''
  }
}

export class TerminalProjectScriptOscTracker {
  private buffer = ''

  consume(data: string, onComplete: (commandId: string, exitCode: number) => void): string {
    if (
      !this.buffer
      && !data.includes(OSC_START)
      && trailingPartialOscStart(data, PROJECT_SCRIPT_OSC_PREFIXES) < 0
    ) return data
    const input = `${this.buffer}${data}`
    this.buffer = ''
    PROJECT_SCRIPT_OSC_PATTERN.lastIndex = 0

    let visibleData = ''
    let lastMatchEnd = 0
    let match: RegExpExecArray | null
    while ((match = PROJECT_SCRIPT_OSC_PATTERN.exec(input))) {
      visibleData += input.slice(lastMatchEnd, match.index)
      lastMatchEnd = PROJECT_SCRIPT_OSC_PATTERN.lastIndex
      onComplete(match[1], Number.parseInt(match[2], 10))
    }
    visibleData += input.slice(lastMatchEnd)

    const partialStart = pendingOscStart(visibleData, PROJECT_SCRIPT_OSC_PREFIXES, 0)
    if (partialStart >= 0) {
      this.buffer = visibleData.slice(
        partialStart,
        partialStart + MAX_PROJECT_SCRIPT_OSC_BUFFER_CHARS,
      )
      visibleData = visibleData.slice(0, partialStart)
    }
    return visibleData
  }
}

function cwdFromOscPayload(payload: string): string | null {
  if (!payload.startsWith('file://')) return null
  const withoutScheme = payload.slice('file://'.length)
  const pathStart = withoutScheme.indexOf('/')
  if (pathStart < 0) return null

  const rawPath = withoutScheme.slice(pathStart)
  try {
    return decodeURIComponent(rawPath)
  } catch {
    return rawPath
  }
}
