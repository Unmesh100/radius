import { recordChatCreationSeedCheck } from './creation-monitoring'
import { chatCreationSeed } from './creation-bootstrap'
import { requestChatInspectorOpen } from '@renderer/features/chat/inspector/inspector-navigation'
import { recordChatDeliveryDiagnostic } from '@shared/observability/chat-delivery-diagnostics'
import type { ChatMessage } from '@inspector/contracts'
import React from 'react'
import {
  CHAT_PAGE, type ChatPageCommand, type ChatPageSnapshot, type ChatPageVisibilityStatePayload,
} from '@shared/internal-pages/contracts/chat'
import type { ChatLinkNavigationTarget } from '@shared/chat/link-navigation'
import {
  NEWTAB_GLOBAL_SNAPSHOT_CHANNEL, NEWTAB_TAB_SNAPSHOT_CHANNEL, NEWTAB_START_CHAT_RESULT_CHANNEL,
  sendNewtabSetDefaultBrowser,
} from '@shared/internal-pages/newtab-commands'
import { sendChatSurfaceTerminalFocusChanged } from '@shared/internal-pages/chat-surface-commands'
import type { ProjectGitStatusResponse } from '@shared/project-git/contracts'
import { debugProjectGitBranchSync } from '@renderer/features/project-git/debug/project-git-branch-sync-debug'
import { useContentViewPage } from '@renderer/lib/internal-pages/use-content-view-page'
import { ChatCommandResultWaiter } from './chat-command-result-waiter'
import { FirstChatSubmit } from './first-chat-submit'
import { useChatPageDraft } from './use-chat-page-draft'
import { applyInternalPageAppearance } from '@renderer/lib/internal-pages/theme'
import { blurPageEditor } from '../shared/page-editor-focus'
import { debugChatSend } from '@renderer/features/chat/debug/chat-send-debug-log'
import { useNewtabSnapshot } from '../newtab/use-newtab-snapshot'
import { useChatTitleRequest } from './use-chat-title-request'
import type { PendingUserMessage } from './pending-user-message-reconciliation'
import { chatBootstrapSnapshot } from './bootstrap-snapshot'
import { chatPageContextBootstrap } from './page-context-bootstrap'
import { useChatPageAccent } from './use-chat-page-accent'
import { BOOTSTRAP_PRESENTATION_SEED } from './chat-runtime-seeds'
import { getRadiusCoreChatApi } from './chat-host-api'
import type { BrowserShellRichEditorHandle } from './chat-editor-content'
import type { ChatFocus } from './use-chat-focus'

const DEFAULT_BROWSER_PROMPT_DEBUG_LOGS =
  import.meta.env.VITE_DEFAULT_BROWSER_PROMPT_DEBUG_LOGS === '1'

function logDefaultBrowserPromptDebug(message: string, detail?: unknown): void {
  if (!DEFAULT_BROWSER_PROMPT_DEBUG_LOGS) return
  if (detail === undefined) {
    console.info(message)
    return
  }
  console.info(message, detail)
}

const EMPTY_CHAT_MESSAGES: readonly ChatMessage[] = []

// 'unknown' until the host answers `newtab:default-browser-status-request`:
// the banner is omitted from the first frame (and from the boot shell, which
// must match it pixel-for-pixel) and only appears once the host confirms Radius
// is not the default browser and prompting is allowed.
type DefaultBrowserPromptState = 'unknown' | 'visible' | 'pending' | 'dismissed'

type ChatPageNewtabSnapshotHandlers = {
  applyGlobalSnapshot: ReturnType<typeof useNewtabSnapshot>['applyGlobalSnapshot']
  applyTabSnapshot: ReturnType<typeof useNewtabSnapshot>['applyTabSnapshot']
}

function summarizeChatCommand(command: ChatPageCommand): Record<string, unknown> {
  if (command.type === 'send' || command.type === 'steer') {
    return {
      type: command.type,
      chatId: command.chatId,
      clientMessageId: command.clientMessageId ?? null,
      textLength: command.text.length,
      hasHtmlContent: Boolean(command.htmlContent),
      mentionContextCount: command.mentionContexts?.length ?? 0,
      imageAttachmentCount: command.imageAttachments?.length ?? 0,
      tabAttachmentCount: command.tabAttachments?.length ?? 0,
      isResubmit: command.type === 'send' && Boolean(command.resubmit),
      resubmitMessageIndex: command.type === 'send' ? command.resubmit?.messageIndex ?? null : null,
    }
  }
  if (command.type === 'open-review-diff') {
    return {
      type: command.type,
      chatId: command.chatId,
      projectPath: command.projectPath,
      projectLabel: command.projectLabel ?? null,
      turnId: command.turnId ?? null,
      turnIndex: command.turnIndex ?? null,
      initialFilePath: command.initialFilePath ?? null,
      fileCount: command.files.length,
      filePaths: command.files.map((file) => file.path).slice(0, 25),
    }
  }
  if (command.type === 'set-default-chat-model') {
    return {
      type: command.type,
      model: command.model,
    }
  }
  if ('chatId' in command) {
    return {
      type: command.type,
      chatId: command.chatId,
    }
  }
  return { type: command.type }
}

function getDocumentVisible(): boolean {
  return typeof document === 'undefined' ? true : document.visibilityState !== 'hidden'
}

function subscribeDocumentVisible(onStoreChange: () => void): () => void {
  if (typeof document === 'undefined' || typeof window === 'undefined') return () => {}

  document.addEventListener('visibilitychange', onStoreChange)
  window.addEventListener('pageshow', onStoreChange)
  window.addEventListener('focus', onStoreChange)
  window.addEventListener('blur', onStoreChange)
  return () => {
    document.removeEventListener('visibilitychange', onStoreChange)
    window.removeEventListener('pageshow', onStoreChange)
    window.removeEventListener('focus', onStoreChange)
    window.removeEventListener('blur', onStoreChange)
  }
}

function useDocumentVisible(): boolean {
  const [visible, setVisible] = React.useState(getDocumentVisible)
  React.useEffect(() => {
    // The flip is applied inside a transition on purpose. A synchronous store
    // update here would re-render the whole page inside the visibilitychange
    // dispatch, ahead of the renderer's first frame after a tab return. The
    // transcript DOM is already current (hidden text settles as it arrives),
    // so nothing visible depends on this flag landing in that first frame;
    // letting React yield keeps the first paint on the earliest vsync.
    const update = () => {
      const next = getDocumentVisible()
      recordChatDeliveryDiagnostic('page.visibility', { documentVisible: next, reason: 'document' })
      React.startTransition(() => setVisible(next))
    }
    update()
    return subscribeDocumentVisible(update)
  }, [])
  return visible
}

function isChatPageForegroundForTranscript(
  visibilityState: ChatPageVisibilityStatePayload | null,
  documentVisible: boolean,
): boolean {
  // The document's own lifecycle signal is the renderer's truth about whether
  // it can paint: it flips the moment Chromium shows or hides this widget. The
  // host payload only arrives after the shell's activation commit, so it can
  // trail the first frames after a tab return by tens of milliseconds. Treat
  // either signal as foreground so transcript work never waits on the shell.
  // (A restored or freshly reloaded ContentView can also become paint-visible
  // before the host replays its payload; the same rule covers that.)
  if (documentVisible) return true
  if (!visibilityState) return false

  // `pageVisible` is native/compositor state and can lag a tab activation while
  // the ContentView rebinds. Treat the active chat tab as foreground for
  // transcript work so users never see hidden-tab agent placeholders flash in.
  return visibilityState.pageVisible || visibilityState.active
}

export type ChatPageBridge = ReturnType<typeof useChatPageBridge>

export function useChatPageBridge({ chatId, surfaceId, focus }: {
  chatId: string | null
  surfaceId: string | null
  focus: ChatFocus
}) {
  const {
    toggleTerminalRef, restorePageInputFocus, focusComposerFromShortcutRef, omnibarFocusLeaseRef,
    editorRef, pendingChatInputFocusRef, focusChatInputRef, terminalDockRef, terminalFocusedRef,
    cancelTerminalFocus,
  } = focus

  React.useEffect(() => getRadiusCoreChatApi()?.onInspectorOpen?.(payload => {
    requestChatInspectorOpen(payload.conversationId, payload.target)
  }), [chatId])
  // The boot script subscribes before React loads; paint the snapshot it
  // already holds instead of one skeleton frame before the effect replays it.
  const [snapshot, setSnapshot] = React.useState<ChatPageSnapshot | null>(() => chatBootstrapSnapshot.read(chatId))
  const pageContextBootstrap = React.useSyncExternalStore(
    chatPageContextBootstrap.subscribe, chatPageContextBootstrap.read, chatPageContextBootstrap.read,
  )
  const [startSubmitError, setStartSubmitError] = React.useState<string | null>(null)
  const [acceptedStartChatId, setAcceptedStartChatId] = React.useState<string | null>(null)
  const [firstChatSubmit] = React.useState(() => new FirstChatSubmit())
  const isStartingChat = React.useSyncExternalStore(firstChatSubmit.subscribe, firstChatSubmit.getIsStarting)
  React.useEffect(() => () => firstChatSubmit.dispose(), [firstChatSubmit])
  const [showMissingChat, setShowMissingChat] = React.useState(false)
  const [pendingUserMessages, setPendingUserMessages] = React.useState<PendingUserMessage[]>([])

  const { profileColorHex, updateProfile } = useChatPageAccent()

  const [defaultBrowserPromptState, setDefaultBrowserPromptState] =
    React.useState<DefaultBrowserPromptState>(chatCreationSeed?.defaultBrowserPrompt ?? 'unknown')

  const [hostVisibilityState, setHostVisibilityState] =
    React.useState<ChatPageVisibilityStatePayload | null>(null)

  const newtabSnapshotHandlersRef = React.useRef<ChatPageNewtabSnapshotHandlers | null>(null)

  // Warm newtab adoption (Cmd+T primary path). Ref-indirected because the
  // useContentViewPage handler map is built before the callbacks exist in
  // render order (same pattern as newtabSnapshotHandlersRef).
  const warmNewtabAdoptHandlersRef = React.useRef<{
    adopt: (payload: { adoptId: string }) => void
    commit: (payload: { adoptId: string; browserTabId: number }) => void
  } | null>(null)
  const projectBranchesUpdatedRef = React.useRef<((payload: ProjectGitStatusResponse) => void) | null>(null)

  const chatCommandResultWaiterRef = React.useRef<ChatCommandResultWaiter | null>(null)
  if (chatCommandResultWaiterRef.current === null) {
    chatCommandResultWaiterRef.current = new ChatCommandResultWaiter()
  }
  const chatCommandResultWaiter = chatCommandResultWaiterRef.current
  const branchDropdownBranchesUpdatedRef = React.useRef<((payload: ProjectGitStatusResponse) => void) | null>(null)

  const { info, post } = useContentViewPage(CHAT_PAGE, {
    [NEWTAB_START_CHAT_RESULT_CHANNEL]: (result) => { firstChatSubmit.settle(result) },
    'theme:changed': (appearance) => {
      applyInternalPageAppearance(appearance)
    },
    'profiles:updated': updateProfile,
    'chat:toggle-terminal': (payload) => {
      toggleTerminalRef.current({ focusIfOpen: payload.focusIfOpen === true })
    },
    'chat:visibility-state': (payload) => {
      recordChatDeliveryDiagnostic('page.visibility', {
        pageVisible: payload.pageVisible, active: payload.active, reason: 'native-tab',
        clientMessageId: firstChatSubmit.pendingClientMessageId,
      })
      setHostVisibilityState(payload)
    },
    'chat:command-result': (payload) => {
      chatCommandResultWaiter.settle(payload)
      if (payload.queued) {
        setPendingUserMessages(current => current.filter(message => message.clientMessageId !== payload.clientMessageId))
      }
    },
    'newtab:toggle-terminal': (payload) => {
      toggleTerminalRef.current({ focusIfOpen: payload.focusIfOpen === true })
    },
    'newtab:focus-input': (payload) => {
      if (payload?.restore === true) restorePageInputFocus()
      else focusComposerFromShortcutRef.current()
    },
    'newtab:omnibar-focus-changed': (payload) => {
      const wasActive = omnibarFocusLeaseRef.current.isActive()
      const active = omnibarFocusLeaseRef.current.update(payload)
      if (active) {
        const editor = editorRef.current as BrowserShellRichEditorHandle | null
        blurPageEditor(editor)
      } else if (wasActive && pendingChatInputFocusRef.current) {
        focusChatInputRef.current()
      }
    },
    'terminal:new-tab': () => {
      terminalDockRef.current?.newTerminal()
    },
    'terminal:close-tab': () => {
      terminalDockRef.current?.closeActiveTerminalTab()
    },
    'terminal:interrupt-command': () => {
      terminalDockRef.current?.interruptActiveTerminalCommand()
    },
    'newtab:default-browser-status': ({ isDefault, canPrompt }) => {
      logDefaultBrowserPromptDebug('[internal-chat:default-browser] status', { isDefault, canPrompt })
      if (chatCreationSeed) recordChatCreationSeedCheck('default-browser',
        chatCreationSeed.defaultBrowserPrompt === 'unknown' ? null
          : (chatCreationSeed.defaultBrowserPrompt === 'visible') === (!isDefault && canPrompt))
      setDefaultBrowserPromptState((current) => {
        if (isDefault || !canPrompt) return 'dismissed'
        if (current === 'pending') return 'visible'
        if (current === 'unknown') return 'visible'
        return current
      })
    },
    [NEWTAB_GLOBAL_SNAPSHOT_CHANNEL]: (payload) => {
      newtabSnapshotHandlersRef.current?.applyGlobalSnapshot(payload)
    },
    [NEWTAB_TAB_SNAPSHOT_CHANNEL]: (payload) => {
      newtabSnapshotHandlersRef.current?.applyTabSnapshot(payload)
    },
    'newtab:adopt': (payload) => {
      warmNewtabAdoptHandlersRef.current?.adopt(payload)
    },
    'newtab:adopt-commit': (payload) => {
      warmNewtabAdoptHandlersRef.current?.commit(payload)
    },
    'project-branches:updated': (payload) => {
      debugProjectGitBranchSync('chat-page:project-branches-updated', {
        projectPath: payload.projectPath,
        requestId: payload.requestId ?? null,
        requestKind: payload.requestKind ?? null,
        success: payload.success,
        currentBranch: payload.currentBranch,
      })
      branchDropdownBranchesUpdatedRef.current?.(payload)
      projectBranchesUpdatedRef.current?.(payload)
    },
  })
  const documentVisible = useDocumentVisible()
  const isInternalChatPageVisible = isChatPageForegroundForTranscript(
    hostVisibilityState,
    documentVisible,
  )

  // Before the host has supplied authoritative native-tab visibility, allow
  // the document-visible page to hydrate only its current runway. Kicking off
  // a full-history layout preload in every restored ContentView would make
  // background tabs compete for main/renderer time during startup.
  const canPreloadLayoutPlans = hostVisibilityState !== null && isInternalChatPageVisible

  // Bottom-follow must survive a hidden interval. Dropping the transcript's
  // follow flag with the tab left the hidden transcript at the scroll offset it
  // had when it was hidden while the answer grew below it; re-enabling follow on
  // return then scrolled to the bottom one frame after the answer had already
  // been shown. Once this page has been foreground, keep following: the
  // transcript pins the hidden DOM to the bottom as it settles, so the first
  // frame after a tab return is already the final one.
  const [hasBeenForeground, setHasBeenForeground] = React.useState(false)
  React.useEffect(() => {
    if (isInternalChatPageVisible) setHasBeenForeground(true)
  }, [isInternalChatPageVisible])
  const transcriptFollowsBottom = isInternalChatPageVisible || hasBeenForeground

  React.useEffect(
    () => () => chatCommandResultWaiter.dispose(),
    [chatCommandResultWaiter],
  )

  const handleTerminalFocusChange = React.useCallback((focused: boolean) => {
    terminalFocusedRef.current = focused
    if (!focused) cancelTerminalFocus()
    sendChatSurfaceTerminalFocusChanged(post, focused)
  }, [cancelTerminalFocus, post, terminalFocusedRef])

  const {
    global: newtabGlobalSnapshot,
    tab: newtabTabSnapshot,
    runtimeDefaultsReady,
    runtimeDefaultsAuthoritative,
    setProjectAttachment,
    applyGlobalSnapshot,
    applyTabSnapshot,
  } = useNewtabSnapshot(info, BOOTSTRAP_PRESENTATION_SEED)
  React.useLayoutEffect(() => {
    newtabSnapshotHandlersRef.current = { applyGlobalSnapshot, applyTabSnapshot }
  }, [applyGlobalSnapshot, applyTabSnapshot])

  const postChatCommand = React.useCallback((command: ChatPageCommand) => {
    const chatApi = getRadiusCoreChatApi()
    debugChatSend('internal-page:post-command', {
      ...summarizeChatCommand(command),
      transport: chatApi ? 'chrome.corona.agent' : 'contentViewPage',
      pageUrl: window.location.href,
    })
    if (chatApi) {
      chatApi.sendCommand(command)
      return
    }
    post('chat:command', command)
  }, [post])

  const resolvedChatId = snapshot?.route.chatId ?? chatId ?? acceptedStartChatId
  const { draft: pageDraft, edit: editDraft } = useChatPageDraft(resolvedChatId, surfaceId, postChatCommand)

  const handleOpenLink = React.useCallback((target: ChatLinkNavigationTarget) => {
    postChatCommand({
      type: 'open-link',
      target,
    })
  }, [postChatCommand])

  const requestChatTitle = useChatTitleRequest({ chatId, snapshot, postChatCommand })

  const state = snapshot?.route ?? null
  const context = snapshot?.context

  React.useEffect(() => {
    if (state?.exists !== false) {
      setShowMissingChat(false)
      return undefined
    }

    const id = window.setTimeout(() => setShowMissingChat(true), 350)
    return () => window.clearTimeout(id)
  }, [state?.exists])

  const confirmedMessages = snapshot?.session?.messages ?? EMPTY_CHAT_MESSAGES

  // Host-owned queue: a host that projects composer.queuedMessages owns
  // queueing end-to-end (one store + one drain for every surface, which keeps
  // draining while this tab is backgrounded). The page renders chips from the
  // projection and posts queue commands. Absence means an older host — the
  // legacy page-local queue below stays active as a fallback.
  const hostQueuedMessages = snapshot?.composer?.queuedMessages
  const hostOwnsQueue = Array.isArray(hostQueuedMessages)

  const conversationId = snapshot?.conversation?.id ?? resolvedChatId

  const scopeId = snapshot?.conversation?.scopeId ?? context?.identity.scopeId ?? conversationId ?? 'new-chat'
  const browserTabId = snapshot?.conversation?.browserTabId
    ?? context?.identity.browserTabId
    ?? newtabTabSnapshot.browserTabId

  const handleSetDefaultBrowserClick = React.useCallback(() => {
    logDefaultBrowserPromptDebug('[internal-chat:default-browser] set-default-click', {
      bridgeReady: Boolean(info),
      internalPageUrl: info?.url ?? null,
      promptState: defaultBrowserPromptState,
    })
    setDefaultBrowserPromptState('pending')
    sendNewtabSetDefaultBrowser(post)
  }, [defaultBrowserPromptState, info, post])

  return {
    snapshot, setSnapshot, pageContextBootstrap, startSubmitError, setStartSubmitError,
    acceptedStartChatId, setAcceptedStartChatId, firstChatSubmit, isStartingChat, showMissingChat,
    setShowMissingChat, pendingUserMessages, setPendingUserMessages, profileColorHex,
    defaultBrowserPromptState, setDefaultBrowserPromptState, hostVisibilityState,
    warmNewtabAdoptHandlersRef, projectBranchesUpdatedRef, chatCommandResultWaiter,
    branchDropdownBranchesUpdatedRef, info, post, isInternalChatPageVisible, canPreloadLayoutPlans,
    transcriptFollowsBottom, handleTerminalFocusChange, newtabGlobalSnapshot, newtabTabSnapshot,
    runtimeDefaultsReady, runtimeDefaultsAuthoritative, setProjectAttachment, postChatCommand,
    resolvedChatId, pageDraft, editDraft, handleOpenLink, requestChatTitle, state, context,
    confirmedMessages, hostQueuedMessages, hostOwnsQueue, conversationId, scopeId, browserTabId,
    handleSetDefaultBrowserClick,
  }
}
