import { getSettingsImportFlow, setSettingsImportRefresh } from './import-data/runtime'
import { handleSavedDataAction, leaveSavedDataLibrary } from './saved-data-runtime'
import { isSettingsActionAvailable } from '@shared/settings/availability'
import { settingsImportSection } from '@shared/settings/import-presentation'
import { siteSearchStore } from '../navigation/site-search-store'
import { generalDownloadSession, setGeneralDownloadSettings } from './general-download-settings'
import { getSpaceDownloadSettings } from './space-download-settings'
import { applySpaceSettingsAction } from './space-settings-actions'
import { claudeOtherMacsSignIn } from './claude-other-macs-sign-in'
import { codexOtherMacsSignIn } from './codex-other-macs-sign-in'
import { cloudVmController } from '@main/features/cloud-agents/cloud-vm-controller'
import { handleSyncSettingsAction } from '@main/features/sync/sync-settings'
import { existsSync } from 'node:fs'
import { getSpaceRegistry } from '@main/features/profiles/registry/space-store'
import { basename, join } from 'node:path'

import { app, BrowserWindow, dialog, nativeImage, session, shell, type NativeImage, type Session } from 'electron'
import chokidar from 'chokidar'

import type {
  NativeSettingsAction,
  NativeSettingsActionReply,
  SettingsWindowRefreshBehavior,
  SettingsWindowShowOptions,
} from '@shared/settings/contracts'
import { applyTrafficLightPositionForLayout } from '@main/windows/browser-window-options'
import { createMacNativeSettingsBridge } from './native-settings-bridge'
import type { AppearanceSnapshot } from '@shared/appearance/contracts'
import type { ProfileSettingsActions } from './settings-runtime-core'
import { setAppearancePreference } from '@main/features/appearance/appearance-controller'

import { MacNativeSettingsPresenter } from './settings-presenter'
import { buildSettingsImportPane } from './settings-snapshot-builder'
import { getNativeSettingsPreferences, updateNativeSettingsPreferences } from './settings-preferences-store'
import { getRadiusConfig } from './radius-config'
import { setConfiguredContentBlocking } from './content-blocking-config'
import {
  broadcastSettingsPreferences,
  setNativeDefaultChatModel,
  setNativeDefaultChatEffort,
  setNativeDefaultChatPermissions,
} from './settings-preference-actions'
import {
  cacheHarnessModelCatalog,
  clearCachedHarnessModelCatalog,
  scheduleHarnessModelCatalogRefresh,
} from './harness-model-catalog-cache'
import { isAgentPermissionSetting } from '@shared/chat/agent-permission-settings'
import {
  setNativeChatAgentConnectState,
  setNativeHarnessSetupLaneConnectState,
} from './native-chat-agent-ui-state'
import {
  cancelAgentAuth,
  cancelAgentAuthForOwner,
  connectAgentAuth,
  disconnectAgentAuth,
  emitAgentAuthChanged,
  type AgentAuthConnectOptions,
  type AgentAuthFlowOwner,
} from '@main/lib/agent-auth/agent-auth-service'
import {
  signInToWorkOSAuth,
  signOutOfWorkOSAuth,
  handOffWorkOSAuthPendingEmailVerification,
} from '@main/lib/workos-auth'
import {
  ensurePiAuthFile,
  ensurePiModelsConfigFile,
  ensurePiProviderAuthConfig,
  ensurePiProviderModelsConfig,
  getPiAuthPath,
  getPiModelsPath,
  savePiProviderApiKey,
} from '@main/lib/pi/pi-auth'
import {
  getPiInferenceProviderDefinition,
  parsePiInferenceProviderId,
  type PiInferenceProviderId,
} from '@shared/pi/inference-providers'
import {
  onBrowserShellUpdateStateChanged,
  getBrowserShellUpdateState,
  runBrowserShellNativeUpdateAction,
  setBrowserShellUpdateChannel,
} from '@main/lib/updates/update-controller'
import { getNativeUpdatePresentation } from '@shared/updates/native-update-presentation'
import {
  resetAllKeybindings,
  resetKeybinding,
  setKeybindingConflictPolicy,
  setKeybindingOverride,
} from '@main/lib/keybindings/keybindings-store'
import {
  clearRuntimeManagedAgentSettings,
  ensureAgentHarnessUserExtensionRoot,
  executeRuntimeManagedAgentSettingsAction,
  getAgentHarnessSetupLane,
  getRuntimeManagedAgentAuthStatus,
  submitRuntimeManagedAgentSettings,
} from '@main/lib/agent-runtime/extensions/service.ts'
import type { BrowserShellAgentHarnessConnectResponse } from '@shared/agent-auth/contracts'
import type { BrowserShellRuntimeProvider } from '@shared/chat/contracts'
import { getProfileRegistry } from '@main/features/profiles/registry/profile-registry'
import { getProfileWindowManager } from '@main/features/profiles/window-manager/profile-window-manager'
import { openFileInRadiusTab } from '@main/lib/agent-runtime/open-path.ts'

type ElectronContentBlockingPrefsPatch = {
  enabled?: boolean
  blockAds?: boolean
  blockTrackers?: boolean
  blockCookieBanners?: boolean
}

type ElectronContentBlockingSession = Session & {
  setContentBlockingPrefs?: (prefs: ElectronContentBlockingPrefsPatch) => boolean
}

type ContentBlockingReloadWindow = BrowserWindow & {
  getBrowserTabs?: () => Array<{ id?: number; active?: boolean }>
  reloadBrowserTab?: (tabId: number, options?: Record<string, unknown>) => unknown
}

type ElectronProcess = NodeJS.Process & {
  resourcesPath?: string
}

type MacPresenterRefreshOptions = SettingsWindowRefreshBehavior

let macPresenter: MacNativeSettingsPresenter | null = null
let latestMacOptions: SettingsWindowShowOptions | undefined
let macRefreshTimer: NodeJS.Timeout | null = null
let macRefreshPreserveFocus = false
let macRefreshHarnessAuthMode: SettingsWindowRefreshBehavior['harnessAuthMode']
let activeNativeActionPreservesSettingsFocus = false
let piConfigRefreshTimer: NodeJS.Timeout | null = null
let piConfigWatcher: chokidar.FSWatcher | null = null
let radiusDialogIcon: NativeImage | null | undefined
let profileSettingsHandlers: ProfileSettingsActions | null = null

const PI_CONFIG_REFRESH_DEBOUNCE_MS = 150
const SETTINGS_AGENT_AUTH_OWNER = 'settings' satisfies AgentAuthFlowOwner

let settingsWorkOSAuthController: AbortController | null = null
const settingsAgentAuthFlowVersions = new Map<PiInferenceProviderId, number>()
const settingsHarnessOAuthFlowVersions = new Map<string, number>()
const settingsHarnessOAuthFlows = new Map<string, {
  controller: AbortController
  harnessId: string
  setupLaneId?: string
  version: number
}>()

function nextSettingsAgentAuthFlowVersion(providerId: PiInferenceProviderId): number {
  const version = (settingsAgentAuthFlowVersions.get(providerId) ?? 0) + 1
  settingsAgentAuthFlowVersions.set(providerId, version)
  return version
}

function isCurrentSettingsAgentAuthFlow(
  providerId: PiInferenceProviderId,
  version: number | null,
): boolean {
  return version === null || settingsAgentAuthFlowVersions.get(providerId) === version
}

function harnessOAuthFlowKey(harnessId: string, setupLaneId?: string): string {
  return `${harnessId}\0${setupLaneId ?? ''}`
}

function nextHarnessOAuthFlowVersion(flowKey: string): number {
  const version = (settingsHarnessOAuthFlowVersions.get(flowKey) ?? 0) + 1
  settingsHarnessOAuthFlowVersions.set(flowKey, version)
  return version
}

function isCurrentHarnessOAuthFlow(flowKey: string, version: number | null): boolean {
  return version === null || settingsHarnessOAuthFlowVersions.get(flowKey) === version
}

function isOAuthHarnessSettingsAction(action: NativeSettingsAction): action is Extract<
  NativeSettingsAction,
  { type: 'execute-harness-settings-action' }
> {
  return action.type === 'execute-harness-settings-action' && action.actionId.endsWith('.login')
}

function isOAuthCancellationError(error: unknown): boolean {
  return error instanceof Error && (
    error.name === 'AbortError'
    || /aborted|cancelled|canceled|login cancelled|login canceled/i.test(error.message)
  )
}

function cancelHarnessOAuthFlowsForHarness(
  harnessId: string,
  activeSetupLaneId?: string,
): void {
  for (const [flowKey, flow] of settingsHarnessOAuthFlows) {
    if (flow.harnessId !== harnessId || flow.setupLaneId === activeSetupLaneId) continue
    flow.controller.abort()
    nextHarnessOAuthFlowVersion(flowKey)
    settingsHarnessOAuthFlows.delete(flowKey)
    if (flow.setupLaneId) {
      setNativeHarnessSetupLaneConnectState(flow.harnessId, flow.setupLaneId, 'idle')
    }
  }
}

function cancelSettingsOAuthSignInFlows(): void {
  if (macRefreshTimer) {
    clearTimeout(macRefreshTimer)
    macRefreshTimer = null
  }
  macRefreshPreserveFocus = false
  macRefreshHarnessAuthMode = undefined
  settingsWorkOSAuthController?.abort()
  settingsWorkOSAuthController = null

  for (const flow of settingsHarnessOAuthFlows.values()) {
    flow.controller.abort()
    settingsHarnessOAuthFlowVersions.set(
      harnessOAuthFlowKey(flow.harnessId, flow.setupLaneId),
      flow.version + 1,
    )
    if (flow.setupLaneId) {
      setNativeHarnessSetupLaneConnectState(flow.harnessId, flow.setupLaneId, 'idle')
    }
  }
  settingsHarnessOAuthFlows.clear()

  for (const providerId of cancelAgentAuthForOwner(SETTINGS_AGENT_AUTH_OWNER)) {
    nextSettingsAgentAuthFlowVersion(providerId)
    setNativeChatAgentConnectState(providerId, 'idle')
  }
  claudeOtherMacsSignIn().cancel()
  codexOtherMacsSignIn().cancel()
}

function getRadiusDialogIcon(): NativeImage | undefined {
  if (radiusDialogIcon !== undefined) {
    return radiusDialogIcon ?? undefined
  }

  const resourcesPath = (process as ElectronProcess).resourcesPath
  const candidatePaths = [
    join(app.getAppPath(), 'resources', 'build', 'icons', 'radius-prod.png'),
    resourcesPath ? join(resourcesPath, 'icon.icns') : undefined,
    resourcesPath ? join(resourcesPath, 'radius-prod.png') : undefined,
  ].filter((value): value is string => Boolean(value))

  for (const iconPath of candidatePaths) {
    if (!existsSync(iconPath)) continue
    const icon = nativeImage.createFromPath(iconPath)
    if (!icon.isEmpty()) {
      radiusDialogIcon = icon.resize({ width: 64, height: 64 })
      return radiusDialogIcon
    }
  }

  radiusDialogIcon = null
  return undefined
}

function getProviderSetupDialog(providerId: string): { detail: string; message: string } {
  const provider = getPiInferenceProviderDefinition(parsePiInferenceProviderId(providerId))

  if (provider.id === 'amazon-bedrock') {
    return {
      message: 'Set up Amazon Bedrock',
      detail: [
        'Pi uses the AWS SDK credential chain for Bedrock. Configure one of:',
        '',
        'AWS_PROFILE=your-profile',
        'AWS_ACCESS_KEY_ID + AWS_SECRET_ACCESS_KEY',
        'AWS_BEARER_TOKEN_BEDROCK',
        'ECS task role environment variables',
        'AWS_WEB_IDENTITY_TOKEN_FILE for IRSA',
        '',
        'Set AWS_REGION or AWS_DEFAULT_REGION when needed, then return to Radius and choose a Bedrock model.',
      ].join('\n'),
    }
  }

  if (provider.id === 'google-vertex') {
    return {
      message: 'Use Google ADC for Vertex AI',
      detail: [
        'Google Application Default Credentials do not write Pi auth.json.',
        '',
        'Run:',
        'gcloud auth application-default login',
        '',
        'That creates Google credentials at:',
        '~/.config/gcloud/application_default_credentials.json',
        '',
        'Then set GOOGLE_CLOUD_PROJECT (or GCLOUD_PROJECT) and GOOGLE_CLOUD_LOCATION before starting Radius.',
        '',
        'For a service account, set GOOGLE_APPLICATION_CREDENTIALS to the JSON key path.',
        'Service accounts also need GOOGLE_CLOUD_PROJECT and GOOGLE_CLOUD_LOCATION.',
        '',
        `For an API key instead, use Configure API key to edit ${getPiAuthPath()}, or set GOOGLE_CLOUD_API_KEY with GOOGLE_CLOUD_PROJECT and GOOGLE_CLOUD_LOCATION.`,
      ].join('\n'),
    }
  }

  return {
    message: `Set up ${provider.label}`,
    detail: provider.overview,
  }
}

function getSettingsProfileSession(): ElectronContentBlockingSession {
  const profileId = latestMacOptions?.profileId ?? profileSettingsHandlers?.getFocusedProfileId()
  const profile = profileId ? getProfileRegistry().getProfile(profileId) : null
  return (profile ? session.fromPartition(profile.partition) : session.defaultSession) as ElectronContentBlockingSession
}

function getSettingsProfileId(): string | null {
  return latestMacOptions?.profileId ?? profileSettingsHandlers?.getFocusedProfileId() ?? null
}

function setContentBlockingPreference(
  key: keyof ElectronContentBlockingPrefsPatch,
  value: boolean,
): void {
  setConfiguredContentBlocking(getSettingsProfileId() ?? 'default', getSettingsProfileSession(), { [key]: value })
}

function reloadActiveTabsForContentBlockingProfile(): void {
  const targetProfileId = getSettingsProfileId()
  for (const window of BrowserWindow.getAllWindows() as ContentBlockingReloadWindow[]) {
    if (window.isDestroyed()) continue
    if (targetProfileId && getProfileWindowManager().getWindowProfileId(window.id) !== targetProfileId) {
      continue
    }
    for (const tab of window.getBrowserTabs?.() ?? []) {
      if (!tab.active || !Number.isFinite(tab.id)) continue
      window.reloadBrowserTab?.(Number(tab.id), { ignoreCache: true })
    }
  }
}

function notifyNoElectronSettingsWindow(): void {
  const focused = BrowserWindow.getFocusedWindow()
  void dialog
    .showMessageBox(focused ?? undefined, {
      type: 'info',
      message: 'Settings',
      detail:
        process.platform === 'darwin'
          ? 'Use the Settings panel (from the menu or toolbar).'
          : 'Settings are available on macOS in the native Settings panel.',
    })
    .catch(() => {})
}

function getMacPresenter(): MacNativeSettingsPresenter {
  if (macPresenter) {
    return macPresenter
  }

  const bridge = createMacNativeSettingsBridge()
  const unsubscribeUpdates = onBrowserShellUpdateStateChanged((state) => {
    macPresenter?.refreshUpdateState(state)
  })
  macPresenter = new MacNativeSettingsPresenter({
    bridge,
    onBridgeUnavailable: () => {
      leaveSavedDataLibrary()
      unsubscribeUpdates()
      cancelSettingsOAuthSignInFlows()
      macPresenter = null
      void stopPiConfigRefreshWatcher()
      notifyNoElectronSettingsWindow()
    },
    onAction: (action) => {
      if (action.type === 'save-search-site') {
        try {
          const store = searchSitesForProfile(action.profileId)
          store.edit(action.id, action.name, action.alias, action.template, action.enabled)
        } catch (error) {
          return { success: false, error: error instanceof Error ? error.message : 'Unable to save this site.' }
        }
        scheduleMacPresenterRefresh({ harnessAuthMode: 'cached', preserveFocus: true })
        return { success: true }
      }
      void handleMacNativeAction(action).catch((error) => {
        void handleMacNativeActionFailure(action, error)
      })
      return importEntryReply(action)
    },
    onClose: () => {
      leaveSavedDataLibrary()
      unsubscribeUpdates()
      cancelSettingsOAuthSignInFlows()
      macPresenter = null
      latestMacOptions = undefined
      void stopPiConfigRefreshWatcher()
    },
  })

  return macPresenter
}

/**
 * Native opens Bring In the moment an entry is picked, before any snapshot can
 * follow. The flow has already taken the action up to its first wait, so its
 * pane is the one to open on rather than whatever the last import left behind.
 */
function importEntryReply(action: NativeSettingsAction): NativeSettingsActionReply | undefined {
  if (action.type !== 'import-data' || (action.operation !== 'open' && action.operation !== 'source')) return undefined
  return { panes: { imports: buildSettingsImportPane() } }
}

function isPiConfigFile(filePath: string): boolean {
  const fileName = basename(filePath)
  return fileName === 'auth.json' || fileName === 'models.json' || fileName === 'config.toml'
}

function schedulePiConfigRefresh(): void {
  if (piConfigRefreshTimer) {
    clearTimeout(piConfigRefreshTimer)
  }

  piConfigRefreshTimer = setTimeout(() => {
    piConfigRefreshTimer = null
    scheduleMacPresenterRefresh()
    broadcastSettingsPreferences()
  }, PI_CONFIG_REFRESH_DEBOUNCE_MS)
}

function startPiConfigRefreshWatcher(): void {
  if (piConfigWatcher) {
    return
  }

  piConfigWatcher = chokidar.watch([
    getPiAuthPath(),
    getPiModelsPath(),
  ], {
    awaitWriteFinish: {
      pollInterval: 50,
      stabilityThreshold: PI_CONFIG_REFRESH_DEBOUNCE_MS,
    },
    disableGlobbing: true,
    ignoreInitial: true,
    persistent: false,
  })

  const onConfigChange = (filePath: string): void => {
    if (isPiConfigFile(filePath)) {
      schedulePiConfigRefresh()
    }
  }

  piConfigWatcher
    .on('add', onConfigChange)
    .on('change', onConfigChange)
    .on('unlink', onConfigChange)
    .on('error', (error) => {
      console.warn('[settings-router] Pi config watcher failed', error)
    })
}

async function stopPiConfigRefreshWatcher(): Promise<void> {
  if (piConfigRefreshTimer) {
    clearTimeout(piConfigRefreshTimer)
    piConfigRefreshTimer = null
  }

  const watcher = piConfigWatcher
  piConfigWatcher = null
  if (!watcher) return
  try {
    await watcher.close()
  } catch (error) {
    console.warn('[settings-router] failed to close Pi config watcher', error)
  }
}

function scheduleMacPresenterRefresh(options: MacPresenterRefreshOptions = {}): void {
  if (!macPresenter) {
    return
  }

  // A progress update from a long-running action opts out explicitly: it
  // repaints Settings without activating the app or raising the window over
  // whatever the user has moved on to.
  macRefreshPreserveFocus ||= options.preserveFocus === true
    || (options.preserveFocus !== false && activeNativeActionPreservesSettingsFocus)
  const requestedHarnessAuthMode = options.harnessAuthMode ?? 'refresh'
  // A cached refresh is the latency-sensitive path: it publishes preference
  // changes immediately, then the presenter follows with a full auth refresh.
  // If it is coalesced with an already-scheduled full refresh, keep the cached
  // request so an unrelated harness probe cannot hold stale controls on screen.
  if (!macRefreshHarnessAuthMode || requestedHarnessAuthMode === 'cached') {
    macRefreshHarnessAuthMode = requestedHarnessAuthMode
  }

  if (macRefreshTimer) {
    clearTimeout(macRefreshTimer)
  }

  macRefreshTimer = setTimeout(() => {
    const preserveFocus = macRefreshPreserveFocus
    const harnessAuthMode = macRefreshHarnessAuthMode
    macRefreshTimer = null
    macRefreshPreserveFocus = false
    macRefreshHarnessAuthMode = undefined
    macPresenter?.refresh(latestMacOptions, { preserveFocus, harnessAuthMode })
  }, 0)
}

/** Publishes the current Settings state now and resolves once AppKit has it.
 * Never takes focus. Used before work that will occupy the main thread. */
async function presentMacSettingsNow(): Promise<void> {
  if (!macPresenter) return
  if (macRefreshTimer) {
    clearTimeout(macRefreshTimer)
    macRefreshTimer = null
  }
  macRefreshPreserveFocus = false
  macRefreshHarnessAuthMode = undefined
  await macPresenter.refreshNow(latestMacOptions, { harnessAuthMode: 'cached' })
}

function closeMacPresenterAfterAccountSignOut(): void {
  if (macRefreshTimer) {
    clearTimeout(macRefreshTimer)
    macRefreshTimer = null
  }
  macRefreshPreserveFocus = false
  macRefreshHarnessAuthMode = undefined
  macPresenter?.close()
}

function focusMacPresenter(): void {
  if (!macPresenter) {
    return
  }
  try {
    macPresenter.focus()
  } catch (error) {
    console.warn('[settings-router] failed to refocus native settings window', error)
  }
}

function shouldPreserveSettingsFocusAfterAction(action: NativeSettingsAction): boolean {
  if (action.type === 'import-data' && action.operation === 'open-safari') return false
  // Signing in continues in the browser; canceling and signing out stay in Settings.
  if (action.type === 'claude-other-macs-sign-in') return action.operation !== 'sign-in'
  if (action.type === 'codex-other-macs-sign-in') return action.operation !== 'sign-in'
  switch (action.type) {
    case 'open-url':
    case 'connect-workos-auth':
    case 'disconnect-workos-auth':
    case 'connect-agent':
    case 'open-provider-config':
    case 'execute-harness-settings-action':
    case 'open-profile-window':
    case 'open-profile-url':
    case 'import-chrome-profile':
      return false
    default:
      return true
  }
}

function redactNativeSettingsActionForLog(action: NativeSettingsAction): NativeSettingsAction {
  if (action.type === 'set-site-alias') return { ...action, alias: '[redacted]' }
  if (action.type === 'save-search-site') return { ...action, name: '[redacted]', alias: '[redacted]', template: '[redacted]' }
  if (
    action.type !== 'save-agent-api-key' &&
    action.type !== 'submit-harness-settings'
  ) {
    return action
  }
  return {
    ...action,
    ...(action.apiKey ? { apiKey: '[redacted]' } : {}),
    ...('values' in action && action.values ? { values: Object.fromEntries(Object.keys(action.values).map((key) => [key, '[redacted]'])) } : {}),
  }
}

function setAgentHarnessActiveSetupLane(harnessId: string, setupLaneId: string): void {
  if (!harnessId || !setupLaneId) return
  updateNativeSettingsPreferences({
    agentHarnessActiveSetupLanes: {
      ...getNativeSettingsPreferences().agentHarnessActiveSetupLanes,
      [harnessId]: setupLaneId,
    },
  })
  broadcastSettingsPreferences()
}

async function handleMacNativeActionFailure(action: NativeSettingsAction, error: unknown): Promise<void> {
  console.error('[settings-router] Native settings action failed', {
    action: redactNativeSettingsActionForLog(action),
    error,
  })

  const focusedWindow = BrowserWindow.getFocusedWindow()
  await dialog.showMessageBox(focusedWindow ?? undefined, {
    type: 'warning',
    message: 'Unable to complete settings action',
    detail: error instanceof Error ? error.message : 'Please try again.',
  })

  if (macPresenter) {
    macPresenter.refresh(latestMacOptions, { preserveFocus: shouldPreserveSettingsFocusAfterAction(action) })
  }
}

type NativeSettingsAgentConnectionResult = Awaited<ReturnType<typeof connectAgentAuth>>

export function connectNativeSettingsAgent(
  agent: unknown,
  options: AgentAuthConnectOptions = {},
): Promise<NativeSettingsAgentConnectionResult> {
  const providerId = parsePiInferenceProviderId(agent)
  const provider = getPiInferenceProviderDefinition(providerId)
  const owner = options.owner ?? SETTINGS_AGENT_AUTH_OWNER
  const managesSettingsState = owner === SETTINGS_AGENT_AUTH_OWNER
  const flowVersion = managesSettingsState ? nextSettingsAgentAuthFlowVersion(providerId) : null
  if (managesSettingsState) {
    setNativeChatAgentConnectState(providerId, 'running')
    scheduleMacPresenterRefresh()
  }
  const handled = connectAgentAuth(providerId, { ...options, owner })
    .then((result) => {
      if (!isCurrentSettingsAgentAuthFlow(providerId, flowVersion)) return result
      if (managesSettingsState) {
        setNativeChatAgentConnectState(providerId, result.ok ? 'success' : 'idle')
        scheduleMacPresenterRefresh()
      }
      if (result.canceled) return result
      if (!options.suppressResultDialog) {
        const focusedWindow = BrowserWindow.getFocusedWindow()
        void dialog.showMessageBox(focusedWindow ?? undefined, {
          type: result.ok ? 'info' : 'error',
          icon: getRadiusDialogIcon(),
          message: result.ok ? `${provider.label} connected` : `${provider.label} login failed`,
          detail: result.message ?? `Complete the ${provider.label} login in your browser.`,
        }).catch(() => {})
      }
      if (managesSettingsState) {
        setTimeout(() => {
          if (!isCurrentSettingsAgentAuthFlow(providerId, flowVersion)) return
          setNativeChatAgentConnectState(providerId, 'idle')
          scheduleMacPresenterRefresh()
        }, 1500)
      }
      return result
    })
    .catch((error) => {
      if (!isCurrentSettingsAgentAuthFlow(providerId, flowVersion)) {
        return {
          ok: false,
          canceled: true,
          message: `${provider.label} login canceled.`,
        }
      }
      if (managesSettingsState) {
        setNativeChatAgentConnectState(providerId, 'idle')
        scheduleMacPresenterRefresh()
      }
      const message = error instanceof Error ? error.message : String(error)
      if (!options.suppressResultDialog) {
        const focusedWindow = BrowserWindow.getFocusedWindow()
        void dialog
          .showMessageBox(focusedWindow ?? undefined, {
            type: 'error',
            icon: getRadiusDialogIcon(),
            message: `${provider.label} login failed`,
            detail: message,
          })
          .catch(() => {})
      }
      return {
        ok: false,
        message,
      }
    })
  void handled
  return handled
}

const CHAT_HARNESS_SIGN_IN_REPLY_WAIT_MS = 4_000

/**
 * Run a harness's sign-in for chat, when a message is held because its
 * provider is not connected. It goes through the same action Settings runs, so
 * a login started here and one started in Settings share cancellation, the
 * active setup lane, the model catalog and the auth-changed broadcast.
 */
export async function connectAgentHarnessFromChat(
  provider: string,
  mode: 'sign-in' | 'check' = 'sign-in',
): Promise<BrowserShellAgentHarnessConnectResponse> {
  const runtimeProvider = provider as BrowserShellRuntimeProvider
  const config = getAgentHarnessSetupLane(runtimeProvider)?.config
  if (!config?.runtimeProvider) return { status: 'needs-settings' }
  const harnessProvider = config.runtimeProvider

  // The same lane the status feed reports. A login done outside Radius (a
  // terminal, say) changes this without any broadcast, so publish it when it
  // turns out to be connected already.
  const activeSetupLaneId = getNativeSettingsPreferences().agentHarnessActiveSetupLanes[config.id]
  const activeStatus = await getRuntimeManagedAgentAuthStatus(harnessProvider, {
    ...(activeSetupLaneId ? { setupLaneId: activeSetupLaneId } : {}),
  }).catch(() => null)
  if (activeStatus?.connected) {
    emitAgentAuthChanged()
    return { status: 'connected' }
  }
  if (mode === 'check') return { status: 'not-connected' }

  const lane = config.setupLanes.find((candidate) => candidate.primaryActionId)
  const actionId = lane?.primaryActionId
  if (!lane || !actionId) return { status: 'needs-settings' }

  const signIn = (async (): Promise<BrowserShellAgentHarnessConnectResponse> => {
    try {
      await handleMacNativeActionImpl({
        type: 'execute-harness-settings-action',
        provider: harnessProvider,
        harnessId: config.id,
        setupLaneId: lane.id,
        actionId,
      })
      // A cancelled sign-in resolves like a finished one; ask the harness.
      const status = await getRuntimeManagedAgentAuthStatus(harnessProvider, { setupLaneId: lane.id })
      return { status: status?.connected ? 'connected' : 'not-connected' }
    } catch (error) {
      console.warn('[settings-router] chat harness sign-in failed', { provider, error })
      return { status: 'error', message: error instanceof Error ? error.message : String(error) }
    }
  })()

  // Report a sign-in that settles at once (it could not start, or there was
  // nothing to do). Otherwise the user is in a browser for as long as they
  // like, and the page bridge gives a request 15 s: answer now and let the
  // auth-changed broadcast report success.
  let replyTimer: NodeJS.Timeout | undefined
  const stillRunning = new Promise<BrowserShellAgentHarnessConnectResponse>((resolve) => {
    replyTimer = setTimeout(() => resolve({ status: 'started' }), CHAT_HARNESS_SIGN_IN_REPLY_WAIT_MS)
  })
  try {
    return await Promise.race([signIn, stillRunning])
  } finally {
    clearTimeout(replyTimer)
  }
}

export function refreshSettingsPreferences(): void {
  scheduleMacPresenterRefresh({ harnessAuthMode: 'cached' })
}

async function handleMacNativeAction(action: NativeSettingsAction): Promise<void> {
  let preserveSettingsFocus = shouldPreserveSettingsFocusAfterAction(action)
  const previousPreserveSettingsFocus = activeNativeActionPreservesSettingsFocus
  activeNativeActionPreservesSettingsFocus = previousPreserveSettingsFocus || preserveSettingsFocus

  try {
    const result = await handleMacNativeActionImpl(action)
    if (result?.preserveSettingsFocus === false) preserveSettingsFocus = false
  } finally {
    activeNativeActionPreservesSettingsFocus = previousPreserveSettingsFocus
    if (preserveSettingsFocus) {
      focusMacPresenter()
    }
  }
}

function searchSitesForProfile(profileId: string) {
  const profile = getProfileRegistry().getProfile(profileId)
  if (!profile || profile.offTheRecord) throw Error('Choose a browsing profile.')
  return siteSearchStore(generalDownloadSession(profile.id).storagePath)
}

async function handleMacNativeActionImpl(action: NativeSettingsAction): Promise<void | { preserveSettingsFocus: false }> {
  if (!isSettingsActionAvailable(action)) return
  if (latestMacOptions?.section === 'saved-data' && (
    (action.type === 'select-section' && action.section !== 'saved-data') ||
    (action.type === 'open-electron-section' && action.section !== 'saved-data') ||
    action.type === 'import-data'
  )) leaveSavedDataLibrary()
  switch (action.type) {
    case 'saved-data':
      latestMacOptions = { ...latestMacOptions, section: 'saved-data' }
      await handleSavedDataAction(action, () => scheduleMacPresenterRefresh({ harnessAuthMode: 'cached' }))
      return
    case 'import-data':
      if (action.operation === 'open' || action.operation === 'source')
        latestMacOptions = { ...latestMacOptions, section: 'imports' }
      else if (action.operation === 'back')
        latestMacOptions = { ...latestMacOptions, section: settingsImportSection(getSettingsImportFlow().kind) }
      // Import progress repaints Settings many times while its action is
      // still pending. Those repaints must not each re-activate Radius.
      setSettingsImportRefresh(
        () => scheduleMacPresenterRefresh({ harnessAuthMode: 'cached', preserveFocus: false }),
        presentMacSettingsNow,
      )
      await getSettingsImportFlow().handle(action)
      if (action.operation === 'start' || action.operation === 'retry') {
        // An import can run for a while. When it ends the user may be in a
        // browser window looking at what arrived; leave them there.
        scheduleMacPresenterRefresh({ harnessAuthMode: 'cached', preserveFocus: false })
        return { preserveSettingsFocus: false }
      }
      scheduleMacPresenterRefresh({ harnessAuthMode: 'cached' })
      return
    case 'browser-sync': {
      const operation = handleSyncSettingsAction(action)
      scheduleMacPresenterRefresh({ harnessAuthMode: 'cached' })
      try { await operation } finally { scheduleMacPresenterRefresh({ harnessAuthMode: 'cached' }) }
      return
    }
    case 'remove-search-site':
    case 'set-site-alias':
    case 'set-site-enabled':
    case 'set-site-search-space': {
      const store = searchSitesForProfile(action.profileId)
      if (action.type === 'remove-search-site') store.remove(action.id)
      else if (action.type === 'set-site-search-space') store.setSpace(action.value)
      else {
        const site = store.sites.find(item => item.id === action.id)
        if (!site) throw Error('This search site no longer exists.')
        store.edit(site.id, site.name, action.type === 'set-site-alias' ? action.alias : site.alias, site.template,
          action.type === 'set-site-enabled' ? action.enabled : site.enabled)
      }
      scheduleMacPresenterRefresh({ harnessAuthMode: 'cached' })
      return
    }
    case 'set-default-download-directory':
      setGeneralDownloadSettings({ defaultDirectory: action.directory })
      scheduleMacPresenterRefresh()
      return
    case 'set-ask-download-location':
      setGeneralDownloadSettings({ promptForDownload: action.value })
      scheduleMacPresenterRefresh({ harnessAuthMode: 'cached' })
      return
    case 'open-radius-config': {
      const config = getRadiusConfig()
      config.read()
      const error = await shell.openPath(config.path)
      if (error) throw new Error(error)
      return
    }
    case 'check-for-updates':
    case 'download-update':
    case 'install-update': {
      const result = await runBrowserShellNativeUpdateAction({ expectedAction: action.type, showNativePrompt: false })
      const confirmed = action.type === 'check-for-updates' && result.ok && result.state.status === 'no-update'
      macPresenter?.refreshUpdateState(getBrowserShellUpdateState(), confirmed)
      return
    }
    case 'set-update-channel':
      // AppKit has already moved the segment. Republish even when the switch is
      // refused, so the control returns to the channel actually in use.
      if (getNativeUpdatePresentation(getBrowserShellUpdateState()).enabled) {
        await setBrowserShellUpdateChannel(action.channel, { showNativePrompt: false })
      }
      macPresenter?.refreshUpdateState(getBrowserShellUpdateState())
      return
    case 'open-url':
      await shell.openExternal(action.url)
      return
    case 'connect-workos-auth': {
      settingsWorkOSAuthController?.abort()
      const controller = new AbortController()
      settingsWorkOSAuthController = controller
      try {
        const result = await signInToWorkOSAuth(
          { screenHint: action.screenHint },
          { signal: controller.signal, surface: 'settings' },
        )
        if (controller.signal.aborted) return
        if (!result.success) {
          if (result.pendingEmailVerification) {
            // Settings has no code-entry UI; the AuthGate in the main window
            // picks this up and shows the verify-email step with the token.
            handOffWorkOSAuthPendingEmailVerification(result.pendingEmailVerification)
            return
          }
          throw new Error(result.error ?? 'Unable to start WorkOS sign-in')
        }
        scheduleMacPresenterRefresh()
      } finally {
        if (settingsWorkOSAuthController === controller) {
          settingsWorkOSAuthController = null
        }
      }
      return
    }
    case 'disconnect-workos-auth': {
      const result = await signOutOfWorkOSAuth()
      if (!result.success) {
        throw new Error(result.error ?? 'Unable to sign out')
      }
      closeMacPresenterAfterAccountSignOut()
      return
    }
    case 'open-provider-setup': {
      const setup = getProviderSetupDialog(action.agent)
      const focusedWindow = BrowserWindow.getFocusedWindow()
      await dialog.showMessageBox(focusedWindow ?? undefined, {
        type: 'info',
        icon: getRadiusDialogIcon(),
        message: setup.message,
        detail: setup.detail,
        buttons: ['OK'],
      })
      return
    }
    case 'open-provider-config': {
      const targetPath = action.target === 'models-file'
        ? action.agent
          ? await ensurePiProviderModelsConfig(action.agent)
          : await ensurePiModelsConfigFile()
        : action.target === 'auth-file'
          ? action.agent
            ? await ensurePiProviderAuthConfig(action.agent)
            : await ensurePiAuthFile()
          : ensureAgentHarnessUserExtensionRoot()
      const openError = await shell.openPath(targetPath)
      if (openError) {
        throw new Error(openError)
      }
      return
    }
    case 'update-content-blocking-preference':
      setContentBlockingPreference(action.key, action.value)
      reloadActiveTabsForContentBlockingProfile()
      scheduleMacPresenterRefresh({ harnessAuthMode: 'cached' })
      return
    case 'set-default-chat-model':
      // Writes ~/.radius/settings.toml [chat] default_model. The file watcher
      // fans the change back through the settings payload; broadcast now so
      // open surfaces and this native pane update without waiting on the
      // watcher's debounce.
      setNativeDefaultChatModel(action.model)
      return
    case 'set-default-chat-effort':
      // Writes ~/.radius/settings.toml [chat] effort. Same fan-out contract as
      // set-default-chat-model above. The menu only offers known levels, but
      // the action arrives over IPC — validate like set-default-agent-permissions so
      // a fuzzed payload can't persist junk in the hand-edited file (the
      // composer guards level changes with this same predicate).
      setNativeDefaultChatEffort(action.effort)
      return
    case 'set-default-agent-permissions':
      // Writes the shared ~/.radius/settings.toml [chat] permissions default.
      // Same fan-out contract as set-default-chat-model above.
      if (!isAgentPermissionSetting(action.permissions)) return
      setNativeDefaultChatPermissions(action.permissions)
      return
    case 'update-preference':
      if (
        action.key === 'themePreference'
        && (action.value === 'system' || action.value === 'light' || action.value === 'dark')
      ) {
        setAppearancePreference(action.value)
        return
      }
      updateNativeSettingsPreferences({ [action.key]: action.value })
      // The macOS traffic-light position is owned by AppKit, so the
      // renderer can't move it via CSS. The IPC handler in `main/
      // index.ts` re-applies the position when the renderer fires
      // `update-preferences`, but the *native* settings panel
      // (NSPreferencesPanel) goes through `handleMacNativeAction`
      // here and bypasses that handler. Re-apply on this path too
      // whenever the user toggles `tabLayout` so the lights reflow
      // immediately, in lockstep with the renderer's chrome change.
      if (action.key === 'tabLayout') {
        const next = getNativeSettingsPreferences().tabLayout
        for (const window of BrowserWindow.getAllWindows()) {
          if (window.isDestroyed()) continue
          applyTrafficLightPositionForLayout(window, next)
        }
      }
      profileSettingsHandlers?.onPreferencesChanged?.({ [action.key]: action.value })
      broadcastSettingsPreferences()
      // The preference is already committed. A fresh harness auth probe is
      // unrelated to this click and must not hold its acknowledgement.
      scheduleMacPresenterRefresh({ harnessAuthMode: 'cached' })
      return
    case 'connect-agent': {
      void connectNativeSettingsAgent(action.agent)
      return
    }
    case 'claude-other-macs-sign-in': {
      const signIn = claudeOtherMacsSignIn()
      if (action.operation === 'cancel') {
        signIn.cancel()
      } else if (action.operation === 'sign-out') {
        await signIn.signOut()
      } else {
        // The browser round trip can take minutes; Settings shows it as running meanwhile.
        const redraw = () => scheduleMacPresenterRefresh({ harnessAuthMode: 'cached' })
        void signIn.signIn({ onSaving: redraw }).then((result) => {
          scheduleMacPresenterRefresh({ harnessAuthMode: 'cached' })
          if (result.ok || result.canceled) return
          const failure = {
            type: 'error' as const,
            icon: getRadiusDialogIcon(),
            message: 'Could not sign in for other Macs',
            detail: result.message ?? 'Please try again.',
          }
          const focusedWindow = BrowserWindow.getFocusedWindow()
          void (focusedWindow ? dialog.showMessageBox(focusedWindow, failure) : dialog.showMessageBox(failure)).catch(() => {})
        })
      }
      scheduleMacPresenterRefresh({ harnessAuthMode: 'cached' })
      return
    }
    case 'codex-other-macs-sign-in': {
      const signIn = codexOtherMacsSignIn()
      if (action.operation === 'cancel') {
        signIn.cancel()
      } else if (action.operation === 'sign-out') {
        await signIn.signOut().catch(() => {})
      } else {
        // The browser round trip can take minutes; Settings shows it as running meanwhile.
        void signIn.signIn().then((result) => {
          scheduleMacPresenterRefresh({ harnessAuthMode: 'cached' })
          if (result.ok || result.canceled) return
          const failure = {
            type: 'error' as const,
            icon: getRadiusDialogIcon(),
            message: 'Could not sign Codex in for other Macs',
            detail: result.message ?? 'Please try again.',
          }
          const focusedWindow = BrowserWindow.getFocusedWindow()
          void (focusedWindow ? dialog.showMessageBox(focusedWindow, failure) : dialog.showMessageBox(failure)).catch(() => {})
        })
      }
      scheduleMacPresenterRefresh({ harnessAuthMode: 'cached' })
      return
    }
    case 'cloud-vm-action': {
      void (async () => {
        try {
          if (action.operation === 'create') {
            await cloudVmController.createVm({ name: cloudVmController.nextCloudMacName(), identityTier: 'agent_only' })
          } else if (action.operation === 'wake' && action.vmId) {
            await cloudVmController.wakeVm(action.vmId)
          } else if (action.operation === 'stop' && action.vmId) {
            await cloudVmController.stopVm(action.vmId)
          } else if (action.operation === 'delete' && action.vmId) {
            await cloudVmController.deleteVm(action.vmId)
          }
        } catch (error) {
          const failure = {
            type: 'error' as const,
            icon: getRadiusDialogIcon(),
            message: 'Cloud Mac action failed',
            detail: error instanceof Error ? error.message : String(error),
          }
          const focusedWindow = BrowserWindow.getFocusedWindow()
          void (focusedWindow ? dialog.showMessageBox(focusedWindow, failure) : dialog.showMessageBox(failure)).catch(() => {})
        } finally {
          scheduleMacPresenterRefresh({ harnessAuthMode: 'cached' })
        }
      })()
      scheduleMacPresenterRefresh({ harnessAuthMode: 'cached' })
      return
    }
    case 'cancel-agent': {
      const providerId = parsePiInferenceProviderId(action.agent)
      nextSettingsAgentAuthFlowVersion(providerId)
      cancelAgentAuth(providerId, SETTINGS_AGENT_AUTH_OWNER)
      setNativeChatAgentConnectState(providerId, 'idle')
      scheduleMacPresenterRefresh()
      return
    }
    case 'disconnect-agent': {
      void disconnectAgentAuth(parsePiInferenceProviderId(action.agent))
        .catch(() => {})
        .finally(() => {
          scheduleMacPresenterRefresh()
        })
      return
    }
    case 'save-agent-api-key': {
      console.info('[settings-router:api-key] save-agent-api-key start', {
        agent: action.agent,
        hasApiKey: action.apiKey.trim().length > 0,
      })
      await savePiProviderApiKey(parsePiInferenceProviderId(action.agent), action.apiKey)
      console.info('[settings-router:api-key] save-agent-api-key complete', {
        agent: action.agent,
      })
      scheduleMacPresenterRefresh()
      return
    }
    case 'set-harness-active-setup-lane': {
      cancelHarnessOAuthFlowsForHarness(action.harnessId, action.setupLaneId)
      setAgentHarnessActiveSetupLane(action.harnessId, action.setupLaneId)
      scheduleMacPresenterRefresh({ harnessAuthMode: 'cached' })
      scheduleHarnessModelCatalogRefresh()
      return
    }
    case 'submit-harness-settings': {
      const apiKey = typeof action.values?.apiKey === 'string'
        ? action.values.apiKey
        : typeof action.apiKey === 'string'
          ? action.apiKey
          : undefined
      console.info('[settings-router:api-key] submit-harness-settings start', {
        provider: action.provider,
        harnessId: action.harnessId,
        setupLaneId: action.setupLaneId,
        hasValues: Boolean(action.values),
        hasApiKey: typeof apiKey === 'string' && apiKey.trim().length > 0,
      })
      const result = await submitRuntimeManagedAgentSettings(action.provider, {
        setupLaneId: action.setupLaneId,
        values: action.values ?? (action.apiKey ? { apiKey: action.apiKey } : {}),
      })
      console.info('[settings-router:api-key] submit-harness-settings complete', {
        provider: action.provider,
        harnessId: action.harnessId,
        setupLaneId: action.setupLaneId,
        hasModelCatalog: Boolean(result?.modelCatalog),
      })
      setAgentHarnessActiveSetupLane(action.harnessId, action.setupLaneId)
      if (result) cacheHarnessModelCatalog(result.modelCatalog)
      emitAgentAuthChanged()
      scheduleMacPresenterRefresh()
      return
    }
    case 'clear-harness-settings': {
      await clearRuntimeManagedAgentSettings(action.provider, {
        setupLaneId: action.setupLaneId,
      })
      clearCachedHarnessModelCatalog(
        action.provider,
        getAgentHarnessSetupLane(action.provider, action.setupLaneId)?.lane.credentialSource,
      )
      emitAgentAuthChanged()
      scheduleMacPresenterRefresh()
      return
    }
    case 'execute-harness-settings-action': {
      const targetProfileId = getSettingsProfileId() ?? getProfileRegistry().getDefaultProfileId()
      const openUrlInProfile = profileSettingsHandlers?.openUrlInProfile
      const flowKey = harnessOAuthFlowKey(action.harnessId, action.setupLaneId)
      const controller = isOAuthHarnessSettingsAction(action) ? new AbortController() : null
      let flowVersion: number | null = null
      if (controller) {
        flowVersion = nextHarnessOAuthFlowVersion(flowKey)
        settingsHarnessOAuthFlows.get(flowKey)?.controller.abort()
        settingsHarnessOAuthFlows.set(flowKey, {
          controller,
          harnessId: action.harnessId,
          setupLaneId: action.setupLaneId,
          version: flowVersion,
        })
      }
      if (action.setupLaneId) {
        setNativeHarnessSetupLaneConnectState(action.harnessId, action.setupLaneId, 'running')
        scheduleMacPresenterRefresh()
      }
      try {
        const result = await executeRuntimeManagedAgentSettingsAction(action.provider, {
          setupLaneId: action.setupLaneId,
          actionId: action.actionId,
          signal: controller?.signal,
        })
        if (controller?.signal.aborted || !isCurrentHarnessOAuthFlow(flowKey, flowVersion)) return
        if (result?.openFilePath !== undefined) {
          if (!targetProfileId || !openUrlInProfile) {
            throw new Error('No Radius profile is available to open the settings file.')
          }
          await openFileInRadiusTab(result.openFilePath, (url) => openUrlInProfile(targetProfileId, url))
        }
        if (action.setupLaneId) {
          setNativeHarnessSetupLaneConnectState(action.harnessId, action.setupLaneId, 'success')
          setAgentHarnessActiveSetupLane(action.harnessId, action.setupLaneId)
          setTimeout(() => {
            if (!isCurrentHarnessOAuthFlow(flowKey, flowVersion)) return
            setNativeHarnessSetupLaneConnectState(action.harnessId, action.setupLaneId, 'idle')
            scheduleMacPresenterRefresh()
          }, 1500)
        }
        if (result) cacheHarnessModelCatalog(result.modelCatalog)
        emitAgentAuthChanged()
        scheduleMacPresenterRefresh()
      } catch (error) {
        if (action.setupLaneId && isCurrentHarnessOAuthFlow(flowKey, flowVersion)) {
          setNativeHarnessSetupLaneConnectState(action.harnessId, action.setupLaneId, 'idle')
          scheduleMacPresenterRefresh()
        }
        if (controller?.signal.aborted || isOAuthCancellationError(error)) return
        throw error
      } finally {
        if (controller && settingsHarnessOAuthFlows.get(flowKey)?.controller === controller) {
          settingsHarnessOAuthFlows.delete(flowKey)
        }
      }
      return
    }
    case 'connect-github': {
      // Stubbed: would perform GitHub OAuth via gh CLI
      const focusedWindow = BrowserWindow.getFocusedWindow()
      void dialog.showMessageBox(focusedWindow ?? undefined, {
        type: 'info',
        message: 'Connect GitHub',
        detail: 'GitHub connection is not yet implemented in the browser shell.',
      }).catch(() => {})
      scheduleMacPresenterRefresh()
      return
    }
    case 'disconnect-github': {
      // Stubbed: would perform GitHub logout
      const focusedWindow = BrowserWindow.getFocusedWindow()
      void dialog.showMessageBox(focusedWindow ?? undefined, {
        type: 'info',
        message: 'Disconnect GitHub',
        detail: 'GitHub disconnection is not yet implemented in the browser shell.',
      }).catch(() => {})
      scheduleMacPresenterRefresh()
      return
    }
    case 'reset-preference': {
      const defaults: Record<string, string | number | boolean | null | string[]> = {
        defaultCloneDirectory: '',
        devServerPort: null,
        enabledCursorModels: [],
      }
      updateNativeSettingsPreferences({ [action.key]: defaults[action.key] })
      broadcastSettingsPreferences()
      scheduleMacPresenterRefresh()
      return
    }
    case 'select-directory': {
      const activeWindow = BrowserWindow.getFocusedWindow()
      const result = activeWindow
        ? await dialog.showOpenDialog(activeWindow, {
            title: 'Choose Directory',
            buttonLabel: 'Select',
            properties: ['openDirectory', 'createDirectory'],
          })
        : await dialog.showOpenDialog({
            title: 'Choose Directory',
            buttonLabel: 'Select',
            properties: ['openDirectory', 'createDirectory'],
          })
      if (!result.canceled && result.filePaths[0]) {
        updateNativeSettingsPreferences({ [action.key]: result.filePaths[0] })
        broadcastSettingsPreferences()
        scheduleMacPresenterRefresh()
      }
      return
    }
    case 'select-section':
      if (latestMacOptions?.section === 'imports' && action.section !== 'imports')
        getSettingsImportFlow().leave()
      latestMacOptions = { ...latestMacOptions, section: action.section }
      return
    case 'open-electron-section': {
      latestMacOptions = { ...latestMacOptions, section: action.section }
      scheduleMacPresenterRefresh()
      return
    }
    case 'open-profile-window':
      profileSettingsHandlers?.openProfileWindow(action.profileId)
      latestMacOptions = { ...latestMacOptions, profileId: action.profileId, section: 'profiles' }
      scheduleMacPresenterRefresh()
      return
    case 'open-profile-url': {
      const targetProfileId = action.profileId
        ?? latestMacOptions?.profileId
        ?? profileSettingsHandlers?.getFocusedProfileId()
        ?? undefined
      if (!targetProfileId) {
        return
      }
      await profileSettingsHandlers?.openUrlInProfile?.(targetProfileId, action.url)
      latestMacOptions = { ...latestMacOptions, profileId: targetProfileId }
      return
    }
    case 'set-keybinding':
      setKeybindingOverride(action.commandId, action.accelerator)
      latestMacOptions = { ...latestMacOptions, section: 'shortcuts' }
      scheduleMacPresenterRefresh()
      return
    case 'reset-keybinding':
      resetKeybinding(action.commandId)
      latestMacOptions = { ...latestMacOptions, section: 'shortcuts' }
      scheduleMacPresenterRefresh()
      return
    case 'reset-all-keybindings':
      resetAllKeybindings()
      latestMacOptions = { ...latestMacOptions, section: 'shortcuts' }
      scheduleMacPresenterRefresh()
      return
    case 'set-keybinding-conflict-policy':
      setKeybindingConflictPolicy(action.commandId, action.policy)
      latestMacOptions = { ...latestMacOptions, section: 'shortcuts' }
      scheduleMacPresenterRefresh()
      return
    case 'create-space':
    case 'update-space':
    case 'preview-space-look':
    case 'reorder-spaces': {
      const result = applySpaceSettingsAction(action, getSpaceRegistry())
      if (result === 'preview') { profileSettingsHandlers?.onSpaceLookPreview?.(); return }
      if (action.type === 'create-space') broadcastSettingsPreferences()
      profileSettingsHandlers?.onSpacesChanged?.()
      latestMacOptions = { ...latestMacOptions, section: 'spaces' }
      scheduleMacPresenterRefresh()
      return
    }
    case 'set-space-download-directory':
      if (!getSpaceRegistry().get(action.spaceId)) throw new Error('The selected Space no longer exists.')
      getSpaceDownloadSettings().set(action.spaceId, action.directory)
      scheduleMacPresenterRefresh()
      return
    case 'set-space-profile':
      if (!profileSettingsHandlers?.setSpaceProfile) throw new Error('Space sign-in selection is unavailable.')
      await profileSettingsHandlers.setSpaceProfile(action.spaceId, action.profileId)
      profileSettingsHandlers.onSpacesChanged?.()
      scheduleMacPresenterRefresh()
      return
    case 'delete-space':
      if (!profileSettingsHandlers?.deleteSpace) throw new Error('Space deletion is unavailable.')
      await profileSettingsHandlers.deleteSpace(action.spaceId)
      profileSettingsHandlers.onSpacesChanged?.()
      scheduleMacPresenterRefresh()
      return
    case 'open-space':
      await profileSettingsHandlers?.openSpace?.(action.spaceId, action.sourceWindowId ?? latestMacOptions?.sourceWindowId)
      return
    case 'create-profile':
      latestMacOptions = {
        ...latestMacOptions,
        profileId: await profileSettingsHandlers?.createProfile?.(action.name, action.sourceWindowId)
          ?? profileSettingsHandlers?.getFocusedProfileId()
          ?? latestMacOptions?.profileId,
        section: 'profiles',
      }
      scheduleMacPresenterRefresh()
      return
    case 'rename-profile':
      latestMacOptions = {
        ...latestMacOptions,
        profileId: await profileSettingsHandlers?.renameProfile?.(action.profileId, action.name)
          ?? action.profileId,
        section: 'profiles',
      }
      scheduleMacPresenterRefresh()
      return
    case 'delete-profile':
      latestMacOptions = {
        ...latestMacOptions,
        profileId: await profileSettingsHandlers?.deleteProfile?.(action.profileId)
          ?? profileSettingsHandlers?.getFocusedProfileId()
          ?? undefined,
        section: 'profiles',
      }
      scheduleMacPresenterRefresh()
      return
    case 'set-default-profile':
      latestMacOptions = {
        ...latestMacOptions,
        profileId: await profileSettingsHandlers?.setDefaultProfile?.(action.profileId)
          ?? action.profileId,
        section: 'profiles',
      }
      scheduleMacPresenterRefresh()
      return
    case 'set-profile-color':
      latestMacOptions = {
        ...latestMacOptions,
        profileId: await profileSettingsHandlers?.setProfileColor?.(action.profileId, action.color)
          ?? action.profileId,
        section: 'profiles',
      }
      scheduleMacPresenterRefresh()
      return
    case 'import-chrome-profile':
      await profileSettingsHandlers?.importChromeProfile?.()
      latestMacOptions = {
        ...latestMacOptions,
        profileId: profileSettingsHandlers?.getFocusedProfileId() ?? latestMacOptions?.profileId,
        section: 'profiles',
      }
      scheduleMacPresenterRefresh({ harnessAuthMode: 'cached' })
      return
    case 'noop':
    default:
      return
  }
}

export function updateNativeSettingsAppearance(snapshot: AppearanceSnapshot): boolean {
  return createMacNativeSettingsBridge().updateAppearance(snapshot)
}

export async function setSpaceProfileFromMenu(spaceId: string, profileId: string): Promise<void> {
  await handleMacNativeAction({ type: 'set-space-profile', spaceId, profileId })
}

export function openSettingsWindow(options?: SettingsWindowShowOptions): unknown {
  if (process.platform !== 'darwin') {
    notifyNoElectronSettingsWindow()
    return undefined
  }

  latestMacOptions = {
    ...options,
    profileId: options?.profileId ?? profileSettingsHandlers?.getFocusedProfileId() ?? undefined,
  }

  const bridge = createMacNativeSettingsBridge()
  if (!bridge.isAvailable()) {
    notifyNoElectronSettingsWindow()
    return undefined
  }

  startPiConfigRefreshWatcher()
  return getMacPresenter().show(latestMacOptions)
}

export function refreshSettingsWindow(options?: SettingsWindowShowOptions): unknown {
  if (process.platform !== 'darwin' || !macPresenter) {
    return undefined
  }

  // Background config refreshes can have no focused BrowserWindow while the
  // native Settings panel is key. Do not discard its profile-scoped target.
  latestMacOptions = options
    ? { ...latestMacOptions, ...options, profileId: options.profileId ?? latestMacOptions?.profileId }
    : latestMacOptions

  const bridge = createMacNativeSettingsBridge()
  if (!bridge.isAvailable()) {
    return undefined
  }

  startPiConfigRefreshWatcher()
  return getMacPresenter().refresh(latestMacOptions)
}

export function focusSettingsWindow(): void {
  if (process.platform !== 'darwin') {
    return
  }

  const bridge = createMacNativeSettingsBridge()
  if (!bridge.isAvailable()) {
    return
  }

  getMacPresenter().focus()
}

export function closeSettingsWindow(): void {
  if (process.platform !== 'darwin') {
    return
  }

  const bridge = createMacNativeSettingsBridge()
  if (!bridge.isAvailable()) {
    return
  }

  cancelSettingsOAuthSignInFlows()
  getMacPresenter().close()
  void stopPiConfigRefreshWatcher()
}

/** Refresh an open Sync pane without opening settings or probing agent credentials. */
export function refreshSyncSettingsWindow(): void {
  if (!macPresenter || latestMacOptions?.section !== 'sync') return
  scheduleMacPresenterRefresh({ harnessAuthMode: 'cached' })
}

export async function shutdownSettingsRouter(): Promise<void> {
  if (macRefreshTimer) {
    clearTimeout(macRefreshTimer)
    macRefreshTimer = null
  }

  latestMacOptions = undefined
  cancelSettingsOAuthSignInFlows()
  const presenter = macPresenter
  macPresenter = null

  try {
    presenter?.close()
  } catch (error) {
    console.warn('[settings-router] Native settings presenter failed to close', error)
  }

  await stopPiConfigRefreshWatcher()
}

export function configureProfileSettingsActions(handlers: ProfileSettingsActions): void {
  profileSettingsHandlers = handlers
}
