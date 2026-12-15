import { createRampartPreviewBridge } from './rampart-preview'
import { WINDOW_SESSION_COMMAND, WINDOW_SESSION_CONNECT, WINDOW_SESSION_DISCONNECT, WINDOW_SESSION_EVENT,
  type WindowSessionTransport } from '@shared/browser-runtime/window-session'
import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import { CHAT_VISUALIZATION_LOAD, CHAT_VISUALIZATION_SAVE_STATE, CHAT_VISUALIZATION_PREPARE_FRAME, CHAT_VISUALIZATION_RELEASE_FRAME, type ChatVisualizationApi } from '@shared/chat/visualization-contracts'
import { CHAT_INSPECTOR_CHANNEL, type ChatInspectorRequest, type ChatInspectorSnapshot } from '@shared/chat/inspector'
import {
  SENTRY_DIAGNOSTICS_CHANGED_EVENT,
  SENTRY_DIAGNOSTICS_GET_STATE_CHANNEL,
  type SentryDiagnosticBridge,
} from '@shared/observability/sentry-diagnostics'
import { LIVE_BROWSER_TAB_IDS_CHANNEL, type LiveBrowserTabIdsResponse } from '@shared/tabs/live-browser-tab-ids'
import { DURABLE_STATE_FLUSH_CHANNEL } from '@shared/storage/durable-state-flush'
import {
  DIALOG_PLAYGROUND_SHOW_CHANNEL,
  DIALOG_PLAYGROUND_CANCEL_CHANNEL,
  type DialogPlaygroundHostRequest,
  type DialogPlaygroundResult,
} from '@shared/dialogs/playground'
import {
  RADIUS_AUTOMATION_RENDERER_EVENT_CHANNEL,
  RADIUS_AUTOMATION_RENDERER_REQUEST_CHANNEL,
  RADIUS_AUTOMATION_RENDERER_RESPONSE_CHANNEL,
  type RadiusAutomationEventInput,
  type RadiusAutomationRendererRequest,
  type RadiusAutomationRendererResponse,
} from '@sandbox-technologies/radius-cli/protocol'
import { createPendingTabTearOutCache } from './pending-tab-tearout-cache'
import { createPendingOpenUrlQueue } from './pending-open-url-queue'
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
import {
  TEAROUT_PENDING_AVAILABLE_EVENT,
  TEAROUT_PERFORM_HAPTIC_CHANNEL,
  TEAROUT_PREVIEW_BEGIN_CHANNEL,
  TEAROUT_PREVIEW_BEGIN_LIFT_CHANNEL,
  TEAROUT_PREVIEW_CANCEL_CHANNEL,
  TEAROUT_PREVIEW_COMMIT_CHANNEL,
  TEAROUT_PREVIEW_GET_SPLIT_INTENT_CHANNEL,
  TEAROUT_PREVIEW_RETURN_TO_DOCKED_CHANNEL,
  TEAROUT_CONSUME_PENDING_CHANNEL,
  TEAROUT_HAS_PENDING_CHANNEL,
  TEAROUT_PREVIEW_UPDATE_CHANNEL,
  TEAROUT_SOURCE_HOVER_STATE_EVENT,
  TEAROUT_TARGET_ADOPTED_CHANNEL,
  TEAROUT_TARGET_FAILED_CHANNEL,
  TEAROUT_TARGET_BAR_LAYOUT_CHANNEL,
  TEAROUT_TARGET_COMMIT_EVENT,
  TEAROUT_TARGET_HOVER_ENTER_EVENT,
  TEAROUT_TARGET_HOVER_LEAVE_EVENT,
  TEAROUT_TARGET_HOVER_UPDATE_EVENT,
} from '@shared/tabs/tab-tearout'
import type {
  DeepPartial,
  TabTearOutDebugConfig,
  TabTearOutDebugExportFormat,
} from '@shared/tabs/tab-tearout-debug'
import {
  TEAROUT_DEBUG_GET_CONFIG_CHANNEL,
  TEAROUT_DEBUG_GET_EXPORT_CHANNEL,
  TEAROUT_DEBUG_GET_RUNS_CHANNEL,
  TEAROUT_DEBUG_RESET_CONFIG_CHANNEL,
  TEAROUT_DEBUG_UPDATE_CONFIG_CHANNEL,
} from '@shared/tabs/tab-tearout-debug'
import type { ParsedTabTearOutProbeRun } from '@shared/tabs/tab-tearout-probe-parser'
import {
  NATIVE_ACTIVE_TAB_CLOSE_COMMITTED_EVENT,
  NATIVE_ACTIVE_TAB_CLOSE_FAST_CHANNEL,
  type NativeActiveTabCloseCommittedPayload,
  type NativeActiveTabCloseFastRequest,
  type NativeActiveTabCloseFastResult,
} from '@shared/tabs/native-active-close'
import {
  NEW_TAB_ADDRESS_BAR_FOCUS_REQUEST_CHANNEL,
  type NewTabAddressBarFocusRequest,
} from '@shared/tabs/new-tab-focus'
import type {
  TabSwitcherEndRequest,
  TabSwitcherSetIndexRequest,
  TabSwitcherStartRequest,
  TabSwitcherUpdateRequest,
} from '@shared/tabs/tab-switcher'
import {
  CHAT_RESOLVE_APPLICATION_ICON_CHANNEL,
  type ChatApplicationIconRequest,
} from '@shared/chat/application-icons'
import type { TabSwitcherInputEvent } from '@shared/tabs/tab-switcher'
import {
  SIDEBAR_DRAG_DEBUG_MARKER_CHANNEL,
  type SidebarDragDebugMarkerEvent,
} from '@shared/tabs/sidebar-drag-debug'
import {
  TAB_SWITCHER_END_CHANNEL,
  TAB_SWITCHER_INPUT_EVENT,
  TAB_SWITCHER_RESOLVE_FAVICON_CHANNEL,
  TAB_SWITCHER_SET_INDEX_CHANNEL,
  TAB_SWITCHER_START_CHANNEL,
  TAB_SWITCHER_UPDATE_CHANNEL,
} from '@shared/tabs/tab-switcher'
import {
  BROWSER_KEYBINDINGS_GET_SNAPSHOT_CHANNEL,
  BROWSER_KEYBINDINGS_GET_CONTENTVIEW_PRELOAD_PATH_CHANNEL,
  BROWSER_KEYBINDINGS_RESET_ALL_CHANNEL,
  BROWSER_KEYBINDINGS_RESET_SHORTCUT_CHANNEL,
  BROWSER_KEYBINDINGS_SET_CONFLICT_POLICY_CHANNEL,
  BROWSER_KEYBINDINGS_SET_SHORTCUT_CHANNEL,
  BROWSER_KEYBINDINGS_UPDATED_CHANNEL,
  BROWSER_SHELL_FOCUS_HOST_CHANNEL,
  BROWSER_SHELL_TEST_FOCUS_WINDOW_CHANNEL,
  BROWSER_SHELL_TEST_IS_WINDOW_FOCUSED_CHANNEL,
  BROWSER_SHORTCUT_RUN_CHANNEL,
  BROWSER_SHORTCUT_TRIGGER_CHANNEL,
  BROWSER_TAB_SHORTCUT_FOCUS_SET_CHANNEL,
  type BrowserKeybindingsSnapshot,
  type BrowserTabShortcutFocusState,
  type BrowserShortcutConflictPolicy,
  type BrowserShortcutId,
  type BrowserShortcutTriggerEvent,
} from '@shared/shortcuts/contracts'
import {
  WARM_NEWTAB_AVAILABILITY_CHANNEL,
  WARM_NEWTAB_BURST_STARTED_CHANNEL,
  WARM_NEWTAB_BURST_SETTLED_CHANNEL,
  WARM_NEWTAB_PROMOTION_REJECTED_CHANNEL,
  WARM_NEWTAB_STAGE_PRESENTATION_SEED_CHANNEL,
  isWarmNewtabSurfaceDisabled,
  type WarmNewtabAvailabilityPayload,
  type WarmNewtabBurstStartedPayload,
  type WarmNewtabBurstSettledPayload,
  type WarmNewtabPromotionRejectedPayload,
  type WarmNewtabStagePresentationSeedPayload,
} from '@shared/tabs/warm-newtab-surface'
import {
  WINDOW_CONTROLS_FULLSCREEN_STATE_CHANGED_CHANNEL,
  WINDOW_CONTROLS_GET_FULLSCREEN_STATE_CHANNEL,
  WINDOW_CONTROLS_SET_TRAFFIC_LIGHTS_VISIBLE_CHANNEL,
} from '@shared/window-controls/contracts'
import {
  FIND_IN_PAGE_EVENT_CHANNEL,
  FIND_IN_PAGE_HIDE_CHANNEL,
  FIND_IN_PAGE_SHOW_CHANNEL,
  FIND_IN_PAGE_UPDATE_CHANNEL,
  type FindInPageHideRequest,
  type FindInPageNativeEvent,
  type FindInPageShowRequest,
  type FindInPageUpdateRequest,
} from '@shared/find-in-page/contracts'
import {
  SETTINGS_OPEN_CHANNEL,
  SETTINGS_GET_PREFERENCES_CHANNEL,
  SETTINGS_GET_PREFERENCES_SYNC_CHANNEL,
  SETTINGS_UPDATE_PREFERENCES_CHANNEL,
  SETTINGS_SET_DEFAULT_CHAT_MODEL_CHANNEL,
  SETTINGS_RECORD_CHAT_RUNTIME_USE_CHANNEL,
  SETTINGS_SET_DEFAULT_CHAT_EFFORT_CHANNEL,
  SETTINGS_SET_DEFAULT_CHAT_PERMISSIONS_CHANNEL,
  SETTINGS_PREFERENCES_UPDATED_EVENT,
} from '@shared/settings/channels'
import type { SettingsWindowShowOptions } from '@shared/settings/contracts'
import {
  PRODUCT_ANALYTICS_CAPTURE_CHANNEL,
  type ProductAnalyticsCapture,
  type ProductAnalyticsEvent,
  type ProductAnalyticsProperties,
} from '@shared/product-analytics/contracts'
import {
  PERMISSIONS_HIDE_PROMPT_CHANNEL,
  PERMISSIONS_SHOW_PROMPT_CHANNEL,
  type PermissionPopoverDecision,
  type PermissionPopoverRequest,
} from '@shared/permissions/contracts'
import {
  AUTH_SHOW_DIALOG_CHANNEL,
  type BrowserShellAuthDialogRequest,
  type BrowserShellAuthDialogResponse,
} from '@shared/auth/contracts'
import {
  JAVASCRIPT_DIALOG_FOCUS_OWNER_CHANNEL,
  JAVASCRIPT_DIALOG_SHOW_CHANNEL,
  JAVASCRIPT_DIALOG_UPDATE_BOUNDS_CHANNEL,
  type BrowserShellJavaScriptDialogBoundsUpdate,
  type BrowserShellJavaScriptDialogFocusOwnerRequest,
  type BrowserShellJavaScriptDialogRequest,
  type BrowserShellJavaScriptDialogResponse,
} from '@shared/dialogs/contracts'
import {
  NAVIGATION_HISTORY_MENU_SHOW_CHANNEL,
  EXTERNAL_PROTOCOL_DIALOG_SHOW_CHANNEL,
  PROTOCOL_HANDLER_PICKER_DIALOG_SHOW_CHANNEL,
  REPOST_FORM_DIALOG_SHOW_CHANNEL,
  type NavigationHistoryMenuShowRequest,
  type NavigationHistoryMenuShowResponse,
  type ExternalProtocolDialogRequest,
  type ExternalProtocolDialogResponse,
  type ProtocolHandlerPickerDialogRequest,
  type ProtocolHandlerPickerDialogResponse,
  type RepostFormDialogRequest,
  type RepostFormDialogResponse,
} from '@shared/navigation/contracts'
import {
  CHOOSERS_HIDE_DIALOG_CHANNEL,
  CHOOSERS_SHOW_DIALOG_CHANNEL,
  CHOOSERS_UPDATE_DIALOG_CHANNEL,
  type BrowserShellChooserDialogRequest,
  type BrowserShellChooserDialogResponse,
} from '@shared/choosers/contracts'
import {
  BROWSER_SHELL_LIST_WORKSPACE_FILES_CHANNEL,
  BROWSER_SHELL_READ_TEXT_FILE_CHANNEL,
  BROWSER_SHELL_WRITE_TEXT_FILE_CHANNEL,
  FILE_DIALOG_SHOW_CHANNEL,
  type BrowserShellListWorkspaceFilesRequest,
  type BrowserShellListWorkspaceFilesResponse,
  type BrowserShellReadTextFileRequest,
  type BrowserShellReadTextFileResponse,
  type BrowserShellWriteTextFileRequest,
  type BrowserShellWriteTextFileResponse,
  type BrowserShellFileDialogRequest,
  type BrowserShellFileDialogResponse,
} from '@shared/files/contracts'
import {
  SECURITY_INTERSTITIAL_SHOW_CHANNEL,
  type BrowserShellSecurityInterstitialRequest,
  type BrowserShellSecurityInterstitialResponse,
} from '@shared/security/contracts'
import {
  TRANSLATION_SHOW_OFFER_CHANNEL,
  TRANSLATION_SELECTION_RESULT_CHANNEL,
  type TranslationSelectionResult,
  type TranslationShowOfferRequest,
  type TranslationShowOfferResponse,
} from '@shared/translation/contracts'
import {
  BOOKMARKS_ADDRESS_DIALOG_SHOW_CHANNEL,
  BOOKMARKS_BAR_CONTEXT_MENU_SHOW_CHANNEL,
  BOOKMARKS_CONTEXT_MENU_SHOW_CHANNEL,
  BOOKMARKS_FOLDER_MENU_SHOW_CHANNEL,
  BOOKMARKS_HIDE_POPOVER_CHANNEL,
  BOOKMARKS_NEW_FOLDER_DIALOG_SHOW_CHANNEL,
  BOOKMARKS_OVERFLOW_MENU_HIDE_CHANNEL,
  BOOKMARKS_OVERFLOW_MENU_SHOW_CHANNEL,
  BOOKMARKS_SHOW_POPOVER_CHANNEL,
  type BookmarkAddressDialogShowRequest,
  type BookmarkAddressDialogShowResponse,
  type BookmarkBarContextMenuShowRequest,
  type BookmarkBarContextMenuShowResponse,
  type BookmarkContextMenuShowRequest,
  type BookmarkContextMenuShowResponse,
  type BookmarkFolderMenuShowRequest,
  type BookmarkFolderMenuShowResponse,
  type BookmarkNewFolderDialogShowResponse,
  type BookmarkOverflowMenuShowRequest,
  type BookmarkOverflowMenuShowResponse,
  type BookmarkPopoverHideRequest,
  type BookmarkPopoverShowRequest,
  type BookmarkPopoverShowResponse,
} from '@shared/bookmarks/contracts'
import {
  SITE_MENU_SHOW_CERTIFICATE_CHANNEL,
  SITE_MENU_SHOW_CHANNEL,
  type SiteMenuShowCertificateRequest,
  type SiteMenuShowCertificateResponse,
  type SiteMenuShowRequest,
  type SiteMenuShowResponse,
} from '@shared/site-menu/contracts'
import {
  TAB_SEARCH_HIDE_POPOVER_CHANNEL,
  TAB_SEARCH_HOVER_PREVIEW_EVENT,
  TAB_SEARCH_SHOW_POPOVER_CHANNEL,
  type TabSearchHoverPreviewEvent,
  type TabSearchPopoverHideRequest,
  type TabSearchPopoverShowRequest,
  type TabSearchPopoverShowResponse,
} from '@shared/tab-search/contracts'
import {
  SPLIT_WITH_TAB_HIDE_MENU_CHANNEL,
  SPLIT_WITH_TAB_SHOW_MENU_CHANNEL,
  type SplitWithTabMenuHideRequest,
  type SplitWithTabMenuShowRequest,
  type SplitWithTabMenuShowResponse,
} from '@shared/split-with-tab/contracts'
import {
  SIDEBAR_OVERLAY_HIDE_CHANNEL,
  SIDEBAR_OVERLAY_INTENT_EVENT,
  SIDEBAR_OVERLAY_SHOW_CHANNEL,
  type SidebarOverlayIntentEvent,
  type SidebarOverlayShowRequest,
} from '@shared/sidebar-overlay/contracts'
import {
  NATIVE_BROWSER_SHELL_COMMAND_RESULT_CHANNEL,
  NATIVE_BROWSER_SHELL_HIDE_CHANNEL,
  NATIVE_BROWSER_SHELL_INTENT_EVENT,
  NATIVE_BROWSER_SHELL_SHOW_CHANNEL,
  NATIVE_BROWSER_SHELL_UPDATE_CHANNEL,
  NATIVE_BROWSER_SHELL_VIEWPORT_DIAGNOSTICS_CHANNEL,
  NATIVE_BROWSER_SHELL_VIEWPORTS_READY_EVENT,
  type NativeBrowserShellCommandResult,
  type NativeBrowserShellIntent,
  type NativeBrowserShellState,
  type NativeBrowserShellViewportDiagnostics,
  type NativeBrowserShellViewportsReady,
} from '@shared/native-shell/contracts'
import {
  OMNIBAR_OVERLAY_AVAILABILITY_CHANNEL,
  OMNIBAR_OVERLAY_HIDE_CHANNEL,
  OMNIBAR_OVERLAY_INPUT_EVENT,
  OMNIBAR_OVERLAY_NATIVE_DIAGNOSTICS_FOR_TEST_CHANNEL,
  OMNIBAR_OVERLAY_NATIVE_REPLACE_TEXT_FOR_TEST_CHANNEL,
  OMNIBAR_OVERLAY_SHOW_CHANNEL,
  OMNIBAR_OVERLAY_UPDATE_CHANNEL,
  type OmnibarOverlayInputEvent,
  type OmnibarOverlayHideRequest,
  type NativeOmnibarDiagnostics,
  type OmnibarOverlayShowRequest,
  type OmnibarOverlayShowResponse,
  type OmnibarOverlayUpdateRequest,
} from '@shared/omnibar-overlay/contracts'
import {
  WINDOW_DRAG_BEGIN_CHANNEL,
  type WindowDragBeginRequest,
} from '@shared/window/contracts'
import {
  TAB_HOVER_CARD_BUTTON_EVENT,
  TAB_HOVER_CARD_HIDE_CHANNEL,
  TAB_HOVER_CARD_HOVER_EVENT,
  TAB_HOVER_CARD_SHOW_CHANNEL,
  TAB_HOVER_CARD_UPDATE_CHANNEL,
  type TabHoverCardButtonEvent,
  type TabHoverCardHideRequest,
  type TabHoverCardHoverEvent,
  type TabHoverCardShowRequest,
  type TabHoverCardUpdateRequest,
} from '@shared/tab-hover-card/contracts'
import {
  NATIVE_TOOLTIP_HIDE_CHANNEL,
  NATIVE_TOOLTIP_SHOW_CHANNEL,
  type NativeTooltipHideRequest,
  type NativeTooltipShowRequest,
} from '@shared/tooltip/contracts'
import {
  PASSWORD_SAVE_PROMPT_HIDE_CHANNEL,
  PASSWORD_SAVE_PROMPT_IS_NATIVE_AVAILABLE_CHANNEL,
  PASSWORD_SAVE_PROMPT_OWNER_DEPARTURE_EVENT,
  PASSWORD_SAVE_PROMPT_SHOW_CHANNEL,
  type PasswordSavePromptDecision,
  type PasswordSavePromptHideRequest,
  type PasswordSavePromptShowRequest,
} from '@shared/password-save-prompt/contracts'
import {
  OPEN_URL_IN_TAB_EVENT,
  type OpenUrlInTabRequest,
} from '@shared/tabs/open-url-in-tab'
import {
  PAGE_POPUP_OPEN_TEST_BROWSER_WINDOW_CHANNEL,
  PAGE_POPUP_OPEN_WINDOW_CHANNEL,
  type BrowserShellOpenPagePopupWindowRequest,
  type BrowserShellOpenPagePopupWindowResponse,
} from '@shared/tabs/page-popup'
import {
  DOWNLOADS_CANCEL_CHANNEL,
  DOWNLOADS_CLEAR_CHANNEL,
  DOWNLOADS_CLOSE_NATIVE_POPOVER_CHANNEL,
  DOWNLOADS_EVENT,
  DOWNLOADS_FILE_ICON_CHANNEL,
  DOWNLOADS_IS_NATIVE_AVAILABLE_CHANNEL,
  DOWNLOADS_LIST_CHANNEL,
  DOWNLOADS_NATIVE_CLEARED_EVENT,
  DOWNLOADS_NATIVE_POPOVER_CLOSED_EVENT,
  DOWNLOADS_NATIVE_VIEW_ALL_EVENT,
  DOWNLOADS_OPEN_CHANNEL,
  DOWNLOADS_PAUSE_CHANNEL,
  DOWNLOADS_REMOVED_EVENT,
  DOWNLOADS_REMOVE_CHANNEL,
  DOWNLOADS_RESUME_CHANNEL,
  DOWNLOADS_SHOW_IN_FOLDER_CHANNEL,
  DOWNLOADS_SHOW_NATIVE_POPOVER_CHANNEL,
  DOWNLOADS_SHOW_WARNING_CHANNEL,
  DOWNLOADS_TEST_ACTION_LOG_CHANNEL,
  DOWNLOADS_TEST_CLEAR_ACTION_LOG_CHANNEL,
  DOWNLOADS_UPDATED_EVENT,
  type DownloadActionResponse,
  type DownloadTestActionLogEntry,
  type DownloadsEventPayload,
  type DownloadsBrowserSurface,
  type DownloadsClearResponse,
  type DownloadsListResponse,
  type DownloadsShowNativePopoverResponse,
  type DownloadsShowWarningRequest,
  type DownloadsShowWarningResponse,
} from '@shared/downloads/contracts'
import type { DownloadRecord } from '@shared/downloads/types'
import {
  CHAT_AUTH_FALLBACK_EVENT,
  BROWSER_SHELL_CLIPBOARD_READ_TEXT_CHANNEL,
  BROWSER_SHELL_CLIPBOARD_WRITE_TEXT_CHANNEL,
  BROWSER_SHELL_SAVE_TEXT_FILE_CHANNEL,
  CHAT_PERMISSION_REPLY_CHANNEL,
  CHAT_SET_PERMISSION_MODE_CHANNEL,
  CHAT_PLAN_REPLY_CHANNEL,
  CHAT_QUESTION_RESOLVE_CHANNEL,
  CHAT_PICK_FILES_CHANNEL,
  CHAT_PICK_PROJECT_DIRECTORY_CHANNEL,
  CHAT_BLOB_GET_CHANNEL,
  CHAT_TURN_CANCEL_CHANNEL,
  CHAT_CONVERSATION_CANCEL_CHANNEL,
  CHAT_TURN_CONTINUE_CHANNEL,
  CHAT_TURN_HYDRATE_CHANNEL,
  CHAT_TURN_RESUME_CHANNEL,
  CHAT_TURN_SUBSCRIBE_CHANNEL,
  CHAT_TURN_UNSUBSCRIBE_CHANNEL,
  CHAT_TURN_CONTROL_ATTACH_CHANNEL,
  CHAT_TURN_CONTROL_DETACH_CHANNEL,
  CHAT_TURN_ACTIVE_FOR_CONVERSATION_CHANNEL,
  CHAT_TURN_RESUME_ADVICE_CHANNEL,
  CHAT_BACKGROUND_TASKS_CHANGED_EVENT,
  CHAT_SUBAGENTS_GET_CHANNEL,
  CHAT_SUBAGENT_MESSAGE_SEND_CHANNEL,
  type SendSubagentMessage,
  type BrowserShellChatSubagentsGetRequest,
  type SubagentsResponse,
  CHAT_BACKGROUND_TASKS_GET_CHANNEL,
  CHAT_BACKGROUND_TASK_STOP_CHANNEL,
  CHAT_TURN_RESUME_WARNING_DISMISS_CHANNEL,
  CHAT_CONVERSATION_TITLE_UPDATED_EVENT,
  CHAT_TURN_START_CHANNEL,
  CHAT_TURN_STEER_CHANNEL,
  chatConversationTurnStartedChannel,
  chatTurnEndChannel,
  chatTurnEventsChannel,
  type BrowserShellChatAuthFallbackPayload,
  type BrowserShellChatConversationTitleUpdatedPayload,
  type BrowserShellChatEndPayload,
  type BrowserShellChatTurnStartedPayload,
  type BrowserShellPermissionReplyPayload,
  type BrowserShellPermissionReplyResponse,
  type BrowserShellPlanReplyPayload,
  type BrowserShellQuestionResolvePayload,
  type BrowserShellPlanReplyResponse,
  type BrowserShellSaveTextFileRequest,
  type BrowserShellSaveTextFileResponse,
  type BrowserShellPickFilesResponse,
  type BrowserShellPickProjectDirectoryResponse,
  type BrowserShellChatConversationCancelRequest,
  type BrowserShellChatTurnCancelRequest,
  type BrowserShellChatTurnContinueRequest,
  type BrowserShellChatTurnContinueResponse,
  type BrowserShellChatTurnEventsPayload,
  type BrowserShellChatTurnHydrateRequest,
  type BrowserShellChatTurnHydrateResponse,
  type BrowserShellChatResumeAdviceRequest,
  type BrowserShellChatResumeAdviceResponse,
  type BrowserShellChatBackgroundTasksGetRequest,
  type BrowserShellChatBackgroundTasksGetResponse,
  type BrowserShellChatBackgroundTasksSnapshot,
  type BrowserShellChatBackgroundTaskStopRequest,
  type BrowserShellChatBackgroundTaskStopResponse,
  type BrowserShellChatResumeWarningDismissRequest,
  type BrowserShellChatResumeWarningDismissResponse,
  type BrowserShellChatBlobGetRequest,
  type BrowserShellChatBlobGetResponse,
  type BrowserShellChatTurnResumeRequest,
  type BrowserShellChatTurnResumeResponse,
  type BrowserShellChatTurnSubscribeRequest,
  type BrowserShellChatTurnSubscribeResponse,
  type BrowserShellChatTurnControlAttachRequest,
  type BrowserShellChatTurnControlAttachResponse,
  type BrowserShellChatTurnControlDetachRequest,
  type BrowserShellChatTurnActiveForConversationRequest,
  type BrowserShellChatTurnActiveForConversationResponse,
  type BrowserShellChatTurnStartRequest,
  type BrowserShellChatTurnStartResponse,
  type BrowserShellChatTurnSteerRequest,
  type BrowserShellChatTurnSteerResponse,
  type BrowserShellPermissionMode,
} from '@shared/chat/contracts'
import type { PiCodexIntelligenceLevel } from '@shared/pi/codex-runtime-settings'
import type { ChatLastUsedRuntime } from '@shared/chat/last-used-runtime'
import {
  CHAT_CONVERSATION_OPEN_FROM_HISTORY_EVENT,
  CHAT_CONVERSATIONS_UPSERT_CHANNEL,
  CHAT_CONVERSATION_LOOKUP_CHANNEL,
  CHAT_HISTORY_LOAD_CHANNEL,
  CHAT_HISTORY_SAVE_CHANNEL,
  type BrowserShellPersistedChatSession,
  type BrowserShellChatConversationIndexEntry,
  type ChatConversationLookupRequest,
  type ChatConversationOpenFromHistoryRequest,
  type ChatConversationsUpsertRequest,
  type ChatConversationsUpsertResponse,
  type ChatHistoryLoadRequest,
  type ChatHistorySaveRequest,
} from '@shared/chat/history-contracts'
import {
  CHAT_TITLE_GENERATE_CHANNEL,
  type GenerateChatTitleRequest,
  type GenerateChatTitleResponse,
} from '@shared/chat/title-contracts'
import {
  TAB_GROUP_METADATA_GENERATE_CHANNEL,
  TAB_GROUP_METADATA_CANCEL_CHANNEL,
  TAB_GROUP_LOCAL_TITLE_REQUEST,
  TAB_GROUP_LOCAL_TITLE_RESPONSE,
  TAB_GROUP_LOCAL_TITLE_CANCEL,
  type LocalGroupTitleRequest,
  type GenerateTabGroupMetadataRequest,
  type GenerateTabGroupMetadataResponse,
} from '@shared/tabs/group-metadata-contracts'
import {
  SKILLS_CHANGED_CHANNEL,
  SKILLS_GET_CHANNEL,
  SKILLS_LOAD_CHANNEL,
  type BrowserShellSkillsGetResponse,
  type BrowserShellSkillsLoadResponse,
} from '@shared/skills/contracts'
import {
  AGENT_AUTH_CHANGED_EVENT,
  AGENT_AUTH_CONNECT_HARNESS_CHANNEL,
  AGENT_AUTH_GET_STATUSES_CHANNEL,
  type BrowserShellAgentAuthStatuses,
  type BrowserShellAgentHarnessConnectRequest,
  type BrowserShellAgentHarnessConnectResponse,
} from '@shared/agent-auth/contracts'
import {
  WORKOS_AUTH_CHANGED_EVENT,
  WORKOS_AUTH_GET_SESSION_CHANNEL,
  WORKOS_AUTH_OPEN_LEGAL_DOCUMENT_CHANNEL,
  WORKOS_AUTH_PASSWORD_SIGN_IN_CHANNEL,
  WORKOS_AUTH_PASSWORD_SIGN_UP_CHANNEL,
  WORKOS_AUTH_SIGN_IN_CHANNEL,
  WORKOS_AUTH_SIGN_OUT_CHANNEL,
  WORKOS_AUTH_VERIFY_EMAIL_CHANNEL,
  type BrowserShellWorkOSAuthActionResult,
  type BrowserShellWorkOSAuthPasswordRequest,
  type BrowserShellWorkOSAuthPasswordResult,
  type BrowserShellWorkOSAuthSession,
  type BrowserShellWorkOSAuthSignInRequest,
  type BrowserShellWorkOSAuthVerifyEmailRequest,
} from '@shared/workos-auth/contracts'
import type { AuthLegalDocument } from '@shared/workos-auth/legal-documents'
import {
  PROJECT_GIT_CHECKOUT_BRANCH_CHANNEL,
  PROJECT_GIT_BRANCH_DIFF_CHANNEL,
  PROJECT_GIT_BRANCH_DIFF_CANCEL_CHANNEL,
  PROJECT_GIT_BRANCH_DIFF_ENUMERATE_CHANNEL,
  PROJECT_GIT_BRANCH_DIFF_PATH_SUMMARY_CHANNEL,
  PROJECT_GIT_BRANCH_DIFF_FILE_CHANNEL,
  PROJECT_GIT_BRANCH_DIFF_FILES_CHANNEL,
  PROJECT_GIT_TURN_DIFF_ENUMERATE_CHANNEL,
  PROJECT_GIT_TURN_DIFF_FILES_CHANNEL,
  PROJECT_GIT_CHANGED_EVENT,
  PROJECT_GIT_COMMIT_AND_CHECKOUT_BRANCH_CHANNEL,
  PROJECT_GIT_CREATE_AND_CHECKOUT_BRANCH_CHANNEL,
  PROJECT_GIT_OPEN_FILE_CHANNEL,
  PROJECT_GIT_STATUS_CHANNEL,
  PROJECT_GIT_HEIGHT_TRACE_CHANNEL,
  PROJECT_GIT_UNWATCH_CHANGES_CHANNEL,
  PROJECT_GIT_WATCH_CHANGES_CHANNEL,
  type ProjectGitChangedEvent,
  type ProjectGitBranchDiffEnumerateRequest,
  type ProjectGitBranchDiffEnumerateResponse,
  type ProjectGitBranchDiffCancelRequest,
  type ProjectGitBranchDiffCancelResponse,
  type ProjectGitBranchDiffPathSummaryRequest,
  type ProjectGitBranchDiffPathSummaryResponse,
  type ProjectGitBranchDiffFileRequest,
  type ProjectGitBranchDiffFileResponse,
  type ProjectGitBranchDiffFilesRequest,
  type ProjectGitBranchDiffFilesResponse,
  type ProjectGitTurnDiffEnumerateRequest,
  type ProjectGitTurnDiffEnumerateResponse,
  type ProjectGitTurnDiffFilesRequest,
  type ProjectGitTurnDiffFilesResponse,
  type ProjectGitBranchDiffRequest,
  type ProjectGitBranchDiffResponse,
  type ProjectGitCheckoutBranchRequest,
  type ProjectGitCommitAndCheckoutBranchRequest,
  type ProjectGitOpenFileRequest,
  type ProjectGitOpenFileResponse,
  type ProjectGitStatusRequest,
  type ProjectGitStatusResponse,
  type ProjectGitUnwatchChangesRequest,
  type ProjectGitUnwatchChangesResponse,
  type ProjectGitWatchChangesRequest,
  type ProjectGitWatchChangesResponse,
} from '@shared/project-git/contracts'
import {
  PROJECT_SETTINGS_CHANGED_EVENT,
  PROJECT_SETTINGS_GET_CHANNEL,
  PROJECT_SETTINGS_OPEN_FILE_CHANNEL,
  PROJECT_SETTINGS_RESET_LOCAL_CHANNEL,
  PROJECT_SETTINGS_UPDATE_LOCAL_CHANNEL,
  type BrowserShellProjectSettingsApi,
  type BrowserShellProjectSettingsChangedEvent,
  type BrowserShellProjectSettingsGetRequest,
  type BrowserShellProjectSettingsOpenFileRequest,
  type BrowserShellProjectSettingsOpenFileResponse,
  type BrowserShellProjectSettingsResetLocalRequest,
  type BrowserShellProjectSettingsResponse,
  type BrowserShellProjectSettingsUpdateLocalRequest,
} from '@shared/project-settings/contracts'
import {
  WORKTREE_CREATE_CHANNEL,
  WORKTREE_CREATION_PREPARED_EVENT,
  WORKTREE_CREATE_WITH_DIALOG_CHANNEL,
  WORKTREE_DELETE_CHANNEL,
  WORKTREE_DELETE_WITH_CONFIRMATION_CHANNEL,
  WORKTREE_DELETION_ACCEPTED_EVENT,
  WORKTREE_DELETION_FINISHED_EVENT,
  type BrowserShellWorktreeDeletionFinishedPayload,
  WORKTREE_CLOSE_TABS_EVENT,
  WORKTREE_CLOSE_TABS_RESULT_CHANNEL,
  type WorktreeCloseTabsRequest,
  WORKTREE_GET_SETUP_CHANNEL,
  WORKTREE_LIST_CHANNEL,
  WORKTREE_RENAME_CHANNEL,
  WORKTREE_RUN_SETUP_CHANNEL,
  WORKTREE_SHOW_FAILURE_CHANNEL,
  type BrowserShellWorktreeFailureDialogRequest,
  type BrowserShellWorktreeFailureDialogAction,
  type BrowserShellCreateWorktreeRequest,
  type BrowserShellCreateWorktreeResponse,
  type BrowserShellCreateWorktreeWithDialogRequest,
  type BrowserShellCreateWorktreeWithDialogResponse,
  type BrowserShellDeleteWorktreeRequest,
  type BrowserShellDeleteWorktreeResponse,
  type BrowserShellDeleteWorktreeWithConfirmationRequest,
  type BrowserShellDeleteWorktreeWithConfirmationResponse,
  type BrowserShellListWorktreesResponse,
  type BrowserShellRenameWorktreeRequest,
  type BrowserShellRenameWorktreeResponse,
  type BrowserShellWorktreeSetupRequest,
  type BrowserShellWorktreeSetupResponse,
  type BrowserShellWorktreeDeletionAcceptedPayload,
  type BrowserShellWorktreeCreationPreparedPayload,
} from '@shared/worktrees/contracts'
import { ADD_PROJECT_CHOOSE_CHANNEL, type BrowserShellChooseProjectResponse } from '@shared/workspaces/add-project'
import {
  RECENT_WORKSPACES_CHANGED_EVENT,
  RECENT_WORKSPACES_CLEAR_CHANNEL,
  RECENT_WORKSPACES_DELETE_ARCHIVED_CHANNEL,
  RECENT_WORKSPACES_FORGET_CHANNEL,
  RECENT_WORKSPACES_LIST_CHANNEL,
  RECENT_WORKSPACES_RECORD_CHANNEL,
  RECENT_WORKSPACES_REMOVE_CHANNEL,
  RECENT_WORKSPACES_RESTORE_CHANNEL,
  type BrowserShellDeleteArchivedWorkspaceRequest,
  type BrowserShellForgetRecentWorkspaceRequest,
  type BrowserShellRecentWorkspacesResponse,
  type BrowserShellRecordRecentWorkspaceRequest,
  type BrowserShellRemoveRecentWorkspaceRequest,
  type BrowserShellRestoreArchivedWorkspaceRequest,
} from '@shared/workspaces/recent-workspaces'
import {
  TERMINAL_EVENT_SUBSCRIBE_CHANNEL,
  TERMINAL_EVENT_UNSUBSCRIBE_CHANNEL,
  TERMINAL_LIST_CHANNEL,
  TERMINAL_RESIZE_CHANNEL,
  TERMINAL_OUTPUT_PAUSED_CHANNEL,
  TERMINAL_RUN_PROJECT_SCRIPT_CHANNEL,
  TERMINAL_START_CHANNEL,
  TERMINAL_STOP_CHANNEL,
  TERMINAL_STOP_SESSION_CHANNEL,
  TERMINAL_WRITE_CHANNEL,
  terminalDataChannel,
  terminalStateChannel,
  type BrowserShellTerminalApi,
  type BrowserShellTerminalActionResponse,
  type BrowserShellTerminalDataEvent,
  type BrowserShellTerminalEventSubscriptionRequest,
  type BrowserShellTerminalListRequest,
  type BrowserShellTerminalResizeRequest,
  type BrowserShellTerminalOutputPausedRequest,
  type BrowserShellTerminalRunProjectScriptRequest,
  type BrowserShellTerminalSnapshot,
  type BrowserShellTerminalStartRequest,
  type BrowserShellTerminalStartResponse,
  type BrowserShellTerminalStopRequest,
  type BrowserShellTerminalStopSessionRequest,
  type BrowserShellTerminalWriteRequest,
} from '@shared/terminal/contracts'
import {
  PWA_CONFIRM_INSTALL_CHANNEL,
  PWA_CONFIRM_OPEN_APP_WINDOW_CHANNEL,
  PWA_GET_WINDOW_CONTEXT_CHANNEL,
  PWA_OPEN_APP_WINDOW_CHANNEL,
  type PwaConfirmInstallRequest,
  type PwaConfirmInstallResponse,
  type PwaConfirmOpenAppWindowRequest,
  type PwaConfirmOpenAppWindowResponse,
  type PwaOpenAppWindowRequest,
  type PwaOpenAppWindowResponse,
  type PwaWindowContext,
} from '@shared/pwa/contracts'
import {
  EXTENSION_CONFIRM_INSTALL_CHANNEL,
  EXTENSION_GET_BROWSER_DISPLAY_NAME_CHANNEL,
  type BrowserShellExtensionBrowserDisplayNameResponse,
  type BrowserShellExtensionInstallConfirmRequest,
  type BrowserShellExtensionInstallConfirmResponse,
} from '@shared/browser-extensions/install-contracts'
import {
  DEVTOOLS_CLOSE_WINDOW_CHANNEL,
  DEVTOOLS_OPEN_WINDOW_CHANNEL,
  type DevToolsWindowRequest,
  type DevToolsWindowResponse,
} from '@shared/devtools/contracts'
import {
  EXTENSIONS_ACTION_UPDATED_EVENT,
  EXTENSIONS_CHANGED_EVENT,
  EXTENSIONS_COMMAND_SHORTCUT_SUSPENSION_CHANGED_EVENT,
  EXTENSIONS_COMMAND_UPDATED_EVENT,
  EXTENSIONS_EXECUTE_ACTION_CHANNEL,
  EXTENSIONS_EXECUTE_COMMAND_CHANNEL,
  EXTENSIONS_GET_ACTIONS_CHANNEL,
  EXTENSIONS_GET_COMMANDS_CHANNEL,
  EXTENSIONS_GET_INCOGNITO_ACCESS_CHANNEL,
  EXTENSIONS_LIST_CHANNEL,
  EXTENSIONS_LOAD_CHANNEL,
  EXTENSIONS_REMOVE_CHANNEL,
  EXTENSIONS_SET_INCOGNITO_ACCESS_CHANNEL,
  type BrowserShellExtensionExecuteActionRequest,
  type BrowserShellExtensionExecuteCommandRequest,
  type BrowserShellExtensionLoadRequest,
  type BrowserShellExtensionRemoveRequest,
  type BrowserShellExtensionSetIncognitoAccessRequest,
  type BrowserShellExtensionTabScopedRequest,
} from '@shared/browser-extensions/contracts'
import {
  EXTENSION_ACTIONS_CHANGED_EVENT,
  EXTENSION_ACTIONS_EXECUTE_CHANNEL,
  EXTENSION_ACTIONS_HIDE_POPUP_CHANNEL,
  EXTENSION_ACTIONS_INSPECT_POPUP_CHANNEL,
  EXTENSION_ACTIONS_LIST_CHANNEL,
  EXTENSION_ACTIONS_POPUP_CLOSED_EVENT,
  EXTENSION_ACTIONS_SET_PINNED_CHANNEL,
  EXTENSION_ACTIONS_SHOW_CONTEXT_MENU_CHANNEL,
  EXTENSION_ACTIONS_SHOW_MENU_CHANNEL,
  EXTENSION_ACTIONS_SHOW_POPUP_CHANNEL,
  type BrowserShellExtensionActionMenuShowRequest,
  type BrowserShellExtensionActionMenuShowResponse,
  type BrowserShellExtensionActionContextMenuShowRequest,
  type BrowserShellExtensionActionContextMenuShowResponse,
  type BrowserShellExtensionActionExecuteRequest,
  type BrowserShellExtensionActionExecuteResponse,
  type BrowserShellExtensionActionHidePopupRequest,
  type BrowserShellExtensionActionInspectPopupRequest,
  type BrowserShellExtensionActionInspectPopupResponse,
  type BrowserShellExtensionActionListRequest,
  type BrowserShellExtensionActionListResponse,
  type BrowserShellExtensionActionPopupClosedEvent,
  type BrowserShellExtensionActionsChangedEvent,
  type BrowserShellExtensionActionSetPinnedRequest,
  type BrowserShellExtensionActionSetPinnedResponse,
  type BrowserShellExtensionActionShowPopupRequest,
  type BrowserShellExtensionActionShowPopupResponse,
} from '@shared/browser-extensions/action-contracts'
import {
  PRIVATE_BROWSING_CLOSE_WINDOWS_CHANNEL,
  PRIVATE_BROWSING_OPEN_WINDOW_CHANNEL,
  type BrowserShellClosePrivateWindowsResponse,
  type BrowserShellOpenPrivateWindowRequest,
  type BrowserShellOpenPrivateWindowResponse,
} from '@shared/private-browsing/contracts'
import {
  CONTENT_BLOCKING_GET_SITE_STATE_CHANNEL,
  CONTENT_BLOCKING_SET_SITE_ENABLED_CHANNEL,
  type BrowserShellContentBlockingSetSiteEnabledRequest,
  type BrowserShellContentBlockingSiteRequest,
  type BrowserShellContentBlockingSiteState,
} from '@shared/content-blocking/contracts'
import {
  NATIVE_BROWSER_CREDENTIALS_CHOOSE_CHANNEL,
  NATIVE_BROWSER_CREDENTIALS_FILL_CHANNEL,
  NATIVE_BROWSER_CREDENTIALS_GET_SUGGESTIONS_CHANNEL,
  NATIVE_BROWSER_RECENTLY_CLOSED_GET_CHANNEL,
  NATIVE_BROWSER_SAVED_GROUPS_GET_CHANNEL,
  NATIVE_BROWSER_SAVED_GROUPS_OPEN_CHANNEL,
  NATIVE_BROWSER_SAVED_GROUPS_REMOVE_CHANNEL,
  NATIVE_BROWSER_SAVED_GROUPS_SAVE_CHANNEL,
  NATIVE_BROWSER_SESSION_GET_CHANNEL,
  NATIVE_BROWSER_SESSION_GET_WINDOW_CHANNEL,
  NATIVE_BROWSER_SESSION_GET_WINDOWS_CHANNEL,
  NATIVE_BROWSER_SESSION_SET_WINDOW_CHANNEL,
  type NativeBrowserCredentialChooseRequest,
  type NativeBrowserCredentialChooseResponse,
  type NativeBrowserCredentialFillRequest,
  type NativeBrowserCredentialFillResponse,
  type NativeBrowserCredentialSuggestionsRequest,
  type NativeBrowserCredentialSuggestionsResponse,
  type NativeBrowserGroupTabsRequest,
  type NativeBrowserTabGroupSnapshot,
  type NativeBrowserMoveGroupRequest,
  type NativeBrowserOpenSavedGroupRequest,
  type NativeBrowserSavedGroupRequest,
  type NativeBrowserSessionWindowRequest,
  type NativeBrowserSetSessionWindowRequest,
  type NativeBrowserTabBooleanMutation,
  type NativeBrowserTabMoveRequest,
  type NativeBrowserTabMutation,
  type NativeBrowserTabNavigateRequest,
  type NativeBrowserTabReloadRequest,
  type NativeBrowserTabSnapshot,
  type NativeBrowserTabsSnapshot,
  type NativeBrowserUngroupTabsRequest,
  type NativeBrowserUpdateGroupRequest,
} from '@shared/native-browser/contracts'
import {
  PRINT_PREVIEW_CLOSE_SURFACE_CHANNEL,
  PRINT_PREVIEW_SHOW_SURFACE_CHANNEL,
  PRINT_TAB_CHANNEL,
  PRINT_TAB_TO_PDF_CHANNEL,
  type BrowserShellPrintTabRequest,
  type BrowserShellPrintTabResponse,
  type BrowserShellPrintTabToPdfRequest,
  type BrowserShellPrintTabToPdfResponse,
  type PrintPreviewCloseSurfaceRequest,
  type PrintPreviewShowSurfaceRequest,
  type PrintPreviewShowSurfaceResponse,
} from '@shared/print/contracts'
import {
  TAB_CONTEXT_MENU_SHOW_CHANNEL,
  type TabContextMenuShowRequest,
  type TabContextMenuShowResponse,
} from '@shared/tabs/tab-context-menu'
import {
  normalizeBrowserShellTabSessionSnapshot,
  TAB_SESSION_INITIAL_ARGUMENT,
  TAB_SESSION_LOAD_CHANNEL,
  TAB_SESSION_FLUSH_COMPLETE_CHANNEL,
  TAB_SESSION_FLUSH_REQUEST_EVENT,
  TAB_SESSION_SAVE_CHANNEL,
  type BrowserShellTabSessionSnapshot,
} from '@shared/tabs/tab-session'
import {
  RECENTLY_CLOSED_TABS_CLEAR_CHANNEL,
  RECENTLY_CLOSED_ENTRIES_REMOVE_CHANNEL,
  RECENTLY_CLOSED_TAB_GROUPS_RECORD_CHANNEL,
  RECENTLY_CLOSED_TABS_LIST_CHANNEL,
  RECENTLY_CLOSED_TABS_RECORD_CHANNEL,
  RECENTLY_CLOSED_WINDOWS_RESTORE_CHANNEL,
  type BrowserShellRecentlyClosedEntryRemoveRequest,
  type BrowserShellRecentlyClosedTabGroupRecordRequest,
  type BrowserShellRecentlyClosedTabRecordRequest,
  type BrowserShellRecentlyClosedTabsListRequest,
  type BrowserShellRecentlyClosedTabsSnapshot,
  type BrowserShellRecentlyClosedWindowRestoreRequest,
  type BrowserShellRecentlyClosedWindowRestoreResponse,
} from '@shared/tabs/recently-closed'
import {
  SAVED_TAB_GROUPS_LIST_CHANNEL,
  SAVED_TAB_GROUPS_ENSURE_CHANNEL,
  SAVED_TAB_GROUPS_OPEN_CHANNEL,
  SAVED_TAB_GROUPS_REMOVE_CHANNEL,
  SAVED_TAB_GROUPS_SAVE_CHANNEL,
  type BrowserShellSavedTabGroup,
  type BrowserShellSavedTabGroupEnsureRequest,
  type BrowserShellSavedTabGroupOpenRequest,
  type BrowserShellSavedTabGroupOpenResponse,
  type BrowserShellSavedTabGroupRemoveRequest,
  type BrowserShellSavedTabGroupRemoveResponse,
  type BrowserShellSavedTabGroupSaveRequest,
  type BrowserShellSavedTabGroupsListRequest,
} from '@shared/tabs/saved-tab-groups'
import {
  UPDATE_CHECK_CHANNEL,
  UPDATE_DOWNLOAD_CHANNEL,
  UPDATE_GET_STATE_CHANNEL,
  UPDATE_INSTALL_CHANNEL,
  UPDATE_SET_CHANNEL_CHANNEL,
  UPDATE_STATE_EVENT,
  type BrowserShellUpdateActionResult,
  type BrowserShellUpdateState,
} from '@shared/updates/contracts'
import type { DesktopUpdateChannel } from '@sandbox-technologies/release-kit/desktop'
import {
  CONTENT_FETCH_EXTRACT_CHANNEL,
  CONTENT_FETCH_PREFETCH_HINT_CHANNEL,
  CONTENT_FETCH_SOURCES_GET_CHANNEL,
  type ExtractRequest,
  type ExtractResponse,
  type PrefetchHintPayload,
  type SourcesGetRequest,
  type SourcesGetResponse,
} from '@shared/content-fetch/tab-attachment-contracts'
import {
  DEFAULT_BROWSER_GET_STATUS_CHANNEL,
  DEFAULT_BROWSER_SET_CHANNEL,
  type DefaultBrowserStatus,
  type SetDefaultBrowserResponse,
} from '@shared/default-browser/contracts'
import {
  DEBUG_LOG_RECORD_CHANNEL,
  type BrowserShellDebugLogPayload,
} from '@shared/debug-log/contracts'
import {
  agentHarnessApi,
  browserHarnessCursorApi,
  browserHarnessPaneApi,
  browserHarnessPreviewApi,
  browserHarnessSyntheticInputApi,
} from '@preload/features/browser-harness/api'
import { cloudVmApi } from '@preload/features/cloud-agents/api'
import { agentTabsApi } from '@preload/features/tabs/agent-tabs-api'
import { profilesApi } from '@preload/features/profiles/api'
import { parseMacOSMajorVersion } from '@shared/platform/macos-version'

function decodeBase64UrlPayload(encoded: string): string {
  const normalized = encoded.replace(/-/g, '+').replace(/_/g, '/')
  const paddingLength = (4 - (normalized.length % 4)) % 4
  return Buffer.from(`${normalized}${'='.repeat(paddingLength)}`, 'base64').toString('utf8')
}

function readInitialTabSessionArgument(): BrowserShellTabSessionSnapshot | null {
  const argument = process.argv.find((value) => value.startsWith(TAB_SESSION_INITIAL_ARGUMENT))
  if (!argument) return null
  try {
    const encoded = argument.slice(TAB_SESSION_INITIAL_ARGUMENT.length)
    const decoded = decodeBase64UrlPayload(encoded)
    return normalizeBrowserShellTabSessionSnapshot(JSON.parse(decoded))
  } catch (error) {
    console.warn('[browser-shell] failed to parse initial tab session snapshot', error)
    return null
  }
}

let initialTabSessionSnapshot = readInitialTabSessionArgument()

function contentFetchResponseChannel(requestId: string): string {
  return `${CONTENT_FETCH_EXTRACT_CHANNEL}:reply:${requestId}`
}

const pendingOpenUrlQueue = createPendingOpenUrlQueue()

ipcRenderer.on(
  OPEN_URL_IN_TAB_EVENT,
  (_event: IpcRendererEvent, request: OpenUrlInTabRequest) => {
    pendingOpenUrlQueue.receive(request)
  },
)

const openChatFromHistoryCallbacks = new Set<(request: ChatConversationOpenFromHistoryRequest) => void>()
const pendingOpenChatFromHistoryRequests: ChatConversationOpenFromHistoryRequest[] = []

ipcRenderer.on(
  CHAT_CONVERSATION_OPEN_FROM_HISTORY_EVENT,
  (_event: IpcRendererEvent, request: ChatConversationOpenFromHistoryRequest) => {
    if (!request?.conversationId) return
    if (openChatFromHistoryCallbacks.size === 0) {
      pendingOpenChatFromHistoryRequests.push(request)
      return
    }
    for (const callback of openChatFromHistoryCallbacks) {
      callback(request)
    }
  },
)

function onOpenChatFromHistory(callback: (request: ChatConversationOpenFromHistoryRequest) => void): () => void {
  openChatFromHistoryCallbacks.add(callback)
  const pending = pendingOpenChatFromHistoryRequests.splice(0)
  for (const request of pending) {
    callback(request)
  }
  return () => {
    openChatFromHistoryCallbacks.delete(callback)
  }
}

interface TerminalReplayCursorEntry {
  generation: number
  ownerId?: string
}

const terminalEventSubscriptionCounts = new Map<string, number>()
const terminalReplayCursors = new Map<string, number>()
const terminalReplayCursorEntries = new Map<string, TerminalReplayCursorEntry>()
let nextTerminalReplayCursorGeneration = 0

function retireTerminalReplayCursor(
  terminalId: string,
  options: { generation?: number; maxGeneration?: number; ownerId?: string } = {},
): boolean {
  const entry = terminalReplayCursorEntries.get(terminalId)
  if (!entry) return false
  if (options.generation !== undefined && entry.generation !== options.generation) return false
  if (options.maxGeneration !== undefined && entry.generation > options.maxGeneration) return false
  if (options.ownerId !== undefined && entry.ownerId !== options.ownerId) return false
  terminalReplayCursors.delete(terminalId)
  terminalReplayCursorEntries.delete(terminalId)
  return true
}

function retainTerminalEventSubscription(channel: string, replayCursor?: number): () => void {
  let released = false
  const count = terminalEventSubscriptionCounts.get(channel) ?? 0
  terminalEventSubscriptionCounts.set(channel, count + 1)
  if (count === 0) {
    ipcRenderer.send(TERMINAL_EVENT_SUBSCRIBE_CHANNEL, {
      channel,
      ...(replayCursor === undefined ? {} : { replayCursor }),
    } satisfies BrowserShellTerminalEventSubscriptionRequest)
  }

  return () => {
    if (released) return
    released = true
    const current = terminalEventSubscriptionCounts.get(channel) ?? 0
    if (current <= 1) {
      terminalEventSubscriptionCounts.delete(channel)
      ipcRenderer.send(TERMINAL_EVENT_UNSUBSCRIBE_CHANNEL, { channel })
      return
    }
    terminalEventSubscriptionCounts.set(channel, current - 1)
  }
}

function createBrowserShellTerminalApi(): BrowserShellTerminalApi {
  return {
    start: async (request: BrowserShellTerminalStartRequest) => {
      const generation = ++nextTerminalReplayCursorGeneration
      const response = await ipcRenderer.invoke(
        TERMINAL_START_CHANNEL,
        request,
      ) as BrowserShellTerminalStartResponse
      if (response.success) {
        const existing = terminalReplayCursorEntries.get(response.snapshot.id)
        if (!existing || existing.generation <= generation) {
          terminalReplayCursors.set(response.snapshot.id, response.replayCursor)
          terminalReplayCursorEntries.set(response.snapshot.id, {
            generation,
            ownerId: request.ownerId,
          })
        }
        return { ...response, replayCursorToken: generation }
      }
      return response
    },
    write: (request: BrowserShellTerminalWriteRequest) => {
      return ipcRenderer.invoke(TERMINAL_WRITE_CHANNEL, request) as Promise<BrowserShellTerminalActionResponse>
    },
    resize: (request: BrowserShellTerminalResizeRequest) => {
      return ipcRenderer.invoke(TERMINAL_RESIZE_CHANNEL, request) as Promise<BrowserShellTerminalActionResponse>
    },
    setOutputPaused: (request: BrowserShellTerminalOutputPausedRequest) =>
      ipcRenderer.invoke(TERMINAL_OUTPUT_PAUSED_CHANNEL, request) as Promise<BrowserShellTerminalActionResponse>,
    runProjectScript: (request: BrowserShellTerminalRunProjectScriptRequest) => {
      return ipcRenderer.invoke(
        TERMINAL_RUN_PROJECT_SCRIPT_CHANNEL,
        request,
      ) as Promise<BrowserShellTerminalActionResponse>
    },
    stop: async (request: BrowserShellTerminalStopRequest) => {
      const stopGeneration = nextTerminalReplayCursorGeneration
      retireTerminalReplayCursor(request.terminalId, {
        maxGeneration: stopGeneration,
        ownerId: request.ownerId,
      })
      const response = await ipcRenderer.invoke(
        TERMINAL_STOP_CHANNEL,
        request,
      ) as BrowserShellTerminalActionResponse
      if (response.success) {
        retireTerminalReplayCursor(request.terminalId, {
          maxGeneration: stopGeneration,
          ownerId: request.ownerId,
        })
      }
      return response
    },
    stopSession: async (request: BrowserShellTerminalStopSessionRequest) => {
      const stopGeneration = nextTerminalReplayCursorGeneration
      const response = await ipcRenderer.invoke(
        TERMINAL_STOP_SESSION_CHANNEL,
        request,
      ) as BrowserShellTerminalActionResponse
      if (response.success && response.snapshot?.id) {
        retireTerminalReplayCursor(response.snapshot.id, {
          maxGeneration: stopGeneration,
          ownerId: request.ownerId,
        })
      }
      return response
    },
    list: (request?: BrowserShellTerminalListRequest) => {
      return ipcRenderer.invoke(TERMINAL_LIST_CHANNEL, request) as Promise<BrowserShellTerminalSnapshot[]>
    },
    onData: (
      terminalId: string,
      callback: (payload: BrowserShellTerminalDataEvent) => void,
    ) => {
      const channel = terminalDataChannel(terminalId)
      const handler = (
        _event: IpcRendererEvent,
        payload: BrowserShellTerminalDataEvent,
      ) => {
        callback(payload)
      }
      ipcRenderer.on(channel, handler)
      const replayCursor = terminalReplayCursors.get(terminalId)
      const releaseSubscription = retainTerminalEventSubscription(channel, replayCursor)
      terminalReplayCursors.delete(terminalId)
      terminalReplayCursorEntries.delete(terminalId)
      return () => {
        ipcRenderer.removeListener(channel, handler)
        releaseSubscription()
      }
    },
    onState: (
      terminalId: string,
      callback: (snapshot: BrowserShellTerminalSnapshot) => void,
    ) => {
      const channel = terminalStateChannel(terminalId)
      const handler = (_event: IpcRendererEvent, snapshot: BrowserShellTerminalSnapshot) => {
        callback(snapshot)
      }
      ipcRenderer.on(channel, handler)
      const releaseSubscription = retainTerminalEventSubscription(channel)
      return () => {
        ipcRenderer.removeListener(channel, handler)
        releaseSubscription()
      }
    },
    retireReplayCursor: (terminalId: string, token?: number, ownerId?: string) => {
      retireTerminalReplayCursor(terminalId, { generation: token, ownerId })
    },
  }
}

type ProcessWithSystemVersion = NodeJS.Process & {
  getSystemVersion?: () => string
}

function getSystemVersion(): string | null {
  const getSystemVersion = (process as ProcessWithSystemVersion).getSystemVersion
  return typeof getSystemVersion === 'function' ? getSystemVersion() : null
}

const systemVersion = getSystemVersion()

type NativeBrowserCurrentWindowOperation =
  | 'getTabsSnapshot'
  | 'subscribeTabsChanged'
  | 'setActive'
  | 'setPinned'
  | 'setMuted'
  | 'setHighlighted'
  | 'setFrozen'
  | 'setAutoDiscardable'
  | 'move'
  | 'close'
  | 'duplicate'
  | 'navigate'
  | 'reload'
  | 'goBack'
  | 'goForward'
  | 'stop'
  | 'groupTabs'
  | 'ungroupTabs'
  | 'updateGroup'
  | 'moveGroup'

type NativeBrowserTabsChangedCallback = (snapshot: NativeBrowserTabsSnapshot) => void

function invokeNativeBrowserCurrentWindow(
  operation: NativeBrowserCurrentWindowOperation,
  request?: unknown,
  callback?: NativeBrowserTabsChangedCallback,
): unknown {
  return contextBridge.executeInMainWorld({
    func: (operationName: string, requestValue: unknown, tabsChangedCallback?: (snapshot: unknown) => void) => {
      type CurrentWindowTabGroup = {
        id: number
        groupId: number
        windowId: number
        collapsed: boolean
        color: string
        title?: string
        shared: boolean
        metadata?: unknown
      }
      type CurrentWindowTabState = {
        id: number
        audible?: boolean
        autoDiscardable?: boolean
        browserTabId?: number
        browserWindowId?: number
        discarded?: boolean
        frozen?: boolean
        groupId?: number
        highlighted?: boolean
        loading?: boolean
        muted?: boolean
        needsAttention?: boolean
        openerTabId?: number
        pinned?: boolean
        title?: string
        url?: string
      }
      type CurrentWindowTabHandle = CurrentWindowTabState & {
        goBack: () => void
        goForward: () => void
        loadURL: (url: string) => Promise<void> | void
        reload: (options?: { ignoreCache?: boolean }) => void
        setAudioMuted?: (muted: boolean) => void
        setAutoDiscardable?: (autoDiscardable: boolean) => boolean
        setFrozen?: (frozen: boolean) => boolean
        setHighlighted?: (highlighted: boolean) => boolean
        stop: () => void
      }
      type CurrentWindowLayoutLeaf = {
        kind: 'leaf'
        id: string
        tabId: number
      }
      type CurrentWindowLayoutSplit = {
        kind: 'split'
        id: string
        children: readonly CurrentWindowLayoutNode[]
      }
      type CurrentWindowLayoutNode = CurrentWindowLayoutLeaf | CurrentWindowLayoutSplit
      type CurrentWindowLayoutSlot = {
        id: string
        root: CurrentWindowLayoutNode
      }
      type CurrentWindowLayoutState = {
        slots: readonly CurrentWindowLayoutSlot[]
        activeSlotId: string | null
        focusedCellId: string | null
      }
      type CurrentWindowSnapshot = {
        activeTabId?: number | null
        ids: number[]
        states: CurrentWindowTabState[]
        groups: CurrentWindowTabGroup[]
        layout?: CurrentWindowLayoutState | null
      }
      type CurrentWindowNamespace = {
        closeTabs: (
          tabs: ReadonlyArray<CurrentWindowTabHandle>,
          options?: {
            chromePhase?: 'wait-for-close' | 'fast-if-no-beforeunload'
            snapshotMode?: 'full' | 'deferred'
            cause?: { source?: string; label?: string }
          },
        ) => Promise<{ closedTabIds: number[]; blockedTabIds: number[] }>
        duplicateTab: (source: CurrentWindowTabHandle) => CurrentWindowTabHandle
        fromId: (
          id: number,
          options?: {
            adopt?: boolean
            assumeInCurrentWindow?: boolean
            hydrate?: boolean
            initialObservedState?: Partial<CurrentWindowTabState>
            initialHydration?: 'full' | 'identity' | 'none'
          },
        ) => CurrentWindowTabHandle | null
        getCurrentWindowSnapshot: () => CurrentWindowSnapshot
        groupTabs: (
          tabs: ReadonlyArray<CurrentWindowTabHandle>,
          options?: {
            groupId?: number
            title?: string
            color?: string
            collapsed?: boolean
          },
        ) => number
        moveTabGroup: (groupId: number, index: number) => CurrentWindowTabGroup
        moveTabs: (
          tabs: ReadonlyArray<CurrentWindowTabHandle>,
          options: { placement: { index: number } },
        ) => unknown
        onCurrentWindowChanged: (
          callback: (ids: number[], details: { revision: number; layoutRevision: number }) => void,
        ) => () => void
        setTabPinned: (tab: CurrentWindowTabHandle, pinned: boolean) => boolean
        ungroupTabs: (tabs: ReadonlyArray<CurrentWindowTabHandle>) => boolean
        updateTabGroup: (
          groupId: number,
          properties: { collapsed?: boolean; color?: string; title?: string },
        ) => CurrentWindowTabGroup
      }
      type NativeBrowserMainWorldWindow = Window & {
        webContents?: CurrentWindowNamespace
        __browserShellNativeBrowserGroupKeys?: Map<string, number>
      }

      const root = window as NativeBrowserMainWorldWindow
      const namespace = root.webContents
      if (!namespace) throw new Error('nativeBrowser current-window tabs require page-world window.webContents')
      if (!root.__browserShellNativeBrowserGroupKeys) {
        root.__browserShellNativeBrowserGroupKeys = new Map<string, number>()
      }
      const groupKeys = root.__browserShellNativeBrowserGroupKeys

      const record = (value: unknown): Record<string, unknown> => (
        value && typeof value === 'object' ? value as Record<string, unknown> : {}
      )
      const numberValue = (value: unknown): number | null => {
        if (typeof value === 'number' && Number.isFinite(value)) return value
        if (typeof value === 'string' && value.trim()) {
          const parsed = Number(value)
          return Number.isFinite(parsed) ? parsed : null
        }
        return null
      }
      const stringValue = (value: unknown): string => (typeof value === 'string' ? value : '')
      const numberList = (value: unknown): number[] => {
        if (!Array.isArray(value)) return []
        const ids: number[] = []
        const seen = new Set<number>()
        for (const item of value) {
          const id = numberValue(item)
          if (id === null || id <= 0 || seen.has(id)) continue
          seen.add(id)
          ids.push(id)
        }
        return ids
      }
      const tabIdFrom = (value: unknown): number => {
        const request = record(value)
        const tabId = numberValue(request.tabId ?? request.id)
        if (tabId === null) throw new Error('nativeBrowser tab request requires a numeric tabId')
        return tabId
      }
      const groupKeyFrom = (request: Record<string, unknown>): string => stringValue(request.groupKey).trim()
      const rememberGroupKey = (request: Record<string, unknown>, groupId: number): void => {
        const groupKey = groupKeyFrom(request)
        if (!groupKey || !Number.isFinite(groupId) || groupId <= 0) return
        groupKeys.set(groupKey, groupId)
      }
      const groupIdFrom = (request: Record<string, unknown>): number | null => {
        const directGroupId = numberValue(request.groupId ?? request.id)
        if (directGroupId !== null && directGroupId > 0) return directGroupId
        const groupKey = groupKeyFrom(request)
        return groupKey ? groupKeys.get(groupKey) ?? null : null
      }
      const groupOptionsFrom = (request: Record<string, unknown>) => {
        const options: {
          groupId?: number
          title?: string
          color?: string
          collapsed?: boolean
        } = {}
        const groupId = groupIdFrom(request)
        if (groupId !== null) options.groupId = groupId
        if (typeof request.title === 'string') options.title = request.title
        if (typeof request.color === 'string') options.color = request.color
        if (typeof request.collapsed === 'boolean') options.collapsed = request.collapsed
        return options
      }
      const groupPropertiesFrom = (request: Record<string, unknown>) => {
        const properties: { collapsed?: boolean; color?: string; title?: string } = {}
        if (typeof request.title === 'string') properties.title = request.title
        if (typeof request.color === 'string') properties.color = request.color
        if (typeof request.collapsed === 'boolean') properties.collapsed = request.collapsed
        return properties
      }
      const browserTabIdFromState = (state: CurrentWindowTabState): number => (
        typeof state.browserTabId === 'number' && Number.isFinite(state.browserTabId) && state.browserTabId > 0
          ? state.browserTabId
          : state.id
      )
      const findStateByBrowserTabId = (
        snapshot: CurrentWindowSnapshot,
        tabId: number,
      ): CurrentWindowTabState | undefined => snapshot.states.find((state) => (
        state.id === tabId ||
        (typeof state.browserTabId === 'number' && state.browserTabId === tabId)
      ))
      const handleForBrowserTabId = (tabId: number): CurrentWindowTabHandle => {
        const snapshot = namespace.getCurrentWindowSnapshot()
        const state = findStateByBrowserTabId(snapshot, tabId)
        if (state) {
          const byWebContentsId = namespace.fromId(state.id, {
            adopt: true,
            assumeInCurrentWindow: true,
            initialObservedState: state,
          })
          if (byWebContentsId) return byWebContentsId
        }

        const direct = namespace.fromId(tabId, {
          adopt: true,
          assumeInCurrentWindow: true,
        })
        if (direct) return direct

        throw new Error(`nativeBrowser current-window tab not found: ${tabId}`)
      }
      const handlesForBrowserTabIds = (tabIds: number[]): CurrentWindowTabHandle[] => {
        return tabIds.map((tabId) => handleForBrowserTabId(tabId))
      }
      const tabIdsForGroupId = (groupId: number): number[] => {
        return namespace
          .getCurrentWindowSnapshot()
          .states
          .filter((state) => state.groupId === groupId)
          .map((state) => browserTabIdFromState(state))
      }
      const setHighlighted = (handle: CurrentWindowTabHandle, highlighted: boolean): boolean => {
        if (typeof handle.setHighlighted !== 'function') {
          throw new Error('nativeBrowser current-window tabs require ElectronWebContents.setHighlighted')
        }
        return handle.setHighlighted(highlighted)
      }
      const setMuted = (handle: CurrentWindowTabHandle, muted: boolean): void => {
        if (typeof handle.setAudioMuted !== 'function') {
          throw new Error('nativeBrowser current-window tabs require ElectronWebContents.setAudioMuted')
        }
        handle.setAudioMuted(muted)
      }
      const setFrozen = (handle: CurrentWindowTabHandle, frozen: boolean): boolean => {
        if (typeof handle.setFrozen !== 'function') {
          throw new Error('nativeBrowser current-window tabs require ElectronWebContents.setFrozen')
        }
        return handle.setFrozen(frozen)
      }
      const setAutoDiscardable = (handle: CurrentWindowTabHandle, autoDiscardable: boolean): boolean => {
        if (typeof handle.setAutoDiscardable !== 'function') {
          throw new Error('nativeBrowser current-window tabs require ElectronWebContents.setAutoDiscardable')
        }
        return handle.setAutoDiscardable(autoDiscardable)
      }
      const groupSnapshot = (
        snapshot: CurrentWindowSnapshot,
        group: CurrentWindowTabGroup,
      ): NativeBrowserTabGroupSnapshot => ({
        collapsed: group.collapsed,
        color: group.color,
        id: group.groupId,
        shared: group.shared,
        tabIds: snapshot.states
          .filter((state) => state.groupId === group.groupId)
          .map((state) => browserTabIdFromState(state)),
        title: group.title ?? '',
        windowId: group.windowId,
      })
      const findLayoutLeaf = (
        node: CurrentWindowLayoutNode | null | undefined,
        cellId: string | null | undefined,
      ): CurrentWindowLayoutLeaf | null => {
        if (!node || !cellId) return null
        if (node.kind === 'leaf') return node.id === cellId ? node : null
        if (!Array.isArray(node.children)) return null
        for (const child of node.children) {
          const found = findLayoutLeaf(child, cellId)
          if (found) return found
        }
        return null
      }
      const firstLayoutLeaf = (
        node: CurrentWindowLayoutNode | null | undefined,
      ): CurrentWindowLayoutLeaf | null => {
        if (!node) return null
        if (node.kind === 'leaf') return node
        if (!Array.isArray(node.children)) return null
        for (const child of node.children) {
          const found = firstLayoutLeaf(child)
          if (found) return found
        }
        return null
      }
      const focusedLayoutTabId = (
        layout: CurrentWindowLayoutState | null | undefined,
      ): number | null => {
        if (!layout || !Array.isArray(layout.slots)) return null
        const focusedCellId = typeof layout.focusedCellId === 'string' ? layout.focusedCellId : null
        const focusedSlot = focusedCellId
          ? layout.slots.find((candidate) => Boolean(findLayoutLeaf(candidate.root, focusedCellId))) ?? null
          : null
        const activeSlot = typeof layout.activeSlotId === 'string'
          ? layout.slots.find((candidate) => candidate.id === layout.activeSlotId) ?? null
          : null
        const slot = focusedSlot ?? activeSlot
        if (!slot) return null
        const leaf = findLayoutLeaf(slot.root, focusedCellId) ?? firstLayoutLeaf(slot.root)
        return leaf && typeof leaf.tabId === 'number' ? leaf.tabId : null
      }
      const activeTabIdFromSnapshot = (snapshot: CurrentWindowSnapshot): number | null => {
        if (typeof snapshot.activeTabId === 'number' && snapshot.ids.includes(snapshot.activeTabId)) {
          return snapshot.activeTabId
        }
        const highlightedStates = snapshot.states.filter((state) => state.highlighted === true)
        const focusedSlotTabId = focusedLayoutTabId(snapshot.layout)
        if (
          highlightedStates.length > 1 &&
          focusedSlotTabId !== null &&
          highlightedStates.some((state) => state.id === focusedSlotTabId)
        ) {
          return focusedSlotTabId
        }
        return highlightedStates[0]?.id ?? null
      }
      const tabSnapshotFromState = (
        snapshot: CurrentWindowSnapshot,
        state: CurrentWindowTabState,
        activeTabId: number | null = activeTabIdFromSnapshot(snapshot),
      ): NativeBrowserTabSnapshot => {
        const highlighted = state.highlighted === true
        const active = activeTabId !== null && state.id === activeTabId
        return {
          active,
          audible: state.audible === true,
          autoDiscardable: state.autoDiscardable !== false,
          browserSurfaceHosted: false,
          crashed: false,
          discarded: state.discarded === true,
          focused: active,
          frozen: state.frozen === true,
          groupId: typeof state.groupId === 'number' ? state.groupId : -1,
          highlighted,
          id: browserTabIdFromState(state),
          index: snapshot.ids.indexOf(state.id),
          loading: state.loading === true,
          muted: state.muted === true,
          needsAttention: state.needsAttention === true,
          openerTabId: typeof state.openerTabId === 'number' ? state.openerTabId : -1,
          pinned: state.pinned === true,
          selected: active,
          title: typeof state.title === 'string' ? state.title : '',
          url: typeof state.url === 'string' ? state.url : '',
          webContentsId: state.id,
          windowId: typeof state.browserWindowId === 'number' ? state.browserWindowId : 0,
        }
      }
      const tabsSnapshot = (): NativeBrowserTabsSnapshot => {
        const snapshot = namespace.getCurrentWindowSnapshot()
        const activeTabId = activeTabIdFromSnapshot(snapshot)
        return {
          groups: snapshot.groups.map((group) => groupSnapshot(snapshot, group)),
          surfaceTabs: [],
          tabs: snapshot.states.map((state) => tabSnapshotFromState(snapshot, state, activeTabId)),
          windowId: snapshot.states.find((state) => typeof state.browserWindowId === 'number')?.browserWindowId ?? 0,
        }
      }
      const tabSnapshot = (tabId: number): NativeBrowserTabSnapshot | null => {
        const snapshot = namespace.getCurrentWindowSnapshot()
        const state = findStateByBrowserTabId(snapshot, tabId)
        return state ? tabSnapshotFromState(snapshot, state) : null
      }
      const tabGroupSnapshot = (groupId: number): NativeBrowserTabGroupSnapshot | null => {
        const snapshot = namespace.getCurrentWindowSnapshot()
        const group = snapshot.groups.find((candidate) => candidate.groupId === groupId || candidate.id === groupId)
        return group ? groupSnapshot(snapshot, group) : null
      }

      const request = record(requestValue)
      switch (operationName) {
        case 'getTabsSnapshot':
          return tabsSnapshot()
        case 'subscribeTabsChanged':
          if (typeof tabsChangedCallback !== 'function') {
            throw new Error('nativeBrowser.onTabsChanged requires a callback')
          }
          return namespace.onCurrentWindowChanged(() => tabsChangedCallback(tabsSnapshot()))
        case 'setActive': {
          const tabId = tabIdFrom(request)
          const activated = setHighlighted(handleForBrowserTabId(tabId), true)
          return activated === false ? null : tabSnapshot(tabId)
        }
        case 'setPinned': {
          const tabId = tabIdFrom(request)
          namespace.setTabPinned(handleForBrowserTabId(tabId), Boolean(request.value))
          return tabSnapshot(tabId)
        }
        case 'setMuted': {
          const tabId = tabIdFrom(request)
          setMuted(handleForBrowserTabId(tabId), Boolean(request.value))
          return tabSnapshot(tabId)
        }
        case 'setHighlighted': {
          const tabId = tabIdFrom(request)
          setHighlighted(handleForBrowserTabId(tabId), Boolean(request.value))
          return tabSnapshot(tabId)
        }
        case 'setFrozen': {
          const tabId = tabIdFrom(request)
          setFrozen(handleForBrowserTabId(tabId), Boolean(request.value))
          return tabSnapshot(tabId)
        }
        case 'setAutoDiscardable': {
          const tabId = tabIdFrom(request)
          setAutoDiscardable(handleForBrowserTabId(tabId), Boolean(request.value))
          return tabSnapshot(tabId)
        }
        case 'move': {
          const tabId = tabIdFrom(request)
          const index = numberValue(request.index)
          if (index === null) throw new Error('nativeBrowser.move requires a numeric index')
          namespace.moveTabs([handleForBrowserTabId(tabId)], { placement: { index } })
          return tabSnapshot(tabId)
        }
        case 'close': {
          const tabId = tabIdFrom(request)
          const handle = handleForBrowserTabId(tabId)
          return namespace.closeTabs([handle], {
            chromePhase: 'fast-if-no-beforeunload',
            snapshotMode: 'full',
            cause: { source: 'radius', label: 'browserShell.nativeBrowser.close' },
          }).then((result) => (
            result.closedTabIds.includes(handle.id) &&
            !result.blockedTabIds.includes(handle.id)
          ))
        }
        case 'duplicate': {
          const duplicated = namespace.duplicateTab(handleForBrowserTabId(tabIdFrom(request)))
          return tabSnapshot(browserTabIdFromState(duplicated))
        }
        case 'navigate': {
          const tabId = tabIdFrom(request)
          return Promise.resolve(handleForBrowserTabId(tabId).loadURL(String(request.url)))
            .then(() => tabSnapshot(tabId))
        }
        case 'reload': {
          const tabId = tabIdFrom(request)
          handleForBrowserTabId(tabId).reload({ ignoreCache: Boolean(request.bypassCache) })
          return tabSnapshot(tabId)
        }
        case 'goBack': {
          const tabId = tabIdFrom(request)
          handleForBrowserTabId(tabId).goBack()
          return tabSnapshot(tabId)
        }
        case 'goForward': {
          const tabId = tabIdFrom(request)
          handleForBrowserTabId(tabId).goForward()
          return tabSnapshot(tabId)
        }
        case 'stop': {
          const tabId = tabIdFrom(request)
          handleForBrowserTabId(tabId).stop()
          return tabSnapshot(tabId)
        }
        case 'groupTabs': {
          const tabIds = numberList(request.tabIds)
          if (!tabIds.length) return null
          const groupId = namespace.groupTabs(
            handlesForBrowserTabIds(tabIds),
            groupOptionsFrom(request),
          )
          rememberGroupKey(request, groupId)
          return tabGroupSnapshot(groupId)
        }
        case 'ungroupTabs': {
          const groupId = groupIdFrom(request)
          const tabIds = numberList(request.tabIds)
          const ungroupTabIds = tabIds.length || groupId === null
            ? tabIds
            : tabIdsForGroupId(groupId)
          if (!ungroupTabIds.length) return true
          return namespace.ungroupTabs(handlesForBrowserTabIds(ungroupTabIds))
        }
        case 'updateGroup': {
          const groupId = groupIdFrom(request)
          if (groupId === null) return null
          const group = namespace.updateTabGroup(groupId, groupPropertiesFrom(request))
          rememberGroupKey(request, group.groupId)
          return tabGroupSnapshot(group.groupId)
        }
        case 'moveGroup': {
          const groupId = groupIdFrom(request)
          const index = numberValue(request.index)
          if (groupId === null || index === null) return null
          const group = namespace.moveTabGroup(groupId, index)
          rememberGroupKey(request, group.groupId)
          return tabGroupSnapshot(group.groupId)
        }
        default:
          throw new Error(`Unsupported nativeBrowser current-window operation: ${operationName}`)
      }
    },
    args: [operation, request, callback],
  })
}

const pendingTabTearOutCache = createPendingTabTearOutCache(
  () => ipcRenderer.sendSync(TEAROUT_HAS_PENDING_CHANNEL) as boolean,
)

let omnibarOverlayAvailabilityPromise: Promise<boolean> | null = null
let omnibarOverlayAvailable = false

function getOmnibarOverlayAvailability(): boolean | Promise<boolean> {
  if (omnibarOverlayAvailable) return true
  if (omnibarOverlayAvailabilityPromise) return omnibarOverlayAvailabilityPromise
  omnibarOverlayAvailabilityPromise = ipcRenderer
    .invoke(OMNIBAR_OVERLAY_AVAILABILITY_CHANNEL)
    .then((available) => {
      omnibarOverlayAvailable = available === true
      return omnibarOverlayAvailable
    })
    .catch(() => false)
    .finally(() => {
      omnibarOverlayAvailabilityPromise = null
    })
  return omnibarOverlayAvailabilityPromise
}

// Prewarm the fast path. A negative result can change once the native shell
// attaches to this window, so the next activation must check again.
void Promise.resolve(getOmnibarOverlayAvailability())

const captureProductAnalyticsEvent: ProductAnalyticsCapture = (
  event: ProductAnalyticsEvent,
  properties?: ProductAnalyticsProperties,
) => {
  ipcRenderer.send(PRODUCT_ANALYTICS_CAPTURE_CHANNEL, event, properties)
}

export const browserShell = {
  windowSession: {
    connect: token => ipcRenderer.invoke(WINDOW_SESSION_CONNECT, token),
    disconnect: token => ipcRenderer.invoke(WINDOW_SESSION_DISCONNECT, token),
    command: (token, command) => ipcRenderer.invoke(WINDOW_SESSION_COMMAND, token, command),
    subscribe: listener => {
      const receive = (_event: IpcRendererEvent, value: Parameters<typeof listener>[0]) => listener(value)
      ipcRenderer.on(WINDOW_SESSION_EVENT, receive)
      return () => { ipcRenderer.removeListener(WINDOW_SESSION_EVENT, receive) }
    },
  } satisfies WindowSessionTransport,
  rampartPreview: createRampartPreviewBridge(),
  visualizations: {
    load: (request) => ipcRenderer.invoke(CHAT_VISUALIZATION_LOAD, request),
    saveState: (request) => ipcRenderer.invoke(CHAT_VISUALIZATION_SAVE_STATE, request),
    prepareFrame: (request) => ipcRenderer.invoke(CHAT_VISUALIZATION_PREPARE_FRAME, request),
    releaseFrame: (request) => ipcRenderer.invoke(CHAT_VISUALIZATION_RELEASE_FRAME, request),
  } satisfies ChatVisualizationApi,
  automation: {
    onRequest: (callback: (request: RadiusAutomationRendererRequest) => void) => {
      const listener = (_event: IpcRendererEvent, request: RadiusAutomationRendererRequest) => {
        callback(request)
      }
      ipcRenderer.on(RADIUS_AUTOMATION_RENDERER_REQUEST_CHANNEL, listener)
      return () => ipcRenderer.removeListener(RADIUS_AUTOMATION_RENDERER_REQUEST_CHANNEL, listener)
    },
    respond: (response: RadiusAutomationRendererResponse) => {
      ipcRenderer.send(RADIUS_AUTOMATION_RENDERER_RESPONSE_CHANNEL, response)
    },
    publish: (event: RadiusAutomationEventInput) => {
      ipcRenderer.send(RADIUS_AUTOMATION_RENDERER_EVENT_CHANNEL, event)
    },
  },
  platform: {
    os: process.platform,
    macOSMajorVersion: process.platform === 'darwin'
      ? parseMacOSMajorVersion(systemVersion)
      : null,
  },
  productAnalytics: {
    capture: captureProductAnalyticsEvent,
  },
  debugLog: (payload: BrowserShellDebugLogPayload) => {
    return ipcRenderer.invoke(DEBUG_LOG_RECORD_CHANNEL, payload) as Promise<boolean>
  },
  onSidebarDragDebugMarker: (callback: (event: SidebarDragDebugMarkerEvent) => void) => {
    const listener = (_event: IpcRendererEvent, payload: SidebarDragDebugMarkerEvent) => {
      callback(payload)
    }
    ipcRenderer.on(SIDEBAR_DRAG_DEBUG_MARKER_CHANNEL, listener)
    return () => ipcRenderer.removeListener(SIDEBAR_DRAG_DEBUG_MARKER_CHANNEL, listener)
  },
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  beginTabTearOutPreview: (request: BeginTearOutPreviewRequest) => {
    return ipcRenderer.invoke(TEAROUT_PREVIEW_BEGIN_CHANNEL, request) as Promise<BeginTearOutPreviewResponse>
  },
  beginTabTearOutLift: (request: BeginTearOutPreviewLiftRequest) => {
    return ipcRenderer.invoke(TEAROUT_PREVIEW_BEGIN_LIFT_CHANNEL, request) as Promise<boolean>
  },
  returnTabTearOutToDockedReplica: (request: ReturnTearOutToDockedReplicaRequest) => {
    return ipcRenderer.invoke(TEAROUT_PREVIEW_RETURN_TO_DOCKED_CHANNEL, request) as Promise<boolean>
  },
  consumePendingTabTearOut: () => {
    // Reading is not acceptance. Keep bootstrap suppressed until native
    // ownership and the target projection have both been acknowledged.
    return ipcRenderer.invoke(TEAROUT_CONSUME_PENDING_CHANNEL) as Promise<PendingTearOutAdoption | null>
  },
  openPagePopupWindow: (request: BrowserShellOpenPagePopupWindowRequest) => {
    return ipcRenderer.invoke(PAGE_POPUP_OPEN_WINDOW_CHANNEL, request) as Promise<BrowserShellOpenPagePopupWindowResponse>
  },
  openBrowserWindowForTest: () => {
    return ipcRenderer.invoke(
      PAGE_POPUP_OPEN_TEST_BROWSER_WINDOW_CHANNEL,
    ) as Promise<BrowserShellOpenPagePopupWindowResponse>
  },
  hasPendingTabTearOut: () => {
    return pendingTabTearOutCache.hasPending()
  },
  cancelTabTearOutPreview: (request: CancelTearOutPreviewRequest) => {
    return ipcRenderer.invoke(TEAROUT_PREVIEW_CANCEL_CHANNEL, request) as Promise<void>
  },
  getTabTearOutSplitIntent: (request: GetTearOutSplitIntentRequest) => {
    return ipcRenderer.invoke(TEAROUT_PREVIEW_GET_SPLIT_INTENT_CHANNEL, request) as Promise<'left' | 'right' | null>
  },
  commitTabTearOut: (request: CommitTearOutPreviewRequest) => {
    return ipcRenderer.invoke(TEAROUT_PREVIEW_COMMIT_CHANNEL, request) as Promise<void>
  },
  markTabTearOutTargetAdopted: (request: TargetTearOutAdoptedRequest) => {
    return (ipcRenderer.invoke(TEAROUT_TARGET_ADOPTED_CHANNEL, request) as Promise<void>)
      .then(() => { pendingTabTearOutCache.markConsumed() })
  },
  markTabTearOutTargetFailed: (request: TargetTearOutAdoptedRequest) => {
    return (ipcRenderer.invoke(TEAROUT_TARGET_FAILED_CHANNEL, request) as Promise<boolean>)
      .then((returned) => {
        if (returned) pendingTabTearOutCache.markConsumed()
        return returned
      })
  },
  onTabTearOutPendingAdoption: (callback: (payload: { previewSessionId: string }) => void) => {
    const handler = (_event: IpcRendererEvent, payload: { previewSessionId: string }) => {
      pendingTabTearOutCache.markAvailable()
      callback(payload)
    }
    ipcRenderer.on(TEAROUT_PENDING_AVAILABLE_EVENT, handler)
    return () => {
      ipcRenderer.removeListener(TEAROUT_PENDING_AVAILABLE_EVENT, handler)
    }
  },
  /**
   * Renderer-side TabsBar publishes its current tab-strip screen geometry
   * (cached per windowId in main) so cross-window tear-out drops can
   * hit-test the cursor against same-profile windows without an extra
   * round-trip per pointer move. Republished on mount/resize/tabs/move.
   */
  publishTearOutTargetBarLayout: (request: TearOutTargetBarLayoutRequest) => {
    ipcRenderer.send(TEAROUT_TARGET_BAR_LAYOUT_CHANNEL, request)
  },
  /**
   * Fire a one-shot trackpad haptic via NSHapticFeedbackManager. Used by
   * TabsBar during in-strip reordering so each neighbour-swap gets a
   * soft `alignment` tick. No-ops on non-darwin / non-haptic hardware.
   */
  performTearOutHapticFeedback: (pattern: TearOutHapticPattern) => {
    ipcRenderer.send(TEAROUT_PERFORM_HAPTIC_CHANNEL, pattern)
  },
  onTearOutTargetHoverEnter: (callback: (event: TearOutTargetHoverEnterEvent) => void) => {
    const handler = (_event: IpcRendererEvent, payload: TearOutTargetHoverEnterEvent) => {
      callback(payload)
    }
    ipcRenderer.on(TEAROUT_TARGET_HOVER_ENTER_EVENT, handler)
    return () => {
      ipcRenderer.removeListener(TEAROUT_TARGET_HOVER_ENTER_EVENT, handler)
    }
  },
  onTearOutTargetHoverUpdate: (callback: (event: TearOutTargetHoverUpdateEvent) => void) => {
    const handler = (_event: IpcRendererEvent, payload: TearOutTargetHoverUpdateEvent) => {
      callback(payload)
    }
    ipcRenderer.on(TEAROUT_TARGET_HOVER_UPDATE_EVENT, handler)
    return () => {
      ipcRenderer.removeListener(TEAROUT_TARGET_HOVER_UPDATE_EVENT, handler)
    }
  },
  onTearOutTargetHoverLeave: (callback: (event: TearOutTargetHoverLeaveEvent) => void) => {
    const handler = (_event: IpcRendererEvent, payload: TearOutTargetHoverLeaveEvent) => {
      callback(payload)
    }
    ipcRenderer.on(TEAROUT_TARGET_HOVER_LEAVE_EVENT, handler)
    return () => {
      ipcRenderer.removeListener(TEAROUT_TARGET_HOVER_LEAVE_EVENT, handler)
    }
  },
  onTearOutTargetCommit: (callback: (event: TearOutTargetCommitEvent) => void) => {
    const handler = (_event: IpcRendererEvent, payload: TearOutTargetCommitEvent) => {
      callback(payload)
    }
    ipcRenderer.on(TEAROUT_TARGET_COMMIT_EVENT, handler)
    return () => {
      ipcRenderer.removeListener(TEAROUT_TARGET_COMMIT_EVENT, handler)
    }
  },
  onTearOutSourceHoverState: (callback: (event: TearOutSourceHoverStateEvent) => void) => {
    const handler = (_event: IpcRendererEvent, payload: TearOutSourceHoverStateEvent) => {
      callback(payload)
    }
    ipcRenderer.on(TEAROUT_SOURCE_HOVER_STATE_EVENT, handler)
    return () => {
      ipcRenderer.removeListener(TEAROUT_SOURCE_HOVER_STATE_EVENT, handler)
    }
  },
  updateTabTearOutPreview: (request: UpdateTearOutPreviewRequest) => {
    return ipcRenderer.invoke(TEAROUT_PREVIEW_UPDATE_CHANNEL, request) as Promise<void>
  },
  getTabTearOutDebugConfig: () => {
    return ipcRenderer.invoke(TEAROUT_DEBUG_GET_CONFIG_CHANNEL) as Promise<TabTearOutDebugConfig>
  },
  updateTabTearOutDebugConfig: (patch: DeepPartial<TabTearOutDebugConfig>) => {
    return ipcRenderer.invoke(
      TEAROUT_DEBUG_UPDATE_CONFIG_CHANNEL,
      patch,
    ) as Promise<TabTearOutDebugConfig>
  },
  resetTabTearOutDebugConfig: () => {
    return ipcRenderer.invoke(TEAROUT_DEBUG_RESET_CONFIG_CHANNEL) as Promise<TabTearOutDebugConfig>
  },
  getTabTearOutDebugRuns: () => {
    return ipcRenderer.invoke(TEAROUT_DEBUG_GET_RUNS_CHANNEL) as Promise<ParsedTabTearOutProbeRun[]>
  },
  getTabTearOutDebugExport: (format: TabTearOutDebugExportFormat) => {
    return ipcRenderer.invoke(TEAROUT_DEBUG_GET_EXPORT_CHANNEL, format) as Promise<string>
  },

  startTabSwitcher: (request: TabSwitcherStartRequest) => {
    return ipcRenderer.invoke(TAB_SWITCHER_START_CHANNEL, request) as Promise<boolean>
  },
  updateTabSwitcher: (request: TabSwitcherUpdateRequest) => {
    return ipcRenderer.invoke(TAB_SWITCHER_UPDATE_CHANNEL, request) as Promise<boolean>
  },
  setTabSwitcherIndex: (request: TabSwitcherSetIndexRequest) => {
    return ipcRenderer.invoke(TAB_SWITCHER_SET_INDEX_CHANNEL, request) as Promise<boolean>
  },
  endTabSwitcher: (request: TabSwitcherEndRequest) => {
    return ipcRenderer.invoke(TAB_SWITCHER_END_CHANNEL, request) as Promise<boolean>
  },
  resolveTabSwitcherFavicon: (url: string) => {
    return ipcRenderer.invoke(TAB_SWITCHER_RESOLVE_FAVICON_CHANNEL, url) as Promise<string | null>
  },
  resolveChatApplicationIcon: (request: ChatApplicationIconRequest) => {
    return ipcRenderer.invoke(CHAT_RESOLVE_APPLICATION_ICON_CHANNEL, request) as Promise<string | null>
  },
  onTabSwitcherInput: (callback: (event: TabSwitcherInputEvent) => void) => {
    const handler = (_event: IpcRendererEvent, payload: TabSwitcherInputEvent) => {
      callback(payload)
    }
    ipcRenderer.on(TAB_SWITCHER_INPUT_EVENT, handler)
    return () => {
      ipcRenderer.removeListener(TAB_SWITCHER_INPUT_EVENT, handler)
    }
  },

  onBrowserShortcut: (callback: (event: BrowserShortcutTriggerEvent) => void) => {
    const handler = (_event: IpcRendererEvent, payload: BrowserShortcutTriggerEvent) => {
      callback(payload)
    }
    ipcRenderer.on(BROWSER_SHORTCUT_TRIGGER_CHANNEL, handler)
    return () => {
      ipcRenderer.removeListener(BROWSER_SHORTCUT_TRIGGER_CHANNEL, handler)
    }
  },
  runBrowserShortcut: (
    id: BrowserShortcutId,
    options?: { source?: 'keyboard' | 'menu'; targetTabId?: number | null },
  ) => {
    return ipcRenderer.invoke(BROWSER_SHORTCUT_RUN_CHANNEL, {
      id,
      source: options?.source,
      targetTabId: options?.targetTabId,
    }) as Promise<boolean>
  },
  closeNativeActiveTabFast: (request: NativeActiveTabCloseFastRequest) => {
    return ipcRenderer.invoke(
      NATIVE_ACTIVE_TAB_CLOSE_FAST_CHANNEL,
      request,
    ) as Promise<NativeActiveTabCloseFastResult>
  },
  onNativeActiveTabCloseCommitted: (
    callback: (payload: NativeActiveTabCloseCommittedPayload) => void,
  ) => {
    const handler = (
      _event: IpcRendererEvent,
      payload: NativeActiveTabCloseCommittedPayload,
    ) => callback(payload)
    ipcRenderer.on(NATIVE_ACTIVE_TAB_CLOSE_COMMITTED_EVENT, handler)
    return () => {
      ipcRenderer.removeListener(NATIVE_ACTIVE_TAB_CLOSE_COMMITTED_EVENT, handler)
    }
  },
  onNewTabAddressBarFocusRequested: (
    callback: (payload: NewTabAddressBarFocusRequest) => void,
  ) => {
    const handler = (_event: IpcRendererEvent, payload: NewTabAddressBarFocusRequest) => {
      callback(payload)
    }
    ipcRenderer.on(NEW_TAB_ADDRESS_BAR_FOCUS_REQUEST_CHANNEL, handler)
    return () => {
      ipcRenderer.removeListener(NEW_TAB_ADDRESS_BAR_FOCUS_REQUEST_CHANNEL, handler)
    }
  },
  getKeybindingsSnapshot: () => {
    return ipcRenderer.invoke(BROWSER_KEYBINDINGS_GET_SNAPSHOT_CHANNEL) as Promise<BrowserKeybindingsSnapshot>
  },
  setKeybinding: (commandId: BrowserShortcutId, accelerator: string | null) => {
    return ipcRenderer.invoke(BROWSER_KEYBINDINGS_SET_SHORTCUT_CHANNEL, {
      commandId,
      accelerator,
    }) as Promise<BrowserKeybindingsSnapshot>
  },
  resetKeybinding: (commandId: BrowserShortcutId) => {
    return ipcRenderer.invoke(BROWSER_KEYBINDINGS_RESET_SHORTCUT_CHANNEL, commandId) as Promise<BrowserKeybindingsSnapshot>
  },
  resetAllKeybindings: () => {
    return ipcRenderer.invoke(BROWSER_KEYBINDINGS_RESET_ALL_CHANNEL) as Promise<BrowserKeybindingsSnapshot>
  },
  setKeybindingConflictPolicy: (
    commandId: BrowserShortcutId,
    policy: BrowserShortcutConflictPolicy,
  ) => {
    return ipcRenderer.invoke(BROWSER_KEYBINDINGS_SET_CONFLICT_POLICY_CHANNEL, {
      commandId,
      policy,
    }) as Promise<BrowserKeybindingsSnapshot>
  },
  onKeybindingsUpdated: (callback: (snapshot: BrowserKeybindingsSnapshot) => void) => {
    const handler = (_event: IpcRendererEvent, snapshot: BrowserKeybindingsSnapshot) => {
      callback(snapshot)
    }
    ipcRenderer.on(BROWSER_KEYBINDINGS_UPDATED_CHANNEL, handler)
    return () => {
      ipcRenderer.removeListener(BROWSER_KEYBINDINGS_UPDATED_CHANNEL, handler)
    }
  },
  getContentViewKeybindingsPreloadPath: () => {
    return ipcRenderer.sendSync(BROWSER_KEYBINDINGS_GET_CONTENTVIEW_PRELOAD_PATH_CHANNEL) as string
  },
  // Warm newtab surface (Cmd+T primary path): prepared identity publication,
  // native-promotion failure cleanup, and refill burst coordination. See
  // @shared/tabs/warm-newtab-surface for the protocol.
  warmNewtabSurface: {
    isDisabled: () => isWarmNewtabSurfaceDisabled(process.env),
    stagePresentationSeedSync: (presentationSeed: NewtabPresentationSeed) => {
      try {
        return ipcRenderer.sendSync(
          WARM_NEWTAB_STAGE_PRESENTATION_SEED_CHANNEL,
          { presentationSeed } satisfies WarmNewtabStagePresentationSeedPayload,
        ) === true
      } catch {
        return false
      }
    },
    notifyAvailability: (payload: WarmNewtabAvailabilityPayload) => {
      ipcRenderer.send(WARM_NEWTAB_AVAILABILITY_CHANNEL, payload)
    },
    onPromotionRejected: (callback: (payload: WarmNewtabPromotionRejectedPayload) => void) => {
      const handler = (_event: IpcRendererEvent, payload: WarmNewtabPromotionRejectedPayload) => {
        callback(payload)
      }
      ipcRenderer.on(WARM_NEWTAB_PROMOTION_REJECTED_CHANNEL, handler)
      return () => {
        ipcRenderer.removeListener(WARM_NEWTAB_PROMOTION_REJECTED_CHANNEL, handler)
      }
    },
    onBurstStarted: (callback: (payload: WarmNewtabBurstStartedPayload) => void) => {
      const handler = (_event: IpcRendererEvent, payload: WarmNewtabBurstStartedPayload) => {
        callback(payload)
      }
      ipcRenderer.on(WARM_NEWTAB_BURST_STARTED_CHANNEL, handler)
      return () => {
        ipcRenderer.removeListener(WARM_NEWTAB_BURST_STARTED_CHANNEL, handler)
      }
    },
    onBurstSettled: (callback: (payload: WarmNewtabBurstSettledPayload) => void) => {
      const handler = (_event: IpcRendererEvent, payload: WarmNewtabBurstSettledPayload) => {
        callback(payload)
      }
      ipcRenderer.on(WARM_NEWTAB_BURST_SETTLED_CHANNEL, handler)
      return () => {
        ipcRenderer.removeListener(WARM_NEWTAB_BURST_SETTLED_CHANNEL, handler)
      }
    },
  },
  setBrowserTabShortcutFocus: (state: BrowserTabShortcutFocusState) => {
    ipcRenderer.send(BROWSER_TAB_SHORTCUT_FOCUS_SET_CHANNEL, state)
  },
  focusBrowserShellHost: () => {
    return ipcRenderer.invoke(BROWSER_SHELL_FOCUS_HOST_CHANNEL) as Promise<boolean>
  },
  focusBrowserShellWindowForTest: () => {
    return ipcRenderer.invoke(BROWSER_SHELL_TEST_FOCUS_WINDOW_CHANNEL) as Promise<boolean>
  },
  isBrowserShellWindowFocusedForTest: () => {
    return ipcRenderer.invoke(BROWSER_SHELL_TEST_IS_WINDOW_FOCUSED_CHANNEL) as Promise<boolean>
  },

  showFindInPage: (request: FindInPageShowRequest) => {
    return ipcRenderer.invoke(FIND_IN_PAGE_SHOW_CHANNEL, request) as Promise<boolean>
  },
  updateFindInPage: (request: FindInPageUpdateRequest) => {
    return ipcRenderer.invoke(FIND_IN_PAGE_UPDATE_CHANNEL, request) as Promise<boolean>
  },
  hideFindInPage: (request: FindInPageHideRequest) => {
    return ipcRenderer.invoke(FIND_IN_PAGE_HIDE_CHANNEL, request) as Promise<boolean>
  },
  onFindInPageEvent: (callback: (event: FindInPageNativeEvent) => void) => {
    const handler = (_event: IpcRendererEvent, payload: FindInPageNativeEvent) => {
      callback(payload)
    }
    ipcRenderer.on(FIND_IN_PAGE_EVENT_CHANNEL, handler)
    return () => {
      ipcRenderer.removeListener(FIND_IN_PAGE_EVENT_CHANNEL, handler)
    }
  },

  openSettings: (options?: SettingsWindowShowOptions) => {
    return ipcRenderer.invoke(SETTINGS_OPEN_CHANNEL, options) as Promise<void>
  },
  getDefaultBrowserStatus: () => {
    return ipcRenderer.invoke(DEFAULT_BROWSER_GET_STATUS_CHANNEL) as Promise<DefaultBrowserStatus>
  },
  setDefaultBrowser: () => {
    console.info('[browser-shell:default-browser] preload set invoke')
    return (ipcRenderer.invoke(DEFAULT_BROWSER_SET_CHANNEL) as Promise<SetDefaultBrowserResponse>)
      .then((response) => {
        console.info('[browser-shell:default-browser] preload set response', response)
        return response
      })
      .catch((error: unknown) => {
        console.warn('[browser-shell:default-browser] preload set failed', error)
        throw error
      })
  },
  openPwaAppWindow: (request: PwaOpenAppWindowRequest) => {
    return ipcRenderer.invoke(PWA_OPEN_APP_WINDOW_CHANNEL, request) as Promise<PwaOpenAppWindowResponse>
  },
  confirmOpenPwaAppWindow: (request: PwaConfirmOpenAppWindowRequest) => {
    return ipcRenderer.invoke(PWA_CONFIRM_OPEN_APP_WINDOW_CHANNEL, request) as Promise<PwaConfirmOpenAppWindowResponse>
  },
  confirmInstallPwa: (request: PwaConfirmInstallRequest) => {
    return ipcRenderer.invoke(PWA_CONFIRM_INSTALL_CHANNEL, request) as Promise<PwaConfirmInstallResponse>
  },
  confirmInstallExtension: (request: BrowserShellExtensionInstallConfirmRequest) => {
    return ipcRenderer.invoke(
      EXTENSION_CONFIRM_INSTALL_CHANNEL,
      request,
    ) as Promise<BrowserShellExtensionInstallConfirmResponse>
  },
  getExtensionBrowserDisplayName: () => {
    return ipcRenderer.invoke(
      EXTENSION_GET_BROWSER_DISPLAY_NAME_CHANNEL,
    ) as Promise<BrowserShellExtensionBrowserDisplayNameResponse>
  },
  openPrivateWindow: (request?: BrowserShellOpenPrivateWindowRequest) => {
    return ipcRenderer.invoke(
      PRIVATE_BROWSING_OPEN_WINDOW_CHANNEL,
      request,
    ) as Promise<BrowserShellOpenPrivateWindowResponse>
  },
  closePrivateWindows: () => {
    return ipcRenderer.invoke(
      PRIVATE_BROWSING_CLOSE_WINDOWS_CHANNEL,
    ) as Promise<BrowserShellClosePrivateWindowsResponse>
  },
  contentBlocking: {
    getSiteState: (request: BrowserShellContentBlockingSiteRequest) => {
      return ipcRenderer.invoke(
        CONTENT_BLOCKING_GET_SITE_STATE_CHANNEL,
        request,
      ) as Promise<BrowserShellContentBlockingSiteState>
    },
    setSiteEnabled: (request: BrowserShellContentBlockingSetSiteEnabledRequest) => {
      return ipcRenderer.invoke(
        CONTENT_BLOCKING_SET_SITE_ENABLED_CHANNEL,
        request,
      ) as Promise<BrowserShellContentBlockingSiteState>
    },
  },
  getPwaWindowContext: () => {
    return ipcRenderer.invoke(PWA_GET_WINDOW_CONTEXT_CHANNEL) as Promise<PwaWindowContext>
  },
  openDevToolsWindow: (request: DevToolsWindowRequest) => {
    return ipcRenderer.invoke(DEVTOOLS_OPEN_WINDOW_CHANNEL, request) as Promise<DevToolsWindowResponse>
  },
  closeDevToolsWindow: (request: DevToolsWindowRequest) => {
    return ipcRenderer.invoke(DEVTOOLS_CLOSE_WINDOW_CHANNEL, request) as Promise<boolean>
  },
  getSettingsPreferences: () => {
    return ipcRenderer.invoke(SETTINGS_GET_PREFERENCES_CHANNEL) as Promise<Record<string, unknown>>
  },
  // Boot-time synchronous read so the first render resolves composer
  // identity from real declared defaults instead of hardcoded fallbacks
  // (same pattern as hasPendingTabTearOut). Null when main can't build
  // the payload.
  getSettingsPreferencesSync: () => {
    return ipcRenderer.sendSync(
      SETTINGS_GET_PREFERENCES_SYNC_CHANNEL,
    ) as Record<string, unknown> | null
  },
  updateSettingsPreferences: (updates: Record<string, unknown>) => {
    return ipcRenderer.invoke(SETTINGS_UPDATE_PREFERENCES_CHANNEL, updates) as Promise<Record<string, unknown>>
  },
  setDefaultChatModel: (model: string) => {
    return ipcRenderer.invoke(SETTINGS_SET_DEFAULT_CHAT_MODEL_CHANNEL, model) as Promise<Record<string, unknown>>
  },
  /** Remember an explicit composer pick as the seed for the next new chat in that project (or outside projects). */
  recordChatRuntimeUse: (payload: { projectPath: string | null; selection: ChatLastUsedRuntime }) => {
    return ipcRenderer.invoke(SETTINGS_RECORD_CHAT_RUNTIME_USE_CHANNEL, payload) as Promise<Record<string, unknown>>
  },
  setDefaultChatEffort: (effort: PiCodexIntelligenceLevel) => {
    return ipcRenderer.invoke(SETTINGS_SET_DEFAULT_CHAT_EFFORT_CHANNEL, effort) as Promise<Record<string, unknown>>
  },
  setDefaultChatPermissions: (permissionMode: BrowserShellPermissionMode) => {
    return ipcRenderer.invoke(
      SETTINGS_SET_DEFAULT_CHAT_PERMISSIONS_CHANNEL,
      permissionMode,
    ) as Promise<Record<string, unknown>>
  },
  setTrafficLightsVisible: (visible: boolean) => {
    return ipcRenderer.invoke(
      WINDOW_CONTROLS_SET_TRAFFIC_LIGHTS_VISIBLE_CHANNEL,
      visible,
    ) as Promise<boolean>
  },
  getWindowFullscreenState: () => {
    return ipcRenderer.invoke(WINDOW_CONTROLS_GET_FULLSCREEN_STATE_CHANNEL) as Promise<boolean>
  },
  onWindowFullscreenChanged: (callback: (fullscreen: boolean) => void) => {
    const handler = (_event: IpcRendererEvent, fullscreen: boolean) => {
      callback(fullscreen)
    }
    ipcRenderer.on(WINDOW_CONTROLS_FULLSCREEN_STATE_CHANGED_CHANNEL, handler)
    return () => {
      ipcRenderer.removeListener(WINDOW_CONTROLS_FULLSCREEN_STATE_CHANGED_CHANNEL, handler)
    }
  },
  onSettingsPreferencesUpdated: (callback: (preferences: Record<string, unknown>) => void) => {
    const handler = (_event: IpcRendererEvent, preferences: Record<string, unknown>) => {
      callback(preferences)
    }
    ipcRenderer.on(SETTINGS_PREFERENCES_UPDATED_EVENT, handler)
    return () => {
      ipcRenderer.removeListener(SETTINGS_PREFERENCES_UPDATED_EVENT, handler)
    }
  },
  showAuthDialog: (request: BrowserShellAuthDialogRequest) => {
    return ipcRenderer.invoke(AUTH_SHOW_DIALOG_CHANNEL, request) as Promise<BrowserShellAuthDialogResponse>
  },
  dialogPlayground: {
    show: (request: DialogPlaygroundHostRequest) => ipcRenderer.invoke(DIALOG_PLAYGROUND_SHOW_CHANNEL, request) as Promise<DialogPlaygroundResult>,
    cancel: (request: { ownerBrowserTabId: number }) => ipcRenderer.invoke(DIALOG_PLAYGROUND_CANCEL_CHANNEL, request) as Promise<boolean>,
  },
  showJavaScriptDialog: (request: BrowserShellJavaScriptDialogRequest) => {
    return ipcRenderer.invoke(
      JAVASCRIPT_DIALOG_SHOW_CHANNEL,
      request,
    ) as Promise<BrowserShellJavaScriptDialogResponse>
  },
  updateJavaScriptDialogBounds: (
    request: BrowserShellJavaScriptDialogBoundsUpdate,
  ) => {
    ipcRenderer.send(JAVASCRIPT_DIALOG_UPDATE_BOUNDS_CHANNEL, request)
  },
  onJavaScriptDialogFocusOwner: (
    callback: (request: BrowserShellJavaScriptDialogFocusOwnerRequest) => void,
  ) => {
    const handler = (
      _event: IpcRendererEvent,
      request: BrowserShellJavaScriptDialogFocusOwnerRequest,
    ) => {
      callback(request)
    }
    ipcRenderer.on(JAVASCRIPT_DIALOG_FOCUS_OWNER_CHANNEL, handler)
    return () => {
      ipcRenderer.removeListener(JAVASCRIPT_DIALOG_FOCUS_OWNER_CHANNEL, handler)
    }
  },
  showChooserDialog: (request: BrowserShellChooserDialogRequest) => {
    const pending = ipcRenderer.invoke(
      CHOOSERS_SHOW_DIALOG_CHANNEL,
      request,
    ) as Promise<BrowserShellChooserDialogResponse>
    return pending.then((response) => {
      return response
    })
  },
  hideChooserDialog: (promptId: string) => {
    return ipcRenderer.invoke(CHOOSERS_HIDE_DIALOG_CHANNEL, promptId) as Promise<boolean>
  },
  updateChooserDialog: (promptId: string, request: BrowserShellChooserDialogRequest) =>
    ipcRenderer.invoke(CHOOSERS_UPDATE_DIALOG_CHANNEL, promptId, request) as Promise<boolean>,
  showFileDialog: (request: BrowserShellFileDialogRequest) => {
    const pending = ipcRenderer.invoke(FILE_DIALOG_SHOW_CHANNEL, request) as Promise<BrowserShellFileDialogResponse>
    return pending.then((response) => {
      return response
    })
  },
  showExternalProtocolDialog: (request: ExternalProtocolDialogRequest) => {
    return ipcRenderer.invoke(
      EXTERNAL_PROTOCOL_DIALOG_SHOW_CHANNEL,
      request,
    ) as Promise<ExternalProtocolDialogResponse>
  },
  showProtocolHandlerPickerDialog: (request: ProtocolHandlerPickerDialogRequest) => {
    return ipcRenderer.invoke(
      PROTOCOL_HANDLER_PICKER_DIALOG_SHOW_CHANNEL,
      request,
    ) as Promise<ProtocolHandlerPickerDialogResponse>
  },
  showRepostFormDialog: (request: RepostFormDialogRequest) => {
    return ipcRenderer.invoke(
      REPOST_FORM_DIALOG_SHOW_CHANNEL,
      request,
    ) as Promise<RepostFormDialogResponse>
  },
  showSecurityInterstitial: (request: BrowserShellSecurityInterstitialRequest) => {
    return ipcRenderer.invoke(
      SECURITY_INTERSTITIAL_SHOW_CHANNEL,
      request,
    ) as Promise<BrowserShellSecurityInterstitialResponse>
  },
  showTranslationOffer: (request: TranslationShowOfferRequest) => {
    return ipcRenderer.invoke(
      TRANSLATION_SHOW_OFFER_CHANNEL,
      request,
    ) as Promise<TranslationShowOfferResponse>
  },
  showTranslationSelectionResult: (result: TranslationSelectionResult) => {
    return ipcRenderer.invoke(TRANSLATION_SELECTION_RESULT_CHANNEL, result) as Promise<void>
  },
  nativeBrowser: {
    getTabsSnapshot: async () => {
      return await invokeNativeBrowserCurrentWindow('getTabsSnapshot') as NativeBrowserTabsSnapshot
    },
    onTabsChanged: (callback: (snapshot: NativeBrowserTabsSnapshot) => void) => {
      return invokeNativeBrowserCurrentWindow('subscribeTabsChanged', undefined, callback) as () => void
    },
    setActive: async (request: NativeBrowserTabMutation) => {
      return await invokeNativeBrowserCurrentWindow('setActive', request) as NativeBrowserTabSnapshot | null
    },
    setPinned: async (request: NativeBrowserTabBooleanMutation) => {
      return await invokeNativeBrowserCurrentWindow('setPinned', request) as NativeBrowserTabSnapshot | null
    },
    setMuted: async (request: NativeBrowserTabBooleanMutation) => {
      return await invokeNativeBrowserCurrentWindow('setMuted', request) as NativeBrowserTabSnapshot | null
    },
    setHighlighted: async (request: NativeBrowserTabBooleanMutation) => {
      return await invokeNativeBrowserCurrentWindow('setHighlighted', request) as NativeBrowserTabSnapshot | null
    },
    setFrozen: async (request: NativeBrowserTabBooleanMutation) => {
      return await invokeNativeBrowserCurrentWindow('setFrozen', request) as NativeBrowserTabSnapshot | null
    },
    setAutoDiscardable: async (request: NativeBrowserTabBooleanMutation) => {
      return await invokeNativeBrowserCurrentWindow('setAutoDiscardable', request) as NativeBrowserTabSnapshot | null
    },
    move: async (request: NativeBrowserTabMoveRequest) => {
      return await invokeNativeBrowserCurrentWindow('move', request) as NativeBrowserTabSnapshot | null
    },
    close: async (request: NativeBrowserTabMutation) => {
      return await invokeNativeBrowserCurrentWindow('close', request) as boolean
    },
    duplicate: async (request: NativeBrowserTabMutation) => {
      return await invokeNativeBrowserCurrentWindow('duplicate', request) as NativeBrowserTabSnapshot | null
    },
    navigate: async (request: NativeBrowserTabNavigateRequest) => {
      return await invokeNativeBrowserCurrentWindow('navigate', request) as NativeBrowserTabSnapshot | null
    },
    reload: async (request: NativeBrowserTabReloadRequest) => {
      return await invokeNativeBrowserCurrentWindow('reload', request) as NativeBrowserTabSnapshot | null
    },
    goBack: async (request: NativeBrowserTabMutation) => {
      return await invokeNativeBrowserCurrentWindow('goBack', request) as NativeBrowserTabSnapshot | null
    },
    goForward: async (request: NativeBrowserTabMutation) => {
      return await invokeNativeBrowserCurrentWindow('goForward', request) as NativeBrowserTabSnapshot | null
    },
    stop: async (request: NativeBrowserTabMutation) => {
      return await invokeNativeBrowserCurrentWindow('stop', request) as NativeBrowserTabSnapshot | null
    },
    groupTabs: async (request: NativeBrowserGroupTabsRequest) => {
      return await invokeNativeBrowserCurrentWindow('groupTabs', request) as NativeBrowserTabGroupSnapshot | null
    },
    ungroupTabs: async (request: NativeBrowserUngroupTabsRequest) => {
      return await invokeNativeBrowserCurrentWindow('ungroupTabs', request) as boolean
    },
    updateGroup: async (request: NativeBrowserUpdateGroupRequest) => {
      return await invokeNativeBrowserCurrentWindow('updateGroup', request) as NativeBrowserTabGroupSnapshot | null
    },
    moveGroup: async (request: NativeBrowserMoveGroupRequest) => {
      return await invokeNativeBrowserCurrentWindow('moveGroup', request) as NativeBrowserTabGroupSnapshot | null
    },
    getSession: () => {
      return ipcRenderer.invoke(NATIVE_BROWSER_SESSION_GET_CHANNEL) as Promise<unknown>
    },
    getSessionWindow: (request?: NativeBrowserSessionWindowRequest) => {
      return ipcRenderer.invoke(NATIVE_BROWSER_SESSION_GET_WINDOW_CHANNEL, request) as Promise<unknown>
    },
    getSessionWindows: () => {
      return ipcRenderer.invoke(NATIVE_BROWSER_SESSION_GET_WINDOWS_CHANNEL) as Promise<unknown>
    },
    setSessionWindow: (request: NativeBrowserSetSessionWindowRequest) => {
      return ipcRenderer.invoke(NATIVE_BROWSER_SESSION_SET_WINDOW_CHANNEL, request) as Promise<unknown>
    },
    getRecentlyClosed: () => {
      return ipcRenderer.invoke(NATIVE_BROWSER_RECENTLY_CLOSED_GET_CHANNEL) as Promise<unknown>
    },
    getSavedGroups: () => {
      return ipcRenderer.invoke(NATIVE_BROWSER_SAVED_GROUPS_GET_CHANNEL) as Promise<unknown[]>
    },
    saveGroup: (groupId: number) => {
      return ipcRenderer.invoke(NATIVE_BROWSER_SAVED_GROUPS_SAVE_CHANNEL, { groupId }) as Promise<unknown>
    },
    openSavedGroup: (request: NativeBrowserOpenSavedGroupRequest) => {
      return ipcRenderer.invoke(NATIVE_BROWSER_SAVED_GROUPS_OPEN_CHANNEL, request) as Promise<unknown>
    },
    removeSavedGroup: (request: NativeBrowserSavedGroupRequest) => {
      return ipcRenderer.invoke(NATIVE_BROWSER_SAVED_GROUPS_REMOVE_CHANNEL, request) as Promise<boolean>
    },
    getCredentialSuggestions: (request: NativeBrowserCredentialSuggestionsRequest) => {
      return ipcRenderer.invoke(
        NATIVE_BROWSER_CREDENTIALS_GET_SUGGESTIONS_CHANNEL,
        request,
      ) as Promise<NativeBrowserCredentialSuggestionsResponse>
    },
    chooseCredential: (request: NativeBrowserCredentialChooseRequest) => {
      return ipcRenderer.invoke(
        NATIVE_BROWSER_CREDENTIALS_CHOOSE_CHANNEL,
        request,
      ) as Promise<NativeBrowserCredentialChooseResponse>
    },
    fillCredential: (request: NativeBrowserCredentialFillRequest) => {
      return ipcRenderer.invoke(
        NATIVE_BROWSER_CREDENTIALS_FILL_CHANNEL,
        request,
      ) as Promise<NativeBrowserCredentialFillResponse>
    },
  },
  extensions: {
    list: () => {
      return ipcRenderer.invoke(EXTENSIONS_LIST_CHANNEL) as Promise<unknown[]>
    },
    load: (request: BrowserShellExtensionLoadRequest) => {
      return ipcRenderer.invoke(EXTENSIONS_LOAD_CHANNEL, request) as Promise<unknown>
    },
    remove: (request: BrowserShellExtensionRemoveRequest) => {
      return ipcRenderer.invoke(EXTENSIONS_REMOVE_CHANNEL, request) as Promise<boolean>
    },
    getActions: (request?: BrowserShellExtensionTabScopedRequest) => {
      return ipcRenderer.invoke(EXTENSIONS_GET_ACTIONS_CHANNEL, request) as Promise<unknown[]>
    },
    executeAction: (request: BrowserShellExtensionExecuteActionRequest) => {
      return ipcRenderer.invoke(EXTENSIONS_EXECUTE_ACTION_CHANNEL, request) as Promise<unknown>
    },
    getCommands: (request?: BrowserShellExtensionTabScopedRequest) => {
      return ipcRenderer.invoke(EXTENSIONS_GET_COMMANDS_CHANNEL, request) as Promise<unknown[]>
    },
    executeCommand: (request: BrowserShellExtensionExecuteCommandRequest) => {
      return ipcRenderer.invoke(EXTENSIONS_EXECUTE_COMMAND_CHANNEL, request) as Promise<unknown>
    },
    getIncognitoAccess: () => {
      return ipcRenderer.invoke(EXTENSIONS_GET_INCOGNITO_ACCESS_CHANNEL) as Promise<unknown[]>
    },
    setIncognitoAccess: (request: BrowserShellExtensionSetIncognitoAccessRequest) => {
      return ipcRenderer.invoke(EXTENSIONS_SET_INCOGNITO_ACCESS_CHANNEL, request) as Promise<boolean>
    },
    onChanged: (callback: (payload: unknown) => void) => {
      const handler = (_event: IpcRendererEvent, payload: unknown) => callback(payload)
      ipcRenderer.on(EXTENSIONS_CHANGED_EVENT, handler)
      return () => ipcRenderer.removeListener(EXTENSIONS_CHANGED_EVENT, handler)
    },
    onActionUpdated: (callback: (payload: unknown) => void) => {
      const handler = (_event: IpcRendererEvent, payload: unknown) => callback(payload)
      ipcRenderer.on(EXTENSIONS_ACTION_UPDATED_EVENT, handler)
      return () => ipcRenderer.removeListener(EXTENSIONS_ACTION_UPDATED_EVENT, handler)
    },
    onCommandUpdated: (callback: (payload: unknown) => void) => {
      const handler = (_event: IpcRendererEvent, payload: unknown) => callback(payload)
      ipcRenderer.on(EXTENSIONS_COMMAND_UPDATED_EVENT, handler)
      return () => ipcRenderer.removeListener(EXTENSIONS_COMMAND_UPDATED_EVENT, handler)
    },
    onCommandShortcutSuspensionChanged: (callback: (payload: unknown) => void) => {
      const handler = (_event: IpcRendererEvent, payload: unknown) => callback(payload)
      ipcRenderer.on(EXTENSIONS_COMMAND_SHORTCUT_SUSPENSION_CHANGED_EVENT, handler)
      return () => ipcRenderer.removeListener(EXTENSIONS_COMMAND_SHORTCUT_SUSPENSION_CHANGED_EVENT, handler)
    },
  },
  extensionActions: {
    list: (request: BrowserShellExtensionActionListRequest) => {
      return ipcRenderer.invoke(
        EXTENSION_ACTIONS_LIST_CHANNEL,
        request,
      ) as Promise<BrowserShellExtensionActionListResponse>
    },
    execute: (request: BrowserShellExtensionActionExecuteRequest) => {
      return ipcRenderer.invoke(
        EXTENSION_ACTIONS_EXECUTE_CHANNEL,
        request,
      ) as Promise<BrowserShellExtensionActionExecuteResponse>
    },
    showPopup: (request: BrowserShellExtensionActionShowPopupRequest) => {
      return ipcRenderer.invoke(
        EXTENSION_ACTIONS_SHOW_POPUP_CHANNEL,
        request,
      ) as Promise<BrowserShellExtensionActionShowPopupResponse>
    },
    hidePopup: (request: BrowserShellExtensionActionHidePopupRequest = {}) => {
      return ipcRenderer.invoke(
        EXTENSION_ACTIONS_HIDE_POPUP_CHANNEL,
        request,
      ) as Promise<boolean>
    },
    inspectPopup: (request: BrowserShellExtensionActionInspectPopupRequest = {}) => {
      return ipcRenderer.invoke(
        EXTENSION_ACTIONS_INSPECT_POPUP_CHANNEL,
        request,
      ) as Promise<BrowserShellExtensionActionInspectPopupResponse>
    },
    setPinned: (request: BrowserShellExtensionActionSetPinnedRequest) => {
      return ipcRenderer.invoke(
        EXTENSION_ACTIONS_SET_PINNED_CHANNEL,
        request,
      ) as Promise<BrowserShellExtensionActionSetPinnedResponse>
    },
    showMenu: (request: BrowserShellExtensionActionMenuShowRequest) => {
      return ipcRenderer.invoke(
        EXTENSION_ACTIONS_SHOW_MENU_CHANNEL,
        request,
      ) as Promise<BrowserShellExtensionActionMenuShowResponse>
    },
    showContextMenu: (request: BrowserShellExtensionActionContextMenuShowRequest) => {
      return ipcRenderer.invoke(
        EXTENSION_ACTIONS_SHOW_CONTEXT_MENU_CHANNEL,
        request,
      ) as Promise<BrowserShellExtensionActionContextMenuShowResponse>
    },
    onChanged: (callback: (event: BrowserShellExtensionActionsChangedEvent) => void) => {
      const handler = (
        _event: IpcRendererEvent,
        payload: BrowserShellExtensionActionsChangedEvent,
      ) => {
        callback(payload)
      }
      ipcRenderer.on(EXTENSION_ACTIONS_CHANGED_EVENT, handler)
      return () => {
        ipcRenderer.removeListener(EXTENSION_ACTIONS_CHANGED_EVENT, handler)
      }
    },
    onPopupClosed: (callback: (event: BrowserShellExtensionActionPopupClosedEvent) => void) => {
      const handler = (
        _event: IpcRendererEvent,
        payload: BrowserShellExtensionActionPopupClosedEvent,
      ) => {
        callback(payload)
      }
      ipcRenderer.on(EXTENSION_ACTIONS_POPUP_CLOSED_EVENT, handler)
      return () => {
        ipcRenderer.removeListener(EXTENSION_ACTIONS_POPUP_CLOSED_EVENT, handler)
      }
    },
  },
  print: {
    tab: (request: BrowserShellPrintTabRequest) => {
      return ipcRenderer.invoke(PRINT_TAB_CHANNEL, request) as Promise<BrowserShellPrintTabResponse>
    },
    tabToPdf: (request: BrowserShellPrintTabToPdfRequest) => {
      return ipcRenderer.invoke(PRINT_TAB_TO_PDF_CHANNEL, request) as Promise<BrowserShellPrintTabToPdfResponse>
    },
  },
  showPrintPreviewSurface: (request: PrintPreviewShowSurfaceRequest) => {
    return ipcRenderer.invoke(
      PRINT_PREVIEW_SHOW_SURFACE_CHANNEL,
      request,
    ) as Promise<PrintPreviewShowSurfaceResponse>
  },
  closePrintPreviewSurface: (request: PrintPreviewCloseSurfaceRequest = {}) => {
    return ipcRenderer.invoke(PRINT_PREVIEW_CLOSE_SURFACE_CHANNEL, request) as Promise<boolean>
  },
  updates: {
    getState: () => {
      return ipcRenderer.invoke(UPDATE_GET_STATE_CHANNEL) as Promise<BrowserShellUpdateState>
    },
    check: () => {
      return ipcRenderer.invoke(UPDATE_CHECK_CHANNEL) as Promise<BrowserShellUpdateActionResult>
    },
    download: () => {
      return ipcRenderer.invoke(UPDATE_DOWNLOAD_CHANNEL) as Promise<BrowserShellUpdateActionResult>
    },
    install: () => {
      return ipcRenderer.invoke(UPDATE_INSTALL_CHANNEL) as Promise<BrowserShellUpdateActionResult>
    },
    setChannel: (channel: DesktopUpdateChannel) => {
      return ipcRenderer.invoke(UPDATE_SET_CHANNEL_CHANNEL, channel) as Promise<BrowserShellUpdateActionResult>
    },
    onState: (callback: (state: BrowserShellUpdateState) => void) => {
      const handler = (_event: IpcRendererEvent, nextState: BrowserShellUpdateState) => {
        callback(nextState)
      }
      ipcRenderer.on(UPDATE_STATE_EVENT, handler)
      return () => {
        ipcRenderer.removeListener(UPDATE_STATE_EVENT, handler)
      }
    },
  },
  showPermissionPopover: (request: PermissionPopoverRequest) => {
    const pending = ipcRenderer.invoke(
      PERMISSIONS_SHOW_PROMPT_CHANNEL,
      request,
    ) as Promise<PermissionPopoverDecision>
    return pending.then((decision) => {
      return decision
    })
  },
  hidePermissionPopover: () => {
    const pending = ipcRenderer.invoke(PERMISSIONS_HIDE_PROMPT_CHANNEL) as Promise<boolean>
    return pending.then((ok) => {
      return ok
    })
  },

  showBookmarkPopover: (request: BookmarkPopoverShowRequest) => {
    return ipcRenderer.invoke(
      BOOKMARKS_SHOW_POPOVER_CHANNEL,
      request,
    ) as Promise<BookmarkPopoverShowResponse>
  },
  hideBookmarkPopover: (request: BookmarkPopoverHideRequest) => {
    return ipcRenderer.invoke(BOOKMARKS_HIDE_POPOVER_CHANNEL, request) as Promise<boolean>
  },
  showBookmarkContextMenu: (request: BookmarkContextMenuShowRequest) => {
    return ipcRenderer.invoke(
      BOOKMARKS_CONTEXT_MENU_SHOW_CHANNEL,
      request,
    ) as Promise<BookmarkContextMenuShowResponse>
  },
  showBookmarkAddressDialog: (request: BookmarkAddressDialogShowRequest) => {
    return ipcRenderer.invoke(
      BOOKMARKS_ADDRESS_DIALOG_SHOW_CHANNEL,
      request,
    ) as Promise<BookmarkAddressDialogShowResponse>
  },
  showBookmarkNewFolderDialog: () => {
    return ipcRenderer.invoke(
      BOOKMARKS_NEW_FOLDER_DIALOG_SHOW_CHANNEL,
    ) as Promise<BookmarkNewFolderDialogShowResponse>
  },
  showBookmarkBarContextMenu: (request: BookmarkBarContextMenuShowRequest) => {
    return ipcRenderer.invoke(
      BOOKMARKS_BAR_CONTEXT_MENU_SHOW_CHANNEL,
      request,
    ) as Promise<BookmarkBarContextMenuShowResponse>
  },
  showBookmarkFolderMenu: (request: BookmarkFolderMenuShowRequest) => {
    return ipcRenderer.invoke(
      BOOKMARKS_FOLDER_MENU_SHOW_CHANNEL,
      request,
    ) as Promise<BookmarkFolderMenuShowResponse>
  },
  showBookmarkOverflowMenu: (request: BookmarkOverflowMenuShowRequest) => {
    return ipcRenderer.invoke(
      BOOKMARKS_OVERFLOW_MENU_SHOW_CHANNEL,
      request,
    ) as Promise<BookmarkOverflowMenuShowResponse>
  },
  hideBookmarkOverflowMenu: () => {
    return ipcRenderer.invoke(BOOKMARKS_OVERFLOW_MENU_HIDE_CHANNEL) as Promise<boolean>
  },

  showSiteMenu: (request: SiteMenuShowRequest) => {
    return ipcRenderer.invoke(SITE_MENU_SHOW_CHANNEL, request) as Promise<SiteMenuShowResponse>
  },
  showSiteCertificatePanel: (request: SiteMenuShowCertificateRequest) => {
    return ipcRenderer.invoke(
      SITE_MENU_SHOW_CERTIFICATE_CHANNEL,
      request,
    ) as Promise<SiteMenuShowCertificateResponse>
  },
  showNavigationHistoryMenu: (request: NavigationHistoryMenuShowRequest) => {
    return ipcRenderer.invoke(
      NAVIGATION_HISTORY_MENU_SHOW_CHANNEL,
      request,
    ) as Promise<NavigationHistoryMenuShowResponse>
  },

  showTabSearchPopover: (request: TabSearchPopoverShowRequest) => {
    return ipcRenderer.invoke(
      TAB_SEARCH_SHOW_POPOVER_CHANNEL,
      request,
    ) as Promise<TabSearchPopoverShowResponse>
  },
  showTabContextMenu: (request: TabContextMenuShowRequest) => {
    return ipcRenderer.invoke(
      TAB_CONTEXT_MENU_SHOW_CHANNEL,
      request,
    ) as Promise<TabContextMenuShowResponse>
  },
  loadTabSession: () => {
    return ipcRenderer.invoke(TAB_SESSION_LOAD_CHANNEL) as Promise<BrowserShellTabSessionSnapshot | null>
  },
  consumeInitialTabSession: () => {
    const snapshot = initialTabSessionSnapshot
    initialTabSessionSnapshot = null
    return snapshot
  },
  saveTabSession: (snapshot: BrowserShellTabSessionSnapshot) => {
    return ipcRenderer.invoke(TAB_SESSION_SAVE_CHANNEL, snapshot) as Promise<boolean>
  },
  onFlushTabSession: (callback: (requestId: string) => void) => {
    const handler = (_event: IpcRendererEvent, requestId: string) => {
      callback(requestId)
    }
    ipcRenderer.on(TAB_SESSION_FLUSH_REQUEST_EVENT, handler)
    return () => {
      ipcRenderer.removeListener(TAB_SESSION_FLUSH_REQUEST_EVENT, handler)
    }
  },
  completeTabSessionFlush: (requestId: string, ok: boolean, declineReason?: string) => {
    ipcRenderer.send(
      TAB_SESSION_FLUSH_COMPLETE_CHANNEL,
      declineReason ? { requestId, ok, declineReason } : { requestId, ok },
    )
  },
  recordRecentlyClosedTab: (request: BrowserShellRecentlyClosedTabRecordRequest) => {
    return ipcRenderer.invoke(
      RECENTLY_CLOSED_TABS_RECORD_CHANNEL,
      request,
    ) as Promise<BrowserShellRecentlyClosedTabsSnapshot['tabs'][number] | null>
  },
  recordRecentlyClosedTabGroup: (request: BrowserShellRecentlyClosedTabGroupRecordRequest) => {
    return ipcRenderer.invoke(
      RECENTLY_CLOSED_TAB_GROUPS_RECORD_CHANNEL,
      request,
    ) as Promise<BrowserShellRecentlyClosedTabsSnapshot['tabGroups'][number] | null>
  },
  listRecentlyClosedTabs: (request?: BrowserShellRecentlyClosedTabsListRequest) => {
    return ipcRenderer.invoke(
      RECENTLY_CLOSED_TABS_LIST_CHANNEL,
      request,
    ) as Promise<BrowserShellRecentlyClosedTabsSnapshot>
  },
  clearRecentlyClosedTabs: () => {
    return ipcRenderer.invoke(
      RECENTLY_CLOSED_TABS_CLEAR_CHANNEL,
    ) as Promise<BrowserShellRecentlyClosedTabsSnapshot>
  },
  removeRecentlyClosedEntry: (request: BrowserShellRecentlyClosedEntryRemoveRequest) => {
    return ipcRenderer.invoke(
      RECENTLY_CLOSED_ENTRIES_REMOVE_CHANNEL,
      request,
    ) as Promise<BrowserShellRecentlyClosedTabsSnapshot>
  },
  restoreRecentlyClosedWindow: (request: BrowserShellRecentlyClosedWindowRestoreRequest) => {
    return ipcRenderer.invoke(
      RECENTLY_CLOSED_WINDOWS_RESTORE_CHANNEL,
      request,
    ) as Promise<BrowserShellRecentlyClosedWindowRestoreResponse>
  },
  listSavedTabGroups: (request?: BrowserShellSavedTabGroupsListRequest) => {
    return ipcRenderer.invoke(
      SAVED_TAB_GROUPS_LIST_CHANNEL,
      request,
    ) as Promise<BrowserShellSavedTabGroup[]>
  },
  ensureSavedTabGroup: (request: BrowserShellSavedTabGroupEnsureRequest) => {
    return ipcRenderer.invoke(
      SAVED_TAB_GROUPS_ENSURE_CHANNEL,
      request,
    ) as Promise<BrowserShellSavedTabGroup | null>
  },
  saveTabGroup: (request: BrowserShellSavedTabGroupSaveRequest) => {
    return ipcRenderer.invoke(
      SAVED_TAB_GROUPS_SAVE_CHANNEL,
      request,
    ) as Promise<BrowserShellSavedTabGroup | null>
  },
  openSavedTabGroup: (request: BrowserShellSavedTabGroupOpenRequest) => {
    return ipcRenderer.invoke(
      SAVED_TAB_GROUPS_OPEN_CHANNEL,
      request,
    ) as Promise<BrowserShellSavedTabGroupOpenResponse>
  },
  removeSavedTabGroup: (request: BrowserShellSavedTabGroupRemoveRequest) => {
    return ipcRenderer.invoke(
      SAVED_TAB_GROUPS_REMOVE_CHANNEL,
      request,
    ) as Promise<BrowserShellSavedTabGroupRemoveResponse>
  },
  hideTabSearchPopover: (request: TabSearchPopoverHideRequest) => {
    return ipcRenderer.invoke(TAB_SEARCH_HIDE_POPOVER_CHANNEL, request) as Promise<boolean>
  },
  showSplitWithTabMenu: (request: SplitWithTabMenuShowRequest) => {
    return ipcRenderer.invoke(
      SPLIT_WITH_TAB_SHOW_MENU_CHANNEL,
      request,
    ) as Promise<SplitWithTabMenuShowResponse>
  },
  hideSplitWithTabMenu: (request: SplitWithTabMenuHideRequest) => {
    return ipcRenderer.invoke(SPLIT_WITH_TAB_HIDE_MENU_CHANNEL, request) as Promise<boolean>
  },
  showSidebarOverlay: (request: SidebarOverlayShowRequest) => {
    return ipcRenderer.invoke(SIDEBAR_OVERLAY_SHOW_CHANNEL, request) as Promise<boolean>
  },
  hideSidebarOverlay: (promptId: string) => {
    return ipcRenderer.invoke(SIDEBAR_OVERLAY_HIDE_CHANNEL, promptId) as Promise<boolean>
  },
  onSidebarOverlayIntent: (callback: (event: SidebarOverlayIntentEvent) => void) => {
    const handler = (
      _event: IpcRendererEvent,
      payload: SidebarOverlayIntentEvent,
    ) => {
      callback(payload)
    }
    ipcRenderer.on(SIDEBAR_OVERLAY_INTENT_EVENT, handler)
    return () => {
      ipcRenderer.removeListener(SIDEBAR_OVERLAY_INTENT_EVENT, handler)
    }
  },
  showNativeBrowserShell: (state: NativeBrowserShellState) => {
    return ipcRenderer.invoke(NATIVE_BROWSER_SHELL_SHOW_CHANNEL, state) as Promise<boolean>
  },
  updateNativeBrowserShell: (state: NativeBrowserShellState) => {
    return ipcRenderer.invoke(NATIVE_BROWSER_SHELL_UPDATE_CHANNEL, state) as Promise<boolean>
  },
  acknowledgeNativeBrowserShellCommand: (result: NativeBrowserShellCommandResult) => {
    return ipcRenderer.invoke(NATIVE_BROWSER_SHELL_COMMAND_RESULT_CHANNEL, result) as Promise<boolean>
  },
  hideNativeBrowserShell: (shellId: string) => {
    return ipcRenderer.invoke(NATIVE_BROWSER_SHELL_HIDE_CHANNEL, shellId) as Promise<boolean>
  },
  getNativeBrowserShellViewportDiagnosticsForTest: (webContentsId: number) => {
    return ipcRenderer.invoke(
      NATIVE_BROWSER_SHELL_VIEWPORT_DIAGNOSTICS_CHANNEL,
      webContentsId,
    ) as Promise<NativeBrowserShellViewportDiagnostics | null>
  },
  onNativeBrowserShellViewportsReady: (callback: (receipt: NativeBrowserShellViewportsReady) => void) => {
    const handler = (_event: IpcRendererEvent, receipt: NativeBrowserShellViewportsReady) => {
      callback(receipt)
    }
    ipcRenderer.on(NATIVE_BROWSER_SHELL_VIEWPORTS_READY_EVENT, handler)
    return () => {
      ipcRenderer.removeListener(NATIVE_BROWSER_SHELL_VIEWPORTS_READY_EVENT, handler)
    }
  },
  onNativeBrowserShellIntent: (callback: (intent: NativeBrowserShellIntent) => void) => {
    const handler = (_event: IpcRendererEvent, intent: NativeBrowserShellIntent) => {
      callback(intent)
    }
    ipcRenderer.on(NATIVE_BROWSER_SHELL_INTENT_EVENT, handler)
    return () => {
      ipcRenderer.removeListener(NATIVE_BROWSER_SHELL_INTENT_EVENT, handler)
    }
  },
  showOmnibarOverlay: (request: OmnibarOverlayShowRequest) => {
    return ipcRenderer.invoke(
      OMNIBAR_OVERLAY_SHOW_CHANNEL,
      request,
    ) as Promise<OmnibarOverlayShowResponse>
  },
  isOmnibarOverlayAvailable: () => {
    return getOmnibarOverlayAvailability()
  },
  updateOmnibarOverlay: (request: OmnibarOverlayUpdateRequest) => {
    return ipcRenderer.invoke(OMNIBAR_OVERLAY_UPDATE_CHANNEL, request) as Promise<boolean>
  },
  hideOmnibarOverlay: (request: OmnibarOverlayHideRequest) => {
    return ipcRenderer.invoke(OMNIBAR_OVERLAY_HIDE_CHANNEL, request) as Promise<boolean>
  },
  getNativeOmnibarDiagnosticsForTest: (promptId: string) => {
    return ipcRenderer.invoke(
      OMNIBAR_OVERLAY_NATIVE_DIAGNOSTICS_FOR_TEST_CHANNEL,
      promptId,
    ) as Promise<NativeOmnibarDiagnostics | null>
  },
  replaceNativeOmnibarTextForTest: (promptId: string, value: string) => {
    return ipcRenderer.invoke(
      OMNIBAR_OVERLAY_NATIVE_REPLACE_TEXT_FOR_TEST_CHANNEL,
      promptId,
      value,
    ) as Promise<boolean>
  },
  onOmnibarOverlayInput: (callback: (event: OmnibarOverlayInputEvent) => void) => {
    const handler = (_event: IpcRendererEvent, payload: OmnibarOverlayInputEvent) => {
      callback(payload)
    }
    ipcRenderer.on(OMNIBAR_OVERLAY_INPUT_EVENT, handler)
    return () => {
      ipcRenderer.removeListener(OMNIBAR_OVERLAY_INPUT_EVENT, handler)
    }
  },
  beginWindowDrag: (request: WindowDragBeginRequest) => {
    return ipcRenderer.invoke(WINDOW_DRAG_BEGIN_CHANNEL, request) as Promise<boolean>
  },
  onTabSearchHoverPreview: (callback: (event: TabSearchHoverPreviewEvent) => void) => {
    const handler = (
      _event: IpcRendererEvent,
      payload: TabSearchHoverPreviewEvent,
    ) => {
      callback(payload)
    }
    ipcRenderer.on(TAB_SEARCH_HOVER_PREVIEW_EVENT, handler)
    return () => {
      ipcRenderer.removeListener(TAB_SEARCH_HOVER_PREVIEW_EVENT, handler)
    }
  },

  showTabHoverCard: (request: TabHoverCardShowRequest) => {
    return ipcRenderer.invoke(TAB_HOVER_CARD_SHOW_CHANNEL, request) as Promise<boolean>
  },
  updateTabHoverCard: (request: TabHoverCardUpdateRequest) => {
    return ipcRenderer.invoke(TAB_HOVER_CARD_UPDATE_CHANNEL, request) as Promise<boolean>
  },
  hideTabHoverCard: (request: TabHoverCardHideRequest) => {
    return ipcRenderer.invoke(TAB_HOVER_CARD_HIDE_CHANNEL, request) as Promise<boolean>
  },
  onTabHoverCardButton: (callback: (event: TabHoverCardButtonEvent) => void) => {
    const handler = (
      _event: IpcRendererEvent,
      payload: TabHoverCardButtonEvent,
    ) => {
      callback(payload)
    }
    ipcRenderer.on(TAB_HOVER_CARD_BUTTON_EVENT, handler)
    return () => {
      ipcRenderer.removeListener(TAB_HOVER_CARD_BUTTON_EVENT, handler)
    }
  },
  onTabHoverCardHover: (callback: (event: TabHoverCardHoverEvent) => void) => {
    const handler = (
      _event: IpcRendererEvent,
      payload: TabHoverCardHoverEvent,
    ) => {
      callback(payload)
    }
    ipcRenderer.on(TAB_HOVER_CARD_HOVER_EVENT, handler)
    return () => {
      ipcRenderer.removeListener(TAB_HOVER_CARD_HOVER_EVENT, handler)
    }
  },

  onOpenUrlInTab: pendingOpenUrlQueue.subscribe,

  isTestBridgeEnabled: process.env.BSHELL_TEST_BRIDGE === '1',
  isAgentHarnessEnabled: process.env.INSPECTOR_AGENT_HARNESS === '1',

  downloads: {
    list: () => {
      return ipcRenderer.invoke(DOWNLOADS_LIST_CHANNEL) as Promise<DownloadsListResponse>
    },
    cancel: (id: string) => {
      return ipcRenderer.invoke(DOWNLOADS_CANCEL_CHANNEL, { id }) as Promise<DownloadActionResponse>
    },
    pause: (id: string) => {
      return ipcRenderer.invoke(DOWNLOADS_PAUSE_CHANNEL, { id }) as Promise<DownloadActionResponse>
    },
    resume: (id: string) => {
      return ipcRenderer.invoke(DOWNLOADS_RESUME_CHANNEL, { id }) as Promise<DownloadActionResponse>
    },
    showInFolder: (id: string) => {
      return ipcRenderer.invoke(DOWNLOADS_SHOW_IN_FOLDER_CHANNEL, { id }) as Promise<DownloadActionResponse>
    },
    open: (id: string) => {
      return ipcRenderer.invoke(DOWNLOADS_OPEN_CHANNEL, { id }) as Promise<DownloadActionResponse>
    },
    remove: (id: string) => {
      return ipcRenderer.invoke(DOWNLOADS_REMOVE_CHANNEL, { id }) as Promise<DownloadActionResponse>
    },
    clear: () => {
      return ipcRenderer.invoke(DOWNLOADS_CLEAR_CHANNEL) as Promise<DownloadsClearResponse>
    },
    getFileIcon: (id: string) => {
      return ipcRenderer.invoke(DOWNLOADS_FILE_ICON_CHANNEL, { id }) as Promise<string | null>
    },
    showNativePopover: (
      anchorX: number,
      anchorY: number,
      browserSurface?: DownloadsBrowserSurface,
    ) => {
      return ipcRenderer.invoke(
        DOWNLOADS_SHOW_NATIVE_POPOVER_CHANNEL,
        { anchorX, anchorY, browserSurface },
      ) as Promise<DownloadsShowNativePopoverResponse>
    },
    closeNativePopover: () => {
      return ipcRenderer.invoke(DOWNLOADS_CLOSE_NATIVE_POPOVER_CHANNEL) as Promise<DownloadActionResponse>
    },
    showWarning: (request: DownloadsShowWarningRequest) => {
      return ipcRenderer.invoke(
        DOWNLOADS_SHOW_WARNING_CHANNEL,
        request,
      ) as Promise<DownloadsShowWarningResponse>
    },
    isNativeAvailable: () => {
      return ipcRenderer.invoke(DOWNLOADS_IS_NATIVE_AVAILABLE_CHANNEL) as Promise<boolean>
    },
    getTestActionLog: () => {
      return ipcRenderer.invoke(DOWNLOADS_TEST_ACTION_LOG_CHANNEL) as Promise<DownloadTestActionLogEntry[]>
    },
    clearTestActionLog: () => {
      return ipcRenderer.invoke(DOWNLOADS_TEST_CLEAR_ACTION_LOG_CHANNEL) as Promise<void>
    },
    onDownloadUpdated: (callback: (download: DownloadRecord) => void) => {
      const handler = (_event: IpcRendererEvent, download: DownloadRecord) => {
        callback(download)
      }
      ipcRenderer.on(DOWNLOADS_UPDATED_EVENT, handler)
      return () => {
        ipcRenderer.removeListener(DOWNLOADS_UPDATED_EVENT, handler)
      }
    },
    onDownloadRemoved: (callback: (payload: { id: string }) => void) => {
      const handler = (_event: IpcRendererEvent, payload: { id: string }) => {
        callback(payload)
      }
      ipcRenderer.on(DOWNLOADS_REMOVED_EVENT, handler)
      return () => {
        ipcRenderer.removeListener(DOWNLOADS_REMOVED_EVENT, handler)
      }
    },
    onDownloadEvent: (callback: (payload: DownloadsEventPayload) => void) => {
      const handler = (_event: IpcRendererEvent, payload: DownloadsEventPayload) => {
        callback(payload)
      }
      ipcRenderer.on(DOWNLOADS_EVENT, handler)
      return () => {
        ipcRenderer.removeListener(DOWNLOADS_EVENT, handler)
      }
    },
    onNativeCleared: (callback: () => void) => {
      const handler = () => {
        callback()
      }
      ipcRenderer.on(DOWNLOADS_NATIVE_CLEARED_EVENT, handler)
      return () => {
        ipcRenderer.removeListener(DOWNLOADS_NATIVE_CLEARED_EVENT, handler)
      }
    },
    onNativeViewAll: (callback: () => void) => {
      const handler = () => {
        callback()
      }
      ipcRenderer.on(DOWNLOADS_NATIVE_VIEW_ALL_EVENT, handler)
      return () => {
        ipcRenderer.removeListener(DOWNLOADS_NATIVE_VIEW_ALL_EVENT, handler)
      }
    },
    onNativePopoverClosed: (callback: () => void) => {
      const handler = () => {
        callback()
      }
      ipcRenderer.on(DOWNLOADS_NATIVE_POPOVER_CLOSED_EVENT, handler)
      return () => {
        ipcRenderer.removeListener(DOWNLOADS_NATIVE_POPOVER_CLOSED_EVENT, handler)
      }
    },
  },

  tooltip: {
    show: (request: NativeTooltipShowRequest) => {
      return ipcRenderer.invoke(NATIVE_TOOLTIP_SHOW_CHANNEL, request) as Promise<boolean>
    },
    hide: (request: NativeTooltipHideRequest) => {
      return ipcRenderer.invoke(NATIVE_TOOLTIP_HIDE_CHANNEL, request) as Promise<boolean>
    },
  },

  passwordSavePrompt: {
    onOwnerDeparture: (callback: () => void) => {
      const handler = () => callback()
      ipcRenderer.on(PASSWORD_SAVE_PROMPT_OWNER_DEPARTURE_EVENT, handler)
      return () => {
        ipcRenderer.removeListener(PASSWORD_SAVE_PROMPT_OWNER_DEPARTURE_EVENT, handler)
      }
    },
    show: (request: PasswordSavePromptShowRequest) => {
      return ipcRenderer.invoke(
        PASSWORD_SAVE_PROMPT_SHOW_CHANNEL,
        request,
      ) as Promise<PasswordSavePromptDecision>
    },
    hide: (request: PasswordSavePromptHideRequest) => {
      return ipcRenderer.invoke(
        PASSWORD_SAVE_PROMPT_HIDE_CHANNEL,
        request,
      ) as Promise<boolean>
    },
    isNativeAvailable: () => {
      return ipcRenderer.invoke(
        PASSWORD_SAVE_PROMPT_IS_NATIVE_AVAILABLE_CHANNEL,
      ) as Promise<boolean>
    },
  },

  browserHarnessCursor: browserHarnessCursorApi,
  browserHarnessPreview: browserHarnessPreviewApi,
  cloudVms: cloudVmApi,

  browserHarnessPane: browserHarnessPaneApi,

  browserHarnessSyntheticInput: browserHarnessSyntheticInputApi,

  tabIdentity: {
    liveBrowserTabIds: () => {
      return ipcRenderer.invoke(LIVE_BROWSER_TAB_IDS_CHANNEL) as Promise<LiveBrowserTabIdsResponse>
    },
  },

  durableState: {
    flush: () => {
      return ipcRenderer.invoke(DURABLE_STATE_FLUSH_CHANNEL) as Promise<boolean>
    },
  },

  agentHarness: agentHarnessApi,

  agentTabs: agentTabsApi,

  profiles: profilesApi,

  sentryDiagnostics: {
    getState: () => ipcRenderer.invoke(SENTRY_DIAGNOSTICS_GET_STATE_CHANNEL) as Promise<boolean>,
    onChanged: (callback: (enabled: boolean) => void) => {
      const handler = (_event: IpcRendererEvent, enabled: boolean) => callback(enabled)
      ipcRenderer.on(SENTRY_DIAGNOSTICS_CHANGED_EVENT, handler)
      return () => ipcRenderer.removeListener(SENTRY_DIAGNOSTICS_CHANGED_EVENT, handler)
    },
  } satisfies SentryDiagnosticBridge,

  auth: {
    openLegalDocument: (document: AuthLegalDocument) => {
      return ipcRenderer.invoke(WORKOS_AUTH_OPEN_LEGAL_DOCUMENT_CHANNEL, document) as Promise<boolean>
    },
    getSession: () => {
      return ipcRenderer.invoke(WORKOS_AUTH_GET_SESSION_CHANNEL) as Promise<BrowserShellWorkOSAuthSession>
    },
    signIn: (request?: BrowserShellWorkOSAuthSignInRequest) => {
      return ipcRenderer.invoke(WORKOS_AUTH_SIGN_IN_CHANNEL, request) as Promise<BrowserShellWorkOSAuthActionResult>
    },
    passwordSignIn: (request: BrowserShellWorkOSAuthPasswordRequest) => {
      return ipcRenderer.invoke(WORKOS_AUTH_PASSWORD_SIGN_IN_CHANNEL, request) as Promise<BrowserShellWorkOSAuthPasswordResult>
    },
    passwordSignUp: (request: BrowserShellWorkOSAuthPasswordRequest) => {
      return ipcRenderer.invoke(WORKOS_AUTH_PASSWORD_SIGN_UP_CHANNEL, request) as Promise<BrowserShellWorkOSAuthPasswordResult>
    },
    verifyEmail: (request: BrowserShellWorkOSAuthVerifyEmailRequest) => {
      return ipcRenderer.invoke(WORKOS_AUTH_VERIFY_EMAIL_CHANNEL, request) as Promise<BrowserShellWorkOSAuthPasswordResult>
    },
    signOut: () => {
      return ipcRenderer.invoke(WORKOS_AUTH_SIGN_OUT_CHANNEL) as Promise<BrowserShellWorkOSAuthActionResult>
    },
    onChanged: (callback: (session: BrowserShellWorkOSAuthSession) => void) => {
      const handler = (_event: IpcRendererEvent, session: BrowserShellWorkOSAuthSession) => {
        callback(session)
      }
      ipcRenderer.on(WORKOS_AUTH_CHANGED_EVENT, handler)
      return () => {
        ipcRenderer.removeListener(WORKOS_AUTH_CHANGED_EVENT, handler)
      }
    },
  },

  getAgentAuthStatuses: () => {
    return ipcRenderer.invoke(AGENT_AUTH_GET_STATUSES_CHANNEL) as Promise<BrowserShellAgentAuthStatuses>
  },
  connectAgentHarness: (request: BrowserShellAgentHarnessConnectRequest) => {
    return ipcRenderer.invoke(AGENT_AUTH_CONNECT_HARNESS_CHANNEL, request) as Promise<BrowserShellAgentHarnessConnectResponse>
  },
  onAgentAuthChanged: (callback: (statuses: BrowserShellAgentAuthStatuses) => void) => {
    const handler = (_event: IpcRendererEvent, statuses: BrowserShellAgentAuthStatuses) => {
      callback(statuses)
    }
    ipcRenderer.on(AGENT_AUTH_CHANGED_EVENT, handler)
    return () => {
      ipcRenderer.removeListener(AGENT_AUTH_CHANGED_EVENT, handler)
    }
  },

  readClipboardText: () => {
    return ipcRenderer.invoke(BROWSER_SHELL_CLIPBOARD_READ_TEXT_CHANNEL) as Promise<string>
  },
  writeClipboardText: (text: string) => {
    return ipcRenderer.invoke(BROWSER_SHELL_CLIPBOARD_WRITE_TEXT_CHANNEL, text) as Promise<boolean>
  },
  saveTextFile: (request: BrowserShellSaveTextFileRequest) => {
    return ipcRenderer.invoke(BROWSER_SHELL_SAVE_TEXT_FILE_CHANNEL, request) as Promise<BrowserShellSaveTextFileResponse>
  },
  readTextFile: (request: BrowserShellReadTextFileRequest) => {
    return ipcRenderer.invoke(BROWSER_SHELL_READ_TEXT_FILE_CHANNEL, request) as Promise<BrowserShellReadTextFileResponse>
  },
  writeTextFile: (request: BrowserShellWriteTextFileRequest) => {
    return ipcRenderer.invoke(BROWSER_SHELL_WRITE_TEXT_FILE_CHANNEL, request) as Promise<BrowserShellWriteTextFileResponse>
  },
  listWorkspaceFiles: (request: BrowserShellListWorkspaceFilesRequest) => {
    return ipcRenderer.invoke(BROWSER_SHELL_LIST_WORKSPACE_FILES_CHANNEL, request) as Promise<BrowserShellListWorkspaceFilesResponse>
  },

  loadChatHistory: (request: ChatHistoryLoadRequest) => {
    return ipcRenderer.invoke(CHAT_HISTORY_LOAD_CHANNEL, request) as Promise<BrowserShellPersistedChatSession>
  },
  saveChatHistory: (request: ChatHistorySaveRequest) => {
    return ipcRenderer.invoke(CHAT_HISTORY_SAVE_CHANNEL, request) as Promise<void>
  },
  upsertChatConversations: (request: ChatConversationsUpsertRequest) => {
    return ipcRenderer.invoke(CHAT_CONVERSATIONS_UPSERT_CHANNEL, request) as Promise<ChatConversationsUpsertResponse>
  },
  lookupChatConversation: (request: ChatConversationLookupRequest) => {
    return ipcRenderer.invoke(CHAT_CONVERSATION_LOOKUP_CHANNEL, request) as Promise<BrowserShellChatConversationIndexEntry | null>
  },
  onOpenChatFromHistory,
  generateChatTitle: (request: GenerateChatTitleRequest) => {
    return ipcRenderer.invoke(CHAT_TITLE_GENERATE_CHANNEL, request) as Promise<GenerateChatTitleResponse>
  },
  generateTabGroupMetadata: (request: GenerateTabGroupMetadataRequest) => {
    return ipcRenderer.invoke(TAB_GROUP_METADATA_GENERATE_CHANNEL, request) as Promise<GenerateTabGroupMetadataResponse>
  },
  cancelTabGroupMetadata: (requestId: string): void => {
    ipcRenderer.send(TAB_GROUP_METADATA_CANCEL_CHANNEL, requestId)
  },
  localGroupTitles: {
    onRequest: (callback: (request: LocalGroupTitleRequest) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, request: LocalGroupTitleRequest) => callback(request)
      ipcRenderer.on(TAB_GROUP_LOCAL_TITLE_REQUEST, listener)
      return () => { ipcRenderer.removeListener(TAB_GROUP_LOCAL_TITLE_REQUEST, listener) }
    },
    onCancel: (callback: (id: string) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, id: string) => callback(id)
      ipcRenderer.on(TAB_GROUP_LOCAL_TITLE_CANCEL, listener)
      return () => { ipcRenderer.removeListener(TAB_GROUP_LOCAL_TITLE_CANCEL, listener) }
    },
    respond: (requestId: string, title: string | null) => {
      ipcRenderer.send(TAB_GROUP_LOCAL_TITLE_RESPONSE, { requestId, title })
    },
  },

  chatTurnStart: (request: BrowserShellChatTurnStartRequest) => {
    return ipcRenderer.invoke(CHAT_TURN_START_CHANNEL, request) as Promise<BrowserShellChatTurnStartResponse>
  },
  chatTurnContinue: (request: BrowserShellChatTurnContinueRequest) => {
    return ipcRenderer.invoke(CHAT_TURN_CONTINUE_CHANNEL, request) as Promise<BrowserShellChatTurnContinueResponse>
  },
  chatTurnResume: (request: BrowserShellChatTurnResumeRequest) => {
    return ipcRenderer.invoke(CHAT_TURN_RESUME_CHANNEL, request) as Promise<BrowserShellChatTurnResumeResponse>
  },
  chatTurnSubscribe: (request: BrowserShellChatTurnSubscribeRequest) => {
    return ipcRenderer.invoke(CHAT_TURN_SUBSCRIBE_CHANNEL, request) as Promise<BrowserShellChatTurnSubscribeResponse>
  },
  chatTurnUnsubscribe: (request: BrowserShellChatTurnSubscribeRequest) => {
    ipcRenderer.send(CHAT_TURN_UNSUBSCRIBE_CHANNEL, request)
  },
  chatTurnControlAttach: (request: BrowserShellChatTurnControlAttachRequest) => {
    return ipcRenderer.invoke(
      CHAT_TURN_CONTROL_ATTACH_CHANNEL,
      request,
    ) as Promise<BrowserShellChatTurnControlAttachResponse>
  },
  chatTurnControlDetach: (request: BrowserShellChatTurnControlDetachRequest) => {
    ipcRenderer.send(CHAT_TURN_CONTROL_DETACH_CHANNEL, request)
  },
  chatTurnActiveForConversation: (request: BrowserShellChatTurnActiveForConversationRequest) => {
    return ipcRenderer.invoke(CHAT_TURN_ACTIVE_FOR_CONVERSATION_CHANNEL, request) as Promise<BrowserShellChatTurnActiveForConversationResponse>
  },
  chatTurnHydrate: (request: BrowserShellChatTurnHydrateRequest) => {
    return ipcRenderer.invoke(CHAT_TURN_HYDRATE_CHANNEL, request) as Promise<BrowserShellChatTurnHydrateResponse>
  },
  chatTurnResumeAdvice: (request: BrowserShellChatResumeAdviceRequest) => {
    return ipcRenderer.invoke(CHAT_TURN_RESUME_ADVICE_CHANNEL, request) as Promise<BrowserShellChatResumeAdviceResponse>
  },
  chatResumeWarningDismiss: (request: BrowserShellChatResumeWarningDismissRequest) => {
    return ipcRenderer.invoke(CHAT_TURN_RESUME_WARNING_DISMISS_CHANNEL, request) as Promise<BrowserShellChatResumeWarningDismissResponse>
  },
  chatSubagentsGet: (request: BrowserShellChatSubagentsGetRequest) => {
    return ipcRenderer.invoke(CHAT_SUBAGENTS_GET_CHANNEL, request) as Promise<SubagentsResponse>
  },
  chatInspector: (request: ChatInspectorRequest) => ipcRenderer.invoke(CHAT_INSPECTOR_CHANNEL, request) as Promise<ChatInspectorSnapshot>,
  chatSubagentMessageSend: ((request) => ipcRenderer.invoke(CHAT_SUBAGENT_MESSAGE_SEND_CHANNEL, request)) as SendSubagentMessage,
  chatBackgroundTasksGet: (request: BrowserShellChatBackgroundTasksGetRequest) => {
    return ipcRenderer.invoke(CHAT_BACKGROUND_TASKS_GET_CHANNEL, request) as Promise<BrowserShellChatBackgroundTasksGetResponse>
  },
  chatBackgroundTaskStop: (request: BrowserShellChatBackgroundTaskStopRequest) => {
    return ipcRenderer.invoke(CHAT_BACKGROUND_TASK_STOP_CHANNEL, request) as Promise<BrowserShellChatBackgroundTaskStopResponse>
  },
  getChatBlob: (request: BrowserShellChatBlobGetRequest) => {
    return ipcRenderer.invoke(CHAT_BLOB_GET_CHANNEL, request) as Promise<BrowserShellChatBlobGetResponse>
  },
  chatTurnCancel: (request: BrowserShellChatTurnCancelRequest) => {
    ipcRenderer.send(CHAT_TURN_CANCEL_CHANNEL, request)
  },
  chatConversationCancel: (request: BrowserShellChatConversationCancelRequest) => {
    ipcRenderer.send(CHAT_CONVERSATION_CANCEL_CHANNEL, request)
  },
  chatTurnSteer: (request: BrowserShellChatTurnSteerRequest) => {
    return ipcRenderer.invoke(CHAT_TURN_STEER_CHANNEL, request) as Promise<BrowserShellChatTurnSteerResponse>
  },
  pickAgentProjectDirectory: () => {
    return ipcRenderer.invoke(CHAT_PICK_PROJECT_DIRECTORY_CHANNEL) as Promise<BrowserShellPickProjectDirectoryResponse>
  },
  chooseProject: () => {
    return ipcRenderer.invoke(ADD_PROJECT_CHOOSE_CHANNEL) as Promise<BrowserShellChooseProjectResponse>
  },
  pickAgentFiles: () => {
    return ipcRenderer.invoke(CHAT_PICK_FILES_CHANNEL) as Promise<BrowserShellPickFilesResponse>
  },
  projectGit: {
    status: (request: ProjectGitStatusRequest) => {
      return ipcRenderer.invoke(PROJECT_GIT_STATUS_CHANNEL, request) as Promise<ProjectGitStatusResponse>
    },
    branchDiff: (request: ProjectGitBranchDiffRequest) => {
      return ipcRenderer.invoke(PROJECT_GIT_BRANCH_DIFF_CHANNEL, request) as Promise<ProjectGitBranchDiffResponse>
    },
    branchDiffEnumerate: (request: ProjectGitBranchDiffEnumerateRequest) => {
      return ipcRenderer.invoke(
        PROJECT_GIT_BRANCH_DIFF_ENUMERATE_CHANNEL,
        request,
      ) as Promise<ProjectGitBranchDiffEnumerateResponse>
    },
    branchDiffCancel: (request: ProjectGitBranchDiffCancelRequest) => {
      return ipcRenderer.invoke(
        PROJECT_GIT_BRANCH_DIFF_CANCEL_CHANNEL,
        request,
      ) as Promise<ProjectGitBranchDiffCancelResponse>
    },
    branchDiffPathSummary: (request: ProjectGitBranchDiffPathSummaryRequest) => {
      return ipcRenderer.invoke(
        PROJECT_GIT_BRANCH_DIFF_PATH_SUMMARY_CHANNEL,
        request,
      ) as Promise<ProjectGitBranchDiffPathSummaryResponse>
    },
    branchDiffFile: (request: ProjectGitBranchDiffFileRequest) => {
      return ipcRenderer.invoke(
        PROJECT_GIT_BRANCH_DIFF_FILE_CHANNEL,
        request,
      ) as Promise<ProjectGitBranchDiffFileResponse>
    },
    branchDiffFiles: (request: ProjectGitBranchDiffFilesRequest) => {
      return ipcRenderer.invoke(
        PROJECT_GIT_BRANCH_DIFF_FILES_CHANNEL,
        request,
      ) as Promise<ProjectGitBranchDiffFilesResponse>
    },
    turnDiffEnumerate: (request: ProjectGitTurnDiffEnumerateRequest) => {
      return ipcRenderer.invoke(
        PROJECT_GIT_TURN_DIFF_ENUMERATE_CHANNEL,
        request,
      ) as Promise<ProjectGitTurnDiffEnumerateResponse>
    },
    turnDiffFiles: (request: ProjectGitTurnDiffFilesRequest) => {
      return ipcRenderer.invoke(
        PROJECT_GIT_TURN_DIFF_FILES_CHANNEL,
        request,
      ) as Promise<ProjectGitTurnDiffFilesResponse>
    },
    openFile: (request: ProjectGitOpenFileRequest) => {
      return ipcRenderer.invoke(PROJECT_GIT_OPEN_FILE_CHANNEL, request) as Promise<ProjectGitOpenFileResponse>
    },
    watchChanges: (request: ProjectGitWatchChangesRequest) => {
      return ipcRenderer.invoke(PROJECT_GIT_WATCH_CHANGES_CHANNEL, request) as Promise<ProjectGitWatchChangesResponse>
    },
    unwatchChanges: (request: ProjectGitUnwatchChangesRequest) => {
      return ipcRenderer.invoke(PROJECT_GIT_UNWATCH_CHANGES_CHANNEL, request) as Promise<ProjectGitUnwatchChangesResponse>
    },
    reportHeightTrace: (payload: Record<string, unknown>) => {
      ipcRenderer.send(PROJECT_GIT_HEIGHT_TRACE_CHANNEL, payload)
    },
    onChanged: (callback: (payload: ProjectGitChangedEvent) => void) => {
      const handler = (_event: IpcRendererEvent, payload: ProjectGitChangedEvent) => {
        callback(payload)
      }
      ipcRenderer.on(PROJECT_GIT_CHANGED_EVENT, handler)
      return () => {
        ipcRenderer.removeListener(PROJECT_GIT_CHANGED_EVENT, handler)
      }
    },
    checkoutBranch: (request: ProjectGitCheckoutBranchRequest) => {
      return ipcRenderer.invoke(PROJECT_GIT_CHECKOUT_BRANCH_CHANNEL, request) as Promise<ProjectGitStatusResponse>
    },
    createAndCheckoutBranch: (request: ProjectGitCheckoutBranchRequest) => {
      return ipcRenderer.invoke(
        PROJECT_GIT_CREATE_AND_CHECKOUT_BRANCH_CHANNEL,
        request,
      ) as Promise<ProjectGitStatusResponse>
    },
    commitAndCheckoutBranch: (request: ProjectGitCommitAndCheckoutBranchRequest) => {
      return ipcRenderer.invoke(
        PROJECT_GIT_COMMIT_AND_CHECKOUT_BRANCH_CHANNEL,
        request,
      ) as Promise<ProjectGitStatusResponse>
    },
  },
  projectSettings: {
    get: (request: BrowserShellProjectSettingsGetRequest) => {
      return ipcRenderer.invoke(
        PROJECT_SETTINGS_GET_CHANNEL,
        request,
      ) as Promise<BrowserShellProjectSettingsResponse>
    },
    updateLocal: (request: BrowserShellProjectSettingsUpdateLocalRequest) => {
      return ipcRenderer.invoke(
        PROJECT_SETTINGS_UPDATE_LOCAL_CHANNEL,
        request,
      ) as Promise<BrowserShellProjectSettingsResponse>
    },
    resetLocal: (request: BrowserShellProjectSettingsResetLocalRequest) => {
      return ipcRenderer.invoke(
        PROJECT_SETTINGS_RESET_LOCAL_CHANNEL,
        request,
      ) as Promise<BrowserShellProjectSettingsResponse>
    },
    openFile: (request: BrowserShellProjectSettingsOpenFileRequest) => {
      return ipcRenderer.invoke(
        PROJECT_SETTINGS_OPEN_FILE_CHANNEL,
        request,
      ) as Promise<BrowserShellProjectSettingsOpenFileResponse>
    },
    onChanged: (callback: (event: BrowserShellProjectSettingsChangedEvent) => void) => {
      const handler = (_event: IpcRendererEvent, payload: BrowserShellProjectSettingsChangedEvent) => {
        callback(payload)
      }
      ipcRenderer.on(PROJECT_SETTINGS_CHANGED_EVENT, handler)
      return () => ipcRenderer.removeListener(PROJECT_SETTINGS_CHANGED_EVENT, handler)
    },
  } satisfies BrowserShellProjectSettingsApi,
  worktrees: {
    showFailureDialog: (request: BrowserShellWorktreeFailureDialogRequest) =>
      ipcRenderer.invoke(WORKTREE_SHOW_FAILURE_CHANNEL, request) as Promise<BrowserShellWorktreeFailureDialogAction>,
    onDeletionFinished: (callback: (payload: BrowserShellWorktreeDeletionFinishedPayload) => void) => {
      const handler = (_event: IpcRendererEvent, payload: BrowserShellWorktreeDeletionFinishedPayload) => callback(payload)
      ipcRenderer.on(WORKTREE_DELETION_FINISHED_EVENT, handler)
      return () => ipcRenderer.removeListener(WORKTREE_DELETION_FINISHED_EVENT, handler)
    },
    onCloseTabs: (callback: (request: WorktreeCloseTabsRequest) => Promise<void>) => {
      const handler = (_event: IpcRendererEvent, request: WorktreeCloseTabsRequest) => {
        void Promise.resolve().then(() => callback(request)).then(
          () => ipcRenderer.send(WORKTREE_CLOSE_TABS_RESULT_CHANNEL, { operationId: request.operationId }),
          (error: unknown) => ipcRenderer.send(WORKTREE_CLOSE_TABS_RESULT_CHANNEL, {
            operationId: request.operationId,
            error: error instanceof Error ? error.message : String(error),
          }),
        )
      }
      ipcRenderer.on(WORKTREE_CLOSE_TABS_EVENT, handler)
      return () => ipcRenderer.removeListener(WORKTREE_CLOSE_TABS_EVENT, handler)
    },
    create: (request: BrowserShellCreateWorktreeRequest) => {
      return ipcRenderer.invoke(WORKTREE_CREATE_CHANNEL, request) as Promise<BrowserShellCreateWorktreeResponse>
    },
    createWithDialog: (request: BrowserShellCreateWorktreeWithDialogRequest) => {
      return ipcRenderer.invoke(
        WORKTREE_CREATE_WITH_DIALOG_CHANNEL,
        request,
      ) as Promise<BrowserShellCreateWorktreeWithDialogResponse>
    },
    onCreationPrepared: (callback: (payload: BrowserShellWorktreeCreationPreparedPayload) => void) => {
      const handler = (_event: IpcRendererEvent, payload: BrowserShellWorktreeCreationPreparedPayload) => {
        callback(payload)
      }
      ipcRenderer.on(WORKTREE_CREATION_PREPARED_EVENT, handler)
      return () => {
        ipcRenderer.removeListener(WORKTREE_CREATION_PREPARED_EVENT, handler)
      }
    },
    list: () => {
      return ipcRenderer.invoke(WORKTREE_LIST_CHANNEL) as Promise<BrowserShellListWorktreesResponse>
    },
    getSetup: (request: BrowserShellWorktreeSetupRequest) => {
      return ipcRenderer.invoke(
        WORKTREE_GET_SETUP_CHANNEL,
        request,
      ) as Promise<BrowserShellWorktreeSetupResponse>
    },
    runSetup: (request: BrowserShellWorktreeSetupRequest) => {
      return ipcRenderer.invoke(
        WORKTREE_RUN_SETUP_CHANNEL,
        request,
      ) as Promise<BrowserShellWorktreeSetupResponse>
    },
    rename: (request: BrowserShellRenameWorktreeRequest) => {
      return ipcRenderer.invoke(WORKTREE_RENAME_CHANNEL, request) as Promise<BrowserShellRenameWorktreeResponse>
    },
    delete: (request: BrowserShellDeleteWorktreeRequest) => {
      return ipcRenderer.invoke(WORKTREE_DELETE_CHANNEL, request) as Promise<BrowserShellDeleteWorktreeResponse>
    },
    deleteWithConfirmation: (request: BrowserShellDeleteWorktreeWithConfirmationRequest) => {
      return ipcRenderer.invoke(
        WORKTREE_DELETE_WITH_CONFIRMATION_CHANNEL,
        request,
      ) as Promise<BrowserShellDeleteWorktreeWithConfirmationResponse>
    },
    onDeletionAccepted: (callback: (payload: BrowserShellWorktreeDeletionAcceptedPayload) => void) => {
      const handler = (_event: IpcRendererEvent, payload: BrowserShellWorktreeDeletionAcceptedPayload) => {
        callback(payload)
      }
      ipcRenderer.on(WORKTREE_DELETION_ACCEPTED_EVENT, handler)
      return () => {
        ipcRenderer.removeListener(WORKTREE_DELETION_ACCEPTED_EVENT, handler)
      }
    },
  },
  recentWorkspaces: {
    list: () => {
      return ipcRenderer.invoke(RECENT_WORKSPACES_LIST_CHANNEL) as Promise<BrowserShellRecentWorkspacesResponse>
    },
    record: (request: BrowserShellRecordRecentWorkspaceRequest) => {
      return ipcRenderer.invoke(
        RECENT_WORKSPACES_RECORD_CHANNEL,
        request,
      ) as Promise<BrowserShellRecentWorkspacesResponse>
    },
    remove: (request: BrowserShellRemoveRecentWorkspaceRequest) => {
      return ipcRenderer.invoke(
        RECENT_WORKSPACES_REMOVE_CHANNEL,
        request,
      ) as Promise<BrowserShellRecentWorkspacesResponse>
    },
    restore: (request: BrowserShellRestoreArchivedWorkspaceRequest) => {
      return ipcRenderer.invoke(
        RECENT_WORKSPACES_RESTORE_CHANNEL,
        request,
      ) as Promise<BrowserShellRecentWorkspacesResponse>
    },
    deleteArchived: (request: BrowserShellDeleteArchivedWorkspaceRequest) => {
      return ipcRenderer.invoke(
        RECENT_WORKSPACES_DELETE_ARCHIVED_CHANNEL,
        request,
      ) as Promise<BrowserShellRecentWorkspacesResponse>
    },
    forget: (request: BrowserShellForgetRecentWorkspaceRequest) => {
      return ipcRenderer.invoke(
        RECENT_WORKSPACES_FORGET_CHANNEL,
        request,
      ) as Promise<BrowserShellRecentWorkspacesResponse>
    },
    clear: () => {
      return ipcRenderer.invoke(RECENT_WORKSPACES_CLEAR_CHANNEL) as Promise<BrowserShellRecentWorkspacesResponse>
    },
    onChanged: (callback: (payload: BrowserShellRecentWorkspacesResponse) => void) => {
      const handler = (_event: IpcRendererEvent, payload: BrowserShellRecentWorkspacesResponse) => {
        callback(payload)
      }
      ipcRenderer.on(RECENT_WORKSPACES_CHANGED_EVENT, handler)
      return () => {
        ipcRenderer.removeListener(RECENT_WORKSPACES_CHANGED_EVENT, handler)
      }
    },
  },
  terminal: createBrowserShellTerminalApi(),
  /** Reply to a permission prompt and wait for the owning harness to accept it. */
  chatPermissionReply: (payload: BrowserShellPermissionReplyPayload) => {
    return ipcRenderer.invoke(
      CHAT_PERMISSION_REPLY_CHANNEL,
      payload,
    ) as Promise<BrowserShellPermissionReplyResponse>
  },
  chatSetPermissionMode: (conversationId: string, permissionMode: BrowserShellPermissionMode) => {
    return ipcRenderer.invoke(
      CHAT_SET_PERMISSION_MODE_CHANNEL,
      { conversationId, permissionMode },
    ) as Promise<boolean>
  },
  chatQuestionResolve: (payload: BrowserShellQuestionResolvePayload) => {
    return ipcRenderer.invoke(CHAT_QUESTION_RESOLVE_CHANNEL, payload) as Promise<BrowserShellPermissionReplyResponse>
  },
  chatPlanReply: (payload: BrowserShellPlanReplyPayload) => {
    return ipcRenderer.invoke(CHAT_PLAN_REPLY_CHANNEL, payload) as Promise<BrowserShellPlanReplyResponse>
  },
  onChatAuthFallback: (callback: (payload: BrowserShellChatAuthFallbackPayload) => void) => {
    const handler = (_event: IpcRendererEvent, payload: BrowserShellChatAuthFallbackPayload) => {
      callback(payload)
    }
    ipcRenderer.on(CHAT_AUTH_FALLBACK_EVENT, handler)
    return () => {
      ipcRenderer.removeListener(CHAT_AUTH_FALLBACK_EVENT, handler)
    }
  },
  skills: {
    load: () => {
      return ipcRenderer.invoke(SKILLS_LOAD_CHANNEL) as Promise<BrowserShellSkillsLoadResponse>
    },
    get: (skillId: string) => {
      return ipcRenderer.invoke(SKILLS_GET_CHANNEL, skillId) as Promise<BrowserShellSkillsGetResponse>
    },
    onChanged: (callback: () => void) => {
      const handler = () => {
        callback()
      }
      ipcRenderer.on(SKILLS_CHANGED_CHANNEL, handler)
      return () => {
      ipcRenderer.removeListener(SKILLS_CHANGED_CHANNEL, handler)
      }
    },
  },
  onChatTurnEvents: (turnId: string, callback: (payload: BrowserShellChatTurnEventsPayload) => void) => {
    const channel = chatTurnEventsChannel(turnId)
    const handler = (_event: IpcRendererEvent, payload: BrowserShellChatTurnEventsPayload) => {
      callback(payload)
    }
    ipcRenderer.on(channel, handler)
    return () => {
      ipcRenderer.removeListener(channel, handler)
    }
  },
  onChatTurnEnd: (turnId: string, callback: (payload: BrowserShellChatEndPayload) => void) => {
    const channel = chatTurnEndChannel(turnId)
    const handler = (_event: IpcRendererEvent, payload: BrowserShellChatEndPayload) => {
      callback(payload)
    }
    ipcRenderer.on(channel, handler)
    return () => {
      ipcRenderer.removeListener(channel, handler)
    }
  },
  onChatConversationTurnStarted: (
    conversationId: string,
    callback: (payload: BrowserShellChatTurnStartedPayload) => void,
  ) => {
    const channel = chatConversationTurnStartedChannel(conversationId)
    const handler = (_event: IpcRendererEvent, payload: BrowserShellChatTurnStartedPayload) => {
      callback(payload)
    }
    ipcRenderer.on(channel, handler)
    return () => {
      ipcRenderer.removeListener(channel, handler)
    }
  },
  onChatConversationTitleUpdated: (
    callback: (payload: BrowserShellChatConversationTitleUpdatedPayload) => void,
  ) => {
    const handler = (_event: IpcRendererEvent, payload: BrowserShellChatConversationTitleUpdatedPayload) => {
      callback(payload)
    }
    ipcRenderer.on(CHAT_CONVERSATION_TITLE_UPDATED_EVENT, handler)
    return () => {
      ipcRenderer.removeListener(CHAT_CONVERSATION_TITLE_UPDATED_EVENT, handler)
    }
  },
  onChatBackgroundTasksChanged: (
    callback: (payload: BrowserShellChatBackgroundTasksSnapshot) => void,
  ) => {
    const handler = (_event: IpcRendererEvent, payload: BrowserShellChatBackgroundTasksSnapshot) => {
      callback(payload)
    }
    ipcRenderer.on(CHAT_BACKGROUND_TASKS_CHANGED_EVENT, handler)
    return () => {
      ipcRenderer.removeListener(CHAT_BACKGROUND_TASKS_CHANGED_EVENT, handler)
    }
  },

  /**
   * Tab content-fetch bridge — main asks the renderer to read a tab (as
   * markdown produced in the page, or an integration result); the renderer
   * hands back an `ExtractResponse` over a per-request reply channel.
   */
  contentFetch: {
    onExtractRequest(
      handler: (request: ExtractRequest) => Promise<ExtractResponse>,
    ): () => void {
      const listener = (_event: IpcRendererEvent, request: ExtractRequest) => {
        void handler(request)
          .catch((err): ExtractResponse => ({
            ok: false,
            requestId: request.requestId,
            tabId: request.tabId,
            code: 'extractorThrew',
            message: err instanceof Error ? err.message : String(err),
          }))
          .then((response) => {
            ipcRenderer.send(contentFetchResponseChannel(request.requestId), response)
          })
      }
      ipcRenderer.on(CONTENT_FETCH_EXTRACT_CHANNEL, listener)
      return () => {
        ipcRenderer.removeListener(CONTENT_FETCH_EXTRACT_CHANNEL, listener)
      }
    },
    /**
     * Renderer → main hint that a tab just became a likely attachment
     * candidate. Main reads the page once and keeps the result; a repeat
     * hint for an unchanged page costs one small probe.
     */
    prefetchHint(payload: PrefetchHintPayload): void {
      ipcRenderer.send(CONTENT_FETCH_PREFETCH_HINT_CHANNEL, payload)
    },
    /**
     * Snapshot of citation sources for a conversation. Used by the chat
     * surface to hydrate `[src:N]` markers in agent text.
     */
    getSources(request: SourcesGetRequest): Promise<SourcesGetResponse> {
      return ipcRenderer.invoke(CONTENT_FETCH_SOURCES_GET_CHANNEL, request) as Promise<SourcesGetResponse>
    },
  },
}
