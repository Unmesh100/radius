import { getSettingsImportFlow } from './import-data/runtime'
import { arrangeSettingsImports } from './import-data/presentation'
import { buildSavedDataPane } from './saved-data-settings'
import { getSavedDataLibrarySnapshot } from './saved-data-runtime'
import { buildAppIconOptions } from './app-icon-snapshot'
import { arrangeNativeSettingsPanes } from '@shared/settings/presentation'
import { syncSettingsRows, syncSettingsState } from '@main/features/sync/sync-settings'
import { join } from 'node:path'
import { release } from 'node:os'
import { getRadiusConfig } from './radius-config'
import { cloudVmController } from '@main/features/cloud-agents/cloud-vm-controller'
import { resolveAgentRuntimeVersion } from '@main/lib/agent-runtime/binary-installer'

import { app, session, type Session } from 'electron'

import {
  SETTINGS_SECTION_DEFINITIONS,
  SETTINGS_SECTION_LABELS,
  normalizeSettingsSection,
  type NativeSettingsAction,
  type NativeSettingsChatAdvancedSetupSnapshot,
  type NativeSettingsChatAgentSnapshot,
  type NativeSettingsChatPaneSnapshot,
  type NativeSettingsChatSetupLaneSnapshot,
  type NativeSettingsChatSetupStatus,
  type NativeSettingsInfoRowSnapshot,
  type NativeSettingsPaneSnapshot,
  type NativeSettingsSnapshot,
  type NativeSettingsToolbarItemSnapshot,
  type ChatEnterDuringTurnPreference,
  type SettingsIconId,
  type SettingsSectionId,
  type SettingsWindowShowOptions,
  type ThemePreference,
} from '@shared/settings/contracts'
import {
  PROJECT_GIT_OPEN_FILE_APP_OPTIONS,
  type ProjectGitOpenFileExternalApp,
} from '@shared/project-git/contracts'

import { getProfileRegistry } from '@main/features/profiles/registry/profile-registry'
import { getSpaceRegistry } from '@main/features/profiles/registry/space-store'
import { builtInSites, siteKeywords } from '@shared/navigation/site-search'
import { siteSearchStore } from '../navigation/site-search-store'
import { defaultDownloadDirectory, generalDownloadSession } from './general-download-settings'
import { buildGeneralSettingsRows } from './general-settings-snapshot'
import { buildClaudeOtherMacsRows } from './claude-other-macs-snapshot'
import { claudeOtherMacsSignIn } from './claude-other-macs-sign-in'
import { codexOtherMacsSignIn } from './codex-other-macs-sign-in'
import { listRemoteHosts } from '@main/lib/remote-macs/host'
import { getSpaceDownloadSettings } from './space-download-settings'
import { buildSpaceSettingsSnapshot, spaceSettingsTabCounts } from './space-settings-snapshot'
import { PROFILE_COLOR_PALETTE, resolveProfileColor } from '@shared/profiles/palette'
import { getPiRuntimeModelOverrides } from '@main/lib/pi/pi-auth'
import { PI_RUNTIME_PROVIDER_ID } from '@shared/chat/contracts'
import { CLAUDE_CODE_PROVIDER_ID } from '@shared/claude-code/claude-code-runtime'
import {
  DEFAULT_AGENT_HARNESS_INTELLIGENCE_LEVELS,
  intelligenceLabelForLevel,
  type AgentHarnessRuntimeCatalogsByProvider,
  type AgentHarnessRuntimeProviderRuntimeCatalog,
} from '@shared/agent-runtime/harness-model-catalog'
import { getNativeSettingsPreferences, type NativeSettingsPreferences } from './settings-preferences-store'
import { getAppearanceSnapshot } from '@main/features/appearance/appearance-controller'
import { readRadiusDeclaredChatDefaults } from './radius-settings-toml'
import {
  getNativeChatAgentConnectState,
  getNativeHarnessSetupLaneConnectState,
} from './native-chat-agent-ui-state'
import { getAgentAuthStatuses } from '@main/lib/agent-auth/agent-auth-service'
import { getWorkOSAuthSession, isWorkOSAuthConfigured } from '@main/lib/workos-auth'
import { getWorkOSAuthUserDisplayName } from '@shared/workos-auth/user'
import { buildShortcutReference } from '@shared/settings/shortcut-reference'
import { getBrowserKeybindingsSnapshot } from '@main/lib/keybindings/keybindings-store'
import {
  getBrowserShellUpdateChannelOptions,
  getBrowserShellUpdateState,
} from '@main/lib/updates/update-controller'
import {
  getPiInferenceProviderDefinition,
  PI_AZURE_OPENAI_PROVIDER_ID,
  PI_INFERENCE_PROVIDERS,
  type PiInferenceProviderDefinition,
  type PiInferenceProviderId,
} from '@shared/pi/inference-providers'
import {
  parsePiCodexIntelligenceLevel,
  PI_CODEX_DEFAULT_INTELLIGENCE_LEVEL,
} from '@shared/pi/codex-runtime-settings'
import {
  getPiProviderCredentialAuthStatus,
  type PiProviderAuthStatus,
} from '@main/lib/pi/pi-auth'
import { removeUnavailableSettingsPanes } from '@shared/settings/availability'
import type {
  BrowserShellAgentCredentialSource,
  BrowserShellAgentCredentialType,
} from '@shared/agent-auth/contracts'
import type { BrowserShellRuntimeProvider } from '@shared/chat/contracts'
import {
  parseAgentHarnessSettingsConfigSources,
  type AgentHarnessSettingsAdvancedSetup,
  type AgentHarnessSettingsSetupLane,
  type AgentHarnessSettingsConfig,
} from '@shared/agent-runtime/harness-settings-catalog.ts'
import {
  getRuntimeManagedAgentSettingsStatus,
  listAgentHarnessSettingsConfigSources,
  listRuntimeManagedAgentRuntimeCatalogs,
} from '@main/lib/agent-runtime/extensions/service.ts'

type ElectronContentBlockingPrefs = {
  enabled: boolean
  blockAds: boolean
  blockTrackers: boolean
  blockCookieBanners: boolean
}

type ElectronContentBlockingSession = Session & {
  getContentBlockingPrefs?: () => Partial<ElectronContentBlockingPrefs>
}

const NATIVE_ICON_TO_SF_SYMBOL: Record<SettingsIconId, string> = {
  key: 'key',
  creditcard: 'creditcard',
  account: 'person.crop.rectangle',
  tabs: 'square.on.square',
  privacy: 'hand.raised',
  keyboard: 'keyboard',
  search: 'magnifyingglass',
  'message-square': 'message',
  providers: 'character.cursor.ibeam',
  memory: 'signature',
  cpu: 'cpu',
  users: 'person.2',
  sliders: 'slider.horizontal.3',
  info: 'info.circle',
}

type NativePaneDefinition = {
  sectionId: SettingsSectionId
  toolbarLabel: string
  toolbarIcon: string
  kind: NativeSettingsPaneSnapshot['kind']
}

type ElectronProcess = NodeJS.Process & {
  resourcesPath: string
}

function nativePaneKindForSection(sectionId: SettingsSectionId): NativeSettingsPaneSnapshot['kind'] {
  switch (sectionId) {
    case 'account':
      return 'account'
    case 'tabs':
      return 'tabs'
    case 'shortcuts':
      return 'shortcuts'
    case 'chat':
      return 'chat'
    case 'sync':
      return 'sync'
    case 'spaces':
      return 'spaces'
    case 'profiles':
      return 'profiles'
    case 'about':
      return 'about'
    default:
      return 'rows'
  }
}

const NATIVE_PANE_DEFINITIONS: NativePaneDefinition[] = SETTINGS_SECTION_DEFINITIONS
  .filter((section) => section.showInSidebar || section.id === 'tabs' || section.id === 'account')
  .map((section) => ({
    sectionId: section.id,
    toolbarLabel: section.label,
    toolbarIcon: section.id === 'sync' ? 'arrow.triangle.2.circlepath' : NATIVE_ICON_TO_SF_SYMBOL[section.icon] ?? 'gearshape',
    kind: nativePaneKindForSection(section.id),
  }))

const NATIVE_TOOLBAR_SECTION_ORDER: readonly SettingsSectionId[] = [
  'general', 'appearance', 'command-palette', 'sync', 'shortcuts', 'chat', 'spaces', 'profiles', 'passwords', 'autofill', 'privacy',
  'extensions', 'advanced', 'about',
]

/** The native Settings toolbar, in display order. Account is not a toolbar tab. */
function buildNativeToolbarItems(accountTitle: string): NativeSettingsToolbarItemSnapshot[] {
  const nativePanesBySection = new Map(
    NATIVE_PANE_DEFINITIONS.map((pane) => [pane.sectionId, pane])
  )
  return NATIVE_TOOLBAR_SECTION_ORDER
    .map((sectionId) => nativePanesBySection.get(sectionId))
    .filter((pane): pane is NativePaneDefinition => Boolean(pane))
    .map((pane) => ({
      id: pane.sectionId,
      label: pane.sectionId === 'account' ? accountTitle : pane.toolbarLabel,
      paneId: pane.sectionId,
      icon: pane.toolbarIcon,
    }))
}

function resolveBrowserShellAssetPath(relativePath: string): string {
  const assetsRoot = app.isPackaged
    ? join((process as ElectronProcess).resourcesPath, 'assets')
    : join(app.getAppPath(), 'assets')

  return join(assetsRoot, relativePath)
}

function sectionHeader(id: string, label: string): NativeSettingsInfoRowSnapshot {
  return { id, label, kind: 'section-header' }
}

function getWorkOSAuthUserFirstName(
  user: Awaited<ReturnType<typeof getWorkOSAuthSession>>['user'],
): string {
  const firstName = user?.firstName?.trim()
  if (firstName) return firstName

  return getWorkOSAuthUserDisplayName(user).split(/\s+/)[0]?.trim() || 'Account'
}

function infoRow(
  id: string,
  label: string,
  options: {
    value?: string
    buttonLabel?: string
    buttonEnabled?: boolean
    buttonStyle?: NativeSettingsInfoRowSnapshot['buttonStyle']
    statusAccessory?: NativeSettingsInfoRowSnapshot['statusAccessory']
    reserveStatusAccessory?: boolean
    description?: string
    checkboxValue?: boolean
    toggleValue?: boolean
    menuOptions?: NativeSettingsInfoRowSnapshot['menuOptions']
    segmentOptions?: NativeSettingsInfoRowSnapshot['segmentOptions']
    showsDescription?: boolean
    actionPayload?: NativeSettingsAction
    action?: NativeSettingsInfoRowSnapshot['action']
  } = {}
): NativeSettingsInfoRowSnapshot {
  return {
    id,
    label,
    kind: options.checkboxValue !== undefined ? 'checkbox' : 'info',
    value: options.value,
    buttonLabel: options.buttonLabel,
    buttonEnabled: options.buttonEnabled,
    buttonStyle: options.buttonStyle,
    statusAccessory: options.statusAccessory,
    reserveStatusAccessory: options.reserveStatusAccessory,
    description: options.description,
    checkboxValue: options.checkboxValue,
    toggleValue: options.toggleValue,
    menuOptions: options.menuOptions,
    segmentOptions: options.segmentOptions,
    showsDescription: options.showsDescription,
    actionPayload: options.actionPayload,
    action: options.action,
  }
}

/**
 * Build the Advanced → Chat follow-up behavior row. ⌘↩ applies the opposite
 * of the selected Queue / Steer default to one message.
 */
function buildEnterDuringTurnRow(enterDuringTurn: ChatEnterDuringTurnPreference): NativeSettingsInfoRowSnapshot {
  const oppositeShortcut = process.platform === 'darwin' ? '⌘↩' : 'Ctrl+Enter'
  const description = `Queue follow-ups while ChatGPT runs or steer the current run. Press ${oppositeShortcut} to do the opposite for one message`
  const segment = (id: ChatEnterDuringTurnPreference, label: string) => ({
    id,
    label,
    selected: enterDuringTurn === id,
    actionPayload: { type: 'update-preference' as const, key: 'enterDuringTurn' as const, value: id },
  })
  return infoRow('enter-during-turn', 'Follow-up behavior', {
    description,
    showsDescription: true,
    value: enterDuringTurn === 'steer' ? 'Steer' : 'Queue',
    segmentOptions: [segment('queue', 'Queue'), segment('steer', 'Steer')],
  })
}

function getPreferredEditorLabel(preferredEditor: ProjectGitOpenFileExternalApp): string {
  return PROJECT_GIT_OPEN_FILE_APP_OPTIONS.find((option) => option.id === preferredEditor)?.label ?? 'Cursor'
}

function resolvePreferredEditorIconPath(editor: ProjectGitOpenFileExternalApp): string | undefined {
  return editor === 'system'
    ? undefined
    : resolveBrowserShellAssetPath(`settings/editor-icons/${editor}.png`)
}

function resolvePreferredEditorSvgPath(editor: ProjectGitOpenFileExternalApp): string {
  return resolveBrowserShellAssetPath(`settings/editor-icons/${editor}.svg`)
}

const PREFERRED_EDITOR_PNG_ICONS = new Set<ProjectGitOpenFileExternalApp>([
  'finder',
  'zed',
  'warp',
  'terminal',
  'iterm',
])

function buildPreferredEditorMenuOptions(preferredEditor: ProjectGitOpenFileExternalApp) {
  return PROJECT_GIT_OPEN_FILE_APP_OPTIONS.map((option) => ({
    id: option.id,
    label: option.label,
    iconPath: PREFERRED_EDITOR_PNG_ICONS.has(option.id)
      ? resolvePreferredEditorIconPath(option.id)
      : option.id === 'system'
        ? undefined
        : resolvePreferredEditorSvgPath(option.id),
    iconPlateColor: option.id === 'windsurf' ? '#111827' : undefined,
    systemSymbol: option.id === 'system' ? 'macwindow' : undefined,
    selected: option.id === preferredEditor,
    actionPayload: {
      type: 'update-preference' as const,
      key: 'preferredEditor' as const,
      value: option.id,
    },
  }))
}

function getThemePreferenceLabel(preference: ThemePreference): string {
  switch (preference) {
    case 'light':
      return 'Light'
    case 'dark':
      return 'Dark'
    case 'system':
    default:
      return 'System'
  }
}

function buildThemePreferenceMenuOptions(selectedPreference: ThemePreference) {
  const options: Array<{ id: ThemePreference; label: string; systemSymbol: string }> = [
    { id: 'system', label: 'System', systemSymbol: 'circle.lefthalf.filled' },
    { id: 'light', label: 'Light', systemSymbol: 'sun.max' },
    { id: 'dark', label: 'Dark', systemSymbol: 'moon' },
  ]
  return options.map((option) => ({
    id: option.id,
    label: option.label,
    systemSymbol: option.systemSymbol,
    selected: option.id === selectedPreference,
    actionPayload: {
      type: 'update-preference' as const,
      key: 'themePreference' as const,
      value: option.id,
    },
  }))
}

type DefaultChatModelMenu = {
  value: string
  menuOptions: NonNullable<NativeSettingsInfoRowSnapshot['menuOptions']>
}

function selectableRuntimeCatalogs(
  runtimeCatalogs: AgentHarnessRuntimeCatalogsByProvider,
): AgentHarnessRuntimeProviderRuntimeCatalog[] {
  return Object.values(runtimeCatalogs).filter(
    (catalog): catalog is AgentHarnessRuntimeProviderRuntimeCatalog =>
      catalog != null && catalog.provider !== PI_RUNTIME_PROVIDER_ID && catalog.models.length > 0,
  )
}

function effectiveDefaultChatModelId(
  runtimeCatalogs: AgentHarnessRuntimeCatalogsByProvider,
  declaredModelId: string | undefined,
): string | undefined {
  const catalogs = selectableRuntimeCatalogs(runtimeCatalogs)
  const declaredIsValid = Boolean(
    declaredModelId
    && catalogs.some((catalog) => catalog.models.some((model) => model.id === declaredModelId && !model.disabled)),
  )
  if (declaredIsValid) return declaredModelId
  return runtimeCatalogs[CLAUDE_CODE_PROVIDER_ID]?.defaultModel ?? catalogs[0]?.defaultModel
}

/**
 * Build the Advanced → Chat "Default effort" dropdown: the reasoning-effort
 * level new agent chats start with, persisted as `[chat] effort` in
 * ~/.radius/settings.toml via the `set-default-chat-effort` action. Options come
 * from the effective default chat model's supported levels (the hand-declared
 * default when it still exists in a catalog, otherwise the bundled default
 * provider's catalog default), and the selected value mirrors the renderer's
 * `clampRuntimeIntelligenceLevelForRuntimeModel`, so the row reflects the
 * effort a new chat will actually use. Absent when that model doesn't think.
 */
function buildDefaultChatEffortMenu(
  runtimeCatalogs: AgentHarnessRuntimeCatalogsByProvider,
  declaredModelId: string | undefined,
  declaredEffort: string | undefined,
): DefaultChatModelMenu | undefined {
  const effectiveModelId = effectiveDefaultChatModelId(runtimeCatalogs, declaredModelId)
  const model = selectableRuntimeCatalogs(runtimeCatalogs)
    .flatMap((catalog) => catalog.models)
    .find((option) => option.id === effectiveModelId)
  if (!model || model.thinking === false) return undefined
  const levels = model.supportedThinkingLevels?.length
    ? model.supportedThinkingLevels
    : model.thinking === true
      ? DEFAULT_AGENT_HARNESS_INTELLIGENCE_LEVELS
      : undefined
  if (!levels) return undefined

  const parsed = parsePiCodexIntelligenceLevel(declaredEffort ?? PI_CODEX_DEFAULT_INTELLIGENCE_LEVEL)
  const requested = parsed === 'minimal' && levels.includes('off') ? 'off' : parsed
  const effectiveLevel = levels.includes(requested) ? requested : PI_CODEX_DEFAULT_INTELLIGENCE_LEVEL
  return {
    value: intelligenceLabelForLevel(effectiveLevel),
    menuOptions: levels.map((level) => ({
      id: level,
      label: intelligenceLabelForLevel(level),
      selected: level === effectiveLevel,
      actionPayload: { type: 'set-default-chat-effort' as const, effort: level },
    })),
  }
}

type ProviderAuthSnapshot = {
  connected: boolean
  credentialSource: BrowserShellAgentCredentialSource
  credentialType: BrowserShellAgentCredentialType
  description?: string
  providerLabel?: string
  authLabel?: string
  canClear?: boolean
}
type ProviderConfigTarget = NonNullable<AgentHarnessSettingsSetupLane['configTarget']>

type NativeSettingsBuiltinChatAgentSnapshot = NativeSettingsChatAgentSnapshot & {
  id: NativeSettingsChatAgentSnapshot['id']
  preferenceValue: NativeSettingsChatAgentSnapshot['id']
}

const DISCONNECTED_PROVIDER_AUTH: ProviderAuthSnapshot = {
  connected: false,
  credentialSource: 'none',
  credentialType: 'none',
}
const SETTINGS_PROVIDER_BUTTON_DEBUG_ENV = 'RADIUS_DEBUG_SETTINGS_PROVIDER_BUTTONS'

function settingsProviderButtonDebugEnabled(): boolean {
  const value = process.env[SETTINGS_PROVIDER_BUTTON_DEBUG_ENV]
  return /^(1|true|yes)$/i.test(value ?? '')
}

function debugLogNativeProviderButtons(rows: NativeSettingsBuiltinChatAgentSnapshot[]): void {
  if (!settingsProviderButtonDebugEnabled()) return

  console.info('[settings:provider-buttons] snapshot', rows.map((row) => {
    const actionPayload = row.actionPayload as Record<string, unknown> | undefined
    return {
      id: row.id,
      label: row.label,
      status: row.setupStatus ?? row.connectionStatus,
      activeSetupLaneId: row.activeSetupLaneId,
      credentialSource: row.credentialSource,
      credentialType: row.credentialType,
      buttonLabel: row.buttonLabel,
      buttonStyle: row.buttonStyle,
      buttonEnabled: row.buttonEnabled,
      menuActionLabel: row.menuActionLabel,
      actionType: typeof actionPayload?.type === 'string' ? actionPayload.type : undefined,
      actionTarget: typeof actionPayload?.target === 'string' ? actionPayload.target : undefined,
      actionAgent: typeof actionPayload?.agent === 'string' ? actionPayload.agent : undefined,
    }
  }))
}

function authForCredentialType(
  auth: ProviderAuthSnapshot,
  credentialType: BrowserShellAgentCredentialType,
): ProviderAuthSnapshot {
  if (!auth.connected || auth.credentialType !== credentialType) {
    return DISCONNECTED_PROVIDER_AUTH
  }

  return {
    ...auth,
  }
}

function providerAuthSnapshotFromPiStatus(status: PiProviderAuthStatus): ProviderAuthSnapshot {
  return {
    connected: status.connected,
    credentialSource: status.source,
    credentialType: status.credentialType,
  }
}

async function getProviderCredentialAuthSnapshot(
  providerId: PiInferenceProviderId,
  credentialType: Extract<BrowserShellAgentCredentialType, 'api-key' | 'oauth'>,
): Promise<ProviderAuthSnapshot> {
  try {
    return providerAuthSnapshotFromPiStatus(await getPiProviderCredentialAuthStatus(providerId, credentialType))
  } catch {
    return DISCONNECTED_PROVIDER_AUTH
  }
}

type HarnessLaneCredentialSetupSnapshots = Record<string, ProviderAuthSnapshot>
type HarnessExtensionAuthSnapshots = Record<string, ProviderAuthSnapshot>
type HarnessAuthSnapshotMode = 'cached' | 'refresh'

let cachedHarnessExtensionAuthSnapshots: HarnessExtensionAuthSnapshots = {}

function credentialTypeForSetupLane(
  lane: AgentHarnessSettingsSetupLane,
  provider?: PiInferenceProviderDefinition,
): BrowserShellAgentCredentialType {
  if (lane.credentialType) return lane.credentialType
  if (provider?.authKind === 'oauth') return 'oauth'
  if (provider?.authKind === 'api-key') return 'api-key'
  if (provider?.authKind === 'ambient') return 'ambient'
  return 'none'
}

function credentialAuthKey(
  providerId: PiInferenceProviderId,
  credentialType: BrowserShellAgentCredentialType,
): string {
  return `${providerId}:${credentialType}`
}

async function getHarnessSetupLaneCredentialSnapshots(
  configs: readonly AgentHarnessSettingsConfig[],
): Promise<HarnessLaneCredentialSetupSnapshots> {
  const entries = new Map<string, {
    providerId: PiInferenceProviderId
    credentialType: Extract<BrowserShellAgentCredentialType, 'api-key' | 'oauth'>
  }>()
  for (const config of configs) {
    for (const lane of config.setupLanes) {
      if (!lane.piProvider) continue
      const provider = getPiInferenceProviderDefinition(lane.piProvider)
      const credentialType = credentialTypeForSetupLane(lane, provider)
      if (credentialType !== 'api-key' && credentialType !== 'oauth') continue
      entries.set(credentialAuthKey(lane.piProvider, credentialType), {
        providerId: lane.piProvider,
        credentialType,
      })
    }
  }

  const snapshots: HarnessLaneCredentialSetupSnapshots = {}
  await Promise.all([...entries.entries()].map(async ([key, entry]) => {
    snapshots[key] = await getProviderCredentialAuthSnapshot(entry.providerId, entry.credentialType)
  }))
  return snapshots
}

function harnessExtensionAuthKey(
  provider: BrowserShellRuntimeProvider,
  laneId: string,
): string {
  return `${provider}:${laneId}`
}

function isHarnessSettingsFormLane(
  config: AgentHarnessSettingsConfig,
  lane: AgentHarnessSettingsSetupLane,
): config is AgentHarnessSettingsConfig & { runtimeProvider: BrowserShellRuntimeProvider } {
  return Boolean(config.runtimeProvider && lane.fields?.length && !lane.piProvider)
}

function isHarnessExtensionSettingsLane(
  config: AgentHarnessSettingsConfig,
  lane: AgentHarnessSettingsSetupLane,
): config is AgentHarnessSettingsConfig & { runtimeProvider: BrowserShellRuntimeProvider } {
  return Boolean(
    config.runtimeProvider &&
    !lane.piProvider &&
    (
      lane.fields?.length ||
      lane.primaryActionId ||
      lane.secondaryActionId ||
      lane.clearActionId ||
      (lane.credentialType && lane.credentialType !== 'none')
    ),
  )
}

async function getHarnessExtensionAuthSnapshots(
  configs: readonly AgentHarnessSettingsConfig[],
  mode: HarnessAuthSnapshotMode = 'refresh',
): Promise<HarnessExtensionAuthSnapshots> {
  if (mode === 'cached') return { ...cachedHarnessExtensionAuthSnapshots }
  const entries = configs.flatMap((config) =>
    config.setupLanes.flatMap((lane) =>
      isHarnessExtensionSettingsLane(config, lane)
        ? [{ provider: config.runtimeProvider, lane }]
        : []
    )
  )

  const snapshots: HarnessExtensionAuthSnapshots = {}
  await Promise.all(entries.map(async ({ provider, lane }) => {
    const key = harnessExtensionAuthKey(provider, lane.id)
    try {
      const status = await getRuntimeManagedAgentSettingsStatus(provider, { setupLaneId: lane.id })
      snapshots[key] = status
        ? {
          connected: status.connected,
          credentialSource: status.credentialSource,
          credentialType: status.credentialType,
          ...(status.description ? { description: status.description } : {}),
          ...(status.providerLabel ? { providerLabel: status.providerLabel } : {}),
          ...(status.authLabel ? { authLabel: status.authLabel } : {}),
          ...(status.canClear !== undefined ? { canClear: status.canClear } : {}),
        }
        : {
          ...DISCONNECTED_PROVIDER_AUTH,
          credentialType: lane.credentialType ?? 'none',
          ...(lane.description ? { description: lane.description } : {}),
        }
    } catch (error) {
      snapshots[key] = {
        ...DISCONNECTED_PROVIDER_AUTH,
        credentialType: lane.credentialType ?? 'none',
        description: error instanceof Error ? error.message : String(error),
      }
    }
  }))
  cachedHarnessExtensionAuthSnapshots = snapshots
  return snapshots
}

function authForHarnessSetupLane(
  config: AgentHarnessSettingsConfig,
  lane: AgentHarnessSettingsSetupLane,
  providerAuth: Record<PiInferenceProviderId, ProviderAuthSnapshot>,
  credentialAuth: HarnessLaneCredentialSetupSnapshots,
  harnessAuth: HarnessExtensionAuthSnapshots,
): ProviderAuthSnapshot {
  if (isHarnessExtensionSettingsLane(config, lane)) {
    return harnessAuth[harnessExtensionAuthKey(config.runtimeProvider, lane.id)]
      ?? {
        ...DISCONNECTED_PROVIDER_AUTH,
        credentialType: lane.credentialType ?? 'none',
        ...(lane.description ? { description: lane.description } : {}),
      }
  }
  if (!lane.piProvider) return DISCONNECTED_PROVIDER_AUTH
  const provider = getPiInferenceProviderDefinition(lane.piProvider)
  const credentialType = credentialTypeForSetupLane(lane, provider)
  if (credentialType === 'api-key' || credentialType === 'oauth') {
    return credentialAuth[credentialAuthKey(lane.piProvider, credentialType)]
      ?? authForCredentialType(providerAuth[lane.piProvider] ?? DISCONNECTED_PROVIDER_AUTH, credentialType)
  }
  return providerAuth[lane.piProvider] ?? DISCONNECTED_PROVIDER_AUTH
}

function configLabelForTarget(target: AgentHarnessSettingsSetupLane['configTarget']): string {
  if (target === 'models-file') return 'Open models.json'
  if (target === 'agent-directory') return 'Open Harnesses'
  return 'Open Auth File'
}

function configActionForTarget(
  target: NonNullable<AgentHarnessSettingsSetupLane['configTarget']>,
  agent?: PiInferenceProviderId,
): NativeSettingsAction {
  return {
    type: 'open-provider-config',
    target,
    ...(agent ? { agent } : {}),
  }
}

function configTargetForSetupLane(
  lane: AgentHarnessSettingsSetupLane,
  provider: PiInferenceProviderDefinition & { id: PiInferenceProviderId },
  auth: ProviderAuthSnapshot,
): ProviderConfigTarget {
  if (lane.configTarget) {
    return lane.configTarget
  }
  if (auth.credentialSource === 'models-json') return 'models-file'
  return provider.id === PI_AZURE_OPENAI_PROVIDER_ID ? 'models-file' : 'auth-file'
}

function setupLanePrimaryAction(
  config: AgentHarnessSettingsConfig,
  lane: AgentHarnessSettingsSetupLane,
  auth: ProviderAuthSnapshot,
): NativeSettingsAction {
  if (isHarnessSettingsFormLane(config, lane)) {
    return { type: 'noop', reason: `${config.label} auth is edited inline.` }
  }
  if (!lane.piProvider) {
    if (config.runtimeProvider && lane.primaryActionId) {
      return {
        type: 'execute-harness-settings-action',
        provider: config.runtimeProvider,
        harnessId: config.id,
        setupLaneId: lane.id,
        actionId: lane.primaryActionId,
      }
    }
    return {
      type: 'open-provider-config',
      target: lane.configTarget ?? 'agent-directory',
    }
  }
  const provider = getPiInferenceProviderDefinition(lane.piProvider) as PiInferenceProviderDefinition & {
    id: PiInferenceProviderId
  }
  const credentialType = credentialTypeForSetupLane(lane, provider)

  if (credentialType === 'oauth') {
    if (!auth.connected) return { type: 'connect-agent', agent: provider.id }
    if (auth.credentialSource === 'auth-file') return { type: 'disconnect-agent', agent: provider.id }
  }

  if (provider.authKind === 'ambient' && !lane.configTarget) {
    if (provider.id === 'google-vertex') {
      return { type: 'open-provider-config', target: 'auth-file', agent: provider.id }
    }
    return { type: 'open-provider-setup', agent: provider.id }
  }

  return {
    type: 'open-provider-config',
    target: configTargetForSetupLane(lane, provider, auth),
    agent: provider.id,
  }
}

function setupLanePrimaryButton(
  config: AgentHarnessSettingsConfig,
  lane: AgentHarnessSettingsSetupLane,
  auth: ProviderAuthSnapshot,
  connectState: ReturnType<typeof getNativeChatAgentConnectState>,
): Pick<
  NativeSettingsChatSetupLaneSnapshot,
  'buttonLabel' | 'buttonAccessoryLabel' | 'buttonStyle' | 'buttonEnabled' | 'menuActionLabel' | 'buttonAccessoryActionPayload'
> {
  if (isHarnessSettingsFormLane(config, lane)) {
    return {
      buttonLabel: auth.connected ? 'Configured' : 'Configure',
      buttonStyle: 'secondary',
      buttonEnabled: false,
      menuActionLabel: auth.connected ? 'Configured' : 'Configure',
    }
  }
  if (!lane.piProvider && config.runtimeProvider) {
    const actionLabel = lane.primaryActionId
      ? lane.primaryActionLabel ?? 'Configure'
      : configLabelForTarget(lane.configTarget ?? 'agent-directory')
    if (lane.primaryActionId && connectState === 'running') {
      return {
        buttonLabel: 'Opening...',
        buttonStyle: 'primary',
        buttonEnabled: false,
        menuActionLabel: 'Opening...',
      }
    }
    if (lane.primaryActionId && connectState === 'success') {
      return {
        buttonLabel: 'Connected',
        buttonStyle: 'secondary',
        buttonEnabled: false,
        menuActionLabel: 'Connected',
      }
    }
    return {
      buttonLabel: actionLabel,
      buttonStyle: 'secondary',
      buttonEnabled: true,
      menuActionLabel: actionLabel,
    }
  }

  const provider = lane.piProvider
    ? getPiInferenceProviderDefinition(lane.piProvider) as PiInferenceProviderDefinition & { id: PiInferenceProviderId }
    : null
  const credentialType = credentialTypeForSetupLane(lane, provider ?? undefined)

  if (provider && credentialType === 'oauth' && connectState === 'running') {
    return {
      buttonLabel: 'Opening...',
      buttonAccessoryLabel: 'Cancel',
      buttonStyle: 'primary',
      buttonEnabled: false,
      menuActionLabel: 'Opening...',
      buttonAccessoryActionPayload: { type: 'cancel-agent', agent: provider.id },
    }
  }
  if (provider && credentialType === 'oauth' && connectState === 'success' && !auth.connected) {
    return {
      buttonLabel: 'Connected',
      buttonStyle: 'secondary',
      buttonEnabled: false,
      menuActionLabel: 'Connected',
    }
  }

  if (provider && credentialType === 'oauth') {
    if (auth.connected || connectState === 'success') {
      if (auth.credentialSource !== 'auth-file') {
        const configLabel = configLabelForTarget(configTargetForSetupLane(lane, provider, auth))
        return {
          buttonLabel: configLabel,
          buttonStyle: 'secondary',
          buttonEnabled: true,
          menuActionLabel: configLabel,
        }
      }
      return {
        buttonLabel: 'Disconnect',
        buttonStyle: 'secondary',
        buttonEnabled: true,
        menuActionLabel: 'Disconnect',
      }
    }
    return {
      buttonLabel: 'Connect',
      buttonStyle: 'primary',
      buttonEnabled: true,
      menuActionLabel: 'Connect',
    }
  }

  if (provider?.authKind === 'ambient' && !lane.configTarget) {
    if (provider.id === 'google-vertex') {
      const configLabel = auth.connected && auth.credentialSource === 'auth-file'
        ? 'Open Auth File'
        : 'Configure API key'
      return {
        buttonLabel: configLabel,
        buttonStyle: 'secondary',
        buttonEnabled: true,
        menuActionLabel: configLabel,
      }
    }
    const setupLabel = provider.id === 'amazon-bedrock'
      ? 'Setup AWS'
      : 'Open Setup'
    return {
      buttonLabel: setupLabel,
      buttonStyle: 'secondary',
      buttonEnabled: true,
      menuActionLabel: setupLabel,
    }
  }

  const configTarget = provider
    ? configTargetForSetupLane(lane, provider, auth)
    : 'agent-directory'
  const configLabel = configLabelForTarget(configTarget)
  return {
    buttonLabel: auth.connected ? configLabel : 'Configure',
    buttonStyle: 'secondary',
    buttonEnabled: true,
    menuActionLabel: auth.connected ? configLabel : 'Configure',
  }
}

function setupLaneApiKeyEditor(
  config: AgentHarnessSettingsConfig,
  lane: AgentHarnessSettingsSetupLane,
  provider: (PiInferenceProviderDefinition & { id: PiInferenceProviderId }) | null,
  credentialType: BrowserShellAgentCredentialType,
  auth: ProviderAuthSnapshot,
): Pick<
  NativeSettingsChatSetupLaneSnapshot,
  'formFields' | 'formSubmitActionPayload' | 'apiKeyEditable' | 'apiKeyPlaceholder' | 'apiKeySaveButtonLabel' | 'apiKeySaveActionPayload'
> {
  if (isHarnessSettingsFormLane(config, lane) && credentialType === 'api-key') {
    const apiKeyField = lane.fields?.find((field) => field.id === 'apiKey')
      ?? lane.fields?.find((field) => field.type === 'secret')
    return {
      formFields: lane.fields?.map((field) => ({
        id: field.id,
        type: field.type,
        ...(field.label ? { label: field.label } : {}),
        ...(field.placeholder ? { placeholder: field.placeholder } : {}),
        ...(field.saveButtonLabel ? { saveButtonLabel: field.saveButtonLabel } : {}),
      })),
      formSubmitActionPayload: {
        type: 'submit-harness-settings',
        provider: config.runtimeProvider,
        harnessId: config.id,
        setupLaneId: lane.id,
      },
      apiKeyEditable: true,
      apiKeyPlaceholder: apiKeyField?.placeholder ?? `${config.label} API key`,
      apiKeySaveButtonLabel: apiKeyField?.saveButtonLabel ?? 'Save',
      apiKeySaveActionPayload: {
        type: 'submit-harness-settings',
        provider: config.runtimeProvider,
        harnessId: config.id,
        setupLaneId: lane.id,
      },
    }
  }
  if (!provider || credentialType !== 'api-key') return {}
  if (configTargetForSetupLane(lane, provider, auth) !== 'auth-file') return {}
  return {
    apiKeyEditable: true,
    apiKeyPlaceholder: provider.label,
    apiKeySaveButtonLabel: 'Save',
    apiKeySaveActionPayload: { type: 'save-agent-api-key', agent: provider.id },
  }
}

function authLabelForSetupLane(auth: ProviderAuthSnapshot): string {
  if (auth.authLabel) return auth.authLabel
  if (auth.credentialType === 'api-key') return 'API key'
  if (auth.credentialType === 'oauth') return 'OAuth'
  if (auth.credentialType === 'ambient') return 'Needs login'
  return 'Not configured'
}

function setupLaneDetailRows(
  config: AgentHarnessSettingsConfig,
  lane: AgentHarnessSettingsSetupLane,
  auth: ProviderAuthSnapshot,
): NativeSettingsChatSetupLaneSnapshot['detailRows'] {
  if (!isHarnessExtensionSettingsLane(config, lane)) return undefined
  return [
    { label: 'Provider', value: auth.providerLabel ?? 'Not configured' },
    { label: 'Auth', value: authLabelForSetupLane(auth) },
  ]
}

function setupLaneDisconnectAction(
  config: AgentHarnessSettingsConfig,
  lane: AgentHarnessSettingsSetupLane,
  auth: ProviderAuthSnapshot,
): NativeSettingsAction | undefined {
  if (isHarnessExtensionSettingsLane(config, lane) && auth.connected && auth.canClear) {
    return {
      type: 'clear-harness-settings',
      provider: config.runtimeProvider,
      harnessId: config.id,
      setupLaneId: lane.id,
    }
  }
  if (!lane.piProvider) return undefined
  const provider = getPiInferenceProviderDefinition(lane.piProvider)
  const credentialType = credentialTypeForSetupLane(lane, provider)
  if (
    (credentialType !== 'oauth' && credentialType !== 'api-key')
    || !auth.connected
    || auth.credentialSource !== 'auth-file'
  ) return undefined
  return { type: 'disconnect-agent', agent: lane.piProvider }
}

function setupLaneStatus(
  auth: ProviderAuthSnapshot,
  connectState: ReturnType<typeof getNativeChatAgentConnectState>,
): NativeSettingsChatSetupStatus {
  if (auth.connected || connectState === 'success') return 'configured'
  if (connectState === 'running') return 'configuring'
  return 'missing'
}

function setupConnectionStatus(
  setupStatus: NativeSettingsChatSetupStatus,
): NonNullable<NativeSettingsChatSetupLaneSnapshot['connectionStatus']> {
  if (setupStatus === 'configured') return 'connected'
  if (setupStatus === 'configuring') return 'connecting'
  return 'disconnected'
}

function buildNativeSetupLaneSnapshot(
  config: AgentHarnessSettingsConfig,
  lane: AgentHarnessSettingsSetupLane,
  providerAuth: Record<PiInferenceProviderId, ProviderAuthSnapshot>,
  credentialAuth: HarnessLaneCredentialSetupSnapshots,
  harnessAuth: HarnessExtensionAuthSnapshots,
): NativeSettingsChatSetupLaneSnapshot {
  const provider = lane.piProvider
    ? getPiInferenceProviderDefinition(lane.piProvider) as PiInferenceProviderDefinition & { id: PiInferenceProviderId }
    : null
  const auth = authForHarnessSetupLane(config, lane, providerAuth, credentialAuth, harnessAuth)
  const connectState = lane.piProvider
    ? getNativeChatAgentConnectState(lane.piProvider)
    : getNativeHarnessSetupLaneConnectState(config.id, lane.id)
  const credentialType = isHarnessExtensionSettingsLane(config, lane)
    ? lane.credentialType ?? auth.credentialType
    : credentialTypeForSetupLane(lane, provider ?? undefined)
  const apiKeyEditor = setupLaneApiKeyEditor(config, lane, provider, credentialType, auth)
  const primaryButton = setupLanePrimaryButton(config, lane, auth, connectState)
  const detailRows = setupLaneDetailRows(config, lane, auth)
  const status = setupLaneStatus(auth, connectState)
  return {
    id: lane.id,
    label: lane.label,
    logo: lane.logo ?? provider?.logo,
    description: auth.description ?? lane.description ?? provider?.description,
    ...(detailRows ? { detailRows } : {}),
    credentialSource: auth.credentialSource,
    credentialType,
    setupStatus: status,
    connectionStatus: setupConnectionStatus(status),
    actionPayload: setupLanePrimaryAction(config, lane, auth),
    disconnectActionPayload: setupLaneDisconnectAction(config, lane, auth),
    ...apiKeyEditor,
    ...(apiKeyEditor.apiKeyEditable ? {} : primaryButton),
  }
}

function buildNativeAdvancedSetupSnapshot(
  config: AgentHarnessSettingsConfig,
  setup: AgentHarnessSettingsAdvancedSetup | undefined,
  activeSetupLaneId?: string,
): NativeSettingsChatAdvancedSetupSnapshot | undefined {
  if (!setup) return undefined
  const actionPayload: NativeSettingsAction = setup.actionId && config.runtimeProvider
    ? {
      type: 'execute-harness-settings-action',
      provider: config.runtimeProvider,
      harnessId: config.id,
      actionId: setup.actionId,
      ...(activeSetupLaneId ? { setupLaneId: activeSetupLaneId } : {}),
    }
    : configActionForTarget(setup.configTarget ?? 'agent-directory', setup.piProvider)
  return {
    label: setup.label,
    ...(setup.description ? { description: setup.description } : {}),
    ...(setup.docsUrl ? { docsUrl: setup.docsUrl } : {}),
    buttonLabel: setup.actionLabel ?? `Open ${setup.file}`,
    actionPayload,
  }
}

function defaultSetupLaneForHarness(
  config: AgentHarnessSettingsConfig,
  laneSnapshots: readonly NativeSettingsChatSetupLaneSnapshot[],
): NativeSettingsChatSetupLaneSnapshot | undefined {
  return laneSnapshots.find((lane) => lane.id === config.defaultSetupLane)
    ?? laneSnapshots.find((lane) => config.setupLanes.find((setupLane) => setupLane.id === lane.id)?.default)
    ?? laneSnapshots[0]
}

function activeSetupLaneForHarness(
  config: AgentHarnessSettingsConfig,
  laneSnapshots: readonly NativeSettingsChatSetupLaneSnapshot[],
  preferences: Pick<NativeSettingsPreferences, 'agentHarnessActiveSetupLanes'>,
): NativeSettingsChatSetupLaneSnapshot | undefined {
  const preferredLaneId = preferences.agentHarnessActiveSetupLanes[config.id]
  const preferredLane = preferredLaneId
    ? laneSnapshots.find((lane) => lane.id === preferredLaneId)
    : undefined
  if (preferredLane) return preferredLane

  const configuredLanes = laneSnapshots.filter((lane) => lane.setupStatus === 'configured')
  if (configuredLanes.length === 1) return configuredLanes[0]

  return defaultSetupLaneForHarness(config, laneSnapshots)
}

function harnessSetupStatus(
  laneSnapshots: readonly NativeSettingsChatSetupLaneSnapshot[],
): NativeSettingsChatSetupStatus {
  if (laneSnapshots.some((lane) => lane.setupStatus === 'configured')) return 'configured'
  if (laneSnapshots.some((lane) => lane.setupStatus === 'configuring')) return 'configuring'
  return 'missing'
}

function buildNativeChatPane(options: {
  harnessSettingsConfigs: readonly AgentHarnessSettingsConfig[]
  providerAuth: Record<PiInferenceProviderId, ProviderAuthSnapshot>
  credentialAuth: HarnessLaneCredentialSetupSnapshots
  harnessAuth: HarnessExtensionAuthSnapshots
  preferences: Pick<NativeSettingsPreferences, 'agentHarnessActiveSetupLanes'>
}): NativeSettingsChatPaneSnapshot {
  const harnessRows = options.harnessSettingsConfigs.map((config): NativeSettingsBuiltinChatAgentSnapshot => {
    const laneSnapshots = config.setupLanes.map((lane) => (
      buildNativeSetupLaneSnapshot(config, lane, options.providerAuth, options.credentialAuth, options.harnessAuth)
    ))
    const activeLane = activeSetupLaneForHarness(config, laneSnapshots, options.preferences)
    const setupLanes = laneSnapshots.map((lane) => ({
      ...lane,
      active: lane.id === activeLane?.id,
    }))
    const status = activeLane?.setupStatus ?? harnessSetupStatus(setupLanes)
    const advancedSetup = buildNativeAdvancedSetupSnapshot(
      config,
      config.advancedSetup,
      activeLane?.id,
    )
    let runtimeVersion: string | undefined
    if (config.id === 'codex' || config.id === 'claude-code') {
      try {
        runtimeVersion = resolveAgentRuntimeVersion({ agentId: config.id })
      } catch {
        // A missing development manifest must not prevent opening settings.
      }
    }
    return {
      id: config.id,
      label: config.label,
      logo: config.logo,
      description: config.description ?? config.runtimeLabel,
      ...(config.overview ? { overview: config.overview } : {}),
      runtimeLabel: config.runtimeLabel,
      ...(runtimeVersion ? { runtimeVersion } : {}),
      ...(config.runtimeProvider ? { runtimeProvider: config.runtimeProvider } : {}),
      models: [...config.models],
      settingsItems: [...config.settings],
      capabilities: [...config.capabilities],
      setupLanes,
      ...(activeLane ? { activeSetupLaneId: activeLane.id } : {}),
      ...(advancedSetup ? { advancedSetup } : {}),
      credentialSource: activeLane?.credentialSource ?? 'none',
      credentialType: activeLane?.credentialType ?? 'none',
      setupStatus: status,
      connectionStatus: setupConnectionStatus(status),
      preferenceValue: config.id,
      menuActionLabel: activeLane?.menuActionLabel,
      buttonLabel: activeLane?.buttonLabel,
      buttonAccessoryLabel: activeLane?.buttonAccessoryLabel,
      buttonStyle: activeLane?.buttonStyle,
      buttonEnabled: activeLane?.buttonEnabled,
      actionPayload: activeLane?.actionPayload ?? { type: 'noop', reason: `No setup lane for ${config.id}` },
      buttonAccessoryActionPayload: activeLane?.buttonAccessoryActionPayload,
      disconnectActionPayload: activeLane?.disconnectActionPayload,
    }
  })

  const selectedHarness = harnessRows[0]

  debugLogNativeProviderButtons(harnessRows)

  return {
    defaultHeaderLabel: 'Agent Harness',
    connectHeaderLabel: 'Agent Harnesses',
    placeholder: selectedHarness?.label ?? 'Select harness',
    popupEnabled: harnessRows.length > 1,
    defaultAgentOptions: harnessRows.map((agent, index) => ({
      id: agent.id,
      label: agent.label,
      logo: agent.logo,
      // Presentational only; the default for new chats is set from the model picker.
      selected: index === 0,
      actionPayload: { type: 'noop', reason: 'Harness selection is controlled by the chat runtime.' },
    })),
    agentRows: harnessRows,
  }
}

function buildNativeProfilesPane(selectedProfileId?: string): {
  items: Array<{
    id: string
    name: string
    isDefault?: boolean
    isSelected?: boolean
    spaceNames?: string[]
    colorHex?: string
    colorId?: string
  }>
  colorOptions: Array<{ id: string; hex: string; label: string }>
} {
  const registry = getProfileRegistry()
  const profiles = registry.listProfiles()
  const defaultProfileId = registry.getDefaultProfileId()
  const resolvedSelectedProfileId = profiles.some((profile) => profile.id === selectedProfileId)
    ? selectedProfileId
    : defaultProfileId ?? profiles[0]?.id

  return {
    items: profiles.map((profile) => {
      const color = resolveProfileColor(profile)
      return {
        id: profile.id,
        name: profile.name,
        isDefault: profile.id === defaultProfileId,
        isSelected: profile.id === resolvedSelectedProfileId,
        spaceNames: getSpaceRegistry().list().filter(space => space.profileId === profile.id).map(space => space.name),
        colorHex: color.hex,
        colorId: color.id,
      }
    }),
    colorOptions: PROFILE_COLOR_PALETTE.map((option) => ({
      id: option.id,
      hex: option.hex,
      label: option.label,
    })),
  }
}

function getContentBlockingPrefsForSettings(
  options?: SettingsWindowShowOptions,
): ElectronContentBlockingPrefs {
  const registry = getProfileRegistry()
  const profileId = options?.profileId ?? registry.getDefaultProfileId()
  const profile = profileId ? registry.getProfile(profileId) : null
  const browserSession = (
    profile ? session.fromPartition(profile.partition) : session.defaultSession
  ) as ElectronContentBlockingSession
  const prefs = browserSession.getContentBlockingPrefs?.()
  return {
    enabled: prefs?.enabled ?? false,
    blockAds: prefs?.blockAds ?? true,
    blockTrackers: prefs?.blockTrackers ?? true,
    blockCookieBanners: prefs?.blockCookieBanners ?? true,
  }
}

/** The Bring In pane as native Settings shows it, for a snapshot or an action reply. */
export function buildSettingsImportPane(): NativeSettingsPaneSnapshot {
  const pane = getSettingsImportFlow().snapshot()
  for (const row of pane.rows ?? []) if (row.id === 'safari-export-guide') row.imagePath = resolveBrowserShellAssetPath('settings/browser-import/safari-export-menu.png')
  return pane
}

export async function buildNativeSettingsSnapshot(
  options?: SettingsWindowShowOptions,
  buildOptions: { harnessAuthMode?: HarnessAuthSnapshotMode } = {},
): Promise<NativeSettingsSnapshot> {
  let selectedPaneId = normalizeSettingsSection(options?.section)
  const appVersion = typeof app?.getVersion === 'function' ? app.getVersion() : '0.0.0'
  const preferences = getNativeSettingsPreferences()
  const appearanceSnapshot = getAppearanceSnapshot()
  const declaredChatDefaults = readRadiusDeclaredChatDefaults()
  const runtimeCatalogs = listRuntimeManagedAgentRuntimeCatalogs({
    preferences: { ...preferences, piRuntimeModelOverrides: getPiRuntimeModelOverrides() },
  })
  const defaultChatEffortMenu = buildDefaultChatEffortMenu(
    runtimeCatalogs,
    declaredChatDefaults?.model,
    declaredChatDefaults?.intelligenceLevel,
  )
  const updateState = getBrowserShellUpdateState()
  const contentBlockingPrefs = getContentBlockingPrefsForSettings(options)

  // Harness auth is collected separately per setup lane below. Avoid running
  // every harness's default auth probe here as well, which used to launch the
  // Claude CLI and Codex app-server redundantly before Settings could appear.
  const agentAuthStatuses = await getAgentAuthStatuses({ includeRuntimeManagedExtensions: false })
  const workOSAuthSession = await getWorkOSAuthSession()
  const accountTitle = workOSAuthSession.authenticated && workOSAuthSession.user
    ? getWorkOSAuthUserFirstName(workOSAuthSession.user)
    : 'Account'
  const providerAuth = Object.fromEntries(
    PI_INFERENCE_PROVIDERS.map((provider) => [provider.id, {
      connected: agentAuthStatuses[provider.id]?.connected ?? false,
      credentialSource: agentAuthStatuses[provider.id]?.credentialSource ?? 'none',
      credentialType: agentAuthStatuses[provider.id]?.credentialType ?? 'none',
    }]),
  ) as Record<PiInferenceProviderId, ProviderAuthSnapshot>
  const agentHarnessSettingsConfigs = parseAgentHarnessSettingsConfigSources(
    listAgentHarnessSettingsConfigSources(),
  )
  const harnessCredentialAuth = await getHarnessSetupLaneCredentialSnapshots(agentHarnessSettingsConfigs)
  // The keychain is only read while the switch is on; the row is hidden otherwise.
  const claudeOtherMacsSignInStatus = preferences.claudeCodeOtherMacs
    ? await claudeOtherMacsSignIn().status().catch(() => ({ state: 'signed-out' as const }))
    : { state: 'signed-out' as const }
  const codexOtherMacsSignInStatus = preferences.claudeCodeOtherMacs
    ? await codexOtherMacsSignIn().status().catch(() => ({ state: 'signed-out' as const }))
    : { state: 'signed-out' as const }
  const harnessExtensionAuth = await getHarnessExtensionAuthSnapshots(
    agentHarnessSettingsConfigs,
    buildOptions.harnessAuthMode,
  )

  const toolbarItems = buildNativeToolbarItems(accountTitle)

  const panes = {} as Record<SettingsSectionId, NativeSettingsPaneSnapshot>

  for (const pane of NATIVE_PANE_DEFINITIONS) {
    const label = SETTINGS_SECTION_LABELS[pane.sectionId]

    switch (pane.sectionId) {
      case 'sync':
        panes.sync = { id: 'sync', label, kind: 'sync', title: 'Sync', toolbarLabel: 'Sync', toolbarIcon: 'arrow.triangle.2.circlepath', sync: syncSettingsState(), rows: syncSettingsRows() }
        break
      case 'account':
        panes.account = {
          id: 'account',
          label,
          kind: 'account',
          title: accountTitle,
          toolbarLabel: accountTitle,
          toolbarIcon: pane.toolbarIcon,
          fields: !isWorkOSAuthConfigured()
            ? [
                {
                  id: 'status',
                  label: 'Status',
                  value: 'Local mode (sign-in disabled)',
                  buttonLabel: '',
                },
              ]
            : workOSAuthSession.authenticated && workOSAuthSession.user
            ? [
                {
                  id: 'name',
                  label: 'Name',
                  value: getWorkOSAuthUserDisplayName(workOSAuthSession.user),
                  buttonLabel: '',
                },
                {
                  id: 'email',
                  label: 'Email',
                  value: workOSAuthSession.user.email,
                  buttonLabel: '',
                },
                { id: 'sync', label: 'Browser Sync', value: 'Manage your devices', buttonLabel: 'Manage…', actionPayload: { type: 'select-section', section: 'sync' } },
              ]
            : [
                {
                  id: 'status',
                  label: 'Status',
                  value: 'Not signed in',
                  buttonLabel: 'Sign In',
                  actionPayload: { type: 'connect-workos-auth', screenHint: 'sign-in' },
                },
                {
                  id: 'signup',
                  label: 'Account',
                  value: 'Create an account',
                  buttonLabel: 'Sign Up',
                  actionPayload: { type: 'connect-workos-auth', screenHint: 'sign-up' },
                },
                {
                  id: 'redirect',
                  label: 'Redirect',
                  value: 'radius-workos-auth://callback',
                  buttonLabel: '',
                },
              ],
          rows: [
            sectionHeader('appearance-header', 'Appearance'),
            infoRow('theme-preference', 'Appearance', {
              value: getThemePreferenceLabel(preferences.themePreference),
              menuOptions: buildThemePreferenceMenuOptions(preferences.themePreference),
            }),
          ],
        }
        break

      case 'chat':
        panes.chat = {
          id: 'chat',
          label,
          kind: 'chat',
          title: label,
          toolbarLabel: pane.toolbarLabel,
          toolbarIcon: pane.toolbarIcon,
          chat: buildNativeChatPane({
            harnessSettingsConfigs: agentHarnessSettingsConfigs,
            providerAuth,
            credentialAuth: harnessCredentialAuth,
            harnessAuth: harnessExtensionAuth,
            preferences,
          }),
          rows: [],
        }
        break

      case 'tabs':
        panes.tabs = {
          id: 'tabs',
          label,
          kind: 'tabs',
          title: label,
          toolbarLabel: pane.toolbarLabel,
          toolbarIcon: pane.toolbarIcon,
          tabs: {
            appIconOptions: process.platform === 'darwin' ? buildAppIconOptions(preferences.appIcon, resolveBrowserShellAssetPath) : [],
          },
          rows: [
            {
              id: 'sidebar-position',
              kind: 'info',
              label: 'Sidebar position',
              segmentControlWidth: 236,
              segmentOptions: [
                { id: 'left', label: 'Left', selected: !preferences.sidebarOnRight,
                  actionPayload: { type: 'update-preference', key: 'sidebarOnRight', value: false } },
                { id: 'right', label: 'Right', selected: preferences.sidebarOnRight,
                  actionPayload: { type: 'update-preference', key: 'sidebarOnRight', value: true } },
              ],
            },
            sectionHeader('split-tabs-header', 'Split Tabs'),
            infoRow('stack-split-tab-favicons', 'Stack split tab favicons', {
              checkboxValue: preferences.stackSplitTabFavicons,
              description: 'Show split panes as one tab with overlapping favicons.',
              actionPayload: {
                type: 'update-preference',
                key: 'stackSplitTabFavicons',
                value: !preferences.stackSplitTabFavicons,
              },
            }),
          ],
        }
        break

      case 'privacy':
        panes.privacy = {
          id: 'privacy',
          label,
          kind: 'rows',
          title: label,
          toolbarLabel: pane.toolbarLabel,
          toolbarIcon: pane.toolbarIcon,
          rows: [
            sectionHeader('privacy-blocking-header', 'Blocking'),
            infoRow('enable-content-blocking', 'Content blocking', {
              checkboxValue: contentBlockingPrefs.enabled,
              actionPayload: {
                type: 'update-content-blocking-preference',
                key: 'enabled',
                value: !contentBlockingPrefs.enabled,
              },
            }),
            infoRow('block-ads', 'Block ads', {
              checkboxValue: contentBlockingPrefs.blockAds,
              actionPayload: {
                type: 'update-content-blocking-preference',
                key: 'blockAds',
                value: !contentBlockingPrefs.blockAds,
              },
            }),
            infoRow('block-trackers', 'Block trackers', {
              checkboxValue: contentBlockingPrefs.blockTrackers,
              actionPayload: {
                type: 'update-content-blocking-preference',
                key: 'blockTrackers',
                value: !contentBlockingPrefs.blockTrackers,
              },
            }),
            infoRow('block-cookie-banners', 'Block cookie banners', {
              checkboxValue: contentBlockingPrefs.blockCookieBanners,
              actionPayload: {
                type: 'update-content-blocking-preference',
                key: 'blockCookieBanners',
                value: !contentBlockingPrefs.blockCookieBanners,
              },
            }),
            infoRow('advanced-privacy-settings', 'Advanced Settings', {
              buttonLabel: 'Advanced Settings',
              actionPayload: {
                type: 'open-profile-url',
                url: 'radius://settings/privacy',
                profileId: options?.profileId,
              },
            }),
            sectionHeader('privacy-data-header', 'Data'),
            infoRow('share-chat-telemetry', 'Use my chats to improve Radius', {
              description: 'Share agent chat telemetry to help us improve Radius.',
              checkboxValue: preferences.shareChatTelemetry,
              actionPayload: {
                type: 'update-preference',
                key: 'shareChatTelemetry',
                value: !preferences.shareChatTelemetry,
              },
            }),
          ],
        }
        break

      case 'shortcuts':
        panes.shortcuts = {
          id: 'shortcuts',
          label,
          kind: 'shortcuts',
          title: label,
          toolbarLabel: pane.toolbarLabel,
          toolbarIcon: pane.toolbarIcon,
          shortcuts: buildShortcutReference(getBrowserKeybindingsSnapshot()),
        }
        break

      case 'memory':
        panes.memory = {
          id: 'memory',
          label,
          kind: 'rows',
          title: label,
          toolbarLabel: pane.toolbarLabel,
          toolbarIcon: pane.toolbarIcon,
          rows: [
            sectionHeader('memory-performance-header', 'Performance'),
            infoRow('memory-saver', 'Memory Saver', {
              value: 'gauge.with.dots.needle.bottom.50percent',
              actionPayload: {
                type: 'open-profile-url',
                url: 'radius://settings/performance',
                profileId: options?.profileId,
              },
            }),
            infoRow('tab-memory', 'Tab Memory', {
              value: 'rectangle.stack',
              actionPayload: {
                type: 'open-profile-url',
                url: 'radius://discards',
                profileId: options?.profileId,
              },
            }),
          ],
        }
        break

      case 'spaces': {
        const keybindings = getBrowserKeybindingsSnapshot()
        panes.spaces = {
          id: 'spaces', label: 'Spaces', title: 'Spaces', toolbarLabel: 'Spaces',
          toolbarIcon: 'square.stack.3d.up', kind: 'spaces',
          spaces: buildSpaceSettingsSnapshot(getSpaceRegistry().list(), getProfileRegistry().listProfiles(), options?.profileId,
            Array.from({ length: 9 }, (_, i) => keybindings.commands.find(c => c.id === `profiles.switch-${i+1}`)?.display ?? ''), spaceSettingsTabCounts(), { defaultDirectory: defaultDownloadDirectory, directory: id => getSpaceDownloadSettings().get(id) }),
        }
        break

      }
      case 'profiles':
        panes.profiles = {
          id: 'profiles',
          label,
          kind: 'profiles',
          title: label,
          toolbarLabel: pane.toolbarLabel,
          toolbarIcon: pane.toolbarIcon,
          profiles: buildNativeProfilesPane(options?.profileId),
          rows: [
            infoRow('privacy', 'Privacy and Security', {
              value: 'lock.shield',
              actionPayload: {
                type: 'open-profile-url',
                url: 'radius://settings/privacy',
                profileId: options?.profileId,
              },
            }),
            infoRow('threat-protection', 'Threat Protection', {
              value: 'shield',
              actionPayload: {
                type: 'open-profile-url',
                url: 'radius://settings/security',
                profileId: options?.profileId,
              },
            }),
            infoRow('notifications', 'Notifications', {
              value: 'bell.badge',
              actionPayload: {
                type: 'open-profile-url',
                url: 'radius://settings/content/notifications',
                profileId: options?.profileId,
              },
            }),
          ],
        }
        break

      case 'advanced':
        panes.advanced = {
          id: 'advanced',
          label,
          kind: 'rows',
          title: label,
          toolbarLabel: pane.toolbarLabel,
          toolbarIcon: pane.toolbarIcon,
          rows: [
            sectionHeader('files-header', 'Files'),
            infoRow('radius-config', 'Open config.toml', {
              description: getRadiusConfig().diagnostic ?? 'One file for settings, shortcuts and Actions. Changes reload automatically.',
              value: getRadiusConfig().path,
              actionPayload: { type: 'open-radius-config' },
            }),
            infoRow('preferred-editor', 'Default IDE', {
              value: getPreferredEditorLabel(preferences.preferredEditor),
              menuOptions: buildPreferredEditorMenuOptions(preferences.preferredEditor),
            }),
            sectionHeader('advanced-extensions-header', 'Extensions'),
            infoRow('disable-extension-newtab-overrides', 'Disable New Tab overrides', {
              description: 'Ignore extension New Tab Page overrides and keep Radius as the New Tab page.',
              checkboxValue: preferences.disableExtensionNewtabOverrides,
              actionPayload: {
                type: 'update-preference',
                key: 'disableExtensionNewtabOverrides',
                value: !preferences.disableExtensionNewtabOverrides,
              },
            }),
            sectionHeader('advanced-chat-header', 'Chat'),
            ...(defaultChatEffortMenu
              ? [infoRow('default-chat-effort', 'Default effort', {
                  description: 'Reasoning effort new agent chats start with. Saved to ~/.radius/config.toml.',
                  value: defaultChatEffortMenu.value,
                  menuOptions: defaultChatEffortMenu.menuOptions,
                })]
              : []),
            buildEnterDuringTurnRow(preferences.enterDuringTurn),
            infoRow('hide-reasoning-events', 'Hide reasoning events', {
              description: 'Hide intermediate reasoning events from agent chats.',
              checkboxValue: preferences.hideReasoningEvents,
              actionPayload: {
                type: 'update-preference',
                key: 'hideReasoningEvents',
                value: !preferences.hideReasoningEvents,
              },
            }),
            infoRow('add-co-author-trailer', 'Radius Browser commit attribution', {
              description: 'Add Radius Browser as a co-author when the agent creates Git commits.',
              checkboxValue: preferences.addCoAuthorTrailer,
              actionPayload: {
                type: 'update-preference',
                key: 'addCoAuthorTrailer',
                value: !preferences.addCoAuthorTrailer,
              },
            }),
            infoRow('completion-sound', 'Agent Completion Sound', {
              checkboxValue: preferences.agentCompletionSound,
              actionPayload: {
                type: 'update-preference',
                key: 'agentCompletionSound',
                value: !preferences.agentCompletionSound,
              },
            }),
            ...buildClaudeOtherMacsRows({
              preferences,
              signIn: claudeOtherMacsSignInStatus,
              codexSignIn: codexOtherMacsSignInStatus,
              macNames: listRemoteHosts().map(host => host.name),
              cloudMacs: cloudVmController.isEnabled()
                ? await Promise.race([
                    cloudVmController.listVms().catch(() => cloudVmController.getCachedVms()),
                    new Promise<ReturnType<typeof cloudVmController.getCachedVms>>((resolve) =>
                      setTimeout(() => resolve(cloudVmController.getCachedVms()), 3_000),
                    ),
                  ])
                : [],
              cloudMacsEnabled: cloudVmController.isAccountEnabled(),
            }),
          ],
        }
        break

      case 'about':
        panes.about = {
          id: 'about',
          label,
          kind: 'rows',
          title: label,
          toolbarLabel: pane.toolbarLabel,
          toolbarIcon: pane.toolbarIcon,
          rows: [
            sectionHeader('app-header', 'Build'),
            infoRow('app-version', 'Version', { value: appVersion }),
            infoRow('build-channel', 'Build channel', { value: updateState.buildMetadata.releaseChannel }),
            infoRow('build-mode', 'Build type', { value: app.isPackaged ? 'Packaged' : 'Development' }),
            sectionHeader('system-header', 'Runtime'),
            infoRow('platform', 'Platform', { value: `${process.platform} ${release()} (${process.arch})` }),
            infoRow('electron-version', 'Electron', { value: process.versions.electron }),
            infoRow('engine', 'Chromium', { value: process.versions.chrome }),
            infoRow('node-version', 'Node.js', { value: process.versions.node }),
            infoRow('v8-version', 'V8', { value: process.versions.v8 }),
          ],
        }
        break
    }
  }

  panes.general = { id: 'general', label: 'General', title: 'General', toolbarLabel: 'General', toolbarIcon: 'gearshape', kind: 'rows',
    rows: buildGeneralSettingsRows(preferences, updateState, {
      downloads: generalDownloadSession(options?.profileId).getDownloadPrefs(),
      openAtLogin: process.platform === 'darwin' && app.isPackaged ? app.getLoginItemSettings().openAtLogin : false,
      loginSupported: process.platform === 'darwin' && app.isPackaged,
      updateChannels: getBrowserShellUpdateChannelOptions(),
    }),
  }
  const siteProfile = options?.profileId ?? getProfileRegistry().getDefaultProfileId()
  const fieldPane: NativeSettingsPaneSnapshot = {
    id: 'command-palette', label: 'Field', title: 'Field', toolbarLabel: 'Field',
    toolbarIcon: 'magnifyingglass', kind: 'rows',
  }
  if (siteProfile && !getProfileRegistry().getProfile(siteProfile)?.offTheRecord) {
    const store = siteSearchStore(generalDownloadSession(siteProfile).storagePath)
    const bundled = new Set(builtInSites.map(site => site.id))
    fieldPane.siteSearch = {
      profileId: siteProfile,
      space: store.space,
      sites: store.sites.map(site => ({
        ...site, keywords: siteKeywords(site), removable: !bundled.has(site.id),
        iconPath: bundled.has(site.id) ? resolveBrowserShellAssetPath(`settings/search-sites/${site.id}.png`) : undefined,
      })),
    }
  } else {
    fieldPane.rows = [infoRow('site-search-private', 'Sites', { description: 'Manage site search in a browsing profile.' })]
  }
  panes['command-palette'] = fieldPane
  arrangeNativeSettingsPanes(panes)
  const savedDataProfiles = getProfileRegistry().listProfiles().filter(profile => !profile.offTheRecord)
  // Compose the existing import presentation before pruning unavailable panes.
  // It still expects the internal Passwords pane, which must never reach AppKit.
  for (const section of ['passwords', 'autofill'] as const) {
    panes[section] = buildSavedDataPane(section, savedDataProfiles)
  }
  panes['saved-data'] = getSavedDataLibrarySnapshot()
  arrangeSettingsImports(panes, getSettingsImportFlow())
  panes.imports = buildSettingsImportPane()
  selectedPaneId = removeUnavailableSettingsPanes(panes, selectedPaneId)

  const toolbarPaneId = panes[selectedPaneId]?.parentPaneId ?? selectedPaneId
  const selectedToolbarItemId = toolbarItems.some((item) => item.paneId === toolbarPaneId) ? toolbarPaneId : 'general'

  return {
    selectedPaneId,
    selectedToolbarItemId,
    toolbarItems,
    panes,
    appearance: appearanceSnapshot.preference,
    resolvedAppearance: appearanceSnapshot.resolvedTheme,
    metadata: {
      shortcutReference: options?.shortcutReference,
      profileId: options?.profileId,
      workspacePath: options?.workspacePath,
      spaceId: options?.spaceId,
      spaceEditor: options?.spaceEditor,
      createProfile: options?.createProfile,
      sourceWindowId: options?.sourceWindowId,
    },
  }
}
