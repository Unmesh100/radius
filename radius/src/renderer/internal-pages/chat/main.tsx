import { initSentryRenderer } from '@renderer/lib/observability/sentry-runtime'
import { startSentryReplay } from '@renderer/lib/observability/sentry-runtime'
import { startChatReplayAfterHandoff } from './replay-startup'
import '../newtab/components/worktree-creation-failure.css'
import { BackgroundTasksStrip } from '@inspector/chat-ui/agent-items'
import React from 'react'
import { createRoot } from 'react-dom/client'
import { parseChatPageUrl, parseSubagentPageUrl } from '@shared/chat/chat-url'
import { sendChatSurfaceOpenUrlInSplit } from '@shared/internal-pages/chat-surface-commands'
import { buildRadiusCoreTerminalPopoutPageUrl } from '@shared/internal-pages/urls'
import { FirstChatSubmitErrorBanner } from './first-chat-submit-error-banner'
import { InternalPageLoading } from '../shared/internal-page-loading'
import { registerInternalPageThemeBootstrap } from '@renderer/lib/internal-pages/theme'
import { SentryErrorBoundary } from '@renderer/lib/observability/SentryErrorBoundary'
import { BrowserShortcutsProvider } from '@renderer/lib/shortcuts/browser-shortcuts-provider'
import { ChatSurfaceCore } from '@renderer/features/chat/components/chat-surface'
import { BrowserShellChatErrorBanner } from '@renderer/features/chat/components/chat-error-banner'
import { buildChatSurfaceAccentStyle } from '@renderer/features/chat/components/chat-surface.helpers'
import { installRadiusCoreSurfaceBrowserShellShim } from '@renderer/features/radius-core-surfaces/browser-shell-shim'
import { readInternalPageSubagents, readInternalPageInspector } from './chat-host-api'
import { useChatFocus } from './use-chat-focus'
import { useChatPageBridge } from './use-chat-page-bridge'
import { useChatComposerState } from './use-chat-composer-state'
import { useChatRuntimeSelection } from './use-chat-runtime-selection'
import { useChatSession } from './use-chat-session'
import { useChatHistory } from './use-chat-history'
import { useChatProject } from './use-chat-project'
import { useChatModelControls } from './use-chat-model-controls'
import { useChatAttachments } from './use-chat-attachments'
import { useChatSubmission } from './use-chat-submission'
import { useChatRecovery } from './use-chat-recovery'
import { useChatQueue } from './use-chat-queue'
import { useChatSendGates } from './use-chat-send-gates'
import { useChatComposer } from './use-chat-composer'
import { useChatTranscript } from './use-chat-transcript'
import '@renderer/shared/styles/browser-shell.css'

// Terminal dock: xterm + addons + framer-motion; only visible once opened.
const ProjectTerminalDock = React.lazy(async () => ({
  default: (await import('@renderer/features/terminal/project-terminal-dock')).ProjectTerminalDock,
}))

// Benchmark surface (?benchmark=render): dev/CI-only page.
const ChatRenderBenchmarkPage = React.lazy(async () => ({
  default: (await import('./chat-render-benchmark')).ChatRenderBenchmarkPage,
}))

// Mirrors isChatRenderBenchmarkMode in ./chat-render-benchmark.tsx (which
// keeps the canonical constants + automation API) without statically
// importing that module, so the benchmark surface stays a lazy chunk.
function isChatRenderBenchmarkMode(rawUrl = window.location.href): boolean {
  try {
    const url = new URL(rawUrl)
    return (
      url.searchParams.get('benchmark') === 'render'
      || url.searchParams.get('chatRenderBenchmark') === '1'
    )
  } catch {
    return false
  }
}

const CHAT_ROUTE_REPLACED_EVENT = 'browser-shell:chat-route-replaced'

/**
 * Report errors that fired during the boot-shell window (before this module
 * — and Sentry with it — loaded). The boot entry buffers them on `window`;
 * see boot.ts. The dynamic import resolves from this same chunk, so it adds
 * no network cost — it only avoids a second static import of sentry-runtime
 * (the entrypoint contract test pins the first import line).
 */
function flushChatBootShellErrors(): void {
  const holder = window as Window & {
    __radiusChatBootErrors?: Array<{ message: string; stack?: string; source: string }>
  }
  const buffered = holder.__radiusChatBootErrors
  delete holder.__radiusChatBootErrors
  if (!Array.isArray(buffered) || buffered.length === 0) return
  void import('@renderer/lib/observability/sentry-runtime').then(({ withSentryRenderer }) => {
    withSentryRenderer((sentry) => {
      for (const entry of buffered) {
        const error = new Error(`[chat-boot:${entry.source}] ${entry.message}`)
        if (entry.stack) error.stack = entry.stack
        sentry.captureException(error)
      }
    })
  })
}

initSentryRenderer({ deferReplay: true })
flushChatBootShellErrors()
startChatReplayAfterHandoff(startSentryReplay)
registerInternalPageThemeBootstrap()
installRadiusCoreSurfaceBrowserShellShim()
document.documentElement.dataset.page = 'chat'

function ChatInternalPage({ chatId, surfaceId }: { chatId: string | null; surfaceId: string | null }) {
  const focus = useChatFocus()
  const bridge = useChatPageBridge({ chatId, surfaceId, focus })
  const composerState = useChatComposerState({ chatId, surfaceId })
  const selection = useChatRuntimeSelection({ bridge })
  useChatSession({ composerState, bridge, focus, surfaceId, chatId, selection })
  const history = useChatHistory({ bridge, composerState })
  const project = useChatProject({ bridge, focus, composerState, selection, history })
  const controls = useChatModelControls({ selection, bridge, history, composerState })
  const attachmentState = useChatAttachments({
    bridge, project, selection, history, composerState, focus,
  })
  const submission = useChatSubmission({
    composerState, focus, attachmentState, bridge, history, selection,
  })
  const recovery = useChatRecovery({ bridge, composerState, selection, history, submission })
  const queue = useChatQueue({
    bridge, selection, attachmentState, composerState, focus, history, submission, controls,
  })
  const gates = useChatSendGates({
    submission, bridge, queue, composerState, project, history, controls,
  })
  const composer = useChatComposer({
    focus, bridge, selection, submission, attachmentState, composerState, queue, history, project,
    controls, gates, recovery,
  })
  const transcript = useChatTranscript({
    bridge, project, history, submission, selection, controls, composerState, focus, recovery,
  })

  const {
    browserTabId, conversationId, scopeId, profileColorHex, state, showMissingChat, post,
    handleTerminalFocusChange, startSubmitError, snapshot, hostVisibilityState, resolvedChatId,
    context, handleOpenLink,
  } = bridge
  const {
    fallbackNewtabTerminalId, isTerminalOpen, terminalHeightPx, isTerminalResizing,
    terminalDockRef, terminalFocusRequestId, closeTerminalAndFocusChatInput, setTerminalHeightPx,
    setIsTerminalResizing, inputShellRef,
  } = focus
  const {
    isStartSurface, visibleError, transcriptAgentRuns, planProgressState, citationSources,
    isStreaming,
  } = history
  const { projectPath, projectLabel } = project
  const { activePlanReply, handleErrorRetry, handlePlanReply } = recovery
  const { surfaceMessagesContent, backgroundTaskEntries, handleStopBackgroundTask } = transcript
  const { handleAddSelectionToChat, handleAskSelectionInSideChat, fileInput } = attachmentState
  const { setDismissedErrorMessage, attachments } = composerState
  const { capabilities } = selection
  const { composerInputContent } = composer
  const { submitContent } = submission

  const newtabTerminalId = typeof browserTabId === 'number'
    ? `newtab-terminal-tab-${browserTabId}`
    : fallbackNewtabTerminalId
  const terminalConversationId = conversationId ?? newtabTerminalId
  const terminalScopeId = conversationId ? scopeId : newtabTerminalId
  const canRenderTerminalDock = Boolean(terminalConversationId)
  const shouldReserveTerminalDockSpace = canRenderTerminalDock && isTerminalOpen && !isStartSurface

  const chatLayoutStyle = React.useMemo(
    () => buildChatSurfaceAccentStyle(profileColorHex),
    [profileColorHex],
  )

  if (state?.exists === false && showMissingChat) {
    return (
      <main className="flex h-full min-h-0 items-center justify-center bg-[var(--chat-canvas,var(--theme-bg-primary,#fff))] text-sm text-neutral-500">
        Chat not found
      </main>
    )
  }

  return (
    <ChatSurfaceCore
      controller={{
        className: isStartSurface
          ? 'internal-chat-surface internal-chat-surface--start'
          : 'internal-chat-surface',
        style: chatLayoutStyle,
        presentation: 'fullscreen',
        bottomDockHeight: shouldReserveTerminalDockSpace ? terminalHeightPx : 0,
        bottomDockOpen: shouldReserveTerminalDockSpace,
        bottomDockResizing: shouldReserveTerminalDockSpace && isTerminalResizing,
        bottomDock: canRenderTerminalDock ? (
          // Lazy chunk: mounts a tick after hydration (invisible — the dock
          // renders closed) and keeps xterm out of the main chat-app chunk.
          <React.Suspense fallback={null}>
          <ProjectTerminalDock
            ref={terminalDockRef}
            allowHomeDirectory
            browserTabId={typeof browserTabId === 'number' ? browserTabId : undefined}
            conversationId={terminalConversationId}
            focusRequestId={terminalFocusRequestId}
            height={terminalHeightPx}
            isOpen={isTerminalOpen}
            onClose={closeTerminalAndFocusChatInput}
            onHeightChange={setTerminalHeightPx}
            onResizeStateChange={setIsTerminalResizing}
            onOpenTerminalInSplit={(terminalInstanceId, options) => {
              sendChatSurfaceOpenUrlInSplit(
                post,
                buildRadiusCoreTerminalPopoutPageUrl({
                  scopeId: terminalScopeId,
                  conversationId: terminalConversationId,
                  terminalInstanceId,
                  projectPath,
                  projectLabel,
                  allowHomeDirectory: true,
                  terminalTabs: options?.terminalTabs,
                  transferTerminalTabs: options?.transferTerminalTabs,
                }),
              )
            }}
            onTerminalFocusChange={handleTerminalFocusChange}
            projectLabel={projectLabel}
            projectPath={projectPath}
            scopeId={terminalScopeId}
          />
          </React.Suspense>
        ) : null,
        compactInputGap: Boolean(activePlanReply),
        messagesContent: surfaceMessagesContent,
        textSelectionActions: {
          onAddToChat: handleAddSelectionToChat,
          onAskInSideChat: handleAskSelectionInSideChat,
        },
        permissionBanner: null,
        authFallbackBanner: null,
        errorBanner: startSubmitError ? (
          <FirstChatSubmitErrorBanner
            error={visibleError?.message ?? null}
            onRetry={handleErrorRetry}
            onDismiss={() => setDismissedErrorMessage(startSubmitError)}
          />
        ) : (
          <BrowserShellChatErrorBanner
            error={visibleError}
            onRetry={handleErrorRetry}
            onDismiss={() => setDismissedErrorMessage(visibleError?.message ?? null)}
          />
        ),
        inputShellRef,
        isDragOver: attachments.isDragOver,
        dragHandlers: capabilities.images === false
          ? undefined
          : {
              onDragEnterCapture: attachments.handleDragEnter,
              onDragOverCapture: attachments.handleDragOver,
              onDragLeaveCapture: attachments.handleDragLeave,
              onDropCapture: attachments.handleDrop,
            },
        fileInput,
        fadeOutContent: false,
        inputContent: composerInputContent,
        subagents: { runs: transcriptAgentRuns, read: readInternalPageSubagents },
        inspector: { api: readInternalPageInspector, chatTitle: snapshot?.conversation?.label ?? snapshot?.route.label,
          inSplitPane: hostVisibilityState?.inSplitPane === true, plan: planProgressState.activePlan, sources: citationSources,
          backgroundTasks: backgroundTaskEntries.length ? <BackgroundTasksStrip tasks={backgroundTaskEntries} onStopTask={handleStopBackgroundTask} presentation="inline" /> : null },
        toolHost: {
          conversationId: resolvedChatId ?? undefined,
          onVisualizationFollowUp: async prompt => {
            if (isStreaming) throw new Error('Wait for the current response to finish before sending a follow-up.')
            const accepted = await submitContent({ text: prompt, html: '' }, { includeComposerAttachments: false, clearComposerOnSend: false })
            if (!accepted) throw new Error('The follow-up was not sent. Check the chat status and try again.')
          },
          isStreaming,
          browserTabs: context?.openBrowserTabs,
          workspacePath: projectPath ?? context?.identity.cwdPath,
          onPlanReply: handlePlanReply,
          onOpenLink: handleOpenLink,
        },
      }}
    />
  )
}

const SubagentInternalPage = React.lazy(() => import('./subagent-internal-page'))

function ChatPageRoot() {
  const [chatId, setChatId] = React.useState(() => parseChatPageUrl(window.location.href))
  const [subagentRoute, setSubagentRoute] = React.useState(() => parseSubagentPageUrl(window.location.href))
  const [surfaceId, setSurfaceId] = React.useState(() => {
    try {
      return new URL(window.location.href).searchParams.get('surfaceId')?.trim() || null
    } catch {
      return null
    }
  })
  const [isBenchmarkMode, setIsBenchmarkMode] = React.useState(() => isChatRenderBenchmarkMode())

  React.useEffect(() => {
    const handleRouteReplaced = (event: Event) => {
      const detail = (event as CustomEvent<{ chatId?: string | null; url?: string }>).detail
      const rawUrl = detail?.url ?? window.location.href
      setSubagentRoute(parseSubagentPageUrl(rawUrl))
      setIsBenchmarkMode(isChatRenderBenchmarkMode(rawUrl))
      const nextChatId = detail?.chatId?.trim() || parseChatPageUrl(rawUrl)
      setChatId(nextChatId)
      try {
        setSurfaceId(new URL(rawUrl).searchParams.get('surfaceId')?.trim() || null)
      } catch {
        setSurfaceId(null)
      }
    }

    window.addEventListener(CHAT_ROUTE_REPLACED_EVENT, handleRouteReplaced)
    window.addEventListener('popstate', handleRouteReplaced)
    return () => {
      window.removeEventListener(CHAT_ROUTE_REPLACED_EVENT, handleRouteReplaced)
      window.removeEventListener('popstate', handleRouteReplaced)
    }
  }, [])

  React.useLayoutEffect(() => {
    document.documentElement.dataset.page = 'chat'
    if (surfaceId) document.documentElement.dataset.chatSurfaceId = surfaceId
    else delete document.documentElement.dataset.chatSurfaceId
  }, [surfaceId])

  if (isBenchmarkMode) {
    return (
      <React.Suspense fallback={null}>
        <ChatRenderBenchmarkPage />
      </React.Suspense>
    )
  }

  if (subagentRoute) {
    return (
      <React.Suspense fallback={<InternalPageLoading kind="chat" />}>
        <SubagentInternalPage key={`${subagentRoute.conversationId}:${subagentRoute.threadId}`} route={subagentRoute} />
      </React.Suspense>
    )
  }
  return <ChatInternalPage chatId={chatId} surfaceId={surfaceId} />
}
const appElement = document.getElementById('app')
if (!appElement) {
  throw new Error('Missing #app root for chat internal page')
}
createRoot(appElement).render(
  <React.StrictMode>
    <BrowserShortcutsProvider>
      <SentryErrorBoundary boundaryName="internal-page-chat">
        <ChatPageRoot />
      </SentryErrorBoundary>
    </BrowserShortcutsProvider>
  </React.StrictMode>,
)
// Warm the lazily split chunks once the page is idle so the first user
// action that needs them (opening the terminal dock) never waits on a fetch.
// The benchmark page is intentionally not warmed — it is dev/CI-only.
const warmDeferredChatChunks = () => {
  void import('@renderer/features/terminal/project-terminal-dock')
}
if (typeof window.requestIdleCallback === 'function') {
  window.requestIdleCallback(() => warmDeferredChatChunks(), { timeout: 2000 })
} else {
  window.setTimeout(warmDeferredChatChunks, 1000)
}
