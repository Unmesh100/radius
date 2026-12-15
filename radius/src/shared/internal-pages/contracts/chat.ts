import { channel, defineInternalPage } from '@shared/internal-pages/define'
import type { AppearanceSnapshot } from '@shared/appearance/contracts'
import type {
  BrowserTabAttachmentDescriptor,
  ChatAttachment,
  ChatMessage,
  MentionContextDescriptor,
} from '@inspector/contracts'
import type {
  BrowserShellChatContextPayload,
  BrowserShellChatEndPayload,
  BrowserShellChatQuoteAttachment,
  BrowserShellPermissionMode,
  BrowserShellPermissionReplyPayload,
  BrowserShellRuntimeSelection,
} from '@shared/chat/contracts'
import type {
  ProjectGitRequestKind,
  ProjectGitStatusResponse,
} from '@shared/project-git/contracts'
import type { BrowserShellSkillConfig } from '@shared/skills/contracts'
import type {
  AgentHarnessModelCatalogsByProvider,
  AgentHarnessRuntimeCatalogsByProvider,
} from '@shared/agent-runtime/harness-model-catalog'
import type { BrowserShellAgentAuthStatuses } from '@shared/agent-auth/contracts'
import {
  NEWTAB_AUTH_COMPLETED_CHANNEL,
  NEWTAB_GLOBAL_SNAPSHOT_CHANNEL,
  NEWTAB_TAB_SNAPSHOT_CHANNEL,
  NEWTAB_START_CHAT_RESULT_CHANNEL,
  type NewtabStartChatResult,
  type NewtabArchivedProject,
  type NewtabRecentProject,
  type NewtabStartChatPayload,
} from '../newtab-commands'
import type {
  BrowserShellWorkspaceKind,
  BrowserShellWorktreeStatus,
} from '@shared/worktrees/contracts'
import type { ChatLinkNavigationTarget } from '@shared/chat/link-navigation'
import type { PiCodexIntelligenceLevel } from '@shared/pi/codex-runtime-settings'
import type { BrowserFocusIntent } from '@shared/tabs/browser-focus-intent'
import type { ChatPageContextSeed } from '@shared/chat/chat-page-context'

export interface NewtabProjectGitRequestMetadata {
  requestId?: number
  requestKind?: ProjectGitRequestKind
}

export const NEWTAB_ATTACHED_PROJECT_PLACEHOLDER_PATH = '__attached__'

export interface NewtabGlobalSnapshot {
  skills: BrowserShellSkillConfig[]
  recentProjects: NewtabRecentProject[]
  archivedProjects: NewtabArchivedProject[]
  /**
   * Host-resolved seed for new-chat runtime selections: the user's last-used
   * provider/model when still valid, otherwise the enabled catalog default.
   */
  defaultRuntimeSelection: BrowserShellRuntimeSelection
  /** Raw shared `[chat] permissions` setting, before provider capability clamps. */
  permissions?: string
  /**
   * Advanced → Chat "Follow-up behavior": whether plain Enter queues or
   * steers during a running turn (⌘Enter does the opposite). Absent → steer.
   */
  enterDuringTurn?: 'queue' | 'steer'
  piRuntimeModelOverrides?: Record<string, unknown>
  agentHarnessRuntimeCatalogs?: AgentHarnessRuntimeCatalogsByProvider
  agentHarnessModelCatalogs?: AgentHarnessModelCatalogsByProvider
  /**
   * Host-fetched agent auth statuses so the page can grey out providers the
   * user has not connected. Absent until the host's first fetch resolves;
   * the page treats absence as optimistically connected.
   */
  agentAuthStatuses?: BrowserShellAgentAuthStatuses
}

export interface NewtabTabSnapshot {
  browserTabId: number | null
  chatPageContext?: ChatPageContextSeed
  automationGroupId?: string | null
  projectAttachment: {
    projectPath: string | null
    projectLabel: string | null
    workspaceKind?: BrowserShellWorkspaceKind | null
    workspaceId?: string | null
    sourceProjectPath?: string | null
    worktreeStatus?: BrowserShellWorktreeStatus | null
    worktreeError?: string | null
    worktreeRetrying?: boolean
  }
}

export interface ChatPageRouteSnapshot {
  chatId: string | null
  exists: boolean
  label?: string
}

export interface ChatPagePresentationSnapshot {
  surfaceId: string
  surfaceKind: 'chat-page'
  browserTabId: number
  browserViewId?: string
}

export interface ChatPageConversationSnapshot {
  id: string
  scopeId: string
  browserTabId: number
  label: string
  createdAt: number
  lastUsedAt: number
  lastMessageAt?: number
  projectId?: string
  workspace?: {
    kind: 'project' | 'scratch'
    cwdPath?: string
    projectId?: string
    scratchId?: string
  }
}

export interface ChatPageSessionSnapshot {
  isStreaming: boolean
  faviconStatus?: 'streaming' | 'done' | null
  errorMessage?: string | null
  lastTurnEnd?: BrowserShellChatEndPayload | null
  messageCount?: number
  messages?: ChatMessage[]
  /** Identifies the complete message list after this delivery. */
  messageRevision?: string
  /** Wire only. Keep the first `start` messages from this base and replace the remainder. */
  messagePatch?: { baseRevision: string; start: number; messages: ChatMessage[] }
  /**
   * The active turn id, if any. The surface owns its own reducer and subscribes
   * to this turn's raw event stream directly; the host only needs to surface
   * the id so a freshly-mounted surface can attach without polling.
   */
  activeTurnId?: string | null
  /**
   * Transcript turn index for `activeTurnId`, or the pending submitted turn
   * before main has allocated a concrete turn id. The internal chat surface
   * reduces raw events locally, so it needs this replacement boundary
   * immediately when a resubmit restarts from an earlier user message.
   */
  activeTurnIndex?: number | null
}

export interface ChatPageSeedSnapshot {
  prompt: string
  mentionContexts?: MentionContextDescriptor[]
  htmlContent?: string
  imageAttachments?: ChatAttachment[]
}

/**
 * A host-queued composer message, projected for chip rendering and
 * edit-restore. `text` is the chip display text; `inputText`/`html` restore
 * the composer on edit. `imageAttachments` contains only the restorable
 * metadata needed to rebuild surface-local attachment cards; the full send
 * payload stays host-side, and `queue-steer` uses that original prepared
 * payload instead of reserializing it through this projection. `runtime` is
 * present only when the message was queued with an explicit per-message model
 * pick — edit restores it to the model picker and steer re-stamps it, so the
 * pick survives leaving the queue.
 */
export interface ChatPageQueuedMessageSnapshot {
  id: string
  text: string
  steerBlockedReason?: string
  steerError?: string
  inputText: string
  html: string
  imageAttachments: ChatAttachment[]
  quoteAttachments: BrowserShellChatQuoteAttachment[]
  /** Preserve seeded page context when moving a queued message back to its composer. */
  mentionContexts?: MentionContextDescriptor[]
  runtime?: BrowserShellRuntimeSelection
}

export interface ChatPageComposerSnapshot {
  draft: string
  pendingSeed?: ChatPageSeedSnapshot
  /**
   * Host-owned queued messages for this conversation. Present (possibly
   * empty) whenever the host owns queueing — the page renders chips from
   * this list and posts queue/queue-steer/queue-remove/queue-clear commands instead of
   * keeping a local queue. Absent on older hosts, which tells the page to
   * fall back to its legacy page-local queue.
   */
  queuedMessages?: ChatPageQueuedMessageSnapshot[]
}

export interface ChatPageProjectSnapshot {
  projectPath: string | null
  projectLabel: string | null
  workspaceKind?: BrowserShellWorkspaceKind | null
  workspaceId?: string | null
  sourceProjectPath?: string | null
  worktreeStatus?: BrowserShellWorktreeStatus | null
  worktreeError?: string | null
  worktreeRetrying?: boolean
}

export interface ChatPageGitSnapshot {
  projectPath: string | null
  currentBranch: string | null
  defaultBranch: string | null
  dirtyFileCount: number
  branches: ProjectGitStatusResponse['branches']
  status: 'idle' | 'loading' | 'ready' | 'error'
  error?: string | null
  updatedAt?: number
}

export interface ChatPageSurfaceSnapshot {
  project: ChatPageProjectSnapshot
  git: ChatPageGitSnapshot
}

export interface ChatPageReviewDiffFile {
  path: string
  projectPath?: string | null
  additions: number
  deletions: number
  displayDiffContent?: string | null
  diffContent?: string | null
  firstChangedLine?: number | null
}

export interface ChatPageVisibilityStatePayload {
  browserTabId: number
  inSplitPane?: boolean
  active: boolean
  pageVisible: boolean
  viewportVisible?: boolean
  boundToViewport?: boolean
  lifecycleVisibility?: string
  loading?: boolean
  source: 'tab-runtime'
}

export interface ChatPageSnapshot {
  route: ChatPageRouteSnapshot
  presentation?: ChatPagePresentationSnapshot
  conversation?: ChatPageConversationSnapshot
  context?: BrowserShellChatContextPayload
  runtime?: BrowserShellRuntimeSelection
  session?: ChatPageSessionSnapshot
  composer?: ChatPageComposerSnapshot
  surface?: ChatPageSurfaceSnapshot
}

export interface ChatPageCommandResult {
  clientMessageId: string
  ok: boolean
  error?: string
  /** A failed steer is retained by the host queue, not accepted into the turn. */
  queued?: boolean
}

export interface ChatPageReadyCapabilities {
  /** Advertise local event reduction to older hosts before requesting message patches. */
  surfaceOwnedTurnHydration?: number
  /** Can reconstruct updates against the previous full transcript. */
  messageReferences?: boolean
  /** The mounted editor has installed the hidden reset/commit handlers. */
  warmNewtabReset?: number
}

export const CHAT_PAGE_SURFACE_OWNED_TURN_HYDRATION_VERSION = 1

export type ChatPageCommand =
  | {
      type: 'ready'
      chatId: string | null
      presentationGeneration?: string | null
      capabilities?: ChatPageReadyCapabilities
      /** The page missed the referenced transcript and needs a complete replay. */
      requireMessages?: boolean
    }
  | {
      type: 'send'
      chatId: string
      clientMessageId?: string
      /** Card replies and recovery preserve the composer draft and request a delivery acknowledgement. */
      preserveDraft?: boolean
      codexContextRecovery?: 'image-limit'
      runtime?: Partial<BrowserShellRuntimeSelection>
      text: string
      htmlContent?: string
      mentionContexts?: MentionContextDescriptor[]
      imageAttachments?: ChatAttachment[]
      quoteAttachments?: BrowserShellChatQuoteAttachment[]
      tabAttachments?: BrowserTabAttachmentDescriptor[]
      resubmit?: {
        messageIndex: number
      }
    }
  | {
      type: 'steer'
      chatId: string
      clientMessageId?: string
      /** Card replies preserve the independent composer draft and request a delivery acknowledgement. */
      preserveDraft?: boolean
      /** Reject delivery if the originating question turn has ended or changed. */
      expectedTurnId?: string
      runtime?: Partial<BrowserShellRuntimeSelection>
      text: string
      htmlContent?: string
      mentionContexts?: MentionContextDescriptor[]
      imageAttachments?: ChatAttachment[]
      quoteAttachments?: BrowserShellChatQuoteAttachment[]
      tabAttachments?: BrowserTabAttachmentDescriptor[]
    }
  | {
      type: 'queue'
      chatId: string
      clientMessageId?: string
      runtime?: Partial<BrowserShellRuntimeSelection>
      /** Final send text (attachment notes already combined in). */
      text: string
      /** Raw composer text, echoed back in the snapshot for edit-restore. */
      inputText?: string
      htmlContent?: string
      mentionContexts?: MentionContextDescriptor[]
      imageAttachments?: ChatAttachment[]
      quoteAttachments?: BrowserShellChatQuoteAttachment[]
      tabAttachments?: BrowserTabAttachmentDescriptor[]
    }
  | { type: 'queue-steer'; chatId: string; queuedMessageId: string }
  | { type: 'queue-remove'; chatId: string; queuedMessageId: string }
  | { type: 'queue-clear'; chatId: string }
  | { type: 'cancel'; chatId: string }
  | { type: 'continue'; chatId: string }
  | { type: 'preview-tab'; tabId: number | null }
  | { type: 'open-link'; target: ChatLinkNavigationTarget }
  | {
      type: 'focus-chat-action'
      browserTabId: number
      actionKind: 'question' | 'plan'
      actionId: string
    }
  // `userPick` marks a model, effort or speed the user chose in the composer.
  // Only those are remembered as the seed for the next new chat.
  | { type: 'select-start-runtime'; runtime: BrowserShellRuntimeSelection; userPick?: boolean }
  | { type: 'select-runtime'; chatId: string; runtime: Partial<BrowserShellRuntimeSelection>; userPick?: boolean }
  | { type: 'update-runtime'; chatId: string; runtime: Partial<BrowserShellRuntimeSelection> }
  | { type: 'set-default-chat-model'; model: string }
  | { type: 'set-default-chat-effort'; effort: PiCodexIntelligenceLevel }
  | { type: 'set-default-chat-permissions'; permissionMode: BrowserShellPermissionMode }
  | { type: 'generate-title'; chatId: string; userMessage: string }
  | { type: 'set-draft'; chatId: string; value: string }
  | {
      type: 'open-review-diff'
      chatId: string
      projectPath: string | null
      projectLabel?: string | null
      turnId?: string | null
      turnIndex?: number | null
      initialFilePath?: string | null
      files: ChatPageReviewDiffFile[]
    }
  | { type: 'permission-reply'; payload: BrowserShellPermissionReplyPayload }
  | { type: 'open-settings'; section?: 'chat' | string }

export interface TerminalTogglePayload {
  focusIfOpen?: boolean
}

export const CHAT_PAGE = defineInternalPage({
  scheme: 'radius',
  pattern: '/chat',
  outputDir: 'chat',
  pageMessages: {
    'chat:command': channel<ChatPageCommand>(),
    'chat:open-url': channel<{ url: string; fullscreen?: boolean }>(),
    'chat:open-url-in-split': channel<{ url: string }>(),
    'chat:open-side-chat': channel<{ chatId: string }>(),
    'chat:terminal-focus-changed': channel<{ focused: boolean }>(),
    'chat:attach-project': channel<{ requestId: string }>(),
    'chat:remove-project': channel<Record<string, never>>(),
    'chat:worktree-failure-action': channel<{ action: 'retry' | 'close-group' | 'show-error'; workspaceId: string }>(),
    'chat:archive-recent-project': channel<{ path: string }>(),
    'chat:restore-archived-project': channel<{ path: string }>(),
    'chat:delete-archived-project': channel<{ path: string }>(),
    'chat:select-recent-project': channel<{
      path: string
      label: string
      kind?: BrowserShellWorkspaceKind
      workspaceId?: string
      sourceProjectPath?: string
    }>(),
    'newtab:ready': channel<{ url: string | null }>(),
    'newtab:clipboard-read-request': channel<{ requestId: string }>(),
    'newtab:open-url': channel<{ url: string; fullscreen?: boolean }>(),
    'newtab:open-url-in-tab': channel<{ url: string }>(),
    'newtab:open-url-in-split': channel<{ url: string }>(),
    'terminal:ready': channel<Record<string, never>>(),
    'terminal:focus-changed': channel<{ focused: boolean }>(),
    'terminal:command-running-changed': channel<{ running: boolean }>(),
    'terminal:display-changed': channel<{
      title: string | null
      cliAppId: string | null
      cwd?: string | null
      sessionProjectPath?: string | null
    }>(),
    'terminal:close-browser-tab': channel<Record<string, never>>(),
    'newtab:start-chat': channel<NewtabStartChatPayload>(),
    'newtab:attach-files': channel<Record<string, never>>(),
    'newtab:attach-project': channel<{ requestId: string }>(),
    'newtab:remove-project': channel<Record<string, never>>(),
    'newtab:worktree-failure-action': channel<{ action: 'retry' | 'close-group' | 'show-error'; workspaceId: string }>(),
    'newtab:archive-recent-project': channel<{ path: string }>(),
    'newtab:restore-archived-project': channel<{ path: string }>(),
    'newtab:delete-archived-project': channel<{ path: string }>(),
    'newtab:default-browser-status-request': channel<Record<string, never>>(),
    'newtab:set-default-browser': channel<{ requestId: string }>(),
    'newtab:set-default-chat-effort': channel<{ effort: PiCodexIntelligenceLevel }>(),
    'newtab:set-default-chat-permissions': channel<{ permissionMode: BrowserShellPermissionMode }>(),
    'chat:project-branches-refresh': channel<{ projectPath: string | null } & NewtabProjectGitRequestMetadata>(),
    'chat:project-branch-checkout': channel<{ projectPath: string | null; branchName: string } & NewtabProjectGitRequestMetadata>(),
    'chat:project-branch-create-checkout': channel<{ projectPath: string | null; branchName: string } & NewtabProjectGitRequestMetadata>(),
    'chat:project-branch-commit-checkout': channel<{ projectPath: string | null; branchName: string; message: string; includeUnstaged?: boolean } & NewtabProjectGitRequestMetadata>(),
    'newtab:project-branches-refresh': channel<{ projectPath: string | null } & NewtabProjectGitRequestMetadata>(),
    'newtab:project-branch-checkout': channel<{ projectPath: string | null; branchName: string } & NewtabProjectGitRequestMetadata>(),
    'newtab:project-branch-create-checkout': channel<{ projectPath: string | null; branchName: string } & NewtabProjectGitRequestMetadata>(),
    'newtab:project-branch-commit-checkout': channel<{ projectPath: string | null; branchName: string; message: string; includeUnstaged?: boolean } & NewtabProjectGitRequestMetadata>(),
    'newtab:select-recent-project': channel<{
      path: string
      label: string
      kind?: BrowserShellWorkspaceKind
      workspaceId?: string
      sourceProjectPath?: string
    }>(),
    // Warm newtab adoption handshake: the page confirms it reset its
    // composer/conversation state for the given adopt attempt and is safe
    // to present (see @shared/tabs/warm-newtab-surface).
    'newtab:adopt-ack': channel<{ adoptId: string }>(),
  },
  hostMessages: {
    'chat:snapshot': channel<ChatPageSnapshot>(),
    'chat:command-result': channel<ChatPageCommandResult>(),
    'chat:visibility-state': channel<ChatPageVisibilityStatePayload>(),
    'theme:changed': channel<AppearanceSnapshot>(),
    'profiles:updated': channel<{
      profileId: string
      colorId: string
      colorHex: string
      offTheRecord?: boolean
    }>(),
    'file-attachment:updated': channel<{
      fileNames: string[]
      imageAttachments?: ChatAttachment[]
    }>(),
    'project-branches:updated': channel<ProjectGitStatusResponse>(),
    [NEWTAB_GLOBAL_SNAPSHOT_CHANNEL]: channel<NewtabGlobalSnapshot>(),
    [NEWTAB_TAB_SNAPSHOT_CHANNEL]: channel<NewtabTabSnapshot>(),
    [NEWTAB_AUTH_COMPLETED_CHANNEL]: channel<{ authenticated: true }>(),
    [NEWTAB_START_CHAT_RESULT_CHANNEL]: channel<NewtabStartChatResult>(),
    'newtab:default-browser-status': channel<{
      isDefault: boolean
      canPrompt: boolean
    }>(),
    'chat:toggle-terminal': channel<TerminalTogglePayload>(),
    'newtab:focus-input': channel<{ restore?: boolean }>(),
    'newtab:omnibar-focus-changed': channel<{
      promptId: string
      active: boolean
    }>(),
    'newtab:focus-intent': channel<BrowserFocusIntent>(),
    'newtab:toggle-terminal': channel<TerminalTogglePayload>(),
    'terminal:focus': channel<Record<string, never>>(),
    'terminal:new-tab': channel<Record<string, never>>(),
    'terminal:close-tab': channel<Record<string, never>>(),
    'terminal:interrupt-command': channel<Record<string, never>>(),
    'newtab:clipboard-read-response': channel<{
      requestId: string
      text: string
      error?: string
    }>(),
    // Warm newtab adoption handshake (see @shared/tabs/warm-newtab-surface):
    // 'newtab:adopt' asks the hidden warm surface to reset synchronously and
    // ack; 'newtab:adopt-commit' lands after the tab is active so the page
    // re-announces chat:command {type:'ready'} and takes editor focus.
    'newtab:adopt': channel<{ adoptId: string }>(),
    'newtab:adopt-commit': channel<{ adoptId: string; browserTabId: number }>(),
  },
})

export type ChatPage = typeof CHAT_PAGE
