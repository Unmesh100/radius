import type { CanonicalRadiusAgentEvent } from '@inspector/chat-core'
import {
  CHAT_TURN_HYDRATE_MAX_EVENT_COUNT,
  CHAT_TURN_HYDRATE_MAX_PAYLOAD_BYTES,
  CHAT_TURN_HYDRATE_MAX_RECENT_TURNS,
  CHAT_TURN_VIEWPORT_MAX_EVENT_COUNT,
  CHAT_TURN_VIEWPORT_MAX_PAYLOAD_BYTES,
  type BrowserShellChatTurnHydrateRequest,
  type BrowserShellChatTurnHydratedTurn,
  type BrowserShellChatTurnHydrateResponse,
} from '@shared/chat/contracts'
import type { ChatTurnJournal, ChatTurnEventVisitResult, ChatTurnEventVisitRecord } from './chat-turn-journal'
import {
  CHAT_TURN_VIEWPORT_PROJECTION_SCHEMA_VERSION,
  ChatTurnViewportProjector,
  parseChatTurnViewportProjection,
  type ChatTurnViewportProjection,
} from './chat-turn-viewport-projection'

/** Page reads and background projection writes use the same journal and response rules. */
export class ChatTurnHydration {
  constructor(
    private readonly journal: ChatTurnJournal,
    private readonly isActive: (turnId: string) => boolean,
  ) {}

  private hydratedTurn(
    turn: ChatTurnEventVisitRecord,
    events: CanonicalRadiusAgentEvent[],
    projection?: ChatTurnViewportProjection,
  ): BrowserShellChatTurnHydratedTurn {
    const stale = turn.status === 'running' && !this.isActive(turn.id)
    const error = stale ? turn.error ?? 'Chat turn ended before Radius recorded completion.' : turn.error
    return {
      turnId: turn.id, requestId: turn.requestId, activeTurnIndex: turn.activeTurnIndex,
      model: turn.model, createdAt: turn.createdAt, completedAt: turn.completedAt,
      status: stale ? 'failed' : turn.status, error, events,
      end: turn.end ?? (stale ? { ok: false, reason: 'error', message: error } : undefined),
      ...(projection ? {
        agentRuns: projection.agentRuns, planProgress: projection.planProgress,
        renderManifest: projection.renderManifest,
        projectionRetainedBytesEstimate: projection.retainedBytesEstimate,
      } : {}),
    }
  }

  async hydrateConversation(request: BrowserShellChatTurnHydrateRequest): Promise<BrowserShellChatTurnHydrateResponse> {
    const conversationId = request.conversationId.trim()
    if (!conversationId) return { ok: false, turns: [], error: 'Missing conversation id.' }
    const boundedPositive = (value: unknown, maximum: number): number =>
      typeof value === 'number' && Number.isFinite(value) && value > 0
        ? Math.min(maximum, Math.max(1, Math.floor(value)))
        : maximum
    const turnIndex =
      typeof request.turnIndex === 'number' && Number.isFinite(request.turnIndex)
        ? Math.max(0, Math.floor(request.turnIndex))
        : undefined
    const projectionOnly = request.projectionOnly === true && turnIndex !== undefined
    const recentTurnLimit = boundedPositive(request.recentTurnLimit, CHAT_TURN_HYDRATE_MAX_RECENT_TURNS)
    const maxEventCount = boundedPositive(
      request.maxEventCount,
      projectionOnly ? CHAT_TURN_VIEWPORT_MAX_EVENT_COUNT : CHAT_TURN_HYDRATE_MAX_EVENT_COUNT,
    )
    const maxPayloadBytes = boundedPositive(
      request.maxPayloadBytes,
      projectionOnly ? CHAT_TURN_VIEWPORT_MAX_PAYLOAD_BYTES : CHAT_TURN_HYDRATE_MAX_PAYLOAD_BYTES,
    )
    const beforeTurnIndex =
      typeof request.beforeTurnIndex === 'number' && Number.isFinite(request.beforeTurnIndex)
        ? Math.max(0, Math.floor(request.beforeTurnIndex))
        : undefined
    if (projectionOnly && turnIndex !== undefined) {
      const stored = this.journal.getStoredViewportProjection(
        conversationId,
        turnIndex,
        CHAT_TURN_VIEWPORT_PROJECTION_SCHEMA_VERSION,
      )
      const cached = stored && parseChatTurnViewportProjection(stored.projectionJson)
      const result = cached && stored
        ? { turn: stored.turn, projection: cached, eventCount: 0, payloadBytes: 0, omitted: 0 }
        : await this.project(conversationId, turnIndex, { maxEventCount, maxPayloadBytes })
      if (!result) return { ok: false, turns: [], error: 'Turn events are still pending.' }
      return {
        ok: true,
        totalTurns: this.journal.countConversationTurns(conversationId),
        hydratedEventCount: result.eventCount,
        hydratedPayloadBytes: result.payloadBytes,
        hasEarlierTurns: false,
        omittedEventCount: result.omitted,
        ...(result.turn ? { oldestHydratedTurnIndex: result.turn.activeTurnIndex } : {}),
        turns: result.turn ? [this.hydratedTurn(result.turn, [], result.projection)] : [],
      }
    }
    const page = this.journal.getConversationTurnsPage(conversationId, {
      recentTurnLimit,
      maxEventCount,
      maxPayloadBytes,
      ...(turnIndex !== undefined ? { turnIndex } : {}),
      ...(beforeTurnIndex !== undefined ? { beforeTurnIndex } : {}),
    })
    return { ok: true, ...page, turns: page.turns.map(turn => this.hydratedTurn(turn, turn.events)) }
  }

  private async project(
    conversationId: string,
    turnIndex: number,
    limits: { maxEventCount: number; maxPayloadBytes: number },
    expectedTurnId?: string,
  ) {
    const projector = new ChatTurnViewportProjector(turnIndex)
    const visit = await this.journal.visitConversationTurnEventBatches(
      conversationId, turnIndex, limits, batch => projector.applyBatch(batch),
    )
    if (visit?.pendingWrites) return null
    if (!visit?.admitted || visit.parseFailed || (expectedTurnId !== undefined && visit.turn.id !== expectedTurnId)) {
      return { turn: null, eventCount: 0, payloadBytes: 0, omitted: visit?.eventCount ?? 0 }
    }
    const projection = projector.finish()
    this.deferViewportProjectionPersistence(visit, projection)
    return { turn: visit.turn, projection, eventCount: visit.eventCount, payloadBytes: visit.payloadBytes, omitted: 0 }
  }

  private deferViewportProjectionPersistence(
    visit: ChatTurnEventVisitResult,
    projection: ChatTurnViewportProjection,
  ): void {
    const { id: turnId, activeTurnIndex: turnIndex } = visit.turn
    setImmediate(() => {
      try {
        this.journal.storeViewportProjection(
          turnId,
          CHAT_TURN_VIEWPORT_PROJECTION_SCHEMA_VERSION,
          JSON.stringify(projection),
          visit,
        )
      } catch (error) {
        console.warn('[chat-turn-service] failed to persist viewport projection:', error instanceof Error
          ? error.message
          : String(error), { turnId, turnIndex })
      }
    })
  }

  async precomputeViewportProjection(
    conversationId: string,
    turnId: string,
    turnIndex: number,
  ): Promise<void> {
    try {
      await this.project(conversationId, turnIndex, {
        maxEventCount: CHAT_TURN_VIEWPORT_MAX_EVENT_COUNT,
        maxPayloadBytes: CHAT_TURN_VIEWPORT_MAX_PAYLOAD_BYTES,
      }, turnId)
    } catch (error) {
      console.warn('[chat-turn-service] failed to precompute viewport projection:', error instanceof Error
        ? error.message
        : String(error), { turnId, turnIndex })
    }
  }
}
