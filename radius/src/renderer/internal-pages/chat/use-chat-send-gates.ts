import React from 'react'
import {
  type BrowserShellChatResumeAdviceRequest, type BrowserShellChatResumeWarningDismissRequest,
} from '@shared/chat/contracts'
import { useAgentConnectGate } from '@renderer/features/chat/hooks/use-agent-connect-gate'
import { useLatestRef } from '@renderer/shared/hooks/use-latest-ref'
import { useStaleResumeGate } from '@renderer/features/chat/hooks/use-stale-resume-gate'
import type { BrowserShellAgentHarnessConnectResponse } from '@shared/agent-auth/contracts'
import { getRadiusCoreChatApi } from './chat-host-api'
import {
  type StaleHeldSubmit, type ConnectHeldSubmit, type ChatComposerState,
} from './use-chat-composer-state'
import type { ChatSubmission } from './use-chat-submission'
import type { ChatPageBridge } from './use-chat-page-bridge'
import type { ChatQueue } from './use-chat-queue'
import type { ChatProject } from './use-chat-project'
import type { ChatHistory } from './use-chat-history'
import type { ChatModelControls } from './use-chat-model-controls'

/**
 * Queue-drain sentinel: parks the user's message while the stale-resume
 * summarize-first flow runs its compact turn. Cleared when streaming starts
 * (normal drain effect) or when the compact send fails.
 */
const STALE_RESUME_COMPACT_HOLD = 'stale-resume-compact-hold'

export type ChatSendGates = ReturnType<typeof useChatSendGates>

export function useChatSendGates({
  submission, bridge, queue, composerState, project, history, controls,
}: {
  submission: Pick<ChatSubmission, 'submitContent'>
  bridge: Pick<ChatPageBridge, 'hostOwnsQueue' | 'resolvedChatId'>
  queue: Pick<ChatQueue, 'postQueueCommand' | 'queueContent'>
  composerState: ChatComposerState
  project: Pick<ChatProject, 'projectPath'>
  history: Pick<ChatHistory, 'visibleError'>
  controls: Pick<ChatModelControls, 'providerConnectionStatus'>
}) {
  const { submitContent } = submission
  const { hostOwnsQueue, resolvedChatId } = bridge
  const { postQueueCommand, queueContent } = queue
  const {
    drainingQueuedMessageRef, staleResumeGateRef, agentConnectGateRef, setDismissedErrorMessage,
    attachments, quoteAttachments, noteComposerDraftChanged,
  } = composerState
  const { projectPath } = project
  const { visibleError } = history
  const { providerConnectionStatus } = controls

  const requestStaleResumeAdvice = React.useCallback(async (request: BrowserShellChatResumeAdviceRequest) => {
    const chatApi = getRadiusCoreChatApi()
    if (!chatApi?.resumeAdvice) return { warn: false }
    return await chatApi.resumeAdvice(request)
  }, [])
  const dismissStaleResumeWarning = React.useCallback(async (request: BrowserShellChatResumeWarningDismissRequest) => {
    await getRadiusCoreChatApi()?.dismissResumeWarning?.(request)
  }, [])
  const proceedHeldStaleSubmit = React.useCallback((held: StaleHeldSubmit) => {
    // The user chose to send this from the warning, so it goes out whatever
    // happened to the composer since. `submitContent` leaves the composer
    // alone if the draft has moved on by the time it would clear it.
    void submitContent(held.content, {
      ...held.options,
      skipStaleResumeGate: true,
      sendEvenIfDraftChanged: true,
    }).catch(() => undefined)
  }, [submitContent])
  const summarizeThenSendHeldSubmit = React.useCallback((held: StaleHeldSubmit, summarizeCommand: string) => {
    if (!held.content.text.trim()) {
      proceedHeldStaleSubmit(held)
      return
    }
    if (hostOwnsQueue && resolvedChatId) {
      // Sequencing rides the host-owned queue: post the compact command ahead
      // of the held message; the store drains in order, waiting for the
      // compact turn to settle before delivering the message.
      const compactPosted = postQueueCommand({
        inputText: summarizeCommand,
        html: '',
        ...(held.content.modelSelection ? { modelSelection: held.content.modelSelection } : {}),
        mentionContexts: [],
        imageAttachments: [],
        quoteAttachments: [],
      })
      if (compactPosted) {
        void queueContent(held.content)
        return
      }
    }
    // Legacy page-local queue: park the message behind a drain hold, run the
    // compact command as its own turn, and let the drain effect deliver the
    // message when compaction ends.
    drainingQueuedMessageRef.current = STALE_RESUME_COMPACT_HOLD
    const releaseHold = () => {
      if (drainingQueuedMessageRef.current === STALE_RESUME_COMPACT_HOLD) {
        drainingQueuedMessageRef.current = null
      }
    }
    void queueContent(held.content)
      .then(() => submitContent(
        {
          text: summarizeCommand,
          html: '',
          ...(held.content.modelSelection ? { modelSelection: held.content.modelSelection } : {}),
        },
        { skipStaleResumeGate: true, includeComposerAttachments: false, clearComposerOnSend: false },
      ))
      .then((sent) => {
        if (!sent) releaseHold()
      })
      .catch(releaseHold)
  }, [
    drainingQueuedMessageRef,
    hostOwnsQueue,
    postQueueCommand,
    proceedHeldStaleSubmit,
    queueContent,
    resolvedChatId,
    submitContent,
  ])
  const staleResumeGate = useStaleResumeGate<StaleHeldSubmit>({
    requestAdvice: requestStaleResumeAdvice,
    dismissWarning: dismissStaleResumeWarning,
    onProceed: proceedHeldStaleSubmit,
    onSummarizeFirst: summarizeThenSendHeldSubmit,
  })
  staleResumeGateRef.current = staleResumeGate

  const connectAgentHarness = React.useCallback(async (
    provider: string,
  ): Promise<BrowserShellAgentHarnessConnectResponse> => {
    const chatApi = getRadiusCoreChatApi()
    if (!chatApi?.connectAuth) return { status: 'needs-settings' }
    return await chatApi.connectAuth({ provider })
  }, [])
  const checkProjectPathRef = useLatestRef(projectPath)
  const checkAgentHarness = React.useCallback(async (
    provider: string,
  ): Promise<BrowserShellAgentHarnessConnectResponse> => {
    const chatApi = getRadiusCoreChatApi()
    if (!chatApi?.connectAuth) return { status: 'not-connected' }
    // The folder lets the main process answer for a project on another Mac,
    // whose chats run there and bring their own sign-in.
    const folder = checkProjectPathRef.current
    return await chatApi.connectAuth({ provider, mode: 'check', ...(folder ? { projectPath: folder } : {}) })
  }, [checkProjectPathRef])
  const openAgentSettings = React.useCallback(() => {
    void window.browserShell.openSettings({ section: 'chat' })
  }, [])
  const proceedConnectHeldSubmit = React.useCallback((held: ConnectHeldSubmit) => {
    void submitContent(held.content, {
      ...held.options,
      skipAgentConnectGate: true,
      heldDraftVersion: agentConnectGateRef.current?.draftVersion(),
    }).catch(() => undefined)
  }, [agentConnectGateRef, submitContent])
  const visibleErrorMessageRef = useLatestRef(visibleError?.message ?? null)
  const dismissErrorForConnectBanner = React.useCallback(() => {
    // The banner takes the place of an error left by an earlier attempt.
    const message = visibleErrorMessageRef.current
    if (message) setDismissedErrorMessage(message)
  }, [setDismissedErrorMessage, visibleErrorMessageRef])
  const agentConnectGate = useAgentConnectGate<ConnectHeldSubmit>({
    connectionStatus: providerConnectionStatus,
    scopeKey: resolvedChatId || 'new-chat',
    connect: connectAgentHarness,
    check: checkAgentHarness,
    openSettings: openAgentSettings,
    onProceed: proceedConnectHeldSubmit,
    onHold: dismissErrorForConnectBanner,
  })
  agentConnectGateRef.current = agentConnectGate
  // Attachments are part of the draft a held send was made from.
  const composerAttachmentsKey = `${attachments.attachments.map(item => item.id).join(',')}|${quoteAttachments.map(item => item.id).join(',')}`
  React.useEffect(() => {
    noteComposerDraftChanged()
  }, [composerAttachmentsKey, noteComposerDraftChanged])

  return { staleResumeGate, agentConnectGate }
}
