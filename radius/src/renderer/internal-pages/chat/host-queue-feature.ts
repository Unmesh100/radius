import type { ChatInputQueueFeature } from '@inspector/chat-ui'
import type { ChatPageQueuedMessageSnapshot } from '@shared/internal-pages/contracts/chat'
import type { ChatPageBridge } from './use-chat-page-bridge'

type HostQueueOptions = Pick<ChatPageBridge,
  'hostQueuedMessages' | 'pendingUserMessages' | 'setPendingUserMessages' | 'resolvedChatId' | 'postChatCommand'
> & {
  isStreaming: boolean
  canSteerActiveTurn: boolean
  activeTurnId?: string | null
  activeTurnIndex?: number | null
  restoreQueuedMessage: (message: ChatPageQueuedMessageSnapshot) => void
}

export function showQueuedSteer(
  queued: ChatPageQueuedMessageSnapshot,
  clientMessageId: string,
  { setPendingUserMessages, activeTurnId, activeTurnIndex }: Pick<HostQueueOptions,
    'setPendingUserMessages' | 'activeTurnId' | 'activeTurnIndex'>,
) {
  const createdAt = Date.now()
  setPendingUserMessages(current => current.some(message => message.clientMessageId === clientMessageId)
    ? current
    : [...current, {
        clientMessageId,
        queuedMessageId: queued.id,
        displayText: queued.text,
        htmlContent: queued.html.trim() ? queued.html : undefined,
        createdAt,
        imageAttachments: queued.imageAttachments,
        quoteAttachments: queued.quoteAttachments,
        providerId: queued.runtime?.provider,
        modelId: queued.runtime?.model,
        delivery: 'steer',
        turnId: activeTurnId ?? undefined,
        turnIndex: activeTurnIndex ?? undefined,
      }])
}

export function createHostQueueFeature({
  hostQueuedMessages, pendingUserMessages, setPendingUserMessages, resolvedChatId, postChatCommand,
  isStreaming, canSteerActiveTurn, activeTurnId, activeTurnIndex, restoreQueuedMessage,
}: HostQueueOptions): ChatInputQueueFeature {
  // Host-owned queue: chips project the host store; every mutation is a
  // command. Edits restore the host's sanitized composer snapshot into
  // this surface's local draft and attachment state. The full prepared
  // send remains host-side for queue draining and steering.
  return {
    messages: (hostQueuedMessages ?? [])
      .filter(message => !pendingUserMessages.some(pending => pending.queuedMessageId === message.id))
      .map((message) => ({
        id: message.id,
        text: message.text,
        steerBlockedReason: message.steerBlockedReason,
        steerError: message.steerError,
      })),
    onDelete: (id: string) => {
      if (!resolvedChatId) return
      postChatCommand({ type: 'queue-remove', chatId: resolvedChatId, queuedMessageId: id })
    },
    onEdit: (id: string) => {
      const queued = hostQueuedMessages?.[hostQueuedMessages.length - 1]
      if (!queued || queued.id !== id || !resolvedChatId) return
      postChatCommand({ type: 'queue-remove', chatId: resolvedChatId, queuedMessageId: id })
      restoreQueuedMessage(queued)
    },
    onSteer: (id: string) => {
      const queued = hostQueuedMessages?.find((message) => message.id === id)
      if (!queued || !resolvedChatId) return
      if (isStreaming && !canSteerActiveTurn) {
        // Turn is settling — leave it queued to drain as the next turn.
        return
      }
      const clientMessageId = `queue-steer-${id}`
      if (isStreaming) showQueuedSteer(queued, clientMessageId, {
        setPendingUserMessages, activeTurnId, activeTurnIndex,
      })
      postChatCommand({
        type: 'queue-steer',
        chatId: resolvedChatId,
        queuedMessageId: id,
      })
    },
    onTurnOffQueueing: () => {
      if (!resolvedChatId) return
      postChatCommand({ type: 'queue-clear', chatId: resolvedChatId })
    },
  }
}
