import { applyRuntimeProviderModelsFromSettingsPreferences } from '@renderer/features/chat/runtime/browser-shell-runtime-provider-data'
import {
  agentHarnessModelCatalogsFromRuntimeCatalogs,
  agentHarnessRuntimeCatalogsFromSettingsPreferences,
  type AgentHarnessModelCatalogsByProvider,
  type AgentHarnessRuntimeCatalogsByProvider,
} from '@shared/agent-runtime/harness-model-catalog'
import { createExternalStore } from '@renderer/shared/state/create-external-store'
import {
  isAgentPermissionSetting,
  type AgentPermissionSetting,
} from '@shared/chat/agent-permission-settings'
import type { PiCodexIntelligenceLevel } from '@shared/pi/codex-runtime-settings'
import {
  DEFAULT_LOCALE,
  isSupportedLocale,
  resolveRadiusLocale,
  type SupportedLocale,
} from '@shared/i18n/locale'
import type { ChatEnterDuringTurnPreference } from '@shared/settings/contracts'
import {
  parseChatLastUsedRuntimeMemory,
  recordChatLastUsedRuntime,
  type ChatLastUsedRuntime,
  type ChatLastUsedRuntimeMemory,
} from '@shared/chat/last-used-runtime'

const EMPTY_PREFERENCES: Record<string, unknown> = Object.freeze({})
const EMPTY_RUNTIME_MODEL_OVERRIDES: Record<string, unknown> = Object.freeze({})

type PendingDeclaredChatDefaultMutation<TValue> = {
  id: number
  value: TValue
}

/** Hand-declared new-chat identity from ~/.radius/settings.toml (see main's radius-settings-toml). */
export type DeclaredChatDefaults = {
  model?: string
  intelligenceLevel?: string
  speed?: string
  permissions?: AgentPermissionSetting
}

export type SettingsPreferencesSnapshot = {
  preferences: Record<string, unknown>
  piRuntimeModelOverrides: Record<string, unknown>
  agentHarnessRuntimeCatalogs: AgentHarnessRuntimeCatalogsByProvider
  agentHarnessModelCatalogs: AgentHarnessModelCatalogsByProvider
  declaredChatDefaults: DeclaredChatDefaults | null
  /** Last composer picks (outside projects and per project) that seed new chats. */
  chatLastUsedRuntime: ChatLastUsedRuntimeMemory
  /** Composer Enter while a turn runs (Advanced → Chat); ⌘Enter does the opposite. */
  enterDuringTurn: ChatEnterDuringTurnPreference
  /** Active display locale resolved once in main (or via fallback when absent). */
  resolvedLanguage: SupportedLocale
  revision: number
  hydrated: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function declaredChatDefaultsFromPreferences(
  preferences: Record<string, unknown>,
): DeclaredChatDefaults | null {
  const raw = preferences.radiusChatDefaults
  if (!isRecord(raw)) return null
  const defaults: DeclaredChatDefaults = {}
  if (typeof raw.model === 'string' && raw.model) defaults.model = raw.model
  if (typeof raw.intelligenceLevel === 'string' && raw.intelligenceLevel) {
    defaults.intelligenceLevel = raw.intelligenceLevel
  }
  if (typeof raw.speed === 'string' && raw.speed) defaults.speed = raw.speed
  if (isAgentPermissionSetting(raw.permissions)) defaults.permissions = raw.permissions
  return Object.keys(defaults).length > 0 ? defaults : null
}

export function enterDuringTurnFromPreferences(
  preferences: Record<string, unknown>,
): ChatEnterDuringTurnPreference {
  return preferences.enterDuringTurn === 'queue' ? 'queue' : 'steer'
}

function runtimeModelOverridesFromPreferences(
  preferences: Record<string, unknown>,
): Record<string, unknown> {
  const overrides = preferences.piRuntimeModelOverrides
  return isRecord(overrides) ? overrides : EMPTY_RUNTIME_MODEL_OVERRIDES
}

function agentHarnessRuntimeCatalogsFromPreferences(
  preferences: Record<string, unknown>,
): AgentHarnessRuntimeCatalogsByProvider {
  return agentHarnessRuntimeCatalogsFromSettingsPreferences(preferences)
}

function normalizePreferences(
  preferences: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  return isRecord(preferences) ? preferences : EMPTY_PREFERENCES
}

function preferencesWithDeclaredChatDefaults(
  preferences: Record<string, unknown>,
  defaults: Pick<DeclaredChatDefaults, 'intelligenceLevel' | 'permissions'>,
): Record<string, unknown> {
  const currentDefaults = isRecord(preferences.radiusChatDefaults)
    ? preferences.radiusChatDefaults
    : EMPTY_PREFERENCES
  return {
    ...preferences,
    radiusChatDefaults: {
      ...currentDefaults,
      ...defaults,
    },
  }
}

export function settingsPreferencesSnapshotFromPreferences(
  preferences: Record<string, unknown> | null | undefined,
  previous?: SettingsPreferencesSnapshot,
): SettingsPreferencesSnapshot {
  const normalized = normalizePreferences(preferences)
  const agentHarnessRuntimeCatalogs = agentHarnessRuntimeCatalogsFromPreferences(normalized)
  return {
    preferences: normalized,
    piRuntimeModelOverrides: runtimeModelOverridesFromPreferences(normalized),
    agentHarnessRuntimeCatalogs,
    agentHarnessModelCatalogs: agentHarnessModelCatalogsFromRuntimeCatalogs(agentHarnessRuntimeCatalogs),
    declaredChatDefaults: declaredChatDefaultsFromPreferences(normalized),
    chatLastUsedRuntime: parseChatLastUsedRuntimeMemory(normalized.chatLastUsedRuntime),
    enterDuringTurn: enterDuringTurnFromPreferences(normalized),
    resolvedLanguage: resolveRendererLanguage(normalized),
    revision: (previous?.revision ?? 0) + 1,
    hydrated: true,
  }
}

export function settingsPreferencesRuntimeSignature(
  snapshot: Pick<
    SettingsPreferencesSnapshot,
    'piRuntimeModelOverrides' | 'agentHarnessRuntimeCatalogs' | 'declaredChatDefaults'
  > & Partial<Pick<SettingsPreferencesSnapshot, 'chatLastUsedRuntime'>>,
): string {
  return JSON.stringify([
    snapshot.piRuntimeModelOverrides,
    snapshot.agentHarnessRuntimeCatalogs,
    snapshot.declaredChatDefaults,
    snapshot.chatLastUsedRuntime ?? null,
  ])
}

const INITIAL_SETTINGS_PREFERENCES_SNAPSHOT: SettingsPreferencesSnapshot = {
  preferences: EMPTY_PREFERENCES,
  piRuntimeModelOverrides: EMPTY_RUNTIME_MODEL_OVERRIDES,
  agentHarnessRuntimeCatalogs: {},
  agentHarnessModelCatalogs: {},
  declaredChatDefaults: null,
  chatLastUsedRuntime: parseChatLastUsedRuntimeMemory(null),
  enterDuringTurn: 'steer',
  resolvedLanguage: DEFAULT_LOCALE,
  revision: 0,
  hydrated: false,
}

type BrowserShellSettingsApi = Pick<
  Window['browserShell'],
  'getSettingsPreferences' | 'onSettingsPreferencesUpdated'
>

/**
 * The live store only needs the async read and the update subscription. The
 * extension-hosted internal pages (browser-shell-shim) expose exactly those
 * and no synchronous read, so requiring `getSettingsPreferencesSync` here
 * would leave those pages unhydrated and their renderer language stuck at
 * English. The sync read is an optional boot seed handled separately below.
 */
function getBrowserShellSettingsApi(): BrowserShellSettingsApi | null {
  if (typeof window === 'undefined') return null
  const api = window.browserShell
  if (
    typeof api?.getSettingsPreferences !== 'function' ||
    typeof api.onSettingsPreferencesUpdated !== 'function'
  ) {
    return null
  }
  return api
}

export function resolveRendererLanguage(preferences: Record<string, unknown>): SupportedLocale {
  if (isSupportedLocale(preferences.resolvedLanguage)) {
    return preferences.resolvedLanguage
  }
  const language = typeof preferences.language === 'string' ? preferences.language : undefined
  const systemLocale = typeof navigator !== 'undefined' ? navigator.language : undefined
  return resolveRadiusLocale(language, systemLocale)
}

/**
 * Synchronous boot seed. `useSyncExternalStore` reads the snapshot during
 * the first render — before any subscription or async IPC can land — so a
 * fresh webContents would otherwise paint composer identity (default
 * model/effort/permissions) from hardcoded fallbacks and visibly repaint
 * once the real payload arrives (the new-tab effort flash). Reading the
 * payload synchronously here makes the very first snapshot hydrated.
 * Only surfaces with the full contentview preload have the sync API; the
 * extension-hosted internal pages have no synchronous IPC at all and stay
 * unhydrated here — they gate composer identity on hydration instead
 * (`runtimeDefaultsReady` in use-newtab-snapshot). The async fetch +
 * subscription in startSettingsPreferencesStore still run and converge.
 */
function readInitialSettingsPreferencesSnapshot(): SettingsPreferencesSnapshot {
  if (typeof window === 'undefined') return INITIAL_SETTINGS_PREFERENCES_SNAPSHOT
  const read = window.browserShell?.getSettingsPreferencesSync
  if (typeof read !== 'function') return INITIAL_SETTINGS_PREFERENCES_SNAPSHOT
  try {
    const preferences = read()
    if (!isRecord(preferences)) return INITIAL_SETTINGS_PREFERENCES_SNAPSHOT
    applyRuntimeProviderModelsFromSettingsPreferences(preferences)
    return settingsPreferencesSnapshotFromPreferences(preferences)
  } catch {
    return INITIAL_SETTINGS_PREFERENCES_SNAPSHOT
  }
}

const initialSettingsPreferencesSnapshot = readInitialSettingsPreferencesSnapshot()
const settingsPreferencesExternalStore = createExternalStore<SettingsPreferencesSnapshot>({
  initial: initialSettingsPreferencesSnapshot,
})

let authoritativePreferences = initialSettingsPreferencesSnapshot.preferences
let pendingDefaultPermissionsMutation: PendingDeclaredChatDefaultMutation<AgentPermissionSetting> | null = null
let pendingDefaultEffortMutation: PendingDeclaredChatDefaultMutation<PiCodexIntelligenceLevel> | null = null
let nextDeclaredChatDefaultMutationId = 0
let latestDeclaredChatDefaultMutationId = 0
type PendingChatRuntimeUse = { projectPath: string | null; selection: ChatLastUsedRuntime }
/** Picks this window has sent but main has not confirmed yet, oldest first. */
let pendingChatRuntimeUses: PendingChatRuntimeUse[] = []

function publishSettingsPreferences(
  preferences: Record<string, unknown> | null | undefined,
): void {
  authoritativePreferences = normalizePreferences(preferences)
  const authoritativeDefaults = declaredChatDefaultsFromPreferences(authoritativePreferences)
  if (
    pendingDefaultPermissionsMutation &&
    authoritativeDefaults?.permissions === pendingDefaultPermissionsMutation.value
  ) {
    pendingDefaultPermissionsMutation = null
  }
  if (
    pendingDefaultEffortMutation &&
    authoritativeDefaults?.intelligenceLevel === pendingDefaultEffortMutation.value
  ) {
    pendingDefaultEffortMutation = null
  }
  const pendingDefaults: Pick<DeclaredChatDefaults, 'intelligenceLevel' | 'permissions'> = {
    ...(pendingDefaultPermissionsMutation
      ? { permissions: pendingDefaultPermissionsMutation.value }
      : {}),
    ...(pendingDefaultEffortMutation
      ? { intelligenceLevel: pendingDefaultEffortMutation.value }
      : {}),
  }
  const preferencesWithDefaults = Object.keys(pendingDefaults).length > 0
    ? preferencesWithDeclaredChatDefaults(
        authoritativePreferences,
        pendingDefaults,
      )
    : authoritativePreferences
  // Keep this window's unconfirmed picks on top of an older broadcast, so the
  // next new tab never falls back to the previous model while the IPC is in flight.
  let lastUsed = parseChatLastUsedRuntimeMemory(authoritativePreferences.chatLastUsedRuntime)
  pendingChatRuntimeUses = pendingChatRuntimeUses.filter((use) => {
    const next = recordChatLastUsedRuntime(lastUsed, use.projectPath, use.selection)
    if (next === lastUsed) return false
    lastUsed = next
    return true
  })
  const effectivePreferences = pendingChatRuntimeUses.length > 0
    ? { ...preferencesWithDefaults, chatLastUsedRuntime: lastUsed }
    : preferencesWithDefaults

  applyRuntimeProviderModelsFromSettingsPreferences(effectivePreferences)
  settingsPreferencesExternalStore.setState((previous) =>
    settingsPreferencesSnapshotFromPreferences(effectivePreferences, previous),
  )
}

function optimisticallySetDefaultChatPermissions(
  permissions: AgentPermissionSetting,
): number {
  const id = ++nextDeclaredChatDefaultMutationId
  latestDeclaredChatDefaultMutationId = id
  pendingDefaultPermissionsMutation = { id, value: permissions }
  publishSettingsPreferences(authoritativePreferences)
  return id
}

function optimisticallySetDefaultChatEffort(effort: PiCodexIntelligenceLevel): number {
  const id = ++nextDeclaredChatDefaultMutationId
  latestDeclaredChatDefaultMutationId = id
  pendingDefaultEffortMutation = { id, value: effort }
  publishSettingsPreferences(authoritativePreferences)
  return id
}

/**
 * Remember an explicit composer pick as the seed for the next new chat, in
 * this window immediately and in main for every other window and restart.
 */
function recordChatRuntimeUse(projectPath: string | null, selection: ChatLastUsedRuntime): void {
  const use: PendingChatRuntimeUse = { projectPath, selection }
  pendingChatRuntimeUses.push(use)
  publishSettingsPreferences(authoritativePreferences)
  const settle = (preferences?: Record<string, unknown> | null) => {
    pendingChatRuntimeUses = pendingChatRuntimeUses.filter((candidate) => candidate !== use)
    publishSettingsPreferences(preferences ?? authoritativePreferences)
  }
  const record = typeof window === 'undefined' ? undefined : window.browserShell?.recordChatRuntimeUse
  if (typeof record !== 'function') return
  void record({ projectPath, selection }).then(settle, () => settle())
}

function reconcileDeclaredChatDefault(
  mutationId: number,
  preferences: Record<string, unknown> | null | undefined,
): void {
  // An older IPC response must never overwrite a newer optimistic choice.
  if (mutationId < latestDeclaredChatDefaultMutationId) return
  publishSettingsPreferences(preferences)
}

function rollbackDefaultChatPermissions(mutationId: number): void {
  if (pendingDefaultPermissionsMutation?.id !== mutationId) {
    return
  }
  pendingDefaultPermissionsMutation = null
  publishSettingsPreferences(authoritativePreferences)
}

function rollbackDefaultChatEffort(mutationId: number): void {
  if (pendingDefaultEffortMutation?.id !== mutationId) {
    return
  }
  pendingDefaultEffortMutation = null
  publishSettingsPreferences(authoritativePreferences)
}

function startSettingsPreferencesStore(): () => void {
  const api = getBrowserShellSettingsApi()
  if (!api) return () => {}

  let cancelled = false
  void api
    .getSettingsPreferences()
    .then((preferences) => {
      if (!cancelled) publishSettingsPreferences(preferences)
    })
    .catch(() => {})

  const unsubscribe = api.onSettingsPreferencesUpdated((preferences) => {
    publishSettingsPreferences(preferences)
  })

  return () => {
    cancelled = true
    unsubscribe()
  }
}

let subscriberCount = 0
let stopSettingsPreferencesStore: (() => void) | null = null

export const settingsPreferencesStore = {
  getSnapshot: settingsPreferencesExternalStore.getSnapshot,
  optimisticallySetDefaultChatPermissions,
  optimisticallySetDefaultChatEffort,
  recordChatRuntimeUse,
  reconcileDefaultChatPermissions: reconcileDeclaredChatDefault,
  reconcileDefaultChatEffort: reconcileDeclaredChatDefault,
  rollbackDefaultChatPermissions,
  rollbackDefaultChatEffort,
  subscribe(listener: () => void): () => void {
    const unsubscribe = settingsPreferencesExternalStore.subscribe(listener)
    subscriberCount += 1
    if (subscriberCount === 1) {
      stopSettingsPreferencesStore = startSettingsPreferencesStore()
    }
    return () => {
      unsubscribe()
      subscriberCount = Math.max(0, subscriberCount - 1)
      if (subscriberCount === 0) {
        stopSettingsPreferencesStore?.()
        stopSettingsPreferencesStore = null
      }
    }
  },
}
