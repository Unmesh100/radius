import { chatCreationSeed } from './creation-bootstrap'
import React from 'react'
import { useChatPageRouteChange } from './use-chat-page-route-change'
import {
  CHAT_PAGE_SURFACE_OWNED_TURN_HYDRATION_VERSION, type ChatPageSnapshot,
} from '@shared/internal-pages/contracts/chat'
import { debugProjectGitBranchSync } from '@renderer/features/project-git/debug/project-git-branch-sync-debug'
import { stripTransientAttachmentData } from '@renderer/features/chat/input/browser-shell-image-attachments'
import {
  loadChatPageState,
  saveChatPageState,
  type PersistedQueuedComposerMessage,
} from './chat-page-state'
import { chatBootstrapSnapshot } from './bootstrap-snapshot'
import { chatPageContextBootstrap } from './page-context-bootstrap'
import { type QueuedComposerMessage, type ChatComposerState } from './use-chat-composer-state'
import { INTERNAL_CHAT_TERMINAL_HEIGHT_PX, type ChatFocus } from './use-chat-focus'
import { clearEditorContent } from './chat-editor-content'
import { BOOTSTRAP_PRESENTATION_SEED } from './chat-runtime-seeds'
import type { ChatPageBridge } from './use-chat-page-bridge'
import type { ChatRuntimeSelection } from './use-chat-runtime-selection'

export const CHAT_PAGE_READY_CAPABILITIES = {
  warmNewtabReset: 1,
  messageReferences: true,
  surfaceOwnedTurnHydration: CHAT_PAGE_SURFACE_OWNED_TURN_HYDRATION_VERSION,
} as const

function queuedMessagesFromPersisted(
  messages: readonly PersistedQueuedComposerMessage[],
): QueuedComposerMessage[] {
  return messages.map((message) => ({
    id: message.id,
    text: message.text,
    inputText: message.inputText,
    html: message.html,
    ...(message.modelSelection ? { modelSelection: message.modelSelection } : {}),
    mentionContexts: message.mentionContexts,
    imageAttachments: message.imageAttachments,
    quoteAttachments: message.quoteAttachments,
  }))
}

export function useChatSession({ composerState, bridge, focus, surfaceId, chatId, selection }: {
  composerState: ChatComposerState
  bridge: ChatPageBridge
  focus: ChatFocus
  surfaceId: string | null
  chatId: string | null
  selection: Pick<ChatRuntimeSelection, 'firstSubmitRuntime' | 'setStartRuntimeOverride' | 'setFirstSubmitRuntime'>
}) {
  const {
    drainingQueuedMessageRef, queuedMessageIdRef,
    setDismissedPageContextId, attachments, clearQuoteAttachments, setQueuedMessages, draftHtmlRef,
    setDismissedErrorMessage, draftHydratedRef, setQuoteAttachments, dispatchedSeedRef,
    startSubmitPendingRef, setIsStartSubmitPending, queuedMessages,
    quoteAttachments, dismissedPageContextId, dismissedErrorMessage,
  } = composerState
  const {
    pageDraft, postChatCommand, snapshot, firstChatSubmit, setPendingUserMessages, setSnapshot,
    setShowMissingChat, post, warmNewtabAdoptHandlersRef, setAcceptedStartChatId,
    acceptedStartChatId, resolvedChatId,
  } = bridge
  const {
    setIsTerminalOpen, setIsTerminalResizing, setTerminalHeightPx, editorRef, isTerminalOpen,
    terminalHeightPx,
  } = focus
  const { firstSubmitRuntime, setStartRuntimeOverride, setFirstSubmitRuntime } = selection

  const skipNextPageStatePersistRef = React.useRef(false)
  const restoreStoredPageState = React.useCallback((nextChatId: string | null) => {
    skipNextPageStatePersistRef.current = true
    drainingQueuedMessageRef.current = null
    queuedMessageIdRef.current = 0
    if (!nextChatId) {
      setDismissedPageContextId(null)
      attachments.clearAttachments()
      clearQuoteAttachments()
      setQueuedMessages([])
      pageDraft.restore('')
      draftHtmlRef.current = undefined
      setIsTerminalOpen(false)
      setIsTerminalResizing(false)
      setTerminalHeightPx(INTERNAL_CHAT_TERMINAL_HEIGHT_PX)
      setDismissedErrorMessage(null)
      draftHydratedRef.current = false
      return
    }

    const stored = loadChatPageState(nextChatId, surfaceId)
    setDismissedPageContextId(stored?.composer.dismissedPageContextId ?? null)
    const storedDraft = stored?.composer.draft ?? ''
    setQueuedMessages(queuedMessagesFromPersisted(stored?.composer.queuedMessages ?? []))
    pageDraft.restore(storedDraft)
    draftHtmlRef.current = undefined
    setIsTerminalOpen(stored?.ui.terminalOpen ?? false)
    setIsTerminalResizing(false)
    setTerminalHeightPx(stored?.ui.terminalHeightPx ?? INTERNAL_CHAT_TERMINAL_HEIGHT_PX)
    setDismissedErrorMessage(stored?.ui.dismissedErrorMessage ?? null)
    draftHydratedRef.current = Boolean(storedDraft)
    attachments.clearAttachments()
    setQuoteAttachments(stored?.composer.quoteAttachments ?? [])
    if (stored?.composer.imageAttachments.length) {
      void attachments.restoreAttachments(stored.composer.imageAttachments)
    }
    if (storedDraft && !surfaceId) {
      postChatCommand({ type: 'set-draft', chatId: nextChatId, value: storedDraft })
    }
  }, [
    attachments,
    clearQuoteAttachments,
    draftHtmlRef,
    draftHydratedRef,
    drainingQueuedMessageRef,
    pageDraft,
    postChatCommand,
    queuedMessageIdRef,
    setDismissedErrorMessage,
    setDismissedPageContextId,
    setIsTerminalOpen,
    setIsTerminalResizing,
    setQueuedMessages,
    setQuoteAttachments,
    setTerminalHeightPx,
    skipNextPageStatePersistRef,
    surfaceId,
  ])

  // --- Warm newtab adoption (Cmd+T primary path) ---------------------------
  // The hidden warm surface is a fully hydrated bare start page. On
  // 'newtab:adopt' it must become pristine SYNCHRONOUSLY (the page is idle
  // and hidden, so the reset is cheap) and ack so the shell never presents a
  // half-reset page; on 'newtab:adopt-commit' (the tab is active now) it
  // re-announces chat:command {type:'ready'} — the chat bridge installed on
  // adoption needs the announcement to deliver identity + start snapshot.
  const warmAdoptReadyRetryTimersRef = React.useRef<number[]>([])
  const snapshotForWarmAdoptRef = React.useRef<ChatPageSnapshot | null>(null)
  React.useLayoutEffect(() => {
    snapshotForWarmAdoptRef.current = snapshot
  }, [snapshot])
  const clearWarmAdoptReadyRetries = React.useCallback(() => {
    for (const timer of warmAdoptReadyRetryTimersRef.current) window.clearTimeout(timer)
    warmAdoptReadyRetryTimersRef.current = []
  }, [])
  const handleWarmNewtabAdopt = React.useCallback((payload: { adoptId: string }) => {
    const adoptId = typeof payload?.adoptId === 'string' ? payload.adoptId : ''
    if (!adoptId) return
    clearWarmAdoptReadyRetries()
    // Reset synchronously: composer text/attachments, queued + pending
    // messages, conversation snapshot, terminal, dismissed error, scroll.
    clearEditorContent(editorRef.current)
    firstChatSubmit.dispose()
    restoreStoredPageState(null)
    setPendingUserMessages([])
    setSnapshot(null)
    setShowMissingChat(false)
    dispatchedSeedRef.current = null
    window.scrollTo(0, 0)
    post('newtab:adopt-ack', { adoptId })
  }, [
    clearWarmAdoptReadyRetries,
    dispatchedSeedRef,
    editorRef,
    firstChatSubmit,
    post,
    restoreStoredPageState,
    setPendingUserMessages,
    setShowMissingChat,
    setSnapshot,
  ])
  const handleWarmNewtabAdoptCommit = React.useCallback(
    (_payload: { adoptId: string; browserTabId: number }) => {
      clearWarmAdoptReadyRetries()
      postChatCommand({
        type: 'ready',
        chatId,
        presentationGeneration: BOOTSTRAP_PRESENTATION_SEED?.generation ?? null,
        capabilities: CHAT_PAGE_READY_CAPABILITIES,
      })
      // Bounded re-announce in case the bridge install races the commit; a
      // delivered snapshot stops the retries.
      for (const delayMs of [150, 450, 1050]) {
        const timer = window.setTimeout(() => {
          if (snapshotForWarmAdoptRef.current) return
          postChatCommand({
            type: 'ready',
            chatId,
            presentationGeneration: BOOTSTRAP_PRESENTATION_SEED?.generation ?? null,
            capabilities: CHAT_PAGE_READY_CAPABILITIES,
          })
        }, delayMs)
        warmAdoptReadyRetryTimersRef.current.push(timer)
      }
    },
    [chatId, clearWarmAdoptReadyRetries, postChatCommand],
  )
  React.useLayoutEffect(() => {
    warmNewtabAdoptHandlersRef.current = {
      adopt: handleWarmNewtabAdopt,
      commit: handleWarmNewtabAdoptCommit,
    }
  }, [handleWarmNewtabAdopt, handleWarmNewtabAdoptCommit, warmNewtabAdoptHandlersRef])
  React.useEffect(() => clearWarmAdoptReadyRetries, [clearWarmAdoptReadyRetries])

  useChatPageRouteChange(chatId, (previousChatId) => {
    if (previousChatId === chatId) {
      // Same transcript, different surface. Keep the stream and restore only
      // the local workspace (draft, uploads, queue and terminal).
      restoreStoredPageState(chatId)
      return
    }
    setAcceptedStartChatId(null)
    if (chatId && !firstChatSubmit.pendingClientMessageId) {
      startSubmitPendingRef.current = false
      setIsStartSubmitPending(false)
    }
    const isInitialResolvedChat = previousChatId === null && chatId !== null
    if (isInitialResolvedChat) {
      setShowMissingChat(false)
      setDismissedErrorMessage(null)
      // A first-submit route adopts this surface's composer. Loading an empty
      // saved draft here would erase input typed while acceptance was pending.
      const isFirstSubmitAdoption = Boolean(firstChatSubmit.pendingClientMessageId)
        || acceptedStartChatId === chatId
        // A snapshot can consume the pending receipt before the route changes.
        // The submitted runtime still identifies this as the same surface.
        || firstSubmitRuntime !== null
      const isInheritedSplitBirth = chatCreationSeed?.runtimeInherited === true
        && chatPageContextBootstrap.read().seed?.chatId === chatId
      if (!isFirstSubmitAdoption && !isInheritedSplitBirth) {
        setStartRuntimeOverride(null)
        setFirstSubmitRuntime(null)
        restoreStoredPageState(chatId)
      }
      return
    }
    setSnapshot(null)
    setStartRuntimeOverride(null)
    setFirstSubmitRuntime(null)
    setShowMissingChat(false)
    setPendingUserMessages([])
    firstChatSubmit.dispose()
    restoreStoredPageState(chatId)
  }, surfaceId)

  React.useEffect(() => {
    chatBootstrapSnapshot.connect(window.contentViewPage, chatId, BOOTSTRAP_PRESENTATION_SEED?.generation ?? null)
    return chatBootstrapSnapshot.subscribe((payload) => {
      if (chatId && payload.route.chatId !== chatId) return
      debugProjectGitBranchSync('chat-page:snapshot-received', {
        routeChatId: payload.route.chatId,
        expectedChatId: chatId,
        projectPath: payload.surface?.git?.projectPath ?? null,
        gitStatus: payload.surface?.git?.status ?? null,
        currentBranch: payload.surface?.git?.currentBranch ?? null,
      })
      if (payload.route.chatId && !firstChatSubmit.pendingClientMessageId) {
        startSubmitPendingRef.current = false
        setIsStartSubmitPending(false)
      }
      setSnapshot(payload)
      if (!surfaceId && !draftHydratedRef.current && typeof payload.composer?.draft === 'string') {
        draftHydratedRef.current = true
        if (!pageDraft.getSnapshot()) pageDraft.restore(payload.composer.draft)
      }
    })
  }, [
    chatId,
    draftHydratedRef,
    firstChatSubmit,
    pageDraft,
    setIsStartSubmitPending,
    setSnapshot,
    startSubmitPendingRef,
    surfaceId,
  ])

  React.useEffect(() => {
    postChatCommand({
      type: 'ready',
      chatId,
      presentationGeneration: BOOTSTRAP_PRESENTATION_SEED?.generation ?? null,
      capabilities: CHAT_PAGE_READY_CAPABILITIES,
    })
  }, [chatId, postChatCommand])

  React.useEffect(() => {
    post('newtab:default-browser-status-request', {})
  }, [post])

  const persistedComposerImageAttachments = React.useMemo(
    () => stripTransientAttachmentData(attachments.attachments.map((attachment) => attachment.metadata)),
    [attachments.attachments],
  )

  React.useEffect(() => {
    if (!resolvedChatId) return
    if (skipNextPageStatePersistRef.current) {
      skipNextPageStatePersistRef.current = false
      return
    }
    saveChatPageState(resolvedChatId, {
      composer: {
        draft: pageDraft.getSnapshot(),
        queuedMessages,
        imageAttachments: persistedComposerImageAttachments,
        quoteAttachments,
        dismissedPageContextId: dismissedPageContextId ?? undefined,
      },
      ui: {
        terminalOpen: isTerminalOpen,
        terminalHeightPx,
        dismissedErrorMessage,
      },
    }, surfaceId)
  }, [
    dismissedErrorMessage,
    dismissedPageContextId,
    pageDraft,
    isTerminalOpen,
    persistedComposerImageAttachments,
    quoteAttachments,
    queuedMessages,
    resolvedChatId,
    surfaceId,
    terminalHeightPx,
    skipNextPageStatePersistRef,
  ])
}
