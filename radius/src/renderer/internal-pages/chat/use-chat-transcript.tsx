import { useLatestRef } from '@renderer/shared/hooks/use-latest-ref'
import type { MentionContextDescriptor } from '@inspector/contracts'
import type { AgentEventItem } from '@inspector/chat-core'
import { ChatScrollableTranscript, type ChatFileChangeSummaryActionContext } from '@inspector/chat-ui'
import { AsyncQuestionProvider } from '@inspector/chat-ui/tools'
import type { BackgroundTaskStripEntry } from '@inspector/chat-ui/agent-items'
import React from 'react'
import { InternalPageLoading } from '../shared/internal-page-loading'
import type { BrowserShellChatBackgroundTaskStopResponse } from '@shared/chat/contracts'
import { useChatBackgroundTasks } from '@renderer/features/chat/hooks/use-chat-background-tasks'
import { resolveResubmitAttachments } from './resubmit-attachments'
import { AgentItemRenderer } from '@renderer/features/chat/components/agent-item-renderer'
import { BrowserShellUserMessage, type UserMessageAdapters } from '@renderer/features/chat/components/browser-shell-user-message'
import { CitationSourceProvider } from '@renderer/features/chat/components/citation-source-context'
import {
  TRANSPARENT_IMAGE_PLACEHOLDER, type UserMessageEntry,
} from '@renderer/features/chat/components/chat-surface.helpers'
import { modelsForProvider } from '@renderer/features/chat/runtime/browser-shell-runtime-providers'
import { debugChatSend } from '@renderer/features/chat/debug/chat-send-debug-log'
import { SetupPromptCards } from './setup-prompt-cards'
import { buildSkillMentionContent } from '@renderer/features/chat/input/browser-shell-skill-command'
import type { BrowserShellRichEditorHandle } from './chat-editor-content'
import { radiusCoreBackgroundTasksRegistry, getRadiusCoreChatApi } from './chat-host-api'
import type { ChatPageBridge } from './use-chat-page-bridge'
import type { ChatProject } from './use-chat-project'
import type { ChatHistory } from './use-chat-history'
import type { ChatSubmission } from './use-chat-submission'
import type { ChatRuntimeSelection } from './use-chat-runtime-selection'
import type { ChatModelControls } from './use-chat-model-controls'
import type { ChatComposerState } from './use-chat-composer-state'
import type { ChatFocus } from './use-chat-focus'
import type { ChatRecovery } from './use-chat-recovery'

function reviewDiffFilesForCommand(context: ChatFileChangeSummaryActionContext) {
  return context.files.map((file) => ({
    path: file.path,
    ...(typeof file.projectPath === 'string' ? { projectPath: file.projectPath } : {}),
    additions: file.additions,
    deletions: file.deletions,
    ...(typeof file.displayDiffContent === 'string' ? { displayDiffContent: file.displayDiffContent } : {}),
    ...(typeof file.diffContent === 'string' ? { diffContent: file.diffContent } : {}),
    ...(typeof file.firstChangedLine === 'number' ? { firstChangedLine: file.firstChangedLine } : {}),
  }))
}

export function useChatTranscript({
  bridge, project, history, submission, selection, controls, composerState, focus, recovery,
}: {
  bridge: ChatPageBridge
  project: ChatProject
  history: ChatHistory
  submission: Pick<ChatSubmission, 'submitText'>
  selection: Pick<ChatRuntimeSelection, 'runtime'>
  controls: Pick<ChatModelControls, 'gatedModelOptions' | 'providerConnectionStatus'>
  composerState: Pick<ChatComposerState, 'isStartTransitioning'>
  focus: Pick<ChatFocus, 'greetingProjectTriggerRef' | 'toggleMenu' | 'activeMenu' | 'editorRef' | 'focusChatInput'>
  recovery: Pick<ChatRecovery, 'activePlanReply'>
}) {
  const {
    conversationId, postChatCommand, resolvedChatId, context, transcriptFollowsBottom, newtabGlobalSnapshot,
  } = bridge
  const {
    projectPath, projectLabel, hasAttachedProject, isWorktreeCreating, projectTriggerLabel,
  } = project
  const {
    transcriptAgentRuns, isStreaming, messageAttachmentPreviewUrls, isStartSurface, asyncQuestion,
    citationSources, userMessageEntries, visibleTranscriptAgentRuns, modelChangeEvents,
    transcriptIsStreaming, transcriptVirtualization, isResolvingExistingChat,
  } = history
  const submitTextRef = useLatestRef(submission.submitText)
  const { runtime } = selection
  const { gatedModelOptions, providerConnectionStatus } = controls
  const { isStartTransitioning } = composerState
  const { greetingProjectTriggerRef, toggleMenu, activeMenu, editorRef, focusChatInput } = focus
  const { activePlanReply } = recovery

  const backgroundTasks = useChatBackgroundTasks(
    conversationId,
    radiusCoreBackgroundTasksRegistry,
  )

  const canOpenReviewDiff = Boolean(conversationId && projectPath)

  React.useEffect(() => {
    const latestRun = transcriptAgentRuns[transcriptAgentRuns.length - 1]
    debugChatSend('review-diff:handler-state', {
      chatId: conversationId ?? null,
      projectPath,
      projectLabel: projectLabel ?? null,
      enabled: canOpenReviewDiff,
      disabledReason: canOpenReviewDiff
        ? null
        : !conversationId
          ? 'missing-conversation-id'
          : 'missing-project-path',
      isStreaming,
      transcriptAgentRunCount: transcriptAgentRuns.length,
      latestRunId: latestRun?.runId ?? null,
      latestTurnId: latestRun?.turnId ?? null,
      latestItemCount: latestRun?.items.length ?? 0,
    })
  }, [
    canOpenReviewDiff,
    conversationId,
    isStreaming,
    projectLabel,
    projectPath,
    transcriptAgentRuns,
  ])

  const handleReviewFileChanges = React.useCallback((context: ChatFileChangeSummaryActionContext) => {
    const turnId = context.turnId ?? context.run.turnId ?? null
    const files = reviewDiffFilesForCommand(context)
    debugChatSend('review-diff:click', {
      chatId: conversationId ?? null,
      projectPath,
      projectLabel: projectLabel ?? null,
      canOpenReviewDiff,
      disabledReason: canOpenReviewDiff
        ? null
        : !conversationId
          ? 'missing-conversation-id'
          : 'missing-project-path',
      runId: context.run.runId,
      turnId,
      selectedFilePath: context.selectedFilePath ?? null,
      fileCount: files.length,
      filePaths: files.map((file) => file.path).slice(0, 25),
      additions: context.additions,
      deletions: context.deletions,
    })
    if (!conversationId || !projectPath) return
    postChatCommand({
      type: 'open-review-diff',
      chatId: conversationId,
      projectPath,
      projectLabel: projectLabel ?? null,
      turnId,
      turnIndex: context.run.turnIndex,
      initialFilePath: context.selectedFilePath ?? null,
      files,
    })
  }, [
    canOpenReviewDiff,
    conversationId,
    postChatCommand,
    projectLabel,
    projectPath,
  ])

  const handleStopBackgroundTask = React.useCallback(async (task: { taskId: string }): Promise<BrowserShellChatBackgroundTaskStopResponse['status']> => {
    const chatApi = getRadiusCoreChatApi()
    if (!conversationId || !chatApi?.stopBackgroundTask) return 'unreachable'
    try {
      const response = await chatApi.stopBackgroundTask({ conversationId, taskId: task.taskId })
      return response?.status ?? 'unreachable'
    } catch {
      return 'unreachable'
    }
  }, [conversationId])
  const backgroundTaskEntries = React.useMemo<BackgroundTaskStripEntry[]>(
    () => backgroundTasks.map((task) => ({
      key: task.taskId,
      taskId: task.taskId,
      label: task.description,
      detail: task.lastActivity ?? task.kind,
      isSubagent: task.isSubagent,
    })),
    [backgroundTasks],
  )

  const userMessageAdapters = React.useMemo<UserMessageAdapters>(() => ({
    onProviderChange: (provider: string) => modelsForProvider(provider as never),
    onResubmitMessage: async (payload) => {
      const resubmitAttachments = resolveResubmitAttachments(payload)
      debugChatSend('internal-page:resubmit-requested', {
        chatId: resolvedChatId,
        messageIndex: payload.messageIndex,
        action: payload.action,
        combinedTextLength: payload.combinedMessage.length,
        mentionContextCount: payload.body.mentionContexts?.length ?? 0,
        attachmentCount: resubmitAttachments?.length ?? 0,
      })
      const submitted = await submitTextRef.current(payload.combinedMessage, {
        htmlContent: payload.metadata?.htmlContent,
        attachments: resubmitAttachments,
        quoteAttachments: payload.metadata?.quoteAttachments,
        mentionContexts: payload.body.mentionContexts as MentionContextDescriptor[] | undefined,
        includeComposerAttachments: false,
        clearComposerOnSend: false,
        resubmit: {
          messageIndex: payload.messageIndex,
        },
      })
      if (!submitted) {
        throw new Error('Failed to resubmit edited message')
      }
    },
    resolveAttachmentUrl: (attachment) => {
      if (attachment.id && messageAttachmentPreviewUrls.has(attachment.id)) {
        return messageAttachmentPreviewUrls.get(attachment.id) ?? TRANSPARENT_IMAGE_PLACEHOLDER
      }
      return attachment.dataUrl ?? attachment.absolutePath ?? TRANSPARENT_IMAGE_PLACEHOLDER
    },
  }), [messageAttachmentPreviewUrls, resolvedChatId, submitTextRef])

  const renderUserMessage = React.useCallback(
    (
      entry: UserMessageEntry,
      args: Parameters<typeof BrowserShellUserMessage>[0]['args'],
    ) => (
      <BrowserShellUserMessage
        entry={entry}
        args={args}
        runtime={runtime}
        modelOptions={gatedModelOptions}
        providerConnectionStatus={providerConnectionStatus}
        refreshConnectionStatus={() => {}}
        workspacePath={context?.identity.cwdPath}
        adapters={userMessageAdapters}
      />
    ),
    [
      context?.identity.cwdPath,
      gatedModelOptions,
      providerConnectionStatus,
      runtime,
      userMessageAdapters,
    ],
  )

  const renderAgentItem = React.useCallback(
    (item: AgentEventItem, isLast: boolean) => (
      <AgentItemRenderer item={item} isStreaming={isLast} />
    ),
    [],
  )

  const lastSetupPromptDocument = React.useRef<string | null>(null)
  const fillSetupPrompt = (prompt: string, skillId: string) => {
    const editor = editorRef.current as BrowserShellRichEditorHandle | null
    if (!editor?.state) return

    const replace = editor.isEmpty || lastSetupPromptDocument.current === JSON.stringify(editor.getJSON())
    const end = editor.state.doc.content.size
    const filled = editor.commands?.insertContentAt?.(replace ? { from: 0, to: end } : end, {
      type: 'paragraph',
      content: [
        buildSkillMentionContent({ id: skillId }),
        { type: 'text', text: ` ${prompt}` },
      ],
    })

    if (!filled) return
    lastSetupPromptDocument.current = replace ? JSON.stringify(editor.getJSON()) : null
    focusChatInput()
  }

  const shouldRenderStartOverlay = isStartSurface || isStartTransitioning
  const startScreenContent = shouldRenderStartOverlay ? (
    <div
      className={
        isStartTransitioning
          ? 'internal-chat-start-screen internal-chat-start-screen--exiting'
          : 'internal-chat-start-screen'
      }
    >
      <div className="internal-chat-start-greeting">
        <h1>{hasAttachedProject ? <>What should we build in <button
          ref={greetingProjectTriggerRef}
          type="button"
          onClick={() => toggleMenu('greeting-project')}
          aria-expanded={activeMenu === 'greeting-project'}
          aria-haspopup="menu"
          disabled={isWorktreeCreating}
        >{projectTriggerLabel}</button>?</> : 'What can I help you with?'}</h1>
        {!hasAttachedProject && !isStartTransitioning &&
          <SetupPromptCards skills={newtabGlobalSnapshot.skills} onChoose={fillSetupPrompt} onDismiss={focusChatInput} />}
      </div>
    </div>
  ) : null

  const messagesContent = (
    <AsyncQuestionProvider value={asyncQuestion.controls}>
    <CitationSourceProvider sources={citationSources}>
      <ChatScrollableTranscript<UserMessageEntry>
        userMessageEntries={userMessageEntries}
        agentRunEntries={visibleTranscriptAgentRuns}
        modelChangeEvents={modelChangeEvents}
        renderUserMessage={renderUserMessage}
        renderAgentItem={renderAgentItem}
        isStreaming={transcriptIsStreaming}
        isAwaitingAgentEvent={
          isStreaming
          && (
            transcriptAgentRuns.length === 0
            || transcriptAgentRuns[transcriptAgentRuns.length - 1].items.length === 0
          )
        }
        sessionLifecycle={isStartTransitioning ? {
          phase: 'submitted',
          activeTurnIndex: userMessageEntries[0]?.turnIndex ?? 0,
        } : undefined}
        visualStyle="inline-start"
        onReviewFileChanges={canOpenReviewDiff ? handleReviewFileChanges : undefined}
        suppressAgentRunCopyButton={Boolean(activePlanReply)}
        suppressEmptyState
        scrollToBottomOnMount={transcriptFollowsBottom}
        containOffscreenTurnGroups={false}
        virtualizeTurnGroups={transcriptVirtualization}
      />
    </CitationSourceProvider>
    </AsyncQuestionProvider>
  )
  const surfaceMessagesContent = (
    <>
      {isResolvingExistingChat ? <InternalPageLoading kind="chat" /> : messagesContent}
      {startScreenContent}
    </>
  )

  return { handleStopBackgroundTask, backgroundTaskEntries, surfaceMessagesContent }
}
