import type { MentionContextDescriptor } from '@inspector/contracts'
import React from 'react'
import { pageContextForChat, withPageContextMention } from '@shared/chat/chat-page-context'
import { withPageContextAttachment } from '@renderer/features/chat/input/chat-page-context-attachment'
import { sendChatSurfaceOpenSideChat } from '@shared/internal-pages/chat-surface-commands'
import { useDocumentPasteWithin } from '@renderer/shared/hooks/use-document-paste-within'
import { focusPageEditor } from '../shared/page-editor-focus'
import { pageFocus } from '../shared/page-focus'
import { mergeQuoteAttachmentsIntoFeature } from '@renderer/features/chat/host/chat-surface-quote-attachments'
import {
  ACCEPTED_BROWSER_SHELL_ATTACHMENT_TYPES, buildChatInputAttachmentFeature,
} from '@renderer/features/chat/input/browser-shell-image-attachments'
import { extractMentionContextsFromJSON } from '@renderer/features/chat/input/browser-shell-mention-context'
import { createBrowserShellChatInputExtensions } from '@renderer/features/chat/input/browser-shell-chat-input-extensions'
import type { BrowserShellMentionTab } from '@renderer/features/chat/input/browser-shell-mention-tabs'
import { providerForRuntimeModel } from '@renderer/features/chat/runtime/browser-shell-runtime-providers'
import { chatPageContextBootstrap } from './page-context-bootstrap'
import { saveSideChatSelectionDraft } from './side-chat-selection'
import { useLatestValue } from './use-latest-value'
import { editorHtmlFromText, type BrowserShellRichEditorHandle } from './chat-editor-content'
import type { ChatPageBridge } from './use-chat-page-bridge'
import type { ChatProject } from './use-chat-project'
import type { ChatRuntimeSelection } from './use-chat-runtime-selection'
import type { ChatHistory } from './use-chat-history'
import type { ChatComposerState } from './use-chat-composer-state'
import type { ChatFocus } from './use-chat-focus'

function tabIdToMentionNumber(tabId: string, fallback: number): number {
  const normalized = tabId.startsWith('tab:') ? tabId.slice('tab:'.length) : tabId
  const parsed = Number.parseInt(normalized, 10)
  return Number.isFinite(parsed) ? parsed : fallback
}

export type ChatAttachments = ReturnType<typeof useChatAttachments>

export function useChatAttachments({ bridge, project, selection, history, composerState, focus }: {
  bridge: ChatPageBridge
  project: Pick<ChatProject, 'composerProjectPath' | 'projectAttachment'>
  selection: Pick<ChatRuntimeSelection, 'runtime' | 'capabilities'>
  history: Pick<ChatHistory, 'isStreaming'>
  composerState: ChatComposerState
  focus: Pick<ChatFocus, 'editorRef' | 'focusChatInput' | 'omnibarFocusLeaseRef' | 'inputShellRef'>
}) {
  const {
    context, post, newtabTabSnapshot, pageContextBootstrap, resolvedChatId, editDraft, pageDraft,
  } = bridge
  const { composerProjectPath, projectAttachment } = project
  const { runtime, capabilities } = selection
  const { isStreaming } = history
  const {
    dismissedPageContextId, setDismissedPageContextId, draftHydratedRef, draftHtmlRef,
    noteComposerDraftChanged, addQuoteAttachment, attachments, quoteAttachments,
    removeQuoteAttachment, fileInputRef,
  } = composerState
  const { editorRef, focusChatInput, omnibarFocusLeaseRef, inputShellRef } = focus

  const mentionTabs = React.useMemo<BrowserShellMentionTab[]>(() => {
    const activeTabId = context?.currentBrowserTab?.tabId
    return (context?.openBrowserTabs ?? []).map((tab, index) => ({
      tabId: tabIdToMentionNumber(tab.tabId, index + 1),
      title: tab.title?.trim() || tab.url || `Tab ${index + 1}`,
      url: tab.url || '',
      favicon: tab.favicon,
      active: tab.tabId === activeTabId,
    }))
  }, [context?.currentBrowserTab?.tabId, context?.openBrowserTabs])
  const mentionTabsRef = useLatestValue(mentionTabs)
  const mentionWorkspaceRoots = React.useMemo(() => {
    const path = composerProjectPath?.trim()
      || context?.identity.workspaceRootPath?.trim()
      || context?.identity.cwdPath?.trim()
    return path ? [{ path, label: projectAttachment.projectLabel ?? context?.identity.projectLabel ?? undefined }] : []
  }, [
    composerProjectPath,
    context?.identity.cwdPath,
    context?.identity.projectLabel,
    context?.identity.workspaceRootPath,
    projectAttachment.projectLabel,
  ])
  const mentionWorkspaceRootsRef = useLatestValue(mentionWorkspaceRoots)
  // Model-id-wins, matching the send path: the model prefix names the harness
  // this send will actually reach; runtime.provider can lag it.
  const runtimeProviderRef = useLatestValue(providerForRuntimeModel(runtime.model) ?? runtime.provider)
  const isStreamingRef = useLatestValue(isStreaming)
  // Assigned below once submitContent exists (the extensions memo only closes
  // over the ref); dispatches a provider slash command as its own turn.
  const runSlashCommandRef = React.useRef<(text: string) => void>(() => {})
  const handleMentionTabPreviewChange = React.useCallback((tabId: number | null) => {
    post('chat:command', { type: 'preview-tab', tabId })
  }, [post])
  const inputExtensions = React.useMemo(
    () => createBrowserShellChatInputExtensions({
      getMentionTabs: () => mentionTabsRef.current,
      getMentionWorkspaceRoots: () => mentionWorkspaceRootsRef.current,
      onMentionTabPreviewChange: handleMentionTabPreviewChange,
      slashCommandOptions: {
        getProvider: () => runtimeProviderRef.current,
        getIsStreaming: () => isStreamingRef.current,
        onRunSlashCommand: (text) => runSlashCommandRef.current(text),
      },
    }),
    [handleMentionTabPreviewChange, isStreamingRef, mentionTabsRef, mentionWorkspaceRootsRef, runtimeProviderRef],
  )

  const attachedPageContext = pageContextForChat(
    newtabTabSnapshot.chatPageContext ?? pageContextBootstrap.seed,
    resolvedChatId,
    dismissedPageContextId ?? (pageContextBootstrap.seed?.chatId === resolvedChatId
      ? pageContextBootstrap.dismissedPageContextId : null),
  )
  const dismissPageContext = React.useCallback((id: string) => {
    if (pageContextBootstrap.seed?.chatId === resolvedChatId) chatPageContextBootstrap.dismiss(id)
    setDismissedPageContextId(id)
  }, [pageContextBootstrap.seed?.chatId, resolvedChatId, setDismissedPageContextId])
  const getMentionContexts = React.useCallback((): MentionContextDescriptor[] => {
    try {
      return withPageContextMention(extractMentionContextsFromJSON(editorRef.current?.getJSON()), attachedPageContext)
    } catch {
      return withPageContextMention([], attachedPageContext)
    }
  }, [attachedPageContext, editorRef])

  // The seed is an unsent attachment owned by this surface. Consume it only
  // after its exact snapshot has been handed to send/queue, never on a blocked
  // submission or a provider command that deliberately excludes attachments.
  const consumePageContext = React.useCallback((mentions: readonly MentionContextDescriptor[]) => {
    if (attachedPageContext && mentions.some(mention => mention.kind === 'browser-tab' &&
      (mention.tabId ?? mention.id) === attachedPageContext.tabId)) {
      dismissPageContext(attachedPageContext.id)
    }
  }, [attachedPageContext, dismissPageContext])

  const restoreQueuedPageContext = React.useCallback((mentions: readonly MentionContextDescriptor[]) => {
    const seed = newtabTabSnapshot.chatPageContext ?? pageContextBootstrap.seed
    if (seed?.chatId !== resolvedChatId || !mentions.some(mention => mention.kind === 'browser-tab' &&
      (mention.tabId ?? mention.id) === seed.page.tabId)) return
    chatPageContextBootstrap.restore(seed.page.id)
    setDismissedPageContextId(null)
  }, [
    newtabTabSnapshot.chatPageContext,
    pageContextBootstrap.seed,
    resolvedChatId,
    setDismissedPageContextId,
  ])

  const updateDraft = React.useCallback((value: string) => {
    draftHydratedRef.current = true
    draftHtmlRef.current = undefined
    editDraft(value)
  }, [draftHtmlRef, draftHydratedRef, editDraft])

  const handleDraftContentChange = React.useCallback((content: { html: string }) => {
    const html = content.html.trim()
    const next = html && html !== '<p></p>' ? html : undefined
    if (draftHtmlRef.current !== next) noteComposerDraftChanged()
    draftHtmlRef.current = next
  }, [draftHtmlRef, noteComposerDraftChanged])

  const handleAddSelectionToChat = React.useCallback((text: string) => {
    addQuoteAttachment(text)
    focusChatInput()
  }, [addQuoteAttachment, focusChatInput])

  const handleAskSelectionInSideChat = React.useCallback((text: string) => {
    const sideChatId = saveSideChatSelectionDraft(text)
    if (sideChatId) sendChatSurfaceOpenSideChat(post, sideChatId)
    else console.warn('[chat-page] could not save the selection for a side chat')
  }, [post])

  const handleOpenAttachment = React.useCallback(async (id: string) => {
    const focusRevision = pageFocus.capture()
    const attachmentText = await attachments.readAttachmentText(id)
    if (!attachmentText) return

    const existingText = pageDraft.getSnapshot().trim()
    const nextDraft = existingText ? `${existingText}\n\n${attachmentText}` : attachmentText
    updateDraft(nextDraft)
    attachments.removeAttachment(id)

    const restoredHtml = editorHtmlFromText(nextDraft)
    window.requestAnimationFrame(() => {
      const editor = editorRef.current as BrowserShellRichEditorHandle | null
      editor?.commands?.setContent?.(restoredHtml || nextDraft, { emitUpdate: true })
      if (pageFocus.canFocus(focusRevision) && !omnibarFocusLeaseRef.current.isActive()) focusPageEditor(editor, 'end')
    })
  }, [attachments, editorRef, omnibarFocusLeaseRef, pageDraft, updateDraft])

  const baseAttachmentFeature = React.useMemo(
    () => buildChatInputAttachmentFeature(attachments, {
      enabled: capabilities.images !== false,
      onOpen: handleOpenAttachment,
    }),
    [attachments, capabilities.images, handleOpenAttachment],
  )
  const attachmentFeature = React.useMemo(
    () => withPageContextAttachment(
      mergeQuoteAttachmentsIntoFeature(baseAttachmentFeature, quoteAttachments, removeQuoteAttachment),
      attachedPageContext,
      (id: string) => {
        // Removing the page card changes what a held message would send.
        noteComposerDraftChanged()
        dismissPageContext(id)
      },
    ),
    [attachedPageContext, baseAttachmentFeature, dismissPageContext, noteComposerDraftChanged, quoteAttachments, removeQuoteAttachment],
  )
  useDocumentPasteWithin(inputShellRef, attachments.handlePaste)

  const fileInput = (
    <input
      ref={fileInputRef}
      type="file"
      aria-label="Attach files"
      accept={ACCEPTED_BROWSER_SHELL_ATTACHMENT_TYPES}
      multiple
      className="hidden"
      onChange={(event) => {
        attachments.addFiles(event.currentTarget.files ?? [], 'file-picker')
        event.currentTarget.value = ''
      }}
    />
  )

  return {
    runSlashCommandRef, inputExtensions, getMentionContexts, consumePageContext,
    restoreQueuedPageContext, updateDraft, handleDraftContentChange, handleAddSelectionToChat,
    handleAskSelectionInSideChat, attachmentFeature, fileInput,
  }
}
