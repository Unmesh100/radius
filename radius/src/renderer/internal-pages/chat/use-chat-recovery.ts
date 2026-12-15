import React from 'react'
import type { ChatPageCommand } from '@shared/internal-pages/contracts/chat'
import type { BrowserShellRuntimeSelection } from '@shared/chat/contracts'
import { usePlanReplyFlow } from '@renderer/features/chat/components/use-plan-reply-flow'
import { getCodexImageLimitRecoveryInput } from '@renderer/features/chat/host/chat-error-recovery'
import { findErrorRetryUserMessageEntry } from '@renderer/features/chat/components/chat-surface.helpers'
import { getChatMessageText } from './pending-user-message-reconciliation'
import { createClientMessageId, runtimeCommandSnapshot } from './chat-send-payload'
import type { ChatPageBridge } from './use-chat-page-bridge'
import type { ChatComposerState } from './use-chat-composer-state'
import type { ChatRuntimeSelection } from './use-chat-runtime-selection'
import type { ChatHistory } from './use-chat-history'
import type { ChatSubmission } from './use-chat-submission'

export type ChatRecovery = ReturnType<typeof useChatRecovery>

export function useChatRecovery({ bridge, composerState, selection, history, submission }: {
  bridge: ChatPageBridge
  composerState: Pick<ChatComposerState, 'startSubmitPendingRef' | 'setIsStartSubmitPending' | 'setDismissedErrorMessage' | 'setRecoveryRetryError'>
  selection: Pick<ChatRuntimeSelection, 'runtime' | 'runtimeSelectionAuthoritative' | 'applyOptimisticRuntimePatch'>
  history: Pick<ChatHistory, 'isStreaming' | 'userMessageEntries' | 'surfaceAgentRuns'>
  submission: Pick<ChatSubmission, 'submitText'>
}) {
  const {
    startSubmitError, setStartSubmitError, firstChatSubmit, post, snapshot, resolvedChatId,
    chatCommandResultWaiter, postChatCommand, confirmedMessages, browserTabId, scopeId,
    conversationId, hostVisibilityState,
  } = bridge
  const {
    startSubmitPendingRef, setIsStartSubmitPending, setDismissedErrorMessage,
    setRecoveryRetryError,
  } = composerState
  const { runtime, runtimeSelectionAuthoritative, applyOptimisticRuntimePatch } = selection
  const { isStreaming, userMessageEntries, surfaceAgentRuns } = history
  const { submitText } = submission

  const recoveryInFlightRef = React.useRef<string | null>(null)
  const handleErrorRetry = React.useCallback(() => {
    if (startSubmitError) {
      if (startSubmitPendingRef.current) return
      // Reserve before posting: a local bridge may acknowledge synchronously.
      startSubmitPendingRef.current = true
      setIsStartSubmitPending(true)
      setStartSubmitError(null)
      setDismissedErrorMessage(null)
      void (async () => {
        try {
          await firstChatSubmit.retry(payload => post('newtab:start-chat', payload))
        } finally {
          startSubmitPendingRef.current = false
          setIsStartSubmitPending(false)
        }
      })()
      return
    }
    const recoveryInput = getCodexImageLimitRecoveryInput(runtime.provider, snapshot?.session?.errorMessage)
    if (recoveryInput) {
      if (!resolvedChatId || isStreaming || !runtimeSelectionAuthoritative || recoveryInFlightRef.current) return
      const clientMessageId = createClientMessageId()
      recoveryInFlightRef.current = clientMessageId
      setRecoveryRetryError(null)
      setDismissedErrorMessage(null)
      // An explicit receipt keeps repeated clicks from racing startup. This
      // appends a continuation and leaves both history and composer untouched.
      const result = chatCommandResultWaiter.wait(clientMessageId, {
        operation: 'context-recovery', conversationId: resolvedChatId,
      })
      try {
        postChatCommand({
          type: 'send', chatId: resolvedChatId, clientMessageId,
          runtime: runtimeCommandSnapshot(runtime), preserveDraft: true,
          text: recoveryInput.text,
          codexContextRecovery: recoveryInput.metadata.codexContextRecovery,
        })
      } catch (error) {
        chatCommandResultWaiter.settle({
          clientMessageId, ok: false,
          error: error instanceof Error ? error.message : String(error),
        })
      }
      void result.then((receipt) => {
        if (!receipt.ok) {
          setRecoveryRetryError({ chatId: resolvedChatId,
            message: receipt.error ?? 'The host did not accept conversation recovery.' })
        }
      }).finally(() => {
        if (recoveryInFlightRef.current === clientMessageId) recoveryInFlightRef.current = null
      })
      return
    }
    const retryEntry = findErrorRetryUserMessageEntry(userMessageEntries, confirmedMessages.length)
    if (!retryEntry) {
      setDismissedErrorMessage(null)
      return
    }

    const message = confirmedMessages[retryEntry.messageIndex]
    if (!message || message.role !== 'user') {
      setDismissedErrorMessage(null)
      return
    }

    const text = getChatMessageText(message).trim()
    const htmlContent = typeof message.metadata?.htmlContent === 'string'
      ? message.metadata.htmlContent
      : undefined
    if (!text) {
      setDismissedErrorMessage(null)
      return
    }

    void submitText(text, {
      ...(htmlContent ? { htmlContent } : {}),
      mentionContexts: [],
      includeComposerAttachments: false,
      clearComposerOnSend: false,
      resubmit: {
        messageIndex: retryEntry.messageIndex,
      },
    })
  }, [
    chatCommandResultWaiter,
    confirmedMessages,
    firstChatSubmit,
    isStreaming,
    post,
    postChatCommand,
    recoveryInFlightRef,
    resolvedChatId,
    runtime,
    runtimeSelectionAuthoritative,
    setDismissedErrorMessage,
    setIsStartSubmitPending,
    setRecoveryRetryError,
    setStartSubmitError,
    snapshot?.session?.errorMessage,
    startSubmitError,
    startSubmitPendingRef,
    submitText,
    userMessageEntries,
  ])

  const planReplyActiveConversation = React.useMemo(() => ({
    browserTabId: typeof browserTabId === 'number' ? browserTabId : -1,
    scopeId,
    conversation: {
      id: conversationId ?? 'new-chat',
      label: snapshot?.conversation?.label ?? snapshot?.route.label ?? 'New Chat',
      createdAt: snapshot?.conversation?.createdAt ?? 0,
      lastUsedAt: snapshot?.conversation?.lastUsedAt ?? 0,
      ...(snapshot?.conversation?.lastMessageAt
        ? { lastMessageAt: snapshot.conversation.lastMessageAt }
        : {}),
    },
  }), [
    browserTabId,
    conversationId,
    scopeId,
    snapshot?.conversation?.createdAt,
    snapshot?.conversation?.label,
    snapshot?.conversation?.lastMessageAt,
    snapshot?.conversation?.lastUsedAt,
    snapshot?.route.label,
  ])
  const planReplyHostActions = React.useMemo(() => ({
    setRuntimeSelection: (
      chatIdForRuntime: string,
      runtimePatch: Partial<BrowserShellRuntimeSelection>,
    ) => {
      if (!chatIdForRuntime) return
      applyOptimisticRuntimePatch(runtimePatch, 'plan-reply')
      postChatCommand({
        type: 'select-runtime',
        chatId: chatIdForRuntime,
        runtime: runtimePatch,
      })
    },
    setPendingSeedForBrowserTab: (_browserTabId: number, prompt: string | null | undefined) => {
      if (!prompt) return
      void submitText(prompt)
    },
  }), [applyOptimisticRuntimePatch, postChatCommand, submitText])
  const { activePlanReply, handlePlanReply } = usePlanReplyFlow({
    activeConversation: planReplyActiveConversation,
    agentRuns: surfaceAgentRuns,
    userMessageEntries,
    isStreaming,
    runtimeChatMode: runtime.chatMode,
    lastTurnEnd: snapshot?.session?.lastTurnEnd ?? null,
    hostActions: planReplyHostActions,
  })
  const activePlanProposalId = activePlanReply?.proposal.proposalId ?? null
  React.useEffect(() => {
    if (!activePlanProposalId || hostVisibilityState?.active !== true) return
    post('chat:command', {
      type: 'focus-chat-action',
      browserTabId: hostVisibilityState.browserTabId,
      actionKind: 'plan',
      actionId: activePlanProposalId,
    } satisfies ChatPageCommand)
  }, [activePlanProposalId, hostVisibilityState?.active, hostVisibilityState?.browserTabId, post])

  return { handleErrorRetry, activePlanReply, handlePlanReply }
}
