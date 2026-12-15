/**
 * StreamingSessionService - Manages chat streaming outside of React lifecycle
 * 
 * This service handles:
 * - HTTP streaming via native fetch + ReadableStream
 * - SSE parsing compatible with Vercel AI SDK format
 * - State management independent of React components
 * - Cross-instance synchronization via ChatSyncBus
 * 
 * Key benefits:
 * - Streaming continues even when components unmount
 * - Multiple components can subscribe to the same session
 * - State is preserved across component lifecycles
 */

import type {
  BrowserChatPageAttachmentSnapshot,
  BrowserPageAttachmentDescriptor,
  BrowserShellSurfaceMode,
  BrowserTabAttachmentDescriptor,
  ChatAttachment,
  ChatMessageLike,
  ChatRequest,
  ChatTelemetry,
  ChatTransport,
  HostCapabilities,
  MessageBuilder,
  TitleGenerator,
  UIMessageChunk,
} from '@inspector/contracts'
import { noopChatTelemetry, noopTitleGenerator } from '@inspector/contracts'
import { ChatSyncBus as DefaultChatSyncBus, type ChatSyncBusImpl } from './ChatSyncBus'
import { generateInstanceId, getSessionKey } from './ids'
import { notifyListeners } from './listeners'
import { parseSSEStream } from './sse'
import { getActiveUserTurnIndex, isSteeringUserMessage } from './chat-turns'
import {
  createContextWindowManager,
  ConversationSummarizer,
  ImageStripper,
  truncateOldToolResults,
  TokenCounterService,
  type ContextWindowState,
  type ConversationSummary,
} from './context'
import type { AgentContextEvent } from './agent/types'
import { createLogger } from '@inspector/logger'
import { CheckpointRefStore } from './CheckpointRefStore'
import { getAgentErrorDetails } from './agent-error'

/** Input to message-builder calls. Apps can extend metadata. */
export interface MessageInput<TMetadata = unknown> {
  text: string
  metadata?: TMetadata
}

const log = createLogger('chat')

// ============================================================================
// Types
// ============================================================================

export type StreamingSessionStatus = 'ready' | 'preflighting' | 'submitted' | 'streaming' | 'error'

export type StreamingSessionLifecyclePhase = 'idle' | 'preflighting' | 'submitted' | 'streaming' | 'error'

export interface StreamingSessionLifecycle {
  phase: StreamingSessionLifecyclePhase
  kind: 'send' | 'resubmit' | null
  activeTurnIndex: number | null
}

/** Time-to-first-token metrics for the current assistant turn (renderer `performance.now()`). */
export interface StreamingSessionTtftMetrics {
  sendTimestamp: number
  firstChunkTimestamp: number | null
  ttftMs: number | null
}

export interface StreamingSessionState<TMessage = ChatMessageLike> {
  messages: TMessage[]
  /** Local publication only. The prefix is valid against exactly one prior revision. */
  messageChange?: { revision: number; previous?: number; start: number }
  isStreaming: boolean
  error: Error | null
  status: StreamingSessionStatus
  lifecycle: StreamingSessionLifecycle
  /** Populated during an active send; reset on each new message */
  ttftMetrics: StreamingSessionTtftMetrics | null
  /** Monotonic counter bumped when checkpoint refs change; used to trigger persistence saves */
  checkpointRefsVersion: number
}

export interface StreamingSession<TMessage = ChatMessageLike> {
  id: string
  scopeId: string
  /** Optional on-disk filesystem cwd hint, distinct from the logical scope. */
  cwdPath?: string
  state: StreamingSessionState<TMessage>
  listeners: Set<StreamingSessionListener<TMessage>>
  abortController: AbortController | null
  originId: string
  /** Timestamp when current stream started (for duration tracking) */
  streamStartTime: number | null
  /** Context window manager for this session */
  contextManager: ReturnType<typeof createContextWindowManager>
  /** Current context window state (for UI) */
  contextState: ContextWindowState | null
  /** Provider/runtime-authoritative context state, preferred for UI when available */
  providerContextState: ContextWindowState | null
  /** Current conversation summary if any */
  conversationSummary: ConversationSummary | null
  /** Flag to prevent concurrent compactions */
  isCompacting: boolean
  /** Checkpoint refs keyed by user message ID */
  checkpointRefs: CheckpointRefStore
  /**
   * User messages injected mid-turn (e.g. a steer) via injectUserMessage. The
   * streaming loop rebuilds session.state.messages from a frozen snapshot each
   * flush, which would clobber a plain append; these are merged back in on every
   * flush so they survive and persist. Empty for normal sends — a no-op then.
   */
  injectedUserMessages?: TMessage[]
}

export type StreamingSessionListener<TMessage = ChatMessageLike> = (
  state: StreamingSessionState<TMessage>,
) => void

export interface SendMessageOptions<TMessage = ChatMessageLike> {
  /** When true, the message enters a preflighting phase before submission */
  preflight?: boolean
  /** Explicit filesystem cwd for this chat run. Once set, the session reuses it. */
  cwdPath?: string
  body?: {
    model?: string
    provider?: string
    credentialSource?: string
    intelligenceLevel?: string
    speed?: string
    mentionContexts?: Array<{ path: string; label?: string; startLine?: number; endLine?: number }>
    attachments?: ChatAttachment[]
    /** @deprecated Prefer `attachments`; retained for image-provider compatibility. */
    imageAttachments?: ChatAttachment[]
    /** Current browser URL the user is viewing (e.g., localhost:3000/blog) */
    browserUrl?: string
    /** Active/focused browser tab metadata from the Radius window */
    currentBrowserTab?: { tabId: string; title: string; url: string; favicon?: string }
    /** Browser tabs currently visible in the user's active browser view/split */
    visibleBrowserTabs?: Array<{ tabId: string; title: string; url: string; favicon?: string }>
    /** Stable browser-view/TabSlot context for the current sidechat */
    browserViewContext?: {
      id: string
      slotId?: string
      focusedBrowserTabId?: number | null
      visibleBrowserTabIds?: number[]
    }
    /** Other open browser tabs visible in the same Radius window */
    openBrowserTabs?: Array<{ tabId: string; title: string; url: string; favicon?: string }>
    /** Surface that submitted the message: full chat page, sidechat, newtab, etc. */
    surfaceMode?: BrowserShellSurfaceMode
    /** User-visible page cards attached to this turn, including internal pages. */
    attachedPages?: BrowserPageAttachmentDescriptor[]
    /** Message snapshots for attached internal Radius chat pages. */
    attachedChatPages?: BrowserChatPageAttachmentSnapshot<TMessage>[]
    /**
     * Tab attachment descriptors (unresolved). Sent from the chat
     * composer when the user @-mentions a tab/tab-group/all-tabs chip;
     * the host runtime resolves them via its content-fetch pipeline
     * before the prompt is built.
     */
    tabAttachments?: BrowserTabAttachmentDescriptor[]
    /** Whether a dev server is currently running */
    devServerRunning?: boolean
    /** URL of the running dev server */
    devServerUrl?: string
    /** Subfolder path in a monorepo context */
    monorepoSubfolder?: string
    /** Execution mode for the backing agent runtime */
    agentExecutionMode?: 'project' | 'no-project-browsing'
  }
}

export interface SendMessageWithPreflightOptions<TMessage = ChatMessageLike>
  extends Omit<SendMessageOptions<TMessage>, 'preflight'> {
  baseMessages?: TMessage[]
  kind?: 'send' | 'resubmit'
  preflight?: () => Promise<void>
  rollbackMessagesOnError?: TMessage[]
  /** Called once the transport accepts the request and exposes its response stream. */
  onAccepted?: () => void
  /** Used when the workspace was just restored to a known checkpoint (resubmit-with-revert).
   *  If creating a fresh checkpoint fails, this ref is stored as the undo point instead. */
  fallbackCheckpointRef?: string
}

// ============================================================================
// Service Implementation
// ============================================================================

// Batching configuration
const BATCH_INTERVAL_MS = 16 // ~60fps, batch updates within animation frames
const MAX_BATCH_SIZE = 50 // Force flush if batch gets too large
const STOP_WAIT_TIMEOUT_MS = 5000
const STOP_WAIT_INTERVAL_MS = 100

function createIdleLifecycle(): StreamingSessionLifecycle {
  return {
    phase: 'idle',
    kind: null,
    activeTurnIndex: null,
  }
}

export interface StreamingSessionServiceOptions<
  TMessage extends ChatMessageLike = ChatMessageLike,
  TMetadata = unknown,
> {
  transport: ChatTransport<ChatRequest<TMessage, TMetadata>, TMessage, TMetadata>
  hostCapabilities: HostCapabilities
  messageBuilder: MessageBuilder<TMessage, TMetadata>
  telemetry?: ChatTelemetry
  titleGenerator?: TitleGenerator
  syncBus?: ChatSyncBusImpl
}

class StreamingSessionServiceImpl<
  TMessage extends ChatMessageLike = ChatMessageLike,
  TMetadata = unknown,
> {
  private sessions = new Map<string, StreamingSession<TMessage>>()
  private syncUnsubscribers = new Map<string, () => void>()
  private transport: ChatTransport<ChatRequest<TMessage, TMetadata>, TMessage, TMetadata>
  private hostCapabilities: HostCapabilities
  private messageBuilder: MessageBuilder<TMessage, TMetadata>
  private telemetry: ChatTelemetry
  private titleGenerator: TitleGenerator
  private syncBus: ChatSyncBusImpl

  // Unique across sessions, including a cleared and re-created session.
  private nextMessageRevision = 1

  constructor(options: StreamingSessionServiceOptions<TMessage, TMetadata>) {
    this.transport = options.transport
    this.hostCapabilities = options.hostCapabilities
    this.messageBuilder = options.messageBuilder
    this.telemetry = options.telemetry ?? noopChatTelemetry
    this.titleGenerator = options.titleGenerator ?? noopTitleGenerator
    this.syncBus = (options.syncBus ?? DefaultChatSyncBus) as ChatSyncBusImpl
  }

  private getKey(scopeId: string, sessionId: string): string {
    return getSessionKey(scopeId, sessionId)
  }

  setTransport(
    transport: ChatTransport<ChatRequest<TMessage, TMetadata>, TMessage, TMetadata>,
  ): void {
    this.transport = transport
  }

  setHostCapabilities(hostCapabilities: HostCapabilities): void {
    this.hostCapabilities = hostCapabilities
  }

  setMessageBuilder(messageBuilder: MessageBuilder<TMessage, TMetadata>): void {
    this.messageBuilder = messageBuilder
  }

  setTelemetry(telemetry: ChatTelemetry): void {
    this.telemetry = telemetry
  }

  setTitleGenerator(titleGenerator: TitleGenerator): void {
    this.titleGenerator = titleGenerator
  }

  private normalizeCwdPath(cwdPath?: string): string | undefined {
    const trimmed = cwdPath?.trim()
    return trimmed || undefined
  }

  private seedSessionCwdPath(
    session: StreamingSession<TMessage>,
    cwdPath?: string,
    options?: { allowOverride?: boolean },
  ): void {
    const normalized = this.normalizeCwdPath(cwdPath)
    if (normalized) {
      if (!session.cwdPath || options?.allowOverride) {
        session.cwdPath = normalized
      }
    } else if (!session.cwdPath && session.scopeId.startsWith('/')) {
      session.cwdPath = session.scopeId
    }
  }

  private async ensureSessionCwdPath(session: StreamingSession<TMessage>): Promise<string | undefined> {
    this.seedSessionCwdPath(session)

    if (session.cwdPath) {
      return session.cwdPath
    }

    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const getDefaultCwd = (this.hostCapabilities as any).getDefaultCwd
      if (typeof getDefaultCwd === 'function') {
        const defaultCwd = await getDefaultCwd.call(this.hostCapabilities)
        const normalized = this.normalizeCwdPath(defaultCwd ?? undefined)
        if (normalized) {
          session.cwdPath = normalized
          return normalized
        }
      }
    } catch (error) {
      log.warn('[StreamingSessionService] Failed to resolve default cwd:', error)
    }

    return undefined
  }

  /**
   * Get or create a streaming session
   */
  getOrCreateSession(scopeId: string, sessionId: string, cwdPath?: string): StreamingSession<TMessage> {
    const key = this.getKey(scopeId, sessionId)

    let session = this.sessions.get(key)
    if (!session) {
      session = this.createSession(scopeId, sessionId)
      this.sessions.set(key, session)
      this.setupSyncListener(key, session)
    }

    this.seedSessionCwdPath(session, cwdPath, {
      allowOverride: session.state.messages.length === 0 && !session.state.isStreaming,
    })

    return session
  }

  /**
   * Get an existing session
   */
  getSession(scopeId: string, sessionId: string): StreamingSession<TMessage> | undefined {
    return this.sessions.get(this.getKey(scopeId, sessionId))
  }

  private createSession(scopeId: string, sessionId: string): StreamingSession<TMessage> {
    return {
      id: sessionId,
      scopeId,
      cwdPath: scopeId.startsWith('/') ? scopeId : undefined,
      state: {
        messages: [],
        isStreaming: false,
        error: null,
        status: 'ready',
        lifecycle: createIdleLifecycle(),
        ttftMetrics: null,
        checkpointRefsVersion: 0,
      },
      listeners: new Set(),
      abortController: null,
      originId: generateInstanceId(),
      streamStartTime: null,
      contextManager: createContextWindowManager(),
      contextState: null,
      providerContextState: null,
      conversationSummary: null,
      isCompacting: false,
      checkpointRefs: new CheckpointRefStore(),
    }
  }

  private setupSyncListener(key: string, session: StreamingSession<TMessage>): void {
    const unsubscribe = this.syncBus.subscribe(session.id, (payload) => {
      // Skip updates from ourselves
      if (payload.originId === session.originId) return

      let stateChanged = false
      const newState = { ...session.state }

      if (payload.messages !== undefined) {
        newState.messages = payload.messages as unknown as TMessage[]
        newState.messageChange = { revision: this.nextMessageRevision++, start: 0 }
        stateChanged = true
      }

      if (payload.isStreaming !== undefined) {
        newState.isStreaming = payload.isStreaming
        stateChanged = true
      }

      if (payload.status !== undefined) {
        newState.status = payload.status
        stateChanged = true
      }

      if (payload.lifecycle !== undefined) {
        newState.lifecycle = payload.lifecycle
        stateChanged = true
      }

      if (payload.error !== undefined) {
        newState.error = payload.error
        if (payload.error) newState.status = 'error'
        stateChanged = true
      }

      if (payload.ttftMetrics !== undefined) {
        newState.ttftMetrics = payload.ttftMetrics
        stateChanged = true
      }

      if (stateChanged) {
        session.state = newState
        this.notifyListeners(session)
      }
    })

    this.syncUnsubscribers.set(key, unsubscribe)
  }

  /**
   * Subscribe to state changes
   */
  subscribe(
    scopeId: string,
    sessionId: string,
    listener: StreamingSessionListener<TMessage>,
    cwdPath?: string,
  ): () => void {
    const session = this.getOrCreateSession(scopeId, sessionId, cwdPath)
    session.listeners.add(listener)

    // Immediately call with current state
    listener(session.state)

    return () => {
      session.listeners.delete(listener)
      
      // Don't cleanup session even when no listeners - streaming may continue
      // Sessions are only cleaned up explicitly or after inactivity
    }
  }

  private notifyListeners(session: StreamingSession<TMessage>): void {
    notifyListeners(session.listeners, session.state, '[StreamingSessionService]')
  }

  private broadcastState(session: StreamingSession<TMessage>, update: Partial<StreamingSessionState<TMessage>>): void {
    this.syncBus.emit(session.id, {
      originId: session.originId,
      // ChatSyncBus is currently typed for ChatMessageLike; the engine's
      // generic TMessage degrades through the wire-side SyncBus.
      messages: update.messages as unknown as ChatMessageLike[] | undefined,
      isStreaming: update.isStreaming,
      status: update.status,
      lifecycle: update.lifecycle,
      error: update.error,
      ttftMetrics: update.ttftMetrics,
    })
  }

  private updateState(
    session: StreamingSession<TMessage>,
    update: Partial<StreamingSessionState<TMessage>>,
    start = 0,
  ): void {
    if (update.messages) {
      update.messageChange = {
        revision: this.nextMessageRevision++,
        previous: session.state.messageChange?.revision,
        start,
      }
    }
    session.state = { ...session.state, ...update }
    if (update.ttftMetrics !== undefined) this.telemetry.onTtftUpdate?.(session.state.ttftMetrics)
    this.notifyListeners(session)
    this.broadcastState(session, update)
  }

  /**
   * Notify telemetry that the stream completed. Hosts may choose to play a
   * sound, vibrate, etc. — this engine no longer touches localStorage or
   * platform audio APIs directly.
   */
  private playCompletionSoundIfEnabled(): void {
    this.telemetry.playCompletionSound?.()
  }

  /**
   * Set messages directly (for history loading)
   */
  setMessages(scopeId: string, sessionId: string, messages: TMessage[]): void {
    const session = this.getSession(scopeId, sessionId)
    if (!session) return

    this.updateState(session, { messages })

    // Update context tracking - skip compaction during history loading
    // Compaction should only run after the user sends a message and stream completes
    this.updateContextState(session, messages, { skipCompaction: true })
  }

  /**
   * Inject a user message into a conversation while a turn is streaming (e.g. a
   * steer). Unlike setMessages, the message is tracked so the streaming rebuild
   * cannot clobber it (see processChunkStream) and it
   * persists with the conversation on stream end. This is the durable, service-
   * owned home for a mid-turn user message — parallel to sendMessage's optimistic
   * user-message add, but for an already-running turn.
   */
  injectUserMessage(scopeId: string, sessionId: string, input: MessageInput): TMessage | null {
    const session = this.getSession(scopeId, sessionId)
    if (!session) return null
    const userMessage = this.messageBuilder.createUserMessage({
      text: input.text,
      metadata: input.metadata as TMetadata | undefined,
    })
    session.injectedUserMessages = [...(session.injectedUserMessages ?? []), userMessage]
    this.updateState(session, { messages: [...session.state.messages, userMessage] }, session.state.messages.length)
    return userMessage
  }

  /**
   * Update context window state for a session
   * Automatically triggers compaction when needed (unless skipCompaction is true)
   */
  private updateContextState(
    session: StreamingSession<TMessage>,
    messages: TMessage[],
    options?: { skipCompaction?: boolean }
  ): void {
    try {
      // Internal Radius helpers (contextManager, ImageStripper, etc.) are
      // typed against ChatMessageLike. They'll be parameterized in a future
      // chunk; for now we cast at the boundary.
      const inspectorMessages = messages as unknown as ChatMessageLike[]
      const state = session.contextManager.updateFromMessages(inspectorMessages)
      session.contextState = state
      
      // Auto-compact when needed and not already compacting
      // Skip compaction during initial load or model changes (only compact after stream completes)
      if (!options?.skipCompaction && state.messagesToCompact > 0 && !session.isCompacting) {
        const usagePercent = (100 - state.percentageRemaining).toFixed(1)
        log.info(
          `[context-window] 📦 Compaction starting for session ${session.id.slice(0, 8)}...: ` +
          `${usagePercent}% usage, will compact ${state.messagesToCompact} of ${inspectorMessages.length} messages`
        )
        // Fire and forget - compaction runs in background
        this.performCompaction(session, messages).catch(error => {
          log.warn('[StreamingSessionService] Compaction failed:', error)
        })
      }
    } catch (error) {
      log.warn('[StreamingSessionService] Failed to update context state:', error)
    }
  }

  private toFiniteContextNumber(value: unknown): number | undefined {
    if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
    return value >= 0 ? value : undefined
  }

  private applyProviderContextEvent(
    session: StreamingSession<TMessage>,
    event: AgentContextEvent,
  ): void {
    const usedTokens = this.toFiniteContextNumber(event.usedTokens)
    const maxTokens = this.toFiniteContextNumber(event.maxTokens)
    const inputTokens = this.toFiniteContextNumber(event.inputTokens)
    const outputTokens = this.toFiniteContextNumber(event.outputTokens)
    const cachedTokens = this.toFiniteContextNumber(event.cachedTokens)

    // Per-call usage is useful telemetry, but it is not enough to draw an
    // accurate context-window indicator. Only promote provider state when Pi
    // reports actual context usage or a context limit.
    if (usedTokens === undefined && maxTokens === undefined) return

    const fallbackState = session.contextState ?? session.contextManager.getState()
    const tokenLimit = Math.max(1, Math.round(maxTokens ?? fallbackState.tokenLimit))
    const tokensUsed = Math.max(0, Math.round(usedTokens ?? fallbackState.tokensUsed))
    const percentageRemaining = Math.max(0, Math.min(100, 100 - (tokensUsed / tokenLimit) * 100))

    const providerState: ContextWindowState = {
      ...fallbackState,
      tokensUsed,
      tokenLimit,
      percentageRemaining,
      source: 'provider',
      updatedAtMs: event.timestampMs ?? Date.now(),
      ...(inputTokens === undefined ? {} : { inputTokens: Math.round(inputTokens) }),
      ...(outputTokens === undefined ? {} : { outputTokens: Math.round(outputTokens) }),
      ...(cachedTokens === undefined ? {} : { cachedTokens: Math.round(cachedTokens) }),
    }

    session.providerContextState = providerState
    session.contextState = providerState
  }

  /**
   * Perform context compaction by summarizing older messages
   */
  private async performCompaction(session: StreamingSession<TMessage>, messages: TMessage[]): Promise<void> {
    if (session.isCompacting) {
      return // Already compacting
    }
    
    session.isCompacting = true
    
    try {
      // Internal Radius helpers expect ChatMessageLike; cast at boundary.
      const inspectorMessages = messages as unknown as ChatMessageLike[]
      const messagesToSummarize = session.contextManager.getMessagesToSummarize(inspectorMessages)

      if (messagesToSummarize.length === 0) {
        return
      }
      
      // Calculate context usage for summarization options
      const state = session.contextManager.getState()
      const contextUsagePercent = 100 - state.percentageRemaining
      const isFirstCompaction = !session.conversationSummary
      
      const lastSummarizedId = messagesToSummarize[messagesToSummarize.length - 1].id
      const lastSummarizedIndex = inspectorMessages.findIndex(message => message.id === lastSummarizedId)
      const firstMessageAfterSummaryId = inspectorMessages[lastSummarizedIndex + 1]?.id ?? lastSummarizedId

      // Generate summary
      const summary = await ConversationSummarizer.generateSummary(
        messagesToSummarize,
        {
          trigger: 'automatic',
          contextUsagePercent,
          messageCount: inspectorMessages.length,
          isFirstCompaction,
          firstMessageAfterSummaryId,
        }
      )
      
      // Apply summary to context manager
      session.contextManager.applySummary(summary)
      
      // Store summary for persistence
      session.conversationSummary = summary
      
      // Recalculate context state with the summary applied
      // This will now count only effective (post-summary) messages + summary tokens
      const newState = session.contextManager.updateFromMessages(inspectorMessages)
      session.contextState = newState
      session.providerContextState = null
      
      log.info(
        '[StreamingSessionService] Compaction completed:',
        `summarized ${messagesToSummarize.length} messages,`,
        `new context usage: ${(100 - newState.percentageRemaining).toFixed(1)}%`
      )
      
      // Notify listeners that context state has changed (including new summary)
      // This triggers React to re-save chat history with the summary included
      this.notifyListeners(session)
      
    } finally {
      session.isCompacting = false
    }
  }

  /**
   * Prepare messages for API by applying context optimizations:
   * 1. Apply summary truncation (skip already-summarized messages)
   * 2. Strip images from older messages
   * 3. Truncate tool results in older messages
   * 
   * This keeps full history locally but sends an optimized version to the API.
   */
  prepareMessagesForApi(
    scopeId: string,
    sessionId: string,
    messages?: TMessage[]
  ): TMessage[] {
    const session = this.getSession(scopeId, sessionId)
    if (!session) {
      return messages ?? []
    }
    
    const inputMessages = messages ?? session.state.messages
    if (inputMessages.length === 0) {
      return []
    }
    
    const originalCount = inputMessages.length
    // Internal helpers expect ChatMessageLike; cast at boundary.
    const inspectorInput = inputMessages as unknown as ChatMessageLike[]

    // 1. Apply summary truncation (get messages after the summary point)
    let prepared = session.contextManager.getMessagesForApi(inspectorInput)
    const afterSummaryCount = prepared.length
    const summarizedCount = originalCount - afterSummaryCount

    // 2. Strip images from older messages
    const { messages: strippedMessages, result: strippingResult } = ImageStripper.stripImages(prepared)
    prepared = strippedMessages

    // 3. Truncate tool results in older messages
    prepared = truncateOldToolResults(prepared)
    
    // Log summary of all optimizations
    const optimizations: string[] = []
    if (summarizedCount > 0) {
      optimizations.push(`${summarizedCount} messages summarized`)
    }
    if (strippingResult.strippedCount > 0) {
      optimizations.push(`${strippingResult.strippedCount} images stripped (~${strippingResult.tokensRecovered} tokens)`)
    }
    
    if (optimizations.length > 0) {
      log.info(
        `[context-window] 📤 Prepared ${prepared.length}/${originalCount} messages for API: ` +
        optimizations.join(', ')
      )
    }

    return prepared as unknown as TMessage[]
  }

  /**
   * Get a checkpoint ref for a specific user message
   */
  getCheckpointRef(scopeId: string, sessionId: string, messageId: string): string | undefined {
    const session = this.getSession(scopeId, sessionId)
    return session?.checkpointRefs.getForMessage(messageId)
  }

  /**
   * Get the CheckpointRefStore for a session (for getLatest/getOldest calls)
   */
  getCheckpointRefStore(scopeId: string, sessionId: string): CheckpointRefStore | undefined {
    return this.getSession(scopeId, sessionId)?.checkpointRefs
  }

  /**
   * Backfill a checkpoint ref for a user message in a loaded conversation
   * that has no checkpoint refs. Creates a checkpoint for the current filesystem
   * state so old conversations get undo/revert capability.
   */
  backfillCheckpoint(scopeId: string, sessionId: string, messageId: string): void {
    const session = this.getSession(scopeId, sessionId)
    if (!session || !this.hostCapabilities.createCheckpoint) return
    if (session.checkpointRefs.has(messageId)) return

    const cwdPath = session.cwdPath ?? (scopeId.startsWith('/') ? scopeId : undefined)
    this.hostCapabilities.createCheckpoint(scopeId, cwdPath)
      .then((ref) => {
        if (ref && !session.checkpointRefs.has(messageId)) {
          session.checkpointRefs.set(messageId, ref)
          this.updateState(session, { checkpointRefsVersion: session.checkpointRefs.version })
          log.info('[StreamingSessionService] Backfilled checkpoint ref for loaded conversation', { sessionId, messageId, ref })
        }
      })
      .catch((err) => {
        log.warn('[StreamingSessionService] Failed to backfill checkpoint', err)
      })
  }

  /**
   * Get context window state for a session
   */
  getContextState(scopeId: string, sessionId: string): ContextWindowState | null {
    const session = this.getSession(scopeId, sessionId)
    return session?.providerContextState ?? session?.contextState ?? null
  }

  /**
   * Get conversation summary for a session
   */
  getConversationSummary(scopeId: string, sessionId: string): ConversationSummary | null {
    const session = this.getSession(scopeId, sessionId)
    return session?.conversationSummary ?? null
  }

  /**
   * Set the model for context limit calculations
   */
  setModel(scopeId: string, sessionId: string, modelId: string): void {
    const session = this.getSession(scopeId, sessionId)
    if (!session) return
    
    session.contextManager.setModel(modelId)
    session.providerContextState = null
    
    // Recalculate context state with new limit - skip compaction during model change
    // Compaction should only run after the user sends a message and stream completes
    if (session.state.messages.length > 0) {
      this.updateContextState(session, session.state.messages, { skipCompaction: true })
      this.notifyListeners(session)
    }
  }

  /**
   * Load context data from persistence
   */
  loadContextData(
    scopeId: string,
    sessionId: string,
    data: {
      contextWindowState?: ContextWindowState
      latestConversationSummary?: ConversationSummary
      checkpointRefs?: Record<string, string>
    },
    messages?: TMessage[],
  ): void {
    // Use getOrCreateSession so context data can be loaded before setMessages
    const session = this.getOrCreateSession(scopeId, sessionId)
    
    if (data.contextWindowState) {
      session.contextState = data.contextWindowState
      session.providerContextState = data.contextWindowState.source === 'provider' ? data.contextWindowState : null
    }
    if (data.latestConversationSummary) {
      session.conversationSummary = data.latestConversationSummary
      session.contextManager.applySummary(data.latestConversationSummary)
    }
    if (data.checkpointRefs) {
      session.checkpointRefs.hydrate(data.checkpointRefs)
    }
    if (messages) {
      session.checkpointRefs.migrateFromLegacyMessages(messages as unknown as ChatMessageLike[])
    }
    const refsVersion = session.checkpointRefs.version
    if (refsVersion !== session.state.checkpointRefsVersion) {
      this.updateState(session, { checkpointRefsVersion: refsVersion })
    }
  }

  /**
   * Get data for persistence including context state
   */
  getDataForPersistence(scopeId: string, sessionId: string): {
    contextWindowState?: ContextWindowState
    latestConversationSummary?: ConversationSummary
    checkpointRefs?: Record<string, string>
  } {
    const session = this.getSession(scopeId, sessionId)
    if (!session) return {}
    
    const serializedRefs = session.checkpointRefs.serialize()
    return {
      contextWindowState: this.getContextState(scopeId, sessionId) ?? undefined,
      latestConversationSummary: session.conversationSummary ?? undefined,
      checkpointRefs: Object.keys(serializedRefs).length > 0 ? serializedRefs : undefined,
    }
  }

  /**
   * Send a message and start streaming
   */
  async sendMessage(
    scopeId: string,
    sessionId: string,
    input: MessageInput,
    options?: SendMessageOptions<TMessage>,
    cwdPath?: string,
  ): Promise<void> {
    const { preflight: _preflight, cwdPath: optionsCwdPath, ...rest } = options ?? {}
    await this.sendMessageWithPreflight(scopeId, sessionId, input, {
      ...rest,
      kind: 'send',
    }, optionsCwdPath ?? cwdPath)
  }

  async sendMessageWithPreflight(
    scopeId: string,
    sessionId: string,
    input: MessageInput,
    options?: SendMessageWithPreflightOptions<TMessage>,
    cwdPath?: string,
  ): Promise<void> {
    const session = this.getOrCreateSession(scopeId, sessionId, options?.cwdPath ?? cwdPath)
    // Prior turn's injected (steer) messages are already baked into
    // session.state.messages; reset the tracking list so it stays bounded.
    session.injectedUserMessages = []
    const baseMessages = options?.baseMessages ?? session.state.messages
    const rollbackMessagesOnError = options?.rollbackMessagesOnError
    const lifecycleKind = options?.kind ?? (options?.baseMessages ? 'resubmit' : 'send')
    const replacedMessage = lifecycleKind === 'resubmit'
      ? (rollbackMessagesOnError ?? session.state.messages)[baseMessages.length]
      : undefined
    const replacesMessageId = replacedMessage?.id

    await this.stopActiveRunForRestart(scopeId, sessionId, session)

    // Create abort controller for this request
    const abortController = new AbortController()
    session.abortController = abortController

    // Add user message immediately for instant UI feedback
    const userMessage = this.messageBuilder.createUserMessage({
      text: input.text,
      metadata: input.metadata as TMetadata | undefined,
    })
    // An edit replaces the original turn, including any gaps occupied by
    // background turns. Keep its assigned index before numbering the shortened
    // transcript; the replacement still gets a fresh message and turn identity.
    const replacedTurnIndex = (replacedMessage?.metadata as { activeTurnIndex?: unknown } | undefined)?.activeTurnIndex
    if (replacedMessage?.role === 'user' && !isSteeringUserMessage(replacedMessage)
      && typeof replacedTurnIndex === 'number' && Number.isFinite(replacedTurnIndex)) {
      userMessage.metadata = {
        ...(userMessage.metadata as Record<string, unknown> | undefined),
        activeTurnIndex: Math.max(0, Math.floor(replacedTurnIndex)),
      }
    }
    let messagesWithUser = [...baseMessages, userMessage]
    let activeTurnIndex = this.getUserTurnIndex(messagesWithUser)
    session.providerContextState = null
    this.updateContextState(session, messagesWithUser, { skipCompaction: true })
    const setLifecyclePhase = (phase: Exclude<StreamingSessionLifecyclePhase, 'idle'>) => {
      const statusByPhase: Record<Exclude<StreamingSessionLifecyclePhase, 'idle'>, StreamingSessionStatus> = {
        preflighting: 'preflighting',
        submitted: 'submitted',
        streaming: 'streaming',
        error: 'error',
      }
      this.updateState(session, {
        isStreaming: phase !== 'error',
        status: statusByPhase[phase],
        lifecycle: {
          phase,
          kind: lifecycleKind,
          activeTurnIndex,
        },
      })
    }

    // Notify telemetry: message sent
    this.telemetry.onMessageSent?.({
      sessionId,
      messageLength: input.text.length,
      hasAttachments: Boolean(options?.body?.attachments?.length || options?.body?.imageAttachments?.length),
      hasMentions: Boolean(options?.body?.mentionContexts?.length),
      model: options?.body?.model,
      provider: options?.body?.provider,
      messageContent: input.text,
    })

    await this.telemetry.startRun?.({
      sessionKey: this.getKey(scopeId, sessionId),
      sessionId,
      prompt: input.text,
      model: options?.body?.model,
      provider: options?.body?.provider,
    })

    const sendTimestamp =
      typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : Date.now()

    this.updateState(session, {
      messages: messagesWithUser,
      error: null,
      isStreaming: true,
      status: options?.preflight ? 'preflighting' : 'submitted',
      lifecycle: {
        phase: options?.preflight ? 'preflighting' : 'submitted',
        kind: lifecycleKind,
        activeTurnIndex,
      },
      ttftMetrics: {
        sendTimestamp,
        firstChunkTimestamp: null,
        ttftMs: null,
      },
    }, baseMessages === session.state.messages ? baseMessages.length : 0)

    // Generate title immediately when first user message is sent (don't wait for response)
    this.maybeGenerateTitleAsync(session, messagesWithUser)

    try {
      if (options?.preflight) {
        await options.preflight()
        setLifecyclePhase('submitted')
      }

      // Fire checkpoint creation in background — don't block the fetch for TTFT optimization.
      // The ref is stored on the session's CheckpointRefStore (not message metadata) so there
      // is no mutation race with processStream's batched flushes.
      // After storing, updateState({}) triggers a React re-render so the undo button appears.
      const resolvedCwdPath = await this.ensureSessionCwdPath(session)
      if (resolvedCwdPath && this.hostCapabilities.createCheckpoint) {
        const fallback = options?.fallbackCheckpointRef
        this.hostCapabilities.createCheckpoint(scopeId, resolvedCwdPath)
          .then((ref) => {
            if (ref) {
              session.checkpointRefs.set(userMessage.id, ref)
              this.updateState(session, { checkpointRefsVersion: session.checkpointRefs.version })
              this.telemetry.onCheckpointStored?.({ sessionId })
            } else if (fallback) {
              session.checkpointRefs.set(userMessage.id, fallback)
              this.updateState(session, { checkpointRefsVersion: session.checkpointRefs.version })
              this.telemetry.onCheckpointStored?.({ sessionId, source: 'fallback' })
            } else {
              this.telemetry.onCheckpointReturnedNull?.({ sessionId, messageId: userMessage.id })
            }
          })
          .catch((err) => {
            if (fallback) {
              session.checkpointRefs.set(userMessage.id, fallback)
              this.updateState(session, { checkpointRefsVersion: session.checkpointRefs.version })
              this.telemetry.onCheckpointStored?.({ sessionId, source: 'fallback' })
            } else {
              this.telemetry.onCheckpointFailed?.({ sessionId, error: err })
            }
          })
      }

      const preparedMessages = this.prepareMessagesForApi(scopeId, sessionId, messagesWithUser)
      const summaryMessage = session.conversationSummary
        ? (ConversationSummarizer.createSummaryMessage(session.conversationSummary) as TMessage)
        : null
      const apiMessages = summaryMessage ? [summaryMessage, ...preparedMessages] : preparedMessages
      const historyMessages = messagesWithUser

      const request: ChatRequest<TMessage, TMetadata> = {
        id: sessionId,
        scopeId,
        cwdPath: resolvedCwdPath,
        messages: apiMessages,
        historyMessages,
        model: options?.body?.model,
        provider: options?.body?.provider,
        activeTurnIndex: activeTurnIndex ?? undefined,
        ...(lifecycleKind === 'resubmit' ? { restartPolicy: 'replace-active' as const } : {}),
        ...(replacesMessageId ? { replacesMessageId } : {}),
        mentionContexts: options?.body?.mentionContexts,
        attachments: options?.body?.attachments,
        imageAttachments: options?.body?.imageAttachments,
        browserUrl: options?.body?.browserUrl,
        currentBrowserTab: options?.body?.currentBrowserTab,
        visibleBrowserTabs: options?.body?.visibleBrowserTabs,
        browserViewContext: options?.body?.browserViewContext,
        openBrowserTabs: options?.body?.openBrowserTabs,
        surfaceMode: options?.body?.surfaceMode,
        attachedPages: options?.body?.attachedPages,
        attachedChatPages: options?.body?.attachedChatPages,
        tabAttachments: options?.body?.tabAttachments,
        devServerRunning: options?.body?.devServerRunning,
        devServerUrl: options?.body?.devServerUrl,
        monorepoSubfolder: options?.body?.monorepoSubfolder,
        agentExecutionMode: options?.body?.agentExecutionMode,
      }

      // Start streaming and record start time for duration tracking
      session.streamStartTime = Date.now()
      setLifecyclePhase('streaming')

      if (typeof this.transport.sendEvents === 'function') {
        const chunks = await this.transport.sendEvents(request, {
          signal: abortController.signal,
          onTurnAssigned: (id, turnId, index) => {
            if (session.abortController !== abortController || userMessage.id !== id) return
            const position = session.state.messages.findIndex(message => message.id === id)
            if (position < 0) return
            activeTurnIndex = index
            const messages = session.state.messages.slice()
            const current = messages[position]
            messages[position] = { ...current, metadata: { ...current.metadata, turnId, activeTurnIndex } }
            // Injected steers belong to the published state, but are reconciled
            // separately when the provider starts streaming.
            messagesWithUser = session.state.messages === messagesWithUser
              ? messages : [...baseMessages, messages[position]]
            this.updateState(session, {
              messages, lifecycle: { ...session.state.lifecycle, activeTurnIndex },
            }, position)
          },
        })
        options?.onAccepted?.()
        await this.processChunkStream(
          session,
          chunks,
          messagesWithUser,
          () => session.abortController === abortController,
        )
      } else {
        const response = await this.transport.send(request, { signal: abortController.signal })

        if (!response.ok) {
          throw new Error(`HTTP ${response.status}: ${response.statusText}`)
        }

        if (!response.body) {
          throw new Error('Response body is null')
        }

        options?.onAccepted?.()
        await this.processStream(
          session,
          response.body.getReader(),
          messagesWithUser,
          () => session.abortController === abortController,
        )
      }

    } catch (error) {
      // Don't report abort errors (already tracked in stop() or when new message aborts)
      if (error instanceof Error && error.name === 'AbortError') {
        return
      }

      if (session.abortController !== abortController) {
        return
      }

      // Notify telemetry: streaming failed
      const details = getAgentErrorDetails(error)
      const errorMessage = details.message ?? 'The agent stopped without providing an error message.'
      const errorType = details.type ?? 'Error'
      const sessionError = error instanceof Error ? error : new Error(errorMessage)
      if (!(error instanceof Error)) sessionError.name = errorType
      const reported = error instanceof Error && 'reportedRunId' in error && typeof error.reportedRunId === 'string'
        ? { reportedRunId: error.reportedRunId } : {}
      this.telemetry.onStreamingFailed?.({
        ...reported,
        sessionId,
        errorType,
        errorMessage,
        errorCode: details.code,
        model: options?.body?.model,
        provider: options?.body?.provider,
        durationBeforeFailMs: session.streamStartTime
          ? Date.now() - session.streamStartTime
          : undefined,
      })
      void this.telemetry.errorRun?.({
        ...reported,
        sessionKey: this.getKey(scopeId, sessionId),
        message: errorMessage,
        errorType,
        errorCode: details.code,
        model: options?.body?.model,
        provider: options?.body?.provider,
      })

      this.updateState(session, {
        ...(rollbackMessagesOnError ? { messages: rollbackMessagesOnError } : {}),
        isStreaming: false,
        status: 'error',
        lifecycle: {
          phase: 'error',
          kind: lifecycleKind,
          activeTurnIndex,
        },
        error: sessionError,
      })
      if (rollbackMessagesOnError || options?.preflight) {
        throw error
      }
    } finally {
      if (session.abortController === abortController) {
        session.abortController = null
      }
      session.streamStartTime = null
    }
  }

  private getUserTurnIndex(messages: TMessage[]): number | null {
    return getActiveUserTurnIndex(messages)
  }

  private async stopActiveRunForRestart(
    scopeId: string,
    sessionId: string,
    session: StreamingSession<TMessage>,
  ): Promise<void> {
    if (!session.abortController) {
      return
    }

    this.stop(scopeId, sessionId)

    const stopWaitStartedAt = Date.now()
    while (session.abortController && Date.now() - stopWaitStartedAt < STOP_WAIT_TIMEOUT_MS) {
      await new Promise((resolve) => setTimeout(resolve, STOP_WAIT_INTERVAL_MS))
    }
  }

  private async processStream(
    session: StreamingSession<TMessage>,
    reader: ReadableStreamDefaultReader<Uint8Array>,
    initialMessages: TMessage[],
    isCurrentRun: () => boolean = () => true,
  ): Promise<void> {
    await this.processChunkStream(session, parseSSEStream(reader), initialMessages, isCurrentRun)
  }

  private async processChunkStream(
    session: StreamingSession<TMessage>,
    chunks: AsyncIterable<UIMessageChunk<TMessage, TMetadata>>,
    initialMessages: TMessage[],
    isCurrentRun: () => boolean = () => true,
  ): Promise<void> {
    // Only this run writes the working array. Publish once per batch, so
    // neither a superseded timer nor another turn can flush this run's edits.
    const currentMessages = initialMessages.slice()
    let published = initialMessages
    let injected: TMessage[] | undefined
    let missing: TMessage[] = []
    let timer: ReturnType<typeof setTimeout> | undefined
    let firstChanged = Infinity
    let batchSize = 0
    let assistantMessage: TMessage | null = null
    let currentTextSegment: { id: string; text: string } | null = null
    let messageMetadata: TMetadata | undefined

    // Helper to ensure assistant message exists
    const ensureAssistantMessage = (): TMessage => {
      if (!assistantMessage) {
        assistantMessage = this.messageBuilder.createAssistantMessage()
        if (messageMetadata) {
          assistantMessage.metadata = messageMetadata
        }
      }
      return assistantMessage
    }

    const flush = () => {
      clearTimeout(timer)
      timer = undefined
      if (!batchSize || !isCurrentRun()) return
      // A restore, replacement or injected message can change the base
      // between chunks. Fall back to a complete publication in that case.
      const start = session.state.messages === published ? firstChanged : 0
      const messages = currentMessages.slice()
      for (let i = firstChanged; i < messages.length; i++) {
        const message = messages[i]
        if (assistantMessage && message.parts === assistantMessage.parts) {
          // Keep the working prefix detached too. An appended message can
          // move the writer past this row before the next publication.
          messages[i] = { ...message, parts: message.parts.slice() }
          currentMessages[i] = messages[i]
        }
      }
      // Steers are appended outside the provider stream. Their identities
      // only need reconciling when a steer or a provider message is added.
      if (injected !== session.injectedUserMessages) {
        injected = session.injectedUserMessages
        missing = injected?.filter(entry => entry.id === undefined || !currentMessages.some(m => m.id === entry.id)) ?? []
      }
      for (const message of missing) messages.push(message)
      published = messages
      batchSize = 0
      firstChanged = Infinity
      this.updateState(session, { messages: published }, start)
    }
    const schedule = (index: number) => {
      firstChanged = Math.min(firstChanged, index)
      if (++batchSize >= MAX_BATCH_SIZE) flush()
      else timer ??= setTimeout(flush, BATCH_INTERVAL_MS)
    }
    const updateMessagesWithAssistant = () => {
      if (!assistantMessage) return
      const index = currentMessages.at(-1)?.role === 'assistant' ? currentMessages.length - 1 : currentMessages.length
      currentMessages[index] = { ...assistantMessage }
      schedule(index)
    }

    try {
      for await (const chunk of chunks) {
        if (!isCurrentRun()) {
          return
        }
        const chunkType = chunk.type

        // Handle data-* types (agent events, thinking, status, etc.)
        // e.g., 'data-normalizedAgentEvent' for pre-normalized agent events
        if (chunkType.startsWith('data-')) {
          const dataChunk = chunk as { type: `data-${string}`; id?: string; data: unknown }
          if (chunkType === 'data-retractedTextSegments') {
            const ids = (dataChunk.data as { ids?: unknown } | undefined)?.ids
            const currentAssistant = assistantMessage as TMessage | null
            if (Array.isArray(ids) && currentAssistant) {
              const removed = new Set(ids.filter((id): id is string => typeof id === 'string'))
              currentAssistant.parts = currentAssistant.parts.filter((part) => part.type !== 'text' || !removed.has((part as { id?: string }).id ?? ''))
              if (currentTextSegment && removed.has(currentTextSegment.id)) currentTextSegment = null
              updateMessagesWithAssistant()
            }
            continue
          }

          if (chunkType === 'data-normalizedAgentEvent' && dataChunk.data) {
            const event = dataChunk.data as Record<string, unknown>
            const sessionKey = this.getKey(session.scopeId, session.id)

            if (typeof event.__adapter === 'string') {
              this.telemetry.onAdapterDetected?.({ sessionKey, adapter: event.__adapter })
            }

            if (event.type === 'context') {
              this.applyProviderContextEvent(session, event as unknown as AgentContextEvent)
            }

            if (event.type === 'tool_call') {
              const subtype = event.subtype as string
              if (subtype === 'started' || subtype === 'pending') {
                this.telemetry.onToolCallStarted?.({ sessionKey, callId: event.callId as string })
              } else if (subtype === 'completed') {
                this.telemetry.onToolCallCompleted?.({
                  sessionKey,
                  callId: event.callId as string,
                  toolName: event.toolName as string,
                  args: event.args as Record<string, unknown> | undefined,
                  result: event.result,
                })
              }
            }
          }

          ensureAssistantMessage()
          
          // Add data part to assistant message - preserve the full type
          assistantMessage!.parts.push({
            type: chunkType, // Keep the full 'data-*' type
            data: dataChunk.data,
          } as any)

          updateMessagesWithAssistant()
          continue
        }

        // Handle standard chunk types
        switch (chunkType) {
          case 'start':
            messageMetadata = (chunk as unknown as { messageMetadata?: TMetadata }).messageMetadata
            break

          case 'text-start':
            currentTextSegment = { id: (chunk as { id: string }).id, text: '' }
            break

          case 'text-delta': {
            const textDeltaChunk = chunk as { id: string; delta: string }
            if (currentTextSegment && currentTextSegment.id === textDeltaChunk.id) {
              currentTextSegment.text += textDeltaChunk.delta
            } else {
              // Handle delta without explicit start
              currentTextSegment = { id: textDeltaChunk.id, text: textDeltaChunk.delta }
            }

            const m = session.state.ttftMetrics
            if (m && m.firstChunkTimestamp === null) {
              const firstChunkTimestamp =
                typeof performance !== 'undefined' && typeof performance.now === 'function'
                  ? performance.now()
                  : Date.now()
              if (isCurrentRun()) {
                this.updateState(session, {
                  ttftMetrics: {
                    ...m,
                    firstChunkTimestamp,
                    ttftMs: firstChunkTimestamp - m.sendTimestamp,
                  },
                })
              }
            }

            ensureAssistantMessage()

            // Update assistant message parts - include id so we can find and update this part
            const textPartIndex = assistantMessage!.parts.findIndex(
              p => p.type === 'text' && (p as any).id === textDeltaChunk.id
            )
            
            if (textPartIndex >= 0) {
              assistantMessage!.parts[textPartIndex] = {
                type: 'text',
                text: currentTextSegment.text,
                id: textDeltaChunk.id, // Preserve id for subsequent deltas
              } as any
            } else {
              assistantMessage!.parts.push({
                type: 'text',
                text: currentTextSegment.text,
                id: textDeltaChunk.id, // Include id so we can find this part for subsequent deltas
              } as any)
            }

            updateMessagesWithAssistant()
            break
          }

          case 'text-end':
            currentTextSegment = null
            break

          case 'message-metadata': {
            const metaChunk = chunk as unknown as { messageMetadata: TMetadata }
            messageMetadata = { ...messageMetadata, ...metaChunk.messageMetadata } as TMetadata
            if (assistantMessage) {
              const msg = assistantMessage as TMessage
              msg.metadata = { ...msg.metadata, ...messageMetadata } as TMetadata
              updateMessagesWithAssistant()
            }
            break
          }

          case 'append-message': {
            const appendChunk = chunk as unknown as { message: TMessage }
            flush()
            if (appendChunk.message.role === 'user') {
              assistantMessage = null
              currentTextSegment = null
            }
            currentMessages.push(appendChunk.message)
            injected = undefined
            schedule(currentMessages.length - 1)
            break
          }

          case 'update-message': {
            const updateChunk = chunk as unknown as { message: Partial<TMessage> & { id: string } }
            const msgIndex = currentMessages.findIndex(m => m.id === updateChunk.message.id)
            if (msgIndex >= 0) {
              TokenCounterService.invalidateCache(updateChunk.message.id)
              currentMessages[msgIndex] = { ...currentMessages[msgIndex], ...updateChunk.message }
              schedule(msgIndex)
              // An authoritative turn assignment has to survive a stop or
              // transport error before the next batched text publication.
              if (typeof updateChunk.message.metadata?.activeTurnIndex === 'number') flush()
            }
            break
          }

          case 'finish': {
            // Stream completed successfully
            const finishMeta = (chunk as unknown as { messageMetadata?: TMetadata }).messageMetadata
            if (finishMeta && assistantMessage) {
              const msg = assistantMessage as TMessage
              msg.metadata = {
                ...msg.metadata,
                ...finishMeta,
              } as TMetadata
              updateMessagesWithAssistant()
            }
            break
          }

          case 'error': {
            const errorChunk = chunk as { errorText: string }
            throw new Error(errorChunk.errorText)
          }

          default:
            // Unknown chunk type
        }
      }

      flush()
      if (!isCurrentRun()) {
        return
      }
      
      // Update context state after stream completes
      this.updateContextState(session, currentMessages)
      
      // Notify telemetry: streaming completed
      this.telemetry.onStreamingCompleted?.({
        sessionId: session.id,
        messageCount: currentMessages.length,
      })

      // TS can't track mutations through the ensureAssistantMessage() closure,
      // so it narrows assistantMessage to `never` here. Cast to reset narrowing.
      const completedMessage = assistantMessage as TMessage | null
      const textFromTextParts = completedMessage?.parts
        ?.filter(p => p.type === 'text')
        ?.map(p => (p as { text: string }).text)
        ?.join('') ?? ''
      const assistantEventParts = completedMessage?.parts?.filter(
        (p) =>
          p.type === 'data-normalizedAgentEvent' && (p as { data?: { type?: string } }).data?.type === 'assistant'
      ) ?? []
      const finalTextBySegment = new Map<string, string>()
      const deltaTextBySegment = new Map<string, string[]>()
      for (const p of assistantEventParts) {
        const data = (p as { data?: { text?: string; modelCallId?: string; isFinal?: boolean } }).data
        const segmentKey = data?.modelCallId ?? '_default'
        if (!data?.text) continue
        if (data.isFinal) {
          finalTextBySegment.set(segmentKey, data.text)
        } else {
          const arr = deltaTextBySegment.get(segmentKey) ?? []
          arr.push(data.text)
          deltaTextBySegment.set(segmentKey, arr)
        }
      }
      const allSegmentKeys = new Set([...finalTextBySegment.keys(), ...deltaTextBySegment.keys()])
      const textFromAgentEvents = [...allSegmentKeys]
        .map(key => finalTextBySegment.get(key) ?? (deltaTextBySegment.get(key) ?? []).join(''))
        .join('')
      const responseText = textFromTextParts || textFromAgentEvents
      const sessionKey = this.getKey(session.scopeId, session.id)
      // Engine reads a structural subset of metadata for telemetry. Hosts that
      // include these fields get richer reporting; others see undefined.
      const meta = messageMetadata as
        | undefined
        | {
            tokenUsage?: { inputTokens?: number; outputTokens?: number; cachedTokens?: number }
            model?: string
            provider?: string
          }
      if (meta?.tokenUsage) {
        this.telemetry.onTokenUsage?.({
          sessionKey,
          inputTokens: meta.tokenUsage.inputTokens,
          outputTokens: meta.tokenUsage.outputTokens,
          cachedTokens: meta.tokenUsage.cachedTokens,
        })
      }
      void this.telemetry.endRun?.({
        sessionKey,
        response: responseText,
        model: meta?.model,
        provider: meta?.provider,
      })

      // Play notification sound if enabled
      this.playCompletionSoundIfEnabled()

      // Generate title for the chat if this is the first message exchange
      // Only trigger when we have exactly 2 messages (user + assistant)
      this.maybeGenerateTitleAsync(session, currentMessages)

      // Stream completed
      this.updateState(session, {
        isStreaming: false,
        status: 'ready',
        lifecycle: createIdleLifecycle(),
      })
    } finally {
      // An error can skip the final publication above. flush() clears the
      // timer and checks ownership before publishing the pending batch.
      if (timer !== undefined) flush()
    }
  }

  /**
   * Stop streaming for a session
   */
  stop(scopeId: string, sessionId: string, cwdPath?: string): void {
    const session = this.getSession(scopeId, sessionId)
    if (!session) return

    this.seedSessionCwdPath(session, cwdPath)

    if (session.abortController) {
      // Notify telemetry: user-initiated cancellation
      this.telemetry.onStreamingCancelled?.({
        sessionId,
        reason: 'user_abort',
        durationBeforeCancelMs: session.streamStartTime
          ? Date.now() - session.streamStartTime
          : undefined,
      })
      this.telemetry.cancelRun?.({ sessionKey: this.getKey(scopeId, sessionId) })
      session.abortController.abort()
      session.abortController = null
      session.streamStartTime = null
    }
    
    if (this.hostCapabilities.abortRun) {
      this.hostCapabilities.abortRun(scopeId, sessionId, session.cwdPath).catch((error: unknown) => {
        log.warn('[StreamingSessionService] Failed to abort host runtime session:', error)
      })
    }

    this.updateState(session, {
      isStreaming: false,
      status: 'ready',
      lifecycle: createIdleLifecycle(),
    })
  }

  /**
   * Clear error for a session
   */
  clearError(scopeId: string, sessionId: string): void {
    const session = this.getSession(scopeId, sessionId)
    if (!session) return

    if (session.state.error) {
      this.updateState(session, {
        error: null,
        status: session.state.isStreaming ? session.state.status : 'ready',
        lifecycle: session.state.isStreaming
          ? session.state.lifecycle
          : createIdleLifecycle(),
      })
    }
  }

  /**
   * Check if a session is streaming
   */
  isStreaming(scopeId: string, sessionId: string): boolean {
    return this.getSession(scopeId, sessionId)?.state.isStreaming ?? false
  }

  /**
   * Generate a semantic title for the chat session based on the first user message.
   * This runs asynchronously and doesn't block the chat flow. The injected
   * `titleGenerator` is responsible for caching and listener notifications.
   */
  private maybeGenerateTitleAsync(session: StreamingSession<TMessage>, messages: TMessage[]): void {
    // Only generate title on first message exchange (2 messages: user + assistant response)
    // or when there's no title yet but messages exist
    const userMessages = messages.filter(m => m.role === 'user')

    // Skip if no user messages or title already generated
    if (userMessages.length === 0) return
    if (this.titleGenerator.getTitle(session.id)) return
    if (this.titleGenerator.isGenerating(session.id)) return

    // Only generate on the first user message to avoid regenerating on every exchange
    if (userMessages.length > 1) return

    // Get the first user message text
    const firstUserMessage = userMessages[0]
    const textParts = (firstUserMessage.parts ?? []).filter(
      (part): part is { type: 'text'; text: string } =>
        part?.type === 'text' && typeof (part as { text?: unknown }).text === 'string',
    )
    const userMessageText = textParts.map(p => p.text).join(' ').trim()

    // Skip if no meaningful text content
    if (!userMessageText || userMessageText.length < 3) return

    // Fire and forget - title generation shouldn't block the UI
    this.titleGenerator.generateTitle(session.id, { userMessage: userMessageText })
      .catch(error => {
        log.warn('[StreamingSessionService] Title generation failed:', error)
      })
  }

  /**
   * Get messages for a session
   */
  getMessages(scopeId: string, sessionId: string): TMessage[] {
    return this.getSession(scopeId, sessionId)?.state.messages ?? []
  }

  /**
   * Clear all sessions (for testing)
   */
  clear(): void {
    // Abort all streams
    for (const session of this.sessions.values()) {
      if (session.abortController) {
        session.abortController.abort()
        session.abortController = null
      }
    }

    // Cleanup sync subscriptions
    for (const unsubscribe of this.syncUnsubscribers.values()) {
      unsubscribe()
    }

    this.syncUnsubscribers.clear()
    this.sessions.clear()
  }
}

// Export class. Singletons are constructed by hosts (app, browser-shell)
// with their own transport / persistence / telemetry / title-generator wiring.
export { StreamingSessionServiceImpl }
