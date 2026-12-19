import type {
  NativeAutocompletePopupEvent,
  NativeAutocompletePopupOptions,
} from '@shared/contracts/native-autocomplete'
import type { BrowserShellWorkspaceKind } from '@shared/worktrees/contracts'
import type { LiveBrowserTabIdsResponse } from '@shared/tabs/live-browser-tab-ids'
import type { NewtabPresentationSeed } from '@shared/internal-pages/newtab-presentation-seed'
import type { PiCodexIntelligenceLevel } from '@shared/pi/codex-runtime-settings'
import type { DialogPlaygroundRequest, DialogPlaygroundResult } from '@shared/dialogs/playground'
import type { ChatVisualizationApi } from '@shared/chat/visualization-contracts'
import type { ChatInspectorApi } from '@shared/chat/inspector'

declare module '*?worker&url' {
  const workerUrl: string
  export default workerUrl
}

declare module '*.ts?worker&url' {
  const workerUrl: string
  export default workerUrl
}

declare module '*?inline' {
  const dataUri: string
  export default dataUri
}

declare module '*.png?inline' {
  const dataUri: string
  export default dataUri
}

declare module '../../../../packages/brand/src/assets/logos/logomark.png?inline' {
  const dataUri: string
  export default dataUri
}

declare module '*.svg' {
  const assetUrl: string
  export default assetUrl
}

declare module '*.css' {}

declare module '@playwright/test' {
  export const chromium: unknown
}

import type {
  BeginTearOutPreviewLiftRequest,
  BeginTearOutPreviewRequest,
  BeginTearOutPreviewResponse,
  CancelTearOutPreviewRequest,
  CommitTearOutPreviewRequest,
  GetTearOutSplitIntentRequest,
  PendingTearOutAdoption,
  ReturnTearOutToDockedReplicaRequest,
  TargetTearOutAdoptedRequest,
  TearOutHapticPattern,
  TearOutSourceHoverStateEvent,
  TearOutTargetBarLayoutRequest,
  TearOutTargetCommitEvent,
  TearOutTargetHoverEnterEvent,
  TearOutTargetHoverLeaveEvent,
  TearOutTargetHoverUpdateEvent,
  UpdateTearOutPreviewRequest,
} from '@shared/tabs/tab-tearout'
import type {
  BrowserShellOpenPagePopupWindowRequest,
  BrowserShellOpenPagePopupWindowResponse,
} from '@shared/tabs/page-popup'
import type {
  DeepPartial,
  TabTearOutDebugConfig,
  TabTearOutDebugExportFormat,
} from '@shared/tabs/tab-tearout-debug'
import type { ParsedTabTearOutProbeRun } from '@shared/tabs/tab-tearout-probe-parser'
import type {
  TabSwitcherEndRequest,
  TabSwitcherInputEvent,
  TabSwitcherSetIndexRequest,
  TabSwitcherStartRequest,
  TabSwitcherUpdateRequest,
} from '@shared/tabs/tab-switcher'
import type {
  NativeActiveTabCloseCommittedPayload,
  NativeActiveTabCloseFastRequest,
  NativeActiveTabCloseFastResult,
} from '@shared/tabs/native-active-close'
import type {
  BrowserKeybindingsSnapshot,
  BrowserShortcutConflictPolicy,
  BrowserShortcutId,
  BrowserShortcutTriggerEvent,
  BrowserTabShortcutFocusState,
} from '@shared/shortcuts/contracts'
import type {
  FindInPageHideRequest,
  FindInPageNativeEvent,
  FindInPageShowRequest,
  FindInPageUpdateRequest,
} from '@shared/find-in-page/contracts'
import type {
  PermissionPopoverDecision,
  PermissionPopoverRequest,
} from '@shared/permissions/contracts'
import type {
  BrowserShellAuthDialogRequest,
  BrowserShellAuthDialogResponse,
} from '@shared/auth/contracts'
import type {
  BrowserShellJavaScriptDialogBoundsUpdate,
  BrowserShellJavaScriptDialogFocusOwnerRequest,
  BrowserShellJavaScriptDialogRequest,
  BrowserShellJavaScriptDialogResponse,
} from '@shared/dialogs/contracts'
import type {
  BrowserShellChooserDialogRequest,
  BrowserShellChooserDialogResponse,
} from '@shared/choosers/contracts'
import type {
  BrowserShellFileDialogRequest,
  BrowserShellFileDialogResponse,
} from '@shared/files/contracts'
import type {
  NavigationHistoryMenuShowRequest,
  NavigationHistoryMenuShowResponse,
  ExternalProtocolDialogRequest,
  ExternalProtocolDialogResponse,
  ProtocolHandlerPickerDialogRequest,
  ProtocolHandlerPickerDialogResponse,
  RepostFormDialogRequest,
  RepostFormDialogResponse,
} from '@shared/navigation/contracts'
import type {
  BrowserShellSecurityInterstitialRequest,
  BrowserShellSecurityInterstitialResponse,
} from '@shared/security/contracts'
import type {
  TranslationShowOfferRequest,
  TranslationShowOfferResponse,
  TranslationSelectionResult,
} from '@shared/translation/contracts'
import type {
  BookmarkAddressDialogShowRequest,
  BookmarkAddressDialogShowResponse,
  BookmarkBarContextMenuShowRequest,
  BookmarkBarContextMenuShowResponse,
  BookmarkContextMenuShowRequest,
  BookmarkContextMenuShowResponse,
  BookmarkFolderMenuShowRequest,
  BookmarkFolderMenuShowResponse,
  BookmarkNewFolderDialogShowResponse,
  BookmarkOverflowMenuShowRequest,
  BookmarkOverflowMenuShowResponse,
  BookmarkPopoverHideRequest,
  BookmarkPopoverShowRequest,
  BookmarkPopoverShowResponse,
} from '@shared/bookmarks/contracts'
import type {
  SiteMenuShowCertificateRequest,
  SiteMenuShowCertificateResponse,
  SiteMenuShowRequest,
  SiteMenuShowResponse,
} from '@shared/site-menu/contracts'
import type {
  TabSearchHoverPreviewEvent,
  TabSearchPopoverHideRequest,
  TabSearchPopoverShowRequest,
  TabSearchPopoverShowResponse,
} from '@shared/tab-search/contracts'
import type {
  SplitWithTabMenuHideRequest,
  SplitWithTabMenuShowRequest,
  SplitWithTabMenuShowResponse,
} from '@shared/split-with-tab/contracts'
import type {
  SidebarOverlayIntentEvent,
  SidebarOverlayShowRequest,
} from '@shared/sidebar-overlay/contracts'
import type {
  NativeBrowserShellCommandResult,
  NativeBrowserShellIntent,
  NativeBrowserShellState,
  NativeBrowserShellViewportDiagnostics,
  NativeBrowserShellViewportsReady,
} from '@shared/native-shell/contracts'
import type {
  OmnibarOverlayHideRequest,
  OmnibarOverlayInputEvent,
  NativeOmnibarDiagnostics,
  OmnibarOverlayShowRequest,
  OmnibarOverlayShowResponse,
  OmnibarOverlayUpdateRequest,
} from '@shared/omnibar-overlay/contracts'
import type { WindowDragBeginRequest } from '@shared/window/contracts'
import type {
  TabHoverCardButtonEvent,
  TabHoverCardHideRequest,
  TabHoverCardHoverEvent,
  TabHoverCardShowRequest,
  TabHoverCardUpdateRequest,
} from '@shared/tab-hover-card/contracts'
import type {
  NativeTooltipHideRequest,
  NativeTooltipShowRequest,
} from '@shared/tooltip/contracts'
import type {
  PasswordSavePromptDecision,
  PasswordSavePromptHideRequest,
  PasswordSavePromptShowRequest,
} from '@shared/password-save-prompt/contracts'
import type {
  BrowserHarnessCursorAck,
  BrowserHarnessCursorHideEvent,
  BrowserHarnessCursorMoveEvent,
  BrowserHarnessCursorNativeHideRequest,
  BrowserHarnessCursorNativeMoveRequest,
} from '@shared/browser-harness/cursor-contracts'
import type {
  BrowserHarnessPreviewEnd,
  BrowserHarnessPreviewFrame,
  BrowserHarnessPreviewVisibility,
} from '@shared/browser-harness/preview-contracts'
import type { BrowserHarnessSyntheticInputEvent } from '@shared/browser-harness/synthetic-input-contracts'
import type {
  AgentHarnessCreateSessionRequest,
  AgentHarnessCreateSessionResponse,
  AgentHarnessReleaseSessionRequest,
  AgentHarnessReleaseSessionResponse,
} from '@shared/browser-harness/agent-harness-contracts'
import type { BrowserShellProfilesApi } from '@shared/profiles/contracts'
import type { SettingsWindowShowOptions } from '@shared/settings/contracts'
import type { OpenUrlInTabRequest } from '@shared/tabs/open-url-in-tab'
import type {
  BrowserShellListWorkspaceFilesRequest,
  BrowserShellListWorkspaceFilesResponse,
  BrowserShellReadTextFileRequest,
  BrowserShellReadTextFileResponse,
  BrowserShellWriteTextFileRequest,
  BrowserShellWriteTextFileResponse,
} from '@shared/files/contracts'
import type {
  DownloadActionResponse,
  DownloadTestActionLogEntry,
  DownloadsEventPayload,
  DownloadsBrowserSurface,
  DownloadsClearResponse,
  DownloadsListResponse,
  DownloadsShowNativePopoverResponse,
  DownloadsShowWarningRequest,
  DownloadsShowWarningResponse,
} from '@shared/downloads/contracts'
import type { DownloadRecord } from '@shared/downloads/types'
import type {
  BrowserShellChatAuthFallbackPayload,
  BrowserShellChatConversationTitleUpdatedPayload,
  BrowserShellChatEndPayload,
  BrowserShellPermissionMode,
  BrowserShellPermissionReplyPayload,
  BrowserShellPermissionReplyResponse,
  BrowserShellPlanReplyPayload,
  BrowserShellQuestionResolvePayload,
  BrowserShellPlanReplyResponse,
  BrowserShellSaveTextFileRequest,
  BrowserShellSaveTextFileResponse,
  BrowserShellPickProjectDirectoryResponse,
  BrowserShellPickFilesResponse,
  BrowserShellChatConversationCancelRequest,
  BrowserShellChatTurnCancelRequest,
  BrowserShellChatTurnContinueRequest,
  BrowserShellChatTurnContinueResponse,
  BrowserShellChatTurnEventsPayload,
  BrowserShellChatTurnHydrateRequest,
  BrowserShellChatTurnHydrateResponse,
  BrowserShellChatResumeAdviceRequest,
  BrowserShellChatResumeAdviceResponse,
  BrowserShellChatSubagentsGetRequest,
  SubagentsResponse,
  SendSubagentMessage,
  BrowserShellChatBackgroundTasksGetRequest,
  BrowserShellChatBackgroundTasksGetResponse,
  BrowserShellChatBackgroundTasksSnapshot,
  BrowserShellChatBackgroundTaskStopRequest,
  BrowserShellChatBackgroundTaskStopResponse,
  BrowserShellChatResumeWarningDismissRequest,
  BrowserShellChatResumeWarningDismissResponse,
  BrowserShellChatBlobGetRequest,
  BrowserShellChatBlobGetResponse,
  BrowserShellChatTurnResumeRequest,
  BrowserShellChatTurnResumeResponse,
  BrowserShellChatTurnSubscribeRequest,
  BrowserShellChatTurnSubscribeResponse,
  BrowserShellChatTurnControlAttachRequest,
  BrowserShellChatTurnControlAttachResponse,
  BrowserShellChatTurnControlDetachRequest,
  BrowserShellChatTurnActiveForConversationRequest,
  BrowserShellChatTurnActiveForConversationResponse,
  BrowserShellChatTurnStartRequest,
  BrowserShellChatTurnStartResponse,
  BrowserShellChatTurnSteerRequest,
  BrowserShellChatTurnSteerResponse,
} from '@shared/chat/contracts'
import type {
  BrowserShellPersistedChatSession,
  BrowserShellChatConversationIndexEntry,
  ChatConversationLookupRequest,
  ChatConversationOpenFromHistoryRequest,
  ChatConversationsUpsertRequest,
  ChatConversationsUpsertResponse,
  ChatHistoryLoadRequest,
  ChatHistorySaveRequest,
} from '@shared/chat/history-contracts'
import type {
  GenerateChatTitleRequest,
  GenerateChatTitleResponse,
} from '@shared/chat/title-contracts'
import type {
  GenerateTabGroupMetadataRequest,
  GenerateTabGroupMetadataResponse,
} from '@shared/tabs/group-metadata-contracts'
import type {
  BrowserShellSkillsGetResponse,
  BrowserShellSkillsLoadResponse,
} from '@shared/skills/contracts'
import type {
  BrowserShellAgentAuthStatuses,
  BrowserShellAgentHarnessConnectRequest,
  BrowserShellAgentHarnessConnectResponse,
} from '@shared/agent-auth/contracts'
import type {
  BrowserShellWorkOSAuthActionResult,
  BrowserShellWorkOSAuthPasswordRequest,
  BrowserShellWorkOSAuthPasswordResult,
  BrowserShellWorkOSAuthSession,
  BrowserShellWorkOSAuthSignInRequest,
  BrowserShellWorkOSAuthVerifyEmailRequest,
} from '@shared/workos-auth/contracts'
import type { AuthLegalDocument } from '@shared/workos-auth/legal-documents'
import type {
  ProjectGitBranchDiffEnumerateRequest,
  ProjectGitBranchDiffEnumerateResponse,
  ProjectGitBranchDiffCancelRequest,
  ProjectGitBranchDiffCancelResponse,
  ProjectGitBranchDiffPathSummaryRequest,
  ProjectGitBranchDiffPathSummaryResponse,
  ProjectGitBranchDiffFileRequest,
  ProjectGitBranchDiffFileResponse,
  ProjectGitBranchDiffFilesRequest,
  ProjectGitBranchDiffFilesResponse,
  ProjectGitTurnDiffEnumerateRequest,
  ProjectGitTurnDiffEnumerateResponse,
  ProjectGitTurnDiffFilesRequest,
  ProjectGitTurnDiffFilesResponse,
  ProjectGitBranchDiffRequest,
  ProjectGitBranchDiffResponse,
  ProjectGitChangedEvent,
  ProjectGitCheckoutBranchRequest,
  ProjectGitCommitAndCheckoutBranchRequest,
  ProjectGitOpenFileRequest,
  ProjectGitOpenFileResponse,
  ProjectGitStatusRequest,
  ProjectGitStatusResponse,
  ProjectGitUnwatchChangesRequest,
  ProjectGitUnwatchChangesResponse,
  ProjectGitWatchChangesRequest,
  ProjectGitWatchChangesResponse,
} from '@shared/project-git/contracts'
import type { BrowserShellProjectSettingsApi } from '@shared/project-settings/contracts'
import type {
  BrowserShellTerminalApi,
} from '@shared/terminal/contracts'
import type {
  BrowserShellCreateWorktreeRequest,
  BrowserShellWorktreeFailureDialogRequest,
  BrowserShellWorktreeFailureDialogAction,
  BrowserShellCreateWorktreeResponse,
  BrowserShellCreateWorktreeWithDialogRequest,
  BrowserShellCreateWorktreeWithDialogResponse,
  BrowserShellDeleteWorktreeRequest,
  BrowserShellDeleteWorktreeResponse,
  BrowserShellDeleteWorktreeWithConfirmationRequest,
  BrowserShellDeleteWorktreeWithConfirmationResponse,
  BrowserShellListWorktreesResponse,
  BrowserShellRenameWorktreeRequest,
  BrowserShellRenameWorktreeResponse,
  BrowserShellWorktreeSetupRequest,
  BrowserShellWorktreeSetupResponse,
  BrowserShellWorktreeDeletionAcceptedPayload,
  BrowserShellWorktreeCreationPreparedPayload,
  BrowserShellWorktreeDeletionFinishedPayload,
  WorktreeCloseTabsRequest,
} from '@shared/worktrees/contracts'
import type {
  BrowserShellDeleteArchivedWorkspaceRequest,
  BrowserShellForgetRecentWorkspaceRequest,
  BrowserShellRecentWorkspacesResponse,
  BrowserShellRecordRecentWorkspaceRequest,
  BrowserShellRemoveRecentWorkspaceRequest,
  BrowserShellRestoreArchivedWorkspaceRequest,
} from '@shared/workspaces/recent-workspaces'
import type {
  PwaConfirmInstallRequest,
  PwaConfirmInstallResponse,
  PwaConfirmOpenAppWindowRequest,
  PwaConfirmOpenAppWindowResponse,
  PwaOpenAppWindowRequest,
  PwaOpenAppWindowResponse,
  PwaWindowContext,
} from '@shared/pwa/contracts'
import type {
  DevToolsWindowRequest,
  DevToolsWindowResponse,
} from '@shared/devtools/contracts'
import type {
  BrowserShellExtensionExecuteActionRequest,
  BrowserShellExtensionExecuteCommandRequest,
  BrowserShellExtensionLoadRequest,
  BrowserShellExtensionRemoveRequest,
  BrowserShellExtensionSetIncognitoAccessRequest,
  BrowserShellExtensionTabScopedRequest,
} from '@shared/browser-extensions/contracts'
import type {
  BrowserShellExtensionActionsChangedEvent,
  BrowserShellExtensionActionContextMenuShowRequest,
  BrowserShellExtensionActionContextMenuShowResponse,
  BrowserShellExtensionActionExecuteRequest,
  BrowserShellExtensionActionExecuteResponse,
  BrowserShellExtensionActionHidePopupRequest,
  BrowserShellExtensionActionInspectPopupRequest,
  BrowserShellExtensionActionInspectPopupResponse,
  BrowserShellExtensionActionListRequest,
  BrowserShellExtensionActionListResponse,
  BrowserShellExtensionActionMenuShowRequest,
  BrowserShellExtensionActionMenuShowResponse,
  BrowserShellExtensionActionPopupClosedEvent,
  BrowserShellExtensionActionSetPinnedRequest,
  BrowserShellExtensionActionSetPinnedResponse,
  BrowserShellExtensionActionShowPopupRequest,
  BrowserShellExtensionActionShowPopupResponse,
} from '@shared/browser-extensions/action-contracts'
import type {
  BrowserShellExtensionBrowserDisplayNameResponse,
  BrowserShellExtensionInstallConfirmRequest,
  BrowserShellExtensionInstallConfirmResponse,
} from '@shared/browser-extensions/install-contracts'
import type {
  BrowserShellClosePrivateWindowsResponse,
  BrowserShellOpenPrivateWindowRequest,
  BrowserShellOpenPrivateWindowResponse,
} from '@shared/private-browsing/contracts'
import type {
  BrowserShellContentBlockingSetSiteEnabledRequest,
  BrowserShellContentBlockingSiteRequest,
  BrowserShellContentBlockingSiteState,
} from '@shared/content-blocking/contracts'
import type {
  NativeBrowserCredentialChooseRequest,
  NativeBrowserCredentialChooseResponse,
  NativeBrowserCredentialFillRequest,
  NativeBrowserCredentialFillResponse,
  NativeBrowserCredentialSuggestionsRequest,
  NativeBrowserCredentialSuggestionsResponse,
  NativeBrowserGroupTabsRequest,
  NativeBrowserMoveGroupRequest,
  NativeBrowserOpenSavedGroupRequest,
  NativeBrowserSavedGroupRequest,
  NativeBrowserSessionWindowRequest,
  NativeBrowserSetSessionWindowRequest,
  NativeBrowserTabBooleanMutation,
  NativeBrowserTabMoveRequest,
  NativeBrowserTabMutation,
  NativeBrowserTabNavigateRequest,
  NativeBrowserTabReloadRequest,
  NativeBrowserTabsSnapshot,
  NativeBrowserUngroupTabsRequest,
  NativeBrowserUpdateGroupRequest,
} from '@shared/native-browser/contracts'
import type {
  BrowserShellPrintTabRequest,
  BrowserShellPrintTabResponse,
  BrowserShellPrintTabToPdfRequest,
  BrowserShellPrintTabToPdfResponse,
  PrintPreviewCloseSurfaceRequest,
  PrintPreviewShowSurfaceRequest,
  PrintPreviewShowSurfaceResponse,
} from '@shared/print/contracts'
import type {
  TabContextMenuShowRequest,
  TabContextMenuShowResponse,
} from '@shared/tabs/tab-context-menu'
import type { BrowserShellTabSessionSnapshot } from '@shared/tabs/tab-session'
import type {
  BrowserShellRecentlyClosedEntryRemoveRequest,
  BrowserShellRecentlyClosedTabEntry,
  BrowserShellRecentlyClosedTabGroupEntry,
  BrowserShellRecentlyClosedTabGroupRecordRequest,
  BrowserShellRecentlyClosedTabRecordRequest,
  BrowserShellRecentlyClosedTabsListRequest,
  BrowserShellRecentlyClosedTabsSnapshot,
  BrowserShellRecentlyClosedWindowRestoreRequest,
  BrowserShellRecentlyClosedWindowRestoreResponse,
} from '@shared/tabs/recently-closed'
import type {
  BrowserShellSavedTabGroup,
  BrowserShellSavedTabGroupEnsureRequest,
  BrowserShellSavedTabGroupOpenRequest,
  BrowserShellSavedTabGroupOpenResponse,
  BrowserShellSavedTabGroupRemoveRequest,
  BrowserShellSavedTabGroupRemoveResponse,
  BrowserShellSavedTabGroupSaveRequest,
  BrowserShellSavedTabGroupsListRequest,
} from '@shared/tabs/saved-tab-groups'
import type {
  BrowserShellUpdateActionResult,
  BrowserShellUpdateState,
} from '@shared/updates/contracts'
import type { DesktopUpdateChannel } from '@sandbox-technologies/release-kit/desktop'
import type { ProductAnalyticsCapture } from '@shared/product-analytics/contracts'
import type * as React from 'react'

export {}

type ContentViewInputMode = 'browse' | 'edit' | 'none'
type ContentViewFirstMouseBehavior = 'legacy' | 'focus-and-forward'

type ContentViewIntrinsicProps = Omit<
  React.DetailedHTMLProps<React.HTMLAttributes<ContentViewElement>, ContentViewElement>,
  'inputMode'
> & {
  webContents?: ElectronWebContents
  src?: string
  partition?: string
  preload?: string
  useragent?: string
  inputMode?: ContentViewInputMode
  firstmousebehavior?: ContentViewFirstMouseBehavior
  'webcontents-only'?: string | boolean
  'auto-close-window-on-empty'?: string | boolean
  allowchromewebui?: string | boolean
  allowchromehistory?: string | boolean
  allowchromesettings?: string | boolean
  browserLogo?: string
  browserName?: string
}

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      contentview: ContentViewIntrinsicProps
    }
  }
}

declare global {
  namespace JSX {
    interface IntrinsicElements {
      contentview: ContentViewIntrinsicProps
    }
  }
}

declare global {
  const __RADIUS_BROWSER_VERSION__: string
  const __RADIUS_BROWSER_RELEASE_LANE__: string
  const __RADIUS_BROWSER_RELEASE_CHANNEL__: string
  const __RADIUS_BROWSER_UPDATE_CHECKS_ENABLED__: boolean
  const __RADIUS_BROWSER_SENTRY_DSN__: string
  const __RADIUS_BROWSER_SENTRY_ENABLE_DEV__: boolean

  interface ImportMetaEnv {
    readonly DEV?: boolean
    readonly VITE_DEFAULT_BROWSER_PROMPT_DEBUG_LOGS?: string
    readonly VITE_INSPECTOR_CHAT_DEBUG?: string
    readonly VITE_INSPECTOR_CHAT_SEND_DEBUG?: string
    readonly VITE_INSPECTOR_CHAT_REVIEW_DIFF_DEBUG?: string
    readonly VITE_INSPECTOR_HARNESS_DEBUG?: string
    readonly VITE_INSPECTOR_PROJECT_GIT_DIFF_DEBUG?: string
    readonly VITE_INSPECTOR_PROJECT_GIT_SCROLL_PROFILE?: string
    readonly VITE_INSPECTOR_PROJECT_GIT_TRACE?: string
    readonly VITE_INSPECTOR_PROJECT_GIT_AUTO_RELOAD?: string
    readonly VITE_SIDEBAR_DRAG_DEBUG?: string
    readonly VITE_SIDEBAR_DRAG_DEBUG_ALWAYS?: string
    readonly VITE_RADIUS_TAB_FLICKER_DEBUG?: string
    readonly VITE_RADIUS_TAB_FLICKER_DEBUG_URL?: string
    readonly VITE_RADIUS_NATIVE_SHELL?: string
    readonly VITE_RADIUS_NATIVE_SPLIT_CONTROL?: string
    readonly VITE_RADIUS_VERBOSE_CONTENTVIEW_FOCUS_DEBUG?: string
    readonly VITE_DISABLE_RENDERER_INSTANT_TAB_PREVIEW?: string
    readonly VITE_RADIUS_PROJECT_GROUP_ORDER_DEBUG?: string
    readonly VITE_RADIUS_SHORTCUT_DEBUG?: string
    readonly VITE_RADIUS_SHORTCUT_DEBUG_URL?: string
    readonly VITE_RADIUS_WORKSPACE_MODEL_PARITY?: string
  }

  interface ImportMeta {
    readonly env: ImportMetaEnv
    readonly hot?: import('vite').ViteHotContext
  }

  type BrowserShellBenchmarkTabSnapshot = {
    tabId: number
    url: string
    title: string
    active: boolean
    loading: boolean
  }

  type BrowserShellBenchmarkTabGroupSnapshot = {
    id: string
    savedGroupId?: string
    nativeGroupId?: number
    nativeOrderIndex?: number
    name: string
    tabIds: number[]
    collapsed: boolean
    pinned?: boolean
    kind?: 'user' | 'project-chat' | 'agent'
    projectId?: string
    emptyGroupOrderIndex?: number
  }

  type BrowserShellBenchmarkTabLoadResult = {
    tabId: number
    status: 'settled' | 'timeout' | 'missing'
    url: string
    title: string
    loading: boolean
    elapsedMs: number
  }

  type BrowserShellBenchmarkOpenTabSetRequest = {
    activeUrl: string
    backgroundUrls?: string[]
    timeoutMs?: number
    forceNewActive?: boolean
    permissionPolicy?: 'default' | 'block'
  }

  type BrowserShellBenchmarkOpenTabSetResponse = {
    activeTabId: number | null
    backgroundTabIds: number[]
    loadResults: BrowserShellBenchmarkTabLoadResult[]
    permissionPolicy: {
      policy: 'default' | 'block'
      appliedTypes: string[]
      verifiedTypes: string[]
    }
    snapshot: BrowserShellBenchmarkTabSnapshot[]
  }

  type BrowserShellBenchmarkSplitLeafSnapshot = {
    cellId: string
    tabId: number
  }

  type BrowserShellBenchmarkSplitResponse = {
    leaves: BrowserShellBenchmarkSplitLeafSnapshot[]
    snapshot: BrowserShellBenchmarkTabSnapshot[]
  }

  type BrowserShellBenchmarkLifecycleSnapshot = {
    tabId: number
    url: string
    title: string
    active: boolean
    loading: boolean
    frozen: boolean
    discarded: boolean
    autoDiscardable: boolean
    boundToViewport: boolean
    viewportVisible: boolean
    pageVisible: boolean
    guestFocused: boolean
    lifecycleVisibility: string
    audible: boolean
    muted: boolean
    surfaceDiagnostics?: BrowserShellBenchmarkSurfaceDiagnostics | null
  }

  type BrowserShellBenchmarkFrameSinkDiagnostics = {
    valid: boolean
    key: string
    clientId: number
    sinkId: number
  }

  type BrowserShellBenchmarkRenderProcessDiagnostics = {
    childProcessId: number
    deprecatedProcessId: number
    osProcessId: number
    ready: boolean
    priority: string
    priorityValue: number
    hasPriorityOverride: boolean
  }

  type BrowserShellBenchmarkSurfaceMediaDiagnostics = {
    audible: boolean
    muted: boolean
    capturingAudio: boolean
    capturingVideo: boolean
    capturingTab: boolean
    capturingWindow: boolean
    capturingDisplay: boolean
    beingMirrored: boolean
    beingCaptured: boolean
  }

  type BrowserShellBenchmarkVisibleUnfocusedLifecycleDiagnostics = {
    action: string
    reason: string
    candidate: boolean
    protected: boolean
    quietDelayRemainingMs: number
  }

  type BrowserShellBenchmarkSurfaceFrameDiagnostics = {
    frameSink: BrowserShellBenchmarkFrameSinkDiagnostics
    frameSinkId: string
    isMainFrame: boolean
    isLive: boolean
    lifecycleState: string
    url: string
    frameTreeNodeId: number
    processId: number
    deprecatedProcessId: number
    osProcessId: number
    processReady: boolean
    processPriority: string
    processPriorityValue: number
    processHasPriorityOverride: boolean
    routingId: number
  }

  type BrowserShellBenchmarkSurfaceOwnerDiagnostics = {
    frameSinkId: string
    kind: string
    tabUrl: string
    tabTitle: string
    frameUrl: string
    frameLifecycleState: string
    lifecycleVisibility: string
    active: boolean
    guestFocused: boolean
    frozen: boolean
    discarded: boolean
    boundToViewport: boolean
    viewportVisible: boolean
    pageVisible: boolean
    isMainFrame: boolean
    isLive: boolean
    frameTreeNodeId: number
    processId: number
    deprecatedProcessId: number
    osProcessId: number
    processReady: boolean
    processPriority: string
    processPriorityValue: number
    processHasPriorityOverride: boolean
    routingId: number
    sequence: number
    lastSeenAgeMs: number
    firstSeenAgeMs: number
  }

  type BrowserShellBenchmarkSurfaceDiagnostics = {
    webContentsId: number
    url: string
    title: string
    active: boolean
    guestFocused: boolean
    frozen: boolean
    discarded: boolean
    boundToViewport: boolean
    viewportVisible: boolean
    pageVisible: boolean
    lifecycleVisibility: string
    rootFrameSink: BrowserShellBenchmarkFrameSinkDiagnostics
    rootFrameSinkId: string
    primaryMainFrameProcess: BrowserShellBenchmarkRenderProcessDiagnostics
    rendererProcesses: BrowserShellBenchmarkRenderProcessDiagnostics[]
    media: BrowserShellBenchmarkSurfaceMediaDiagnostics
    visibleUnfocusedLifecycle: BrowserShellBenchmarkVisibleUnfocusedLifecycleDiagnostics
    visibleUnfocusedPriorityBudgetState: string
    visibleUnfocusedPriorityBudgetEnabled: boolean
    visibleUnfocusedPriorityBudgetProcessCount: number
    visibleUnfocusedPriorityBudgetScheduleCount: number
    visibleUnfocusedPriorityBudgetApplyCount: number
    visibleUnfocusedPriorityBudgetClearCount: number
    visibleUnfocusedPriorityBudgetBlockedCount: number
    visibleUnfocusedPriorityBudgetDelayMs: number
    visibleUnfocusedPriorityBudgetLastAppliedAgeMs: number
    frames: BrowserShellBenchmarkSurfaceFrameDiagnostics[]
    recentOwners: BrowserShellBenchmarkSurfaceOwnerDiagnostics[]
    localSurfaceIdChangeCountSinceBound: number
    metadataAfterActivationCountSinceBound: number
    lastBoundToViewportAgeMs: number
  }

  type BrowserShellBenchmarkFreezeBackgroundResult = {
    requestedFrozen: boolean
    activeTabId: number | null
    total: number
    changed: number
    succeeded: number
    failed: number
    snapshot: BrowserShellBenchmarkLifecycleSnapshot[]
  }

  type BrowserShellBenchmarkNewTabFocusResult = {
    beforeTabCount: number
    afterTabCount: number
    activeTabId: number | null
    focusedAddressBar: boolean
    immediateTypingAttempted: boolean
    immediateTypingPreserved: boolean
    typedValue: string
    elapsedMs: number
  }

  type BrowserShellBenchmarkCloseStressStep = {
    index: number
    elapsedMs: number
    beforeTabCount: number
    afterTabCount: number
    closedTabId: number | null
    activeTabId: number | null
    acknowledgedSuccessorTabId: number | null
    exactCardinality: boolean
    closedTabAbsent: boolean
    successorMatches: boolean
  }

  type BrowserShellBenchmarkCloseStressResult = {
    requestedCount: number
    completedCount: number
    correctnessFailures: number
    steps: BrowserShellBenchmarkCloseStressStep[]
    snapshot: BrowserShellBenchmarkTabSnapshot[]
  }

  type BrowserShellBenchmarkPageDiagnosticsRequest = {
    script: string
    pageVisibleOnly?: boolean
    limit?: number
    pageTimeoutMs?: number
  }

  type BrowserShellBenchmarkPageDiagnosticsResult = {
    tabId: number
    url: string
    title: string
    active: boolean
    pageVisible: boolean
    guestFocused: boolean
    lifecycleVisibility: string
    diagnostics: unknown | null
    error?: string
  }

  type BrowserShellBenchmarkDiagnosticDetail = Record<string, unknown>

  type BrowserShellBenchmarkDiagnosticEvent = {
    name: string
    atMs: number
    durationMs?: number
    detail?: BrowserShellBenchmarkDiagnosticDetail
  }

  type BrowserShellBenchmarkDiagnosticsSnapshot = {
    events: BrowserShellBenchmarkDiagnosticEvent[]
  }

  type BrowserShellBenchmarkInteractionTrace = {
    traceId: string
    label: string
    startedAtMs: number
  }

  type BrowserShellBenchmarkDiagnosticsStore = {
    events: BrowserShellBenchmarkDiagnosticEvent[]
    activeInteraction?: BrowserShellBenchmarkInteractionTrace
  }

  interface BrowserShellBenchmarkBridge {
    duplicateTab(tabId: number): Promise<number | null>
    snapshot: () => BrowserShellBenchmarkTabSnapshot[]
    extensionActionToolbarSnapshot: (tabId: number) => {
      actions: readonly BrowserShellExtensionActionMetadata[]
      browserTabId: number | null
      executingExtensionId: string | null
      openPopupExtensionId: string | null
      pinnedActions: readonly BrowserShellExtensionActionMetadata[]
      revision: number
      tabId: number | null
      visibleActions: readonly BrowserShellExtensionActionMetadata[]
    }
    pwaToolbarSnapshot: (tabId: number) => {
      appName: string
      checking: boolean
      enabled: boolean
      installing: boolean
      revision: number
      tabId: number | null
      visible: boolean
    }
    openWorkspaceTab: (request: {
      projectPath: string
      projectLabel: string
      workspaceKind?: BrowserShellWorkspaceKind
      workspaceId?: string
      sourceProjectPath?: string
      groupIds?: readonly string[]
      activate?: boolean
    }) => Promise<{
      groupId: string | null
      tabId: number
      snapshot: BrowserShellBenchmarkTabSnapshot[]
    } | null>
    attachProjectToNewtab: (request: {
      browserTabId: number
      projectPath: string
      projectLabel?: string
      workspaceKind?: BrowserShellWorkspaceKind
      workspaceId?: string
      sourceProjectPath?: string
    }) => Promise<BrowserShellBenchmarkTabSnapshot[]>
    detachProjectFromNewtab: (browserTabId: number) => Promise<BrowserShellBenchmarkTabSnapshot[]>
    openTabSet: (
      request: BrowserShellBenchmarkOpenTabSetRequest,
    ) => Promise<BrowserShellBenchmarkOpenTabSetResponse>
    openBlankTabs: (count: number) => Promise<BrowserShellBenchmarkTabSnapshot[]>
    addTab: (url?: string) => Promise<number | null>
    addTabToRight: (tabId: number) => Promise<number | null>
    runShortcut: (id: BrowserShortcutId, count?: number) => Promise<BrowserShellBenchmarkTabSnapshot[]>
    focusTab: (tabId: number, options?: {
      forceFocus?: boolean
      focusedCellId?: string | null
      settleMs?: number
    }) => Promise<BrowserShellBenchmarkTabSnapshot[]>
    nativeWindowDiagnosticsForTest: () => Promise<{
      windowId: number | null
      screenX: number
      screenY: number
      outerWidth: number
      outerHeight: number
      nativeRevision: number
      nativeLayoutRevision: number
      geometry: NativeBrowserShellGeometry | null
    }>
    openBrowserWindowForTest: () => Promise<BrowserShellOpenPagePopupWindowResponse>
    beginTabTearOutForTest: (tabId: number) => Promise<{
      previewSessionId: string
      sourcePoint: ScreenPoint
      tabRect: ScreenRect
    } | null>
    updateTabTearOutForTest: (
      previewSessionId: string,
      pointer: ScreenPoint,
    ) => Promise<void>
    commitTabTearOutForTest: (previewSessionId: string, tabId: number) => Promise<void>
    cancelTabTearOutForTest: (previewSessionId: string) => Promise<void>
    tabGroups: () => BrowserShellBenchmarkTabGroupSnapshot[]
    createGroupWithTab: (tabId: number, options?: {
      name?: string
      kind?: 'user' | 'project-chat' | 'agent'
      managed?: boolean
      collapsed?: boolean
      pinned?: boolean
      pinnedGroupIndex?: number
      projectId?: string
      workspaceKind?: BrowserShellWorkspaceKind
    }) => string | null | Promise<string | null>
    addTabToGroup: (tabId: number, groupId: string, tabIndex?: number, options?: { pinned?: boolean }) => Promise<boolean>
    addTabToGroupRight: (groupId: string) => Promise<number | null>
    addTabToGroupRightFromUi: (groupId: string) => Promise<number | null>
    seedChatConversation: (request: {
      browserTabId: number
      conversationId: string
      label?: string
    }) => boolean
    setChatFaviconStatus: (
      conversationId: string,
      status: BrowserTabFaviconStatus | null,
    ) => void
    setTerminalCommandRunning: (browserTabId: number, running: boolean) => void
    moveTabToSidebarSlot: (
      tabIds: readonly number[],
      targetOrderIndex: number,
      targetGroup: { groupId: string; tabIndex?: number } | null,
      options?: {
        operationId?: string
        anchorTabId?: number | null
        anchorPosition?: 'before' | 'after'
        targetPinned?: boolean
        targetPinnedIndex?: number | null
      },
    ) => Promise<{ acceptedRevision: number } | null>
    ungroupTab: (tabId: number) => Promise<void>
    setTabPinned: (tabId: number, pinned: boolean, options?: import('@shared/tabs/tab-pin-command').TabPinOptions) => Promise<void>
    setTabMuted: (tabId: number, muted: boolean) => Promise<boolean>
    loadAddress: (url: string, options?: { tabId?: number | null; navigationMode?: 'push' | 'replace'; focus?: 'chat-composer' | 'page' | 'preserve' }) => Promise<string | null>
    reorderTabGroup: (groupId: string, newIndex: number) => Promise<void>
    workspaceModelParity: () => {
      mismatches: string[]
      workspaceRevision: number
      nativeRevision: number
      nativeLayoutRevision: number
      modelIds: number[]
      modelDisplayIds: number[]
      renderedIds: number[]
      modelActive: number | null
      renderedActive: number | null
      modelGroupCount: number
      renderedGroupCount: number
    }
    splitActiveWithTabs: (tabIds: number[]) => Promise<BrowserShellBenchmarkSplitResponse>
    splitActiveWithNewTabs: (count: number) => Promise<BrowserShellBenchmarkSplitResponse>
    focusSplitCell: (cellId: string) => Promise<BrowserShellBenchmarkSplitResponse>
    closeTabs: (tabIds: number[]) => Promise<BrowserShellBenchmarkTabSnapshot[]>
    closeTabBatch: (tabIds: number[], expectedRevision?: number) => Promise<BrowserShellElectronWebContentsCloseTabsResult | null>
    closeOtherTabs: (tabId: number) => Promise<void>
    closeTabsToRight: (tabId: number) => Promise<void>
    closeSplitCell: (cellId: string) => Promise<boolean>
    closeActiveTabs: (count: number) => Promise<BrowserShellBenchmarkTabSnapshot[]>
    probeNewTabFocus: (typingText?: string) => Promise<BrowserShellBenchmarkNewTabFocusResult>
    stressCloseActiveTabs: (count: number) => Promise<BrowserShellBenchmarkCloseStressResult>
    lifecycleSnapshot: () => BrowserShellBenchmarkLifecycleSnapshot[]
    collectPageDiagnostics: (
      request: BrowserShellBenchmarkPageDiagnosticsRequest,
    ) => Promise<BrowserShellBenchmarkPageDiagnosticsResult[]>
    setBackgroundTabsFrozen: (
      frozen: boolean,
    ) => Promise<BrowserShellBenchmarkFreezeBackgroundResult>
    beginInteractionTrace: (
      label?: string,
      detail?: BrowserShellBenchmarkDiagnosticDetail,
    ) => string
    endInteractionTrace: (
      traceId: string,
      detail?: BrowserShellBenchmarkDiagnosticDetail,
    ) => BrowserShellBenchmarkDiagnosticsSnapshot
    setProfilerEnabled: (enabled: boolean) => boolean
    clearDiagnostics: () => void
    diagnostics: () => BrowserShellBenchmarkDiagnosticsSnapshot
  }

  interface Window {
    __browserShellBenchmark?: BrowserShellBenchmarkBridge
    __browserShellBenchmarkDiagnostics?: BrowserShellBenchmarkDiagnosticsStore
    __browserShellBenchmarkDiagnosticsEnabled?: boolean
    __browserShellBenchmarkDebugLogEnabled?: boolean
    __browserShellBenchmarkDebugLogRunId?: string
    __browserShellBenchmarkProfilerEnabled?: boolean
    __browserShellSidebarDragFrameBenchmarkEnabled?: boolean
    __browserShellSidebarDragFrameBenchmarkIteration?: number
    __browserShellSidebarDragFrameBenchmarkPinnedCount?: number
    __browserShellSplitDebugLogEnabled?: boolean
    __browserShellSplitDebugLogRunId?: string
  }

  // The Electron fork ships richer typings for the <contentview> element in
  // ../src/electron/npm/contentview-element.d.ts. That tree isn't checked
  // out in this workspace, so we declare a permissive ambient surface here
  // covering the methods/events that browser-shell actually consumes.
  // The same fork also declares `ElectronWebContents`,
  // `ElectronWebContentsNamespace`, and `window.webContents`. Minimal
  // fallback interfaces are declared below so files that reference these
  // names resolve in editor/lint environments without the upstream tree.
  // When the real `contentview-element.d.ts` is loaded, TypeScript merges
  // its additional members onto these interfaces.
  interface ElectronWebContentsFaviconImageResult {
    faviconUrl: string | null
    pngData: Uint8Array | null
    pixelWidth: number
    pixelHeight: number
    error?: string | null
  }

  interface ElectronWebContentsCloseOptions {
    waitForBeforeUnload?: boolean
  }

  interface ElectronWebContentsCloseResult {
    closed: boolean
    reason?: string
  }

  interface BrowserShellElectronWebContentsCloseTabsOptions extends ElectronWebContentsCloseOptions {
    expectedLayoutRevision?: number
    expectedRevision?: number
    cause?: BrowserShellElectronWebContentsCurrentWindowOperationCauseInput
    chromePhase?: 'wait-for-close' | 'fast-if-no-beforeunload'
    snapshotMode?: 'full' | 'deferred'
    deferredSnapshotDelayMs?: number
    /** Tab to highlight after the close, committed atomically with it. */
    nextActiveTab?: BrowserShellElectronWebContentsRef | null
  }

  interface BrowserShellElectronWebContentsCloseActiveTabOptions
    extends BrowserShellElectronWebContentsCloseTabsOptions {
    activeTab?: BrowserShellElectronWebContentsRef
    /** Opaque live-restore token registered atomically with the native close. */
    restoreToken?: string
  }

  interface BrowserShellElectronWebContentsCreateActiveTabOptions
    extends Omit<BrowserShellElectronWebContentsCreateTabOptions, 'active'> {
    expectedRevision?: number
    cause?: BrowserShellElectronWebContentsCurrentWindowOperationCauseInput
    snapshotMode?: 'full' | 'deferred'
    deferredSnapshotDelayMs?: number
  }

  interface BrowserShellElectronWebContentsCreateActiveTabResult {
    tab: ElectronWebContents
    tabId: number
    groupId?: number
    activeTabId?: number | null
    acceptedRevision: number
    acceptedLayoutRevision: number
    snapshot?: BrowserShellElectronWebContentsCurrentWindowSnapshot
    snapshotDeferred?: boolean
    ids?: number[]
    index?: number
    timing?: {
      requestedAtMs: number
      startedAtMs: number
      queueWaitMs: number
      nativeCreateMs: number
      serviceTotalMs?: number
      nativeMutationMs?: number
      ackStateMs?: number
      commitMs?: number
      snapshotMs?: number
      scheduleDeferredSnapshotMs?: number
      totalMs: number
    }
  }

  interface BrowserShellElectronWebContentsCreateGroupedTabOptions
    extends BrowserShellElectronWebContentsCreateTabOptions {
    group: BrowserShellElectronWebContentsTabGroupOptions
    expectedRevision?: number
  }

  interface BrowserShellElectronWebContentsCreateGroupedTabResult
    extends BrowserShellElectronWebContentsCreateActiveTabResult {
    groupId: number
    activeTabId: number | null
    index: number
    snapshotDeferred: true
    state: Partial<ElectronWebContentsObservedState> & { id: number }
  }

  interface BrowserShellElectronWebContentsUpdateTabGroupMetadataResult {
    acceptedRevision: number
    acceptedLayoutRevision: number
  }

  interface BrowserShellElectronWebContentsCloseTabsResult {
    acceptedRevision: number
    acceptedLayoutRevision: number
    snapshot?: BrowserShellElectronWebContentsCurrentWindowSnapshot
    snapshotDeferred?: boolean
    ids?: number[]
    activeTabId?: number | null
    closedTabIds: number[]
    blockedTabIds: number[]
    results: Record<number, ElectronWebContentsCloseResult>
    timing?: {
      requestedAtMs?: number
      startedAtMs?: number
      queueWaitMs?: number
      beforeUnloadPrecheckMs?: number
      chromeCommitMs?: number
      nativeCloseMs?: number
      serviceTotalMs?: number
      restoreRegistrationMs?: number
      nativeMutationMs?: number
      ackStateMs?: number
      snapshotMs?: number
      totalMs?: number
    }
  }

  interface ElectronWebContents extends EventTarget {
    capturePage(rect?: { x: number; y: number; width: number; height: number }, options?: { thumbnailSize?: { width: number; height: number } }): Promise<Uint8Array | null>
    readonly id: number
    readonly browserTabId?: number
    readonly browserWindowId?: number
    readonly openerTabId?: number
    readonly url: string
    readonly title: string
    readonly loading: boolean
    readonly canGoBack: boolean
    readonly canGoForward: boolean
    readonly pinned?: boolean
    readonly highlighted?: boolean
    readonly groupId?: number
    readonly frozen?: boolean
    readonly discarded?: boolean
    readonly needsAttention?: boolean
    readonly autoDiscardable?: boolean
    readonly boundToViewport?: boolean
    readonly viewportVisible?: boolean
    readonly pageVisible?: boolean
    readonly lifecycleVisibility?: string
    readonly audible?: boolean
    readonly muted?: boolean
    readonly topEdgeColor?: string | null
    readonly isDestroyed: boolean
    getBrowserIdentity?: () => { browserTabId: number; browserWindowId: number }
    loadURL(url: string): Promise<void> | void
    executeJavaScript?(code: string, expectedDocumentId?: string, options?: { userGesture?: boolean }): Promise<unknown>
    reload(options?: { ignoreCache?: boolean }): void
    stop(): void
    goBack(): void
    goForward(): void
    navigationHistory?: {
      getActiveIndex(): number
      getAllEntries(): Array<{
        index?: number
        url?: string
        title?: string
        faviconUrl?: string
        transition?: string
        transitionQualifiers?: string[]
        active?: boolean
      }>
      goToIndex?(index: number): boolean
    }
    moveToIndex?(index: number): boolean
    setPinned?(pinned: boolean): boolean
    setHighlighted?(highlighted: boolean): boolean
    /** Focus the holder-backed Chromium guest without a live DOM element call. */
    focusContentViewGuest?(): boolean
    setFrozen?(frozen: boolean): boolean
    discard?(): boolean
    setNeedsAttention?(needsAttention: boolean): boolean
    setAutoDiscardable?(autoDiscardable: boolean): boolean
    setMetadata?(metadata: unknown): boolean
    setOpener?(opener: ElectronWebContents | number | null): boolean
    setAudioMuted?(muted: boolean): void
    close?(options?: ElectronWebContentsCloseOptions): Promise<ElectronWebContentsCloseResult>
    destroy(): void
    /**
     * Adopt-after-create rebind for the per-tab holder event pipe
     * (did-navigate / page-title-updated / browser-tab-state-changed /
     * omnibox session results). Browser-created tabs (main-process Cmd+T
     * burst, session restore, restored holder tabs) can start with no pipe in
     * this renderer; calling this converts a dead per-tab event stream into a
     * live one. Idempotent; returns whether the pipe is live.
     */
    ensureEventClientBinding(): boolean
    /** True when this renderer holds the live per-tab event pipe. */
    hasLiveEventClientBinding?(): boolean
    observeState(callback: (state: ElectronWebContentsObservedState) => void): () => void
    getFaviconImage?(size?: number): Promise<ElectronWebContentsFaviconImageResult>
    getFaviconImageForPageUrl?(
      pageUrl: string,
      size?: number,
    ): Promise<ElectronWebContentsFaviconImageResult>
    readonly ready?: boolean
    whenReady?: () => Promise<void>
    favicons?: ReadonlyArray<string>
    readonly metadata?: unknown
    contentSettings?: {
      setDefault(type: string, value: string): Promise<void>
      getDefault(type: string): Promise<unknown>
    }
  }

  type BrowserShellElectronWebContentsRef = number | ElectronWebContents
  type BrowserShellElectronWebContentsTabLayoutAxis = 'horizontal' | 'vertical'
  type BrowserShellElectronWebContentsTabSplitDirection = 'left' | 'right' | 'up' | 'down'
  type BrowserShellElectronWebContentsSplitTabMoveDirection = 'left' | 'right'
  type BrowserShellElectronWebContentsCurrentWindowOperationSource =
    | 'radius'
    | 'user'
    | 'restore'
    | 'extension'
    | 'native'

  interface BrowserShellElectronWebContentsCurrentWindowOperationCause {
    source: BrowserShellElectronWebContentsCurrentWindowOperationSource
    operationId?: string
    label?: string
    activeWebContentsId?: number
    activeTabId?: number
  }

  type BrowserShellElectronWebContentsCurrentWindowOperationCauseInput =
    | BrowserShellElectronWebContentsCurrentWindowOperationCause
    | {
        source?: BrowserShellElectronWebContentsCurrentWindowOperationSource | string
        operationId?: string
        label?: string
        activeWebContentsId?: number
        activeTabId?: number
      }
    | null
    | undefined

  interface BrowserShellElectronWebContentsTabLayoutLeaf {
    kind: 'leaf'
    id: string
    tabId: number
    metadata?: unknown
  }

  interface BrowserShellElectronWebContentsTabLayoutSplit {
    kind: 'split'
    id: string
    axis: BrowserShellElectronWebContentsTabLayoutAxis
    children: BrowserShellElectronWebContentsTabLayoutNode[]
    sizes?: number[]
    metadata?: unknown
  }

  type BrowserShellElectronWebContentsTabLayoutNode =
    | BrowserShellElectronWebContentsTabLayoutLeaf
    | BrowserShellElectronWebContentsTabLayoutSplit

  interface BrowserShellElectronWebContentsTabLayoutSlot {
    id: string
    root: BrowserShellElectronWebContentsTabLayoutNode
    metadata?: unknown
  }

  interface BrowserShellElectronWebContentsTabLayoutState {
    slots: BrowserShellElectronWebContentsTabLayoutSlot[]
    activeSlotId: string | null
    focusedCellId: string | null
  }

  interface BrowserShellElectronWebContentsTabLayoutSnapshot {
    layout: BrowserShellElectronWebContentsTabLayoutState
    revision: number
  }

  interface BrowserShellElectronWebContentsTabModelValidationIssue {
    code: string
    severity: 'warning' | 'error'
    message: string
    data?: Record<string, unknown>
  }

  interface BrowserShellElectronWebContentsTabModelValidationResult {
    valid: boolean
    issues: BrowserShellElectronWebContentsTabModelValidationIssue[]
  }

  /**
   * JOIN-style placement target: place the moving tabs inside group `id` at
   * group-relative offset `index` (clamped to the member count; omitted means
   * "after the last member") and tag them with the group in the same
   * operation. Mirrors `ElectronWebContentsPlacementGroupTarget` in the fork
   * npm d.ts.
   */
  interface BrowserShellElectronWebContentsPlacementGroupTarget {
    id: number
    index?: number
  }

  type BrowserShellElectronWebContentsPlacement =
    | number
    | 'start'
    | 'end'
    | { index: number }
    | { before: BrowserShellElectronWebContentsRef }
    | { after: BrowserShellElectronWebContentsRef }
    | { group: BrowserShellElectronWebContentsPlacementGroupTarget }

  type BrowserShellElectronWebContentsTabGroupBlockPlacement =
    | BrowserShellElectronWebContentsPlacement
    | { beforeGroup: number }
    | { afterGroup: number }

  /**
   * How a plain (numeric/'start'/'end'/{index}/{before}/{after}) placement
   * interacts with contiguous group blocks in the strip:
   * - 'outside' (default): INSERT semantics; the resolved index snaps to the
   *   nearest group-block boundary so a plain placement can never land
   *   strictly inside a group the moving tabs do not belong to.
   * - 'inside': legacy behavior; the resolved index is not group-snapped.
   */
  type BrowserShellElectronWebContentsPlacementGroupIntent = 'outside' | 'inside'

  interface BrowserShellElectronWebContentsTabGroupOptions {
    groupId?: number
    index?: number
    placement?: BrowserShellElectronWebContentsPlacement
    groupPlacement?: BrowserShellElectronWebContentsTabGroupBlockPlacement
    title?: string
    color?: string
    collapsed?: boolean
    metadata?: unknown
  }

  interface BrowserShellElectronWebContentsTabGroup {
    id: number
    groupId: number
    windowId: number
    index?: number
    collapsed: boolean
    color: string
    title?: string
    shared: boolean
    metadata?: unknown
  }

  interface BrowserShellElectronWebContentsCurrentWindowSnapshot {
    revision: number
    cause?: BrowserShellElectronWebContentsCurrentWindowOperationCause
    ids: number[]
    membershipComplete: boolean
    activeTabId: number | null
    handles: ElectronWebContents[]
    states: Array<ElectronWebContentsObservedState & { id: number }>
    groups: BrowserShellElectronWebContentsTabGroup[]
    layout: BrowserShellElectronWebContentsTabLayoutState
    layoutRevision: number
    validation: BrowserShellElectronWebContentsTabModelValidationResult
  }

  interface BrowserShellElectronWebContentsCurrentWindowChangedDetails {
    ids: number[]
    revision: number
    layoutRevision: number
    cause: BrowserShellElectronWebContentsCurrentWindowOperationCause
    states?: Array<Partial<ElectronWebContentsObservedState> & { id: number }>
    /** Native active/focus-owner tab when captured; null = unknown. */
    activeTabId?: number | null
  }

  interface BrowserShellElectronWebContentsTabMutationAck {
    mutation: 'create' | 'close' | 'promote' | string
    affectedTabIds: number[]
    orderedTabIds: number[]
    activeTabId: number | null
    cause: BrowserShellElectronWebContentsCurrentWindowOperationCause
  }

  interface BrowserShellElectronWebContentsSetTabPinnedOptions {
    index?: number
    placement?: BrowserShellElectronWebContentsPlacement
    preserveOrder?: boolean
    ungroup?: boolean
    order?: ReadonlyArray<BrowserShellElectronWebContentsRef>
  }

  type BrowserShellElectronWebContentsTabTransactionRef =
    | BrowserShellElectronWebContentsRef
    | { ref: string }

  type BrowserShellElectronWebContentsTabTransactionOperation =
    | {
        type: 'createTab'
        options?: BrowserShellElectronWebContentsCreateTabOptions
        ref?: string
      }
    | {
        type: 'duplicateTab'
        source: BrowserShellElectronWebContentsTabTransactionRef
        options?: BrowserShellElectronWebContentsDuplicateTabOptions
        ref?: string
      }
    | {
        type: 'setTabMetadata'
        tab: BrowserShellElectronWebContentsTabTransactionRef
        metadata: unknown
      }
    | {
        type: 'setGroupMetadata'
        groupId: number
        metadata: unknown
        anchor?: BrowserShellElectronWebContentsTabTransactionRef
      }
    | {
        type: 'moveTabs'
        tabs: ReadonlyArray<BrowserShellElectronWebContentsTabTransactionRef>
        placement: BrowserShellElectronWebContentsPlacement
        /**
         * Group-block interaction for plain placements. Defaults to
         * 'outside'. Ignored for `{ group: ... }` placements, which are
         * always JOIN operations. When the moving tabs all share one group,
         * that group is exempt from snapping so intra-group reorders keep
         * working.
         */
        groupIntent?: BrowserShellElectronWebContentsPlacementGroupIntent
      }
    | ({
        type: 'setPinned'
        pinned: boolean
        options?: BrowserShellElectronWebContentsSetTabPinnedOptions
      } & (
        | {
            tab: BrowserShellElectronWebContentsTabTransactionRef
            tabs?: never
          }
        | {
            tabs: ReadonlyArray<BrowserShellElectronWebContentsTabTransactionRef>
            tab?: never
          }
      ))
    | {
        type: 'activateTab'
        tab: BrowserShellElectronWebContentsTabTransactionRef
      }
    | {
        type: 'groupTabs'
        tabs: ReadonlyArray<BrowserShellElectronWebContentsTabTransactionRef>
        options?: BrowserShellElectronWebContentsTabGroupOptions
        ref?: string
      }
    | { type: 'ungroupTabs'; tabs: ReadonlyArray<BrowserShellElectronWebContentsTabTransactionRef> }
    | {
        type: 'updateTabGroup'
        groupId: number
        properties: { collapsed?: boolean; color?: string; title?: string; metadata?: unknown }
        anchor?: BrowserShellElectronWebContentsTabTransactionRef
      }
    | { type: 'moveTabGroup'; groupId: number; index: number; anchor?: BrowserShellElectronWebContentsTabTransactionRef }
    | {
        type: 'setLayout'
        layout: BrowserShellElectronWebContentsTabLayoutState
        anchor?: BrowserShellElectronWebContentsTabTransactionRef
      }
    | {
        type: 'splitTabs'
        anchorTab: BrowserShellElectronWebContentsTabTransactionRef
        targetTab: BrowserShellElectronWebContentsTabTransactionRef
        options?: { direction?: BrowserShellElectronWebContentsTabSplitDirection; size?: number }
      }
    | {
        type: 'moveSplitTab'
        tab: BrowserShellElectronWebContentsTabTransactionRef
        options?: { direction?: BrowserShellElectronWebContentsSplitTabMoveDirection }
      }
    | {
        type: 'unsplitTab'
        tab: BrowserShellElectronWebContentsTabTransactionRef
        options?: { closeEmptyWindow?: boolean }
      }
    | {
        type: 'setSplitSizes'
        splitId: string
        sizes: readonly number[]
        anchor?: BrowserShellElectronWebContentsTabTransactionRef
      }

  interface BrowserShellElectronWebContentsTabTransaction {
    expectedRevision?: number
    label?: string
    operationId?: string
    source?: BrowserShellElectronWebContentsCurrentWindowOperationSource
    cause?: BrowserShellElectronWebContentsCurrentWindowOperationCauseInput
    operations: ReadonlyArray<BrowserShellElectronWebContentsTabTransactionOperation>
  }

  interface BrowserShellElectronWebContentsTabTransactionResult {
    acceptedRevision: number
    acceptedLayoutRevision: number
    snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot
    createdTabs: Record<string, ElectronWebContents>
    createdTabIds: Record<string, number>
    groupIds: Record<string, number>
  }

  interface BrowserShellElectronWebContentsMaterializeTabResult {
    success: boolean
    error?: string
    handle: ElectronWebContents | null
    snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot
    acceptedRevision: number
    acceptedLayoutRevision: number
  }

  interface BrowserShellElectronWebContentsActivateTabResult {
    success: boolean
    error?: string
    handle: ElectronWebContents | null
    activeTabId: number | null
    acceptedRevision: number
    acceptedLayoutRevision: number
  }

  interface BrowserShellElectronWebContentsActivateTabSlotResult
    extends BrowserShellElectronWebContentsActivateTabResult {
    changed: boolean
    focusedCellId: string | null
  }

  type BrowserShellElectronWebContentsActivateAdjacentTabSlotResult =
    BrowserShellElectronWebContentsActivateTabSlotResult

  interface BrowserShellElectronWebContentsSplitTabWithNewTabResult {
    tab: ElectronWebContents
    layout: BrowserShellElectronWebContentsTabLayoutState
    snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot
  }

  interface BrowserShellElectronWebContentsMoveSplitTabResult {
    layout: BrowserShellElectronWebContentsTabLayoutState
    snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot
    moved: boolean
  }

  type BrowserShellElectronWebContentsCreateTabGroup =
    | number
    | 'inherit-opener'
    | 'none'
    | BrowserShellElectronWebContentsTabGroupOptions
    | null

  interface BrowserShellElectronWebContentsCreateTabOptions {
    url?: string
    partition?: string
    allowPopups?: boolean
    allowChromeHistory?: boolean
    allowChromeSettings?: boolean
    allowChromeWebUI?: boolean
    browserName?: string
    browserLogo?: string
    webPreferences?: string
    preload?: string
    preloadPath?: string
    muted?: boolean
    active?: boolean
    opener?: BrowserShellElectronWebContentsRef | null
    placement?: BrowserShellElectronWebContentsPlacement
    group?: BrowserShellElectronWebContentsCreateTabGroup
    pinned?: boolean
    reusePrewarmed?: boolean
    cause?: BrowserShellElectronWebContentsCurrentWindowOperationCauseInput
    initialObservedState?: Partial<ElectronWebContentsObservedState>
    initialHydration?: 'full' | 'identity' | 'none'
    metadata?: unknown
    deferredLoadUrl?: string
    deferredLoadDelayMs?: number
    deferredLoadOnlyIfHighlighted?: boolean
  }

  interface BrowserShellElectronWebContentsMoveTabsResult {
    handles: ElectronWebContents[]
    order: number[]
  }

  interface BrowserShellElectronWebContentsAdoptTabsIntoCurrentWindowOptions {
    index?: number
    cause?: BrowserShellElectronWebContentsCurrentWindowOperationCauseInput
  }

  interface BrowserShellElectronWebContentsAdoptTabsIntoCurrentWindowResult {
    handles: ElectronWebContents[]
    snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot
    acceptedRevision: number
    acceptedLayoutRevision: number
  }

  interface BrowserShellElectronWebContentsTransferTabsIntoCurrentWindowOptions {
    index?: number
    expectedRevision?: number
    expectedSourceRevision?: number
    replaceCurrentTabs?: boolean
    activeTab?: BrowserShellElectronWebContentsRef
    group?: {
      groupId?: number
      collapsed?: boolean
      color?: string
      title?: string
      metadata?: unknown
    }
    layout?: BrowserShellElectronWebContentsTabLayoutState
    cause?: BrowserShellElectronWebContentsCurrentWindowOperationCauseInput
  }

  interface BrowserShellElectronWebContentsTransferTabsIntoCurrentWindowResult
    extends BrowserShellElectronWebContentsAdoptTabsIntoCurrentWindowResult {
    sourceRevision: number
  }

  interface BrowserShellElectronWebContentsMoveTabGroupToCurrentWindowOptions {
    anchor?: BrowserShellElectronWebContentsRef
    index?: number
    cause?: BrowserShellElectronWebContentsCurrentWindowOperationCauseInput
  }

  interface BrowserShellElectronWebContentsMoveTabGroupToCurrentWindowResult {
    group: BrowserShellElectronWebContentsTabGroup
    snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot
    acceptedRevision: number
    acceptedLayoutRevision: number
  }

  interface BrowserShellElectronWebContentsDuplicateTabOptions
    extends Omit<
      BrowserShellElectronWebContentsCreateTabOptions,
      'url' | 'opener' | 'group' | 'placement' | 'pinned' | 'muted'
    > {
    placement?: BrowserShellElectronWebContentsPlacement | 'after-source'
    group?: BrowserShellElectronWebContentsCreateTabGroup | 'same'
    pinned?: boolean | 'same'
    muted?: boolean | 'same'
  }

  interface ElectronWebContentsNamespace {
    projectCurrentWindowSnapshot(model: import('@shared/browser-runtime/window-session').BrowserWindowModel): BrowserShellElectronWebContentsCurrentWindowSnapshot
    createViewport(): ElectronWebContentsViewport
    create(options: {
      url?: string
      partition?: string
      allowPopups?: boolean
      allowChromeHistory?: boolean
      allowChromeSettings?: boolean
      allowChromeWebUI?: boolean
      browserName?: string
      browserLogo?: string
      webPreferences?: string
      preload?: string
      preloadPath?: string
      deferredLoadUrl?: string
      deferredLoadDelayMs?: number
      deferredLoadOnlyIfHighlighted?: boolean
      detached?: boolean
      initiallyHidden?: boolean
      muted?: boolean
      audioSuppressedUntilPresented?: boolean
      metadata?: unknown
      initialHydration?: 'full' | 'identity' | 'none'
      initialObservedState?: Partial<ElectronWebContentsObservedState>
    }): ElectronWebContents
    prewarmBlankTabs(
      options?: BrowserShellElectronWebContentsCreateTabOptions,
      targetCount?: number,
    ): void
    promoteDetachedTab?(
      source: BrowserShellElectronWebContentsRef,
      options?: {
        index?: number
        pinned?: boolean
        active?: boolean
        metadata?: unknown
        cause?: BrowserShellElectronWebContentsCurrentWindowOperationCause
      },
    ): {
      tab: ElectronWebContents
      state: {
        ids: number[]
        revision?: number | string
        layoutJson?: string
        layoutRevision?: number | string
        tabStatesJson?: string
      }
    }
    createTab(options?: BrowserShellElectronWebContentsCreateTabOptions): ElectronWebContents
    createActiveTab(
      options?: BrowserShellElectronWebContentsCreateActiveTabOptions,
    ): Promise<BrowserShellElectronWebContentsCreateActiveTabResult>
    createGroupedTab(
      options: BrowserShellElectronWebContentsCreateGroupedTabOptions,
    ): BrowserShellElectronWebContentsCreateGroupedTabResult
    moveTabs(
      tabs: ReadonlyArray<BrowserShellElectronWebContentsRef>,
      options: {
        placement: BrowserShellElectronWebContentsPlacement
        groupIntent?: BrowserShellElectronWebContentsPlacementGroupIntent
      },
    ): BrowserShellElectronWebContentsMoveTabsResult
    duplicateTab(
      source: BrowserShellElectronWebContentsRef,
      options?: BrowserShellElectronWebContentsDuplicateTabOptions,
    ): ElectronWebContents
    fromId(
      id: number,
      options?: {
        adopt?: boolean
        assumeInCurrentWindow?: boolean
        hydrate?: boolean
        index?: number
        initialHydration?: 'full' | 'identity' | 'none'
        initialObservedState?: Partial<ElectronWebContentsObservedState>
      },
    ): ElectronWebContents | null
    fromIds(
      ids: ReadonlyArray<number>,
      options?: {
        adopt?: boolean
        assumeInCurrentWindow?: boolean
        hydrate?: boolean
        rebindEventClient?: boolean
        initialHydration?: 'full' | 'identity' | 'none'
        initialObservedStates?:
          | ReadonlyMap<number, Partial<ElectronWebContentsObservedState>>
          | Record<number, Partial<ElectronWebContentsObservedState> | undefined>
      },
    ): ElectronWebContents[]
    getFaviconImageForWebContents?(
      webContentsId: number,
      size?: number,
    ): Promise<ElectronWebContentsFaviconImageResult>
    getFaviconImageForPageUrlForWebContents?(
      webContentsId: number,
      pageUrl: string,
      size?: number,
    ): Promise<ElectronWebContentsFaviconImageResult>
    getAll(options?: { adopt?: boolean }): ElectronWebContents[]
    closeTabs(
      tabs: ReadonlyArray<BrowserShellElectronWebContentsRef>,
      options?: BrowserShellElectronWebContentsCloseTabsOptions,
    ): Promise<BrowserShellElectronWebContentsCloseTabsResult>
    closeActiveTab(
      options?: BrowserShellElectronWebContentsCloseActiveTabOptions,
    ): Promise<BrowserShellElectronWebContentsCloseTabsResult>
    adoptTabsIntoCurrentWindow(
      tabs: ReadonlyArray<BrowserShellElectronWebContentsRef>,
      options?: BrowserShellElectronWebContentsAdoptTabsIntoCurrentWindowOptions,
    ): BrowserShellElectronWebContentsAdoptTabsIntoCurrentWindowResult
    transferTabsIntoCurrentWindow(
      tabs: ReadonlyArray<BrowserShellElectronWebContentsRef>,
      options?: BrowserShellElectronWebContentsTransferTabsIntoCurrentWindowOptions,
    ): BrowserShellElectronWebContentsTransferTabsIntoCurrentWindowResult
    moveTabsToWindow(
      tabs: ReadonlyArray<BrowserShellElectronWebContentsRef>,
      options?: BrowserShellElectronWebContentsAdoptTabsIntoCurrentWindowOptions,
    ): BrowserShellElectronWebContentsAdoptTabsIntoCurrentWindowResult
    restoreWindowSession(
      session: BrowserShellTabSessionSnapshot,
      options?: {
        partition?: string
        allowPopups?: boolean
        allowChromeHistory?: boolean
        allowChromeSettings?: boolean
        allowChromeWebUI?: boolean
        browserName?: string
        browserLogo?: string
        webPreferences?: string
        preloadPath?: string
        maxTabs?: number
      },
    ): {
      handles: ElectronWebContents[]
      active: ElectronWebContents | null
      activeIndex: number
      groups: Array<{
        id: number
        groupId: number
        windowId: number
        index?: number
        collapsed: boolean
        color: string
        title?: string
        shared: boolean
        metadata?: unknown
      }>
      groupIdMap: Record<string, number>
      layout: BrowserShellElectronWebContentsTabLayoutState
      snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot
      errors: string[]
    }
    onCurrentWindowChanged(
      callback: (
        webContentsIds: number[],
        details: BrowserShellElectronWebContentsCurrentWindowChangedDetails,
      ) => void,
    ): () => void
    onCurrentWindowTabMutationAck(
      callback: (ack: BrowserShellElectronWebContentsTabMutationAck) => void,
    ): () => void
    /** Chrome-tuple store (ids/active/pinned); useSyncExternalStore contract. */
    readonly tabStripStore: {
      subscribe(listener: () => void): () => void
      getSnapshot(): {
        revision: number
        layoutRevision: number
        ids: readonly number[]
        activeTabId: number | null
        pinnedTabIds: readonly number[]
      }
    }
    getCurrentWindowSnapshot(
      anchor?: BrowserShellElectronWebContentsRef,
    ): BrowserShellElectronWebContentsCurrentWindowSnapshot
    onCurrentWindowSnapshotChanged(
      callback: (snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot) => void,
    ): () => void
    activateTab(
      tab: BrowserShellElectronWebContentsRef,
      options?: {
        cause?: BrowserShellElectronWebContentsCurrentWindowOperationCauseInput
        expectedRevision?: number
      },
    ): BrowserShellElectronWebContentsActivateTabResult
    activateAdjacentTabSlot(
      direction: 'previous' | 'next',
    ): BrowserShellElectronWebContentsActivateAdjacentTabSlotResult
    activateTabSlot(
      target: number | 'last',
    ): BrowserShellElectronWebContentsActivateTabSlotResult
    materializeTab(
      webContentsId: number,
    ): BrowserShellElectronWebContentsMaterializeTabResult
    /** Fork ≥ 44.2 sandbox 2.0.4: wake a hidden tab's renderer ahead of its bind. */
    prewarmTab?(webContentsId: number): boolean
    validateCurrentWindowTabModel(
      anchor?: BrowserShellElectronWebContentsRef,
    ): BrowserShellElectronWebContentsTabModelValidationResult
    applyTabTransaction(
      transaction: BrowserShellElectronWebContentsTabTransaction,
    ): BrowserShellElectronWebContentsTabTransactionResult
    applyTabTransactionAsync(
      transaction: BrowserShellElectronWebContentsTabTransaction,
    ): Promise<BrowserShellElectronWebContentsTabTransactionResult>
    getTabLayoutSnapshot(
      anchor?: BrowserShellElectronWebContentsRef,
    ): BrowserShellElectronWebContentsTabLayoutSnapshot
    setTabLayoutSnapshot(
      layout: BrowserShellElectronWebContentsTabLayoutState,
      anchor?: BrowserShellElectronWebContentsRef,
    ): BrowserShellElectronWebContentsTabLayoutSnapshot
    /**
     * Non-blocking layout write; resolves with the normalized layout and the
     * authoritative layout revision. Optional: older fork binaries only
     * expose the sync `setTabLayoutSnapshot`.
     */
    setTabLayoutSnapshotAsync?(
      layout: BrowserShellElectronWebContentsTabLayoutState,
      anchor?: BrowserShellElectronWebContentsRef,
    ): Promise<BrowserShellElectronWebContentsTabLayoutSnapshot>
    onCurrentWindowLayoutChanged(
      callback: (layout: BrowserShellElectronWebContentsTabLayoutState, revision: number) => void,
    ): () => void
    splitTabs(
      anchorTab: BrowserShellElectronWebContentsRef,
      targetTab: BrowserShellElectronWebContentsRef,
      options?: { direction?: BrowserShellElectronWebContentsTabSplitDirection; size?: number },
    ): BrowserShellElectronWebContentsTabLayoutState
    moveSplitTab(
      tab: BrowserShellElectronWebContentsRef,
      options?: { direction?: BrowserShellElectronWebContentsSplitTabMoveDirection },
    ): BrowserShellElectronWebContentsMoveSplitTabResult
    splitTabWithNewTab(
      anchorTab: BrowserShellElectronWebContentsRef,
      createOptions?: BrowserShellElectronWebContentsCreateTabOptions,
      options?: { direction?: BrowserShellElectronWebContentsTabSplitDirection; size?: number },
    ): BrowserShellElectronWebContentsSplitTabWithNewTabResult
    unsplitTab(
      tab: BrowserShellElectronWebContentsRef,
      options?: { closeEmptyWindow?: boolean },
    ): BrowserShellElectronWebContentsTabLayoutState
    setSplitSizes(
      splitId: string,
      sizes: readonly number[],
      anchor?: BrowserShellElectronWebContentsRef,
    ): BrowserShellElectronWebContentsTabLayoutState
    groupTabs(
      tabs: ReadonlyArray<BrowserShellElectronWebContentsRef>,
      options?: BrowserShellElectronWebContentsTabGroupOptions,
    ): number
    ungroupTabs(tabs: ReadonlyArray<BrowserShellElectronWebContentsRef>): boolean
    setTabPinned(
      tab: BrowserShellElectronWebContentsRef,
      pinned: boolean,
      options?: BrowserShellElectronWebContentsSetTabPinnedOptions,
    ): boolean
    getTabGroups(anchor?: BrowserShellElectronWebContentsRef): Array<{
      id: number
      groupId: number
      windowId: number
      index?: number
      collapsed: boolean
      color: string
      title?: string
      shared: boolean
      metadata?: unknown
    }>
    updateTabGroup(
      groupId: number,
      properties: { collapsed?: boolean; color?: string; title?: string; metadata?: unknown },
      anchor?: BrowserShellElectronWebContentsRef,
    ): {
      id: number
      groupId: number
      windowId: number
      index?: number
      collapsed: boolean
      color: string
      title?: string
      shared: boolean
      metadata?: unknown
    }
    updateTabGroupMetadata(
      groupId: number,
      metadata: unknown,
      options?: {
        anchor?: BrowserShellElectronWebContentsRef
        cause?: BrowserShellElectronWebContentsCurrentWindowOperationCauseInput
        expectedRevision?: number
      },
    ): BrowserShellElectronWebContentsUpdateTabGroupMetadataResult
    moveTabGroup(
      groupId: number,
      index: number,
      anchor?: BrowserShellElectronWebContentsRef,
    ): {
      id: number
      groupId: number
      windowId: number
      index?: number
      collapsed: boolean
      color: string
      title?: string
      shared: boolean
      metadata?: unknown
    }
    moveTabGroupToCurrentWindow(
      groupId: number,
      options?: BrowserShellElectronWebContentsMoveTabGroupToCurrentWindowOptions,
    ): BrowserShellElectronWebContentsMoveTabGroupToCurrentWindowResult
    moveTabGroupToWindow(
      groupId: number,
      options?: BrowserShellElectronWebContentsMoveTabGroupToCurrentWindowOptions,
    ): BrowserShellElectronWebContentsMoveTabGroupToCurrentWindowResult
    deleteTabGroup(
      groupId: number,
      anchor?: BrowserShellElectronWebContentsRef,
    ): boolean
  }

  interface ElectronWebContentsViewport {
    readonly boundWebContentsId: number | null
    bind(webContents: BrowserShellElectronWebContentsRef): Promise<{
      success: boolean
      error: string
      previousWebContentsId: number
      frameSinkIdValid: boolean
      localSurfaceIdValid: boolean
      retainedFramePreviewAvailable: boolean
      retainedFramePreviewShown: boolean
      nativeBindMs: number
      nativeAttachViewMs: number
      bindRoundTripMs: number
    }>
    unbind(): void
    setBounds(bounds: { x: number; y: number; width: number; height: number }): void
    setCornerRadii(radii?: {
      topLeft?: number
      topRight?: number
      bottomRight?: number
      bottomLeft?: number
    }): void
    setVisible(visible: boolean): void
    setEventCallback(callback: ((event: { type: string; [key: string]: unknown }) => void) | null): void
    focus(): void
    blur(): void
    destroy(): void
  }

  interface ContentViewElement extends HTMLElement {
    src?: string
    partition?: string
    preload?: string
    useragent?: string
    browserLogo?: string
    browserName?: string
    devToolsOpened?: boolean
    readonly webContents?: ElectronWebContents
    bindWebContents(webContents: ElectronWebContents): Promise<void>
    unbindWebContents(): Promise<void>
    /**
     * Flushes the native viewport bounds from the effective rectangle.
     */
    syncViewportRect?(): boolean
    setViewportRectOverride?(rect: {
      x: number
      y: number
      width: number
      height: number
    } | null): boolean
    setFirstMouseBehavior?(mode: ContentViewFirstMouseBehavior): ContentViewFirstMouseBehavior
    getFirstMouseBehavior?(): ContentViewFirstMouseBehavior
    send?(channel: string, payload?: unknown): void
    getBoundWebContentsId?(): number | undefined
    focusGuest?(): boolean
    whenReady?(): Promise<void>
    loadURL(url: string): Promise<void>
    reload(): void
    reloadIgnoringCache?(): void
    stop(): void
    goBack(): void
    goForward(): void
    getURL(): string
    getTitle(): string
    getWebContentsId(): number
    getZoomFactor?(): number
    setZoomFactor?(factor: number): void
    getZoomLevel?(): number
    setZoomLevel?(level: number): void
    openDevTools(options?: { mode?: 'right' | 'bottom' | 'detach' | 'undocked'; activate?: boolean; title?: string }): void
    closeDevTools(): void
    send(channel: string, ...args: unknown[]): void
    sendToInternalPage(channel: string, payload?: unknown): void
    executeJavaScript<T = unknown>(code: string, expectedDocumentId?: string, options?: { userGesture?: boolean }): Promise<T>
    observeState(callback: (state: ElectronWebContentsObservedState) => void): () => void
    capturePage(rect?: { x: number; y: number; width: number; height: number }): Promise<Uint8Array | null>
    navigation: { classifyInput(query: string): Promise<unknown> }
    cookies: { clear(opts: { url: string }): Promise<void> }
    storage: { clearAll(): Promise<void> }
    print?: {
      openPreview(): Promise<boolean>
    }
    contentSettings: {
      get(type: string, url: string): Promise<unknown>
      set(type: string, pattern: string, value: string): Promise<void>
    }
  }

  interface ContentViewInternalPageReadyEvent extends Event {
    page?: { pattern?: string }
  }

  type ContentViewState = ElectronWebContentsObservedState

  interface ContentViewDomReadyEvent extends Event {
    webContentsId?: number
  }

  interface ContentViewDidNavigateEvent extends Event {
    url?: string
    isMainFrame?: boolean
    webContentsId?: number
  }

  interface ContentViewInternalPageMessageEvent extends Event {
    channel: string
    args: unknown
  }

  interface Window {
    webContents?: ElectronWebContentsNamespace
    __browserShellExtensionActionIconUrls?: Map<string, string>
    browserShell: {
      rampartPreview?: {
        getState(): { enabled: boolean; generation: number }
        onChanged(callback: (state: { enabled: boolean; generation: number }) => void): () => void
      }
      sentryDiagnostics: import('@shared/observability/sentry-diagnostics').SentryDiagnosticBridge
      updateChooserDialog: (promptId: string, request: import('@shared/choosers/contracts').BrowserShellChooserDialogRequest) => Promise<boolean>
      automation: {
        onRequest: (
          callback: (request: import('@sandbox-technologies/radius-cli/protocol').RadiusAutomationRendererRequest) => void,
        ) => () => void
        respond: (
          response: import('@sandbox-technologies/radius-cli/protocol').RadiusAutomationRendererResponse,
        ) => void
        publish: (
          event: import('@sandbox-technologies/radius-cli/protocol').RadiusAutomationEventInput,
        ) => void
      }
      platform: {
        os: NodeJS.Platform
        macOSMajorVersion: number | null
      }
      productAnalytics?: {
        capture: ProductAnalyticsCapture
      }
      debugLog: (payload: {
        runId: string
        hypothesisId: string
        location: string
        message: string
        data: Record<string, unknown>
      }) => Promise<boolean>
      onSidebarDragDebugMarker: (
        callback: (event: import('@shared/tabs/sidebar-drag-debug').SidebarDragDebugMarkerEvent) => void,
      ) => () => void
      /**
       * Resolve a dropped/picked File to its absolute filesystem path via
       * webUtils.getPathForFile. Optional: absent when the page runs against
       * a stale preload that predates the helper.
       */
      getPathForFile?: (file: File) => string
      beginTabTearOutPreview: (request: BeginTearOutPreviewRequest) => Promise<BeginTearOutPreviewResponse>
      beginTabTearOutLift: (request: BeginTearOutPreviewLiftRequest) => Promise<boolean>
      returnTabTearOutToDockedReplica: (request: ReturnTearOutToDockedReplicaRequest) => Promise<boolean>
      consumePendingTabTearOut: () => Promise<PendingTearOutAdoption | null>
      openPagePopupWindow: (
        request: BrowserShellOpenPagePopupWindowRequest,
      ) => Promise<BrowserShellOpenPagePopupWindowResponse>
      openBrowserWindowForTest: () => Promise<BrowserShellOpenPagePopupWindowResponse>
      hasPendingTabTearOut: () => boolean
      cancelTabTearOutPreview: (request: CancelTearOutPreviewRequest) => Promise<void>
      getTabTearOutSplitIntent: (request: GetTearOutSplitIntentRequest) => Promise<'left' | 'right' | null>
      commitTabTearOut: (request: CommitTearOutPreviewRequest) => Promise<void>
      markTabTearOutTargetAdopted: (request: TargetTearOutAdoptedRequest) => Promise<void>
      markTabTearOutTargetFailed: (request: TargetTearOutAdoptedRequest) => Promise<boolean>
      onTabTearOutPendingAdoption: (callback: (payload: { previewSessionId: string }) => void) => () => void
      publishTearOutTargetBarLayout: (request: TearOutTargetBarLayoutRequest) => void
      performTearOutHapticFeedback: (pattern: TearOutHapticPattern) => void
      onTearOutTargetHoverEnter: (
        callback: (event: TearOutTargetHoverEnterEvent) => void,
      ) => () => void
      onTearOutTargetHoverUpdate: (
        callback: (event: TearOutTargetHoverUpdateEvent) => void,
      ) => () => void
      onTearOutTargetHoverLeave: (
        callback: (event: TearOutTargetHoverLeaveEvent) => void,
      ) => () => void
      onTearOutTargetCommit: (
        callback: (event: TearOutTargetCommitEvent) => void,
      ) => () => void
      onTearOutSourceHoverState: (
        callback: (event: TearOutSourceHoverStateEvent) => void,
      ) => () => void
      updateTabTearOutPreview: (request: UpdateTearOutPreviewRequest) => Promise<void>
      getTabTearOutDebugConfig: () => Promise<TabTearOutDebugConfig>
      updateTabTearOutDebugConfig: (
        patch: DeepPartial<TabTearOutDebugConfig>,
      ) => Promise<TabTearOutDebugConfig>
      resetTabTearOutDebugConfig: () => Promise<TabTearOutDebugConfig>
      getTabTearOutDebugRuns: () => Promise<ParsedTabTearOutProbeRun[]>
      getTabTearOutDebugExport: (
        format: TabTearOutDebugExportFormat,
      ) => Promise<string>

      startTabSwitcher: (request: TabSwitcherStartRequest) => Promise<boolean>
      updateTabSwitcher: (request: TabSwitcherUpdateRequest) => Promise<boolean>
      setTabSwitcherIndex: (request: TabSwitcherSetIndexRequest) => Promise<boolean>
      endTabSwitcher: (request: TabSwitcherEndRequest) => Promise<boolean>
      resolveTabSwitcherFavicon: (url: string) => Promise<string | null>
      resolveChatApplicationIcon: (request: {
        applicationId?: string
        applicationName?: string
      }) => Promise<string | null>
      onTabSwitcherInput: (callback: (event: TabSwitcherInputEvent) => void) => () => void

      onBrowserShortcut: (callback: (event: BrowserShortcutTriggerEvent) => void) => () => void
      runBrowserShortcut: (
        id: BrowserShortcutId,
        options?: { source?: 'keyboard' | 'menu'; targetTabId?: number | null },
      ) => Promise<boolean>
      closeNativeActiveTabFast?: (
        request: NativeActiveTabCloseFastRequest,
      ) => Promise<NativeActiveTabCloseFastResult>
      onNativeActiveTabCloseCommitted?: (
        callback: (payload: NativeActiveTabCloseCommittedPayload) => void,
      ) => () => void
      onNewTabAddressBarFocusRequested?: (
        callback: (payload: import('@shared/tabs/new-tab-focus').NewTabAddressBarFocusRequest) => void,
      ) => () => void
      getKeybindingsSnapshot: () => Promise<BrowserKeybindingsSnapshot>
      setKeybinding: (commandId: BrowserShortcutId, accelerator: string | null) => Promise<BrowserKeybindingsSnapshot>
      resetKeybinding: (commandId: BrowserShortcutId) => Promise<BrowserKeybindingsSnapshot>
      resetAllKeybindings: () => Promise<BrowserKeybindingsSnapshot>
      setKeybindingConflictPolicy: (
        commandId: BrowserShortcutId,
        policy: BrowserShortcutConflictPolicy,
      ) => Promise<BrowserKeybindingsSnapshot>
      onKeybindingsUpdated: (callback: (snapshot: BrowserKeybindingsSnapshot) => void) => () => void
      getContentViewKeybindingsPreloadPath: () => string
      warmNewtabSurface?: {
        isDisabled?: () => boolean
        stagePresentationSeedSync?: (presentationSeed: NewtabPresentationSeed) => boolean
        notifyAvailability?: (payload: {
          ready: boolean
          webContentsId?: number
          presentationSeed?: NewtabPresentationSeed
        }) => void
        onPromotionRejected?: (
          callback: (payload: { webContentsId: number }) => void,
        ) => () => void
        onBurstStarted?: (
          callback: (payload: { requestId: string }) => void,
        ) => () => void
        onBurstSettled?: (
          callback: (payload: { requestId: string }) => void,
        ) => () => void
      }
      setBrowserTabShortcutFocus?: (state: BrowserTabShortcutFocusState) => void
      focusBrowserShellHost: () => Promise<boolean>
      focusBrowserShellWindowForTest: () => Promise<boolean>
      isBrowserShellWindowFocusedForTest: () => Promise<boolean>
      showFindInPage: (request: FindInPageShowRequest) => Promise<boolean>
      updateFindInPage: (request: FindInPageUpdateRequest) => Promise<boolean>
      hideFindInPage: (request: FindInPageHideRequest) => Promise<boolean>
      onFindInPageEvent: (callback: (event: FindInPageNativeEvent) => void) => () => void

      openSettings: (options?: SettingsWindowShowOptions) => Promise<void>
      getDefaultBrowserStatus: () => Promise<import('@shared/default-browser/contracts').DefaultBrowserStatus>
      setDefaultBrowser: () => Promise<import('@shared/default-browser/contracts').SetDefaultBrowserResponse>
      openPwaAppWindow: (request: PwaOpenAppWindowRequest) => Promise<PwaOpenAppWindowResponse>
      confirmOpenPwaAppWindow: (request: PwaConfirmOpenAppWindowRequest) => Promise<PwaConfirmOpenAppWindowResponse>
      confirmInstallPwa: (request: PwaConfirmInstallRequest) => Promise<PwaConfirmInstallResponse>
      confirmInstallExtension: (
        request: BrowserShellExtensionInstallConfirmRequest,
      ) => Promise<BrowserShellExtensionInstallConfirmResponse>
      getExtensionBrowserDisplayName: () => Promise<BrowserShellExtensionBrowserDisplayNameResponse>
      openPrivateWindow: (
        request?: BrowserShellOpenPrivateWindowRequest,
      ) => Promise<BrowserShellOpenPrivateWindowResponse>
      closePrivateWindows: () => Promise<BrowserShellClosePrivateWindowsResponse>
      contentBlocking: {
        getSiteState: (
          request: BrowserShellContentBlockingSiteRequest,
        ) => Promise<BrowserShellContentBlockingSiteState>
        setSiteEnabled: (
          request: BrowserShellContentBlockingSetSiteEnabledRequest,
        ) => Promise<BrowserShellContentBlockingSiteState>
      }
      getPwaWindowContext: () => Promise<PwaWindowContext>
      openDevToolsWindow: (request: DevToolsWindowRequest) => Promise<DevToolsWindowResponse>
      closeDevToolsWindow: (request: DevToolsWindowRequest) => Promise<boolean>
      getSettingsPreferences: () => Promise<Record<string, unknown>>
      getSettingsPreferencesSync: () => Record<string, unknown> | null
      updateSettingsPreferences: (updates: Record<string, unknown>) => Promise<Record<string, unknown>>
      setDefaultChatModel: (model: string) => Promise<Record<string, unknown>>
      recordChatRuntimeUse: (payload: {
        projectPath: string | null
        selection: import('@shared/chat/last-used-runtime').ChatLastUsedRuntime
      }) => Promise<Record<string, unknown>>
      setDefaultChatEffort: (effort: PiCodexIntelligenceLevel) => Promise<Record<string, unknown>>
      setDefaultChatPermissions: (permissionMode: BrowserShellPermissionMode) => Promise<Record<string, unknown>>
      setTrafficLightsVisible: (visible: boolean) => Promise<boolean>
      getWindowFullscreenState: () => Promise<boolean>
      onWindowFullscreenChanged: (callback: (fullscreen: boolean) => void) => () => void
      onSettingsPreferencesUpdated: (callback: (preferences: Record<string, unknown>) => void) => () => void
      showAuthDialog: (
        request: BrowserShellAuthDialogRequest,
      ) => Promise<BrowserShellAuthDialogResponse>
      dialogPlayground: {
        // Merged view of two surfaces: the host preload requires the owner tab
        // (DialogPlaygroundHostApi); the playground page omits it and the trusted
        // host adds it (DialogPlaygroundPageApi). Both live in @shared/dialogs/playground.
        show: (request: DialogPlaygroundRequest & { ownerBrowserTabId?: number }) => Promise<DialogPlaygroundResult>
        cancel: (request?: { ownerBrowserTabId: number }) => Promise<boolean>
      }
      showJavaScriptDialog: (
        request: BrowserShellJavaScriptDialogRequest,
      ) => Promise<BrowserShellJavaScriptDialogResponse>
      updateJavaScriptDialogBounds: (
        request: BrowserShellJavaScriptDialogBoundsUpdate,
      ) => void
      onJavaScriptDialogFocusOwner: (
        callback: (request: BrowserShellJavaScriptDialogFocusOwnerRequest) => void,
      ) => () => void
      showChooserDialog: (
        request: BrowserShellChooserDialogRequest,
      ) => Promise<BrowserShellChooserDialogResponse>
      hideChooserDialog: (promptId: string) => Promise<boolean>
      showFileDialog: (
        request: BrowserShellFileDialogRequest,
      ) => Promise<BrowserShellFileDialogResponse>
      showExternalProtocolDialog: (
        request: ExternalProtocolDialogRequest,
      ) => Promise<ExternalProtocolDialogResponse>
      showProtocolHandlerPickerDialog: (
        request: ProtocolHandlerPickerDialogRequest,
      ) => Promise<ProtocolHandlerPickerDialogResponse>
      showRepostFormDialog: (
        request: RepostFormDialogRequest,
      ) => Promise<RepostFormDialogResponse>
      showSecurityInterstitial: (
        request: BrowserShellSecurityInterstitialRequest,
      ) => Promise<BrowserShellSecurityInterstitialResponse>
      showTranslationOffer: (
        request: TranslationShowOfferRequest,
      ) => Promise<TranslationShowOfferResponse>
      showTranslationSelectionResult: (result: TranslationSelectionResult) => Promise<void>
      nativeBrowser: {
        getTabsSnapshot: () => Promise<NativeBrowserTabsSnapshot>
        onTabsChanged: (callback: (snapshot: NativeBrowserTabsSnapshot) => void) => () => void
        setActive: (request: NativeBrowserTabMutation) => Promise<unknown>
        setPinned: (request: NativeBrowserTabBooleanMutation) => Promise<unknown>
        setMuted: (request: NativeBrowserTabBooleanMutation) => Promise<unknown>
        setHighlighted: (request: NativeBrowserTabBooleanMutation) => Promise<unknown>
        setFrozen: (request: NativeBrowserTabBooleanMutation) => Promise<unknown>
        setAutoDiscardable: (request: NativeBrowserTabBooleanMutation) => Promise<unknown>
        move: (request: NativeBrowserTabMoveRequest) => Promise<unknown>
        close: (request: NativeBrowserTabMutation) => Promise<boolean>
        duplicate: (request: NativeBrowserTabMutation) => Promise<unknown>
        navigate: (request: NativeBrowserTabNavigateRequest) => Promise<unknown>
        reload: (request: NativeBrowserTabReloadRequest) => Promise<unknown>
        goBack: (request: NativeBrowserTabMutation) => Promise<unknown>
        goForward: (request: NativeBrowserTabMutation) => Promise<unknown>
        stop: (request: NativeBrowserTabMutation) => Promise<unknown>
        groupTabs: (request: NativeBrowserGroupTabsRequest) => Promise<unknown>
        ungroupTabs: (request: NativeBrowserUngroupTabsRequest) => Promise<boolean>
        updateGroup: (request: NativeBrowserUpdateGroupRequest) => Promise<unknown>
        moveGroup: (request: NativeBrowserMoveGroupRequest) => Promise<unknown>
        getSession: () => Promise<unknown>
        getSessionWindow: (request?: NativeBrowserSessionWindowRequest) => Promise<unknown>
        getSessionWindows: () => Promise<unknown>
        setSessionWindow: (request: NativeBrowserSetSessionWindowRequest) => Promise<unknown>
        getRecentlyClosed: () => Promise<unknown>
        getSavedGroups: () => Promise<unknown[]>
        saveGroup: (groupId: number) => Promise<unknown>
        openSavedGroup: (request: NativeBrowserOpenSavedGroupRequest) => Promise<unknown>
        removeSavedGroup: (request: NativeBrowserSavedGroupRequest) => Promise<boolean>
        getCredentialSuggestions: (
          request: NativeBrowserCredentialSuggestionsRequest,
        ) => Promise<NativeBrowserCredentialSuggestionsResponse>
        chooseCredential: (
          request: NativeBrowserCredentialChooseRequest,
        ) => Promise<NativeBrowserCredentialChooseResponse>
        fillCredential: (
          request: NativeBrowserCredentialFillRequest,
        ) => Promise<NativeBrowserCredentialFillResponse>
      }
      extensions: {
        list: () => Promise<unknown[]>
        load: (request: BrowserShellExtensionLoadRequest) => Promise<unknown>
        remove: (request: BrowserShellExtensionRemoveRequest) => Promise<boolean>
        getActions: (request?: BrowserShellExtensionTabScopedRequest) => Promise<unknown[]>
        executeAction: (request: BrowserShellExtensionExecuteActionRequest) => Promise<unknown>
        getCommands: (request?: BrowserShellExtensionTabScopedRequest) => Promise<unknown[]>
        executeCommand: (request: BrowserShellExtensionExecuteCommandRequest) => Promise<unknown>
        getIncognitoAccess: () => Promise<unknown[]>
        setIncognitoAccess: (request: BrowserShellExtensionSetIncognitoAccessRequest) => Promise<boolean>
        onChanged: (callback: (payload: unknown) => void) => () => void
        onActionUpdated: (callback: (payload: unknown) => void) => () => void
        onCommandUpdated: (callback: (payload: unknown) => void) => () => void
        onCommandShortcutSuspensionChanged: (callback: (payload: unknown) => void) => () => void
      }
      extensionActions: {
        list: (
          request: BrowserShellExtensionActionListRequest,
        ) => Promise<BrowserShellExtensionActionListResponse>
        execute: (
          request: BrowserShellExtensionActionExecuteRequest,
        ) => Promise<BrowserShellExtensionActionExecuteResponse>
        showPopup: (
          request: BrowserShellExtensionActionShowPopupRequest,
        ) => Promise<BrowserShellExtensionActionShowPopupResponse>
        hidePopup: (
          request?: BrowserShellExtensionActionHidePopupRequest,
        ) => Promise<boolean>
        inspectPopup: (
          request?: BrowserShellExtensionActionInspectPopupRequest,
        ) => Promise<BrowserShellExtensionActionInspectPopupResponse>
        setPinned: (
          request: BrowserShellExtensionActionSetPinnedRequest,
        ) => Promise<BrowserShellExtensionActionSetPinnedResponse>
        showMenu: (
          request: BrowserShellExtensionActionMenuShowRequest,
        ) => Promise<BrowserShellExtensionActionMenuShowResponse>
        showContextMenu: (
          request: BrowserShellExtensionActionContextMenuShowRequest,
        ) => Promise<BrowserShellExtensionActionContextMenuShowResponse>
        onChanged: (
          callback: (event: BrowserShellExtensionActionsChangedEvent) => void,
        ) => () => void
        onPopupClosed: (
          callback: (event: BrowserShellExtensionActionPopupClosedEvent) => void,
        ) => () => void
      }
      print: {
        tab: (request: BrowserShellPrintTabRequest) => Promise<BrowserShellPrintTabResponse>
        tabToPdf: (request: BrowserShellPrintTabToPdfRequest) => Promise<BrowserShellPrintTabToPdfResponse>
      }
      showPrintPreviewSurface: (
        request: PrintPreviewShowSurfaceRequest,
      ) => Promise<PrintPreviewShowSurfaceResponse>
      closePrintPreviewSurface: (
        request?: PrintPreviewCloseSurfaceRequest,
      ) => Promise<boolean>
      updates: {
        getState: () => Promise<BrowserShellUpdateState>
        check: () => Promise<BrowserShellUpdateActionResult>
        download: () => Promise<BrowserShellUpdateActionResult>
        install: () => Promise<BrowserShellUpdateActionResult>
        setChannel: (channel: DesktopUpdateChannel) => Promise<BrowserShellUpdateActionResult>
        onState: (callback: (state: BrowserShellUpdateState) => void) => () => void
      }

      showPermissionPopover: (
        request: PermissionPopoverRequest,
      ) => Promise<PermissionPopoverDecision>
      hidePermissionPopover: () => Promise<boolean>

      showBookmarkPopover: (
        request: BookmarkPopoverShowRequest,
      ) => Promise<BookmarkPopoverShowResponse>
      hideBookmarkPopover: (request: BookmarkPopoverHideRequest) => Promise<boolean>
      showBookmarkContextMenu: (
        request: BookmarkContextMenuShowRequest,
      ) => Promise<BookmarkContextMenuShowResponse>
      showBookmarkAddressDialog: (
        request: BookmarkAddressDialogShowRequest,
      ) => Promise<BookmarkAddressDialogShowResponse>
      showBookmarkNewFolderDialog: () => Promise<BookmarkNewFolderDialogShowResponse>
      showBookmarkBarContextMenu: (
        request: BookmarkBarContextMenuShowRequest,
      ) => Promise<BookmarkBarContextMenuShowResponse>
      showBookmarkFolderMenu: (
        request: BookmarkFolderMenuShowRequest,
      ) => Promise<BookmarkFolderMenuShowResponse>
      showBookmarkOverflowMenu: (
        request: BookmarkOverflowMenuShowRequest,
      ) => Promise<BookmarkOverflowMenuShowResponse>
      hideBookmarkOverflowMenu: () => Promise<boolean>

      showSiteMenu: (request: SiteMenuShowRequest) => Promise<SiteMenuShowResponse>
      showSiteCertificatePanel: (
        request: SiteMenuShowCertificateRequest,
      ) => Promise<SiteMenuShowCertificateResponse>
      showNavigationHistoryMenu: (
        request: NavigationHistoryMenuShowRequest,
      ) => Promise<NavigationHistoryMenuShowResponse>

      showTabSearchPopover: (
        request: TabSearchPopoverShowRequest,
      ) => Promise<TabSearchPopoverShowResponse>
      showTabContextMenu: (
        request: TabContextMenuShowRequest,
      ) => Promise<TabContextMenuShowResponse>
      consumeInitialTabSession: () => BrowserShellTabSessionSnapshot | null
      loadTabSession: () => Promise<BrowserShellTabSessionSnapshot | null>
      saveTabSession: (snapshot: BrowserShellTabSessionSnapshot) => Promise<boolean>
      onFlushTabSession: (callback: (requestId: string) => void) => () => void
      completeTabSessionFlush: (requestId: string, ok: boolean, declineReason?: string) => void
      recordRecentlyClosedTab: (
        request: BrowserShellRecentlyClosedTabRecordRequest,
      ) => Promise<BrowserShellRecentlyClosedTabEntry | null>
      recordRecentlyClosedTabGroup: (
        request: BrowserShellRecentlyClosedTabGroupRecordRequest,
      ) => Promise<BrowserShellRecentlyClosedTabGroupEntry | null>
      listRecentlyClosedTabs: (
        request?: BrowserShellRecentlyClosedTabsListRequest,
      ) => Promise<BrowserShellRecentlyClosedTabsSnapshot>
      clearRecentlyClosedTabs: () => Promise<BrowserShellRecentlyClosedTabsSnapshot>
      removeRecentlyClosedEntry: (
        request: BrowserShellRecentlyClosedEntryRemoveRequest,
      ) => Promise<BrowserShellRecentlyClosedTabsSnapshot>
      restoreRecentlyClosedWindow: (
        request: BrowserShellRecentlyClosedWindowRestoreRequest,
      ) => Promise<BrowserShellRecentlyClosedWindowRestoreResponse>
      listSavedTabGroups: (
        request?: BrowserShellSavedTabGroupsListRequest,
      ) => Promise<BrowserShellSavedTabGroup[]>
      ensureSavedTabGroup: (
        request: BrowserShellSavedTabGroupEnsureRequest,
      ) => Promise<BrowserShellSavedTabGroup | null>
      saveTabGroup: (
        request: BrowserShellSavedTabGroupSaveRequest,
      ) => Promise<BrowserShellSavedTabGroup | null>
      openSavedTabGroup: (
        request: BrowserShellSavedTabGroupOpenRequest,
      ) => Promise<BrowserShellSavedTabGroupOpenResponse>
      removeSavedTabGroup: (
        request: BrowserShellSavedTabGroupRemoveRequest,
      ) => Promise<BrowserShellSavedTabGroupRemoveResponse>
      hideTabSearchPopover: (request: TabSearchPopoverHideRequest) => Promise<boolean>
      showSplitWithTabMenu: (
        request: SplitWithTabMenuShowRequest,
      ) => Promise<SplitWithTabMenuShowResponse>
      hideSplitWithTabMenu: (request: SplitWithTabMenuHideRequest) => Promise<boolean>
      showSidebarOverlay: (request: SidebarOverlayShowRequest) => Promise<boolean>
      hideSidebarOverlay: (promptId: string) => Promise<boolean>
      onSidebarOverlayIntent: (
        callback: (event: SidebarOverlayIntentEvent) => void,
      ) => () => void
      windowSession: import('../shared/browser-runtime/window-session').WindowSessionTransport
      showNativeBrowserShell: (state: NativeBrowserShellState) => Promise<boolean>
      updateNativeBrowserShell: (state: NativeBrowserShellState) => Promise<boolean>
      acknowledgeNativeBrowserShellCommand: (result: NativeBrowserShellCommandResult) => Promise<boolean>
      hideNativeBrowserShell: (shellId: string) => Promise<boolean>
      getNativeBrowserShellViewportDiagnosticsForTest: (
        webContentsId: number,
      ) => Promise<NativeBrowserShellViewportDiagnostics | null>
      onNativeBrowserShellViewportsReady: (
        callback: (receipt: NativeBrowserShellViewportsReady) => void,
      ) => () => void
      onNativeBrowserShellIntent: (
        callback: (intent: NativeBrowserShellIntent) => void,
      ) => () => void
      showOmnibarOverlay: (
        request: OmnibarOverlayShowRequest,
      ) => Promise<OmnibarOverlayShowResponse>
      isOmnibarOverlayAvailable: () => boolean | Promise<boolean>
      updateOmnibarOverlay: (request: OmnibarOverlayUpdateRequest) => Promise<boolean>
      hideOmnibarOverlay: (request: OmnibarOverlayHideRequest) => Promise<boolean>
      getNativeOmnibarDiagnosticsForTest: (
        promptId: string,
      ) => Promise<NativeOmnibarDiagnostics | null>
      replaceNativeOmnibarTextForTest: (
        promptId: string,
        value: string,
      ) => Promise<boolean>
      onOmnibarOverlayInput: (
        callback: (event: OmnibarOverlayInputEvent) => void,
      ) => () => void
      beginWindowDrag: (request: WindowDragBeginRequest) => Promise<boolean>
      onTabSearchHoverPreview: (
        callback: (event: TabSearchHoverPreviewEvent) => void,
      ) => () => void

      showTabHoverCard: (request: TabHoverCardShowRequest) => Promise<boolean>
      updateTabHoverCard: (request: TabHoverCardUpdateRequest) => Promise<boolean>
      hideTabHoverCard: (request: TabHoverCardHideRequest) => Promise<boolean>
      onTabHoverCardButton: (
        callback: (event: TabHoverCardButtonEvent) => void,
      ) => () => void
      onTabHoverCardHover: (
        callback: (event: TabHoverCardHoverEvent) => void,
      ) => () => void

      onOpenUrlInTab: (callback: (request: OpenUrlInTabRequest) => void) => () => void
      isTestBridgeEnabled: boolean

      downloads: {
        list: () => Promise<DownloadsListResponse>
        cancel: (id: string) => Promise<DownloadActionResponse>
        pause: (id: string) => Promise<DownloadActionResponse>
        resume: (id: string) => Promise<DownloadActionResponse>
        showInFolder: (id: string) => Promise<DownloadActionResponse>
        open: (id: string) => Promise<DownloadActionResponse>
        remove: (id: string) => Promise<DownloadActionResponse>
        clear: () => Promise<DownloadsClearResponse>
        getFileIcon: (id: string) => Promise<string | null>
        showNativePopover: (
          anchorX: number,
          anchorY: number,
          browserSurface?: DownloadsBrowserSurface,
        ) => Promise<DownloadsShowNativePopoverResponse>
        closeNativePopover: () => Promise<DownloadActionResponse>
        showWarning: (request: DownloadsShowWarningRequest) => Promise<DownloadsShowWarningResponse>
        isNativeAvailable: () => Promise<boolean>
        getTestActionLog: () => Promise<DownloadTestActionLogEntry[]>
        clearTestActionLog: () => Promise<void>
        onDownloadUpdated: (callback: (download: DownloadRecord) => void) => () => void
        onDownloadRemoved: (callback: (payload: { id: string }) => void) => () => void
        onDownloadEvent: (callback: (payload: DownloadsEventPayload) => void) => () => void
        onNativeCleared: (callback: () => void) => () => void
        onNativeViewAll: (callback: () => void) => () => void
        onNativePopoverClosed: (callback: () => void) => () => void
      }

      tooltip: {
        show: (request: NativeTooltipShowRequest) => Promise<boolean>
        hide: (request: NativeTooltipHideRequest) => Promise<boolean>
      }

      passwordSavePrompt: {
        onOwnerDeparture: (callback: () => void) => () => void
        show: (request: PasswordSavePromptShowRequest) => Promise<PasswordSavePromptDecision>
        hide: (request: PasswordSavePromptHideRequest) => Promise<boolean>
        isNativeAvailable: () => Promise<boolean>
      }

      browserHarnessCursor: {
        onMove: (
          callback: (event: BrowserHarnessCursorMoveEvent) => void,
        ) => () => void
        onHide: (
          callback: (event: BrowserHarnessCursorHideEvent) => void,
        ) => () => void
        ack: (payload: BrowserHarnessCursorAck) => void
        moveNative: (request: BrowserHarnessCursorNativeMoveRequest) => Promise<boolean>
        hideNative: (request: BrowserHarnessCursorNativeHideRequest) => Promise<boolean>
      }

      /** Downscaled frames of the tab a chat's agent is driving (see preview-contracts). */
      browserHarnessPreview?: {
        /** Host-only query; the page bridge stamps its own WebContents id. */
        queryVisibility?: (request: import('@shared/browser-harness/preview-contracts').BrowserHarnessPreviewResumeRequest & { chatWebContentsId: number }) => Promise<import('@shared/browser-harness/preview-contracts').BrowserHarnessPreviewResumeResponse | null>
        /** Present only on full-page chat, never the sidechat host. */
        resumeVisibility?: (request: import('@shared/browser-harness/preview-contracts').BrowserHarnessPreviewResumeRequest) => Promise<import('@shared/browser-harness/preview-contracts').BrowserHarnessPreviewResumeResponse | null>
        onFrame: (
          callback: (event: BrowserHarnessPreviewFrame) => void,
        ) => () => void
        onEnd: (
          callback: (event: BrowserHarnessPreviewEnd) => void,
        ) => () => void
        /** A previewed tab came on screen or left it between screenshots. */
        onVisibility?: (
          callback: (event: BrowserHarnessPreviewVisibility) => void,
        ) => () => void
        /** Full-page chat only: ask the host to bring the previewed tab to the front. */
        focusTarget?: (webContentsId: number) => Promise<boolean>
      }

      /** Cloud Mac VM lifecycle, TURN credentials, and WebRTC signaling (see viewer-contracts). */
      cloudVms?: {
        list: () => Promise<import('@shared/cloud-agents/viewer-contracts').CloudVmSummary[]>
        listMachines: () => Promise<import('@shared/cloud-agents/viewer-contracts').CloudMachinesSnapshot>
        create: (input: { name?: string; identityTier?: 'agent_only' | 'subset' | 'full' }) => Promise<import('@shared/cloud-agents/viewer-contracts').CloudVmSummary | null>
        wake: (vmId: string) => Promise<boolean>
        stop: (vmId: string) => Promise<boolean>
        delete: (vmId: string) => Promise<boolean>
        getHealth: (vmId: string) => Promise<import('@shared/cloud-agents/viewer-contracts').CloudVmHealthResult>
        getConversationMachine: (conversationId: string) => Promise<import('@shared/cloud-agents/viewer-contracts').ConversationMachineState>
        setInitialMachine: (input: {
          conversationId: string
          kind: 'local' | 'other-mac' | 'cloud-mac'
          name?: string
          target?: string
          vmId?: string
        }) => Promise<import('@shared/cloud-agents/viewer-contracts').ConversationMachineState>
        getTurnCredentials: (vmId: string) => Promise<import('@shared/cloud-agents/viewer-contracts').CloudVmTurnCredentialsResult>
        openWebRtcOffer: (input: { vmId: string; sdp: string }) => Promise<import('@shared/cloud-agents/viewer-contracts').CloudVmWebRtcOfferResult>
        sendWebRtcIce: (input: { sessionId: string; candidate: Record<string, unknown> }) => Promise<boolean>
        closeWebRtcSession: (sessionId: string) => Promise<boolean>
        launchGuestRadius: (vmId: string) => Promise<boolean>
        getSession: (conversationId: string) => Promise<import('@shared/cloud-agents/viewer-contracts').CloudVmViewerSession | null>
        attachConversation: (input: { conversationId: string; vmId: string; vmName: string }) => Promise<import('@shared/cloud-agents/viewer-contracts').CloudVmViewerSession>
        detachConversation: (conversationId: string) => Promise<boolean>
        setKeyboardCapture?: (active: boolean) => Promise<boolean>
        getEnvironmentStatus?: (projectPath: string) => Promise<import('@shared/cloud-agents/viewer-contracts').CloudEnvStatusSummary>
        prepareEnvironmentReview?: (projectPath: string) => Promise<import('@shared/cloud-agents/viewer-contracts').CloudEnvReviewDraft>
        saveEnvironmentReview?: (request: import('@shared/cloud-agents/viewer-contracts').CloudEnvSaveRequest) => Promise<import('@shared/cloud-agents/viewer-contracts').CloudEnvSaveResult>
        bindEnvironmentToVm?: (request: import('@shared/cloud-agents/viewer-contracts').CloudEnvBindVmRequest) => Promise<import('@shared/cloud-agents/viewer-contracts').CloudEnvBindVmResult>
        onSessionChanged: (callback: (event: import('@shared/cloud-agents/viewer-contracts').CloudVmViewerSession) => void) => () => void
        onMachineChanged: (callback: (event: import('@shared/cloud-agents/viewer-contracts').ConversationMachineState) => void) => () => void
        onWebRtcIce: (callback: (event: import('@shared/cloud-agents/viewer-contracts').CloudVmWebRtcIceEvent) => void) => () => void
      }

      /** Shell reports a bound ContentView's on-screen pane size; see pane-contracts. */
      browserHarnessPane?: {
        notifyResized: (event: { webContentsId: number; width: number; height: number }) => void
      }

      /** Main announces CDP-injected keyboard input per target WebContents; see synthetic-input-contracts. */
      browserHarnessSyntheticInput?: {
        onEvent: (
          callback: (event: BrowserHarnessSyntheticInputEvent) => void,
        ) => () => void
      }

      /** Every live browser tab id across all windows; see shared/tabs/live-browser-tab-ids. */
      tabIdentity: {
        liveBrowserTabIds: () => Promise<LiveBrowserTabIdsResponse>
      }

      /** Flush this renderer's DOM storage to disk now; see shared/storage/durable-state-flush. */
      durableState?: {
        flush: () => Promise<boolean>
      }

      agentHarness: {
        /** Host shell only; the eval task recorder calls it over CDP. Not forwarded to internal pages. */
        getRecordingTransport: () => Promise<import('@shared/browser-harness/agent-harness-contracts').AgentHarnessRecordingTransport>
        createBrowserHarnessSession: (
          request?: AgentHarnessCreateSessionRequest,
        ) => Promise<AgentHarnessCreateSessionResponse>
        releaseBrowserHarnessSession: (
          request?: AgentHarnessReleaseSessionRequest,
        ) => Promise<AgentHarnessReleaseSessionResponse>
        notifyConversationDisposed: (event: {
          scopeId: string
          conversationId: string
          reason: 'closed' | 'deleted'
        }) => void
      }

      agentTabs: {
        control: (request: import('@shared/tabs/agent-tabs').AgentTabUserControlRequest) => Promise<import('@shared/tabs/agent-tabs').AgentTabUserControlResponse>
        subscribe: (
          handler: (snapshot: import('@shared/tabs/agent-tabs-ownership-store').AgentTabsOwnershipSnapshot) => void,
        ) => () => void
      }

      profiles: BrowserShellProfilesApi
      auth: {
        openLegalDocument: (document: AuthLegalDocument) => Promise<boolean>
        getSession: () => Promise<BrowserShellWorkOSAuthSession>
        signIn: (request?: BrowserShellWorkOSAuthSignInRequest) => Promise<BrowserShellWorkOSAuthActionResult>
        passwordSignIn: (request: BrowserShellWorkOSAuthPasswordRequest) => Promise<BrowserShellWorkOSAuthPasswordResult>
        passwordSignUp: (request: BrowserShellWorkOSAuthPasswordRequest) => Promise<BrowserShellWorkOSAuthPasswordResult>
        verifyEmail: (request: BrowserShellWorkOSAuthVerifyEmailRequest) => Promise<BrowserShellWorkOSAuthPasswordResult>
        signOut: () => Promise<BrowserShellWorkOSAuthActionResult>
        restartToRecover: () => Promise<boolean>
        onChanged: (callback: (session: BrowserShellWorkOSAuthSession) => void) => () => void
      }
      isAgentHarnessEnabled: boolean
      getAgentAuthStatuses: () => Promise<BrowserShellAgentAuthStatuses>
      connectAgentHarness: (
        request: BrowserShellAgentHarnessConnectRequest,
      ) => Promise<BrowserShellAgentHarnessConnectResponse>
      onAgentAuthChanged: (
        callback: (statuses: BrowserShellAgentAuthStatuses) => void,
      ) => () => void
      readClipboardText: () => Promise<string>
      writeClipboardText: (text: string) => Promise<boolean>
      saveTextFile: (request: BrowserShellSaveTextFileRequest) => Promise<BrowserShellSaveTextFileResponse>
      readTextFile: (request: BrowserShellReadTextFileRequest) => Promise<BrowserShellReadTextFileResponse>
      visualizations: ChatVisualizationApi
      writeTextFile: (request: BrowserShellWriteTextFileRequest) => Promise<BrowserShellWriteTextFileResponse>
      listWorkspaceFiles: (request: BrowserShellListWorkspaceFilesRequest) => Promise<BrowserShellListWorkspaceFilesResponse>
      loadChatHistory: (request: ChatHistoryLoadRequest) => Promise<BrowserShellPersistedChatSession>
      lookupChatConversation: (request: ChatConversationLookupRequest) => Promise<BrowserShellChatConversationIndexEntry | null>
      saveChatHistory: (request: ChatHistorySaveRequest) => Promise<void>
      upsertChatConversations: (
        request: ChatConversationsUpsertRequest,
      ) => Promise<ChatConversationsUpsertResponse>
      onOpenChatFromHistory: (
        callback: (request: ChatConversationOpenFromHistoryRequest) => void,
      ) => () => void
      generateChatTitle: (request: GenerateChatTitleRequest) => Promise<GenerateChatTitleResponse>
      generateTabGroupMetadata: (request: GenerateTabGroupMetadataRequest) => Promise<GenerateTabGroupMetadataResponse>
      cancelTabGroupMetadata: (requestId: string) => void
      localGroupTitles: import('./browser-runtime/group-title-provider').LocalGroupTitleProviderPort

      chatTurnStart: (request: BrowserShellChatTurnStartRequest) => Promise<BrowserShellChatTurnStartResponse>
      chatTurnContinue: (request: BrowserShellChatTurnContinueRequest) => Promise<BrowserShellChatTurnContinueResponse>
      chatTurnResume: (request: BrowserShellChatTurnResumeRequest) => Promise<BrowserShellChatTurnResumeResponse>
      chatTurnSubscribe: (request: BrowserShellChatTurnSubscribeRequest) => Promise<BrowserShellChatTurnSubscribeResponse>
      chatTurnUnsubscribe: (request: BrowserShellChatTurnSubscribeRequest) => void
      chatTurnControlAttach: (
        request: BrowserShellChatTurnControlAttachRequest,
      ) => Promise<BrowserShellChatTurnControlAttachResponse>
      chatTurnControlDetach: (request: BrowserShellChatTurnControlDetachRequest) => void
      chatTurnActiveForConversation: (request: BrowserShellChatTurnActiveForConversationRequest) => Promise<BrowserShellChatTurnActiveForConversationResponse>
      chatTurnHydrate: (request: BrowserShellChatTurnHydrateRequest) => Promise<BrowserShellChatTurnHydrateResponse>
      chatTurnResumeAdvice: (request: BrowserShellChatResumeAdviceRequest) => Promise<BrowserShellChatResumeAdviceResponse>
      chatResumeWarningDismiss: (request: BrowserShellChatResumeWarningDismissRequest) => Promise<BrowserShellChatResumeWarningDismissResponse>
      chatSubagentsGet: (request: BrowserShellChatSubagentsGetRequest) => Promise<SubagentsResponse>
      chatInspector: ChatInspectorApi
      chatSubagentMessageSend: SendSubagentMessage
      chatBackgroundTasksGet: (request: BrowserShellChatBackgroundTasksGetRequest) => Promise<BrowserShellChatBackgroundTasksGetResponse>
      chatBackgroundTaskStop: (request: BrowserShellChatBackgroundTaskStopRequest) => Promise<BrowserShellChatBackgroundTaskStopResponse>
      getChatBlob: (request: BrowserShellChatBlobGetRequest) => Promise<BrowserShellChatBlobGetResponse>
      chatTurnCancel: (request: BrowserShellChatTurnCancelRequest) => void
      chatConversationCancel: (request: BrowserShellChatConversationCancelRequest) => void
      chatTurnSteer: (request: BrowserShellChatTurnSteerRequest) => Promise<BrowserShellChatTurnSteerResponse>
      pickAgentProjectDirectory: () => Promise<BrowserShellPickProjectDirectoryResponse>
      /** Asks where a new project is: a folder on this Mac, or on one of the person's other Macs. */
      chooseProject: () => Promise<import('@shared/workspaces/add-project').BrowserShellChooseProjectResponse>
      pickAgentFiles: () => Promise<BrowserShellPickFilesResponse>
      projectGit: {
        status: (request: ProjectGitStatusRequest) => Promise<ProjectGitStatusResponse>
        branchDiff: (request: ProjectGitBranchDiffRequest) => Promise<ProjectGitBranchDiffResponse>
        branchDiffEnumerate: (
          request: ProjectGitBranchDiffEnumerateRequest,
        ) => Promise<ProjectGitBranchDiffEnumerateResponse>
        branchDiffCancel: (
          request: ProjectGitBranchDiffCancelRequest,
        ) => Promise<ProjectGitBranchDiffCancelResponse>
        branchDiffPathSummary: (
          request: ProjectGitBranchDiffPathSummaryRequest,
        ) => Promise<ProjectGitBranchDiffPathSummaryResponse>
        branchDiffFile: (
          request: ProjectGitBranchDiffFileRequest,
        ) => Promise<ProjectGitBranchDiffFileResponse>
        branchDiffFiles: (
          request: ProjectGitBranchDiffFilesRequest,
        ) => Promise<ProjectGitBranchDiffFilesResponse>
        turnDiffEnumerate: (
          request: ProjectGitTurnDiffEnumerateRequest,
        ) => Promise<ProjectGitTurnDiffEnumerateResponse>
        turnDiffFiles: (
          request: ProjectGitTurnDiffFilesRequest,
        ) => Promise<ProjectGitTurnDiffFilesResponse>
        openFile: (request: ProjectGitOpenFileRequest) => Promise<ProjectGitOpenFileResponse>
        watchChanges: (request: ProjectGitWatchChangesRequest) => Promise<ProjectGitWatchChangesResponse>
        unwatchChanges: (request: ProjectGitUnwatchChangesRequest) => Promise<ProjectGitUnwatchChangesResponse>
        reportHeightTrace?: (payload: Record<string, unknown>) => void
        onChanged: (callback: (payload: ProjectGitChangedEvent) => void) => () => void
        checkoutBranch: (request: ProjectGitCheckoutBranchRequest) => Promise<ProjectGitStatusResponse>
        createAndCheckoutBranch: (request: ProjectGitCheckoutBranchRequest) => Promise<ProjectGitStatusResponse>
        commitAndCheckoutBranch: (request: ProjectGitCommitAndCheckoutBranchRequest) => Promise<ProjectGitStatusResponse>
      }
      projectSettings: BrowserShellProjectSettingsApi
      worktrees: {
        showFailureDialog: (request: BrowserShellWorktreeFailureDialogRequest) => Promise<BrowserShellWorktreeFailureDialogAction>
        onDeletionFinished: (callback: (payload: BrowserShellWorktreeDeletionFinishedPayload) => void) => () => void
        onCloseTabs: (callback: (request: WorktreeCloseTabsRequest) => Promise<void>) => () => void
        create: (request: BrowserShellCreateWorktreeRequest) => Promise<BrowserShellCreateWorktreeResponse>
        createWithDialog: (
          request: BrowserShellCreateWorktreeWithDialogRequest,
        ) => Promise<BrowserShellCreateWorktreeWithDialogResponse>
        onCreationPrepared: (
          callback: (payload: BrowserShellWorktreeCreationPreparedPayload) => void,
        ) => () => void
        list: () => Promise<BrowserShellListWorktreesResponse>
        getSetup: (request: BrowserShellWorktreeSetupRequest) => Promise<BrowserShellWorktreeSetupResponse>
        runSetup: (request: BrowserShellWorktreeSetupRequest) => Promise<BrowserShellWorktreeSetupResponse>
        rename: (request: BrowserShellRenameWorktreeRequest) => Promise<BrowserShellRenameWorktreeResponse>
        delete: (request: BrowserShellDeleteWorktreeRequest) => Promise<BrowserShellDeleteWorktreeResponse>
        deleteWithConfirmation: (
          request: BrowserShellDeleteWorktreeWithConfirmationRequest,
        ) => Promise<BrowserShellDeleteWorktreeWithConfirmationResponse>
        onDeletionAccepted: (
          callback: (payload: BrowserShellWorktreeDeletionAcceptedPayload) => void,
        ) => () => void
      }
      recentWorkspaces: {
        list: () => Promise<BrowserShellRecentWorkspacesResponse>
        record: (request: BrowserShellRecordRecentWorkspaceRequest) => Promise<BrowserShellRecentWorkspacesResponse>
        remove: (request: BrowserShellRemoveRecentWorkspaceRequest) => Promise<BrowserShellRecentWorkspacesResponse>
        restore: (request: BrowserShellRestoreArchivedWorkspaceRequest) => Promise<BrowserShellRecentWorkspacesResponse>
        deleteArchived: (request: BrowserShellDeleteArchivedWorkspaceRequest) => Promise<BrowserShellRecentWorkspacesResponse>
        forget: (request: BrowserShellForgetRecentWorkspaceRequest) => Promise<BrowserShellRecentWorkspacesResponse>
        clear: () => Promise<BrowserShellRecentWorkspacesResponse>
        onChanged: (callback: (payload: BrowserShellRecentWorkspacesResponse) => void) => () => void
      }
      terminal: BrowserShellTerminalApi
      chatPermissionReply: (
        payload: BrowserShellPermissionReplyPayload,
      ) => Promise<BrowserShellPermissionReplyResponse>
      chatSetPermissionMode?: (
        conversationId: string,
        permissionMode: BrowserShellPermissionMode,
      ) => Promise<boolean>
      chatQuestionResolve: (payload: BrowserShellQuestionResolvePayload) => Promise<BrowserShellPermissionReplyResponse>
      chatPlanReply: (payload: BrowserShellPlanReplyPayload) => Promise<BrowserShellPlanReplyResponse>
      onChatAuthFallback: (
        callback: (payload: BrowserShellChatAuthFallbackPayload) => void,
      ) => () => void
      skills: {
        load: () => Promise<BrowserShellSkillsLoadResponse>
        get: (skillId: string) => Promise<BrowserShellSkillsGetResponse>
        onChanged: (callback: () => void) => () => void
      }
      onChatTurnEvents: (
        turnId: string,
        callback: (payload: BrowserShellChatTurnEventsPayload) => void,
      ) => () => void
      onChatTurnEnd: (
        turnId: string,
        callback: (payload: BrowserShellChatEndPayload) => void,
      ) => () => void
      onChatConversationTurnStarted: (
        conversationId: string,
        callback: (payload: import('@shared/chat/contracts').BrowserShellChatTurnStartedPayload) => void,
      ) => () => void
      onChatConversationTitleUpdated: (
        callback: (payload: BrowserShellChatConversationTitleUpdatedPayload) => void,
      ) => () => void
      onChatBackgroundTasksChanged: (
        callback: (payload: BrowserShellChatBackgroundTasksSnapshot) => void,
      ) => () => void

      contentFetch: {
        onExtractRequest: (
          handler: (
            request: import('@shared/content-fetch/tab-attachment-contracts').ExtractRequest,
          ) => Promise<import('@shared/content-fetch/tab-attachment-contracts').ExtractResponse>,
        ) => () => void
        prefetchHint: (
          payload: import('@shared/content-fetch/tab-attachment-contracts').PrefetchHintPayload,
        ) => void
        getSources: (
          request: import('@shared/content-fetch/tab-attachment-contracts').SourcesGetRequest,
        ) => Promise<import('@shared/content-fetch/tab-attachment-contracts').SourcesGetResponse>
      }
    }
    nativeAutocompletePopup: {
      closePopup: () => void
      onEvent: (callback: (event: NativeAutocompletePopupEvent) => void) => () => void
      showPopup: (options: NativeAutocompletePopupOptions) => void
      updatePopup: (options: NativeAutocompletePopupOptions) => void
    }
  }
  interface ElectronWebContentsObservedState {
    url?: string
    title?: string
    materialized?: boolean
    loading?: boolean
    loadProgress?: number
    canGoBack?: boolean
    canGoForward?: boolean
    devToolsOpened?: boolean
    ready?: boolean
    favicons?: readonly unknown[]
    favicon?: unknown
    browserTabId?: number
    openerTabId?: number
    browserWindowId?: number
    pinned?: boolean
    highlighted?: boolean
    groupId?: number
    frozen?: boolean
    discarded?: boolean
    needsAttention?: boolean
    autoDiscardable?: boolean
    boundToViewport?: boolean
    viewportVisible?: boolean
    pageVisible?: boolean
    lifecycleVisibility?: string
    audible?: boolean
    muted?: boolean
    mediaCapture?: unknown
    topEdgeColor?: string | null
    metadata?: unknown
  }
}
