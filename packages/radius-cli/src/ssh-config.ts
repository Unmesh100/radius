import { readFileSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'

/** A concrete `Host` entry a person can pick: never a pattern. */
export type SshConfigHost = {
  alias: string
  /** Other names on the same `Host` line. */
  aliases: string[]
  hostname: string | null
  user: string | null
  port: string | null
  /** Looks like a Git forge entry (`User git`, github.com, …), not a machine. */
  gitOnly: boolean
}

export type SshConfigReader = {
  home: string
  /** Returns null when the file is missing or unreadable. */
  readFile: (path: string) => string | null
  /** Names in a directory; empty when it is missing or unreadable. */
  readDir: (path: string) => string[]
  isFile: (path: string) => boolean
}

/** ssh stops following Include files at this depth. */
const MAX_INCLUDE_DEPTH = 16
const GIT_FORGES = /(^|\.)(github\.com|gitlab\.com|bitbucket\.org|ssh\.dev\.azure\.com|codeberg\.org)$/iu

export function nodeSshConfigReader(home = homedir()): SshConfigReader {
  return {
    home,
    readFile: (path) => {
      try {
        return readFileSync(path, 'utf8')
      } catch {
        return null
      }
    },
    readDir: (path) => {
      try {
        return readdirSync(path)
      } catch {
        return []
      }
    },
    isFile: (path) => {
      try {
        return statSync(path).isFile()
      } catch {
        return false
      }
    },
  }
}

/** Drops an unquoted `#` comment and everything after it. */
function stripComment(value: string): string {
  let quoted = false
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index]
    if (char === '"') quoted = !quoted
    else if (char === '#' && !quoted) return value.slice(0, index)
  }
  return value
}

/** Splits a config value into words, honouring double quotes. */
function words(value: string): string[] {
  return (value.match(/"[^"]*"|\S+/gu) ?? []).map((word) => word.replace(/^"|"$/gu, ''))
}

function segmentPattern(segment: string): RegExp {
  let source = ''
  for (let index = 0; index < segment.length; index += 1) {
    const char = segment[index]
    if (char === '*') source += '[^/]*'
    else if (char === '?') source += '[^/]'
    else if (char === '[') {
      const close = segment.indexOf(']', index + 1)
      if (close < 0) {
        source += '\\['
      } else {
        const body = segment.slice(index + 1, close).replace(/\\/gu, '\\\\').replace(/^!/u, '^')
        source += `[${body}]`
        index = close
      }
    } else source += char.replace(/[.+^${}()|\\]/gu, '\\$&')
  }
  return new RegExp(`^${source}$`, 'u')
}

/** Expands one absolute Include path whose segments may hold `*`, `?` or `[…]`. */
function expandGlob(pattern: string, reader: SshConfigReader): string[] {
  if (!/[*?[]/u.test(pattern)) return [pattern]
  let candidates = ['/']
  for (const segment of pattern.split('/').filter(Boolean)) {
    const next: string[] = []
    for (const base of candidates) {
      if (!/[*?[]/u.test(segment)) {
        next.push(join(base, segment))
        continue
      }
      const matcher = segmentPattern(segment)
      for (const name of reader.readDir(base).sort()) {
        // Like a shell glob, a pattern does not match dotfiles unless it names the dot.
        if (name.startsWith('.') && !segment.startsWith('.')) continue
        if (matcher.test(name)) next.push(join(base, name))
      }
    }
    candidates = next
    if (candidates.length === 0) break
  }
  return candidates.filter((path) => reader.isFile(path))
}

/** An Include's files as ssh finds them: `~` is home, a relative path is under `~/.ssh`. */
function includeFiles(value: string, reader: SshConfigReader): string[] {
  return words(value).flatMap((entry) => {
    const absolute = entry === '~'
      ? reader.home
      : entry.startsWith('~/')
        ? join(reader.home, entry.slice(2))
        : isAbsolute(entry)
          ? entry
          : join(reader.home, '.ssh', entry)
    return expandGlob(absolute, reader)
  })
}

function isGitOnly(host: Pick<SshConfigHost, 'alias' | 'hostname' | 'user'>): boolean {
  return host.user === 'git' || GIT_FORGES.test(host.hostname ?? host.alias)
}

function parseInto(
  text: string | null,
  reader: SshConfigReader,
  hosts: SshConfigHost[],
  depth: number,
  inherited: SshConfigHost | null = null,
): void {
  let current: SshConfigHost | null = inherited
  for (const raw of (text ?? '').split(/\r?\n/u)) {
    const line = stripComment(raw).trim()
    const match = /^([^\s#=]+)\s*=?\s*(.*)$/u.exec(line)
    if (!match) continue
    const key = match[1].toLowerCase()
    const value = match[2].trim()
    if (key === 'host' || key === 'match') {
      // A Match block ends the current host: its settings are conditional.
      const names = key === 'host'
        ? words(value).filter((name) => name.length > 0 && !/[*?!]/u.test(name))
        : []
      // ssh lets repeated Host blocks contribute options to the same alias.
      current = names
        .map((name) => hosts.find((host) => host.alias === name || host.aliases.includes(name)))
        .find((host): host is SshConfigHost => host !== undefined) ?? null
      for (const name of names) {
        if (hosts.some((host) => host.alias === name || host.aliases.includes(name))) continue
        if (current) current.aliases.push(name)
        else {
          current = { alias: name, aliases: [], hostname: null, user: null, port: null, gitOnly: false }
          hosts.push(current)
        }
      }
    } else if (key === 'include') {
      if (depth >= MAX_INCLUDE_DEPTH) continue
      for (const file of includeFiles(value, reader)) {
        parseInto(reader.readFile(file), reader, hosts, depth + 1, current)
      }
    } else if (current) {
      // ssh keeps the first value it sees for each option.
      const first = words(value)[0] ?? null
      if (key === 'hostname' && current.hostname === null) current.hostname = first
      else if (key === 'user' && current.user === null) current.user = first
      else if (key === 'port' && current.port === null) current.port = first
    }
  }
}

/**
 * Named hosts from an ssh config and the files it includes. Only the fields
 * shown to a person are read; the alias itself is handed to system ssh, so
 * ProxyJump, IdentityFile, Port and the rest apply as usual.
 */
export function parseSshConfig(text: string | null, reader: SshConfigReader): SshConfigHost[] {
  const hosts: SshConfigHost[] = []
  parseInto(text, reader, hosts, 0)
  for (const host of hosts) host.gitOnly = isGitOnly(host)
  return hosts
}

export function listSshConfigHosts(reader: SshConfigReader = nodeSshConfigReader()): SshConfigHost[] {
  return parseSshConfig(reader.readFile(join(reader.home, '.ssh', 'config')), reader)
}
