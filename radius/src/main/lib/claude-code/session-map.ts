import { remoteProjectOf } from '../remote-macs/remote-project.ts'
import {
  ensureAgentChatSchema,
  openAgentChatDatabase,
  type AgentChatDatabase,
} from '@main/lib/chat/chat-sqlite.ts'

export interface ClaudeCodeSessionRecord {
  conversationId: string
  claudeSessionId: string
  createdAt: number
  updatedAt: number
}

export interface ClaudeCodePromptRecord {
  conversationId: string
  messageId: string
  messageIndex: number
  uuid: string
  cwd: string
  homePath: string
  refused: boolean
}

export class ClaudeCodeSessionStore {
  private readonly db: AgentChatDatabase

  constructor(db: AgentChatDatabase = openAgentChatDatabase()) {
    this.db = db
    ensureAgentChatSchema(this.db)
    this.db.exec(`CREATE TABLE IF NOT EXISTS claude_code_prompts (
      conversation_id TEXT NOT NULL, message_id TEXT NOT NULL, uuid TEXT NOT NULL,
      record_json TEXT NOT NULL, PRIMARY KEY(conversation_id, message_id)
    )`)
    this.db.exec('CREATE INDEX IF NOT EXISTS claude_code_prompts_uuid ON claude_code_prompts(conversation_id, uuid)')
    // Where the conversation's Claude session runs when that is not this Mac. A
    // missing row means this Mac. Harness bookkeeping, like the session id.
    this.db.exec(`CREATE TABLE IF NOT EXISTS claude_code_session_locations (
      conversation_id TEXT PRIMARY KEY, host TEXT NOT NULL, cwd TEXT NOT NULL, updated_at INTEGER NOT NULL
    )`)
  }

  getLocation(conversationId: string): { host: string; cwd: string } | null {
    const row = this.db.prepare('SELECT host, cwd FROM claude_code_session_locations WHERE conversation_id = ?')
      .get(conversationId) as { host?: unknown; cwd?: unknown } | undefined
    return typeof row?.host === 'string' && typeof row.cwd === 'string' ? { host: row.host, cwd: row.cwd } : null
  }

  getTurnRemoteHost(conversationId: string, cwd: string): string | undefined {
    // Only a new session inherits its project's Mac. A resumed session can have moved home.
    return this.getLocation(conversationId)?.host
      ?? (this.getClaudeSessionId(conversationId) ? undefined : remoteProjectOf(cwd)?.host)
  }

  setLocation(conversationId: string, location: { host: string; cwd: string } | null, now = Date.now()): void {
    if (location === null) {
      this.db.prepare('DELETE FROM claude_code_session_locations WHERE conversation_id = ?').run(conversationId)
      return
    }
    this.db.prepare(`INSERT INTO claude_code_session_locations (conversation_id, host, cwd, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(conversation_id) DO UPDATE SET host = excluded.host, cwd = excluded.cwd, updated_at = excluded.updated_at`)
      .run(conversationId, location.host, location.cwd, now)
  }

  getClaudeSessionId(conversationId: string): string | null {
    const row = this.db.prepare(`
      SELECT claude_session_id AS claudeSessionId
      FROM claude_code_sessions
      WHERE conversation_id = ?
    `).get(conversationId) as { claudeSessionId?: unknown } | undefined
    return typeof row?.claudeSessionId === 'string' && row.claudeSessionId.trim()
      ? row.claudeSessionId
      : null
  }

  savePrompt(prompt: ClaudeCodePromptRecord): void {
    this.db.prepare(`INSERT OR REPLACE INTO claude_code_prompts
      (conversation_id, message_id, uuid, record_json) VALUES (?, ?, ?, ?)`)
      .run(prompt.conversationId, prompt.messageId, prompt.uuid, JSON.stringify(prompt))
  }

  getPrompt(conversationId: string, id: string): ClaudeCodePromptRecord | null {
    const row = this.db.prepare(`SELECT record_json FROM claude_code_prompts
      WHERE conversation_id = ? AND (message_id = ? OR uuid = ?) LIMIT 1`)
      .get(conversationId, id, id) as { record_json?: string } | undefined
    return row?.record_json ? JSON.parse(row.record_json) as ClaudeCodePromptRecord : null
  }

  remapPromptUuids(conversationId: string, uuidMap: Record<string, string>): void {
    for (const [oldUuid, uuid] of Object.entries(uuidMap)) {
      const prompt = this.getPrompt(conversationId, oldUuid)
      if (prompt) this.savePrompt({ ...prompt, uuid })
    }
  }

  /** Commit the rewind before starting a replacement process, including a fresh first turn. */
  commitRefusalRetry(conversationId: string, retry: { sessionId: string | null; uuidMap?: Record<string, string> }): void {
    this.db.transaction(() => {
      if (retry.sessionId === null) {
        this.db.prepare('DELETE FROM claude_code_sessions WHERE conversation_id = ?').run(conversationId)
      } else {
        this.setClaudeSessionId(conversationId, retry.sessionId)
      }
      if (retry.uuidMap) this.remapPromptUuids(conversationId, retry.uuidMap)
    })()
  }

  setClaudeSessionId(conversationId: string, claudeSessionId: string, now = Date.now()): void {
    this.db.prepare(`
      INSERT INTO claude_code_sessions (
        conversation_id,
        claude_session_id,
        created_at,
        updated_at
      ) VALUES (?, ?, ?, ?)
      ON CONFLICT(conversation_id) DO UPDATE SET
        claude_session_id = excluded.claude_session_id,
        updated_at = excluded.updated_at
    `).run(conversationId, claudeSessionId, now, now)
  }
}

let defaultStore: ClaudeCodeSessionStore | null = null

export function getClaudeCodeSessionStore(): ClaudeCodeSessionStore {
  defaultStore ??= new ClaudeCodeSessionStore()
  return defaultStore
}
