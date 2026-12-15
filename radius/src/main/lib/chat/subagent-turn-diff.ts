import { capturedChildFiles } from './subagent-file-changes'
import path from 'node:path'
import type { TurnDiffDataSource } from '../project-git/turn-diff'
import { SubagentStore } from './subagent-store'

export function childReviewTurnId(thread: string, turn: string): string {
  return `child/${encodeURIComponent(thread)}/${encodeURIComponent(turn)}`
}

/** The parent-owned capture supplies both ownership and bytes for a child review. */
export function childTurnDiffDataSource(conversationId: string, turnId: string, store?: SubagentStore): TurnDiffDataSource | null {
  if (!conversationId || !turnId?.startsWith('child/')) return null
  const parts = turnId.split('/')
  if (parts.length !== 3) return null
  let thread: string
  let id: string
  try {
    thread = decodeURIComponent(parts[1])
    id = decodeURIComponent(parts[2])
  } catch { return null }
  if (!thread || !id) return null
  const child = (store ?? new SubagentStore()).read(conversationId, thread).detail
  const run = child?.runs.find(run => (run.turnId ?? run.key) === id)
  return {
    getConversationIdForTurn: candidate => run && candidate === turnId ? conversationId : null,
    getFileChangesForTurn: (candidate, projectPath) => candidate !== turnId ? [] : (run ? capturedChildFiles(run) : []).flatMap((file, seq) => {
      if (path.dirname(file.path) !== projectPath) return []
      return [{
        turnId, seq, eventId: `${turnId}:${seq}`, runId: id, projectPath, toolId: null,
        path: path.basename(file.path), status: file.kind === 'add' ? 'added' : file.kind === 'delete' ? 'deleted' : 'modified',
        additions: file.additions, deletions: file.deletions, patch: file.patch ?? null, displayDiff: null,
        firstChangedLine: null, isBinary: false, createdAt: child?.updatedAt ?? 0,
      }]
    }),
  }
}
