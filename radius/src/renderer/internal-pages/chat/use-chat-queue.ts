import type { ChatPageQueuedMessageSnapshot } from '@shared/internal-pages/contracts/chat'
import { createHostQueueFeature, showQueuedSteer } from './host-queue-feature'
import type { ChatAttachment } from '@inspector/contracts'
import type { ChatInputEditorContent } from '@inspector/chat-ui'
import React from 'react'
import { pageReferencesFromTabAttachments } from '@renderer/features/chat/input/browser-shell-page-references'
import { focusPageEditor } from '../shared/page-editor-focus'
import { pageFocus } from '../shared/page-focus'
import { chatSteerBlockReason } from '@renderer/features/chat/host/chat-steer-policy'
import { prepareChatMessage } from './chat-message-content'
import { materializeImageAttachmentsForSend } from '@renderer/features/chat/input/browser-shell-image-attachments'
import { warnChatSend } from '@renderer/features/chat/debug/chat-send-debug-log'
import { type QueuedComposerMessage, type ChatComposerState } from './use-chat-composer-state'
import { buildTabAttachments, createClientMessageId, runtimeCommandSnapshot } from './chat-send-payload'
import {
  clearEditorContent, joinEditorHtmlFragments, editorHtmlFromContent,
  type BrowserShellRichEditorHandle,
} from './chat-editor-content'
import type { ChatPageBridge } from './use-chat-page-bridge'
import type { ChatRuntimeSelection } from './use-chat-runtime-selection'
import type { ChatAttachments } from './use-chat-attachments'
import type { ChatFocus } from './use-chat-focus'
import type { ChatHistory } from './use-chat-history'
import type { ChatSubmission } from './use-chat-submission'
import type { ChatModelControls } from './use-chat-model-controls'

// Long enough for slow turn starts (model spin-up, permission prompts); a
// wedge only resolves this way when a drained send truly went nowhere.
const QUEUED_DRAIN_WATCHDOG_MS = 30_000

export type ChatQueue = ReturnType<typeof useChatQueue>

export function useChatQueue({
  bridge, selection, attachmentState, composerState, focus, history, submission, controls,
}: {
  bridge: ChatPageBridge
  selection: Pick<ChatRuntimeSelection, 'runtimeForModelSelection'>
  attachmentState: Pick<ChatAttachments, 'getMentionContexts' | 'consumePageContext' | 'updateDraft' | 'restoreQueuedPageContext'>
  composerState: ChatComposerState
  focus: Pick<ChatFocus, 'editorRef' | 'omnibarFocusLeaseRef'>
  history: Pick<ChatHistory, 'isStreaming' | 'canSteerActiveTurn'>
  submission: Pick<ChatSubmission, 'submitContent'>
  controls: Pick<ChatModelControls, 'handleModelChange'>
}) {
  const {
    resolvedChatId, postChatCommand, hostOwnsQueue, setPendingUserMessages, snapshot,
    hostQueuedMessages, pendingUserMessages, pageDraft,
  } = bridge
  const { runtimeForModelSelection } = selection
  const {
    getMentionContexts, consumePageContext, updateDraft, restoreQueuedPageContext,
  } = attachmentState
  const {
    attachments, quoteAttachments, clearQuoteAttachments, queuedMessageIdRef, setQueuedMessages,
    drainingQueuedMessageRef, queuedMessages, draftHtmlRef, setQuoteAttachments,
  } = composerState
  const { editorRef, omnibarFocusLeaseRef } = focus
  const { isStreaming, canSteerActiveTurn } = history
  const { submitContent } = submission
  const { handleModelChange } = controls

  // Ship a queued message to the host-owned queue. Combines attachment notes
  // into the send text the same way submitContent does, and echoes the raw
  // inputText so the snapshot chip can edit-restore.
  const postQueueCommand = React.useCallback((
    queued: Omit<QueuedComposerMessage, 'id' | 'text'>,
  ): boolean => {
    if (!resolvedChatId) return false
    const { combinedMessage } = prepareChatMessage(
      queued.inputText, queued.imageAttachments, queued.quoteAttachments,
    )
    if (!combinedMessage) return false
    const tabAttachments = buildTabAttachments(queued.mentionContexts)
    postChatCommand({
      type: 'queue',
      chatId: resolvedChatId,
      clientMessageId: createClientMessageId(),
      // Only stamp a runtime for an explicit per-message model pick. The host
      // snapshots its session runtime at enqueue anyway; presence here is the
      // marker that lets edit restore the pick and steer re-stamp it.
      ...(queued.modelSelection
        ? { runtime: runtimeCommandSnapshot(runtimeForModelSelection(queued.modelSelection)) }
        : {}),
      text: combinedMessage,
      inputText: queued.inputText,
      ...(queued.html.trim() ? { htmlContent: queued.html } : {}),
      ...(queued.mentionContexts.length ? { mentionContexts: queued.mentionContexts } : {}),
      ...(queued.imageAttachments.length ? { imageAttachments: queued.imageAttachments } : {}),
      ...(queued.quoteAttachments.length ? { quoteAttachments: queued.quoteAttachments } : {}),
      ...(tabAttachments.length ? { tabAttachments } : {}),
    })
    return true
  }, [postChatCommand, resolvedChatId, runtimeForModelSelection])

  const enqueueContent = React.useCallback((
    content: ChatInputEditorContent,
    mentionContexts: QueuedComposerMessage['mentionContexts'],
    imageAttachments: ChatAttachment[],
  ) => {
    const inputText = content.text.trim()
    if (!inputText && !imageAttachments.length && !quoteAttachments.length) return
    const queued = {
      inputText,
      html: content.html,
      ...(content.modelSelection ? { modelSelection: content.modelSelection } : {}),
      mentionContexts,
      imageAttachments,
      quoteAttachments: [...quoteAttachments],
    }
    if (!hostOwnsQueue || !postQueueCommand(queued)) {
      const { attachmentNote } = prepareChatMessage(inputText, imageAttachments, quoteAttachments)
      const text = inputText || attachmentNote || 'Selected text'
      const id = `queued-${Date.now()}-${++queuedMessageIdRef.current}`
      setQueuedMessages((current) => [...current, { ...queued, id, text }])
    }
    consumePageContext(mentionContexts)
    updateDraft('')
    clearEditorContent(editorRef.current)
    attachments.clearAttachments()
    clearQuoteAttachments()
  }, [
    quoteAttachments,
    hostOwnsQueue,
    postQueueCommand,
    queuedMessageIdRef,
    setQueuedMessages,
    consumePageContext,
    updateDraft,
    editorRef,
    attachments,
    clearQuoteAttachments,
  ])

  const queueContent = React.useCallback(async (content: ChatInputEditorContent) => {
    const mentionContexts = getMentionContexts()
    let imageAttachments: ChatAttachment[]
    try {
      imageAttachments = await materializeImageAttachmentsForSend(attachments.attachments)
    } catch (error) {
      warnChatSend('internal-page:queue-materialize-attachments-failed', {
        message: error instanceof Error ? error.message : String(error),
      })
      return
    }

    enqueueContent(content, mentionContexts, imageAttachments)
  }, [attachments.attachments, enqueueContent, getMentionContexts])

  const steerContent = React.useCallback(async (content: ChatInputEditorContent) => {
    const trimmed = content.text.trim()
    if (!resolvedChatId) return

    if (isStreaming && !canSteerActiveTurn) {
      // Turn is settling — queue instead of steering so it drains as the next turn.
      await queueContent(content)
      return
    }

    const mentionContexts = getMentionContexts()
    let liveAttachments: ChatAttachment[]
    try {
      liveAttachments = await materializeImageAttachmentsForSend(attachments.attachments)
    } catch (error) {
      warnChatSend('internal-page:steer-materialize-attachments-failed', {
        message: error instanceof Error ? error.message : String(error),
      })
      return
    }
    const tabAttachments = buildTabAttachments(mentionContexts)
    if (chatSteerBlockReason({
      attachments: liveAttachments,
      mentionContexts,
      tabAttachments,
    })) {
      // Explicit context requires normal-turn preparation; files are prepared
      // by the steer service without changing the active turn's permissions.
      enqueueContent(content, mentionContexts, liveAttachments)
      return
    }
    const { imageAttachmentMetadata, attachmentNote, combinedMessage } =
      prepareChatMessage(trimmed, liveAttachments, quoteAttachments)
    if (!combinedMessage) return
    const clientMessageId = createClientMessageId()
    const sendRuntime = runtimeForModelSelection(content.modelSelection)
    // Optimistically render the steer bubble inline in the active turn so it
    // shows the instant you steer — parity with the send path. Without this the
    // bubble only appears after the host injects it and streams the notice back,
    // by which time Pi's post-steer "Thinking" shimmer is already on screen
    // above where the bubble belongs (the reported initial flash). Reconciled
    // away by clientMessageId once the injected message arrives.
    setPendingUserMessages((current) => [
      ...current,
      {
        clientMessageId,
        displayText: trimmed || attachmentNote || 'Selected text',
        htmlContent: content.html.trim() ? content.html : undefined,
        createdAt: Date.now(),
        imageAttachments: imageAttachmentMetadata,
        quoteAttachments: [...quoteAttachments],
        pageReferences: pageReferencesFromTabAttachments(tabAttachments),
        providerId: sendRuntime.provider,
        modelId: sendRuntime.model,
        delivery: 'steer',
        turnId: snapshot?.session?.activeTurnId ?? undefined,
        turnIndex: snapshot?.session?.activeTurnIndex ?? undefined,
      },
    ])
    postChatCommand({
      type: 'steer',
      chatId: resolvedChatId,
      clientMessageId,
      runtime: runtimeCommandSnapshot(sendRuntime),
      text: combinedMessage,
      ...(content.html.trim() ? { htmlContent: content.html } : {}),
      ...(mentionContexts.length ? { mentionContexts } : {}),
      ...(liveAttachments.length ? { imageAttachments: liveAttachments } : {}),
      ...(quoteAttachments.length ? { quoteAttachments: [...quoteAttachments] } : {}),
      ...(tabAttachments.length ? { tabAttachments } : {}),
    })
    updateDraft('')
    clearEditorContent(editorRef.current)
    attachments.clearAttachments()
    clearQuoteAttachments()
  }, [
    attachments,
    canSteerActiveTurn,
    clearQuoteAttachments,
    editorRef,
    getMentionContexts,
    isStreaming,
    postChatCommand,
    queueContent,
    enqueueContent,
    quoteAttachments,
    resolvedChatId,
    runtimeForModelSelection,
    setPendingUserMessages,
    snapshot?.session?.activeTurnId,
    snapshot?.session?.activeTurnIndex,
    updateDraft,
  ])

  // Removing the chip rerenders the queue immediately. Keep the watchdog
  // tied to the posted attempt, independent of subsequent queue edits.
  const [pendingDrain, setPendingDrain] = React.useState<{
    id: string
    textLength: number
    chatId: string | null
  } | null>(null)
  React.useEffect(() => {
    if (!pendingDrain || isStreaming || hostOwnsQueue || pendingDrain.chatId !== resolvedChatId) return
    if (drainingQueuedMessageRef.current !== pendingDrain.id) return
    const timer = window.setTimeout(() => {
      if (drainingQueuedMessageRef.current !== pendingDrain.id) return
      // A slow host may still accept the original message. Release only the
      // lock and wake the next message, never send the same chip twice.
      drainingQueuedMessageRef.current = null
      setPendingDrain(null)
      warnChatSend('internal-page:queued-drain-watchdog-cleared', {
        chatId: pendingDrain.chatId,
        queuedMessageId: pendingDrain.id,
        textLength: pendingDrain.textLength,
      })
    }, QUEUED_DRAIN_WATCHDOG_MS)
    return () => window.clearTimeout(timer)
  }, [drainingQueuedMessageRef, hostOwnsQueue, isStreaming, pendingDrain, resolvedChatId])

  const restoreQueuedMessageAfterFailedDrain = React.useCallback((message: QueuedComposerMessage) => {
    if (drainingQueuedMessageRef.current !== message.id) return
    drainingQueuedMessageRef.current = null
    setPendingDrain(null)
    setQueuedMessages((current) => {
      if (current.some((queuedMessage) => queuedMessage.id === message.id)) return current
      return [message, ...current]
    })
  }, [drainingQueuedMessageRef, setQueuedMessages])

  React.useEffect(() => {
    // Host-owned queue mode: the host store drains; this legacy local drain
    // only serves older hosts that don't project composer.queuedMessages.
    if (hostOwnsQueue) return
    if (isStreaming) {
      drainingQueuedMessageRef.current = null
      return
    }

    if (queuedMessages.length === 0) return
    const next = queuedMessages[0]
    if (!next || drainingQueuedMessageRef.current) return
    drainingQueuedMessageRef.current = next.id
    setPendingDrain({ id: next.id, chatId: resolvedChatId, textLength: next.inputText.length })
    setQueuedMessages((current) => current[0]?.id === next.id ? current.slice(1) : current)
    void submitContent(
      {
        text: next.inputText,
        html: next.html,
        ...(next.modelSelection ? { modelSelection: next.modelSelection } : {}),
      },
      {
        mentionContexts: next.mentionContexts,
        imageAttachments: next.imageAttachments,
        quoteAttachments: next.quoteAttachments,
        includeComposerAttachments: false,
        // Queued messages continue an active conversation; the just-finished
        // turn makes it fresh, so the stale-resume gate never applies.
        skipStaleResumeGate: true,
      },
    )
      .then((sent) => {
        if (sent) return
        restoreQueuedMessageAfterFailedDrain(next)
      })
      .catch(() => {
        restoreQueuedMessageAfterFailedDrain(next)
      })
  }, [
    drainingQueuedMessageRef,
    hostOwnsQueue,
    isStreaming,
    pendingDrain,
    queuedMessages,
    resolvedChatId,
    restoreQueuedMessageAfterFailedDrain,
    setQueuedMessages,
    submitContent,
  ])

  const restoreQueuedMessage = React.useCallback((queued: QueuedComposerMessage | ChatPageQueuedMessageSnapshot) => {
    const draft = pageDraft.getSnapshot()
    const nextDraft = [queued.inputText, draft]
      .map(part => part.trim())
      .filter(Boolean)
      .join('\n\n')
    const restoredHtml = joinEditorHtmlFragments(
      editorHtmlFromContent(queued.html, queued.inputText),
      draft.trim() ? editorHtmlFromContent(draftHtmlRef.current, draft) : '',
    )
    updateDraft(nextDraft)
    restoreQueuedPageContext(queued.mentionContexts ?? [])
    if (queued.imageAttachments.length > 0) {
      void attachments.restoreAttachments(queued.imageAttachments)
    }
    setQuoteAttachments((current) => [...current, ...queued.quoteAttachments])
    if ('runtime' in queued && queued.runtime) {
      // The message was queued with an explicit model pick — restore it
      // to the picker so the edited resend keeps the chosen model.
      handleModelChange(queued.runtime.model, {
        model: queued.runtime.model,
        provider: queued.runtime.provider,
        ...(queued.runtime.credentialSource
          ? { credentialSource: queued.runtime.credentialSource }
          : {}),
      })
    } else if ('modelSelection' in queued && queued.modelSelection) {
      handleModelChange(queued.modelSelection.model, queued.modelSelection)
    }
    const focusRevision = pageFocus.capture()
    window.requestAnimationFrame(() => {
      const editor = editorRef.current as BrowserShellRichEditorHandle | null
      editor?.commands?.setContent?.(restoredHtml || nextDraft, { emitUpdate: true })
      if (pageFocus.canFocus(focusRevision) && !omnibarFocusLeaseRef.current.isActive()) focusPageEditor(editor, 'end')
    })
  }, [
    attachments, draftHtmlRef, editorRef, handleModelChange, omnibarFocusLeaseRef,
    pageDraft, restoreQueuedPageContext, setQuoteAttachments, updateDraft,
  ])

  const queueFeature = React.useMemo(() => {
    if (hostOwnsQueue) {
      return createHostQueueFeature({
        hostQueuedMessages, pendingUserMessages, setPendingUserMessages, resolvedChatId, postChatCommand,
        isStreaming, canSteerActiveTurn, restoreQueuedMessage,
        activeTurnId: snapshot?.session?.activeTurnId,
        activeTurnIndex: snapshot?.session?.activeTurnIndex,
      })
    }
    return {
      messages: queuedMessages.map((message) => ({
        id: message.id,
        text: message.text,
        steerBlockedReason: chatSteerBlockReason({ imageAttachments: message.imageAttachments, mentionContexts: message.mentionContexts }) ?? undefined,
      })),
      onDelete: (id: string) => setQueuedMessages((current) => current.filter((message) => message.id !== id)),
      onEdit: (id: string) => {
        const queued = queuedMessages[queuedMessages.length - 1]
        if (!queued || queued.id !== id) return
        setQueuedMessages((current) => current.filter((message) => message.id !== id))
        restoreQueuedMessage(queued)
      },
      onSteer: (id: string) => {
        const queued = queuedMessages.find((message) => message.id === id)
        if (!queued) return
        if (isStreaming && !canSteerActiveTurn) {
          // Turn is settling — leave it queued to drain as the next turn.
          return
        }
        if (!isStreaming) {
          setQueuedMessages((current) => current.filter((message) => message.id !== id))
          void submitContent(
            {
              text: queued.inputText,
              html: queued.html,
              ...(queued.modelSelection ? { modelSelection: queued.modelSelection } : {}),
            },
            {
              mentionContexts: queued.mentionContexts,
              imageAttachments: queued.imageAttachments,
              quoteAttachments: queued.quoteAttachments,
              includeComposerAttachments: false,
              skipStaleResumeGate: true,
            },
          ).catch(() => {})
          return
        }
        if (!resolvedChatId) return
        const { combinedMessage, imageAttachmentMetadata } = prepareChatMessage(
          queued.inputText, queued.imageAttachments, queued.quoteAttachments,
        )
        const tabAttachments = buildTabAttachments(queued.mentionContexts)
        const clientMessageId = createClientMessageId()
        const runtime = runtimeCommandSnapshot(runtimeForModelSelection(queued.modelSelection))
        setQueuedMessages((current) => current.filter((message) => message.id !== id))
        showQueuedSteer({ ...queued, runtime, imageAttachments: imageAttachmentMetadata }, clientMessageId, {
          setPendingUserMessages,
          activeTurnId: snapshot?.session?.activeTurnId,
          activeTurnIndex: snapshot?.session?.activeTurnIndex,
        })
        postChatCommand({
          type: 'steer',
          chatId: resolvedChatId,
          clientMessageId,
          runtime,
          text: combinedMessage,
          ...(queued.html.trim() ? { htmlContent: queued.html } : {}),
          ...(queued.mentionContexts.length ? { mentionContexts: queued.mentionContexts } : {}),
          ...(queued.imageAttachments.length ? { imageAttachments: queued.imageAttachments } : {}),
          quoteAttachments: queued.quoteAttachments,
          ...(tabAttachments.length ? { tabAttachments } : {}),
        })
      },
      onTurnOffQueueing: () => setQueuedMessages([]),
    }
  }, [
    hostOwnsQueue,
    queuedMessages,
    hostQueuedMessages,
    pendingUserMessages,
    setPendingUserMessages,
    resolvedChatId,
    postChatCommand,
    isStreaming,
    canSteerActiveTurn,
    restoreQueuedMessage,
    snapshot?.session?.activeTurnId,
    snapshot?.session?.activeTurnIndex,
    setQueuedMessages,
    runtimeForModelSelection,
    submitContent,
  ])

  return { postQueueCommand, queueContent, steerContent, queueFeature }
}
