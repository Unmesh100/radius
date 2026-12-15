import { DEFAULT_APP_ICON_ID, normalizeAppIconId, type AppIconId } from '@shared/settings/app-icons'
import { existsSync, readFileSync, statSync } from 'fs'
import { join } from 'path'

import { app } from 'electron'

import type { DesktopUpdateChannel } from '@sandbox-technologies/release-kit/desktop'
import { normalizeReleaseKitSelectableUpdateChannel } from '@sandbox-technologies/release-kit/desktop'
import {
  PROJECT_GIT_OPEN_FILE_APP_OPTIONS,
  type ProjectGitOpenFileExternalApp,
} from '@shared/project-git/contracts'
import type {
  BookmarkBarVisibilityPreference,
  ChatEnterDuringTurnPreference,
  LocalePreference,
  PreferredEditor,
  TabLayoutPreference,
  ThemePreference,
} from '@shared/settings/contracts'
import {
  normalizeAgentHarnessModelCatalogs,
  normalizeAgentHarnessModelCatalogsByCredentialSource,
  type AgentHarnessModelCatalogsByCredentialSource,
  type AgentHarnessModelCatalogsByProvider,
} from '@shared/agent-runtime/harness-model-catalog'
import { writeJsonAtomic } from '@main/lib/encoding/safe-utf8'
import { radiusReleaseKitProduct } from '@main/lib/updates/release-kit-product'
import { getRadiusConfig } from './radius-config'
import { preferenceConfigPath, RUNTIME_PREFERENCE_KEYS } from './radius-config-file'
import { mergeModelFavorites, parseModelFavorites } from '@shared/chat/model-favorites'
import {
  EMPTY_CHAT_LAST_USED_RUNTIME_MEMORY,
  parseChatLastUsedRuntimeMemory,
  type ChatLastUsedRuntimeMemory,
} from '@shared/chat/last-used-runtime'

export type NativeSettingsPreferences = {
  chatModelFavorites: Record<string, boolean>
  appIcon: AppIconId
  language: LocalePreference
  themePreference: ThemePreference
  tabLayout: TabLayoutPreference
  devToolsMode: 'inline' | 'popout'
  suppressNextjsOverlay: boolean
  enabledCursorModels: string[]
  openAtLogin: boolean
  keepMacAwake: boolean
  warnBeforeQuitting: boolean
  spaceSwipeHaptics: boolean
  sidebarOnRight: boolean
  stackSplitTabFavicons: boolean
  fitPdfsInSplitView: boolean
  updateAutomatically: boolean
  defaultDownloadDirectory: string
  askWhereToSaveDownloads: boolean
  preferredEditor: PreferredEditor
  addCoAuthorTrailer: boolean
  defaultCloneDirectory: string
  devServerPort: number | null
  agentCompletionSound: boolean
  shareChatTelemetry: boolean
  agentHarnessModelCatalogs: AgentHarnessModelCatalogsByProvider
  agentHarnessModelCatalogsByCredentialSource: AgentHarnessModelCatalogsByCredentialSource
  agentHarnessModelCatalogActiveCacheKeys: Record<string, string>
  agentHarnessActiveSetupLanes: Record<string, string>
  /** What the user last picked in a composer, outside projects and per project. Seeds new chats. */
  chatLastUsedRuntime: ChatLastUsedRuntimeMemory
  /** Omit experimental Anthropic API beta features from Claude Code requests. */
  claudeCodeDisableExperimentalBetas: boolean
  /** Claude Code chats may move to a Mac added with `radius machine add`, and back. */
  claudeCodeOtherMacs: boolean
  /** Without a sign-in for other Macs, hand over this Mac's current Claude login. */
  claudeCodeLendSignIn: boolean
  /** Providers whose stale-resume warning the user dismissed with "Don't ask again". */
  staleResumeWarningDismissedProviders: string[]
  hideReasoningEvents: boolean
  /** Composer Enter while a turn runs: queue for next turn, or steer the running one. */
  enterDuringTurn: ChatEnterDuringTurnPreference
  disableExtensionNewtabOverrides: boolean
  bookmarkBarVisibility: BookmarkBarVisibilityPreference
  arrowKeysMoveElement: boolean
  updateChannel: DesktopUpdateChannel
  shareContentData: boolean
  /**
   * Feature gate for the focus-mode native tabs sidebar overlay.
   * `null` means "no explicit choice" so the launch-time default
   * (dev on, packaged off) keeps applying; see feature-gates.ts.
   */
  focusModeTabsOverlay: boolean | null
}

type NativeSettingsPreferencesInput = Partial<NativeSettingsPreferences> & {
  hideOpenAIReasoningEvents?: unknown
}

const SETTINGS_PREFERENCES_FILE = 'settings-preferences.json'

const DEFAULT_PREFERRED_EDITOR: ProjectGitOpenFileExternalApp = 'cursor'
const VALID_PREFERRED_EDITORS = new Set<ProjectGitOpenFileExternalApp>(
  PROJECT_GIT_OPEN_FILE_APP_OPTIONS.map((option) => option.id),
)

function parseThemePreference(value: string | null | undefined): ThemePreference {
  if (value === 'light' || value === 'dark' || value === 'system') return value
  return 'system'
}

function parseTabLayoutPreference(_value: unknown): TabLayoutPreference {
  return 'sidebar'
}

function parseBookmarkBarVisibilityPreference(value: unknown): BookmarkBarVisibilityPreference {
  if (value === 'always' || value === 'newtab' || value === 'never') return value
  return 'newtab'
}

function parseEnterDuringTurnPreference(value: unknown): ChatEnterDuringTurnPreference {
  return value === 'queue' ? 'queue' : 'steer'
}

function parsePreferredEditor(value: unknown): PreferredEditor {
  return typeof value === 'string' && VALID_PREFERRED_EDITORS.has(value as ProjectGitOpenFileExternalApp)
    ? value as ProjectGitOpenFileExternalApp
    : DEFAULT_PREFERRED_EDITOR
}

// Without the product's channels only stable and nightly would survive a save.
function parseUpdateChannel(value: unknown): DesktopUpdateChannel {
  return normalizeReleaseKitSelectableUpdateChannel(value, { appConfig: radiusReleaseKitProduct.appConfig })
}

function parseStringRecord(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return Object.fromEntries(
    Object.entries(value)
      .filter((entry): entry is [string, string] =>
        typeof entry[0] === 'string' && entry[0].length > 0
        && typeof entry[1] === 'string' && entry[1].length > 0
      ),
  )
}

const DEFAULT_SETTINGS_PREFERENCES: NativeSettingsPreferences = {
  chatModelFavorites: {},
  appIcon: DEFAULT_APP_ICON_ID,
  language: 'en',
  themePreference: 'system',
  tabLayout: 'sidebar',
  devToolsMode: 'inline',
  suppressNextjsOverlay: false,
  enabledCursorModels: [],
  openAtLogin: false,
  keepMacAwake: false,
  warnBeforeQuitting: true,
  spaceSwipeHaptics: true,
  sidebarOnRight: false,
  stackSplitTabFavicons: false,
  fitPdfsInSplitView: true,
  updateAutomatically: false,
  defaultDownloadDirectory: '',
  askWhereToSaveDownloads: false,
  preferredEditor: DEFAULT_PREFERRED_EDITOR,
  addCoAuthorTrailer: true,
  defaultCloneDirectory: '',
  devServerPort: null,
  agentCompletionSound: false,
  shareChatTelemetry: false,
  agentHarnessModelCatalogs: {},
  agentHarnessModelCatalogsByCredentialSource: {},
  agentHarnessModelCatalogActiveCacheKeys: {},
  agentHarnessActiveSetupLanes: {},
  chatLastUsedRuntime: EMPTY_CHAT_LAST_USED_RUNTIME_MEMORY,
  claudeCodeDisableExperimentalBetas: false,
  claudeCodeOtherMacs: false,
  claudeCodeLendSignIn: false,
  staleResumeWarningDismissedProviders: [],
  hideReasoningEvents: true,
  enterDuringTurn: 'steer',
  disableExtensionNewtabOverrides: true,
  bookmarkBarVisibility: 'newtab',
  arrowKeysMoveElement: true,
  updateChannel: 'stable',
  shareContentData: false,
  focusModeTabsOverlay: null,
}

function getPreferencesPath(): string {
  return join(app.getPath('userData'), SETTINGS_PREFERENCES_FILE)
}

function sanitizePreferences(input: NativeSettingsPreferencesInput | null | undefined): NativeSettingsPreferences {
  const next = {
    ...DEFAULT_SETTINGS_PREFERENCES,
    ...(input ?? {}),
  }
  const legacyHideReasoningEvents = typeof input?.hideOpenAIReasoningEvents === 'boolean'
    ? input.hideOpenAIReasoningEvents
    : undefined

  return {
    chatModelFavorites: parseModelFavorites(next.chatModelFavorites),
    appIcon: normalizeAppIconId(next.appIcon),
    language: next.language === 'zh-CN' || next.language === 'system' ? next.language : 'en',
    themePreference: parseThemePreference(input?.themePreference ?? next.themePreference ?? 'system'),
    tabLayout: parseTabLayoutPreference(input?.tabLayout ?? next.tabLayout),
    devToolsMode: next.devToolsMode === 'popout' ? 'popout' : 'inline',
    suppressNextjsOverlay: Boolean(next.suppressNextjsOverlay),
    enabledCursorModels: Array.isArray(next.enabledCursorModels)
      ? next.enabledCursorModels.filter((value): value is string => typeof value === 'string')
      : [],
    openAtLogin: next.openAtLogin === true,
    keepMacAwake: next.keepMacAwake === true,
    warnBeforeQuitting: next.warnBeforeQuitting !== false,
    spaceSwipeHaptics: next.spaceSwipeHaptics !== false,
    sidebarOnRight: next.sidebarOnRight === true,
    stackSplitTabFavicons: next.stackSplitTabFavicons === true,
    fitPdfsInSplitView: next.fitPdfsInSplitView !== false,
    updateAutomatically: next.updateAutomatically === true,
    defaultDownloadDirectory: typeof next.defaultDownloadDirectory === 'string' ? next.defaultDownloadDirectory : '',
    askWhereToSaveDownloads: next.askWhereToSaveDownloads === true,
    preferredEditor: parsePreferredEditor(next.preferredEditor),
    addCoAuthorTrailer: Boolean(next.addCoAuthorTrailer),
    defaultCloneDirectory: typeof next.defaultCloneDirectory === 'string' ? next.defaultCloneDirectory : '',
    devServerPort:
      typeof next.devServerPort === 'number' && Number.isFinite(next.devServerPort) ? next.devServerPort : null,
    agentCompletionSound: Boolean(next.agentCompletionSound),
    shareChatTelemetry: Boolean(next.shareChatTelemetry),
    agentHarnessModelCatalogs: normalizeAgentHarnessModelCatalogs(next.agentHarnessModelCatalogs),
    agentHarnessModelCatalogsByCredentialSource: normalizeAgentHarnessModelCatalogsByCredentialSource(
      next.agentHarnessModelCatalogsByCredentialSource,
    ),
    agentHarnessModelCatalogActiveCacheKeys: parseStringRecord(next.agentHarnessModelCatalogActiveCacheKeys),
    agentHarnessActiveSetupLanes: parseStringRecord(next.agentHarnessActiveSetupLanes),
    chatLastUsedRuntime: parseChatLastUsedRuntimeMemory(next.chatLastUsedRuntime),
    claudeCodeDisableExperimentalBetas: Boolean(next.claudeCodeDisableExperimentalBetas),
    claudeCodeOtherMacs: next.claudeCodeOtherMacs === true,
    claudeCodeLendSignIn: next.claudeCodeLendSignIn === true,
    staleResumeWarningDismissedProviders: Array.isArray(next.staleResumeWarningDismissedProviders)
      ? [...new Set(next.staleResumeWarningDismissedProviders.filter(
          (value): value is string => typeof value === 'string' && value.length > 0,
        ))]
      : [],
    hideReasoningEvents: typeof input?.hideReasoningEvents === 'boolean'
      ? input.hideReasoningEvents
      : legacyHideReasoningEvents ?? Boolean(next.hideReasoningEvents),
    enterDuringTurn: parseEnterDuringTurnPreference(next.enterDuringTurn),
    disableExtensionNewtabOverrides: typeof next.disableExtensionNewtabOverrides === 'boolean'
      ? next.disableExtensionNewtabOverrides
      : true,
    bookmarkBarVisibility: parseBookmarkBarVisibilityPreference(next.bookmarkBarVisibility),
    arrowKeysMoveElement: Boolean(next.arrowKeysMoveElement),
    updateChannel: parseUpdateChannel(next.updateChannel),
    shareContentData: Boolean(next.shareContentData),
    focusModeTabsOverlay:
      typeof next.focusModeTabsOverlay === 'boolean' ? next.focusModeTabsOverlay : null,
  }
}

let cachedRuntimePrefs: { path: string; signature: string; values: Record<string, unknown> } | null = null
let cachedPreferences: {
  config: ReturnType<ReturnType<typeof getRadiusConfig>['read']>
  runtimePath: string
  runtimeSignature: string
  value: NativeSettingsPreferences
} | null = null

function readRuntimePreferencesCached(): { path: string; signature: string; values: Record<string, unknown> } {
  const path = getPreferencesPath()
  try {
    const stat = existsSync(path) ? statSync(path) : null
    const signature = stat ? `${stat.mtimeMs}:${stat.size}:${stat.ino}` : 'missing'
    if (cachedRuntimePrefs && cachedRuntimePrefs.path === path && cachedRuntimePrefs.signature === signature) {
      return cachedRuntimePrefs
    }
    const values: Record<string, unknown> = {}
    if (stat) {
      const runtime = JSON.parse(readFileSync(path, 'utf-8')) as Record<string, unknown>
      for (const key of RUNTIME_PREFERENCE_KEYS) if (Object.hasOwn(runtime, key)) values[key] = runtime[key]
    }
    cachedRuntimePrefs = { path, signature, values }
    return cachedRuntimePrefs
  } catch {
    /* Runtime caches are expendable; user preferences are not. */
    return { path, signature: 'error', values: {} }
  }
}

export function getNativeSettingsPreferences(): NativeSettingsPreferences {
  const config = getRadiusConfig().read()
  const runtime = readRuntimePreferencesCached()
  if (
    cachedPreferences
    && cachedPreferences.config === config
    && cachedPreferences.runtimePath === runtime.path
    && cachedPreferences.runtimeSignature === runtime.signature
  ) {
    return cachedPreferences.value
  }
  const value = sanitizePreferences(buildPreferenceOverrides(config, runtime.values))
  cachedPreferences = { config, runtimePath: runtime.path, runtimeSignature: runtime.signature, value }
  return value
}

function buildPreferenceOverrides(
  config: ReturnType<ReturnType<typeof getRadiusConfig>['read']>,
  runtimeValues: Record<string, unknown>,
): Partial<NativeSettingsPreferences> {
  const result: Record<string, unknown> = { ...runtimeValues }
  for (const key of Object.keys(DEFAULT_SETTINGS_PREFERENCES)) {
    if (RUNTIME_PREFERENCE_KEYS.has(key)) continue
    const [section, name] = preferenceConfigPath(key)
    const values = config[section] as Record<string, unknown> | undefined
    if (values && Object.hasOwn(values, name)) result[key] = values[name]
  }
  return result as Partial<NativeSettingsPreferences>
}

export function getNativeSettingsPreferenceOverrides(): Partial<NativeSettingsPreferences> {
  const config = getRadiusConfig().read()
  const runtime = readRuntimePreferencesCached()
  return buildPreferenceOverrides(config, runtime.values)
}

export function updateNativeSettingsPreferences(
  updates: Partial<NativeSettingsPreferences>
): NativeSettingsPreferences {
  const current = getNativeSettingsPreferences()
  const next = sanitizePreferences({
    ...current,
    ...updates,
    // Each caller sends only changed entries. A stale tab cannot erase another tab's stars.
    chatModelFavorites: mergeModelFavorites(current.chatModelFavorites, updates.chatModelFavorites),
  })

  const changes = Object.keys(updates)
    .filter(key => Object.hasOwn(next, key) && !RUNTIME_PREFERENCE_KEYS.has(key))
    .map(key => ({ path: preferenceConfigPath(key), value: next[key as keyof NativeSettingsPreferences] }))
  if (changes.length) getRadiusConfig().update(changes)
  if (Object.keys(updates).some(key => RUNTIME_PREFERENCE_KEYS.has(key))) {
    writeJsonAtomic(getPreferencesPath(), Object.fromEntries(
      Object.entries(next).filter(([key]) => RUNTIME_PREFERENCE_KEYS.has(key)),
    ), { space: 2, trailingNewline: false })
  }
  cachedRuntimePrefs = null
  cachedPreferences = null
  return next
}
