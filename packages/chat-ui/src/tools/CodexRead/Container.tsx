import * as React from 'react'

import { ReadToolPresentation as ReadToolView } from '../Read'
import type { ToolItem } from '@inspector/chat-core'
import { getFileName } from '../helpers'
import { isMemoryFilePath } from '../../helpers/memoryDisplay'
import { useToolHostContext } from '../ToolHostContext'

function extractInnerCommand(command: string): string {
  const shellWrapperMatch = command.match(/(?:\/bin\/(?:zsh|bash|sh)|zsh|bash|sh)\s+(?:-[a-z]+\s+)*['"]?(.+?)['"]?$/)
  if (shellWrapperMatch) return shellWrapperMatch[1].trim()
  return command.trim()
}

function filterSandboxNoise(output: string): string {
  if (!output) return output
  const noisePatterns = [
    /^.*brew\.sh:.*cannot create temp file for here document.*$/gm,
    /^.*shellenv\.sh:.*\/bin\/ps: Operation not permitted.*$/gm,
    /^.*Operation not permitted.*$/gm,
  ]
  let filtered = output
  for (const pattern of noisePatterns) {
    filtered = filtered.replace(pattern, '')
  }
  return filtered.replace(/\n{3,}/g, '\n\n').trim()
}

const READ_COMMANDS: ReadonlySet<string> = new Set(['cat', 'head', 'tail', 'less', 'more', 'nl', 'sed'])
// flags whose value is the next word, e.g. the 50 in `head -n 50 file`
const FLAGS_WITH_VALUE: Partial<Record<string, ReadonlySet<string>>> = {
  head: new Set(['-n', '-c', '--lines', '--bytes']),
  tail: new Set(['-n', '-c', '--lines', '--bytes']),
  sed: new Set(['-e', '-f']),
}

const OUTPUT_REDIRECT = /^(?:\d*|&)>/

function splitWords(segment: string): string[] {
  return Array.from(
    segment.matchAll(/'([^']*)'|"([^"]*)"|(\S+)/g),
    (match) => match[1] ?? match[2] ?? match[3],
  )
}

// split on |, ||, && and ; but not inside quotes, so `sed -n '1p;2p' file` stays whole
function splitShellSegments(command: string): string[] {
  const segments: string[] = []
  let current = ''
  let quote = ''
  for (let i = 0; i < command.length; i++) {
    const char = command[i]
    if (quote) {
      if (char === quote) quote = ''
    } else if (char === "'" || char === '"') {
      quote = char
    } else if (char === ';' || char === '|' || (char === '&' && command[i + 1] === '&')) {
      segments.push(current)
      current = ''
      if (command[i + 1] === char) i++
      continue
    }
    current += char
  }
  segments.push(current)
  return segments
}

function commandBaseName(word: string): string {
  return word.split('/').pop() ?? ''
}

function fileFromSegment(segment: string): string {
  const words = splitWords(segment)
  // the read can follow a prefix like `command` or `env LC_ALL=C`, same as the router allows
  const commandIndex = words.findIndex((word) => READ_COMMANDS.has(commandBaseName(word)))
  if (commandIndex === -1) return ''

  const commandName = commandBaseName(words[commandIndex])
  const args = words.slice(commandIndex + 1)
  const valueFlags = FLAGS_WITH_VALUE[commandName]
  // sed takes its script as the first word unless -e or -f gave it
  let skipScript = commandName === 'sed' && !args.some((arg) => arg === '-e' || arg === '-f')
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (valueFlags?.has(arg)) {
      i++
      continue
    }
    // heredoc or herestring: the input is inline text, not a file
    if (arg.startsWith('<<')) return ''
    if (arg === '<') return args[i + 1] ?? ''
    if (arg.startsWith('<')) return arg.slice(1)
    // output redirects (`>`, `2>`, `&>`, `2>&1`) never name the file being read
    if (OUTPUT_REDIRECT.test(arg)) {
      if (/^(?:\d*|&)>>?$/.test(arg)) i++
      continue
    }
    // a lone `-` means stdin, so there is no file to show
    if (arg === '-') return ''
    if (arg.startsWith('-')) continue
    if (skipScript) {
      skipScript = false
      continue
    }
    return arg
  }
  return ''
}

function extractFileFromCommand(command: string): string {
  // for `nl -ba file | sed -n '1,40p'` or `a && b`, use the first part that names a file
  for (const segment of splitShellSegments(extractInnerCommand(command))) {
    const file = fileFromSegment(segment)
    if (file) return file
  }
  return ''
}

function extractLineRange(command: string): { start?: number; end?: number } | null {
  const inner = extractInnerCommand(command)

  const sedMatch = inner.match(/\bsed\s+-n\s+['"](\d+),(\d+)p['"]/)
  if (sedMatch) return { start: parseInt(sedMatch[1], 10), end: parseInt(sedMatch[2], 10) }

  const headMatch = inner.match(/\bhead\s+-n\s*(\d+)/)
  if (headMatch) return { start: 1, end: parseInt(headMatch[1], 10) }

  const tailMatch = inner.match(/\btail\s+-n\s*(\d+)/)
  if (tailMatch) return { end: parseInt(tailMatch[1], 10) }

  return null
}

function countLines(output: string): number {
  if (!output) return 0
  return output.split('\n').length
}

export const CodexReadTool: React.FC<{ item: ToolItem; payload: any }> = ({ item, payload }) => {
  const { isGlobalStreaming, shimmerStyle } = useToolHostContext()
  const active = (item.status === 'started' || item.status === 'streaming') && isGlobalStreaming

  const args = payload?.args ?? {}
  const result = payload?.result?.success ?? {}
  const streamingOutput = payload?.streamingOutput ?? ''

  const command = result?.command ?? args?.command ?? ''

  // Completion can restore an early prefix omitted from output deltas.
  const rawOutput = active ? streamingOutput : (result?.stdout ?? streamingOutput)
  const output = filterSandboxNoise(rawOutput)
  const filePath = extractFileFromCommand(command)
  const isMemoryRead = isMemoryFilePath(filePath) || isMemoryFilePath(command)
  const fileName = isMemoryRead ? 'memory' : getFileName(filePath) || 'file'
  const lineRange = extractLineRange(command)
  const lineCount = countLines(output)

  return (
    <ReadToolView
      active={active}
      path={isMemoryRead ? '' : filePath}
      displayName={fileName}
      range={
        !isMemoryRead && lineRange?.start && lineRange?.end
          ? { startLine: lineRange.start, endLine: lineRange.end }
          : undefined
      }
      meta={!isMemoryRead && !lineRange && !active && lineCount > 0 ? { totalLines: lineCount } : undefined}
      shimmerStyle={shimmerStyle}
      className={isMemoryRead ? 'flex min-w-0 items-center gap-1.5 text-sm leading-6 text-(--browser-chrome-icon)' : undefined}
    />
  )
}
