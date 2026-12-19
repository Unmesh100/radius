/**
 * One host-owned queue per conversation. A queued message keeps its original
 * context even after the user switches tabs or the source page is destroyed.
 * Session watchers drain the queue without a mounted composer.
 */

import type {
  BrowserTabAttachmentDescriptor,
  ChatAttachment,
  ChatMessageMetadata,
  MentionContextDescriptor,
} from '@inspector/contracts'
import type {
  BrowserShellChatContextPayload,
  BrowserShellChatQuoteAttachment,
  BrowserShellRuntimeSelection,
} from '@shared/chat/contracts'

import { debugChatSend, warnChatSend } from '@renderer/features/chat/debug/chat-send-debug-log'
import { stripTransientAttachmentData } from '@renderer/features/chat/input/browser-shell-image-attachments'
import { pageReferencesFromTabAttachments } from '@renderer/features/chat/input/browser-shell-page-references'

import { webMessageBuilder } from '../transport/web-message-builder'
import { browserShellPendingSteersStore } from './browser-shell-pending-steers-store'
import { BrowserShellStreamingSessionService } from './browser-shell-streaming-session'

// Derive the send option/body types from the service's own method signature.
// Importing SendMessageOptions from '@inspector/chat-core' here resolves a
// second nominal instance of the same type (the dual .ts/.js package hazard)
// and fails assignability at the sendMessage call.
type ServiceSendOptions = NonNullable<Parameters<typeof BrowserShellStreamingSessionService.sendMessage>[3]>
type ServiceSendBody = NonNullable<ServiceSendOptions['body']>

interface PreparedChatSend {
  text: string
  metadata: ChatMessageMetadata
  runtime?: BrowserShellRuntimeSelection
  body: ServiceSendBody
}

/** Keep failed messages available for editing without retrying indefinitely. */
const MAX_BACKGROUND_SEND_ATTEMPTS = 3

export type QueuedConversationMessage = {
  id: string
  scopeId: string
  sessionId: string
  conversationId: string
  /** Display text for the composer's queue chips. */
  text: string
  steerError?: string
  /** Raw composer input, restored on "edit". */
  inputText: string
  html: string
  quoteAttachments: BrowserShellChatQuoteAttachment[]
  queuedAtMs: number
  prepared: PreparedChatSend
  /** Capture context at enqueue time so subsequent model or tab changes cannot redirect a message. */
  chatContext: BrowserShellChatContextPayload
  backgroundSendAttempts: number
  /** Skip automatic sends once this entry exhausts its retries. */
  suspended?: boolean
}

export interface PageChatMessageEnvelope {
  clientMessageId?: string
  text: string
  steerError?: string
  displayText: string
  inputText?: string
  htmlContent?: string
  mentionContexts?: MentionContextDescriptor[]
  imageAttachments?: ChatAttachment[]
  quoteAttachments?: BrowserShellChatQuoteAttachment[]
  tabAttachments?: BrowserTabAttachmentDescriptor[]
  /** Present only when this message carries an explicit per-message pick. */
  runtime?: BrowserShellRuntimeSelection
}

const EMPTY_QUEUE: readonly QueuedConversationMessage[] = Object.freeze([])

function queueKey(scopeId: string, conversationId: string): string {
  return `${scopeId}:${conversationId}`
}

function bodyWithChatContext(
  body: PreparedChatSend['body'],
  context: BrowserShellChatContextPayload,
): ServiceSendBody {
  return {
    ...body,
    model: body.model ?? context.runtime.model,
    provider: body.provider ?? context.runtime.provider,
    credentialSource: body.credentialSource ?? context.runtime.credentialSource,
    intelligenceLevel: body.intelligenceLevel ?? context.runtime.intelligenceLevel,
    speed: body.speed ?? context.runtime.speed,
    browserUrl: context.browserUrl ?? body.browserUrl,
    currentBrowserTab: context.currentBrowserTab ?? body.currentBrowserTab,
    visibleBrowserTabs: context.visibleBrowserTabs?.length ? context.visibleBrowserTabs : body.visibleBrowserTabs,
    browserViewContext: context.browserViewContext ?? body.browserViewContext,
    openBrowserTabs: context.openBrowserTabs.length > 0 ? context.openBrowserTabs : body.openBrowserTabs,
    surfaceMode: context.surfaceMode ?? body.surfaceMode,
    agentExecutionMode: body.agentExecutionMode ?? context.runtime.agentExecutionMode,
  }
}

type StreamingProbe = {
  isStreaming(scopeId: string, sessionId: string): boolean
  subscribe(scopeId: string, sessionId: string, listener: () => void): () => void
  send(entry: QueuedConversationMessage): Promise<void>
}

function defaultStreamingProbe(): StreamingProbe {
  return {
    isStreaming: (scopeId, sessionId) =>
      BrowserShellStreamingSessionService.isStreaming(scopeId, sessionId),
    subscribe: (scopeId, sessionId, listener) =>
      BrowserShellStreamingSessionService.subscribe(scopeId, sessionId, () => listener()),
    send: async (entry) => {
      const stampedRuntime = entry.prepared.runtime ?? entry.chatContext.runtime
      const clientMessageId = entry.prepared.metadata.clientMessageId ?? entry.id
      const input = {
        text: entry.prepared.text,
        metadata: {
          ...entry.prepared.metadata,
          clientMessageId,
          provider: stampedRuntime.provider,
          model: stampedRuntime.model,
        },
      }
      // The chip is gone, but sendMessage can await session startup before
      // publishing the user message. Share the steer projection until the
      // session echoes this ID, without marking a normal send as a steer.
      const { scopeId, sessionId } = entry
      browserShellPendingSteersStore.put(scopeId, sessionId, webMessageBuilder.createUserMessage(input))
      try {
        await BrowserShellStreamingSessionService.sendMessage(
          scopeId,
          sessionId,
          input,
          { body: bodyWithChatContext(entry.prepared.body, entry.chatContext) },
          entry.chatContext.identity.cwdPath,
        )
      } finally {
        // A failed start may never have produced a session message.
        browserShellPendingSteersStore.remove(scopeId, sessionId, clientMessageId)
      }
    },
  }
}

export class BrowserShellQueuedMessagesStore {
  private readonly queues = new Map<string, readonly QueuedConversationMessage[]>()
  private readonly draining = new Set<string>()
  private readonly steerReservations = new Set<string>()
  private readonly sessionWatchers = new Map<string, () => void>()
  private readonly listeners = new Set<() => void>()
  private readonly probe: StreamingProbe
  private nextId = 0

  constructor(probe: StreamingProbe = defaultStreamingProbe()) {
    this.probe = probe
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getQueue = (scopeId: string, conversationId: string): readonly QueuedConversationMessage[] => {
    return this.queues.get(queueKey(scopeId, conversationId)) ?? EMPTY_QUEUE
  }

  enqueue(
    entry: Omit<QueuedConversationMessage, 'id' | 'queuedAtMs' | 'backgroundSendAttempts'>,
  ): QueuedConversationMessage {
    const queued: QueuedConversationMessage = {
      ...entry,
      id: `queued-${Date.now()}-${++this.nextId}`,
      queuedAtMs: Date.now(),
      backgroundSendAttempts: 0,
    }
    const key = queueKey(entry.scopeId, entry.conversationId)
    this.setQueue(key, [...this.getQueue(entry.scopeId, entry.conversationId), queued])
    this.ensureSessionWatcher(queued)
    // The watcher only self-fires on creation; an enqueue onto an existing
    // watcher while the session is already idle must drain now.
    this.maybeDrain(key)
    return queued
  }

  remove(scopeId: string, conversationId: string, id: string): void {
    const key = queueKey(scopeId, conversationId)
    this.setQueue(key, this.getQueue(scopeId, conversationId).filter((entry) => entry.id !== id))
  }

  requeueFront(entry: QueuedConversationMessage): void {
    const key = queueKey(entry.scopeId, entry.conversationId)
    const rest = this.getQueue(entry.scopeId, entry.conversationId).filter((queued) => queued.id !== entry.id)
    this.setQueue(key, [entry, ...rest])
    this.ensureSessionWatcher(entry)
  }

  requestDrain(scopeId: string, conversationId: string): void {
    this.maybeDrain(queueKey(scopeId, conversationId))
  }

  clearConversation(scopeId: string, conversationId: string): void {
    this.setQueue(queueKey(scopeId, conversationId), [])
  }

  /** Only one background send per conversation can be in flight. */
  private beginDrain(scopeId: string, conversationId: string): boolean {
    const key = queueKey(scopeId, conversationId)
    if (this.draining.has(key)) return false
    this.draining.add(key)
    return true
  }

  private endDrain(scopeId: string, conversationId: string): void {
    this.draining.delete(queueKey(scopeId, conversationId))
  }

  /**
   * Hold FIFO ordering while an already-queued message is awaiting steer
   * acknowledgement. This is intentionally separate from `draining`: a
   * background send holds that lock for the lifetime of its active turn, but
   * users must still be able to click Steer on the next queued message.
   */
  beginSteerReservation(scopeId: string, conversationId: string): boolean {
    const key = queueKey(scopeId, conversationId)
    if (this.steerReservations.has(key)) return false
    this.steerReservations.add(key)
    return true
  }

  endSteerReservation(scopeId: string, conversationId: string): void {
    this.steerReservations.delete(queueKey(scopeId, conversationId))
  }

  private setQueue(key: string, queue: readonly QueuedConversationMessage[]): void {
    if (queue.length === 0) {
      this.queues.delete(key)
      const unwatch = this.sessionWatchers.get(key)
      if (unwatch) {
        this.sessionWatchers.delete(key)
        unwatch()
      }
    } else {
      this.queues.set(key, Object.freeze([...queue]))
    }
    for (const listener of this.listeners) listener()
  }

  /**
   * Watch the conversation's streaming state while anything is queued, so a
   * turn ending with no composer mounted still drains the queue. The session
   * service keeps streaming without listeners and notifies on every state
   * change, including the initial subscribe.
   */
  private ensureSessionWatcher(entry: QueuedConversationMessage): void {
    const key = queueKey(entry.scopeId, entry.conversationId)
    if (this.sessionWatchers.has(key)) return
    const unsubscribe = this.probe.subscribe(entry.scopeId, entry.sessionId, () => {
      this.maybeDrain(key)
    })
    this.sessionWatchers.set(key, unsubscribe)
  }

  /**
   * The single drain loop for every conversation and every surface, mounted
   * or not — the sole path from "queued" to "sent". It fires from the session
   * watcher (streaming-state changes), enqueues, explicit requests, and its
   * own completion chain.
   */
  private maybeDrain(key: string): void {
    const queue = this.queues.get(key)
    const next = queue?.find((entry) => !entry.suspended)
    if (!next) return
    if (this.steerReservations.has(key)) return
    if (this.probe.isStreaming(next.scopeId, next.sessionId)) return
    if (!this.beginDrain(next.scopeId, next.conversationId)) return

    this.remove(next.scopeId, next.conversationId, next.id)
    debugChatSend('queued-messages:drain-start', {
      queuedMessageId: next.id,
      scopeId: next.scopeId,
      conversationId: next.conversationId,
      queuedForMs: Date.now() - next.queuedAtMs,
      attempt: next.backgroundSendAttempts + 1,
      textLength: next.text.length,
    })
    void this.probe.send(next)
      .catch((error) => {
        const attempts = next.backgroundSendAttempts + 1
        const suspended = attempts >= MAX_BACKGROUND_SEND_ATTEMPTS
        warnChatSend('queued-messages:drain-failed', {
          queuedMessageId: next.id,
          scopeId: next.scopeId,
          conversationId: next.conversationId,
          attempt: attempts,
          suspended,
          reason: error instanceof Error ? error.message : String(error),
        })
        // Never drop the message: requeue it, suspended after repeated
        // failures so the user can still edit or remove it.
        this.requeueFront({ ...next, backgroundSendAttempts: attempts, suspended })
      })
      .finally(() => {
        this.endDrain(next.scopeId, next.conversationId)
        // Chain: drain the next queued message once this turn settles (the
        // session watcher also fires on streaming-state changes; this covers
        // sends that resolve without ever flipping isStreaming).
        this.maybeDrain(key)
      })
  }
}

export const browserShellQueuedMessagesStore = new BrowserShellQueuedMessagesStore()

/**
 * Shared page-message ingress used by ordinary queue commands and the
 * pre-conversation start operation. It is the only place that translates a
 * serializable page envelope into the host queue's prepared-send shape.
 */
export function enqueuePageChatMessage(
  context: BrowserShellChatContextPayload,
  message: PageChatMessageEnvelope,
): QueuedConversationMessage {
  const imageAttachments = message.imageAttachments ?? []
  const imageAttachmentMetadata = stripTransientAttachmentData(imageAttachments)
  return browserShellQueuedMessagesStore.enqueue({
    scopeId: context.identity.scopeId,
    sessionId: context.identity.sessionId,
    conversationId: context.identity.conversationId,
    text: message.displayText,
    ...(message.steerError ? { steerError: message.steerError } : {}),
    inputText: message.inputText ?? message.displayText,
    html: message.htmlContent ?? '',
    quoteAttachments: message.quoteAttachments ?? [],
    prepared: {
      text: message.text,
      ...(message.runtime ? { runtime: message.runtime } : {}),
      metadata: {
        pageReferences: pageReferencesFromTabAttachments(message.tabAttachments ?? []),
        ...(message.clientMessageId ? { clientMessageId: message.clientMessageId } : {}),
        ...(message.htmlContent ? { htmlContent: message.htmlContent } : {}),
        ...(imageAttachmentMetadata.length ? { imageAttachments: imageAttachmentMetadata } : {}),
        ...(message.quoteAttachments?.length ? { quoteAttachments: message.quoteAttachments } : {}),
      },
      body: {
        ...(message.mentionContexts?.length ? { mentionContexts: message.mentionContexts } : {}),
        ...(imageAttachments.length ? { imageAttachments } : {}),
        ...(message.tabAttachments?.length ? { tabAttachments: message.tabAttachments } : {}),
      },
    },
    chatContext: context,
  })
}
