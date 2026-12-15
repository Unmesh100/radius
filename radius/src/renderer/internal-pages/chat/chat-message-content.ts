import type { ChatAttachment } from '@inspector/contracts'
import { buildAttachmentNote } from '@renderer/features/chat/components/chat-surface.helpers'
import {
  buildChatQuoteContext, type ChatSurfaceQuoteAttachment,
} from '@renderer/features/chat/host/chat-surface-quote-attachments'
import { stripTransientAttachmentData } from '@renderer/features/chat/input/browser-shell-image-attachments'

// Only the transport receives the original files. Optimistic messages keep
// lightweight metadata, even when a steer becomes a queued send.
export function prepareChatMessage(
  inputText: string,
  attachments: ChatAttachment[],
  quotes: readonly ChatSurfaceQuoteAttachment[],
) {
  const imageAttachmentMetadata = stripTransientAttachmentData(attachments)
  const attachmentNote = buildAttachmentNote(imageAttachmentMetadata)
  const quoteContext = buildChatQuoteContext(quotes)
  const combinedMessage = [inputText, attachmentNote, quoteContext].filter(Boolean).join('\n\n')
  return { imageAttachmentMetadata, attachmentNote, quoteContext, combinedMessage }
}
