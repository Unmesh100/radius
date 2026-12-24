import { mkdir, readdir, readFile, rm, stat } from 'node:fs/promises'
import path from 'node:path'

import { writeUtf8File } from '../../../lib/encoding/safe-utf8.ts'
import { sanitizeHarnessPathSegment } from '../workspace/workspace.ts'

export type BrowserTraceEntry = {
  toolName: string
  args?: string
  result?: string
  error?: string
}

export type BrowserTraceDigest = {
  turnId: string
  conversationId: string
  domain: string
  goal?: string
  status?: string
  startedAt: number
  entries: BrowserTraceEntry[]
}

export const BROWSER_TRACE_ENTRY_MAX_CHARS = 2_000
export const BROWSER_TRACE_MAX_FILES = 400

// Credential keys can be prefixed (access_token, authToken, client_secret,
// x-api-key) or be a JSON key followed by a colon and quote. An auth header
// value commonly starts with a scheme (`Bearer <token>`), which must be
// consumed with the token rather than leaving the token in the trace.
const SECRET_KV_RE = /\b([A-Za-z0-9_-]*(?:password|passwd|passphrase|secret|token|cookie|authorization|bearer|credential|api[_-]?key|private[_-]?key))\b(["']?\s*[:=]\s*)("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|(?:bearer|basic|token)\s+[^\s,;}]+|[^\s,;}]+)/gi
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\b/g
// Trailing lookahead (not \b) so base64 `=` padding is consumed with the
// token instead of surviving redaction as stray `==`.
const LONG_OPAQUE_RE = /\b[A-Za-z0-9+/_-]{48,}={0,2}(?=\s|$|[^A-Za-z0-9=])/g

/**
 * Best-effort scrub before trace text is written where an offline LLM pass
 * will read it. The journal keeps the raw record; traces only need enough
 * fidelity to learn site mechanics, never credentials.
 */
export function redactBrowserTraceText(text: string): string {
  return text
    .replace(SECRET_KV_RE, (_match, key: string, sep: string) => `${key}${sep}[redacted]`)
    .replace(JWT_RE, '[redacted-jwt]')
    .replace(LONG_OPAQUE_RE, '[redacted-opaque]')
}

export function getBrowserTracesRoot(profileRoot: string): string {
  return path.join(profileRoot, 'traces')
}

function clip(text: string): string {
  return text.length > BROWSER_TRACE_ENTRY_MAX_CHARS
    ? `${text.slice(0, BROWSER_TRACE_ENTRY_MAX_CHARS)}\n[truncated]`
    : text
}

function formatEntry(entry: BrowserTraceEntry, index: number): string {
  const parts = [`### ${index + 1}. ${entry.toolName}`]
  if (entry.args) parts.push('', '```', clip(redactBrowserTraceText(entry.args)), '```')
  if (entry.result) parts.push('', 'Result:', '```', clip(redactBrowserTraceText(entry.result)), '```')
  if (entry.error) parts.push('', `Error: ${clip(redactBrowserTraceText(entry.error))}`)
  return parts.join('\n')
}

export function formatBrowserTraceDigest(digest: BrowserTraceDigest): string {
  return [
    `# Browser run trace: ${digest.domain}`,
    '',
    `- turn: ${digest.turnId}`,
    `- conversation: ${digest.conversationId}`,
    `- started: ${new Date(digest.startedAt).toISOString()}`,
    `- outcome: ${digest.status ?? 'unknown'}`,
    ...(digest.goal ? ['', `Goal: ${clip(redactBrowserTraceText(digest.goal))}`] : []),
    '',
    ...digest.entries.map((entry, index) => `${formatEntry(entry, index)}\n`),
  ].join('\n')
}

export async function writeBrowserTraceDigest(
  profileRoot: string,
  digest: BrowserTraceDigest,
): Promise<string> {
  const domainDir = path.join(
    getBrowserTracesRoot(profileRoot),
    sanitizeHarnessPathSegment(digest.domain, 'unknown-domain'),
  )
  await mkdir(domainDir, { recursive: true })
  const filePath = path.join(domainDir, `${sanitizeHarnessPathSegment(digest.turnId, 'turn')}.md`)
  await writeUtf8File(filePath, formatBrowserTraceDigest(digest))
  await pruneBrowserTraces(profileRoot)
  return filePath
}

export async function listBrowserTraceFiles(profileRoot: string): Promise<string[]> {
  const root = getBrowserTracesRoot(profileRoot)
  const files: string[] = []
  let domains
  try {
    domains = await readdir(root, { withFileTypes: true })
  } catch {
    return []
  }
  for (const domainEntry of domains) {
    if (!domainEntry.isDirectory() || domainEntry.name.startsWith('.')) continue
    const domainDir = path.join(root, domainEntry.name)
    try {
      for (const entry of await readdir(domainDir, { withFileTypes: true })) {
        if (entry.isFile() && entry.name.endsWith('.md')) files.push(path.join(domainDir, entry.name))
      }
    } catch {
      // Domain directory disappeared mid-scan; skip it.
    }
  }
  return files.sort()
}

/** Oldest traces beyond the cap are dropped so the store stays bounded. */
async function pruneBrowserTraces(profileRoot: string): Promise<void> {
  const files = await listBrowserTraceFiles(profileRoot)
  if (files.length <= BROWSER_TRACE_MAX_FILES) return
  const dated = await Promise.all(files.map(async (file) => {
    try {
      return { file, mtime: (await stat(file)).mtimeMs }
    } catch {
      return { file, mtime: 0 }
    }
  }))
  dated.sort((a, b) => a.mtime - b.mtime)
  for (const { file } of dated.slice(0, dated.length - BROWSER_TRACE_MAX_FILES)) {
    await rm(file, { force: true })
  }
}

export async function removeBrowserTraceFiles(files: string[]): Promise<void> {
  for (const file of files) {
    await rm(file, { force: true })
  }
}

export async function readBrowserTraceFile(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, 'utf8')
  } catch {
    return null
  }
}
