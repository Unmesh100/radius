import type {
  BrowserTabContext,
  ChatAttachment,
  ChatMessage,
} from '@inspector/contracts'
import type { StreamingSessionState } from '@inspector/chat-core'
import {
  CHAT_PAGE_SURFACE_OWNED_TURN_HYDRATION_VERSION,
  type ChatPageCommand,
  type ChatPageCommandResult,
  type ChatPageConversationSnapshot,
  type ChatPageGitSnapshot,
  type ChatPageProjectSnapshot,
  type ChatPageSeedSnapshot,
  type ChatPageSnapshot,
} from '@shared/internal-pages/contracts/chat'
import { computeChatSnapshotSignature, sameChatSnapshot, type ChatSnapshotSignature } from '@shared/internal-pages/chat-snapshot-signature'
import type { CommandOutcome } from '@shared/internal-pages/chat-command-handling'
import { isChatPageUrl, parseChatPageUrl } from '@shared/chat/chat-url'
import {
  type ChatLinkNavigationTarget,
} from '@shared/chat/link-navigation'
import { buildRadiusCoreProjectGitDiffPageUrl } from '@shared/internal-pages/urls'
import type {
  BrowserShellBrowserViewContext,
  BrowserShellPermissionMode,
  BrowserShellRuntimeSelection,
} from '@shared/chat/contracts'
import {
  type PiCodexIntelligenceLevel,
} from '@shared/pi/codex-runtime-settings'
import {
  normalizeBrowserShellRuntimeProvider,
  resolveBrowserShellRuntimeSelection,
} from '@renderer/features/chat/runtime/browser-shell-runtime-selection'
import {
  capabilitiesForRuntimeProvider,
  defaultModelForProvider,
} from '@renderer/features/chat/runtime/browser-shell-runtime-provider-data'
import type {
  BrowserShellHostBrowserTab,
  useBrowserShellChatHost,
} from '@renderer/features/chat/host/browser-shell-chat-host'
import type { ActiveConversationIdentity } from '@renderer/features/chat/context/chat-conversations-state'
import { resolvePendingReplacementIndex } from '@renderer/features/chat/components/chat-surface.helpers'
import { setBrowserShellChatContext } from '@renderer/features/chat/host/browser-shell-chat-context-registry'
import { rendererChatConversationService } from '@renderer/features/chat/host/renderer-chat-conversation-service'
import { BrowserShellStreamingSessionService } from '@renderer/features/chat/host/browser-shell-streaming-session'
import {
  browserShellQueuedMessagesStore,
  enqueuePageChatMessage,
  type QueuedConversationMessage,
} from '@renderer/features/chat/host/browser-shell-queued-messages-store'
import { chatSteerBlockReason } from '@renderer/features/chat/host/chat-steer-policy'
import { chatSteerAttachments, chatSteerFileAttachments } from '@shared/chat/steer-attachments'
import { browserShellRadiusTurnStore } from '@renderer/features/chat/host/browser-shell-radius-turn-store'
import { waitForBrowserShellSteerTarget } from '@renderer/features/chat/host/browser-shell-steer-target'
import { browserShellPendingSteersStore } from '@renderer/features/chat/host/browser-shell-pending-steers-store'
import { webMessageBuilder } from '@renderer/features/chat/transport/web-message-builder'
import { browserShellChatPersistence } from '@renderer/features/chat/transport/browser-shell-chat-persistence'
import { mergeRestoredChatHistory } from '@renderer/features/chat/transport/merge-restored-chat-history'
import { maybeGenerateConversationTitle } from '@renderer/features/chat/services/chat-title-service'
import { debugChatSend as logChatSendDebug, warnChatSend as warnChatSendDebug } from '@renderer/features/chat/debug/chat-send-debug-log'
import { debugHarnessSelection } from '@renderer/features/chat/debug/harness-selection-debug-log'
import { stripTransientAttachmentData } from '@renderer/features/chat/input/browser-shell-image-attachments'
import { pageReferencesFromTabAttachments } from '@renderer/features/chat/input/browser-shell-page-references'
import { DEFAULT_CHAT_CHROME_TITLE, getBrowserTabChromeTitle } from '@renderer/features/tabs/lib/browser-tab-title'
import {
  postProfileStateToInternalPage,
  type InternalPageProfileStatePayload,
  type ProfileStateWebContents,
} from '@renderer/features/profiles/renderer-internal-page-profile-service'
import {
  CONTENT_VIEW_INTERNAL_PAGE_CHANNEL,
  toInternalPageMessageEnvelope,
} from '@renderer/features/tabs/internal-pages/internal-page-message-envelope'
import { setRadiusCoreSurfaceChatConversationScope } from '@renderer/features/radius-core-surfaces/host-api-bridge'
import {
  getCachedProjectGitSurfaceStatus,
  subscribeProjectGitSurfaceStatus,
} from '@renderer/features/tabs/internal-pages/project-git-surface-state'
import {
  subscribeProjectGitLiveStatus,
} from '@renderer/features/project-git/state/project-git-live-status'
import { debugProjectGitBranchSync } from '@renderer/features/project-git/debug/project-git-branch-sync-debug'
import { setProjectGitDiffTabStatsFromFiles } from '@renderer/features/tabs/state/project-git-diff-tab-stats-store'
import { browserShellTabExtrasStore } from '@renderer/features/tabs/state/tab-extras-store'
import { rendererChatRuntimeService } from '@renderer/features/chat/host/renderer-chat-runtime-service'
import { fanOutInternalPageMessage } from '@renderer/features/tabs/internal-pages/newtab-host-bridge-helpers'
import { postReviewDiffTurnFilesToSplit } from '@renderer/features/tabs/internal-pages/post-review-diff-turn-files'
import { postAppearanceToInternalPage } from '@renderer/shared/appearance/internal-page-appearance-registry'
import { dispatchNewtabReady } from '@renderer/features/tabs/internal-pages/newtab-events'
import {
  settingsPreferencesRuntimeSignature,
  settingsPreferencesStore,
} from '@renderer/features/settings/state/settings-preferences-store'
import type { BrowserTab } from '../runtime/browser-tab-model'
import type { WebContentsHandle } from '../runtime/tab-manager'
import type { AppearanceSnapshot } from '@shared/appearance/contracts'
import { summarizeChatPageCommand, toChatPageCommand } from './chat-page-command'

export type InternalPageThemeWebContents = WebContentsHandle & {
  internalPages?: {
    postMessage?: (channel: string, payload?: unknown) => void
    send?: (channel: string, payload?: unknown) => void
  }
  sendToInternalPage?: (channel: string, payload?: unknown) => void
}

type InternalPageRawIpcWebContents = WebContentsHandle & {
  addEventListener?: (type: string, listener: EventListener) => void
  removeEventListener?: (type: string, listener: EventListener) => void
}

/** WebContents handle augmented with the internal-page bridge surface. */
export type ChatBridgeWebContents = WebContentsHandle & {
  internalPages?: {
    onMessage?: (channel: string, handler: (payload: unknown) => void) => () => void
    postMessage?: (channel: string, payload?: unknown) => void
    send?: (channel: string, payload?: unknown) => void
    getInfo?: () => unknown
    refreshInfo?: () => Promise<unknown>
    whenReady?: () => Promise<unknown>
  }
  sendToInternalPage?: (channel: string, payload?: unknown) => void
}

const chatSnapshotRefreshByWebContentsId = new Map<number, () => void>()

export function refreshInstalledChatBridgeSnapshot(webContentsId: number | null | undefined): void {
  if (webContentsId == null) return
  chatSnapshotRefreshByWebContentsId.get(webContentsId)?.()
}

function runtimeSelectionsEqual(
  left: BrowserShellRuntimeSelection,
  right: BrowserShellRuntimeSelection,
): boolean {
  return (
    left.provider === right.provider &&
    left.model === right.model &&
    left.credentialSource === right.credentialSource &&
    left.intelligenceLevel === right.intelligenceLevel &&
    left.speed === right.speed &&
    left.agentExecutionMode === right.agentExecutionMode &&
    left.permissionMode === right.permissionMode &&
    left.chatMode === right.chatMode &&
    left.revision === right.revision
  )
}

export function postAppearanceStateToInternalPage(
  wc: (InternalPageThemeWebContents & ProfileStateWebContents) | null,
  appearanceSnapshot: AppearanceSnapshot,
  profilePayload: InternalPageProfileStatePayload,
): void {
  postAppearanceToInternalPage(wc, appearanceSnapshot)
  postProfileStateToInternalPage(wc, profilePayload)
}

function queuedEditImageAttachments(entry: QueuedConversationMessage): ChatAttachment[] {
  const attachments = entry.prepared.body.attachments
    ?? entry.prepared.metadata?.attachments
    ?? entry.prepared.body.imageAttachments
    ?? entry.prepared.metadata?.imageAttachments
    ?? []
  return stripTransientAttachmentData(attachments)
}

/** Convert a chat image attachment's data URL into the steer image wire shape. */
function toSteerImage(
  attachment: { dataUrl?: string; mimeType?: string },
): { type: 'image'; data: string; mimeType: string } | null {
  const dataUrl = attachment.dataUrl
  if (!dataUrl) return null
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(dataUrl)
  if (!match) return null
  const mimeType = attachment.mimeType || match[1]
  if (!mimeType.toLowerCase().startsWith('image/') || !match[1].toLowerCase().startsWith('image/')) return null
  return { type: 'image', mimeType, data: match[2] }
}

type ChatHost = ReturnType<typeof useBrowserShellChatHost>
type SelectedConversation = ReturnType<ChatHost['selectConversationForTab']>
type MaybeChatContext = ReturnType<ChatHost['resolveChatContext']>
type ResolvedChatContext = NonNullable<MaybeChatContext>
type ActiveChatIdentity = NonNullable<ChatHost['activeConversation']>

function buildProjectSnapshot(
  context?: {
    identity: {
      projectPath?: string | null
      projectLabel?: string | null
      workspaceKind?: ChatPageProjectSnapshot['workspaceKind']
      workspaceId?: string | null
      sourceProjectPath?: string | null
    }
  } | null,
  extras?: {
    projectPath?: string | null
    projectLabel?: string | null
    workspaceKind?: ChatPageProjectSnapshot['workspaceKind']
    workspaceId?: string | null
    sourceProjectPath?: string | null
    worktreeStatus?: ChatPageProjectSnapshot['worktreeStatus']
    worktreeError?: string | null
    worktreeRetrying?: boolean
  },
): ChatPageProjectSnapshot {
  const identity = context?.identity
  return {
    projectPath: identity?.projectPath ?? extras?.projectPath ?? null,
    projectLabel: identity?.projectLabel ?? extras?.projectLabel ?? null,
    workspaceKind: identity?.workspaceKind ?? extras?.workspaceKind ?? null,
    workspaceId: identity?.workspaceId ?? extras?.workspaceId ?? null,
    sourceProjectPath: identity?.sourceProjectPath ?? extras?.sourceProjectPath ?? null,
    worktreeStatus: extras?.worktreeStatus ?? null,
    worktreeError: extras?.worktreeError ?? null,
    worktreeRetrying: extras?.worktreeRetrying ?? false,
  }
}

function resolveReadyChatIdForActiveTab(
  activeTab: Pick<BrowserTab, 'tabId' | 'url'>,
  getBrowserTabExtras: (browserTabId: number) => { activeConversationId?: string | null } | undefined,
): string | null {
  const urlChatId = parseChatPageUrl(activeTab.url)
  if (urlChatId) return urlChatId
  if (!isChatPageUrl(activeTab.url)) return null
  const restoredChatId = getBrowserTabExtras(activeTab.tabId)?.activeConversationId?.trim()
  return restoredChatId || null
}

function browserTabContextFromHostTab(tab: BrowserShellHostBrowserTab): BrowserTabContext {
  return {
    tabId: String(tab.tabId),
    ...(tab.browserTabId !== undefined ? { browserTabId: String(tab.browserTabId) } : {}),
    title: tab.title || 'Untitled',
    url: tab.url || '',
    ...(tab.favicon ? { favicon: tab.favicon } : {}),
  }
}

function buildStartComposerContext(
  activeTab: Pick<BrowserTab, 'tabId' | 'url'>,
  browserTabs: readonly BrowserShellHostBrowserTab[],
  profileId: string | null,
): NonNullable<MaybeChatContext> {
  const runtime = rendererChatRuntimeService.getRuntimeSelectionForTab(activeTab.tabId)
  const openBrowserTabs = browserTabs.map(browserTabContextFromHostTab)
  const currentBrowserTab = openBrowserTabs.find((tab) => tab.tabId === String(activeTab.tabId))

  return {
    identity: {
      browserTabId: activeTab.tabId,
      conversationId: '',
      sessionId: `start:${activeTab.tabId}`,
      scopeId: `start:${profileId ?? 'default-profile'}:${activeTab.tabId}`,
      profileId: profileId ?? undefined,
      persistenceRootPath: `browser-shell:start:${profileId ?? 'default-profile'}:${activeTab.tabId}`,
    },
    runtime,
    currentBrowserTab,
    visibleBrowserTabs: currentBrowserTab ? [currentBrowserTab] : undefined,
    openBrowserTabs,
    browserUrl: currentBrowserTab?.url || activeTab.url || undefined,
    capabilities: capabilitiesForRuntimeProvider(runtime.provider),
  }
}

function emptyGitSnapshot(projectPath: string | null): ChatPageGitSnapshot {
  return {
    projectPath,
    currentBranch: null,
    defaultBranch: null,
    dirtyFileCount: 0,
    branches: [],
    status: projectPath ? 'loading' : 'idle',
  }
}

function buildGitSnapshot(projectPath: string | null): ChatPageGitSnapshot {
  if (!projectPath) return emptyGitSnapshot(null)
  const cached = getCachedProjectGitSurfaceStatus(projectPath)
  if (!cached) return emptyGitSnapshot(projectPath)
  const { response, updatedAt } = cached
  if (!response.success) {
    return {
      projectPath,
      currentBranch: null,
      defaultBranch: null,
      dirtyFileCount: 0,
      branches: [],
      status: 'error',
      error: response.error,
      updatedAt,
    }
  }
  return {
    projectPath,
    currentBranch: response.currentBranch,
    defaultBranch: response.defaultBranch,
    dirtyFileCount: response.dirtyFileCount,
    branches: response.branches,
    status: 'ready',
    updatedAt,
  }
}

function toConversationSnapshot(identity: ActiveChatIdentity): ChatPageConversationSnapshot {
  const { conversation } = identity
  return {
    id: conversation.id,
    scopeId: identity.scopeId,
    browserTabId: identity.browserTabId,
    label: conversation.label,
    createdAt: conversation.createdAt,
    lastUsedAt: conversation.lastUsedAt,
    ...(conversation.lastMessageAt ? { lastMessageAt: conversation.lastMessageAt } : {}),
    ...(conversation.projectId ? { projectId: conversation.projectId } : {}),
    ...(conversation.workspace
      ? {
          workspace: {
            kind: conversation.workspace.kind,
            ...(conversation.workspace.cwdPath ? { cwdPath: conversation.workspace.cwdPath } : {}),
            ...(conversation.workspace.kind === 'project' ? { projectId: conversation.workspace.projectId } : {}),
            ...(conversation.workspace.kind === 'scratch' ? { scratchId: conversation.workspace.scratchId } : {}),
          },
        }
      : {}),
  }
}

/**
 * Dependencies the connection bridge reads at event time. The hook parks these
 * in a `useLatestRef` and passes a getter, so the install closure (created once
 * per webContents) always sees fresh values without re-subscribing.
 */
export interface ChatCommandBridgeDeps {
  openChatInCurrentTab: (
    options?: { browserTabId?: number; navigationMode?: 'push' | 'replace'; transitionInPlace?: boolean }
  ) => Promise<number | null>
  openChatSplit: (options?: { chatId?: string }) => Promise<number | null>
  activeBrowserViewContext: BrowserShellBrowserViewContext | null
  openChatLink: (request: {
    sourceTabId: number
    target: ChatLinkNavigationTarget
  }) => Promise<number | null>
  getWebContentsById: (tabId: number | null | undefined) => WebContentsHandle | null
  focusContentViewGuestForTab: (tabId: number) => boolean
  selectConversationForTab: ChatHost['selectConversationForTab']
  resolveChatContext: ChatHost['resolveChatContext']
  getBrowserTabExtras: ChatHost['getBrowserTabExtras']
  setRuntimeSelection: ChatHost['setRuntimeSelection']
  beginConversationTurn: ChatHost['beginConversationTurn']
  setConversationFaviconStatus: ChatHost['setConversationFaviconStatus']
  setConversationHoverPreviewText: ChatHost['setConversationHoverPreviewText']
  markConversationMessageActivity: ChatHost['markConversationMessageActivity']
  updateConversationLabel: ChatHost['updateConversationLabel']
  updateConversationInputState: ChatHost['updateConversationInputState']
  setPopoverPreviewTabId: (tabId: number | null) => void
  setDefaultChatEffort: (effort: PiCodexIntelligenceLevel) => Promise<unknown>
  setDefaultChatPermissions: (permissionMode: BrowserShellPermissionMode) => Promise<unknown>
  clearPendingSeedForBrowserTab: ChatHost['clearPendingSeedForBrowserTab']
  pendingSeedByBrowserTabId: ChatHost['pendingSeedByBrowserTabId']
  pendingSeedHtmlContentByBrowserTabId: ChatHost['pendingSeedHtmlContentByBrowserTabId']
  pendingSeedImageAttachmentsByBrowserTabId: ChatHost['pendingSeedImageAttachmentsByBrowserTabId']
  pendingSeedMentionContextsByBrowserTabId: ChatHost['pendingSeedMentionContextsByBrowserTabId']
  conversationFaviconStatusById: ChatHost['conversationFaviconStatusById']
  appearanceSnapshot: AppearanceSnapshot
  profilePayload: InternalPageProfileStatePayload
  currentProfileId: string | null
  browserTabs: readonly BrowserShellHostBrowserTab[]
}

export interface ChatCommandBridgeSurfaceBinding {
  surfaceId: string
  surfaceKind: 'chat-page'
  conversationId: string | null
  browserTabId: number
  browserViewContext?: BrowserShellBrowserViewContext | null
}

export interface ChatCommandBridgeOptions {
  getSurfaceBinding?: () => ChatCommandBridgeSurfaceBinding | null
}

/**
 * Install the surface↔host chat bridge for a single webContents. Mirrors
 * `installRadiusCoreSurfaceHostApiBridge`: imperative, keyed on the webContents
 * lifetime, retry-until-ready listener attach, returns a cleanup. All volatile
 * values are read through `getTab()` / `getDeps()` so the bridge — and the
 * chat:command listener in particular — is NEVER torn down by render churn or a
 * conversation switch. Only a real webContents (tab) change re-installs it.
 *
 * `getTab` returns the tab THIS webContents lives in — not the window's active
 * tab. One bridge instance exists per chat-hosting tab (active or not), so a
 * backgrounded chat page's commands (queue drains, sends, steers) keep landing
 * while the user works in other tabs. Resolving sessions through the active
 * tab here was the bug that silently dropped every command from a hidden chat
 * page. (Local `activeTab` bindings below predate multi-instance and mean
 * "this bridge's tab".)
 */
// Pages that never post `ready` (none today) still receive a snapshot from a
// host readiness signal after this grace period; every current chat document
// posts its first `ready` from the boot script within ~100 ms of document start.
const HOST_READY_SNAPSHOT_FALLBACK_MS = 1500

export function installChatCommandBridge(
  wc: ChatBridgeWebContents,
  getTab: () => BrowserTab | null,
  getDeps: () => ChatCommandBridgeDeps,
  options: ChatCommandBridgeOptions = {},
): () => void {
  let disposed = false
  let unsubscribeSession: (() => void) | null = null
  let unsubscribeRadiusTurn: (() => void) | null = null
  let unsubscribeProjectGitLiveStatus: (() => void) | null = null
  let liveProjectGitPath: string | null = null
  let saveTimer: ReturnType<typeof setTimeout> | null = null
  let selectedSession: { identity: ActiveConversationIdentity; context: ResolvedChatContext } | null = null
  // SESSION sub-lifetime: the conversation currently subscribed. Re-binding the
  // SAME key is a no-op so a conversation switch never tears down subscriptions
  // it doesn't need to — and never touches the connection-level command listener.
  let boundSessionKey: string | null = null
  let historyBindingGeneration = 0
  const pendingConversationLookups = new Map<string, Promise<void>>()
  const completedConversationLookups = new Set<string>()
  const pendingHistoryLoads = new Map<string, { generation: number; promise: Promise<void> }>()
  const loadedHistorySessions = new Set<string>()
  // The page confirms it can receive messages by posting its first `ready`
  // for the current document. Host readiness signals fire before that
  // listener exists, and the boot script retries `ready` until a snapshot
  // lands, so only the first page-confirmed ready per document may replay
  // the document-scoped effects and force a resend of an identical snapshot.
  let pageReadyForDocument = false
  let hostReadySnapshotFallbackTimer: ReturnType<typeof setTimeout> | null = null
  const clearHostReadySnapshotFallback = () => {
    if (hostReadySnapshotFallbackTimer === null) return
    clearTimeout(hostReadySnapshotFallbackTimer)
    hostReadySnapshotFallbackTimer = null
  }
  // One delivery per document. Keeping only the latest signature releases
  // old transcript strings when this view navigates to another conversation.
  const deliveredSnapshot: {
    signature?: ChatSnapshotSignature
    messageRevision?: string
    supportsMessageReferences?: boolean
  } = {}
  const resetDocumentReadyState = () => {
    deliveredSnapshot.signature = undefined
    deliveredSnapshot.messageRevision = undefined
    deliveredSnapshot.supportsMessageReferences = false
    pageReadyForDocument = false
    completedConversationLookups.clear()
    clearHostReadySnapshotFallback()
  }
  const initializingHistorySessions = new Set<string>()
  let pendingChatActionFocusRequestId = 0
  const pendingChatActionFocusTimerIds = new Set<number>()
  const handledClientMessageIds = new Set<string>()
  // Both IPC paths can deliver an in-flight command across bridge setup.
  // A queued steer explicitly releases its id when the user retries.
  const isDuplicateMessage = (command: Extract<ChatPageCommand, { type: 'send' | 'steer' | 'queue' }>) => {
    const { chatId, clientMessageId } = command
    if (!clientMessageId) return false
    if (handledClientMessageIds.has(clientMessageId)) {
      logChatSendDebug(`chat-bridge:${command.type}-command-deduped`, { chatId, clientMessageId })
      return true
    }
    handledClientMessageIds.add(clientMessageId)
    return false
  }
  const lastFaviconStatusByConversationId = new Map<string, 'streaming' | 'done' | null>()
  const bindProjectGitLiveStatus = (projectPath: string | null) => {
    const normalizedProjectPath = projectPath?.trim() || null
    if (liveProjectGitPath === normalizedProjectPath) return
    unsubscribeProjectGitLiveStatus?.()
    unsubscribeProjectGitLiveStatus = null
    liveProjectGitPath = normalizedProjectPath
    if (!normalizedProjectPath) return
    unsubscribeProjectGitLiveStatus = subscribeProjectGitLiveStatus(
      normalizedProjectPath,
      () => {},
    )
  }

  const getSurfaceBinding = (): ChatCommandBridgeSurfaceBinding | null => (
    options.getSurfaceBinding?.() ?? null
  )

  const selectConversationForSurface = (
    activeTab: BrowserTab,
    conversationId: string,
  ): SelectedConversation => {
    const request = { ...getRequest(activeTab), conversationId }
    return getDeps().selectConversationForTab(request)
  }

  const syncConversationFaviconStatus = (
    chatId: string | null,
    isStreaming: boolean,
    storedStatus?: 'streaming' | 'done' | null,
  ): 'streaming' | 'done' | null => {
    if (!chatId) return null

    const { conversationFaviconStatusById, setConversationFaviconStatus } = getDeps()
    const currentStatus = storedStatus ?? conversationFaviconStatusById[chatId] ?? null
    const previousStatus = lastFaviconStatusByConversationId.has(chatId)
      ? lastFaviconStatusByConversationId.get(chatId) ?? null
      : currentStatus
    const nextStatus = isStreaming
      ? 'streaming'
      : previousStatus === 'streaming' || currentStatus === 'streaming'
        ? 'done'
        : currentStatus

    lastFaviconStatusByConversationId.set(chatId, nextStatus)
    if (nextStatus !== currentStatus) {
      setConversationFaviconStatus(chatId, nextStatus)
    }
    return nextStatus
  }

  const sendChatSnapshot = (
    chatId: string | null,
    exists: boolean,
    label?: string,
    selected?: SelectedConversation,
    context?: MaybeChatContext,
    seed?: ChatPageSeedSnapshot,
    sessionState?: Pick<StreamingSessionState<ChatMessage>, 'messages' | 'messageChange' | 'isStreaming' | 'error' | 'lifecycle'>,
  ) => {
    const { conversationFaviconStatusById, getBrowserTabExtras, setConversationHoverPreviewText } = getDeps()
    const activeTab = getTab()
    const storedFaviconStatus = chatId ? conversationFaviconStatusById[chatId] ?? null : null
    const state = sessionState ?? (context
      ? BrowserShellStreamingSessionService.getSession(context.identity.scopeId, context.identity.sessionId)?.state
      : undefined)
    const confirmedMessages = state?.messages ?? []
    const messages = context
      ? browserShellPendingSteersStore.project(context.identity.scopeId, context.identity.sessionId, confirmedMessages, state?.messageChange)
      : confirmedMessages
    if (context && messages.length === 0 && (
      pendingHistoryLoads.has(sessionKeyForContext(context)) || initializingHistorySessions.has(sessionKeyForContext(context))
    )) return
    const radiusTurnSnapshot = context
      ? browserShellRadiusTurnStore.getSnapshot(context.identity.scopeId, context.identity.sessionId)
      : null
    // Git/queue/route refreshes have no explicit session state. Consult the
    // live session too: the turn store stays idle until turn-start returns.
    const sessionIsStreaming = sessionState?.isStreaming ?? (context
      ? BrowserShellStreamingSessionService.isStreaming(context.identity.scopeId, context.identity.sessionId)
      : false)
    const isStreaming = sessionIsStreaming || radiusTurnSnapshot?.isStreaming === true
    // Preserve tab chrome during a rebind. Only a live session or turn can
    // tell the composer there is work to stop.
    const faviconStatus = context || sessionState
      ? syncConversationFaviconStatus(chatId, isStreaming, storedFaviconStatus)
      : storedFaviconStatus
    const endMessage =
      radiusTurnSnapshot?.end && !radiusTurnSnapshot.end.ok
        ? radiusTurnSnapshot.end.message ?? null
        : null
    const extras = getBrowserTabExtras(selected?.browserTabId ?? activeTab?.tabId ?? -1)
    const project = buildProjectSnapshot(context, extras)
    bindProjectGitLiveStatus(project.projectPath)
    const git = buildGitSnapshot(project.projectPath)
    debugProjectGitBranchSync('chat-host:snapshot-built', {
      browserTabId: selected?.browserTabId ?? activeTab?.tabId ?? null,
      chatId,
      projectPath: project.projectPath,
      currentBranch: git.currentBranch,
      gitStatus: git.status,
    })
    if (chatId) {
      // Chat tab detail cards show stable workspace context. Tool activity is
      // already visible in the conversation, while the checked-out branch is
      // the useful at-a-glance identity when sweeping across chat tabs.
      setConversationHoverPreviewText(chatId, git.currentBranch)
    }
    const pendingActiveTurnIndex = resolvePendingReplacementIndex(sessionState?.lifecycle)
    const surfaceBinding = getSurfaceBinding()
    const snapshotTabId = selected?.browserTabId ?? activeTab?.tabId
    // A draft seeded from a remembered pick reports it, so its page never
    // falls back to a shared default that a later pick elsewhere could move.
    const snapshotRuntime = context?.runtime
      ?? (extras?.startChatRuntime ? rendererChatRuntimeService.resolveDraftRuntime(extras.startChatRuntime, extras.startChatRuntimePinned) : undefined)
      ?? (!chatId && typeof snapshotTabId === 'number'
        ? rendererChatRuntimeService.getDraftSeededRuntimeForTab(snapshotTabId) ?? undefined
        : undefined)
    const basePayload: ChatPageSnapshot = {
      route: {
        chatId,
        exists,
        label,
      },
      ...(surfaceBinding
        ? {
            presentation: {
              surfaceId: surfaceBinding.surfaceId,
              surfaceKind: surfaceBinding.surfaceKind,
              browserTabId: surfaceBinding.browserTabId,
              ...(surfaceBinding.browserViewContext?.id
                ? { browserViewId: surfaceBinding.browserViewContext.id }
                : {}),
            },
          }
        : {}),
      ...(selected ? { conversation: toConversationSnapshot(selected) } : {}),
      ...(context ? { context } : {}),
      ...(snapshotRuntime ? { runtime: snapshotRuntime } : {}),
      session: {
        isStreaming,
        faviconStatus,
        errorMessage: sessionState?.error?.message ?? endMessage,
        lastTurnEnd: radiusTurnSnapshot?.end ?? null,
        messageCount: messages.length,
        messages,
        // The active turn id lets the surface attach its local reducer to the
        // raw event stream.
        activeTurnId: radiusTurnSnapshot?.activeTurnId ?? null,
        activeTurnIndex: radiusTurnSnapshot?.activeTurnIndex ?? pendingActiveTurnIndex,
      },
      ...(selected || seed?.prompt
        ? {
            composer: {
              draft: selected?.conversation.inputState?.inputValue ?? '',
              ...(seed?.prompt ? { pendingSeed: seed } : {}),
              // Host-owned queue projection: present (possibly empty) tells
              // the page to render chips from here and post queue commands
              // instead of keeping its legacy page-local queue.
              ...(selected && context
                ? {
                    queuedMessages: browserShellQueuedMessagesStore
                      .getQueue(context.identity.scopeId, selected.conversation.id)
                      .map((entry) => ({
                        id: entry.id,
                        text: entry.text,
                        steerBlockedReason: chatSteerBlockReason(entry.prepared.body) ?? undefined,
                        steerError: entry.steerError,
                        inputText: entry.inputText,
                        html: entry.html,
                        imageAttachments: queuedEditImageAttachments(entry),
                        quoteAttachments: entry.quoteAttachments,
                        mentionContexts: entry.prepared.body.mentionContexts?.map(mention => ({ ...mention })),
                        // Present only for an explicit per-message model pick.
                        ...(entry.prepared.runtime ? { runtime: entry.prepared.runtime } : {}),
                      })),
                  }
                : {}),
            },
          }
        : {}),
      surface: {
        project,
        git,
      },
    }
    const baseSession = basePayload.session
    if (!baseSession) return
    const snapshotSignature = computeChatSnapshotSignature(basePayload, deliveredSnapshot.signature,
      state?.messageChange && {
        ...state.messageChange,
        confirmed: confirmedMessages.length,
        projection: messages === confirmedMessages ? undefined : messages,
      })
    const sameMessages = deliveredSnapshot.signature?.messages === snapshotSignature.messages
    if (chatId && sameMessages && sameChatSnapshot(deliveredSnapshot.signature, snapshotSignature)) {
      debugProjectGitBranchSync('chat-host:snapshot-skipped-unchanged', {
        browserTabId: activeTab?.tabId ?? null,
        chatId,
        projectPath: project.projectPath,
        currentBranch: git.currentBranch,
      })
      logChatSendDebug('chat-bridge:snapshot-skip-unchanged', {
        browserTabId: activeTab?.tabId ?? -1,
        webContentsId: wc.id,
        chatId,
        messageCount: messages.length,
      })
      return
    }
    // Only an opted-in document can reuse a prefix. The signature includes
    // the binding, so a different session or a forced replay always starts at 0.
    if (chatId && messages.length && deliveredSnapshot.supportsMessageReferences) {
      const baseRevision = deliveredSnapshot.messageRevision
      const start = snapshotSignature.unchangedMessageCount
      baseSession.messageRevision = sameMessages && baseRevision ? baseRevision : crypto.randomUUID()
      if (baseRevision && start > 0) {
        baseSession.messagePatch = { baseRevision, start, messages: messages.slice(start) }
        delete baseSession.messages
      }
    }
    logChatSendDebug('chat-bridge:send-snapshot', {
      browserTabId: activeTab?.tabId ?? -1,
      webContentsId: wc.id,
      chatId,
      exists,
      isStreaming,
      messageCount: messages.length,
      hasError: Boolean(baseSession.errorMessage),
      hasSeed: Boolean(seed?.prompt),
      projectPath: project.projectPath,
      currentBranch: git.currentBranch,
      gitStatus: git.status,
      runtimeProvider: context?.runtime.provider ?? null,
      runtimeModel: context?.runtime.model ?? null,
      runtimeRevision: context?.runtime.revision ?? null,
      runtimeChatMode: context?.runtime.chatMode ?? 'agent',
    })
    setRadiusCoreSurfaceChatConversationScope(wc, chatId)
    wc.internalPages?.postMessage?.('chat:snapshot', basePayload)
    deliveredSnapshot.messageRevision = baseSession.messageRevision
    deliveredSnapshot.signature = chatId ? snapshotSignature : undefined
    debugProjectGitBranchSync('chat-host:snapshot-sent', {
      browserTabId: activeTab?.tabId ?? null,
      chatId,
      projectPath: project.projectPath,
      currentBranch: git.currentBranch,
    })
  }

  const persistSessionSoon = (
    context: ResolvedChatContext,
    messages: ChatMessage[],
  ) => {
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      void browserShellChatPersistence.save(
        context.identity.scopeId,
        context.identity.sessionId,
        {
          messages,
          persistence: { updatedAt: Date.now() },
        },
        { persistenceRootPath: context.identity.persistenceRootPath },
      )
    }, 250)
  }

  const sessionKeyForContext = (context: ResolvedChatContext): string =>
    `${context.identity.scopeId}|${context.identity.sessionId}`

  const runtimeRevisionValue = (runtime: Partial<BrowserShellRuntimeSelection> | null | undefined): number => {
    const revision = runtime?.revision
    return typeof revision === 'number' && Number.isFinite(revision) ? revision : -1
  }

  const contextWithRuntime = (
    context: ResolvedChatContext,
    runtime: BrowserShellRuntimeSelection,
  ): ResolvedChatContext => ({
    ...context,
    runtime,
    capabilities: capabilitiesForRuntimeProvider(runtime.provider),
  })

  const contextWithFreshSelectedRuntime = (context: ResolvedChatContext): ResolvedChatContext => {
    const currentSession = selectedSession
    if (
      !currentSession ||
      sessionKeyForContext(currentSession.context) !== sessionKeyForContext(context) ||
      runtimeRevisionValue(currentSession.context.runtime) <= runtimeRevisionValue(context.runtime)
    ) {
      return context
    }
    debugHarnessSelection('chat-bridge:preserve-selected-runtime', {
      scopeId: context.identity.scopeId,
      sessionId: context.identity.sessionId,
      incomingProvider: context.runtime.provider,
      incomingModel: context.runtime.model,
      incomingRevision: context.runtime.revision ?? null,
      preservedProvider: currentSession.context.runtime.provider,
      preservedModel: currentSession.context.runtime.model,
      preservedRevision: currentSession.context.runtime.revision ?? null,
    })
    return contextWithRuntime(context, currentSession.context.runtime)
  }

  const contextWithCommandRuntime = (
    context: ResolvedChatContext,
    runtimePatch: Partial<BrowserShellRuntimeSelection> | undefined,
    commandType: 'send' | 'steer',
  ): ResolvedChatContext => {
    if (!runtimePatch) return context
    if (
      runtimeRevisionValue(runtimePatch) >= 0 &&
      runtimeRevisionValue(context.runtime) >= 0 &&
      runtimeRevisionValue(runtimePatch) < runtimeRevisionValue(context.runtime)
    ) {
      debugHarnessSelection('chat-bridge:ignore-stale-command-runtime', {
        commandType,
        scopeId: context.identity.scopeId,
        sessionId: context.identity.sessionId,
        contextProvider: context.runtime.provider,
        contextModel: context.runtime.model,
        contextRevision: context.runtime.revision ?? null,
        commandProvider: runtimePatch.provider ?? null,
        commandModel: runtimePatch.model ?? null,
        commandRevision: runtimePatch.revision ?? null,
      })
      return context
    }
    const provider = normalizeBrowserShellRuntimeProvider(runtimePatch.provider ?? context.runtime.provider)
    const providerChanged = provider !== context.runtime.provider
    const runtime = resolveBrowserShellRuntimeSelection({
      patch: {
        ...context.runtime,
        ...runtimePatch,
        provider,
        model: runtimePatch.model ?? (providerChanged ? defaultModelForProvider(provider) : context.runtime.model),
      },
    })
    if (!runtimeSelectionsEqual(context.runtime, runtime)) {
      debugHarnessSelection('chat-bridge:command-runtime-applied', {
        commandType,
        scopeId: context.identity.scopeId,
        sessionId: context.identity.sessionId,
        previousProvider: context.runtime.provider,
        previousModel: context.runtime.model,
        previousRevision: context.runtime.revision ?? null,
        nextProvider: runtime.provider,
        nextModel: runtime.model,
        nextRevision: runtime.revision ?? null,
      })
      getDeps().setRuntimeSelection(context.identity.conversationId, {
        provider: runtime.provider,
        model: runtime.model,
        credentialSource: runtime.credentialSource,
        intelligenceLevel: runtime.intelligenceLevel,
        speed: runtime.speed,
        permissionMode: runtime.permissionMode,
        chatMode: runtime.chatMode,
        agentExecutionMode: runtime.agentExecutionMode,
      })
      debugHarnessSelection('chat-bridge:command-runtime-committed', {
        commandType,
        chatId: context.identity.conversationId,
        provider: runtime.provider,
        model: runtime.model,
        credentialSource: runtime.credentialSource ?? null,
      })
    }
    return contextWithRuntime(context, runtime)
  }

  const latestSessionForSnapshot = (
    selected: ActiveConversationIdentity,
    context: ResolvedChatContext,
  ) => {
    const currentSession = selectedSession
    if (
      currentSession &&
      currentSession.identity.conversation.id === selected.conversation.id &&
      sessionKeyForContext(currentSession.context) === sessionKeyForContext(context)
    ) {
      return currentSession
    }
    return { identity: selected, context }
  }

  const refreshSessionHistory = (
    selected: ActiveConversationIdentity,
    context: ResolvedChatContext,
    seed?: ChatPageSeedSnapshot,
  ): Promise<void> => {
    const sessionKey = sessionKeyForContext(context)
    const pending = pendingHistoryLoads.get(sessionKey)
    const generation = historyBindingGeneration
    if (pending?.generation === generation) return pending.promise
    // Native readiness, bootstrap retries and React's ready command all refer
    // to the same document. Once hydrated, replay the live snapshot without
    // loading and preparing the durable transcript again.
    if (loadedHistorySessions.has(sessionKey)) return Promise.resolve()
    const beforeLoad = BrowserShellStreamingSessionService.getMessages(context.identity.scopeId, context.identity.sessionId)
    const load = browserShellChatPersistence.load(context.identity.scopeId, context.identity.sessionId,
      { persistenceRootPath: context.identity.persistenceRootPath })
      .then((persisted) => {
        if (disposed || boundSessionKey !== sessionKey || historyBindingGeneration !== generation) return
        loadedHistorySessions.add(sessionKey)
        const current = BrowserShellStreamingSessionService.getMessages(context.identity.scopeId, context.identity.sessionId)
        const streaming = browserShellRadiusTurnStore.getSnapshot(context.identity.scopeId, context.identity.sessionId).isStreaming
        const messages = mergeRestoredChatHistory(current, persisted.messages ?? [], current === beforeLoad && !streaming)
        if (messages === current) return
        if (messages.length) getDeps().markConversationMessageActivity(context.identity.scopeId, selected.conversation.id)
        BrowserShellStreamingSessionService.setMessages(context.identity.scopeId, context.identity.sessionId, messages)
      })
      .catch((error) => {
        warnChatSendDebug('chat-bridge:hydrate-persisted-session-failed', {
          chatId: selected.conversation.id, message: error instanceof Error ? error.message : String(error),
        })
      })
      .finally(() => {
        if (pendingHistoryLoads.get(sessionKey)?.promise === load) {
          initializingHistorySessions.delete(sessionKey)
          pendingHistoryLoads.delete(sessionKey)
        }
        if (disposed || boundSessionKey !== sessionKey || historyBindingGeneration !== generation) return
        const latest = latestSessionForSnapshot(selected, context)
        sendChatSnapshot(latest.identity.conversation.id, true, latest.identity.conversation.label,
          latest.identity, latest.context, seed)
      })
    pendingHistoryLoads.set(sessionKey, { generation, promise: load })
    return load
  }

  const bindLiveSession = async (
    selected: ActiveConversationIdentity,
    rawContext: ResolvedChatContext,
    seed?: ChatPageSeedSnapshot,
    refreshHistory = false,
  ) => {
    const context = contextWithFreshSelectedRuntime(rawContext)
    const sessionKey = sessionKeyForContext(context)
    const sameSessionLive = boundSessionKey === sessionKey && unsubscribeSession !== null
    logChatSendDebug('chat-bridge:bind-live-session', {
      browserTabId: getTab()?.tabId ?? -1,
      chatId: selected.conversation.id,
      scopeId: context.identity.scopeId,
      sessionId: context.identity.sessionId,
      hasSeed: Boolean(seed?.prompt),
      cwdPath: context.identity.cwdPath ?? null,
      provider: context.runtime.provider,
      model: context.runtime.model,
      credentialSource: context.runtime.credentialSource ?? null,
      chatMode: context.runtime.chatMode ?? 'agent',
      sameSessionLive,
    })
    selectedSession = { identity: selected, context }
    setBrowserShellChatContext(context.identity.scopeId, context.identity.sessionId, context)
    // Re-binding the SAME conversation must not tear down + recreate the live
    // subscriptions: that re-pushes/flickers the surface and can drop an
    // in-flight send. selectedSession/context were already refreshed above.
    if (sameSessionLive) {
      if (refreshHistory) await refreshSessionHistory(selected, context, seed)
      return
    }

    // Switching to a different conversation: tear down the previous session
    // (incl. its pending persistence timer) before subscribing to the new one.
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
    unsubscribeSession?.()
    unsubscribeRadiusTurn?.()
    boundSessionKey = sessionKey
    historyBindingGeneration += 1
    loadedHistorySessions.clear()
    initializingHistorySessions.add(sessionKey)
    // The shared live-status subscription performs one initial request per
    // project and owns subsequent refreshes. Ready retries must not fan out
    // another Git request and transcript snapshot to every background chat.
    bindProjectGitLiveStatus(context.identity.projectPath ?? null)
    unsubscribeSession = BrowserShellStreamingSessionService.subscribe(
      context.identity.scopeId,
      context.identity.sessionId,
      (state) => {
        const latestSession = latestSessionForSnapshot(selected, context)
        logChatSendDebug('chat-bridge:session-state', {
          browserTabId: getTab()?.tabId ?? -1,
          chatId: latestSession.identity.conversation.id,
          scopeId: latestSession.context.identity.scopeId,
          sessionId: latestSession.context.identity.sessionId,
          isStreaming: state.isStreaming,
          messageCount: state.messages.length,
          hasError: Boolean(state.error),
          errorMessage: state.error?.message ?? null,
          provider: latestSession.context.runtime.provider,
          model: latestSession.context.runtime.model,
          credentialSource: latestSession.context.runtime.credentialSource ?? null,
        })
        sendChatSnapshot(
          latestSession.identity.conversation.id,
          true,
          latestSession.identity.conversation.label,
          latestSession.identity,
          latestSession.context,
          seed,
          state,
        )
        if (!state.isStreaming) {
          persistSessionSoon(latestSession.context, state.messages)
        }
      },
      context.identity.cwdPath,
    )
    // Only turn lifecycle changes publish here. Pages consume event batches directly.
    unsubscribeRadiusTurn = browserShellRadiusTurnStore.subscribe(
      context.identity.scopeId,
      context.identity.sessionId,
      () => {
        const latestSession = latestSessionForSnapshot(selected, context)
        sendChatSnapshot(
          latestSession.identity.conversation.id,
          true,
          latestSession.identity.conversation.label,
          latestSession.identity,
          latestSession.context,
          seed,
        )
      },
    )

    await refreshSessionHistory(selected, context, seed)
  }

  const getRequest = (activeTab: BrowserTab) => ({
    browserTabId: activeTab.tabId,
    profileId: getDeps().currentProfileId,
    label: getBrowserTabChromeTitle(activeTab, 'New Chat'),
  })
  const getPendingSeedForBrowserTab = (browserTabId: number): ChatPageSeedSnapshot | undefined => {
    const {
      pendingSeedByBrowserTabId,
      pendingSeedMentionContextsByBrowserTabId,
      pendingSeedHtmlContentByBrowserTabId,
      pendingSeedImageAttachmentsByBrowserTabId,
    } = getDeps()
    const prompt = pendingSeedByBrowserTabId[browserTabId]?.trim()
    if (!prompt) return undefined
    const mentionContexts = pendingSeedMentionContextsByBrowserTabId[browserTabId] ?? []
    const htmlContent = pendingSeedHtmlContentByBrowserTabId[browserTabId]?.trim()
    const imageAttachments = pendingSeedImageAttachmentsByBrowserTabId[browserTabId] ?? []
    return {
      prompt,
      ...(mentionContexts.length ? { mentionContexts } : {}),
      ...(htmlContent ? { htmlContent } : {}),
      ...(imageAttachments.length ? { imageAttachments } : {}),
    }
  }
  const resolveSelectedChatContext = (selected: ActiveConversationIdentity | null | undefined) =>
    getDeps().resolveChatContext(selected, { browserTabs: getDeps().browserTabs })

  const handleReady = (
    chatId: string | null,
    refreshHistory = true,
    source: 'page' | 'host' | 'host-fallback' = 'host',
  ) => {
    const activeTab = getTab()
    if (!activeTab) return
    const firstPageReady = source === 'page' && !pageReadyForDocument
    if (source === 'page') {
      pageReadyForDocument = true
      clearHostReadySnapshotFallback()
    }
    // Host readiness can fire before the page's message listener exists; a
    // snapshot posted then is dropped and the page must retry `ready` anyway.
    // Prepare the session now, but leave the transcript send to the page's
    // confirmed ready (or a bounded fallback for pages that never post one).
    const deferSnapshot = source === 'host' && !pageReadyForDocument
    // Document-scoped replays run once per confirmed document: later `ready`
    // retries only re-send a snapshot whose rendered content changed.
    const replayDocumentState = firstPageReady || source === 'host-fallback'
    if (replayDocumentState) {
      // Replay the latest composer catalog when an internal chat page reloads.
      dispatchNewtabReady({ browserTabId: activeTab.tabId })
    }
    const { getBrowserTabExtras, appearanceSnapshot, profilePayload } = getDeps()
    const effectiveChatId = getSurfaceBinding()?.conversationId
      ?? chatId
      ?? resolveReadyChatIdForActiveTab(activeTab, getBrowserTabExtras)
    // A fresh document asks for current state — deliver it even if the content
    // matches a snapshot sent to a prior page instance. Clear the dedup entry
    // once per document so the snapshot below is not suppressed as "unchanged"
    // (otherwise a reloaded page would render empty). Boot-script retries and
    // React's own ready for the same document keep the entry: the byte-identical
    // multi-hundred-KB transcript would otherwise be serialized into the page
    // once per retry while the page is still parsing its first copy.
    if (replayDocumentState) deliveredSnapshot.signature = undefined
    logChatSendDebug('chat-bridge:ready', {
      browserTabId: activeTab.tabId,
      webContentsId: wc.id,
      chatId,
      effectiveChatId,
      activeTabUrl: activeTab.url,
      source,
      deferSnapshot,
    })
    if (replayDocumentState) {
      postAppearanceStateToInternalPage(
        wc as (InternalPageThemeWebContents & ProfileStateWebContents) | null,
        appearanceSnapshot,
        profilePayload,
      )
    }
    if (deferSnapshot) {
      clearHostReadySnapshotFallback()
      hostReadySnapshotFallbackTimer = setTimeout(() => {
        hostReadySnapshotFallbackTimer = null
        if (disposed || pageReadyForDocument) return
        handleReady(chatId, false, 'host-fallback')
      }, HOST_READY_SNAPSHOT_FALLBACK_MS)
    }
    if (!effectiveChatId) {
      if (deferSnapshot) return
      const startContext = buildStartComposerContext(
        activeTab,
        getDeps().browserTabs,
        getDeps().currentProfileId,
      )
      sendChatSnapshot(null, true, DEFAULT_CHAT_CHROME_TITLE, undefined, startContext)
      return
    }
    const selected = selectConversationForSurface(activeTab, effectiveChatId)
    const lookupGeneration = historyBindingGeneration
    const request = { ...getRequest(activeTab), conversationId: effectiveChatId }
    const lookupKey = JSON.stringify([lookupGeneration, request.profileId, activeTab.tabId, effectiveChatId])
    const needsRecovery = !selected || rendererChatConversationService.shouldRestoreRuntime(effectiveChatId)
    if (needsRecovery && !completedConversationLookups.has(lookupKey)) {
      if (!pendingConversationLookups.has(lookupKey)) {
        const isCurrent = () => {
          const currentTab = getTab()
          return !disposed && historyBindingGeneration === lookupGeneration
            && currentTab?.tabId === activeTab.tabId
            && (getSurfaceBinding()?.conversationId
              ?? resolveReadyChatIdForActiveTab(currentTab, getDeps().getBrowserTabExtras)) === effectiveChatId
            && getRequest(currentTab).profileId === request.profileId
        }
        const pending = rendererChatConversationService.recoverConversationForTab(request, isCurrent)
          .then(() => {
            if (!isCurrent()) return
            completedConversationLookups.add(lookupKey)
            handleReady(effectiveChatId, refreshHistory, source)
          })
          .catch(error => {
            warnChatSendDebug('chat-bridge:conversation-recovery-failed', {
              chatId: effectiveChatId, message: error instanceof Error ? error.message : String(error),
            })
            if (selected && isCurrent()) {
              completedConversationLookups.add(lookupKey)
              handleReady(effectiveChatId, refreshHistory, source)
            }
          })
          .finally(() => pendingConversationLookups.delete(lookupKey))
        pendingConversationLookups.set(lookupKey, pending)
      }
      return
    }
    const context = resolveSelectedChatContext(selected)
    const seed = getPendingSeedForBrowserTab(activeTab.tabId)
    logChatSendDebug('chat-bridge:ready-chat-selected', {
      browserTabId: activeTab.tabId,
      chatId: effectiveChatId,
      hasSelected: Boolean(selected),
      hasContext: Boolean(context),
      hasSeed: Boolean(seed?.prompt),
    })
    if (selected && context) {
      void bindLiveSession(selected, context, seed, refreshHistory)
    }
    if (deferSnapshot) return
    sendChatSnapshot(effectiveChatId, Boolean(selected), selected?.conversation.label, selected, context, seed)
  }

  const ensureCommandSession = (
    chatId: string,
    runtimePatch?: Partial<BrowserShellRuntimeSelection>,
    commandType?: 'send' | 'steer',
  ) => {
    const activeTab = getTab()
    if (!activeTab) return null
    const selected = selectConversationForSurface(activeTab, chatId)
    const resolvedContext = selected ? resolveSelectedChatContext(selected) : null
    const context = resolvedContext
      ? contextWithCommandRuntime(
          contextWithFreshSelectedRuntime(resolvedContext),
          runtimePatch,
          commandType ?? 'send',
        )
      : null
    const currentSelectedSession = selectedSession
    const selectedSessionStillCurrent =
      selected !== null &&
      currentSelectedSession !== null &&
      currentSelectedSession.identity.conversation.id === chatId &&
      context !== null &&
      currentSelectedSession.context.identity.scopeId === context.identity.scopeId &&
      currentSelectedSession.context.identity.sessionId === context.identity.sessionId &&
      currentSelectedSession.context.identity.cwdPath === context.identity.cwdPath &&
      currentSelectedSession.context.identity.projectPath === context.identity.projectPath &&
      runtimeSelectionsEqual(currentSelectedSession.context.runtime, context.runtime)

    if (selectedSessionStillCurrent && currentSelectedSession) {
      logChatSendDebug('chat-bridge:ensure-session-hit-current', {
        browserTabId: activeTab.tabId,
        chatId,
        scopeId: currentSelectedSession.context.identity.scopeId,
        sessionId: currentSelectedSession.context.identity.sessionId,
        projectPath: currentSelectedSession.context.identity.projectPath ?? null,
        cwdPath: currentSelectedSession.context.identity.cwdPath ?? null,
        chatMode: currentSelectedSession.context.runtime.chatMode ?? 'agent',
      })
      selectedSession = { identity: selected, context }
      setBrowserShellChatContext(context.identity.scopeId, context.identity.sessionId, context)
      return selectedSession
    }
    logChatSendDebug('chat-bridge:ensure-session-refresh', {
      browserTabId: activeTab.tabId,
      chatId,
      previousScopeId: selectedSession?.identity.conversation.id === chatId
        ? selectedSession.context.identity.scopeId
        : null,
      nextScopeId: context?.identity.scopeId ?? null,
      previousProjectPath: selectedSession?.identity.conversation.id === chatId
        ? selectedSession.context.identity.projectPath ?? null
        : null,
      nextProjectPath: context?.identity.projectPath ?? null,
    })
    if (!selected || !context) {
      warnChatSendDebug('chat-bridge:ensure-session-missing', {
        browserTabId: activeTab.tabId,
        chatId,
        hasSelected: Boolean(selected),
        hasContext: Boolean(context),
      })
      sendChatSnapshot(chatId, false)
      return null
    }
    void bindLiveSession(selected, context)
    return { identity: selected, context }
  }

  const handleSteerCommand = (
    command: Extract<ChatPageCommand, { type: 'steer' }>,
    fallbackQueuedMessage?: QueuedConversationMessage,
  ): CommandOutcome => {
    let resultSettled = false
    const settleQuestionReply = (ok: boolean, error?: string) => {
      if (!command.preserveDraft || !command.clientMessageId || resultSettled) return
      resultSettled = true
      fanOutInternalPageMessage(wc, 'chat:command-result', { clientMessageId: command.clientMessageId, ok, ...(error ? { error } : {}) } satisfies ChatPageCommandResult)
    }
    let queueSteerReservationSettled = false
    const settleQueueSteerReservation = (): void => {
      if (!fallbackQueuedMessage || queueSteerReservationSettled) return
      queueSteerReservationSettled = true
      browserShellQueuedMessagesStore.endSteerReservation(
        fallbackQueuedMessage.scopeId,
        fallbackQueuedMessage.conversationId,
      )
      browserShellQueuedMessagesStore.requestDrain(
        fallbackQueuedMessage.scopeId,
        fallbackQueuedMessage.conversationId,
      )
    }
    const restoreFallbackQueuedMessage = (reason?: string): void => {
      if (!fallbackQueuedMessage) return
      browserShellQueuedMessagesStore.requeueFront({ ...fallbackQueuedMessage, ...(reason ? { steerError: reason } : {}) })
      settleQueueSteerReservation()
    }
    if (isDuplicateMessage(command)) return { handled: true }
    const session = ensureCommandSession(command.chatId, command.runtime, 'steer')
    if (!session) {
      restoreFallbackQueuedMessage()
      settleQuestionReply(false, 'No chat session is available.')
      return { handled: false, reason: 'steer: no session for chat' }
    }
    const trimmed = command.text.trim()
    if (!trimmed) {
      restoreFallbackQueuedMessage()
      settleQuestionReply(false, 'Your answer is empty.')
      return { handled: false, reason: 'steer: empty text' }
    }
    getDeps().beginConversationTurn(
      session.identity.scopeId,
      session.identity.conversation.id,
      session.context.runtime,
    )
    // An undeliverable steer stays in the host queue until the active turn
    // settles. Sending it immediately would route through startTurn's
    // send-while-active shortcut and attempt the same rejected steer again.
    const fallBackToQueue = (reason: string): CommandOutcome => {
      if (command.clientMessageId) {
        browserShellPendingSteersStore.remove(session.context.identity.scopeId, session.context.identity.sessionId, command.clientMessageId)
      }
      if (command.preserveDraft || command.expectedTurnId !== undefined) {
        settleQuestionReply(false, 'This question is no longer accepting answers.')
        return { handled: true }
      }
      logChatSendDebug('chat-bridge:steer-fallback-queue', {
        chatId: command.chatId,
        clientMessageId: command.clientMessageId ?? null,
        reason,
      })
      if (fallbackQueuedMessage) {
        restoreFallbackQueuedMessage(reason)
      } else {
        enqueuePageChatMessage(session.context, {
          clientMessageId: command.clientMessageId,
          text: trimmed,
          steerError: reason,
          displayText: trimmed,
          inputText: trimmed,
          htmlContent: command.htmlContent,
          mentionContexts: command.mentionContexts,
          imageAttachments: command.imageAttachments,
          quoteAttachments: command.quoteAttachments,
          tabAttachments: command.tabAttachments,
          ...(command.runtime ? { runtime: session.context.runtime } : {}),
        })
      }
      if (command.clientMessageId) {
        fanOutInternalPageMessage(wc, 'chat:command-result', {
          clientMessageId: command.clientMessageId, ok: false, queued: true, error: reason,
        } satisfies ChatPageCommandResult)
      }
      return { handled: true }
    }
    const blockReason = chatSteerBlockReason({
      imageAttachments: command.imageAttachments,
      mentionContexts: command.mentionContexts,
      tabAttachments: command.tabAttachments,
    })
    if (blockReason) return fallBackToQueue(blockReason)
    const { scopeId, sessionId } = session.context.identity
    const initialTarget = browserShellRadiusTurnStore.getSnapshot(scopeId, sessionId)
    const pendingMessage = webMessageBuilder.createUserMessage({
      text: trimmed,
      metadata: {
        clientMessageId: command.clientMessageId,
        delivery: 'steer',
        ...(initialTarget.isStreaming && initialTarget.activeTurnId ? { turnId: initialTarget.activeTurnId } : {}),
        provider: session.context.runtime.provider,
        model: session.context.runtime.model,
        ...(command.htmlContent ? { htmlContent: command.htmlContent } : {}),
        imageAttachments: stripTransientAttachmentData(command.imageAttachments ?? []),
        quoteAttachments: command.quoteAttachments,
      },
    })
    if (!command.preserveDraft && command.clientMessageId) {
      browserShellPendingSteersStore.put(scopeId, sessionId, pendingMessage)
    }
    const dispatch = async (): Promise<void> => {
      const target = command.expectedTurnId !== undefined
        ? browserShellRadiusTurnStore.getSnapshot(scopeId, sessionId)
        : await waitForBrowserShellSteerTarget(scopeId, sessionId)
      const { activeTurnId, activeRequestId, isStreaming } = target ?? {}
      if (command.expectedTurnId !== undefined && command.expectedTurnId !== activeTurnId) {
        fallBackToQueue('the originating question turn is no longer active')
        return
      }
      if (!isStreaming || !activeTurnId || !activeRequestId) {
        fallBackToQueue('no active turn to steer')
        return
      }
      if (!command.preserveDraft && command.clientMessageId) {
        browserShellPendingSteersStore.put(scopeId, sessionId, {
          ...pendingMessage, metadata: { ...pendingMessage.metadata, turnId: activeTurnId },
        })
      }
      const images = (command.imageAttachments ?? [])
        .map(toSteerImage)
        .filter((image): image is { type: 'image'; data: string; mimeType: string } => Boolean(image))
      const imageAttachmentMetadata = stripTransientAttachmentData(command.imageAttachments ?? [])
      const attachments = chatSteerFileAttachments({ imageAttachments: command.imageAttachments })
      await window.browserShell.chatTurnSteer({
        turnId: activeTurnId,
        requestId: activeRequestId,
        message: trimmed,
        clientMessageId: command.clientMessageId,
        ...(images.length ? { images } : {}),
        ...(attachments.length ? { attachments } : {}),
      }).then((response) => {
        if (!response?.ok) {
          // The service reported the steer as not delivered (turn.steer
          // contract: the turn ended between our check and the IPC, or the
          // harness refused the message). Recover by sending it as the next
          // turn instead of silently dropping it.
          warnChatSendDebug('chat-bridge:steer-rejected', {
            chatId: command.chatId,
            clientMessageId: command.clientMessageId ?? null,
            error: response?.error ?? null,
          })
          fallBackToQueue(response?.error ?? 'steer rejected')
          return
        }
        // Durable, service-owned steer message: injectUserMessage adds it to the
        // conversation in a way the streaming rebuild preserves and that persists
        // on stream end — unlike a bridge-level setMessages append, which the
        // service clobbered (the message flashed then vanished).
        BrowserShellStreamingSessionService.injectUserMessage(scopeId, sessionId, {
          text: trimmed,
          metadata: {
            provider: session.context.runtime.provider,
            model: session.context.runtime.model,
            ...(command.clientMessageId ? { clientMessageId: command.clientMessageId } : {}),
            // Mark as a steer so the transcript treats
            // it as an intra-turn user entry: rendered INLINE within the active
            // turn's agent content at the right position.
            delivery: 'steer',
            // Stamp the active turn so the transcript can anchor this steer bubble
            // to its run deterministically (by turnId) instead of re-deriving turn
            // membership from a fragile non-steer message counter, which desynced
            // and produced stacked "Steered conversation" / "Worked" blocks.
            turnId: activeTurnId,
            ...(command.htmlContent ? { htmlContent: command.htmlContent } : {}),
            ...(imageAttachmentMetadata.length ? { imageAttachments: imageAttachmentMetadata } : {}),
            ...(command.quoteAttachments?.length ? { quoteAttachments: command.quoteAttachments } : {}),
          },
        })
        settleQueueSteerReservation()
        settleQuestionReply(true)
      })
    }
    void dispatch().catch((error) => {
      warnChatSendDebug('chat-bridge:steer-failed', {
        chatId: command.chatId,
        clientMessageId: command.clientMessageId ?? null,
        message: error instanceof Error ? error.message : String(error),
      })
      fallBackToQueue(error instanceof Error ? error.message : String(error))
    })
    return { handled: true }
  }

  const handleSendCommand = (command: Extract<ChatPageCommand, { type: 'send' }>) => {
    const { beginConversationTurn, updateConversationInputState, clearPendingSeedForBrowserTab } = getDeps()
    let resubmitResultSettled = false
    const settleResubmitResult = (result: Omit<ChatPageCommandResult, 'clientMessageId'>): void => {
      if (resubmitResultSettled || (!command.resubmit && !command.preserveDraft) || !command.clientMessageId) return
      resubmitResultSettled = true
      fanOutInternalPageMessage(wc, 'chat:command-result', {
        clientMessageId: command.clientMessageId,
        ...result,
      } satisfies ChatPageCommandResult)
    }
    logChatSendDebug('chat-bridge:send-command-received', {
      browserTabId: getTab()?.tabId ?? -1,
      ...summarizeChatPageCommand(command),
    })
    if (isDuplicateMessage(command)) return
    const session = ensureCommandSession(command.chatId, command.runtime, 'send')
    if (!session) {
      warnChatSendDebug('chat-bridge:send-command-no-session', {
        chatId: command.chatId,
        clientMessageId: command.clientMessageId ?? null,
      })
      settleResubmitResult({ ok: false, error: 'No chat session is available for this message.' })
      return
    }
    const trimmed = command.text.trim()
    if (!trimmed) {
      warnChatSendDebug('chat-bridge:send-command-empty-text', {
        chatId: command.chatId,
        clientMessageId: command.clientMessageId ?? null,
      })
      settleResubmitResult({ ok: false, error: 'The edited message is empty.' })
      return
    }

    const imageAttachmentMetadata = stripTransientAttachmentData(command.imageAttachments ?? [])
    beginConversationTurn(
      session.identity.scopeId,
      session.identity.conversation.id,
      session.context.runtime,
    )
    logChatSendDebug('chat-bridge:send-message-start', {
      chatId: command.chatId,
      clientMessageId: command.clientMessageId ?? null,
      scopeId: session.context.identity.scopeId,
      sessionId: session.context.identity.sessionId,
      textLength: trimmed.length,
      isResubmit: Boolean(command.resubmit),
      resubmitMessageIndex: command.resubmit?.messageIndex ?? null,
      provider: session.context.runtime.provider,
      model: session.context.runtime.model,
      credentialSource: session.context.runtime.credentialSource ?? null,
      intelligenceLevel: session.context.runtime.intelligenceLevel,
      speed: session.context.runtime.speed,
      agentExecutionMode: session.context.runtime.agentExecutionMode,
      mentionContextCount: command.mentionContexts?.length ?? 0,
      imageAttachmentCount: command.imageAttachments?.length ?? 0,
      imageAttachmentMetadataCount: imageAttachmentMetadata.length,
      quoteAttachmentCount: command.quoteAttachments?.length ?? 0,
      tabAttachmentCount: command.tabAttachments?.length ?? 0,
    })
    if (!command.preserveDraft) {
      updateConversationInputState(session.identity.scopeId, session.identity.conversation.id, { inputValue: '' })
      clearPendingSeedForBrowserTab(session.identity.browserTabId)
    }
    syncConversationFaviconStatus(session.identity.conversation.id, true)
    const input = {
      text: trimmed,
      metadata: {
        pageReferences: pageReferencesFromTabAttachments(command.tabAttachments ?? []),
        provider: session.context.runtime.provider,
        model: session.context.runtime.model,
        ...(command.clientMessageId ? { clientMessageId: command.clientMessageId } : {}),
        ...(command.codexContextRecovery ? { codexContextRecovery: command.codexContextRecovery } : {}),
        ...(command.htmlContent ? { htmlContent: command.htmlContent } : {}),
        ...(imageAttachmentMetadata.length ? { imageAttachments: imageAttachmentMetadata } : {}),
        ...(command.quoteAttachments?.length ? { quoteAttachments: command.quoteAttachments } : {}),
      },
    }
    const options = {
      ...(command.preserveDraft ? { onAccepted: () => settleResubmitResult({ ok: true }) } : {}),
      body: {
        model: session.context.runtime.model,
        provider: session.context.runtime.provider,
        credentialSource: session.context.runtime.credentialSource,
        intelligenceLevel: session.context.runtime.intelligenceLevel,
        speed: session.context.runtime.speed,
        browserUrl: session.context.browserUrl,
        currentBrowserTab: session.context.currentBrowserTab,
        visibleBrowserTabs: session.context.visibleBrowserTabs,
        browserViewContext: session.context.browserViewContext,
        openBrowserTabs: session.context.openBrowserTabs,
        surfaceMode: session.context.surfaceMode,
        agentExecutionMode: session.context.runtime.agentExecutionMode,
        ...(command.mentionContexts?.length ? { mentionContexts: command.mentionContexts } : {}),
        ...(command.imageAttachments?.length ? { imageAttachments: command.imageAttachments } : {}),
        ...(command.tabAttachments?.length ? { tabAttachments: command.tabAttachments } : {}),
      },
    }
    const sendPromise = command.resubmit
      ? (() => {
          const snapshot = BrowserShellStreamingSessionService.getMessages(
            session.context.identity.scopeId,
            session.context.identity.sessionId,
          )
          const messageIndex = command.resubmit.messageIndex
          const target = snapshot[messageIndex]
          if (messageIndex < 0 || messageIndex >= snapshot.length || target?.role !== 'user') {
            const error = 'The edited message no longer exists in this conversation.'
            warnChatSendDebug('chat-bridge:resubmit-invalid-index', {
              chatId: command.chatId,
              clientMessageId: command.clientMessageId ?? null,
              messageIndex,
              snapshotMessageCount: snapshot.length,
              targetRole: target?.role ?? null,
            })
            return Promise.reject(new Error(error))
          }
          const baseMessages = snapshot.slice(0, messageIndex)
          logChatSendDebug('chat-bridge:resubmit-message-start', {
            chatId: command.chatId,
            clientMessageId: command.clientMessageId ?? null,
            messageIndex,
            snapshotMessageCount: snapshot.length,
            baseMessageCount: baseMessages.length,
            baseUserCount: baseMessages.filter((message) => message.role === 'user').length,
          })
          return BrowserShellStreamingSessionService.sendMessageWithPreflight(
            session.context.identity.scopeId,
            session.context.identity.sessionId,
            input,
            {
              ...options,
              baseMessages,
              kind: 'resubmit',
              rollbackMessagesOnError: snapshot,
              onAccepted: () => settleResubmitResult({ ok: true }),
            },
            session.context.identity.cwdPath,
          )
        })()
      : command.preserveDraft
        ? BrowserShellStreamingSessionService.sendMessageWithPreflight(
          session.context.identity.scopeId,
          session.context.identity.sessionId,
          input,
          options,
          session.context.identity.cwdPath,
        )
        : BrowserShellStreamingSessionService.sendMessage(
      session.context.identity.scopeId,
      session.context.identity.sessionId,
      input,
      options,
      session.context.identity.cwdPath,
    )
    void sendPromise.then(() => {
      settleResubmitResult({
        ok: false,
        error: command.codexContextRecovery
          ? 'The conversation recovery ended before the host accepted it.'
          : command.preserveDraft
            ? 'Your answer was not accepted. Please try again.'
            : 'The edited message ended before the host accepted it.',
      })
      const isStreaming = BrowserShellStreamingSessionService.isStreaming(
        session.context.identity.scopeId,
        session.context.identity.sessionId,
      )
      logChatSendDebug('chat-bridge:send-message-resolved', {
        chatId: command.chatId,
        clientMessageId: command.clientMessageId ?? null,
        scopeId: session.context.identity.scopeId,
        sessionId: session.context.identity.sessionId,
        isStreaming,
      })
      syncConversationFaviconStatus(session.identity.conversation.id, isStreaming)
      sendChatSnapshot(
        session.identity.conversation.id,
        true,
        session.identity.conversation.label,
        session.identity,
        session.context,
      )
    }).catch((error) => {
      settleResubmitResult({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      })
      const isStreaming = BrowserShellStreamingSessionService.isStreaming(
        session.context.identity.scopeId,
        session.context.identity.sessionId,
      )
      warnChatSendDebug('chat-bridge:send-message-rejected', {
        chatId: command.chatId,
        clientMessageId: command.clientMessageId ?? null,
        scopeId: session.context.identity.scopeId,
        sessionId: session.context.identity.sessionId,
        isStreaming,
        message: error instanceof Error ? error.message : String(error),
      })
      syncConversationFaviconStatus(session.identity.conversation.id, isStreaming)
      sendChatSnapshot(
        session.identity.conversation.id,
        true,
        session.identity.conversation.label,
        session.identity,
        session.context,
      )
    })
  }

  // Exhaustive handler map: the mapped type forces one entry per
  // ChatPageCommand variant, so a new command cannot compile until it is
  // either handled here or declared a gap in CHAT_COMMAND_HANDLING.
  const handleRuntimeSelectionCommand = (
    command: Extract<ChatPageCommand, { type: 'select-runtime' | 'update-runtime' }>,
  ): CommandOutcome => {
    debugHarnessSelection('chat-bridge:runtime-command-received', {
      commandType: command.type,
      chatId: command.chatId,
      patch: command.runtime,
    })
    getDeps().setRuntimeSelection(command.chatId, command.runtime)
    // Reflect the change on the surface immediately. setRuntimeSelection
    // dispatches to host React state, which only commits (and updates
    // stateRef) on the next render — so re-reading host runtime here would
    // be stale. Instead merge the patch we were just given onto the current
    // context and push that optimistic snapshot.
    const session = ensureCommandSession(command.chatId)
    if (!session) {
      debugHarnessSelection('chat-bridge:runtime-command-no-session', {
        commandType: command.type,
        chatId: command.chatId,
      })
      return { handled: false, reason: `${command.type}: no session for chat` }
    }
    const provider = normalizeBrowserShellRuntimeProvider(command.runtime.provider ?? session.context.runtime.provider)
    const providerChanged = provider !== session.context.runtime.provider
    const revision = (session.context.runtime.revision ?? 0) + 1
    const optimisticRuntime = {
      ...resolveBrowserShellRuntimeSelection({
        patch: {
          ...session.context.runtime,
          ...command.runtime,
          provider,
          model: command.runtime.model
            ?? (providerChanged ? defaultModelForProvider(provider) : session.context.runtime.model),
        },
      }),
      revision,
    }
    const optimisticContext = {
      ...session.context,
      runtime: optimisticRuntime,
      capabilities: capabilitiesForRuntimeProvider(optimisticRuntime.provider),
    }
    if (command.type === 'select-runtime' && command.userPick) {
      rendererChatRuntimeService.recordRuntimePick(
        { conversationId: command.chatId, browserTabId: session.identity.browserTabId },
        optimisticRuntime,
      )
    }
    selectedSession = { identity: session.identity, context: optimisticContext }
    setBrowserShellChatContext(
      optimisticContext.identity.scopeId,
      optimisticContext.identity.sessionId,
      optimisticContext,
    )
    debugHarnessSelection('chat-bridge:runtime-command-optimistic-snapshot', {
      commandType: command.type,
      chatId: command.chatId,
      previousProvider: session.context.runtime.provider,
      previousModel: session.context.runtime.model,
      previousRevision: session.context.runtime.revision ?? null,
      nextProvider: optimisticRuntime.provider,
      nextModel: optimisticRuntime.model,
      nextRevision: optimisticRuntime.revision,
      chatMode: optimisticRuntime.chatMode ?? 'agent',
    })
    sendChatSnapshot(
      session.identity.conversation.id,
      true,
      session.identity.conversation.label,
      session.identity,
      optimisticContext,
    )
    return { handled: true }
  }

  // Queue commands land in the host-owned queued-messages store — the single
  // queue + drain for every surface. The page renders chips back from the
  // snapshot's composer.queuedMessages projection.
  const handleQueueCommand = (
    command: Extract<ChatPageCommand, { type: 'queue' }>,
  ): CommandOutcome => {
    if (isDuplicateMessage(command)) return { handled: true }
    const session = ensureCommandSession(command.chatId, command.runtime, 'send')
    if (!session) return { handled: false, reason: 'queue: no session for chat' }
    const trimmed = command.text.trim()
    if (!trimmed) return { handled: false, reason: 'queue: empty text' }
    const inputText = (command.inputText ?? command.text).trim()
    getDeps().beginConversationTurn(
      session.identity.scopeId,
      session.identity.conversation.id,
      session.context.runtime,
    )
    enqueuePageChatMessage(session.context, {
      clientMessageId: command.clientMessageId,
      text: trimmed,
      displayText: inputText || 'Attachment',
      inputText,
      htmlContent: command.htmlContent,
      mentionContexts: command.mentionContexts,
      imageAttachments: command.imageAttachments,
      quoteAttachments: command.quoteAttachments,
      tabAttachments: command.tabAttachments,
      // Presence marks an explicit per-message pick for edit/steer restore.
      ...(command.runtime ? { runtime: session.context.runtime } : {}),
    })
    logChatSendDebug('chat-bridge:queue-command-enqueued', {
      chatId: command.chatId,
      clientMessageId: command.clientMessageId ?? null,
      textLength: trimmed.length,
      imageAttachmentCount: command.imageAttachments?.length ?? 0,
      quoteAttachmentCount: command.quoteAttachments?.length ?? 0,
    })
    return { handled: true }
  }

  const handleQueueSteerCommand = (
    command: Extract<ChatPageCommand, { type: 'queue-steer' }>,
  ): CommandOutcome => {
    const session = ensureCommandSession(command.chatId)
    if (!session) return { handled: false, reason: 'queue-steer: no session for chat' }
    const { scopeId, sessionId } = session.context.identity
    const queued = browserShellQueuedMessagesStore
      .getQueue(scopeId, session.identity.conversation.id)
      .find((message) => message.id === command.queuedMessageId)
    if (!queued) return { handled: false, reason: 'queue-steer: queued message not found' }

    const keepQueued = (): CommandOutcome => {
      // The page may already be showing this as a steer. Reconcile that local
      // projection when the host cannot promote the queue entry.
      fanOutInternalPageMessage(wc, 'chat:command-result', {
        clientMessageId: `queue-steer-${queued.id}`, ok: false, queued: true,
      } satisfies ChatPageCommandResult)
      return { handled: true }
    }
    const blockReason = chatSteerBlockReason(queued.prepared.body)
    const active = browserShellRadiusTurnStore.getSnapshot(scopeId, sessionId)
    if (
      blockReason
      || (!active.isStreaming && !BrowserShellStreamingSessionService.isStreaming(scopeId, sessionId))
    ) {
      // Unsupported context remains queued for the next normal turn. If the
      // turn has already settled, explicitly nudge the host-owned drain.
      if (!active.isStreaming) {
        browserShellQueuedMessagesStore.requestDrain(scopeId, session.identity.conversation.id)
      }
      return keepQueued()
    }

    // Reserve FIFO ordering before exposing the following entry. This must be
    // independent from the normal drain lock: a background send holds that
    // lock for its active turn, but the user still needs to click Steer while
    // that turn is running.
    if (!browserShellQueuedMessagesStore.beginSteerReservation(
      scopeId,
      session.identity.conversation.id,
    )) {
      return keepQueued()
    }
    browserShellQueuedMessagesStore.remove(
      scopeId,
      session.identity.conversation.id,
      queued.id,
    )
    // A restored queue entry is an explicit retry. Keep ordinary command IDs
    // deduped after fallback so duplicate bridge events cannot enqueue twice.
    const clientMessageId = `queue-steer-${queued.id}`
    handledClientMessageIds.delete(clientMessageId)
    try {
      return handleSteerCommand({
        type: 'steer',
        chatId: command.chatId,
        clientMessageId,
        ...(queued.prepared.runtime ? { runtime: queued.prepared.runtime } : {}),
        text: queued.prepared.text,
        ...(queued.html.trim() ? { htmlContent: queued.html } : {}),
        imageAttachments: chatSteerAttachments(queued.prepared.body),
        quoteAttachments: queued.quoteAttachments,
      }, queued)
    } catch (error) {
      browserShellQueuedMessagesStore.requeueFront(queued)
      browserShellQueuedMessagesStore.endSteerReservation(scopeId, session.identity.conversation.id)
      browserShellQueuedMessagesStore.requestDrain(scopeId, session.identity.conversation.id)
      throw error
    }
  }

  const commandHandlers: {
    [K in ChatPageCommand['type']]: (command: Extract<ChatPageCommand, { type: K }>) => CommandOutcome
  } = {
    ready: (command) => {
      deliveredSnapshot.supportsMessageReferences =
        (command.capabilities?.surfaceOwnedTurnHydration ?? 0) >= CHAT_PAGE_SURFACE_OWNED_TURN_HYDRATION_VERSION
        && command.capabilities?.messageReferences === true
      if (command.requireMessages) deliveredSnapshot.signature = undefined
      handleReady(command.chatId, true, 'page')
      return { handled: true }
    },
    send: (command) => {
      handleSendCommand(command)
      return { handled: true }
    },
    steer: (command) => handleSteerCommand(command),
    queue: handleQueueCommand,
    'queue-steer': handleQueueSteerCommand,
    'queue-remove': (command) => {
      const session = ensureCommandSession(command.chatId)
      if (!session) return { handled: false, reason: 'queue-remove: no session for chat' }
      browserShellQueuedMessagesStore.remove(
        session.context.identity.scopeId,
        session.identity.conversation.id,
        command.queuedMessageId,
      )
      return { handled: true }
    },
    'queue-clear': (command) => {
      const session = ensureCommandSession(command.chatId)
      if (!session) return { handled: false, reason: 'queue-clear: no session for chat' }
      browserShellQueuedMessagesStore.clearConversation(
        session.context.identity.scopeId,
        session.identity.conversation.id,
      )
      return { handled: true }
    },
    'set-draft': (command) => {
      const session = ensureCommandSession(command.chatId)
      if (!session) return { handled: false, reason: 'set-draft: no session for chat' }
      getDeps().updateConversationInputState(session.identity.scopeId, session.identity.conversation.id, {
        inputValue: command.value,
      })
      return { handled: true }
    },
    'select-start-runtime': (command) => {
      const tab = getTab()
      if (!tab || parseChatPageUrl(tab.url)) return { handled: false, reason: 'start runtime requires a draft tab' }
      rendererChatRuntimeService.setStartRuntimeSelection(tab.tabId, command.runtime)
      if (command.userPick) rendererChatRuntimeService.recordRuntimePick({ browserTabId: tab.tabId }, command.runtime)
      sendChatSnapshot(null, true, DEFAULT_CHAT_CHROME_TITLE)
      return { handled: true }
    },
    'select-runtime': handleRuntimeSelectionCommand,
    'update-runtime': handleRuntimeSelectionCommand,
    'generate-title': (command) => {
      const session = ensureCommandSession(command.chatId)
      if (!session) return { handled: false, reason: 'generate-title: no session for chat' }
      const pendingSeed = getPendingSeedForBrowserTab(session.identity.browserTabId)?.prompt ?? null
      void maybeGenerateConversationTitle({
        conversationId: session.identity.conversation.id,
        currentLabel: session.identity.conversation.label,
        context: session.context,
        pendingSeed,
        userMessage: command.userMessage,
        onTitle: (title) => {
          getDeps().updateConversationLabel(
            session.identity.scopeId,
            session.identity.conversation.id,
            title,
            { source: 'radius-generated', replacePolicy: 'if-generic' },
          )
        },
      })
      return { handled: true }
    },
    cancel: (command) => {
      const session = ensureCommandSession(command.chatId)
      if (!session) return { handled: false, reason: 'cancel: no session for chat' }
      const { scopeId, sessionId } = session.context.identity
      browserShellRadiusTurnStore.markActiveTurnStopped(scopeId, sessionId)
      BrowserShellStreamingSessionService.stop(scopeId, sessionId)
      // The local stop only reaches the turn this host started; the live turn
      // may be agent-initiated (background-task follow-up), so main cancels
      // every running turn of the conversation.
      window.browserShell.chatConversationCancel({ conversationId: session.identity.conversation.id })
      syncConversationFaviconStatus(session.identity.conversation.id, false)
      sendChatSnapshot(
        session.identity.conversation.id,
        true,
        session.identity.conversation.label,
        session.identity,
        session.context,
      )
      return { handled: true }
    },
    continue: (command) => {
      const session = ensureCommandSession(command.chatId)
      if (!session) return { handled: false, reason: 'continue: no session for chat' }
      const { scopeId, sessionId } = session.context.identity
      const { activeTurnId } = browserShellRadiusTurnStore.getSnapshot(scopeId, sessionId)
      if (!activeTurnId) return { handled: false, reason: 'continue: no active turn' }
      void window.browserShell.chatTurnContinue({ turnId: activeTurnId })
      return { handled: true }
    },
    'focus-chat-action': (command) => {
      const bridgeTabId = getTab()?.tabId ?? null
      if (bridgeTabId !== command.browserTabId) {
        return { handled: false, reason: 'focus-chat-action: bridge tab mismatch' }
      }

      pendingChatActionFocusRequestId += 1
      const requestId = pendingChatActionFocusRequestId
      for (const timerId of pendingChatActionFocusTimerIds) window.clearTimeout(timerId)
      pendingChatActionFocusTimerIds.clear()
      const attempt = (): boolean => {
        if (disposed || requestId !== pendingChatActionFocusRequestId) return true
        const focused = getDeps().focusContentViewGuestForTab(command.browserTabId)
        if (focused) {
          pendingChatActionFocusRequestId += 1
          for (const timerId of pendingChatActionFocusTimerIds) window.clearTimeout(timerId)
          pendingChatActionFocusTimerIds.clear()
        }
        return focused
      }
      if (!attempt()) {
        for (const delayMs of [50, 150]) {
          const timerId = window.setTimeout(() => {
            pendingChatActionFocusTimerIds.delete(timerId)
            attempt()
          }, delayMs)
          pendingChatActionFocusTimerIds.add(timerId)
        }
      }
      return { handled: true }
    },
    'preview-tab': (command) => {
      getDeps().setPopoverPreviewTabId(command.tabId)
      return { handled: true }
    },
    'open-link': (command) => {
      const sourceTabId = getTab()?.tabId ?? null
      if (sourceTabId === null) return { handled: false, reason: 'open-link: no source tab' }
      void getDeps().openChatLink({ sourceTabId, target: command.target }).catch((error) => {
        warnChatSendDebug('chat-bridge:open-link-error', {
          sourceTabId,
          targetKind: command.target.kind,
          url: command.target.url,
          message: error instanceof Error ? error.message : String(error),
        })
      })
      return { handled: true }
    },
    'permission-reply': (command) => {
      window.browserShell.chatPermissionReply(command.payload)
      return { handled: true }
    },
    'open-review-diff': (command) => {
      const session = ensureCommandSession(command.chatId)
      if (!session) return { handled: false, reason: 'open-review-diff: no session for chat' }
      const projectPath = command.projectPath?.trim() ||
        session.context.identity.projectPath?.trim() ||
        session.context.identity.cwdPath?.trim() ||
        null
      if (!projectPath) return { handled: false, reason: 'open-review-diff: no project path' }
      const browserTabId = session.identity.browserTabId
      const turnId = command.turnId?.trim() || null
      const initialFilePath = command.initialFilePath?.trim() || null
      const conversationId = session.identity.conversation.id
      const projectLabel = command.projectLabel ?? session.context.identity.projectLabel ?? null
      const diffUrl = buildRadiusCoreProjectGitDiffPageUrl({
        projectPath,
        projectLabel,
        conversationId,
        turnId,
        turnIndex: command.turnIndex,
        initialFilePath,
        turnFiles: command.files,
      })
      logChatSendDebug('chat-bridge:review-diff-open', {
        chatId: command.chatId,
        browserTabId,
        projectPath,
        projectLabel,
        conversationId,
        turnId,
        initialFilePath,
        diffUrl,
        fileCount: command.files.length,
        filePaths: command.files.map((file) => file.path).slice(0, 25),
      })
      const sourceTabId = getTab()?.tabId ?? browserTabId
      void getDeps().openChatLink({
        sourceTabId,
        target: { kind: 'internal-split', url: diffUrl },
      }).then((tabId) => {
        logChatSendDebug('chat-bridge:review-diff-split-result', {
          chatId: command.chatId,
          browserTabId,
          tabId,
          projectPath,
          conversationId,
          turnId,
          fileCount: command.files.length,
        })
        if (tabId === null || command.files.length === 0) return
        setProjectGitDiffTabStatsFromFiles(tabId, command.files)
        return postReviewDiffTurnFilesToSplit(tabId, {
          projectPath,
          conversationId,
          turnId,
          files: command.files,
        }, (id) => getDeps().getWebContentsById(id), () => disposed)
      }).catch((error) => {
        warnChatSendDebug('chat-bridge:review-diff-split-error', {
          chatId: command.chatId,
          browserTabId,
          projectPath,
          conversationId,
          turnId,
          message: error instanceof Error ? error.message : String(error),
        })
      })
      return { handled: true }
    },
    'open-settings': (command) => {
      void window.browserShell.openSettings({ section: command.section ?? 'chat' })
      return { handled: true }
    },
    'set-default-chat-model': (command) => {
      void window.browserShell.setDefaultChatModel(command.model).catch((error) => {
        warnChatSendDebug('chat-bridge:set-default-chat-model-failed', {
          model: command.model,
          message: error instanceof Error ? error.message : String(error),
        })
      })
      return { handled: true }
    },
    'set-default-chat-effort': (command) => {
      void getDeps().setDefaultChatEffort(command.effort).catch((error) => {
        warnChatSendDebug('chat-bridge:set-default-chat-effort-failed', {
          effort: command.effort,
          message: error instanceof Error ? error.message : String(error),
        })
      })
      return { handled: true }
    },
    'set-default-chat-permissions': (command) => {
      void getDeps().setDefaultChatPermissions(command.permissionMode).catch((error) => {
        warnChatSendDebug('chat-bridge:set-default-chat-permissions-failed', {
          permissionMode: command.permissionMode,
          message: error instanceof Error ? error.message : String(error),
        })
      })
      return { handled: true }
    },
  }

  const handleCommandPayload = (rawPayload: unknown) => {
    const command = toChatPageCommand(rawPayload)
    logChatSendDebug('chat-bridge:command-payload', summarizeChatPageCommand(command))
    if (!command) return
    const handler = commandHandlers[command.type] as (command: ChatPageCommand) => CommandOutcome
    const outcome = handler(command)
    if (!outcome.handled) {
      warnChatSendDebug('chat-bridge:command-unhandled', { type: command.type, reason: outcome.reason })
    }
  }
  // Attach the surface→host chat:command listener robustly. `internalPages` is
  // a native-provided bridge whose `onMessage` is frequently NOT ready at
  // install time for restored/background chat tabs. Mirror the radius-core host
  // bridge: retry refreshInfo()/whenReady() until onMessage exists, then attach
  // once. Because this install is keyed on the webContents lifetime (never on
  // render data), the retry loop now runs to completion instead of being
  // cancelled mid-flight by churn — the fix for "can't submit on stale tabs".
  let chatCommandListenerCleanup: (() => void) | null = null
  const attachChatCommandListener = (): boolean => {
    if (chatCommandListenerCleanup) return true
    const onMessage = wc.internalPages?.onMessage
    if (typeof onMessage !== 'function') return false
    if (!chatCommandListenerCleanup) {
      chatCommandListenerCleanup = onMessage('chat:command', handleCommandPayload)
      logChatSendDebug('chat-bridge:command-listener-attached', {
        browserTabId: getTab()?.tabId ?? -1,
        webContentsId: wc.id,
      })
    }
    return true
  }
  const commandCleanups: Array<() => void> = [
    () => chatCommandListenerCleanup?.(),
    clearHostReadySnapshotFallback,
    () => getDeps().setPopoverPreviewTabId(null),
    () => {
      pendingChatActionFocusRequestId += 1
      for (const timerId of pendingChatActionFocusTimerIds) window.clearTimeout(timerId)
      pendingChatActionFocusTimerIds.clear()
    },
  ]
  if (!attachChatCommandListener()) {
    void (async () => {
      for (let attempt = 0; attempt < 40; attempt += 1) {
        if (disposed || chatCommandListenerCleanup) return
        try { await wc.internalPages?.refreshInfo?.() } catch { /* retry */ }
        if (disposed) return
        if (attachChatCommandListener()) return
        try { await wc.internalPages?.whenReady?.() } catch { /* retry */ }
        if (disposed) return
        if (attachChatCommandListener()) return
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      // Loop exhausted without attaching: the surface→host command channel
      // never bound, so every send/steer on this tab would be silently dropped.
    })()
  }
  commandCleanups.push(subscribeProjectGitSurfaceStatus((projectPath) => {
    const selected = selectedSession?.identity
    const context = selectedSession?.context
    if (!selected || !context) return
    const activeTab = getTab()
    const extras = getDeps().getBrowserTabExtras(selected.browserTabId ?? activeTab?.tabId ?? -1)
    const resolvedProjectPath = buildProjectSnapshot(context, extras).projectPath
    debugProjectGitBranchSync('chat-host:surface-status-changed', {
      eventProjectPath: projectPath,
      resolvedProjectPath,
      contextProjectPath: context.identity.projectPath ?? null,
      extrasProjectPath: extras?.projectPath ?? null,
      selectedBrowserTabId: selected.browserTabId ?? null,
      activeBrowserTabId: activeTab?.tabId ?? null,
      chatId: selected.conversation.id,
      matchesActiveProject: resolvedProjectPath === projectPath,
    })
    if (resolvedProjectPath !== projectPath) return
    debugProjectGitBranchSync('chat-host:surface-status-send-snapshot', {
      projectPath,
      chatId: selected.conversation.id,
    })
    sendChatSnapshot(
      selected.conversation.id,
      true,
      selected.conversation.label,
      selected,
      context,
    )
  }))
  const postTerminalToggleToInternalPage = (options: { focusIfOpen?: boolean } = {}) => {
    const payload = options.focusIfOpen === true ? { focusIfOpen: true } : {}
    if (typeof wc.sendToInternalPage === 'function') {
      wc.sendToInternalPage('newtab:toggle-terminal', payload)
      return
    }
    if (typeof wc.internalPages?.postMessage === 'function') {
      wc.internalPages.postMessage('newtab:toggle-terminal', payload)
      return
    }
    if (typeof wc.internalPages?.send === 'function') {
      wc.internalPages.send('newtab:toggle-terminal', payload)
    }
  }
  // Every installed bridge hears these window events; only the bridge whose
  // own tab is targeted posts to its page.
  const onTerminalToggle = (event: Event) => {
    const detail = (event as CustomEvent<{ browserTabId?: number; focusIfOpen?: boolean }>).detail
    if (detail?.browserTabId !== getTab()?.tabId) return
    postTerminalToggleToInternalPage({ focusIfOpen: detail?.focusIfOpen === true })
  }
  for (const channel of ['browser-shell:newtab-terminal-toggle', 'browser-shell:project-terminal-toggle']) {
    window.addEventListener(channel, onTerminalToggle)
    commandCleanups.push(() => window.removeEventListener(channel, onTerminalToggle))
  }
  const rawWebContents = wc as InternalPageRawIpcWebContents
  if (
    typeof rawWebContents.addEventListener === 'function' &&
    typeof rawWebContents.removeEventListener === 'function'
  ) {
      const onRawIpcMessage = ((event: Event) => {
        const rawEvent = event as Event & { channel?: unknown; args?: unknown }
        if (rawEvent.channel !== CONTENT_VIEW_INTERNAL_PAGE_CHANNEL) return
        const envelope = toInternalPageMessageEnvelope(rawEvent.args)
        if (envelope?.channel !== 'chat:command') return
        // Electron relays each contentViewPage.postMessage to BOTH the
        // internalPages.onMessage bridge and this raw ipc-message event. The
        // onMessage listener is canonical (and hardened with retry); this
        // raw-IPC path is only a fallback for runtimes/timings where onMessage
        // hasn't attached yet. Once it has, ignore the duplicate here so each
        // command is delivered exactly once (dedup stays only as a backstop).
        if (chatCommandListenerCleanup) return
        logChatSendDebug('chat-bridge:raw-ipc-command', {
          webContentsId: wc.id,
          browserTabId: getTab()?.tabId ?? -1,
        })
        handleCommandPayload(envelope.args)
      }) as EventListener
    rawWebContents.addEventListener('ipc-message', onRawIpcMessage)
    commandCleanups.push(() => rawWebContents.removeEventListener?.('ipc-message', onRawIpcMessage))
  }

  const runChatReadyForUrl = (url: string | undefined, refreshHistory = true) => {
    if (disposed) return
    const activeTab = getTab()
    if (!activeTab) return
    const resolvedUrl = url ?? activeTab.url
    if (!isChatPageUrl(resolvedUrl)) return
    const urlChatId = parseChatPageUrl(resolvedUrl)
    handleReady(urlChatId, refreshHistory)
  }

  // A deferred resend of the active tab's chat snapshot. Both the runtime
  // settings store and the tab-extras store can change a chat surface's
  // authoritative state (runtime selection, attached project/worktree) without
  // any page command, so they nudge this to re-run handleReady on the next
  // tick. Deferring one tick lets the host's React commit land first so the
  // resent snapshot reflects the freshly migrated conversation context.
  let activeTabSnapshotRefreshTimer: ReturnType<typeof setTimeout> | null = null
  const scheduleActiveTabSnapshotRefresh = () => {
    if (activeTabSnapshotRefreshTimer) clearTimeout(activeTabSnapshotRefreshTimer)
    activeTabSnapshotRefreshTimer = setTimeout(() => {
      activeTabSnapshotRefreshTimer = null
      // Settings, Git and queue changes only need a fresh snapshot. Reading
      // durable history is reserved for a page ready/reload or a new binding.
      runChatReadyForUrl(getTab()?.url, false)
    }, 0)
  }
  chatSnapshotRefreshByWebContentsId.set(wc.id, scheduleActiveTabSnapshotRefresh)
  commandCleanups.push(() => {
    if (chatSnapshotRefreshByWebContentsId.get(wc.id) === scheduleActiveTabSnapshotRefresh) {
      chatSnapshotRefreshByWebContentsId.delete(wc.id)
    }
  })

  // whenReady() and observeState() both report the *same* initial ready event
  // when the bridge installs before the contentview is ready (a fresh load),
  // which would run handleReady — and thus bindLiveSession —
  // twice in one tick. Dedupe with a per-load flag that is reset whenever the
  // page leaves the ready state (a reload), so reload recovery still re-fires.
  let readyHandledForCurrentLoad = false
  const handleBecameReady = (url: string | undefined) => {
    if (readyHandledForCurrentLoad) return
    readyHandledForCurrentLoad = true
    runChatReadyForUrl(url)
  }

  void wc.internalPages?.whenReady?.().then(() => handleBecameReady(getTab()?.url)).catch(() => {})

  // Re-run recovery for each committed document. whenReady() resolves only
  // once, and the native handle can remain ready across a same-URL reload.
  let lastObservedReady = false
  let hasReadyChatDocument = Boolean(wc.internalPages?.getInfo?.())
  const handleChatDocumentChanged = () => {
    // Native handle readiness can remain true across a same-URL reload. The
    // committed document event is authoritative; provisional navigation is
    // not. Keep the initial document's prefetched history, but fence reloads.
    if (!hasReadyChatDocument) return
    hasReadyChatDocument = false
    readyHandledForCurrentLoad = false
    lastObservedReady = false
    historyBindingGeneration += 1
    loadedHistorySessions.clear()
    resetDocumentReadyState()
  }
  const handleChatDocumentReady = () => {
    hasReadyChatDocument = true
    handleBecameReady(getTab()?.url)
  }
  wc.addEventListener?.('internal-page-document-changed', handleChatDocumentChanged)
  wc.addEventListener?.('internal-page-ready', handleChatDocumentReady)
  commandCleanups.push(() => {
    wc.removeEventListener?.('internal-page-document-changed', handleChatDocumentChanged)
    wc.removeEventListener?.('internal-page-ready', handleChatDocumentReady)
  })
  const cleanupChatStateObserver = wc.observeState?.((state) => {
    const ready = state.ready === true
    // A reload drops ready to false before going true again; clear the dedupe
    // flag so the next becameReady transition recovers the restored chat.
    if (!ready) {
      readyHandledForCurrentLoad = false
      if (lastObservedReady) {
        hasReadyChatDocument = false
        historyBindingGeneration += 1
        loadedHistorySessions.clear()
        resetDocumentReadyState()
      }
    }
    const becameReady = ready && !lastObservedReady
    lastObservedReady = ready
    if (becameReady) handleBecameReady(state.url)
  }) ?? null
  if (cleanupChatStateObserver) commandCleanups.push(cleanupChatStateObserver)

  // Runtime defaults are derived from the settings store and then exposed
  // through React host callbacks. The external-store subscriber fires before
  // React commits the host re-render, so defer the snapshot refresh one tick;
  // otherwise existing chat pages can receive the old runtime and stay stale
  // until a later command (for example submit) re-reads fresh host deps.
  let lastRuntimeSettingsSignature = settingsPreferencesRuntimeSignature(settingsPreferencesStore.getSnapshot())
  commandCleanups.push(settingsPreferencesStore.subscribe(() => {
    const nextRuntimeSettingsSignature = settingsPreferencesRuntimeSignature(settingsPreferencesStore.getSnapshot())
    if (nextRuntimeSettingsSignature === lastRuntimeSettingsSignature) return
    lastRuntimeSettingsSignature = nextRuntimeSettingsSignature
    scheduleActiveTabSnapshotRefresh()
  }))

  // The queued-messages store owns the queue this page's chips render from
  // (snapshot composer.queuedMessages); resend the snapshot when it changes
  // (enqueue, drain, remove). The one-tick defer coalesces bursts and the
  // snapshot signature drops no-op resends for unrelated conversations.
  commandCleanups.push(browserShellQueuedMessagesStore.subscribe(() => {
    scheduleActiveTabSnapshotRefresh()
  }))
  commandCleanups.push(browserShellPendingSteersStore.subscribe(() => {
    scheduleActiveTabSnapshotRefresh()
  }))

  // Attaching, clearing, or switching the active tab's project/worktree updates
  // the tab-extras store but issues no chat:command, so without this the chat
  // surface keeps rendering the previous `surface.project` — its dropdown label
  // and checked row never move even though the tab is re-grouped onto the new
  // worktree. Resend the snapshot whenever the active tab's project-attachment
  // fields change so the surface picks up the new worktree. Changes to other
  // tabs' extras leave the active-tab signature untouched and are ignored.
  const activeTabProjectAttachmentSignature = (): string => {
    const activeTab = getTab()
    if (!activeTab) return ''
    const extras = browserShellTabExtrasStore.getExtras(activeTab.tabId)
    return [
      extras?.projectPath ?? '',
      extras?.projectLabel ?? '',
      extras?.workspaceKind ?? '',
      extras?.workspaceId ?? '',
      extras?.sourceProjectPath ?? '',
      extras?.worktreeStatus ?? '',
      extras?.worktreeError ?? '',
      extras?.worktreeRetrying ? 'retrying' : '',
    ].join('\u0000')
  }
  let lastActiveTabProjectAttachmentSignature = activeTabProjectAttachmentSignature()
  commandCleanups.push(browserShellTabExtrasStore.subscribe(() => {
    const nextSignature = activeTabProjectAttachmentSignature()
    if (nextSignature === lastActiveTabProjectAttachmentSignature) return
    lastActiveTabProjectAttachmentSignature = nextSignature
    scheduleActiveTabSnapshotRefresh()
  }))

  return () => {
    disposed = true
    unsubscribeSession?.()
    unsubscribeRadiusTurn?.()
    unsubscribeProjectGitLiveStatus?.()
    if (saveTimer) clearTimeout(saveTimer)
    if (activeTabSnapshotRefreshTimer) clearTimeout(activeTabSnapshotRefreshTimer)
    for (const cleanup of commandCleanups) cleanup()
  }
}
