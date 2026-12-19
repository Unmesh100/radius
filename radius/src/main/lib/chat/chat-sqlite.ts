import {
  openSqliteDatabase,
  type SqliteDatabaseLike,
  type StatementLike,
} from '../persistence/sqlite-database.ts'
import { radiusBrowserStatePath } from '../persistence/radius-browser-state.ts'

export type AgentChatDatabase = SqliteDatabaseLike
export type { StatementLike }

export function defaultAgentChatDbPath(): string {
  return radiusBrowserStatePath('agent-chat.sqlite')
}

export function openAgentChatDatabase(options: {
  dbPath?: string
  db?: AgentChatDatabase
} = {}): AgentChatDatabase {
  if (options.db) return openSqliteDatabase(options)
  return openSqliteDatabase({
    ...options,
    dbPath: options.dbPath ?? defaultAgentChatDbPath(),
  })
}

function hasColumn(db: AgentChatDatabase, table: string, column: string): boolean {
  return db.prepare(`PRAGMA table_info(${table})`).all()
    .some((row) => typeof (row as { name?: unknown }).name === 'string' && (row as { name: string }).name === column)
}

const TURN_FILE_CHANGE_COPY_COLUMNS = [
  'turn_id', 'seq', 'event_id', 'run_id', 'project_path', 'tool_id', 'path', 'status', 'additions', 'deletions',
  'first_changed_line', 'snapshot_scope', 'is_binary', 'created_at', 'patch', 'display_diff',
].join(', ')

// SQLite stores columns in declaration order and spills large values onto
// overflow pages; reading any column declared after a multi-page value walks
// that value's whole page chain. Keep patch/display_diff last so the diff file
// list can read metadata (and octet_length of the patches) without them.
function turnFileChangesTableDdl(table: string): string {
  return `CREATE TABLE IF NOT EXISTS ${table} (
      turn_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      event_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      project_path TEXT,
      tool_id TEXT,
      path TEXT NOT NULL,
      status TEXT NOT NULL,
      additions INTEGER NOT NULL DEFAULT 0,
      deletions INTEGER NOT NULL DEFAULT 0,
      first_changed_line INTEGER,
      snapshot_scope TEXT CHECK(snapshot_scope IN ('item', 'turn') OR snapshot_scope IS NULL),
      is_binary INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      content_hash TEXT,
      patch TEXT,
      display_diff TEXT,
      PRIMARY KEY (turn_id, seq, path),
      UNIQUE (turn_id, event_id, path)
    );`
}

/** Rebuild pre-content_hash tables, whose small columns sat after patch. */
function migrateTurnFileChangesLayout(db: AgentChatDatabase): void {
  if (hasColumn(db, 'turn_file_changes', 'content_hash')) return
  db.transaction(() => {
    // Another Radius instance sharing this database may have won the race.
    if (hasColumn(db, 'turn_file_changes', 'content_hash')) return
    db.exec(`
      DROP TABLE IF EXISTS turn_file_changes_rebuild;
      ${turnFileChangesTableDdl('turn_file_changes_rebuild')}
      INSERT INTO turn_file_changes_rebuild (${TURN_FILE_CHANGE_COPY_COLUMNS})
        SELECT ${TURN_FILE_CHANGE_COPY_COLUMNS} FROM turn_file_changes;
      DROP TABLE turn_file_changes;
      ALTER TABLE turn_file_changes_rebuild RENAME TO turn_file_changes;
    `)
  })()
}

export const SUBAGENT_THREAD_INDEX_WATERMARK = 'turn_subagent_threads.max_unindexed_event_rowid'

/**
 * turn_subagent_threads is maintained by an insert trigger, so every writer
 * (including older Radius builds sharing the database) keeps it current. Events
 * journaled before the trigger existed have rowid <= the stored watermark and
 * must still be read from their payloads.
 */
function ensureSubagentThreadIndex(db: AgentChatDatabase): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS turn_subagent_threads (
      turn_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      PRIMARY KEY (turn_id, thread_id)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS chat_schema_markers (
      name TEXT PRIMARY KEY,
      value INTEGER NOT NULL
    );
  `)
  const hasTrigger = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = 'events_index_subagent_threads'").get()
  if (hasTrigger) return
  db.transaction(() => {
    // instr() keeps ordinary tool payloads out of the JSON parser; the outer
    // CASE guarantees json_extract never sees (and never fails the insert on)
    // malformed JSON.
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS events_index_subagent_threads AFTER INSERT ON events
      WHEN NEW.kind = 'tool.completed' AND instr(NEW.payload_json, 'SubagentActivity') > 0
      BEGIN
        INSERT OR IGNORE INTO turn_subagent_threads (turn_id, thread_id)
        SELECT NEW.turn_id, thread_id FROM (
          SELECT CASE WHEN json_valid(NEW.payload_json) THEN CASE
            WHEN json_extract(NEW.payload_json, '$.payload.toolName') IN ('CodexSubagentActivity', 'ClaudeSubagentActivity')
              AND json_type(NEW.payload_json, '$.payload.args.agentThreadId') = 'text'
            THEN json_extract(NEW.payload_json, '$.payload.args.agentThreadId')
          END END AS thread_id
        )
        WHERE thread_id IS NOT NULL AND thread_id != '';
      END;
    `)
    db.prepare('INSERT OR IGNORE INTO chat_schema_markers (name, value) SELECT ?, COALESCE(MAX(rowid), 0) FROM events')
      .run(SUBAGENT_THREAD_INDEX_WATERMARK)
  })()
}

/** Highest events rowid that predates the subagent index, or null if unknown. */
export function readSubagentThreadIndexWatermark(db: AgentChatDatabase): number | null {
  const row = db.prepare('SELECT value FROM chat_schema_markers WHERE name = ?').get(SUBAGENT_THREAD_INDEX_WATERMARK) as
    | { value?: unknown }
    | undefined
  return typeof row?.value === 'number' ? row.value : null
}

export function ensureAgentChatSchema(db: AgentChatDatabase): void {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS chat_visualizations (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      path TEXT NOT NULL,
      turn_id TEXT REFERENCES turns(id) ON DELETE CASCADE,
      html TEXT NOT NULL,
      widget_state TEXT,
      design_state TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL,
      UNIQUE(conversation_id, source_id, path)
    );
    CREATE INDEX IF NOT EXISTS idx_chat_visualizations_conversation ON chat_visualizations(conversation_id);

    CREATE TABLE IF NOT EXISTS turns (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      request_id TEXT NOT NULL,
      status TEXT NOT NULL,
      model TEXT NOT NULL,
      active_turn_index INTEGER,
      created_at INTEGER NOT NULL,
      completed_at INTEGER,
      error TEXT,
      reported_run_id TEXT,
      remote_host TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_chat_turns_request_id ON turns(request_id);
    CREATE INDEX IF NOT EXISTS idx_agent_chat_turns_chronological ON turns(conversation_id, created_at DESC, id DESC);

    CREATE TABLE IF NOT EXISTS events (
      turn_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      event_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      payload_json TEXT NOT NULL,
      PRIMARY KEY (turn_id, seq),
      UNIQUE (turn_id, event_id)
    );
    CREATE INDEX IF NOT EXISTS idx_agent_chat_events_turn_seq ON events(turn_id, seq);

    CREATE TABLE IF NOT EXISTS turn_viewport_projections (
      turn_id TEXT PRIMARY KEY,
      schema_version INTEGER NOT NULL,
      event_count INTEGER NOT NULL DEFAULT 0,
      last_event_seq INTEGER NOT NULL DEFAULT 0,
      projection_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (turn_id) REFERENCES turns(id) ON DELETE CASCADE
    );

    ${turnFileChangesTableDdl('turn_file_changes')}

    CREATE TABLE IF NOT EXISTS chat_sessions (
      scope_hash TEXT NOT NULL,
      session_hash TEXT NOT NULL,
      scope_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      persistence_root_path TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      memory_mode TEXT NOT NULL DEFAULT 'enabled',
      PRIMARY KEY (scope_hash, session_hash)
    );
    CREATE INDEX IF NOT EXISTS idx_agent_chat_sessions_updated_at ON chat_sessions(updated_at);

    CREATE TABLE IF NOT EXISTS chat_messages (
      scope_hash TEXT NOT NULL,
      session_hash TEXT NOT NULL,
      ordinal INTEGER NOT NULL,
      message_id TEXT,
      role TEXT,
      message_json TEXT NOT NULL,
      PRIMARY KEY (scope_hash, session_hash, ordinal),
      FOREIGN KEY (scope_hash, session_hash)
        REFERENCES chat_sessions(scope_hash, session_hash)
        ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_agent_chat_messages_session ON chat_messages(scope_hash, session_hash, ordinal);

    CREATE TABLE IF NOT EXISTS chat_conversations (
      conversation_id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      scope_id TEXT NOT NULL,
      persistence_root_path TEXT NOT NULL,
      label TEXT NOT NULL,
      preview TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      last_used_at INTEGER NOT NULL,
      last_message_at INTEGER,
      workspace_kind TEXT NOT NULL DEFAULT 'unknown',
      project_id TEXT,
      project_path TEXT,
      project_label TEXT,
      profile_id TEXT,
      runtime_json TEXT,
      archived INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_agent_chat_conversations_updated_at
      ON chat_conversations(archived, updated_at DESC, conversation_id DESC);
    CREATE INDEX IF NOT EXISTS idx_agent_chat_conversations_scope
      ON chat_conversations(scope_id, updated_at DESC, conversation_id DESC);

    CREATE TABLE IF NOT EXISTS codex_bridge_threads (
      conversation_id TEXT PRIMARY KEY,
      codex_thread_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_agent_chat_codex_bridge_threads_updated_at
      ON codex_bridge_threads(updated_at DESC);

    CREATE TABLE IF NOT EXISTS codex_bridge_thread_homes (
      codex_thread_id TEXT PRIMARY KEY,
      home_path TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS codex_bridge_thread_recoveries (
      conversation_id TEXT PRIMARY KEY,
      source_thread_id TEXT NOT NULL,
      replacement_thread_id TEXT,
      seed_message_id TEXT,
      reason TEXT NOT NULL DEFAULT 'invalid-encrypted-content'
    );

    CREATE TABLE IF NOT EXISTS claude_code_sessions (
      conversation_id TEXT PRIMARY KEY,
      claude_session_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_agent_chat_claude_code_sessions_updated_at
      ON claude_code_sessions(updated_at DESC);

    CREATE TABLE IF NOT EXISTS antigravity_sessions (
      conversation_id TEXT NOT NULL,
      cwd TEXT NOT NULL,
      session_id TEXT NOT NULL,
      last_message_id TEXT,
      PRIMARY KEY (conversation_id, cwd)
    );
    CREATE TABLE IF NOT EXISTS acp_sessions (
      provider TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      cwd TEXT NOT NULL,
      session_id TEXT NOT NULL,
      last_message_id TEXT,
      PRIMARY KEY (provider, conversation_id, cwd)
    );
    CREATE TABLE IF NOT EXISTS cursor_agent_threads (
      conversation_id TEXT PRIMARY KEY,
      cursor_agent_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_agent_chat_cursor_agent_threads_updated_at
      ON cursor_agent_threads(updated_at DESC);
  `)
  if (!hasColumn(db, 'chat_conversations', 'runtime_json')) {
    db.transaction(() => {
      if (!hasColumn(db, 'chat_conversations', 'runtime_json')) {
        db.exec('ALTER TABLE chat_conversations ADD COLUMN runtime_json TEXT')
      }
    })()
  }
  if (!hasColumn(db, 'codex_bridge_thread_recoveries', 'reason')) {
    db.transaction(() => {
      if (!hasColumn(db, 'codex_bridge_thread_recoveries', 'reason')) {
        db.exec("ALTER TABLE codex_bridge_thread_recoveries ADD COLUMN reason TEXT NOT NULL DEFAULT 'invalid-encrypted-content'")
      }
    })()
  }
  if (!hasColumn(db, 'turn_file_changes', 'display_diff')) {
    db.exec('ALTER TABLE turn_file_changes ADD COLUMN display_diff TEXT')
  }
  if (!hasColumn(db, 'turn_file_changes', 'first_changed_line')) {
    db.exec('ALTER TABLE turn_file_changes ADD COLUMN first_changed_line INTEGER')
  }
  if (!hasColumn(db, 'turn_file_changes', 'snapshot_scope')) {
    db.exec("ALTER TABLE turn_file_changes ADD COLUMN snapshot_scope TEXT CHECK(snapshot_scope IN ('item', 'turn') OR snapshot_scope IS NULL)")
  }
  if (!hasColumn(db, 'turns', 'file_index_current')) {
    db.transaction(() => {
      if (!hasColumn(db, 'turns', 'file_index_current')) db.exec('ALTER TABLE turns ADD COLUMN file_index_current INTEGER NOT NULL DEFAULT 0')
    })()
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_chat_pending_file_index ON turns(conversation_id) WHERE file_index_current = 0;
    CREATE TABLE IF NOT EXISTS chat_overview_dirty (
      turn_id TEXT PRIMARY KEY REFERENCES turns(id) ON DELETE CASCADE, conversation_id TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_chat_overview_dirty ON chat_overview_dirty(conversation_id);
    CREATE TABLE IF NOT EXISTS chat_overview_edits (
      turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE, conversation_id TEXT NOT NULL,
      target TEXT NOT NULL, project_path TEXT NOT NULL, additions INTEGER NOT NULL, deletions INTEGER NOT NULL,
      PRIMARY KEY(turn_id, target, project_path)
    );
    CREATE INDEX IF NOT EXISTS idx_chat_overview_files ON chat_overview_edits(conversation_id, target);
    CREATE TABLE IF NOT EXISTS chat_change_versions (conversation_id TEXT PRIMARY KEY, version INTEGER NOT NULL);
    CREATE TRIGGER IF NOT EXISTS chat_changes_turn_created AFTER INSERT ON turns BEGIN
      INSERT INTO chat_change_versions VALUES (NEW.conversation_id, 1)
      ON CONFLICT(conversation_id) DO UPDATE SET version = version + 1;
    END;
    CREATE TRIGGER IF NOT EXISTS chat_changes_turn_deleted AFTER DELETE ON turns BEGIN
      INSERT INTO chat_change_versions VALUES (OLD.conversation_id, 1)
      ON CONFLICT(conversation_id) DO UPDATE SET version = version + 1;
    END;
  `)
  migrateTurnFileChangesLayout(db)
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_chat_snapshot_path ON turn_file_changes(turn_id, snapshot_scope, project_path, path, tool_id);
    CREATE INDEX IF NOT EXISTS idx_agent_chat_turn_file_changes_turn ON turn_file_changes(turn_id, seq);
    CREATE INDEX IF NOT EXISTS idx_agent_chat_turn_file_changes_project ON turn_file_changes(project_path, turn_id);
  `)
  ensureSubagentThreadIndex(db)
  if (!hasColumn(db, 'turns', 'remote_host')) {
    db.exec('ALTER TABLE turns ADD COLUMN remote_host TEXT')
  }
  if (!hasColumn(db, 'turns', 'reported_run_id')) {
    db.exec('ALTER TABLE turns ADD COLUMN reported_run_id TEXT')
  }
  if (!hasColumn(db, 'turns', 'active_turn_index')) {
    db.exec('ALTER TABLE turns ADD COLUMN active_turn_index INTEGER')
  }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_agent_chat_turns_conversation_index
    ON turns(conversation_id, active_turn_index DESC, created_at DESC, id DESC)`)
  if (!hasColumn(db, 'turn_viewport_projections', 'event_count')) {
    db.exec('ALTER TABLE turn_viewport_projections ADD COLUMN event_count INTEGER NOT NULL DEFAULT 0')
  }
  if (!hasColumn(db, 'turn_viewport_projections', 'last_event_seq')) {
    db.exec('ALTER TABLE turn_viewport_projections ADD COLUMN last_event_seq INTEGER NOT NULL DEFAULT 0')
  }
  if (!hasColumn(db, 'turn_viewport_projections', 'restoration_source_json')) {
    db.exec('ALTER TABLE turn_viewport_projections ADD COLUMN restoration_source_json TEXT')
  }
  // Databases created before memory_mode joined the base DDL got the column
  // from the (since-removed) memory pipeline's migration.
  if (!hasColumn(db, 'chat_sessions', 'memory_mode')) {
    db.exec("ALTER TABLE chat_sessions ADD COLUMN memory_mode TEXT NOT NULL DEFAULT 'enabled'")
  }
}
