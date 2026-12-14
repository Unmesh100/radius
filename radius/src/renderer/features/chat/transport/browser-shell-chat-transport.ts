import { startChatSubmissionTrace } from '@renderer/lib/observability/chat-submission-trace'
import type { ChatMessage, ChatRequest, ChatTransport, UIMessageChunk } from '@inspector/contracts'
import {
  radiusAgentEventObserverRegistry,
  type CanonicalRadiusAgentEvent,
} from '@inspector/chat-core'
import type {
  BrowserShellChatEndPayload,
  BrowserShellRuntimeSelection,
} from '@shared/chat/contracts'

import { getBrowserShellChatContext } from '../host/browser-shell-chat-context-registry'
import { browserShellRadiusTurnStore } from '../host/browser-shell-radius-turn-store'
import { scheduleCoalesced } from '../lib/coalesced-schedule'
import { setUnthrottledInterval } from '../lib/unthrottled-interval'
import { debugChatSend, warnChatSend } from '../debug/chat-send-debug-log'
import { debugHarnessSelection, warnHarnessSelection } from '../debug/harness-selection-debug-log'
import { capabilitiesForRuntimeProvider } from '../runtime/browser-shell-runtime-provider-data'
import { isPiCodexIntelligenceLevel, isPiCodexSpeed } from '@shared/pi/codex-runtime-settings'
import {
  resolveBrowserShellRuntimeSelection,
  runtimeSelectionForProviderExecution,
} from '../runtime/browser-shell-runtime-selection'
import { resolveChatRequestActiveTurnIndex } from './chat-turn-index'
import { observeBrowserShellChatTurn } from './browser-shell-chat-turn-subscription'

interface AsyncChunkQueue<T> {
  push(chunk: T): void
  finish(): void
  fail(error: Error): void
  iterable: AsyncIterable<T>
}

function createAsyncChunkQueue<T>(): AsyncChunkQueue<T> {
  const chunks: T[] = []
  const waiters: Array<() => void> = []
  let readIndex = 0
  let finished = false
  let failure: Error | null = null

  const wake = () => {
    const pending = waiters.splice(0, waiters.length)
    for (const waiter of pending) waiter()
  }

  return {
    push(chunk) {
      if (finished || failure) return
      chunks.push(chunk)
      wake()
    },
    finish() {
      if (finished || failure) return
      finished = true
      wake()
    },
    fail(error) {
      if (finished || failure) return
      failure = error
      wake()
    },
    iterable: {
      async *[Symbol.asyncIterator]() {
        while (true) {
          if (readIndex < chunks.length) {
            yield chunks[readIndex++] as T
            if (readIndex > 512 && readIndex * 2 > chunks.length) {
              chunks.splice(0, readIndex)
              readIndex = 0
            }
            continue
          }
          if (failure) throw failure
          if (finished) return
          await new Promise<void>((resolve) => waiters.push(resolve))
        }
      },
    },
  }
}

function encodeSseChunk(chunk: UIMessageChunk<ChatMessage>): Uint8Array {
  return new TextEncoder().encode(`data: ${JSON.stringify(chunk)}\n\n`)
}

function buildResponseFromChunks(chunks: AsyncIterable<UIMessageChunk<ChatMessage>>): Response {
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for await (const chunk of chunks) {
          controller.enqueue(encodeSseChunk(chunk))
        }
        controller.close()
      } catch (error) {
        controller.error(error)
      }
    },
  })
  return new Response(body, {
    status: 200,
    statusText: 'OK',
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
  })
}

function extractChatTitle(request: ChatRequest<ChatMessage>): string | undefined {
  for (const message of request.messages ?? []) {
    if (message.role !== 'user') continue
    const text = (message.parts ?? [])
      .filter(
        (part): part is { type: 'text'; text: string } =>
          (part as { type?: unknown })?.type === 'text' &&
          typeof (part as { text?: unknown })?.text === 'string',
      )
      .map((part) => part.text)
      .join(' ')
      .trim()
    if (text) return text.slice(0, 80)
  }
  return undefined
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now()
}

function elapsedSince(startedAt: number): number {
  return Math.round(nowMs() - startedAt)
}

function summarizeRequestMessages(request: ChatRequest<ChatMessage>): Record<string, unknown> {
  const messages = request.messages ?? []
  const lastMessage = messages[messages.length - 1]
  const textLength = (lastMessage?.parts ?? []).reduce((total, part) => {
    if (!part || typeof part !== 'object') return total
    const typed = part as { type?: unknown; text?: unknown }
    return total + (typed.type === 'text' && typeof typed.text === 'string' ? typed.text.length : 0)
  }, 0)
  return {
    messageCount: messages.length,
    lastRole: lastMessage?.role ?? null,
    lastTextLength: textLength,
  }
}

function summarizeEventBatch(events: CanonicalRadiusAgentEvent[]): Record<string, unknown> {
  return {
    eventCount: events.length,
    firstSeq: events[0]?.seq ?? null,
    lastSeq: events[events.length - 1]?.seq ?? null,
    kinds: [...new Set(events.map((event) => event.kind))].slice(0, 8),
  }
}

function createAbortError(): Error {
  const error = new Error('Aborted')
  error.name = 'AbortError'
  return error
}

const TURN_RESUME_POLL_INTERVAL_MS = 2_000
type BrowserShellTransportContext = NonNullable<ReturnType<typeof getBrowserShellChatContext>>

function effectiveRuntimeForRequest(
  request: ChatRequest<ChatMessage>,
  context: BrowserShellTransportContext,
): BrowserShellRuntimeSelection {
  if (
    !request.provider
    && !request.model
    && !request.credentialSource
    && !request.intelligenceLevel
    && !request.speed
    && !request.agentExecutionMode
  ) {
    return context.runtime
  }

  const runtime = resolveBrowserShellRuntimeSelection({
    patch: {
      ...context.runtime,
      ...(request.provider ? { provider: request.provider } : {}),
      ...(request.model ? { model: request.model } : {}),
      ...(request.credentialSource ? { credentialSource: request.credentialSource } : {}),
      ...(isPiCodexIntelligenceLevel(request.intelligenceLevel) ? { intelligenceLevel: request.intelligenceLevel } : {}),
      ...(isPiCodexSpeed(request.speed) ? { speed: request.speed } : {}),
      ...(request.agentExecutionMode ? { agentExecutionMode: request.agentExecutionMode } : {}),
    },
  })

  if (
    runtime.provider !== context.runtime.provider
    || runtime.model !== context.runtime.model
    || runtime.credentialSource !== context.runtime.credentialSource
  ) {
    debugHarnessSelection('chat-transport:runtime-from-request', {
      conversationId: context.identity.conversationId,
      sessionId: context.identity.sessionId,
      scopeId: context.identity.scopeId,
      contextProvider: context.runtime.provider,
      contextModel: context.runtime.model,
      requestProvider: request.provider ?? null,
      requestModel: request.model ?? null,
      effectiveProvider: runtime.provider,
      effectiveModel: runtime.model,
      effectiveCredentialSource: runtime.credentialSource ?? null,
    })
  }

  return runtime
}

function contextWithRequestRuntime(
  request: ChatRequest<ChatMessage>,
  context: BrowserShellTransportContext,
): BrowserShellTransportContext {
  const runtime = runtimeSelectionForProviderExecution(
    effectiveRuntimeForRequest(request, context),
  )
  if (runtime === context.runtime) return context
  return {
    ...context,
    runtime,
    capabilities: capabilitiesForRuntimeProvider(runtime.provider),
  }
}

function withRuntimeRequestFields(
  request: ChatRequest<ChatMessage>,
  context: BrowserShellTransportContext,
): ChatRequest<ChatMessage> {
  return {
    ...request,
    cwdPath: context.identity.cwdPath ?? request.cwdPath,
    model: context.runtime.model,
    provider: context.runtime.provider,
    credentialSource: context.runtime.credentialSource,
    intelligenceLevel: context.runtime.intelligenceLevel,
    speed: context.runtime.speed,
    browserUrl: request.browserUrl ?? context.browserUrl,
    currentBrowserTab: request.currentBrowserTab ?? context.currentBrowserTab,
    visibleBrowserTabs: request.visibleBrowserTabs?.length ? request.visibleBrowserTabs : context.visibleBrowserTabs,
    browserViewContext: request.browserViewContext ?? context.browserViewContext,
    openBrowserTabs: request.openBrowserTabs?.length ? request.openBrowserTabs : context.openBrowserTabs,
    surfaceMode: request.surfaceMode ?? context.surfaceMode,
    agentExecutionMode: context.runtime.agentExecutionMode,
  } as ChatRequest<ChatMessage>
}

export const browserShellChatTransport: ChatTransport<ChatRequest<ChatMessage>> = {
  async send(request, options) {
    const chunks = await this.sendEvents?.(request, options)
    if (!chunks) {
      return new Response(JSON.stringify({ error: { message: 'Missing direct chat event transport' } }), { status: 500 })
    }
    return buildResponseFromChunks(chunks)
  },

  async sendEvents(request, options): Promise<AsyncIterable<UIMessageChunk<ChatMessage>>> {
    const sessionId = request.id
    debugChatSend('chat-transport:send-events-enter', {
      scopeId: request.scopeId,
      sessionId: sessionId ?? null,
      provider: request.provider ?? null,
      model: request.model ?? null,
      hasAbortSignal: Boolean(options?.signal),
      ...summarizeRequestMessages(request),
    })
    if (!sessionId) {
      warnChatSend('chat-transport:missing-session-id', {
        scopeId: request.scopeId,
        ...summarizeRequestMessages(request),
      })
      throw new Error('Missing chat session id')
    }

    const baseContext = getBrowserShellChatContext(request.scopeId, sessionId)
    if (!baseContext) {
      warnChatSend('chat-transport:missing-host-context', {
        scopeId: request.scopeId,
        sessionId,
      })
      throw new Error('Missing browser-shell chat host context')
    }
    const context = contextWithRequestRuntime(request, baseContext)

    const requestId = `chat-${Date.now()}-${Math.random().toString(36).slice(2)}`
    const sendStartedAt = nowMs()
    const queue = createAsyncChunkQueue<UIMessageChunk<ChatMessage>>()

    let turnId: string | null = null
    let activeRequestId = requestId
    let lastSeq = 0
    const seenEventIds = new Set<string>()
    const startedTextSegments = new Set<string>()
    const deltaTextBySegment = new Map<string, string>()
    const retractedTextSegments = new Set<string>()
    let offEvents: (() => void) | undefined
    let offEnd: (() => void) | undefined
    let stopResumePoll: (() => void) | undefined
    let resumeInFlight = false
    let finished = false
    let aborted = false
    let processing = Promise.resolve()
    let pendingEvents: CanonicalRadiusAgentEvent[] = []
    let flushScheduled = false
    let abortListener: (() => void) | undefined
    let turnSubscription: ReturnType<typeof observeBrowserShellChatTurn> | null = null

    debugChatSend('chat-transport:context-resolved', {
      requestId,
      scopeId: context.identity.scopeId,
      sessionId,
      conversationId: context.identity.conversationId,
      cwdPath: context.identity.cwdPath ?? null,
      projectPath: context.identity.projectPath ?? null,
      provider: context.runtime.provider,
      model: context.runtime.model,
      credentialSource: context.runtime.credentialSource ?? null,
      intelligenceLevel: context.runtime.intelligenceLevel,
      speed: context.runtime.speed,
      agentExecutionMode: context.runtime.agentExecutionMode,
      surfaceMode: context.surfaceMode ?? null,
      openBrowserTabCount: context.openBrowserTabs?.length ?? 0,
      hasCurrentBrowserTab: Boolean(context.currentBrowserTab),
      hasBrowserUrl: Boolean(context.browserUrl),
    })

    const pushAssistantTextCompatibilityChunk = (event: CanonicalRadiusAgentEvent) => {
      if (event.kind === 'transcript.retracted' && Array.isArray(event.payload.targets)) {
        const ids = event.payload.targets.filter((target) => target?.kind === 'message' && typeof target.id === 'string').map((target) => target.id as string)
        for (const id of ids) retractedTextSegments.add(id)
        if (ids.length) queue.push({ type: 'data-retractedTextSegments', data: { ids } })
        return
      }
      if (event.kind !== 'message.delta' && event.kind !== 'message.completed') return
      const id = typeof event.payload.itemId === 'string'
        ? event.payload.itemId
        : event.parentId ?? event.eventId
      const text = typeof event.payload.text === 'string' ? event.payload.text : ''
      if (retractedTextSegments.has(id)) return
      if (!startedTextSegments.has(id)) {
        startedTextSegments.add(id)
        queue.push({ type: 'text-start', id })
      }
      const pushedText = deltaTextBySegment.get(id) ?? ''
      const nextDelta = text && text.startsWith(pushedText) ? text.slice(pushedText.length) : text
      if (event.kind === 'message.delta') {
        if (nextDelta) {
          deltaTextBySegment.set(id, `${pushedText}${nextDelta}`)
          queue.push({ type: 'text-delta', id, delta: nextDelta })
        }
        return
      }
      if (nextDelta) {
        deltaTextBySegment.set(id, `${pushedText}${nextDelta}`)
        queue.push({ type: 'text-delta', id, delta: nextDelta })
      }
      queue.push({ type: 'text-end', id })
    }

    const processCanonicalEvents = async (events: CanonicalRadiusAgentEvent[]): Promise<void> => {
      if (aborted) return
      const ordered = events.slice().sort((a, b) => a.seq - b.seq)
      const acceptedEvents: CanonicalRadiusAgentEvent[] = []
      for (const event of ordered) {
        if (aborted) return
        if (seenEventIds.has(event.eventId)) continue
        if (event.seq > lastSeq + 1 && turnId) {
          debugChatSend('chat-transport:sequence-gap-resume-request', {
            requestId: activeRequestId,
            turnId,
            lastSeq,
            incomingSeq: event.seq,
          })
          const replay = await window.browserShell.chatTurnResume({ turnId, afterSeq: lastSeq })
          debugChatSend('chat-transport:sequence-gap-resume-response', {
            requestId: activeRequestId,
            turnId,
            ok: replay.ok,
            eventCount: replay.events.length,
            hasEnd: Boolean(replay.end),
            error: replay.error ?? null,
          })
          if (replay.ok && replay.events.length > 0) {
            await processCanonicalEvents(replay.events)
          }
          if (aborted) return
          if (event.seq <= lastSeq || seenEventIds.has(event.eventId)) continue
        }

        seenEventIds.add(event.eventId)
        lastSeq = Math.max(lastSeq, event.seq)
        acceptedEvents.push(event)
        radiusAgentEventObserverRegistry.notify(event, { source: 'renderer' })
        pushAssistantTextCompatibilityChunk(event)
      }
      if (acceptedEvents.length > 0 && turnId) {
        debugChatSend('chat-transport:events-accepted', {
          requestId: activeRequestId,
          turnId,
          lastSeq,
          ...summarizeEventBatch(acceptedEvents),
        })
        browserShellRadiusTurnStore.applyEvents({
          scopeId: context.identity.scopeId,
          sessionId,
          turnId,
          events: acceptedEvents,
        })
      }
    }

    const enqueueCanonicalEvents = (events: CanonicalRadiusAgentEvent[]) => {
      if (aborted || events.length === 0) return
      processing = processing.then(() => processCanonicalEvents(events)).catch(failEventProcessing)
    }

    const flushPendingEvents = (all = false) => {
      flushScheduled = false
      if (pendingEvents.length === 0) return
      do {
        const chunk = pendingEvents.splice(0, 50)
        enqueueCanonicalEvents(chunk)
      } while (all && pendingEvents.length > 0)
      if (!all && pendingEvents.length > 0) schedulePendingFlush()
    }

    const schedulePendingFlush = () => {
      if (flushScheduled) return
      if (pendingEvents.length >= 50) {
        flushPendingEvents()
        return
      }
      flushScheduled = true
      // Paint-independent: streamed events must drain to the store even when
      // this document is not painting (rAF would otherwise starve). See
      // scheduleCoalesced for the rationale.
      scheduleCoalesced(() => flushPendingEvents())
    }

    const queueCanonicalEvents = (events: CanonicalRadiusAgentEvent[]) => {
      if (aborted || finished || events.length === 0) return
      debugChatSend('chat-transport:events-queued', {
        requestId: activeRequestId,
        turnId,
        ...summarizeEventBatch(events),
      })
      pendingEvents.push(...events)
      schedulePendingFlush()
    }

    const clearResumePoll = () => {
      if (!stopResumePoll) return
      stopResumePoll()
      stopResumePoll = undefined
    }

    const detachTurnListeners = () => {
      clearResumePoll()
      offEvents?.()
      offEvents = undefined
      offEnd?.()
      offEnd = undefined
      turnSubscription?.release()
      turnSubscription = null
      if (abortListener && options?.signal) {
        options.signal.removeEventListener('abort', abortListener)
        abortListener = undefined
      }
    }

    const resumeFromJournal = async () => {
      if (!turnId || finished || resumeInFlight) return
      resumeInFlight = true
      try {
        debugChatSend('chat-transport:resume-poll-request', {
          requestId: activeRequestId,
          turnId,
          lastSeq,
        })
        const replay = await window.browserShell.chatTurnResume({ turnId, afterSeq: lastSeq })
        debugChatSend('chat-transport:resume-poll-response', {
          requestId: activeRequestId,
          turnId,
          ok: replay.ok,
          eventCount: replay.events.length,
          hasEnd: Boolean(replay.end),
          error: replay.error ?? null,
        })
        if (!replay.ok) return
        if (replay.events.length > 0) queueCanonicalEvents(replay.events)
        if (replay.end) finishFromPayload(replay.end)
      } catch (error) {
        warnChatSend('chat-transport:resume-poll-failed', {
          requestId: activeRequestId,
          turnId,
          message: error instanceof Error ? error.message : String(error),
        })
      } finally {
        resumeInFlight = false
      }
    }

    const startResumePoll = () => {
      clearResumePoll()
      // Worker-driven: the lease heartbeat must survive hidden-window timer throttling.
      stopResumePoll = setUnthrottledInterval(() => {
        void resumeFromJournal()
      }, TURN_RESUME_POLL_INTERVAL_MS)
    }

    const finishFromPayload = (payload: BrowserShellChatEndPayload) => {
      if (finished) return
      finished = true
      debugChatSend('chat-transport:finish-payload', {
        requestId: activeRequestId,
        turnId,
        ok: payload.ok,
        reason: payload.reason ?? null,
        message: payload.message ?? null,
        durationMs: payload.durationMs ?? null,
        elapsedMs: elapsedSince(sendStartedAt),
      })
      detachTurnListeners()
      flushPendingEvents(true)
      void processing.then(() => {
        // A queued batch can fail after the backend end arrived. Do not turn
        // that failed stream back into a successful completion.
        if (aborted) return
        if (turnId) {
          browserShellRadiusTurnStore.endTurn({
            scopeId: context.identity.scopeId,
            sessionId,
            turnId,
            end: payload,
          })
        }
        if (payload.ok) {
          queue.push({ type: 'finish' })
          queue.finish()
        } else {
          const error = new Error(payload.message ?? `Chat run ${payload.reason ?? 'failed'}`)
          if (payload.reportedRunId) Object.assign(error, { reportedRunId: payload.reportedRunId })
          queue.fail(error)
        }
      }).catch(failEventProcessing)
    }

    const installTurnListeners = (id: string) => {
      debugChatSend('chat-transport:install-turn-listeners', {
        requestId: activeRequestId,
        turnId: id,
      })
      offEvents = window.browserShell.onChatTurnEvents(id, (payload) => {
        debugChatSend('chat-transport:ipc-events-received', {
          requestId: activeRequestId,
          turnId: id,
          ...summarizeEventBatch(payload.events),
        })
        queueCanonicalEvents(payload.events)
      })
      offEnd = window.browserShell.onChatTurnEnd(id, (payload) => {
        debugChatSend('chat-transport:ipc-end-received', {
          requestId: activeRequestId,
          turnId: id,
          ok: payload.ok,
          reason: payload.reason ?? null,
          message: payload.message ?? null,
        })
        finishFromPayload(payload)
      })
    }

    const cancelTurn = () => {
      debugChatSend('chat-transport:cancel-turn', {
        requestId: activeRequestId,
        turnId,
      })
      if (turnId) window.browserShell.chatTurnCancel({ turnId, requestId: activeRequestId })
      else window.browserShell.chatTurnCancel({ requestId: activeRequestId })
    }

    // A rejected gap replay (or reducer failure) must terminate the consumer,
    // not poison `processing` forever. The streaming service then clears its
    // busy state, surfaces the failure, and lets queued messages proceed.
    // `finished` alone is not a guard: end delivery sets it before flushing
    // the final batches, which can still reject.
    function failEventProcessing(cause: unknown): void {
      if (aborted) return
      aborted = true
      finished = true
      pendingEvents = []
      const error = cause instanceof Error ? cause : new Error(String(cause))
      warnChatSend('chat-transport:event-processing-failed', {
        requestId: activeRequestId,
        turnId,
        message: error.message,
      })
      try {
        cancelTurn()
      } catch (cancelError) {
        warnChatSend('chat-transport:cancel-failed', {
          requestId: activeRequestId,
          turnId,
          message: cancelError instanceof Error ? cancelError.message : String(cancelError),
        })
      }
      try {
        detachTurnListeners()
        if (turnId && sessionId) {
          browserShellRadiusTurnStore.endTurn({
            scopeId: context.identity.scopeId,
            sessionId,
            turnId,
            end: { ok: false, reason: 'error', message: error.message },
          })
        }
      } catch (cleanupError) {
        warnChatSend('chat-transport:event-processing-cleanup-failed', {
          requestId: activeRequestId,
          turnId,
          message: cleanupError instanceof Error ? cleanupError.message : String(cleanupError),
        })
      } finally {
        queue.fail(error)
      }
    }

    const endAbortedTurnInStore = () => {
      if (!turnId) return
      browserShellRadiusTurnStore.endTurn({
        scopeId: context.identity.scopeId,
        sessionId,
        turnId,
        end: { ok: false, reason: 'aborted' },
      })
    }

    const abortTurn = () => {
      warnChatSend('chat-transport:abort-turn', {
        requestId: activeRequestId,
        turnId,
      })
      cancelTurn()
      if (finished) return
      aborted = true
      finished = true
      pendingEvents = []
      endAbortedTurnInStore()
      detachTurnListeners()
      queue.fail(createAbortError())
    }

    if (options?.signal) {
      if (options.signal.aborted) {
        cancelTurn()
        throw createAbortError()
      }
      abortListener = abortTurn
      options.signal.addEventListener('abort', abortListener, { once: true })
    }

    debugChatSend('chat-transport:turn-start-request', {
      requestId,
      conversationId: context.identity.conversationId,
      sessionId,
      scopeId: context.identity.scopeId,
      provider: context.runtime.provider,
      model: context.runtime.model,
      credentialSource: context.runtime.credentialSource ?? null,
      restartPolicy: request.restartPolicy ?? null,
      chatTitleLength: extractChatTitle(request)?.length ?? 0,
    })
    debugHarnessSelection('chat-transport:turn-start-request', {
      requestId,
      conversationId: context.identity.conversationId,
      sessionId,
      scopeId: context.identity.scopeId,
      provider: context.runtime.provider,
      model: context.runtime.model,
      credentialSource: context.runtime.credentialSource ?? null,
      chatMode: context.runtime.chatMode ?? 'agent',
      revision: context.runtime.revision ?? null,
      requestModel: request.model ?? null,
      restartPolicy: request.restartPolicy ?? null,
    })
    const turnStartStartedAt = nowMs()
    const submissionTrace = startChatSubmissionTrace(requestId)
    const startResult = await window.browserShell.chatTurnStart({
      trace: submissionTrace.trace,
      requestId,
      conversationId: context.identity.conversationId,
      sessionId,
      chatTitle: extractChatTitle(request),
      context,
      request: withRuntimeRequestFields(request, context),
    }).then(result => { submissionTrace.finish(result.ok); return result }, error => { submissionTrace.finish(false); throw error })
    debugChatSend('chat-transport:turn-start-response', {
      requestId,
      ok: startResult.ok,
      turnId: startResult.turnId ?? null,
      responseRequestId: startResult.requestId ?? null,
      eventCount: startResult.events?.length ?? 0,
      error: startResult.error ?? null,
      elapsedMs: elapsedSince(turnStartStartedAt),
    })
    if (startResult.ok) {
      debugHarnessSelection('chat-transport:turn-start-response', {
        requestId,
        ok: true,
        turnId: startResult.turnId ?? null,
        eventCount: startResult.events?.length ?? 0,
        elapsedMs: elapsedSince(turnStartStartedAt),
      })
    } else {
      warnHarnessSelection('chat-transport:turn-start-response', {
        requestId,
        ok: false,
        error: startResult.error ?? null,
        elapsedMs: elapsedSince(turnStartStartedAt),
      })
    }

    if (!startResult.ok) {
      detachTurnListeners()
      if (finished || options?.signal?.aborted) {
        throw createAbortError()
      }
      throw new Error(startResult.error ?? 'Failed to start chat runtime')
    }
    if (!startResult.turnId) {
      detachTurnListeners()
      if (finished || options?.signal?.aborted) {
        throw createAbortError()
      }
      throw new Error('Chat turn did not return a turn id')
    }

    const activeTurnId = startResult.turnId
    activeRequestId = startResult.requestId ?? requestId
    turnId = activeTurnId
    // Main is the authority for the turn index: it moves past indexes that
    // agent-initiated turns took. Use its answer for the local turn (before
    // any replace-boundary pruning) and stamp the message so the page numbers
    // this entry from the same authority.
    const assignedTurnIndex = typeof startResult.activeTurnIndex === 'number'
      ? Math.max(0, Math.floor(startResult.activeTurnIndex))
      : resolveChatRequestActiveTurnIndex(request)
    if (assignedTurnIndex !== resolveChatRequestActiveTurnIndex(request)) {
      request.activeTurnIndex = assignedTurnIndex
      for (let index = request.messages.length - 1; index >= 0; index -= 1) {
        const message = request.messages[index]
        if (message.role !== 'user' || message.metadata?.delivery === 'steer') continue
        // The continue handshake can fail before anyone receives the queue.
        // Publish now when a session owns the request. Standalone consumers
        // still receive the correction through the ordered stream.
        if (options?.onTurnAssigned) options.onTurnAssigned(message.id, activeTurnId, assignedTurnIndex)
        else queue.push({ type: 'update-message', message: {
          id: message.id, metadata: { ...message.metadata, turnId: activeTurnId, activeTurnIndex: assignedTurnIndex },
        } })
        break
      }
    }
    if (finished || options?.signal?.aborted) {
      cancelTurn()
      throw createAbortError()
    }
    browserShellRadiusTurnStore.beginTurn({
      scopeId: context.identity.scopeId,
      sessionId,
      turnId: activeTurnId,
      requestId: activeRequestId,
      activeTurnIndex: assignedTurnIndex,
      conversationId: context.identity.conversationId,
      projectPath: context.identity.projectPath ?? context.identity.cwdPath ?? null,
    })
    turnSubscription = observeBrowserShellChatTurn(
      activeTurnId,
      context.identity.conversationId,
      'transport',
    )
    installTurnListeners(turnId)
    startResumePoll()
    if (finished || options?.signal?.aborted) {
      throw createAbortError()
    }
    queueCanonicalEvents(startResult.events ?? [])
    debugChatSend('chat-transport:turn-continue-request', {
      requestId: activeRequestId,
      turnId,
    })
    const turnContinueStartedAt = nowMs()
    const continued = await window.browserShell.chatTurnContinue({ turnId })
    debugChatSend('chat-transport:turn-continue-response', {
      requestId: activeRequestId,
      turnId,
      ok: continued.ok,
      error: continued.error ?? null,
      elapsedMs: elapsedSince(turnContinueStartedAt),
      totalElapsedMs: elapsedSince(sendStartedAt),
    })
    // A fast end (including a processing failure) may beat the continue ACK.
    // Consume its terminal queue result instead of misclassifying completion
    // as AbortError, which the session service deliberately ignores.
    if (options?.signal?.aborted) {
      throw createAbortError()
    }
    if (!continued.ok && !finished) {
      detachTurnListeners()
      throw new Error(continued.error ?? 'Failed to continue chat turn')
    }

    return queue.iterable
  },
}
