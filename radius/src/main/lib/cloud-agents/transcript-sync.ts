import { appendFileSync, existsSync, mkdirSync, openSync, readSync, statSync, closeSync } from 'node:fs'
import path from 'node:path'

import {
  parseCloudAgentSessionRecord,
  type CloudAgentSessionRecord,
  type CloudAgentSessionStatus,
  type CloudTranscriptAppendRequest,
  type CloudTranscriptAppendResponse,
  type CloudTranscriptFetchResponse,
} from '@inspector/contracts/cloud-agents'

export interface CloudTranscriptSyncTransport {
  appendTranscriptChunk(request: CloudTranscriptAppendRequest): Promise<CloudTranscriptAppendResponse>
  fetchTranscriptChunks(query: { sessionId: string; afterByte?: number }): Promise<CloudTranscriptFetchResponse>
  listSessions(query: { projectKey?: string; sinceMs?: number; limit?: number }): Promise<CloudAgentSessionRecord[]>
}

const MAX_CHUNK_BYTES = 1024 * 1024

function readByteRange(filePath: string, start: number, length: number): Buffer {
  const buf = Buffer.alloc(length)
  const fd = openSync(filePath, 'r')
  try {
    let total = 0
    while (total < length) {
      const n = readSync(fd, buf, total, length - total, start + total)
      if (n <= 0) break
      total += n
    }
    return buf.subarray(0, total)
  } finally {
    closeSync(fd)
  }
}

/**
 * Trims up to 3 trailing bytes if `buf` ends inside an incomplete multibyte UTF-8
 * sequence, guaranteeing `chunk.toString('utf8')` never emits U+FFFD replacement
 * characters or shifts byte offsets when splitting records larger than `MAX_CHUNK_BYTES`.
 */
export function trimIncompleteUtf8Tail(buf: Buffer): Buffer {
  if (buf.length === 0) return buf
  // Walk back over up to 3 continuation bytes (`10xxxxxx`).
  let start = buf.length - 1
  let cont = 0
  while (start >= 0 && cont < 3 && ((buf[start] ?? 0) & 0xc0) === 0x80) {
    start -= 1
    cont += 1
  }
  if (start < 0) return buf
  const lead = buf[start] ?? 0
  let expectedLen = 1
  if ((lead & 0x80) === 0x00) expectedLen = 1
  else if ((lead & 0xe0) === 0xc0) expectedLen = 2
  else if ((lead & 0xf0) === 0xe0) expectedLen = 3
  else if ((lead & 0xf8) === 0xf0) expectedLen = 4
  else return buf
  const actualLen = buf.length - start
  return actualLen < expectedLen ? buf.subarray(0, start) : buf
}

/**
 * Append-only `.jsonl` transcript sync engine so ephemeral Cloud Macs never lose
 * session history on stop/prune, and any Mac can natively read or `--resume`
 * conversations that ran on another (even offline or deleted) computer.
 */
export class CloudTranscriptSyncEngine {
  private readonly uploadedOffsets = new Map<string, number>()
  private readonly downloadLocks = new Map<string, Promise<void>>()

  constructor(private readonly transport: CloudTranscriptSyncTransport) {}

  /** Pushes newly appended bytes of `<sessionId>.jsonl` since the last server-confirmed offset. */
  async pushSessionDelta(args: {
    sessionId: string
    transcriptPath: string
    projectKey: string
    machineId: string
    machineName: string
    slugName: string
    cwd: string
    status?: CloudAgentSessionStatus
    lastTurnSummary?: string | null
  }): Promise<{ uploadedBytes: number; byteOffset: number }> {
    if (!existsSync(args.transcriptPath)) {
      return { uploadedBytes: 0, byteOffset: this.uploadedOffsets.get(args.sessionId) ?? 0 }
    }
    const totalSize = statSync(args.transcriptPath).size
    let offset = this.uploadedOffsets.get(args.sessionId) ?? 0
    if (totalSize <= offset) {
      return { uploadedBytes: 0, byteOffset: offset }
    }

    let uploadedBytes = 0
    let didResetOffset = false
    while (offset < totalSize) {
      const sliceLen = Math.min(MAX_CHUNK_BYTES, totalSize - offset)
      const rawBuf = readByteRange(args.transcriptPath, offset, sliceLen)
      // Prefer a newline boundary when chunking multi-MB files, and ALWAYS preserve
      // UTF-8 codepoint boundaries even when a single JSONL record exceeds MAX_CHUNK_BYTES.
      let chunkBuf = rawBuf
      if (offset + rawBuf.length < totalSize) {
        const lastNl = rawBuf.lastIndexOf(0x0a)
        chunkBuf = lastNl > 0 ? rawBuf.subarray(0, lastNl + 1) : trimIncompleteUtf8Tail(rawBuf)
      }
      if (chunkBuf.length === 0) break
      let res: CloudTranscriptAppendResponse
      try {
        res = await this.transport.appendTranscriptChunk({
          version: 1,
          sessionId: args.sessionId,
          projectKey: args.projectKey,
          machineId: args.machineId,
          machineName: args.machineName,
          slugName: args.slugName,
          cwd: args.cwd,
          status: args.status,
          lastTurnSummary: args.lastTurnSummary,
          byteStart: offset,
          chunkUtf8: chunkBuf.toString('utf8'),
        })
      } catch (error) {
        const code = (error as { code?: unknown } | null)?.code
        const msg = error instanceof Error ? error.message : String(error)
        if (!didResetOffset && offset > 0 && (code === 'transcript_offset_reset' || msg.includes('transcript_offset_reset'))) {
          didResetOffset = true
          offset = 0
          this.uploadedOffsets.set(args.sessionId, 0)
          continue
        }
        throw error
      }
      // Strictly advance by the server-confirmed offset (never assuming submitted bytes
      // were stored if an earlier shorter chunk already occupied `byteStart`).
      const confirmedOffset = res.byteOffset
      if (confirmedOffset <= offset) {
        break
      }
      if (confirmedOffset >= offset + chunkBuf.length) {
        uploadedBytes += chunkBuf.length
      }
      offset = confirmedOffset
      this.uploadedOffsets.set(args.sessionId, offset)
    }
    return { uploadedBytes, byteOffset: offset }
  }

  /**
   * Downloads any transcript bytes beyond `targetPath`'s current local size and
   * appends them locally, serialized per target file so concurrent chats never
   * append duplicate chunks.
   */
  async materializeSession(args: {
    sessionId: string
    targetPath: string
  }): Promise<{ appendedBytes: number; byteOffset: number }> {
    const lockKey = path.resolve(args.targetPath)
    const prev = this.downloadLocks.get(lockKey) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>((resolve) => { release = resolve })
    const tail = prev.then(() => current)
    this.downloadLocks.set(lockKey, tail)
    await prev

    try {
      mkdirSync(path.dirname(args.targetPath), { recursive: true })
      const existingSize = existsSync(args.targetPath) ? statSync(args.targetPath).size : 0
      const fetched = await this.transport.fetchTranscriptChunks({
        sessionId: args.sessionId,
        afterByte: existingSize,
      })
      let appendedBytes = 0
      for (const chunk of fetched.chunks) {
        const liveSize = existsSync(args.targetPath) ? statSync(args.targetPath).size : 0
        if (chunk.byteEnd <= liveSize) continue
        const buf = Buffer.from(chunk.chunkUtf8, 'utf8')
        const skip = Math.max(0, liveSize - chunk.byteStart)
        const toWrite = skip > 0 ? buf.subarray(skip) : buf
        if (toWrite.length > 0) {
          appendFileSync(args.targetPath, toWrite)
          appendedBytes += toWrite.length
        }
      }
      // Track only the server-confirmed byteOffset, never assuming un-uploaded local bytes are stored.
      this.uploadedOffsets.set(args.sessionId, Math.max(this.uploadedOffsets.get(args.sessionId) ?? 0, fetched.byteOffset))
      const finalSize = existsSync(args.targetPath) ? statSync(args.targetPath).size : 0
      return { appendedBytes, byteOffset: Math.max(finalSize, fetched.byteOffset) }
    } finally {
      release()
      if (this.downloadLocks.get(lockKey) === tail) {
        this.downloadLocks.delete(lockKey)
      }
    }
  }

  /**
   * Mirrors recent remote (including pruned Cloud Mac) session `.jsonl` files into
   * the local Claude projects directory so Claude's built-in session inspection
   * works across computers without an MCP tool.
   */
  async mirrorRecentRemoteSessions(args: {
    localProjectTranscriptDir: string
    projectKey: string
    localMachineId: string
    sinceMs?: number
    limit?: number
  }): Promise<Array<{ session: CloudAgentSessionRecord; targetPath: string; appendedBytes: number }>> {
    const rawSessions = await this.transport.listSessions({
      projectKey: args.projectKey,
      sinceMs: args.sinceMs ?? Date.now() - 48 * 60 * 60 * 1000,
      limit: args.limit ?? 20,
    })
    if (!Array.isArray(rawSessions)) throw new Error('Invalid cloud session list response.')
    const results: Array<{ session: CloudAgentSessionRecord; targetPath: string; appendedBytes: number }> = []
    for (const rawSession of rawSessions) {
      const session = parseCloudAgentSessionRecord(rawSession)
      if (session.machineId === args.localMachineId) continue
      if (session.byteOffset <= 0) continue
      const targetPath = path.join(args.localProjectTranscriptDir, `${session.sessionId}.jsonl`)
      const { appendedBytes } = await this.materializeSession({ sessionId: session.sessionId, targetPath })
      results.push({ session, targetPath, appendedBytes })
    }
    return results
  }
}
