import type { CanonicalRadiusAgentEvent } from '@inspector/chat-core'
import * as canonicalRadiusEventsModule from '../../../../../../packages/chat-core/src/agent/canonical-radius-events.ts'
import type { BrowserShellChatEndPayload } from '@shared/chat/contracts'
import {
  buildStoppedChatStatusNoticePayload,
  getStoppedChatStatusEventId,
} from '@shared/chat/stopped-turn'

function resolveModuleNamespace<T extends object>(module: T): T {
  const moduleExports = Reflect.get(module, 'module.exports')
  if (moduleExports && typeof moduleExports === 'object') return moduleExports as T
  const defaultExport = Reflect.get(module, 'default')
  if (defaultExport && typeof defaultExport === 'object') return defaultExport as T
  return module
}

const { createCanonicalRadiusAgentEvent } = resolveModuleNamespace(canonicalRadiusEventsModule)

type Listener = () => void
type TurnCompletedListener = (completion: BrowserShellRadiusTurnCompletion) => void

export interface BrowserShellRadiusTurnSnapshot {
  version: number
  scopeId: string
  sessionId: string
  activeTurnId: string | null
  activeRequestId: string | null
  activeTurnIndex: number | null
  isStreaming: boolean
  end: BrowserShellChatEndPayload | null
}

export interface BrowserShellRadiusTurnCompletion {
  scopeId: string
  sessionId: string
  conversationId: string
  projectPath: string | null
  turnId: string
  turnIndex: number
  events: CanonicalRadiusAgentEvent[]
}

// The surface owns history. Keep the active events only until the project
// change listeners receive the completed turn, even if its page detaches.
interface StoredTurn {
  conversationId: string
  projectPath: string | null
  index: number
  events: Map<string, CanonicalRadiusAgentEvent>
  lastSeq: number
  startedAt: number
}

interface SessionStore {
  snapshot: BrowserShellRadiusTurnSnapshot
  listeners: Set<Listener>
  turn: StoredTurn | null
}

export interface BeginBrowserShellRadiusTurnInput {
  scopeId: string
  sessionId: string
  turnId: string
  requestId: string
  activeTurnIndex: number
  conversationId: string
  projectPath: string | null
}

export interface ApplyBrowserShellRadiusTurnEventsInput {
  scopeId: string
  sessionId: string
  turnId: string
  events: CanonicalRadiusAgentEvent[]
}

export interface EndBrowserShellRadiusTurnInput {
  scopeId: string
  sessionId: string
  turnId: string
  end: BrowserShellChatEndPayload
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now()
}

function appendEvents(turn: StoredTurn, events: CanonicalRadiusAgentEvent[]) {
  for (const event of events) {
    if (turn.events.has(event.eventId)) continue
    turn.events.set(event.eventId, event)
    turn.lastSeq = Math.max(turn.lastSeq, event.seq)
  }
}

function createEmptySnapshot(scopeId: string, sessionId: string): BrowserShellRadiusTurnSnapshot {
  return {
    version: 0,
    scopeId,
    sessionId,
    activeTurnId: null,
    activeRequestId: null,
    activeTurnIndex: null,
    isStreaming: false,
    end: null,
  }
}

class BrowserShellRadiusTurnStore {
  private readonly sessions = new Map<string, SessionStore>()
  private readonly turnCompletedListeners = new Set<TurnCompletedListener>()

  subscribeTurnCompleted(listener: TurnCompletedListener): () => void {
    this.turnCompletedListeners.add(listener)
    return () => this.turnCompletedListeners.delete(listener)
  }

  subscribe(scopeId: string, sessionId: string, listener: Listener): () => void {
    const session = this.getOrCreateSession(scopeId, sessionId)
    session.listeners.add(listener)
    return () => {
      session.listeners.delete(listener)
      this.releaseIdleSession(session)
    }
  }

  getSnapshot(scopeId: string, sessionId: string): BrowserShellRadiusTurnSnapshot {
    return this.sessions.get(this.getKey(scopeId, sessionId))?.snapshot ?? createEmptySnapshot(scopeId, sessionId)
  }

  beginTurn(input: BeginBrowserShellRadiusTurnInput): void {
    const session = this.getOrCreateSession(input.scopeId, input.sessionId)
    session.turn = {
      conversationId: input.conversationId, projectPath: input.projectPath,
      index: input.activeTurnIndex, events: new Map(), lastSeq: 0, startedAt: nowMs(),
    }
    this.publish(session, {
      activeTurnId: input.turnId, activeRequestId: input.requestId, activeTurnIndex: input.activeTurnIndex,
      isStreaming: true, end: null,
    })
  }

  applyEvents(input: ApplyBrowserShellRadiusTurnEventsInput): void {
    const session = this.sessions.get(this.getKey(input.scopeId, input.sessionId))
    if (session?.snapshot.activeTurnId !== input.turnId) return
    if (session.turn) appendEvents(session.turn, input.events)
  }

  endTurn(input: EndBrowserShellRadiusTurnInput): void {
    const { scopeId, sessionId, turnId, end } = input
    const session = this.sessions.get(this.getKey(scopeId, sessionId))
    if (session?.snapshot.activeTurnId !== turnId) return
    const turn = session.turn
    session.turn = null
    this.publish(session, {
      activeTurnId: null, activeRequestId: null, activeTurnIndex: null,
      isStreaming: false, end,
    })
    this.releaseIdleSession(session)
    if (!turn || !this.turnCompletedListeners.size) return
    const completion = {
      scopeId, sessionId, turnId, conversationId: turn.conversationId, projectPath: turn.projectPath,
      turnIndex: turn.index, events: [...turn.events.values()].sort((a, b) => a.seq - b.seq),
    }
    for (const listener of this.turnCompletedListeners) {
      try {
        listener(completion)
      } catch (error) {
        console.warn('[browser-shell:radius-turn-store] completed-turn listener failed:',
          error instanceof Error ? error.message : String(error))
      }
    }
  }

  markActiveTurnStopped(scopeId: string, sessionId: string): void {
    const session = this.sessions.get(this.getKey(scopeId, sessionId))
    const turnId = session?.snapshot.activeTurnId
    if (!session?.turn || !turnId) return
    const turn = session.turn
    const durationMs = Math.max(0, Math.round(nowMs() - turn.startedAt))
    appendEvents(turn, [createCanonicalRadiusAgentEvent({
      conversationId: turn.conversationId, turnId, seq: Math.max(2, turn.lastSeq + 1),
      eventId: getStoppedChatStatusEventId(turnId), kind: 'system.notice', status: 'cancelled',
      source: 'pi', runId: turn.events.values().next().value?.runId ?? turnId,
      payload: { ...buildStoppedChatStatusNoticePayload(durationMs) },
    })])
    this.endTurn({ scopeId, sessionId, turnId, end: { ok: false, reason: 'aborted', durationMs } })
  }

  resetSession(scopeId: string, sessionId: string): void {
    const session = this.sessions.get(this.getKey(scopeId, sessionId))
    if (!session) return
    session.turn = null
    this.publish(session, createEmptySnapshot(scopeId, sessionId))
    this.releaseIdleSession(session)
  }

  private getKey(scopeId: string, sessionId: string): string {
    return JSON.stringify([scopeId, sessionId])
  }

  private getOrCreateSession(scopeId: string, sessionId: string): SessionStore {
    const key = this.getKey(scopeId, sessionId)
    let session = this.sessions.get(key)
    if (!session) {
      session = { snapshot: createEmptySnapshot(scopeId, sessionId), turn: null, listeners: new Set() }
      this.sessions.set(key, session)
    }
    return session
  }

  private releaseIdleSession(session: SessionStore): void {
    const { activeTurnId, scopeId, sessionId } = session.snapshot
    if (session.listeners.size || activeTurnId) return
    const key = this.getKey(scopeId, sessionId)
    if (this.sessions.get(key) === session) this.sessions.delete(key)
  }

  private publish(session: SessionStore, update: Partial<BrowserShellRadiusTurnSnapshot>): void {
    session.snapshot = { ...session.snapshot, ...update, version: session.snapshot.version + 1 }
    for (const listener of session.listeners) listener()
  }
}

export const browserShellRadiusTurnStore = new BrowserShellRadiusTurnStore()
