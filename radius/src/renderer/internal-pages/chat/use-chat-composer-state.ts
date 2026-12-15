import { type ChatAttachment, type MentionContextDescriptor } from '@inspector/contracts'
import { type ChatInputEditorContent, type ChatInputModelSelection } from '@inspector/chat-ui'
import React from 'react'
import type { AgentConnectGate } from '@renderer/features/chat/hooks/use-agent-connect-gate'
import type { StaleResumeGate } from '@renderer/features/chat/hooks/use-stale-resume-gate'
import {
  createChatSurfaceQuoteAttachment, type ChatSurfaceQuoteAttachment,
} from '@renderer/features/chat/host/chat-surface-quote-attachments'
import { useBrowserShellImageAttachments } from '@renderer/features/chat/input/browser-shell-image-attachments'
import { loadChatPageState } from './chat-page-state'

/** A composer send held by the stale-resume gate, re-dispatchable verbatim. */
export type StaleHeldSubmit = {
  content: ChatInputEditorContent
  options: {
    mentionContexts?: MentionContextDescriptor[]
    imageAttachments?: ChatAttachment[]
    htmlContent?: string
    includeComposerAttachments?: boolean
    clearComposerOnSend?: boolean
    /** The composer's draft version when the send was made; see `submitContent`. */
    heldDraftVersion?: number
  }
}

/** A composer send held until its provider is connected, re-dispatchable verbatim. */
export type ConnectHeldSubmit = {
  content: ChatInputEditorContent
  options: StaleHeldSubmit['options'] & {
    attachments?: ChatAttachment[]
    quoteAttachments?: ChatSurfaceQuoteAttachment[]
    resubmit?: { messageIndex: number }
    skipStaleResumeGate?: boolean
  }
}

export type QueuedComposerMessage = {
  id: string
  text: string
  inputText: string
  html: string
  modelSelection?: ChatInputModelSelection
  mentionContexts: MentionContextDescriptor[]
  imageAttachments: ChatAttachment[]
  quoteAttachments: ChatSurfaceQuoteAttachment[]
}

export type ChatComposerState = ReturnType<typeof useChatComposerState>

export function useChatComposerState({ chatId, surfaceId }: {
  chatId: string | null
  surfaceId: string | null
}) {
  const [dismissedPageContextId, setDismissedPageContextId] = React.useState<string | null>(null)
  const draftHtmlRef = React.useRef<string | undefined>(undefined)
  const [queuedMessages, setQueuedMessages] = React.useState<QueuedComposerMessage[]>([])
  const queuedMessageIdRef = React.useRef(0)
  const [dismissedErrorMessage, setDismissedErrorMessage] = React.useState<string | null>(null)
  const [recoveryRetryError, setRecoveryRetryError] = React.useState<{ chatId: string; message: string } | null>(null)

  const [isStartTransitioning, setIsStartTransitioning] = React.useState(false)
  const [isStartSubmitPending, setIsStartSubmitPending] = React.useState(false)
  const dispatchedSeedRef = React.useRef<string | null>(null)
  const startSubmitPendingRef = React.useRef(false)
  const draftHydratedRef = React.useRef(false)
  const firstMessageSourceTopRef = React.useRef<number | null>(null)
  const drainingQueuedMessageRef = React.useRef<string | null>(null)
  const staleResumeGateRef = React.useRef<StaleResumeGate<StaleHeldSubmit> | null>(null)
  const agentConnectGateRef = React.useRef<AgentConnectGate<ConnectHeldSubmit> | null>(null)

  // The composer's draft changed: text edited, attachment added or removed,
  // page card removed. A send held by either gate was made from the draft as
  // it was, so it is given up; the user sends again from what is there now.
  const noteComposerDraftChanged = React.useCallback(() => {
    agentConnectGateRef.current?.draftChanged()
    staleResumeGateRef.current?.cancel()
  }, [])

  const fileInputRef = React.useRef<HTMLInputElement | null>(null)

  const attachments = useBrowserShellImageAttachments()
  // Read saved quotes at mount: an inherited split birth skips the stored-state
  // restore, and a selection side chat is born with its quote saved.
  const [quoteAttachments, setQuoteAttachments] = React.useState<ChatSurfaceQuoteAttachment[]>(
    () => loadChatPageState(chatId, surfaceId)?.composer.quoteAttachments ?? [],
  )
  const addQuoteAttachment = React.useCallback((text: string) => {
    const attachment = createChatSurfaceQuoteAttachment(text)
    if (!attachment) return
    setQuoteAttachments((current) => [...current, attachment])
  }, [])
  const removeQuoteAttachment = React.useCallback((id: string) => {
    setQuoteAttachments((current) => current.filter((attachment) => attachment.id !== id))
  }, [])
  const clearQuoteAttachments = React.useCallback(() => setQuoteAttachments([]), [])

  return {
    dismissedPageContextId, setDismissedPageContextId, draftHtmlRef, queuedMessages,
    setQueuedMessages, queuedMessageIdRef, dismissedErrorMessage, setDismissedErrorMessage,
    recoveryRetryError, setRecoveryRetryError, isStartTransitioning,
    setIsStartTransitioning, isStartSubmitPending, setIsStartSubmitPending, dispatchedSeedRef,
    startSubmitPendingRef, draftHydratedRef, firstMessageSourceTopRef,
    drainingQueuedMessageRef, staleResumeGateRef, agentConnectGateRef,
    noteComposerDraftChanged, fileInputRef, attachments, quoteAttachments, setQuoteAttachments,
    addQuoteAttachment, removeQuoteAttachment, clearQuoteAttachments,
  }
}
