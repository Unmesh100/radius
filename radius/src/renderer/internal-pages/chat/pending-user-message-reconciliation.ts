import type { UserMessageEntry } from '@renderer/features/chat/components/chat-surface.helpers'
import type { ChatAttachment, ChatMessage, ChatQuoteAttachment } from '@inspector/contracts'
import type { PageReferenceLike } from '@inspector/chat-ui'

export type PendingUserMessage = {
  clientMessageId: string
  /** Queue chip replaced by this optimistic steer. */
  queuedMessageId?: string
  displayText: string
  htmlContent?: string
  createdAt: number
  imageAttachments: ChatAttachment[]
  quoteAttachments?: ChatQuoteAttachment[]
  pageReferences?: PageReferenceLike[]
  providerId?: string
  modelId?: string
  /**
   * Set for an optimistic steer so the bubble renders inline in the active turn
   * immediately, instead of popping in after the host injects it and streams the
   * "Steered conversation" notice back (which left the post-steer "Thinking"
   * shimmer rendering above the not-yet-present steer bubble).
   */
  delivery?: 'steer'
  /** Active turn this optimistic steer belongs to, mirrored from the runs. */
  turnId?: string
  turnIndex?: number
}

export function getChatMessageText(message: Pick<ChatMessage, 'parts'>): string {
  const textParts: string[] = []
  for (const part of message.parts ?? []) {
    if (part?.type === 'text' && typeof (part as { text?: unknown }).text === 'string') {
      textParts.push((part as { text: string }).text)
    }
  }
  return textParts.join('\n')
}

export function getChatMessageClientMessageId(message: Pick<ChatMessage, 'metadata'>): string | null {
  const clientMessageId = message.metadata?.clientMessageId
  return typeof clientMessageId === 'string' && clientMessageId.length > 0 ? clientMessageId : null
}

// Bootstrap owns immutable snapshot arrays. Reuse the confirmation index
// across assistant deltas without retaining a chain of past transcripts.
const confirmations = new WeakMap<readonly ChatMessage[], Set<string>>()

export function reuseUnchangedConfirmations(previous: ChatMessage[], next: ChatMessage[], start: number) {
  const ids = confirmations.get(previous)
  if (!ids) return
  for (let i = start; i < Math.max(previous.length, next.length); i++) {
    const before = previous[i]?.role === 'user' ? getChatMessageClientMessageId(previous[i]) : null
    const after = next[i]?.role === 'user' ? getChatMessageClientMessageId(next[i]) : null
    if (before !== after) return
  }
  confirmations.set(next, ids)
}

export function getConfirmedUserMessageIds(messages: readonly ChatMessage[]): Set<string> {
  const cached = confirmations.get(messages)
  if (cached) return cached
  const clientMessageIds = new Set<string>()

  for (const message of messages) {
    if (message.role !== 'user') continue
    const clientMessageId = getChatMessageClientMessageId(message)
    if (clientMessageId) clientMessageIds.add(clientMessageId)
  }

  confirmations.set(messages, clientMessageIds)
  return clientMessageIds
}

export function isPendingUserMessageConfirmed(
  pendingMessage: PendingUserMessage,
  confirmedClientMessageIds: ReadonlySet<string>,
): boolean {
  return confirmedClientMessageIds.has(pendingMessage.clientMessageId)
}

export function pendingMessageToEntry(
  message: PendingUserMessage,
  index: number,
  baseMessageIndex: number,
  baseTurnIndex: number,
): UserMessageEntry {
  // An optimistic steer renders inline in the turn it steers (delivery + that
  // turn's index/id), not as a brand-new top-level turn.
  const isSteer = message.delivery === 'steer'
  return {
    key: message.clientMessageId,
    turnIndex: isSteer ? message.turnIndex ?? Math.max(0, baseTurnIndex - 1) : baseTurnIndex + index,
    ...(message.turnId ? { turnId: message.turnId } : {}),
    messageIndex: baseMessageIndex + index,
    text: message.htmlContent ?? message.displayText,
    htmlContent: message.htmlContent,
    contentAsHTML: Boolean(message.htmlContent),
    ...(isSteer ? { delivery: 'steer' as const } : {}),
    providerId: message.providerId,
    modelId: message.modelId,
    sentAt: message.createdAt,
    imageAttachments: message.imageAttachments,
    quoteAttachments: message.quoteAttachments,
    pageReferences: message.pageReferences,
  }
}
