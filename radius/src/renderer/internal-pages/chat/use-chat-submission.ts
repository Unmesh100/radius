import { type ChatAttachment, type MentionContextDescriptor } from '@inspector/contracts'
import type { ChatInputEditorContent } from '@inspector/chat-ui'
import React from 'react'
import { pageReferencesFromTabAttachments } from '@renderer/features/chat/input/browser-shell-page-references'
import { matchesSubmittedChatDraft } from './first-chat-submit'
import type { ChatSurfaceQuoteAttachment } from '@renderer/features/chat/host/chat-surface-quote-attachments'
import { prepareChatMessage } from './chat-message-content'
import {
  materializeImageAttachmentsForSend, persistImageAttachmentDataUrls,
} from '@renderer/features/chat/input/browser-shell-image-attachments'
import { debugChatSend, warnChatSend } from '@renderer/features/chat/debug/chat-send-debug-log'
import { debugHarnessSelection } from '@renderer/features/chat/debug/harness-selection-debug-log'
import { editorHtmlFromContent, clearEditorContent } from './chat-editor-content'
import { buildTabAttachments, createClientMessageId, runtimeCommandSnapshot } from './chat-send-payload'
import { CHAT_PAGE_READY_CAPABILITIES } from './use-chat-session'
import type { ChatComposerState } from './use-chat-composer-state'
import type { ChatFocus } from './use-chat-focus'
import type { ChatAttachments } from './use-chat-attachments'
import type { ChatPageBridge } from './use-chat-page-bridge'
import type { ChatHistory } from './use-chat-history'
import type { ChatRuntimeSelection } from './use-chat-runtime-selection'

/**
 * The start transition normally ends when the greeting exit animation
 * lands (animationend); this timer is only the safety net for a transition
 * where that animation never runs.
 */
const START_TRANSITION_FALLBACK_MS = 1500

type SubmitTextOptions = {
  htmlContent?: string
  mentionContexts?: MentionContextDescriptor[]
  attachments?: ChatAttachment[]
  imageAttachments?: ChatAttachment[]
  quoteAttachments?: ChatSurfaceQuoteAttachment[]
  resubmit?: {
    messageIndex: number
  }
  includeComposerAttachments?: boolean
  clearComposerOnSend?: boolean
}

type SubmitOptions = SubmitTextOptions & {
  /** Set when re-dispatching a send the stale-resume card already vetted. */
  skipStaleResumeGate?: boolean
  /** Set when re-dispatching a send held until its provider connected. */
  skipAgentConnectGate?: boolean
  /**
   * The composer's draft version when a held send was made. If the draft
   * has changed by the time the send would clear the composer, the send is
   * dropped, or with `sendEvenIfDraftChanged` goes out without clearing.
   */
  heldDraftVersion?: number
  /** Set when the user explicitly released a held send (the stale-session warning). */
  sendEvenIfDraftChanged?: boolean
}

export type ChatSubmission = ReturnType<typeof useChatSubmission>

export function useChatSubmission({
  composerState, focus, attachmentState, bridge, history, selection,
}: {
  composerState: ChatComposerState
  focus: Pick<ChatFocus, 'inputShellRef' | 'editorRef'>
  attachmentState: Pick<ChatAttachments, 'getMentionContexts' | 'updateDraft' | 'consumePageContext' | 'runSlashCommandRef'>
  bridge: ChatPageBridge
  history: Pick<ChatHistory, 'isStreaming' | 'isStartSurface'>
  selection: Pick<ChatRuntimeSelection, 'runtimeSelectionAuthoritative' | 'runtimeForModelSelection' | 'setFirstSubmitRuntime'>
}) {
  const {
    firstMessageSourceTopRef, setIsStartTransitioning,
    agentConnectGateRef, attachments, quoteAttachments, startSubmitPendingRef, staleResumeGateRef,
    setDismissedErrorMessage, setIsStartSubmitPending, draftHtmlRef, setQuoteAttachments,
    clearQuoteAttachments, dispatchedSeedRef,
  } = composerState
  const { inputShellRef, editorRef } = focus
  const {
    getMentionContexts, updateDraft, consumePageContext, runSlashCommandRef,
  } = attachmentState
  const {
    resolvedChatId, firstChatSubmit, setStartSubmitError, setPendingUserMessages, post,
    setAcceptedStartChatId, postChatCommand, pageDraft, confirmedMessages, requestChatTitle,
    chatCommandResultWaiter, snapshot,
  } = bridge
  const { isStreaming, isStartSurface } = history
  const {
    runtimeSelectionAuthoritative, runtimeForModelSelection, setFirstSubmitRuntime,
  } = selection

  const startTransitionCleanupRef = React.useRef<(() => void) | null>(null)
  React.useEffect(() => () => {
    startTransitionCleanupRef.current?.()
    startTransitionCleanupRef.current = null
    document.documentElement.removeAttribute('data-internal-chat-start-transition')
  }, [startTransitionCleanupRef])

  const endStartTransition = React.useCallback(() => {
    startTransitionCleanupRef.current?.()
    startTransitionCleanupRef.current = null
    firstMessageSourceTopRef.current = null
    setIsStartTransitioning(false)
    document.documentElement.removeAttribute('data-internal-chat-start-transition')
  }, [firstMessageSourceTopRef, setIsStartTransitioning, startTransitionCleanupRef])

  const beginStartTransition = React.useCallback(() => {
    // Disarm any prior end triggers without ending the transition just begun.
    startTransitionCleanupRef.current?.()
    if (document.visibilityState === 'hidden' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      endStartTransition()
      return
    }
    firstMessageSourceTopRef.current = inputShellRef.current?.getBoundingClientRect().top ?? null
    document.documentElement.setAttribute('data-internal-chat-start-transition', 'true')
    setIsStartTransitioning(true)

    let cancelled = false
    const finish = () => {
      if (!cancelled) endStartTransition()
    }
    // The greeting owns start-screen cleanup. The first message has a separate,
    // one-shot rise/fade that survives this flag being removed or host acceptance.
    let frameId: number | null = null
    const resolveFromGreetingAnimation = (retry: boolean) => {
      if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
        finish()
        return
      }
      const exits = document.getAnimations().filter((animation) => (
        (animation as CSSAnimation).animationName === 'internalChatStartGreetingExit'
      ))
      if (exits.length > 0) {
        void Promise.all(exits.map((exit) => exit.finished.then(
          () => true,
          () => false,
        ))).then((completionStates) => {
          if (cancelled) return
          if (completionStates.some(Boolean)) {
            finish()
            return
          }
          // A replaced greeting can cancel the animation; check its replacement once.
          frameId = window.requestAnimationFrame(() => resolveFromGreetingAnimation(true))
        })
        return
      }
      if (retry) {
        finish()
        return
      }
      frameId = window.requestAnimationFrame(() => resolveFromGreetingAnimation(true))
    }
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') finish()
    }
    document.addEventListener('visibilitychange', handleVisibilityChange)
    frameId = window.requestAnimationFrame(() => resolveFromGreetingAnimation(false))
    const fallbackTimerId = window.setTimeout(finish, START_TRANSITION_FALLBACK_MS)
    startTransitionCleanupRef.current = () => {
      cancelled = true
      if (frameId !== null) window.cancelAnimationFrame(frameId)
      window.clearTimeout(fallbackTimerId)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [
    endStartTransition,
    firstMessageSourceTopRef,
    inputShellRef,
    setIsStartTransitioning,
    startTransitionCleanupRef,
  ])

  const submitContent = React.useCallback(async (
    content: ChatInputEditorContent,
    options: SubmitOptions = {},
  ): Promise<boolean> => {
    // Read before any wait below: this is the draft the send is made from, and
    // the mentions and page card it carries.
    const draftVersionAtSubmit = options.heldDraftVersion ?? agentConnectGateRef.current?.draftVersion()
    const mentionContextsAtSubmit = options.mentionContexts ?? getMentionContexts()
    const submittedDraft = {
      text: content.plainText ?? content.text,
      html: editorHtmlFromContent(options.htmlContent ?? content.html, content.text),
    }
    debugChatSend('internal-page:submit-content', {
      chatId: resolvedChatId,
      isStreaming,
      textLength: content.text.length,
      htmlLength: content.html.length,
      isResubmit: Boolean(options.resubmit),
      resubmitMessageIndex: options.resubmit?.messageIndex ?? null,
      seededAttachmentCount: options.attachments?.length ?? options.imageAttachments?.length ?? 0,
      liveImageAttachmentCount: attachments.attachments.length,
      quoteAttachmentCount:
        (options.includeComposerAttachments === false ? 0 : quoteAttachments.length)
        + (options.quoteAttachments?.length ?? 0),
    })
    if (isStreaming && !options.resubmit && !firstChatSubmit.pendingClientMessageId) {
      warnChatSend('internal-page:submit-blocked', {
        chatId: resolvedChatId || null,
        isStreaming,
      })
      return false
    }
    // The URL/local-storage seed is a first-paint transport, not an execution
    // authority. Wait for profile/settings or conversation state before a send
    // can carry provider credentials or permission mode into the host.
    if (!runtimeSelectionAuthoritative) {
      return false
    }
    if (startSubmitPendingRef.current) {
      return false
    }

    const sendRuntime = runtimeForModelSelection(content.modelSelection)
    // Pre-submit connect gate: a provider that is not connected cannot run
    // the turn, so hold the send (composer untouched) and offer to connect
    // instead of letting the provider answer with an auth error. The first
    // message of a new chat goes through here too.
    if (!options.skipAgentConnectGate && !firstChatSubmit.pendingClientMessageId) {
      const connectProvider = sendRuntime.provider
      if (await agentConnectGateRef.current?.gate({ content, options }, connectProvider)) {
        debugChatSend('internal-page:submit-held-agent-connect', {
          chatId: resolvedChatId || null,
          provider: connectProvider,
        })
        return false
      }
    }

    // Pre-submit stale-resume gate: hold the send (composer untouched) when
    // resuming this conversation would be expensive. Runs before any composer
    // mutation so Cancel is a no-op.
    if (!options.skipStaleResumeGate && !options.resubmit && resolvedChatId && !firstChatSubmit.pendingClientMessageId && content.text.trim()) {
      const staleGate = staleResumeGateRef.current
      const gateProvider = sendRuntime.provider
      // The warning can sit there while the composer stays editable; remember
      // which draft this send came from.
      const heldOptions = {
        ...options,
        heldDraftVersion: draftVersionAtSubmit,
        mentionContexts: mentionContextsAtSubmit,
      }
      if (staleGate && await staleGate.gate({ content, options: heldOptions }, resolvedChatId, gateProvider)) {
        debugChatSend('internal-page:submit-held-stale-resume', {
          chatId: resolvedChatId,
          provider: gateProvider,
        })
        return false
      }
    }

    // A held send waited on the checks above, and waits again on the
    // attachment reads below. Sending clears the composer, which is only right
    // while it still holds the draft the send was made from. A send released
    // automatically (its provider connected) is dropped once the draft has
    // changed; one the user released explicitly still goes out, and the
    // composer is left as it is.
    const heldDraftChanged = () => options.heldDraftVersion !== undefined
      && agentConnectGateRef.current?.draftVersion() !== options.heldDraftVersion
    const shouldClearComposer = () => options.clearComposerOnSend !== false && !heldDraftChanged()
    if (heldDraftChanged() && !options.sendEvenIfDraftChanged) return false

    const trimmed = content.text.trim()
    let liveAttachments: ChatAttachment[]
    try {
      liveAttachments = options.includeComposerAttachments === false
        ? []
        : await materializeImageAttachmentsForSend(attachments.attachments)
    } catch (error) {
      warnChatSend('internal-page:materialize-attachments-failed', {
        message: error instanceof Error ? error.message : String(error),
      })
      throw error
    }
    const seededAttachments = await persistImageAttachmentDataUrls(
      options.attachments ?? options.imageAttachments ?? [],
    )
    // Last wait before the composer is cleared for an existing chat. (A new
    // chat clears later, and only a draft that still matches what was sent.)
    if (heldDraftChanged() && !options.sendEvenIfDraftChanged) return false
    const imageAttachments = [...liveAttachments, ...seededAttachments]
    const quoteAttachmentsForSend = [
      ...(options.includeComposerAttachments === false ? [] : quoteAttachments),
      ...(options.quoteAttachments ?? []),
    ]
    const { imageAttachmentMetadata, attachmentNote, quoteContext, combinedMessage } =
      prepareChatMessage(trimmed, imageAttachments, quoteAttachmentsForSend)
    if (!combinedMessage) {
      warnChatSend('internal-page:submit-empty-after-normalize', {
        chatId: resolvedChatId,
        liveAttachmentCount: liveAttachments.length,
        seededAttachmentCount: seededAttachments.length,
      })
      return false
    }

    const mentionContexts = mentionContextsAtSubmit
    const tabAttachments = buildTabAttachments(mentionContexts)
    const pageReferences = pageReferencesFromTabAttachments(tabAttachments)
    const htmlContent = (options.htmlContent ?? content.html).trim() || undefined
    const displayText = trimmed || attachmentNote || (quoteContext ? 'Selected text' : 'Attachment')
    const echoUserMessage = (clientMessageId: string) => {
      setPendingUserMessages((current) => [
        ...current,
        {
          clientMessageId,
          displayText,
          htmlContent,
          createdAt: Date.now(),
          imageAttachments: imageAttachmentMetadata,
          quoteAttachments: quoteAttachmentsForSend,
          pageReferences,
          providerId: sendRuntime.provider,
          modelId: sendRuntime.model,
        },
      ])
    }

    if (!resolvedChatId || firstChatSubmit.pendingClientMessageId) {
      // Preparation above awaits attachment persistence; another submit may
      // have claimed the first-message slot while it was running.
      if (startSubmitPendingRef.current) return false
      setFirstSubmitRuntime(sendRuntime)
      if (isStartSurface) {
        beginStartTransition()
      }
      // Local echo: render the first bubble immediately. The start-chat command
      // carries the same clientMessageId into the host-owned queue, so routing
      // and delivery no longer boomerang through a page-drained pending seed.
      const submitPayload = {
        prompt: combinedMessage,
        displayText,
        runtime: {
          provider: sendRuntime.provider,
          model: sendRuntime.model,
          credentialSource: sendRuntime.credentialSource,
          intelligenceLevel: sendRuntime.intelligenceLevel,
          speed: sendRuntime.speed,
          permissionMode: sendRuntime.permissionMode,
          chatMode: sendRuntime.chatMode,
        },
        ...(mentionContexts.length ? { mentionContexts } : {}),
        ...(htmlContent ? { htmlContent } : {}),
        ...(imageAttachments.length ? { imageAttachments } : {}),
        ...(quoteAttachmentsForSend.length ? { quoteAttachments: quoteAttachmentsForSend } : {}),
        ...(tabAttachments.length ? { tabAttachments } : {}),
      }
      const clientMessageId = firstChatSubmit.clientMessageIdFor(submitPayload) ?? createClientMessageId()
      setStartSubmitError(null)
      setDismissedErrorMessage(null)
      startSubmitPendingRef.current = true
      setIsStartSubmitPending(true)
      echoUserMessage(clientMessageId)
      debugHarnessSelection('internal-chat:start-chat-runtime-sent', {
        provider: sendRuntime.provider,
        model: sendRuntime.model,
        credentialSource: sendRuntime.credentialSource ?? null,
        intelligenceLevel: sendRuntime.intelligenceLevel,
        speed: sendRuntime.speed,
        permissionMode: sendRuntime.permissionMode ?? null,
        chatMode: sendRuntime.chatMode ?? 'agent',
        textLength: combinedMessage.length,
      })
      try {
        const result = await firstChatSubmit.submit({ ...submitPayload, clientMessageId }, payload => post('newtab:start-chat', payload), (reply) => {
          startSubmitPendingRef.current = false
          setIsStartSubmitPending(false)
          if (reply.ok) {
            setAcceptedStartChatId(reply.chatId)
            setStartSubmitError(null)
            postChatCommand({ type: 'ready', chatId: reply.chatId,
              capabilities: CHAT_PAGE_READY_CAPABILITIES })
          } else {
            setStartSubmitError(reply.error)
            setPendingUserMessages(current => current.filter(message => message.clientMessageId !== clientMessageId))
            endStartTransition()
          }
        }, () => {
          // The outbox owns the full retry payload before clearing the editor.
          // Late receipts must not clear a new draft, even with identical text.
          if (!shouldClearComposer()) return
          if (matchesSubmittedChatDraft({
            text: pageDraft.getSnapshot(),
            html: editorHtmlFromContent(draftHtmlRef.current, pageDraft.getSnapshot()),
          }, submittedDraft)) {
            updateDraft('')
            clearEditorContent(editorRef.current)
          }
          if (options.includeComposerAttachments !== false) {
            attachments.clearAttachments(liveAttachments.flatMap(attachment => attachment.id ? [attachment.id] : []))
            const sentQuoteIds = new Set(quoteAttachmentsForSend.map(quote => quote.id))
            setQuoteAttachments(current => current.filter(quote => !sentQuoteIds.has(quote.id)))
            consumePageContext(mentionContexts)
          }
        })
        if (!result.ok) {
          setStartSubmitError(result.error)
          setPendingUserMessages(current => current.filter(message => message.clientMessageId !== clientMessageId))
          endStartTransition()
        }
        return result.ok
      } finally {
        startSubmitPendingRef.current = false
        setIsStartSubmitPending(false)
      }
    }

    const clientMessageId = createClientMessageId()
    debugChatSend('internal-page:submit-prepared', {
      chatId: resolvedChatId,
      clientMessageId,
      combinedTextLength: combinedMessage.length,
      displayTextLength: displayText.length,
      hasHtmlContent: Boolean(htmlContent),
      mentionContextCount: mentionContexts.length,
      imageAttachmentCount: imageAttachments.length,
      tabAttachmentCount: tabAttachments.length,
      provider: sendRuntime.provider,
      model: sendRuntime.model,
      credentialSource: sendRuntime.credentialSource ?? null,
      isResubmit: Boolean(options.resubmit),
      resubmitMessageIndex: options.resubmit?.messageIndex ?? null,
    })

    if (isStartSurface) {
      beginStartTransition()
    }
    if (options.resubmit) {
      debugChatSend('internal-page:resubmit-prepared', {
        chatId: resolvedChatId,
        clientMessageId,
        messageIndex: options.resubmit.messageIndex,
        confirmedMessageCount: confirmedMessages.length,
        confirmedUserCount: confirmedMessages.filter((message) => message.role === 'user').length,
      })
      setPendingUserMessages([])
    } else {
      echoUserMessage(clientMessageId)
    }
    const clearComposer = shouldClearComposer()
    if (clearComposer) {
      updateDraft('')
      clearEditorContent(editorRef.current)
      attachments.clearAttachments()
      clearQuoteAttachments()
    }
    requestChatTitle(combinedMessage)
    const commandResultPromise = options.resubmit
      ? chatCommandResultWaiter.wait(clientMessageId, { operation: 'resubmit', conversationId: resolvedChatId })
      : null
    try {
      postChatCommand({
        type: 'send',
        chatId: resolvedChatId,
        clientMessageId,
        runtime: runtimeCommandSnapshot(sendRuntime),
        text: combinedMessage,
        ...(htmlContent ? { htmlContent } : {}),
        ...(mentionContexts.length ? { mentionContexts } : {}),
        ...(imageAttachments.length ? { imageAttachments } : {}),
        ...(quoteAttachmentsForSend.length ? { quoteAttachments: quoteAttachmentsForSend } : {}),
        ...(tabAttachments.length ? { tabAttachments } : {}),
        ...(options.resubmit ? { resubmit: options.resubmit } : {}),
      })
    } catch (error) {
      if (!commandResultPromise) throw error
      chatCommandResultWaiter.settle({
        clientMessageId,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      })
    }
    if (commandResultPromise) {
      const commandResult = await commandResultPromise
      if (!commandResult.ok) {
        throw new Error(commandResult.error ?? 'Host rejected the edited message.')
      }
    }
    if (clearComposer && options.includeComposerAttachments !== false) {
      consumePageContext(mentionContexts)
    }
    return true
  }, [
    agentConnectGateRef,
    getMentionContexts,
    resolvedChatId,
    isStreaming,
    attachments,
    quoteAttachments,
    firstChatSubmit,
    runtimeSelectionAuthoritative,
    startSubmitPendingRef,
    runtimeForModelSelection,
    isStartSurface,
    requestChatTitle,
    chatCommandResultWaiter,
    staleResumeGateRef,
    setPendingUserMessages,
    setFirstSubmitRuntime,
    setStartSubmitError,
    setDismissedErrorMessage,
    setIsStartSubmitPending,
    beginStartTransition,
    post,
    setAcceptedStartChatId,
    postChatCommand,
    endStartTransition,
    pageDraft,
    draftHtmlRef,
    updateDraft,
    editorRef,
    setQuoteAttachments,
    consumePageContext,
    confirmedMessages,
    clearQuoteAttachments,
  ])

  // Composer extensions read the current submit handler through this ref.
  // A provider slash command (/compact) sends immediately as its
  // own turn — no composer text, no attachments, and no stale-resume gate
  // (compaction IS the gate's mitigation, re-prompting would loop).
  runSlashCommandRef.current = (text: string) => {
    void submitContent(
      { text, html: '' },
      {
        mentionContexts: [],
        includeComposerAttachments: false,
        clearComposerOnSend: false,
        skipStaleResumeGate: true,
      },
    )
  }

  const submitText = React.useCallback((
    value: string,
    options?: SubmitTextOptions,
  ) => {
    return submitContent(
      { text: value, html: options?.htmlContent ?? '' },
      options,
    )
  }, [submitContent])

  React.useEffect(() => {
    const seed = snapshot?.composer?.pendingSeed
    const key = seed && resolvedChatId ? `${resolvedChatId}:${seed.prompt}:${seed.htmlContent ?? ''}` : null
    if (!seed || !key || dispatchedSeedRef.current === key || isStreaming) return
    dispatchedSeedRef.current = key
    void submitText(seed.prompt, {
      htmlContent: seed.htmlContent,
      mentionContexts: seed.mentionContexts,
      imageAttachments: seed.imageAttachments,
    }).then((sent) => {
      if (!sent && dispatchedSeedRef.current === key) {
        dispatchedSeedRef.current = null
      }
    }).catch(() => {
      if (dispatchedSeedRef.current === key) {
        dispatchedSeedRef.current = null
      }
    })
  }, [dispatchedSeedRef, isStreaming, resolvedChatId, snapshot?.composer?.pendingSeed, submitText])

  return { submitContent, submitText }
}
