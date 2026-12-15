import type { SettingsImportAction } from './import-data'
import type { SpaceLook } from '../profiles/space-look'
import type {
  BrowserKeybindingsSnapshot,
  BrowserShortcutCategory,
  BrowserShortcutConflictPolicy,
  BrowserShortcutId,
  BrowserShortcutSnapshotEntry,
} from '@shared/shortcuts/contracts'
import type { ProjectGitOpenFileExternalApp } from '@shared/project-git/contracts'
import type {
  PiCustomProviderRowId,
  PiInferenceProviderAuthKind,
  PiInferenceProviderId,
  PiInferenceProviderLogo,
} from '@shared/pi/inference-providers'
import type {
  BrowserShellAgentCredentialSource,
  BrowserShellAgentCredentialType,
} from '@shared/agent-auth/contracts'
import type { BrowserShellRuntimeProvider } from '@shared/chat/contracts'
import type { AgentPermissionSetting } from '@shared/chat/agent-permission-settings'
import type { LocalePreference } from '@shared/i18n'
import type { DesktopUpdateChannel } from '@sandbox-technologies/release-kit/desktop'

export type SettingsSectionId =
  | 'imports'
  | 'sync'
  | 'general'
  | 'command-palette'
  | 'appearance'
  | 'extensions'
  | 'account'
  | 'sync'
  | 'tabs'
  | 'privacy'
  | 'passwords'
  | 'autofill'
  | 'saved-data'
  | 'search-sites'
  | 'shortcuts'
  | 'chat'
  | 'memory'
  | 'agents'
  | 'profiles'
  | 'spaces'
  | 'advanced'
  | 'about'

export type SettingsGroupId =
  | 'general'
  | 'command-palette'
  | 'appearance'
  | 'extensions'
  | 'account'
  | 'tabs'
  | 'privacy'
  | 'passwords'
  | 'autofill'
  | 'shortcuts'
  | 'chat'
  | 'memory'
  | 'agents'
  | 'profiles'
  | 'spaces'
  | 'advanced'
  | 'about'

export type SettingsIconId =
  | 'search'
  | 'key'
  | 'creditcard'
  | 'account'
  | 'tabs'
  | 'privacy'
  | 'keyboard'
  | 'message-square'
  | 'providers'
  | 'memory'
  | 'cpu'
  | 'users'
  | 'sliders'
  | 'info'

export type SettingsWindowShowOptions = {
  /** Open the live Shortcuts pane as a keyboard-first reference. */
  shortcutReference?: boolean
  section?: string
  profileId?: string
  workspacePath?: string
  spaceId?: string
  spaceEditor?: 'icon' | 'rename' | 'theme'
  createProfile?: boolean
  sourceWindowId?: number
}

export type NativeSettingsFieldSnapshot = {
  id: string
  label: string
  value: string
  masked?: boolean
  buttonLabel?: string
  actionPayload?: NativeSettingsAction
}

export type NativeSettingsChatAgentId = PiInferenceProviderId | PiCustomProviderRowId | 'anthropic-api-key' | (string & {})
export type NativeSettingsChatAgentLogo = PiInferenceProviderLogo
export type NativeSettingsChatSetupStatus = 'configured' | 'configuring' | 'missing'

export type NativeSettingsChatDetailRowSnapshot = {
  label: string
  value: string
}

export type NativeSettingsChatSetupFieldSnapshot = {
  id: string
  type: 'secret' | 'text'
  label?: string
  placeholder?: string
  saveButtonLabel?: string
}

export type NativeSettingsChatSetupLaneSnapshot = {
  id: string
  label: string
  active?: boolean
  logo?: NativeSettingsChatAgentLogo
  description?: string
  detailRows?: NativeSettingsChatDetailRowSnapshot[]
  formFields?: NativeSettingsChatSetupFieldSnapshot[]
  formSubmitActionPayload?: {
    type: 'submit-harness-settings'
    provider: BrowserShellRuntimeProvider
    harnessId: string
    setupLaneId: string
    values?: Record<string, string>
  }
  apiKeyEditable?: boolean
  apiKeyPlaceholder?: string
  apiKeySaveButtonLabel?: string
  apiKeySaveActionPayload?:
    | { type: 'save-agent-api-key'; agent: PiInferenceProviderId }
    | {
        type: 'submit-harness-settings'
        provider: BrowserShellRuntimeProvider
        harnessId: string
        setupLaneId: string
        values?: Record<string, string>
      }
  credentialSource?: BrowserShellAgentCredentialSource
  credentialType?: BrowserShellAgentCredentialType
  setupStatus?: NativeSettingsChatSetupStatus
  /** @deprecated Use setupStatus. */
  connectionStatus?: 'connected' | 'connecting' | 'disconnected'
  menuActionLabel?: string
  buttonLabel?: string
  buttonAccessoryLabel?: string
  buttonStyle?: 'primary' | 'secondary' | 'menu'
  buttonEnabled?: boolean
  actionPayload?: NativeSettingsAction
  buttonAccessoryActionPayload?: NativeSettingsAction
  disconnectActionPayload?: NativeSettingsAction
}

export type NativeSettingsChatAdvancedSetupSnapshot = {
  label: string
  description?: string
  docsUrl?: string
  buttonLabel: string
  actionPayload: NativeSettingsAction
}

export type NativeSettingsChatPermissionsControlSnapshot = {
  label: string
  description?: string
  value: AgentPermissionSetting
  menuOptions: NativeSettingsMenuOptionSnapshot[]
}

export type NativeSettingsChatAgentSnapshot = {
  id: NativeSettingsChatAgentId
  label: string
  logo: NativeSettingsChatAgentLogo
  description?: string
  overview?: string
  runtimeLabel?: string
  /** Release-pinned runtime package version; Claude uses the Agent SDK package version. */
  runtimeVersion?: string
  runtimeProvider?: BrowserShellRuntimeProvider
  models?: string[]
  settingsItems?: string[]
  capabilities?: string[]
  setupLanes?: NativeSettingsChatSetupLaneSnapshot[]
  activeSetupLaneId?: string
  advancedSetup?: NativeSettingsChatAdvancedSetupSnapshot
  /** Shared default permission policy popup (absent → no control). */
  permissionsControl?: NativeSettingsChatPermissionsControlSnapshot
  setupItems?: string[]
  authKind?: PiInferenceProviderAuthKind
  credentialSource?: BrowserShellAgentCredentialSource
  credentialType?: BrowserShellAgentCredentialType
  setupStatus?: NativeSettingsChatSetupStatus
  /** @deprecated Use setupStatus. */
  connectionStatus?: 'connected' | 'connecting' | 'disconnected'
  /** @deprecated Use setupStatus. */
  connected?: boolean
  preferenceValue?: NativeSettingsChatAgentId
  menuActionLabel?: string
  secondaryActionLabel?: string
  buttonLabel?: string
  buttonAccessoryLabel?: string
  buttonStyle?: 'primary' | 'secondary' | 'menu'
  buttonEnabled?: boolean
  actionPayload?: NativeSettingsAction
  buttonAccessoryActionPayload?: NativeSettingsAction
  secondaryActionPayload?: NativeSettingsAction
  disconnectActionPayload?: NativeSettingsAction
}

export type NativeSettingsChatPopupOptionSnapshot = {
  id: NativeSettingsChatAgentId
  label: string
  logo: NativeSettingsChatAgentLogo
  selected?: boolean
  actionPayload: NativeSettingsAction
}

export type NativeSettingsChatPaneSnapshot = {
  defaultHeaderLabel?: string
  connectHeaderLabel?: string
  placeholder: string
  popupEnabled: boolean
  defaultAgentOptions: NativeSettingsChatPopupOptionSnapshot[]
  agentRows: NativeSettingsChatAgentSnapshot[]
}

export type NativeSettingsRowKind =
  | 'info' | 'checkbox' | 'section-header' | 'disclosure' | 'note'
  | 'input' | 'slider' | 'stepper' | 'editor' | 'radio' | 'selection' | 'illustration'

export type NativeSettingsMenuOptionSnapshot = {
  id: string
  label: string
  iconPath?: string
  iconPlateColor?: string
  systemSymbol?: string
  description?: string
  disabled?: boolean
  children?: NativeSettingsMenuOptionSnapshot[]
  selected?: boolean
  /** Render a menu separator line above this option (group boundary). */
  separatorBefore?: boolean
  actionPayload: NativeSettingsAction
}

export type NativeSettingsInfoRowSnapshot = {
  id: string
  /** Show this ongoing import source only in its destination profile's detail. */
  destinationProfileId?: string
  sectionStyle?: 'card' | 'plain'
  label: string
  kind?: NativeSettingsRowKind
  compact?: boolean
  enabled?: boolean
  leadingIcon?: string
  imagePath?: string
  selected?: boolean
  inputValue?: string | number
  placeholder?: string
  minimum?: number
  maximum?: number
  step?: number
  valueSuffix?: string
  valuePrecision?: number
  shortcutCommandId?: string
  shortcutDisplay?: string
  description?: string
  value?: string
  buttonLabel?: string
  buttonEnabled?: boolean
  prominent?: boolean
  buttonStyle?: 'primary' | 'secondary' | 'menu'
  statusAccessory?: 'none' | 'loading' | 'success'
  reserveStatusAccessory?: boolean
  checkboxValue?: boolean
  toggleValue?: boolean
  menuOptions?: NativeSettingsMenuOptionSnapshot[]
  /**
   * Two-to-four mutually exclusive choices rendered as a native segmented
   * control on the row's trailing edge (instead of a popup). Exactly one
   * option should be `selected`; picking a segment emits its actionPayload.
   */
  segmentOptions?: NativeSettingsMenuOptionSnapshot[]
  segmentControlWidth?: number
  /**
   * Render `description` as a caption under the label (the row grows to fit).
   * Captions appear by default when a description exists; false hides it.
   */
  showsDescription?: boolean
  action?: 'check-for-updates' | 'open-electron-section'
  actionPayload?: NativeSettingsAction
}

export type NativeSettingsTabLayoutOptionSnapshot = {
  id: string
  label: string
  imagePath: string
  selected?: boolean
  disabled?: boolean
  badgeLabel?: string
  actionPayload?: NativeSettingsAction
}

export type NativeSettingsTabsPaneSnapshot = {
  appIconOptions?: NativeSettingsTabLayoutOptionSnapshot[]
}

export type NativeSettingsProfileItemSnapshot = {
  id: string
  name: string
  isDefault?: boolean
  isSelected?: boolean
  /** Names of the dependent Spaces removed together with this Profile. */
  spaceNames?: string[]
  /** Resolved hex color (e.g. "#1F1F23") for the profile dot. */
  colorHex?: string
  /** Palette identifier (e.g. "graphite"). Used as the source of truth. */
  colorId?: string
}

export type NativeSettingsProfileColorOptionSnapshot = {
  id: string
  hex: string
  label: string
}

export type NativeSettingsProfilesPaneSnapshot = {
  items: NativeSettingsProfileItemSnapshot[]
  /** Available colors the user can pick for any profile. Same order in every snapshot. */
  colorOptions: NativeSettingsProfileColorOptionSnapshot[]
}

export type NativeSettingsShortcutsPaneSnapshot = BrowserKeybindingsSnapshot & {
  commands: Array<BrowserShortcutSnapshotEntry & { alternateDisplays?: string[] }>
  categories: Array<{ id: BrowserShortcutCategory; label: string }>
  selectedCommandId?: BrowserShortcutId
  selectedCategory?: BrowserShortcutCategory | 'all'
}

export type NativeSettingsPaneKind =
  | 'sync'
  | 'account'
  | 'tabs'
  | 'shortcuts'
  | 'about'
  | 'rows'
  | 'profiles'
  | 'spaces'
  | 'electron-fallback'
  | 'chat'

export type NativeSettingsPaneSnapshot = {
  id: SettingsSectionId
  /** Keep the owning Settings section highlighted while a detail flow is open. */
  parentPaneId?: SettingsSectionId
  label: string
  kind: NativeSettingsPaneKind
  title: string
  toolbarLabel: string
  toolbarIcon: string
  siteSearch?: {
    profileId: string
    space: boolean
    sites: Array<import('../navigation/site-search').SearchSite & { keywords: string[]; removable: boolean; iconPath?: string }>
  }
  description?: string
  introTitle?: string
  introDescription?: string
  fields?: NativeSettingsFieldSnapshot[]
  rows?: NativeSettingsInfoRowSnapshot[]
  /** Supplemental controls on the Profiles or Spaces list, outside item details. */
  listRows?: NativeSettingsInfoRowSnapshot[]
  sync?: { signedIn: boolean; configured: boolean; enabled: boolean; busy: boolean; revoked: boolean; error?: string }
  chat?: NativeSettingsChatPaneSnapshot
  tabs?: NativeSettingsTabsPaneSnapshot
  spaces?: {
    items: Array<{ id: string; name: string; profileId: string; profileName: string; originDescription?: string; signInsDescription?: string; linkedSpaceId?: string; colorId: string; colorHex: string; look: SpaceLook; icon?: string; shortcut?: string; tabCount?: number; downloadDirectory?: string; defaultDownloadDirectory?: string; canDelete?: boolean }>
    profiles: Array<{ id: string; name: string }>
    colorOptions: NativeSettingsProfileColorOptionSnapshot[]
    defaultProfileId?: string
    nextShortcut?: string
  }
  profiles?: NativeSettingsProfilesPaneSnapshot
  shortcuts?: NativeSettingsShortcutsPaneSnapshot
  fallbackSection?: SettingsSectionId
  heroTitle?: string
  heroSubtitle?: string
  heroFooter?: string
}

export type NativeSettingsToolbarItemSnapshot = {
  id: string
  label: string
  paneId: SettingsSectionId
  icon: string
}

export type NativeSettingsSnapshot = {
  showUpToDateToast?: boolean
  selectedPaneId: SettingsSectionId
  selectedToolbarItemId: string
  toolbarItems: NativeSettingsToolbarItemSnapshot[]
  panes: Record<SettingsSectionId, NativeSettingsPaneSnapshot>
  appearance?: 'light' | 'dark' | 'system'
  resolvedAppearance?: 'light' | 'dark'
  metadata: {
    shortcutReference?: boolean
    profileId?: string
    workspacePath?: string
    spaceId?: string
    spaceEditor?: 'icon' | 'rename' | 'theme'
    createProfile?: boolean
    sourceWindowId?: number
  }
}

export type NativeSettingsAction =
  | SettingsImportAction
  | { type: 'saved-data'; operation: 'open' | 'refresh' | 'search' | 'page'; kind: 'passwords' | 'autofill'; value?: string; page?: number }
  | { type: 'browser-sync'; operation: 'create' | 'join' | 'pause' | 'resume' | 'now' | 'export' | 'category' | 'publish' | 'unlink' | 'download' | 'link' | 'revoke' | 'details'; profileId?: string; remoteId?: string; deviceId?: string; category?: 'preferences' | 'bookmarks' | 'tabs'; enabled?: boolean }
  | { type: 'open-radius-config' }
  | { type: 'check-for-updates' }
  | { type: 'download-update' }
  | { type: 'install-update' }
  | { type: 'set-update-channel'; channel: DesktopUpdateChannel }
  | { type: 'select-section'; section: SettingsSectionId }
  | { type: 'open-electron-section'; section: SettingsSectionId }
  | { type: 'open-url'; url: string }
  | { type: 'connect-workos-auth'; screenHint?: 'sign-in' | 'sign-up' }
  | { type: 'disconnect-workos-auth' }
  | { type: 'connect-github' }
  | { type: 'disconnect-github' }
  | {
      type: 'update-preference'
      key:
        | 'appIcon'
        | 'language'
        | 'themePreference'
        | 'devToolsMode'
        | 'suppressNextjsOverlay'
        | 'enabledCursorModels'
        | 'openAtLogin'
        | 'keepMacAwake'
        | 'warnBeforeQuitting'
        | 'spaceSwipeHaptics'
        | 'sidebarOnRight'
        | 'stackSplitTabFavicons'
        | 'fitPdfsInSplitView'
        | 'updateAutomatically'
        | 'preferredEditor'
        | 'addCoAuthorTrailer'
        | 'defaultCloneDirectory'
        | 'devServerPort'
        | 'agentCompletionSound'
        | 'shareChatTelemetry'
        | 'hideReasoningEvents'
        | 'enterDuringTurn'
        | 'disableExtensionNewtabOverrides'
        | 'bookmarkBarVisibility'
        | 'arrowKeysMoveElement'
        | 'tabLayout'
        | 'shareContentData'
        | 'claudeCodeOtherMacs'
        | 'claudeCodeLendSignIn'
      value: string | number | boolean | null | string[]
    }
  | {
      // The one-year Claude sign-in handed to Claude Code on other Macs.
      type: 'claude-other-macs-sign-in'
      operation: 'sign-in' | 'cancel' | 'sign-out'
    }
  | {
      // The ChatGPT sign-in kept on this Mac and lent to Codex on other Macs.
      type: 'codex-other-macs-sign-in'
      operation: 'sign-in' | 'cancel' | 'sign-out'
    }
  | {
      // Manage Radius-hosted Cloud Macs (create, wake, stop, delete) from Settings -> AI -> Other Macs.
      type: 'cloud-vm-action'
      operation: 'create' | 'wake' | 'stop' | 'delete'
      vmId?: string
    }
  | {
      type: 'update-content-blocking-preference'
      key: 'enabled' | 'blockAds' | 'blockTrackers' | 'blockCookieBanners'
      value: boolean
    }
  | {
      // Hand-declared new-chat default model; persisted to ~/.radius/settings.toml
      // (not the JSON preferences store) so the TOML stays the single source of
      // truth for new-chat identity.
      type: 'set-default-chat-model'
      model: string
    }
  | {
      // Hand-declared new-chat default reasoning effort; persisted to
      // ~/.radius/settings.toml ([chat] effort) next to default_model. Seeds new
      // chats only; the composer control still overrides per conversation.
      type: 'set-default-chat-effort'
      effort: string
    }
  | {
      // Shared default permission policy; persisted to ~/.radius/settings.toml
      // under [chat]. Seeds new chats only; conversation composers remain
      // scoped to their conversation after the first submitted message.
      type: 'set-default-agent-permissions'
      permissions: AgentPermissionSetting
    }
  | {
      type: 'connect-agent'
      agent: PiInferenceProviderId
    }
  | {
      type: 'cancel-agent'
      agent: PiInferenceProviderId
    }
  | {
      type: 'disconnect-agent'
      agent: PiInferenceProviderId
    }
  | {
      type: 'save-agent-api-key'
      agent: PiInferenceProviderId
      apiKey: string
    }
  | {
      type: 'submit-harness-settings'
      provider: BrowserShellRuntimeProvider
      harnessId: string
      setupLaneId: string
      values?: Record<string, string>
      apiKey?: string
    }
  | {
      type: 'set-harness-active-setup-lane'
      provider?: BrowserShellRuntimeProvider
      harnessId: string
      setupLaneId: string
    }
  | {
      type: 'clear-harness-settings'
      provider: BrowserShellRuntimeProvider
      harnessId: string
      setupLaneId: string
    }
  | {
      type: 'execute-harness-settings-action'
      provider: BrowserShellRuntimeProvider
      harnessId: string
      setupLaneId?: string
      actionId: string
    }
  | {
      type: 'open-provider-config'
      target: 'auth-file' | 'models-file' | 'agent-directory'
      agent?: PiInferenceProviderId
    }
  | {
      type: 'open-provider-setup'
      agent: PiInferenceProviderId
    }
  | {
      type: 'reset-preference'
      key: 'defaultCloneDirectory' | 'devServerPort' | 'enabledCursorModels'
    }
  | {
      type: 'select-directory'
      key: 'defaultCloneDirectory'
    }
  | {
      type: 'open-profile-window'
      profileId: string
    }
  | { type: 'create-space'; profileId: string; name: string; color: string; look?: SpaceLook; icon?: string }
  | { type: 'update-space'; spaceId: string; name?: string; color?: string; look?: SpaceLook; icon?: string }
  | { type: 'reorder-spaces'; spaceIds: string[] }
  | { type: 'preview-space-look'; spaceId: string; look: SpaceLook | null }
  | { type: 'set-space-download-directory'; spaceId: string; directory: string | null }
  | { type: 'edit-search-site'; profileId: string; site?: import('../navigation/site-search').SearchSite }
  | { type: 'save-search-site'; id?: string; name: string; alias: string; template: string; enabled: boolean; profileId: string }
  | { type: 'remove-search-site'; profileId: string; id: string }
  | { type: 'set-site-alias'; profileId: string; id: string; alias: string }
  | { type: 'set-site-enabled'; profileId: string; id: string; enabled: boolean }
  | { type: 'set-site-search-space'; value: boolean; profileId: string }
  | { type: 'choose-default-download-directory' }
  | { type: 'set-default-download-directory'; directory: string }
  | { type: 'set-ask-download-location'; value: boolean }
  | { type: 'set-space-profile'; spaceId: string; profileId: string }
  | { type: 'delete-space'; spaceId: string }
  | { type: 'open-space'; spaceId: string; sourceWindowId?: number }
  | {
      type: 'create-profile'
      name: string
      sourceWindowId?: number
    }
  | {
      type: 'rename-profile'
      profileId: string
      name: string
    }
  | {
      type: 'delete-profile'
      profileId: string
    }
  | {
      type: 'set-default-profile'
      profileId: string
    }
  | {
      type: 'set-profile-color'
      profileId: string
      color: string
    }
  | {
      type: 'import-chrome-profile'
    }
  | {
      type: 'open-profile-url'
      url: string
      profileId?: string
    }
  | {
      type: 'set-keybinding'
      commandId: BrowserShortcutId
      accelerator: string | null
    }
  | {
      type: 'reset-keybinding'
      commandId: BrowserShortcutId
    }
  | {
      type: 'reset-all-keybindings'
    }
  | {
      type: 'set-keybinding-conflict-policy'
      commandId: BrowserShortcutId
      policy: BrowserShortcutConflictPolicy
    }
  | { type: 'noop'; reason?: string }

export type NativeSettingsActionResult = {
  success: boolean
  error?: string
}

/** Synchronous native action acknowledgment or panes to show ahead of the next snapshot. */
export type NativeSettingsActionReply = NativeSettingsActionResult | {
  panes: Partial<Record<SettingsSectionId, NativeSettingsPaneSnapshot>>
}

export type NativeSettingsError = {
  code: string
  message: string
}

export type SettingsWindowRefreshBehavior = {
  preserveFocus?: boolean
  harnessAuthMode?: 'cached' | 'refresh'
}

export interface SettingsWindowPresenter {
  show(options?: SettingsWindowShowOptions): unknown
  focus(): void
  close(): void
  refresh(options?: SettingsWindowShowOptions, behavior?: SettingsWindowRefreshBehavior): unknown
}

export type SettingsGroupDefinition = {
  id: SettingsGroupId
  label: string
  icon: SettingsIconId
}

export type SettingsSectionDefinition = {
  id: SettingsSectionId
  label: string
  groupId: SettingsGroupId
  icon: SettingsIconId
  aliases?: string[]
  showInSidebar?: boolean
  showInNativeGroup?: boolean
}

export type ThemePreference = 'light' | 'dark' | 'system'

export type { LocalePreference }

export type TabLayoutPreference = 'top-of-window' | 'sidebar'

export type BookmarkBarVisibilityPreference = 'always' | 'newtab' | 'never'

/**
 * What plain Enter does in the composer while an agent turn is running:
 * `queue` holds the message for the next turn, `steer` (default) delivers it
 * into the running turn. ⌘Enter always does the opposite of this setting.
 */
export type ChatEnterDuringTurnPreference = 'queue' | 'steer'

export type PreferredEditor = ProjectGitOpenFileExternalApp
