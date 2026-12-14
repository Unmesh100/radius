import type { AgentChatDatabase, StatementLike } from './chat-sqlite'

export interface InspectorEditRow {
  target: string
  additions: number
  deletions: number
  reviewCount: number
}
export interface InspectorReviewRow extends InspectorEditRow {
  projectPath: string
  turnId: string
  label: string
}

// The list returns one row per distinct file across the chat. Patch text and
// display diffs stay in SQLite, including for absolute (external) path keys.
export class InspectorJournalQueries {
  readonly pending: StatementLike
  readonly version: StatementLike
  readonly files: StatementLike
  readonly reviews: StatementLike
  readonly dirty: StatementLike
  private readonly dirtyTurns: StatementLike
  private readonly refreshBatch: (ids: string) => void
  async refresh(id: string) {
    const pending = this.dirtyTurns.all(id) as { turn_id: string }[]
    for (let i = 0; i < pending.length; i += 16) {
      if (i) await new Promise<void>(resolve => setImmediate(resolve))
      this.refreshBatch(JSON.stringify(pending.slice(i, i + 16).map(row => row.turn_id)))
    }
  }
  constructor(db: AgentChatDatabase) {
    this.pending = db.prepare('SELECT id FROM turns WHERE conversation_id = ? AND file_index_current = 0 AND remote_host IS NULL')
    this.version = db.prepare('SELECT version FROM chat_change_versions WHERE conversation_id = ?')
    this.dirty = db.prepare('INSERT OR IGNORE INTO chat_overview_dirty SELECT id, conversation_id FROM turns WHERE id = ? AND remote_host IS NULL')
    this.dirtyTurns = db.prepare('SELECT turn_id FROM chat_overview_dirty WHERE conversation_id = ?')
    // Final snapshots supersede item deltas for their project. Keep the latest
    // final per path and collapse duplicate tool and patch notifications.
    const rebuild = db.prepare(`
      INSERT INTO chat_overview_edits
      WITH candidates AS (
        SELECT f.turn_id, t.conversation_id, f.project_path AS projectPath,
          CASE WHEN substr(f.path, 1, 1) = '/' THEN f.path ELSE rtrim(f.project_path, '/') || '/' || f.path END AS target,
          f.tool_id, f.status, f.content_hash, f.first_changed_line, f.is_binary, f.additions, f.deletions,
          f.snapshot_scope IS 'turn' AS final, f.tool_id GLOB 'turn-worktree:*' AS worktree, f.seq
        FROM json_each(?) j CROSS JOIN turns t ON t.id = j.value CROSS JOIN turn_file_changes f ON f.turn_id = t.id WHERE substr(f.project_path, 1, 1) = '/'
      ), priorities AS (
        SELECT *, MAX(final) OVER (PARTITION BY turn_id, projectPath) AS hasFinal,
          MAX(COALESCE(worktree,0)) OVER (PARTITION BY turn_id, projectPath, target, final) AS hasWorktree,
          MAX(seq) OVER (PARTITION BY turn_id, projectPath, target, final) AS latest
        FROM candidates
      ), distinct_edits AS (
        SELECT DISTINCT turn_id, conversation_id, projectPath, target, tool_id, status,
          content_hash, first_changed_line, is_binary, additions, deletions
        FROM priorities WHERE final = hasFinal AND (final = 0 OR seq = latest)
          AND (final OR COALESCE(worktree,0) = hasWorktree)
      )
      SELECT turn_id, conversation_id, target, projectPath, SUM(additions), SUM(deletions)
      FROM distinct_edits GROUP BY turn_id, projectPath, target`)
    const clear = db.prepare('DELETE FROM chat_overview_edits WHERE turn_id IN (SELECT value FROM json_each(?))')
    const done = db.prepare('DELETE FROM chat_overview_dirty WHERE turn_id IN (SELECT value FROM json_each(?))')
    this.refreshBatch = db.transaction((ids: unknown) => { clear.run(ids); rebuild.run(ids); done.run(ids) })
    const edits = (selected: boolean) => `
      WITH parent AS (
        SELECT e.target, e.turn_id AS turnId, e.project_path AS projectPath, e.additions, e.deletions,
          ${selected ? 'COALESCE(t.active_turn_index, 0)' : 'NULL'} AS turnIndex
        FROM chat_overview_edits e ${selected ? 'JOIN turns t ON t.id = e.turn_id' : ''} WHERE e.conversation_id = ? ${selected ? 'AND e.target = ?' : ''}
      ), child AS (
        SELECT j.value ->> 'target' AS target, j.value ->> 'turnId' AS turnId, j.value ->> 'projectPath' AS projectPath,
          j.value ->> 'label' AS label, j.value ->> 'additions' AS additions, j.value ->> 'deletions' AS deletions
        FROM json_each(?) j JOIN turns t ON t.request_id = j.value ->> 'owner'
        WHERE t.conversation_id = ? AND t.remote_host IS NULL ${selected ? "AND j.value ->> 'target' = ?" : ''}
          AND (j.value ->> 'followup' OR NOT EXISTS
            (SELECT 1 FROM chat_overview_edits e WHERE e.turn_id = t.id AND e.target = j.value ->> 'target'))
      )`
    this.files = db.prepare(edits(false) + `
      SELECT target, SUM(additions) AS additions, SUM(deletions) AS deletions, COUNT(DISTINCT turnId) AS reviewCount
      FROM (SELECT target, turnId, additions, deletions FROM parent UNION ALL SELECT target, turnId, additions, deletions FROM child)
      GROUP BY target ORDER BY target`)
    this.reviews = db.prepare(edits(true) + `
      SELECT target, turnId, projectPath, label, SUM(additions) AS additions, SUM(deletions) AS deletions
      FROM (SELECT target, turnId, projectPath, 'Turn ' || (turnIndex + 1) AS label, additions, deletions, turnIndex
        FROM parent UNION ALL SELECT *, NULL FROM child)
      GROUP BY target, turnId ORDER BY turnIndex IS NULL, turnIndex, turnId`)
  }
}
