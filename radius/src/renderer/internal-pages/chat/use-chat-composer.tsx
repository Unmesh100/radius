import type { ChatInputEditorContent } from '@inspector/chat-ui'
import { PermissionApprovalCard, PlanReplyCard, QuestionPromptCard } from '@inspector/chat-ui/tools'
import React from 'react'
import { X } from 'lucide-react'
import type { useChatPageDraft } from './use-chat-page-draft'
import { focusPageEditor } from '../shared/page-editor-focus'
import { COMPOSER_FOCUS_HINT } from './chat-composer-focus'
import { connectPageFocus, pageFocus } from '../shared/page-focus'
import {
  ChatComposerCore, type ChatComposerController,
} from '@renderer/features/chat/components/chat-surface'
import { AgentConnectBanner } from '@renderer/features/chat/components/agent-connect-banner'
import { PlanProgressActivity } from '@renderer/features/chat/plan-progress/plan-progress-pill'
import type { BrowserShellChatEditorHandle } from '@renderer/features/chat/host/types'
import { exitBrowserShellComposerSuggestions } from '@renderer/features/chat/input/browser-shell-editor-suggestions'
import { isBrowserShellSkillSuggestionSendBlocked } from '@renderer/features/chat/input/browser-shell-skill-suggestion'
import { browserTabMentionPluginKey } from '@renderer/features/chat/input/browser-shell-tab-mention-suggestion'
import {
  dismissPrelaunchBootShell, isPrelaunchComposerComposing, oncePrelaunchCompositionSettled,
  readPrelaunchComposerSnapshot,
} from './prelaunch-composer'
import {
  type BrowserShellRichEditorHandle, editorHtmlFromText, type BrowserShellTabMentionEditorHandle,
} from './chat-editor-content'
import type { ChatFocus } from './use-chat-focus'
import type { ChatPageBridge } from './use-chat-page-bridge'
import type { ChatRuntimeSelection } from './use-chat-runtime-selection'
import type { ChatSubmission } from './use-chat-submission'
import type { ChatAttachments } from './use-chat-attachments'
import type { ChatComposerState } from './use-chat-composer-state'
import type { ChatQueue } from './use-chat-queue'
import type { ChatHistory } from './use-chat-history'
import type { ChatProject } from './use-chat-project'
import type { ChatModelControls } from './use-chat-model-controls'
import type { ChatSendGates } from './use-chat-send-gates'
import type { ChatRecovery } from './use-chat-recovery'

type PageComposerController = Omit<ChatComposerController, 'input'>

const ChatPageComposer = React.memo(function ChatPageComposer({ controller, draft }: {
  controller: PageComposerController
  draft: ReturnType<typeof useChatPageDraft>['draft']
}) {
  const input = React.useSyncExternalStore(draft.subscribe, draft.getSnapshot)
  return <ChatComposerCore controller={{ ...controller, input }} />
})

function startComposerDropdownController(controller: PageComposerController): PageComposerController {
  return {
    ...controller,
    showBranchDropdown: false,
    providers: controller.providers
      ? { ...controller.providers, openDirection: 'down' as const }
      : controller.providers,
    models: controller.models
      ? { ...controller.models, openDirection: 'up' as const }
      : controller.models,
  }
}

export function useChatComposer({
  focus, bridge, selection, submission, attachmentState, composerState, queue, history, project,
  controls, gates, recovery,
}: {
  focus: ChatFocus
  bridge: ChatPageBridge
  selection: Pick<ChatRuntimeSelection, 'runtimeSelectionAuthoritative' | 'capabilities'>
  submission: Pick<ChatSubmission, 'submitContent'>
  attachmentState: Pick<ChatAttachments, 'inputExtensions' | 'handleDraftContentChange' | 'updateDraft' | 'attachmentFeature'>
  composerState: Pick<ChatComposerState, 'attachments' | 'isStartSubmitPending' | 'isStartTransitioning'>
  queue: Pick<ChatQueue, 'queueContent' | 'steerContent' | 'queueFeature'>
  history: ChatHistory
  project: ChatProject
  controls: ChatModelControls
  gates: Pick<ChatSendGates, 'staleResumeGate' | 'agentConnectGate'>
  recovery: Pick<ChatRecovery, 'activePlanReply'>
}) {
  const {
    editorRef, omnibarFocusLeaseRef, focusChatInputRef, focusChatInput,
    isTerminalOpen, pendingChatInputFocusRef, cancelTerminalFocus, cardRef,
  } = focus
  const {
    info, pageDraft, context, newtabGlobalSnapshot, isStartingChat, snapshot, resolvedChatId,
    postChatCommand, defaultBrowserPromptState, handleSetDefaultBrowserClick,
    setDefaultBrowserPromptState,
  } = bridge
  const { runtimeSelectionAuthoritative, capabilities } = selection
  const { submitContent } = submission
  const {
    inputExtensions, handleDraftContentChange, updateDraft, attachmentFeature,
  } = attachmentState
  const { attachments, isStartSubmitPending, isStartTransitioning } = composerState
  const { queueContent, steerContent, queueFeature } = queue
  const {
    pendingPermissionSurface, asyncQuestion, planProgressState, isStreaming, surfaceTurns,
    promptHistoryEntries, shouldUseStartComposerController, isStartSurface,
  } = history
  const {
    isWorktreeUnavailable, projectContextFeature, isWorktreeCreating, isWorktreeFailed,
    composerBranchName, branchDropdownProjectGit, composerProjectPath, worktreeFailureMessage,
    startComposerProjectControls,
  } = project
  const {
    permissionsFeature, modesFeature, modelsFeature, intelligenceFeature, speedFeature,
  } = controls
  const { staleResumeGate, agentConnectGate } = gates
  const { activePlanReply } = recovery

  // --- Boot-shell composer handoff -----------------------------------------
  // While this chunk was loading, the boot shell (boot.ts) kept a focused
  // plain-DOM textarea on screen buffering keystrokes. Once the TipTap editor
  // mounts we adopt the buffered text + caret + submit intent, focus the editor, and
  // only then tear the shell down — all in one synchronous block, so no
  // keystroke can land between the two inputs.
  const prelaunchHandoffStartedRef = React.useRef(false)
  const [prelaunchSubmit, setPrelaunchSubmit] = React.useState<{ text: string; html: string } | null>(null)

  const unbindPageFocusRef = React.useRef<(() => void) | null>(null)
  React.useEffect(() => {
    connectPageFocus()
    return () => unbindPageFocusRef.current?.()
  }, [])

  const completePrelaunchComposerHandoff = React.useCallback(() => {
    if (prelaunchHandoffStartedRef.current) return
    prelaunchHandoffStartedRef.current = true

    const finish = () => {
      const snapshot = readPrelaunchComposerSnapshot()
      const editor = editorRef.current as BrowserShellRichEditorHandle | null
      const bufferedText = snapshot?.text ?? ''
      const ownsInput = snapshot?.focused === true && pageFocus.canFocus()
        && !omnibarFocusLeaseRef.current.isActive()
      if (bufferedText) {
        // What the user typed into the (visually empty) boot input wins over
        // any restored draft — that empty input is what they were looking at.
        const html = editorHtmlFromText(bufferedText)
        editor?.commands?.setContent?.(html || bufferedText, { emitUpdate: true })
        const selectionStart = snapshot?.selectionStart ?? bufferedText.length
        const selectionEnd = snapshot?.selectionEnd ?? bufferedText.length
        const caretInsideSingleParagraph =
          selectionStart === selectionEnd
          && selectionStart < bufferedText.length
          && !bufferedText.includes('\n')
        if (caretInsideSingleParagraph) {
          // Plain single-paragraph text maps 1:1 into ProseMirror (+1 for the
          // paragraph open token). Multi-paragraph carets fall back to 'end'.
          if (ownsInput) focusPageEditor(editor, selectionStart + 1)
        } else {
          if (ownsInput) focusPageEditor(editor, 'end')
        }
      } else {
        // Take focus synchronously before the shell (and its focused
        // textarea) unmounts. A background page finishing hydration must
        // never queue focus that can steal input back from the selected tab.
        if (ownsInput) focusPageEditor(editor, 'end')
      }
      if (ownsInput) focusChatInputRef.current()
      if (snapshot?.submitRequested && bufferedText.trim()) {
        // Enter was pressed pre-hydration; replay the send once the host
        // bridge is up (effect below).
        setPrelaunchSubmit({ text: bufferedText, html: editorHtmlFromText(bufferedText) })
      }
      dismissPrelaunchBootShell()
    }

    // queueMicrotask: run after the mount commit's effects (draft restore)
    // so a stored draft can never overwrite the adopted text afterwards.
    if (isPrelaunchComposerComposing()) {
      // Mid-IME composition: let it settle in the textarea first so composed
      // characters are not truncated.
      oncePrelaunchCompositionSettled(() => window.queueMicrotask(finish))
      return
    }
    window.queueMicrotask(finish)
  }, [editorRef, focusChatInputRef, omnibarFocusLeaseRef])

  React.useEffect(() => {
    if (!prelaunchSubmit) return
    // Wait for both the bridge and authoritative runtime state. The boot seed
    // keeps the first frame stable but must never authorize a turn.
    if (!info || !runtimeSelectionAuthoritative) return
    setPrelaunchSubmit(null)
    void submitContent({ text: prelaunchSubmit.text, html: prelaunchSubmit.html }).catch(() => {})
  }, [info, prelaunchSubmit, runtimeSelectionAuthoritative, submitContent])

  const handleEditorReady = React.useCallback((ref: React.MutableRefObject<unknown>) => {
    const editor = ref.current as BrowserShellChatEditorHandle | null
    editorRef.current = editor
    unbindPageFocusRef.current?.()
    const unbind = pageFocus.bind(focusChatInput)
    unbindPageFocusRef.current = unbind
    completePrelaunchComposerHandoff()
    if (!isTerminalOpen) pageFocus.flush()
    return () => {
      if (unbindPageFocusRef.current === unbind) {
        unbind()
        unbindPageFocusRef.current = null
      }
      if (editorRef.current === editor) {
        editorRef.current = null
        pendingChatInputFocusRef.current = false
      }
    }
  }, [
    completePrelaunchComposerHandoff,
    editorRef,
    focusChatInput,
    isTerminalOpen,
    pendingChatInputFocusRef,
  ])

  const handleComposerBlur = React.useCallback(() => {
    pageDraft.flush()
    exitBrowserShellComposerSuggestions(editorRef.current)
  }, [editorRef, pageDraft])

  const editorFeature = React.useMemo(
    () => ({
      workspacePath: context?.identity.cwdPath,
      extensions: inputExtensions,
      onLongTextPaste: capabilities.images !== false ? attachments.addPastedText : undefined,
      onContentChange: handleDraftContentChange,
      onEditorReady: handleEditorReady,
      onFocus: cancelTerminalFocus,
      onSendWithContent: (content: ChatInputEditorContent) => {
        void submitContent(content)
      },
      onQueueWithContent: (content: ChatInputEditorContent) => {
        void queueContent(content)
      },
      onSteerWithContent: (content: ChatInputEditorContent) => {
        void steerContent(content)
      },
      isSendBlocked: (editor: BrowserShellTabMentionEditorHandle | null) => {
        if (!editor?.state) return false
        const mentionState = browserTabMentionPluginKey.getState(editor.state)
        if (mentionState?.active === true) return true
        return isBrowserShellSkillSuggestionSendBlocked(editor)
      },
      onBlur: handleComposerBlur,
    }),
    [
      context?.identity.cwdPath,
      attachments.addPastedText,
      capabilities.images,
      cancelTerminalFocus,
      handleComposerBlur,
      handleDraftContentChange,
      handleEditorReady,
      inputExtensions,
      queueContent,
      steerContent,
      submitContent,
    ],
  )

  const composerController = React.useMemo<PageComposerController>(() => ({
    questionContent: pendingPermissionSurface.pendingPermissionItem?.permissionRequest?.kind === 'question'
      ? <QuestionPromptCard key={pendingPermissionSurface.pendingPermissionItem.permissionRequest.permissionId} item={pendingPermissionSurface.pendingPermissionItem} />
      : pendingPermissionSurface.pendingPermissionItem?.permissionRequest
        ? <PermissionApprovalCard key={pendingPermissionSurface.pendingPermissionItem.permissionRequest.permissionId} item={pendingPermissionSurface.pendingPermissionItem} />
        : asyncQuestion.content,
    activityContent: planProgressState.activePlan
      ? <PlanProgressActivity plan={planProgressState.activePlan} />
      : null,
    setInput: updateDraft,
    isStreaming,
    enterDuringTurn: newtabGlobalSnapshot.enterDuringTurn,
    onStop: isStartingChat && !surfaceTurns.isStreaming && !snapshot?.session?.activeTurnId ? undefined : () => {
      if (!resolvedChatId) return
      postChatCommand({ type: 'cancel', chatId: resolvedChatId })
    },
    sendDisabled: isStartSubmitPending || isStartingChat || isWorktreeUnavailable,
    projectContext: projectContextFeature,
    permissions: permissionsFeature,
    providers: modesFeature,
    models: modelsFeature,
    intelligence: intelligenceFeature,
    speed: speedFeature,
    contextUsage: false,
    attachments: attachmentFeature,
    queue: queueFeature,
    promptHistory: {
      scopeKey: `chat-page:${resolvedChatId ?? 'new-chat'}`,
      entries: promptHistoryEntries,
    },
    preSendNotice: staleResumeGate.notice,
    connectBanner: <AgentConnectBanner banner={agentConnectGate.banner} />,
    editor: editorFeature,
    shortcuts: undefined,
    focusHint: COMPOSER_FOCUS_HINT,
    showBranchDropdown: false,
    branchLifecycleStatus: isWorktreeCreating
      ? 'loading'
      : isWorktreeFailed
        ? 'failed'
        : undefined,
    branchCopyToastContextKey: snapshot?.conversation?.browserTabId ?? resolvedChatId ?? 'new-chat',
    branchFallbackName: composerBranchName,
    branchProjectGit: branchDropdownProjectGit,
    branchProjectPath: isWorktreeUnavailable ? null : composerProjectPath,
  }), [
    attachmentFeature,
    branchDropdownProjectGit,
    composerProjectPath,
    composerBranchName,
    editorFeature,
    intelligenceFeature,
    isWorktreeCreating,
    isWorktreeFailed,
    isWorktreeUnavailable,
    isStreaming,
    isStartSubmitPending,
    isStartingChat,
    surfaceTurns.isStreaming,
    snapshot?.session?.activeTurnId,
    modelsFeature,
    modesFeature,
    newtabGlobalSnapshot.enterDuringTurn,
    permissionsFeature,
    planProgressState.activePlan,
    pendingPermissionSurface.pendingPermissionItem,
    asyncQuestion.content,
    postChatCommand,
    projectContextFeature,
    promptHistoryEntries,
    queueFeature,
    resolvedChatId,
    snapshot?.conversation?.browserTabId,
    speedFeature,
    staleResumeGate.notice,
    agentConnectGate.banner,
    updateDraft,
  ])
  const visibleComposerController = React.useMemo<PageComposerController>(
    () => shouldUseStartComposerController
      ? startComposerDropdownController(composerController)
      : composerController,
    [composerController, shouldUseStartComposerController],
  )

  const composerInputContent = activePlanReply && !asyncQuestion.pending && !pendingPermissionSurface.pendingPermissionItem
    ? (
        <PlanReplyCard
          key={activePlanReply.item.key}
          markdown={activePlanReply.markdown}
          proposal={activePlanReply.proposal}
        />
      )
    : (
        <div ref={cardRef}>
          {isStartSurface && (defaultBrowserPromptState === 'visible' || defaultBrowserPromptState === 'pending') &&
          !isTerminalOpen &&
          !isStartTransitioning ? (
            <section className="newtab-default-browser-prompt" aria-label="Default browser suggestion">
              <div className="newtab-default-browser-copy">
                <span className="newtab-default-browser-copy-full">Radius works best as your default browser</span>
                <span className="newtab-default-browser-copy-compact">Make Radius your default</span>
              </div>
              <div className="newtab-default-browser-actions">
                <button
                  type="button"
                  className="newtab-default-browser-secondary"
                  onClick={handleSetDefaultBrowserClick}
                  disabled={defaultBrowserPromptState === 'pending'}
                >
                  Try for 7 days
                </button>
                <button
                  type="button"
                  className="newtab-default-browser-primary"
                  onClick={handleSetDefaultBrowserClick}
                  disabled={defaultBrowserPromptState === 'pending'}
                >
                  Set default
                </button>
                <button
                  type="button"
                  className="newtab-default-browser-dismiss"
                  onClick={() => setDefaultBrowserPromptState('dismissed')}
                  aria-label="Dismiss default browser suggestion"
                >
                  <X size={16} strokeWidth={1.8} />
                </button>
              </div>
            </section>
          ) : null}
          {worktreeFailureMessage}
          {startComposerProjectControls}
          <ChatPageComposer controller={visibleComposerController} draft={pageDraft} />
        </div>
      )

  return { composerInputContent }
}
