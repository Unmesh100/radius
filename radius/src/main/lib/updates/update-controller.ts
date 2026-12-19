import { observeOperation } from '@main/lib/observability/operation'
import { withSentryMain } from '@main/lib/observability/sentry-runtime'
import { resolveActiveScopedVmClaims } from '@main/lib/workos-auth/scoped-vm-session'
import { mayInstallAutomatically, AUTOMATIC_UPDATE_IDLE_SECONDS } from '@main/features/settings/general-runtime-policy'
import { app, BrowserWindow, dialog, ipcMain, powerMonitor } from 'electron'
import { createRequire } from 'node:module'

import {
  normalizeReleaseKitSelectableUpdateChannel,
  releaseKitChannelLabel,
  releaseKitSelectableUpdateChannels,
  type DesktopUpdateChannel,
} from '@sandbox-technologies/release-kit/desktop'
import {
  createReleaseKitElectronProductUpdates,
  truncateReleaseKitElectronUpdateDetail,
  type ReleaseKitElectronUpdatePromptOptions,
  type ReleaseKitElectronUpdateState,
} from '@sandbox-technologies/release-kit/electron'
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
import {
  getNativeSettingsPreferences,
  getNativeSettingsPreferenceOverrides,
  updateNativeSettingsPreferences,
} from '@main/features/settings/settings-preferences-store'
import { getRadiusBrowserBuildMetadata } from '@main/lib/build-metadata'
import { telemetryDisabled } from '@main/lib/observability/telemetry-switch'
import { getInstallId } from '@main/lib/install-id'
import { radiusReleaseKitProduct } from './release-kit-product'
import { syncUpdateProgressWindow } from './update-progress-window'
import { getNativeUpdatePresentation, type NativeUpdateAction } from '@shared/updates/native-update-presentation'

let autoUpdater: typeof import('electron-updater')['autoUpdater'] | undefined
let loadedUpdates: ReturnType<typeof createReleaseKitElectronProductUpdates> | undefined
let updaterInitialization: 'unloaded' | 'loading' | 'loaded' | 'failed' = 'unloaded'
let updaterInitializationError: unknown
let updaterStarted = false
let updaterDisposed = false
let automaticTimer: ReturnType<typeof setInterval> | undefined

let registered = false
const stateListeners = new Set<(state: BrowserShellUpdateState) => void>()
let nativeUpdateActionInFlight: Promise<BrowserShellUpdateActionResult> | null = null
let nativeUpdatePromptInFlight: Promise<void> | null = null
let activeNativeUpdatePromptKey: string | null = null
let devForceUpdateButtonVisible = false
let devUpdateProgressPreviewTimers: Array<ReturnType<typeof setTimeout>> = []
let pendingPassiveNativeUpdatePrompt: {
  state: BrowserShellUpdateState
  options: ReleaseKitElectronUpdatePromptOptions
} | null = null
let passiveNativeUpdatePromptFocusListenerRegistered = false
const dismissedNativeUpdatePrompts = new Set<string>()
// Update checks report the install to Release Kit, so the telemetry switch
// turns them off along with Sentry and product analytics.
// The Release Kit product currently declares macOS feeds only. Keep the
// auto-updater disabled on Windows/Linux until signed Windows packaging ships.
const updatesSupportedOnPlatform = process.platform === 'darwin'
const buildMetadata = telemetryDisabled() || !updatesSupportedOnPlatform
  ? { ...getRadiusBrowserBuildMetadata(), updateChecksEnabled: false }
  : getRadiusBrowserBuildMetadata()
const updateDebugLoggingEnabled =
  process.env.RADIUS_BROWSER_DEBUG_UPDATES === '1' ||
  process.env.RELEASE_KIT_DEBUG_UPDATES === '1'
type UpdateRestartWindowCloseGuardDisarm = () => void
type UpdateRestartWindowCloseGuardArm = () => UpdateRestartWindowCloseGuardDisarm
let beforeInstallBrowserShellUpdate: ((targetVersion?: string) => Promise<boolean | void> | boolean | void) | null = null
let cancelInstallBrowserShellUpdate: (() => void) | null = null
let updateRestartPrepared = false
let updateInstallInFlight: Promise<BrowserShellUpdateActionResult> | null = null
let armUpdateRestartWindowCloseGuard: UpdateRestartWindowCloseGuardArm | null = null
let disarmUpdateRestartWindowCloseGuard: UpdateRestartWindowCloseGuardDisarm | null = null
let closeWindowsBeforeBrowserShellUpdateInstall: (() => Promise<boolean>) | null = null
// Intent belongs to an operation, not the last caller or the SDK's `manual`
// hint (the SDK also uses that hint for automatic download failures).
let downloadRequest: {
  userInitiated: boolean
  result: Promise<BrowserShellUpdateActionResult>
} | null = null
let explicitCheckRequests = 0
let installPresentationRequest: { userInitiated: boolean } | null = null
const explicitInstallErrors = new WeakSet<ReleaseKitElectronUpdateState>()

function syncUpdateProgressPresentation(next: BrowserShellUpdateState): void {
  syncUpdateProgressWindow(next, {
    showProgress: downloadRequest?.userInitiated === true ||
      (next.status === 'installing' && installPresentationRequest?.userInitiated === true) || next.forced === true,
  })
}

function logRadiusUpdateDebug(message: string, metadata?: unknown): void {
  if (!updateDebugLoggingEnabled) return
  console.info(message, metadata)
}

function withRadiusUpdateState(next: ReleaseKitElectronUpdateState): ReleaseKitElectronUpdateState & BrowserShellUpdateState {
  return {
    ...next,
    dev: {
      forceUpdateButtonVisible: devForceUpdateButtonVisible,
    },
  }
}

function broadcastState(next: BrowserShellUpdateState): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) continue
    const { webContents } = window
    if (webContents.isDestroyed() || webContents.isCrashed()) continue
    try {
      webContents.send(UPDATE_STATE_EVENT, next)
    } catch (error) {
      console.warn('[updates] Failed to broadcast update state:', error)
    }
  }
}

function disarmUpdateRestartWindowCloseGuardIfArmed(): void {
  disarmUpdateRestartWindowCloseGuard?.()
  disarmUpdateRestartWindowCloseGuard = null
}

function cancelPreparedBrowserShellUpdate(): void {
  updateRestartPrepared = false
  disarmUpdateRestartWindowCloseGuardIfArmed()
  try {
    cancelInstallBrowserShellUpdate?.()
  } catch (error) {
    console.warn('[updates] Failed to cancel browser session restore after install:', error)
  }
}

/** Settle a native close/unload veto without discarding the downloaded update. */
export function cancelBrowserShellUpdateRestart(): void {
  if (!updateRestartPrepared && !disarmUpdateRestartWindowCloseGuard) return
  // The SDK's state callback clears the restore intent and close guard. Keep
  // explicit cleanup for an already-settled attempt, too.
  loadedUpdates?.cancelInstallForWindowClose()
  if (updateRestartPrepared || disarmUpdateRestartWindowCloseGuard) {
    cancelPreparedBrowserShellUpdate()
  }
}

function shouldDisarmUpdateRestartWindowCloseGuard(next: BrowserShellUpdateState): boolean {
  // Checks can change the display status while an accepted install is pending.
  return next.installInProgress !== true
}

let automaticDownloadAttempt: string | null = null

function syncControllerState(next: ReleaseKitElectronUpdateState): BrowserShellUpdateState {
  // Observe check transitions directly: a fast check can finish between timer ticks.
  if (next.status === 'checking') automaticDownloadAttempt = null
  const previousStatus = typeof state === 'undefined' ? undefined : state.status
  state = withRadiusUpdateState(next)
  if (previousStatus !== state.status) {
    try { withSentryMain(Sentry => Sentry.logger.info('update.state_changed', { previousStatus, status: state.status, runningVersion: app.getVersion() })) } catch { /* Diagnostics cannot interrupt the updater. */ }
  }
  if (
    (updateRestartPrepared || disarmUpdateRestartWindowCloseGuard) &&
    shouldDisarmUpdateRestartWindowCloseGuard(state)
  ) {
    cancelPreparedBrowserShellUpdate()
  }
  if (app.isReady() && autoUpdater) autoUpdater.autoInstallOnAppQuit = getNativeSettingsPreferences().updateAutomatically
  syncUpdateProgressPresentation(state)
  broadcastState(state)
  for (const listener of stateListeners) {
    try {
      listener(state)
    } catch (error) {
      console.warn('[updates] Native update state listener failed:', error)
    }
  }
  return state
}

// State and channel reads are part of native chrome boot. Construct the updater
// only on a command or explicit start after native window restoration.
// Loading is synchronous so no pending initialization can outlive quit or race
// restart preparation. Preserve SDK startup/ShipIt cleanup even on disabled builds.
function getReleaseKitUpdates(): ReturnType<typeof createReleaseKitElectronProductUpdates> {
  if (updaterDisposed) throw new Error('Updater is disposed')
  if (updaterInitialization === 'failed') throw updaterInitializationError
  if (loadedUpdates) return loadedUpdates
  if (updaterInitialization === 'loading') throw new Error('Reentrant updater initialization')
  updaterInitialization = 'loading'
  try {
    autoUpdater = (createRequire(import.meta.url)('electron-updater') as typeof import('electron-updater')).autoUpdater
    const updates = createReleaseKitElectronProductUpdates(radiusReleaseKitProduct, {
      checkIntervalMs: 60 * 60 * 1000,
      app,
      autoUpdater,
      // Without a registered closer the updater closes the windows itself.
      closeWindowsBeforeInstall: () => closeWindowsBeforeBrowserShellUpdateInstall?.() ?? true,
      state: {
        buildMetadata,
        currentVersion: () => app.getVersion(),
        getInstallId,
        platform: process.platform,
        arch: process.arch,
      },
      preferences: {
        getChannel: () => {
          const channel = getNativeSettingsPreferenceOverrides().updateChannel
          logRadiusUpdateDebug('[radius updates debug] preferred channel read', {
            preferredChannel: channel ?? null,
            buildReleaseChannel: buildMetadata.releaseChannel,
            buildReleaseLane: buildMetadata.releaseLane,
            currentVersion: app.getVersion(),
          })
          return channel
        },
        setChannel: (channel) => {
          logRadiusUpdateDebug('[radius updates debug] preferred channel write', {
            channel,
            buildReleaseChannel: buildMetadata.releaseChannel,
            buildReleaseLane: buildMetadata.releaseLane,
            currentVersion: app.getVersion(),
          })
          updateNativeSettingsPreferences({ updateChannel: channel })
        },
      },
      userContext: () => {
        return {
          userId: getInstallId(),
          userEmail: null,
        }
      },
      ui: {
        onPrompt: (next, options) => {
          // Optional results belong to their caller; background transfers stay silent.
          const forced = next.forced === true || next.status === 'forced-update-required'
          if (explicitInstallErrors.delete(next)) {
            maybeShowNativeUpdatePrompt(withRadiusUpdateState(next), { manual: true })
            return
          }
          if (!forced && (options?.manual || downloadRequest || explicitCheckRequests)) return
          maybeShowNativeUpdatePrompt(withRadiusUpdateState(next), options)
        },
      },
      onState: syncControllerState,
      logger: console,
    })
    state = withRadiusUpdateState(updates.getState())
    loadedUpdates = updates
    updaterInitialization = 'loaded'
    return loadedUpdates
  } catch (error) {
    updaterInitialization = 'failed'
    updaterInitializationError = error
    throw error
  }
}

const initialChannel = normalizeReleaseKitSelectableUpdateChannel(
  getNativeSettingsPreferenceOverrides().updateChannel,
  { appConfig: radiusReleaseKitProduct.appConfig, releaseChannel: buildMetadata.releaseChannel, fallback: buildMetadata.releaseChannel },
)
let state = withRadiusUpdateState({
  status: 'idle',
  installInProgress: false,
  currentVersion: app.getVersion(),
  buildMetadata,
  updateChecksEnabled: buildMetadata.updateChecksEnabled,
  channel: initialChannel,
  requestedChannel: initialChannel,
  canDownload: false,
  canInstall: false,
})

function truncateUpdateDetail(value: string): string {
  return truncateReleaseKitElectronUpdateDetail(value)
}

type NativeUpdatePromptPresentation = {
  parent: BrowserWindow | undefined
  shouldShow: boolean
  shouldActivateApp: boolean
}

function getNativeDialogParent(options: { allowVisibleFallback?: boolean } = {}): BrowserWindow | undefined {
  const focused = BrowserWindow.getFocusedWindow()
  if (focused && !focused.isDestroyed()) return focused
  if (options.allowVisibleFallback === false) return undefined
  return BrowserWindow.getAllWindows().find((window) => !window.isDestroyed() && window.isVisible())
}

function resolveNativeUpdatePromptPresentation(options: { activateApp: boolean }): NativeUpdatePromptPresentation {
  const parent = getNativeDialogParent({ allowVisibleFallback: options.activateApp })
  if (!parent && !options.activateApp) {
    return { parent, shouldShow: false, shouldActivateApp: false }
  }
  return { parent, shouldShow: true, shouldActivateApp: options.activateApp }
}

function flushPendingPassiveNativeUpdatePrompt(): void {
  if (!pendingPassiveNativeUpdatePrompt) return
  if (!getNativeDialogParent({ allowVisibleFallback: false })) return
  if (nativeUpdatePromptInFlight) {
    setTimeout(flushPendingPassiveNativeUpdatePrompt, 0)
    return
  }

  const pending = pendingPassiveNativeUpdatePrompt
  pendingPassiveNativeUpdatePrompt = null
  maybeShowNativeUpdatePrompt(pending.state, pending.options)
}

function deferPassiveNativeUpdatePrompt(
  nextState: BrowserShellUpdateState,
  options: ReleaseKitElectronUpdatePromptOptions,
): void {
  pendingPassiveNativeUpdatePrompt = { state: nextState, options }

  if (passiveNativeUpdatePromptFocusListenerRegistered) return
  passiveNativeUpdatePromptFocusListenerRegistered = true
  app.on('browser-window-focus', flushPendingPassiveNativeUpdatePrompt)
}

function focusNativeDialogParent(parent: BrowserWindow | undefined): void {
  try {
    if (parent && !parent.isDestroyed()) {
      if (parent.isMinimized()) parent.restore()
      parent.show()
      parent.focus()
    }
    app.focus({ steal: true })
  } catch {
    // Focusing is best-effort; the native dialog will still be shown.
  }
}

function buildUpdateDialogDetail(nextState: BrowserShellUpdateState): string {
  const parts = [
    nextState.forceReason,
    nextState.message,
    nextState.version ? `Version ${nextState.version} is available.` : undefined,
    nextState.releaseNotes ? `\nRelease notes:\n${nextState.releaseNotes}` : undefined,
  ].filter((part): part is string => Boolean(part?.trim()))

  return truncateUpdateDetail(parts.join('\n\n') || 'A new version is available.')
}

function showNativeUpdatePrompt(
  key: string,
  options: {
    forced?: boolean
    allowDismiss?: boolean
    show: () => Promise<boolean | void>
  },
): void {
  if (nativeUpdatePromptInFlight || activeNativeUpdatePromptKey === key) return
  if (options.allowDismiss !== false && dismissedNativeUpdatePrompts.has(key)) return

  activeNativeUpdatePromptKey = key
  nativeUpdatePromptInFlight = (async () => {
    const dismissed = await options.show()
    if (dismissed && !options.forced) {
      dismissedNativeUpdatePrompts.add(key)
    }
  })()
    .catch((error) => {
      console.warn('[updates] Native update prompt failed:', error)
    })
    .finally(() => {
      nativeUpdatePromptInFlight = null
      activeNativeUpdatePromptKey = null
    })
}

function maybeShowNativeUpdatePrompt(
  nextState: BrowserShellUpdateState,
  options: ReleaseKitElectronUpdatePromptOptions = {},
): void {
  if (!app.isReady()) return
  // Ephemeral Cloud Mac VMs are managed by golden images; never pop passive update dialogs there.
  if (!options.manual && resolveActiveScopedVmClaims()) return

  const forced = nextState.status === 'forced-update-required' || nextState.forced === true
  if (!forced && !options.manual && getNativeSettingsPreferences().updateAutomatically) return
  const versionKey = nextState.version ?? nextState.status

  if (nextState.status === 'no-update' && options.manual) {
    showNativeUpdatePrompt(`no-update:${nextState.currentVersion}:${nextState.channel}`, {
      allowDismiss: false,
      show: async () => {
        const presentation = resolveNativeUpdatePromptPresentation({ activateApp: true })
        focusNativeDialogParent(presentation.parent)
        await dialog.showMessageBox(presentation.parent, {
          type: 'info',
          message: 'Radius is up to date',
          detail: `You are running version ${nextState.currentVersion} on the ${nextState.channel} channel.`,
          buttons: ['OK'],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        })
      },
    })
    return
  }

  if (nextState.status === 'error' && (options.manual || forced)) {
    showNativeUpdatePrompt(`error:${versionKey}:${nextState.error ?? nextState.message ?? 'unknown'}`, {
      forced,
      allowDismiss: false,
      show: async () => {
        const presentation = resolveNativeUpdatePromptPresentation({ activateApp: true })
        focusNativeDialogParent(presentation.parent)
        const result = await dialog.showMessageBox(presentation.parent, {
          type: 'warning',
          message: 'Unable to check for updates',
          detail: truncateUpdateDetail(nextState.error || nextState.message || 'Please try again later.'),
          buttons: nextState.canDownload ? ['Try Again', forced ? 'Quit' : 'Later'] : [forced ? 'Quit' : 'OK'],
          defaultId: 0,
          cancelId: nextState.canDownload ? 1 : 0,
          noLink: true,
        })
        if (nextState.canDownload && result.response === 0) {
          void downloadBrowserShellUpdate()
          return false
        }
        if (forced && (!nextState.canDownload || result.response === 1)) {
          app.quit()
          return false
        }
        return true
      },
    })
    return
  }

  if (
    (nextState.status === 'update-available' || nextState.status === 'forced-update-required')
    && nextState.canDownload
  ) {
    showNativeUpdatePrompt(`available:${versionKey}:${forced ? 'forced' : 'optional'}`, {
      forced,
      allowDismiss: !forced && options.manual !== true,
      show: async () => {
        const presentation = resolveNativeUpdatePromptPresentation({
          activateApp: forced || options.manual === true,
        })
        if (!presentation.shouldShow) {
          deferPassiveNativeUpdatePrompt(nextState, options)
          return false
        }
        if (presentation.shouldActivateApp) {
          focusNativeDialogParent(presentation.parent)
        }
        const result = await dialog.showMessageBox(presentation.parent, {
          type: forced ? 'warning' : 'info',
          message: forced ? 'Update required' : 'Update available',
          detail: buildUpdateDialogDetail(nextState),
          buttons: forced ? ['Update and Restart', 'Quit'] : ['Update and Restart', 'Later'],
          defaultId: 0,
          cancelId: 1,
          noLink: true,
        })
        if (result.response === 0) {
          void downloadBrowserShellUpdate({ installAfterDownload: true })
          return false
        }
        if (forced) {
          app.quit()
          return false
        }
        return true
      },
    })
    return
  }

  if ((nextState.status === 'ready-to-install' || nextState.status === 'downloaded') && nextState.canInstall) {
    return
  }
}

function toRadiusActionResult(result: { ok: boolean; state: ReleaseKitElectronUpdateState; error?: string }): BrowserShellUpdateActionResult {
  return {
    ok: result.ok,
    state: syncControllerState(result.state),
    error: result.error,
  }
}

export async function checkForBrowserShellUpdatesManually(options: {
  showNativePrompt?: boolean
} = {}): Promise<BrowserShellUpdateActionResult> {
  logRadiusUpdateDebug('[radius updates debug] manual check requested', {
    options,
    state,
  })
  startBrowserShellAutoUpdater()
  explicitCheckRequests++
  try {
    const result = toRadiusActionResult(await observeOperation('update.check', () => getReleaseKitUpdates().checkManually({ showNativePrompt: false })))
    if (options.showNativePrompt !== false) maybeShowNativeUpdatePrompt(result.state, { manual: true })
    return result
  } finally { explicitCheckRequests-- }
}

export async function setBrowserShellUpdateChannel(
  channel: DesktopUpdateChannel,
  options: { showNativePrompt?: boolean } = {},
): Promise<BrowserShellUpdateActionResult> {
  logRadiusUpdateDebug('[radius updates debug] set channel requested', {
    channel,
    options,
    state,
  })
  startBrowserShellAutoUpdater()
  explicitCheckRequests++
  try {
    const result = toRadiusActionResult(await getReleaseKitUpdates().setChannel(channel, { showNativePrompt: false }))
    if (options.showNativePrompt !== false) maybeShowNativeUpdatePrompt(result.state, { manual: true })
    return result
  } finally { explicitCheckRequests-- }
}

async function prepareBrowserShellUpdateInstall(targetVersion?: string): Promise<boolean | void> {
  const prepareRestore = beforeInstallBrowserShellUpdate
  if (!prepareRestore) return
  try {
    const accepted = await observeOperation('update.prepare_restore', async () => prepareRestore(targetVersion))
    if (accepted === false) return false
    updateRestartPrepared = true
    return accepted
  } catch (error) {
    cancelPreparedBrowserShellUpdate()
    console.warn('[updates] Failed to prepare browser session restore before install:', error)
    throw error
  }
}

function updateStateCanInstall(next: Pick<BrowserShellUpdateState, 'status' | 'canInstall'>): boolean {
  return next.canInstall === true ||
    next.status === 'ready-to-install' ||
    next.status === 'downloaded'
}

function installPreparedBrowserShellUpdate(userInitiated: boolean): BrowserShellUpdateActionResult {
  // The SDK settles this exact attempt after cancellation/failure (including
  // async integrity recovery). Display-state checks cannot end its ownership.
  const request = { userInitiated }
  installPresentationRequest = request
  try {
    if (!disarmUpdateRestartWindowCloseGuard) {
      disarmUpdateRestartWindowCloseGuard = armUpdateRestartWindowCloseGuard?.() ?? null
    }
    const result = toRadiusActionResult(getReleaseKitUpdates().install({ onSettled: next => {
      if (installPresentationRequest !== request) return
      installPresentationRequest = null
      if (request.userInitiated && next.error) explicitInstallErrors.add(next)
      syncUpdateProgressPresentation(state)
    } }))
    if (!result.ok || shouldDisarmUpdateRestartWindowCloseGuard(result.state)) {
      if (installPresentationRequest === request) installPresentationRequest = null
      cancelPreparedBrowserShellUpdate()
    }
    return result
  } catch (error) {
    if (installPresentationRequest === request) installPresentationRequest = null
    cancelPreparedBrowserShellUpdate()
    throw error
  }
}

export async function downloadBrowserShellUpdate(
  options: { installAfterDownload?: boolean; intent?: 'user' | 'background' } = {},
): Promise<BrowserShellUpdateActionResult> {
  const installAfterDownload = options.installAfterDownload !== false
  startBrowserShellAutoUpdater()
  const userInitiated = options.intent !== 'background'
  if (!downloadRequest) {
    // Set ownership before calling the SDK, which can publish synchronously.
    const request = { userInitiated, result: Promise.resolve().then(async (): Promise<BrowserShellUpdateActionResult> => {
      const result = toRadiusActionResult(await observeOperation('update.download', () => getReleaseKitUpdates().download({ installAfterDownload: false })))
      if (!result.ok && request.userInitiated) maybeShowNativeUpdatePrompt(result.state, { manual: true })
      return result
    }).finally(() => {
      if (downloadRequest === request) downloadRequest = null
      syncUpdateProgressPresentation(state)
    }) }
    downloadRequest = request
  } else if (userInitiated) {
    // Promote an existing background transfer. A background join can never
    // demote it, and every caller waits for the same actual download result.
    downloadRequest.userInitiated = true
  }
  syncUpdateProgressPresentation(state)
  const downloadResult = await downloadRequest.result
  if (!installAfterDownload || !downloadResult.ok || !updateStateCanInstall(downloadResult.state)) {
    return downloadResult
  }

  return installBrowserShellUpdate()
}

export function installBrowserShellUpdate(options: { automatic?: boolean } = {}): Promise<BrowserShellUpdateActionResult> {
  if (updateInstallInFlight) return updateInstallInFlight
  // Set the single-flight promise before preparing: renderer and native entry
  // points can race while the session flush awaits its acknowledgement.
  updateInstallInFlight = Promise.resolve().then(async () => {
    startBrowserShellAutoUpdater()
    const releaseKitUpdates = getReleaseKitUpdates()
    const initial = releaseKitUpdates.getState()
    if (options.automatic && !automaticRestartAllowed(initial)) {
      return { ok: false, state, error: 'Automatic restart deferred while Radius is in use.' }
    }
    if (initial.installInProgress || !updateStateCanInstall(initial)) {
      return toRadiusActionResult(releaseKitUpdates.install())
    }
    const accepted = await prepareBrowserShellUpdateInstall(initial.version)
    if (accepted === false) {
      cancelPreparedBrowserShellUpdate()
      return { ok: false, state, error: 'Restart cancelled. The downloaded update is still ready.' }
    }
    const latest = releaseKitUpdates.getState()
    if (!updateStateCanInstall(latest) || latest.version !== initial.version) {
      cancelPreparedBrowserShellUpdate()
      return { ok: false, state: syncControllerState(latest), error: 'The update state changed. Please try again.' }
    }
    // Session preservation can await native acknowledgements. Recheck activity
    // immediately before installing so returning to the Mac cancels the restart.
    if (options.automatic && accepted !== true && !automaticRestartAllowed(latest)) {
      cancelPreparedBrowserShellUpdate()
      return { ok: false, state, error: 'Automatic restart deferred while Radius is in use.' }
    }
    return installPreparedBrowserShellUpdate(options.automatic !== true)
  }).finally(() => { updateInstallInFlight = null })
  return updateInstallInFlight
}

export function getBrowserShellUpdateState(): BrowserShellUpdateState {
  return state
}

export function onBrowserShellUpdateStateChanged(listener: (state: BrowserShellUpdateState) => void): () => void {
  stateListeners.add(listener)
  return () => { stateListeners.delete(listener) }
}

export function runBrowserShellNativeUpdateAction(options: {
  expectedAction?: NativeUpdateAction
  showNativePrompt?: boolean
} = {}): Promise<BrowserShellUpdateActionResult> {
  if (nativeUpdateActionInFlight) return nativeUpdateActionInFlight
  const presentation = getNativeUpdatePresentation(state)
  if (!presentation.enabled || (options.expectedAction && options.expectedAction !== presentation.action)) {
    return Promise.resolve({ ok: false, state, error: 'The update state changed. Please try again.' })
  }
  // Set the guard before invoking the updater, which publishes state synchronously.
  nativeUpdateActionInFlight = Promise.resolve().then(() => {
    switch (presentation.action) {
      case 'download-update': return downloadBrowserShellUpdate({ installAfterDownload: true })
      case 'install-update': return installBrowserShellUpdate()
      default: return checkForBrowserShellUpdatesManually({ showNativePrompt: options.showNativePrompt })
    }
  }).finally(() => { nativeUpdateActionInFlight = null })
  return nativeUpdateActionInFlight
}

export function getBrowserShellUpdateChannelOptions() {
  return releaseKitSelectableUpdateChannels({ appConfig: radiusReleaseKitProduct.appConfig, releaseChannel: buildMetadata.releaseChannel })
}

export function getBrowserShellUpdateChannelLabel(channel: string): string {
  if (channel === 'nightly') return 'Early Access'
  return getBrowserShellUpdateChannelOptions().find(option => option.id === channel)?.label ?? releaseKitChannelLabel(channel)
}

export function getBrowserShellDevUpdateButtonOverride(): boolean {
  return devForceUpdateButtonVisible
}

export function setBrowserShellDevUpdateButtonOverride(enabled: boolean): BrowserShellUpdateState {
  devForceUpdateButtonVisible = enabled
  return syncControllerState(loadedUpdates?.getState() ?? state)
}

export function showBrowserShellDevUpdateProgressWindowPreview(): void {
  for (const timer of devUpdateProgressPreviewTimers) {
    clearTimeout(timer)
  }
  devUpdateProgressPreviewTimers = []

  const previewState: BrowserShellUpdateState = {
    ...state,
    status: 'downloading',
    version: state.version ?? '0.1.33',
    progress: 3,
    message: 'Downloading update 3%',
    canDownload: false,
    canInstall: false,
  }

  syncUpdateProgressWindow(previewState, { showProgress: true })
  devUpdateProgressPreviewTimers.push(
    setTimeout(() => {
      syncUpdateProgressWindow({
        ...previewState,
        progress: 38,
        message: 'Downloading update 38%',
      }, { showProgress: true })
    }, 900),
    setTimeout(() => {
      syncUpdateProgressWindow({
        ...previewState,
        progress: 82,
        message: 'Downloading update 82%',
      }, { showProgress: true })
    }, 1800),
    setTimeout(() => {
      syncUpdateProgressWindow({
        ...previewState,
        status: 'installing',
        progress: 100,
        message: 'Installing update',
      }, { showProgress: true })
    }, 2900),
    setTimeout(() => {
      syncUpdateProgressPresentation(state)
      devUpdateProgressPreviewTimers = []
    }, 5200),
  )
}

function registerUpdateIpc(): void {
  ipcMain.handle(UPDATE_GET_STATE_CHANNEL, () => state)
  ipcMain.handle(UPDATE_CHECK_CHANNEL, async () => checkForBrowserShellUpdatesManually())
  ipcMain.handle(UPDATE_DOWNLOAD_CHANNEL, async () => downloadBrowserShellUpdate())
  ipcMain.handle(UPDATE_INSTALL_CHANNEL, () => installBrowserShellUpdate())
  ipcMain.handle(UPDATE_SET_CHANNEL_CHANNEL, async (_event, channel: DesktopUpdateChannel) => {
    return setBrowserShellUpdateChannel(channel)
  })
}

let canInstallAutomatically = () => false
let automaticOperationInFlight = false
let automaticInstallAttempt: string | null = null

export function refreshAutomaticUpdateSettings(): void {
  if (autoUpdater) autoUpdater.autoInstallOnAppQuit = getNativeSettingsPreferences().updateAutomatically
  if (!getNativeSettingsPreferences().updateAutomatically) {
    automaticInstallAttempt = null; automaticDownloadAttempt = null
  }
}
function automaticRestartAllowed(next: ReleaseKitElectronUpdateState): boolean {
  return next.updateChecksEnabled && mayInstallAutomatically({
    enabled: getNativeSettingsPreferences().updateAutomatically,
    idleSeconds: powerMonitor.getSystemIdleTime(),
    busy: !canInstallAutomatically(),
    canInstall: updateStateCanInstall(next) && !next.installInProgress,
  })
}
async function processAutomaticUpdate(): Promise<void> {
  refreshAutomaticUpdateSettings()
  const enabled = getNativeSettingsPreferences().updateAutomatically
  const idleSeconds = powerMonitor.getSystemIdleTime()
  if (idleSeconds < AUTOMATIC_UPDATE_IDLE_SECONDS) automaticInstallAttempt = null
  if (!enabled || automaticOperationInFlight || !state.updateChecksEnabled) return
  const version = state.version
  if (!version) return
  automaticOperationInFlight = true
  try {
    if (state.canDownload && automaticDownloadAttempt !== version && state.status !== 'downloading') {
      automaticDownloadAttempt = version
      await downloadBrowserShellUpdate({ installAfterDownload: false, intent: 'background' })
    } else if (automaticInstallAttempt !== version && mayInstallAutomatically({ enabled, idleSeconds,
      busy: !canInstallAutomatically(), canInstall: state.canInstall === true && !state.installInProgress })) {
      automaticInstallAttempt = version
      await installBrowserShellUpdate({ automatic: true })
    }
  } catch (error) { console.warn('[updates] Automatic update deferred', error) }
  finally { automaticOperationInFlight = false }
}

export function setupBrowserShellAutoUpdater(options: {
  /** Register controls now; call start after initial native windows are restored.
   * An explicit update command can still start the service sooner. */
  deferStartup?: boolean
  canInstallAutomatically?: () => boolean
  beforeInstall?: (targetVersion?: string) => Promise<boolean | void> | boolean | void
  cancelInstall?: () => void
  armRestartWindowCloseGuard?: UpdateRestartWindowCloseGuardArm
  /** Close every window through its ordinary close path. Resolve true once
   * none remain, false when the restart was cancelled. */
  closeWindowsBeforeInstall?: () => Promise<boolean>
} = {}): void {
  canInstallAutomatically = options.canInstallAutomatically ?? (() => false)
  beforeInstallBrowserShellUpdate = options.beforeInstall ?? null
  cancelInstallBrowserShellUpdate = options.cancelInstall ?? null
  armUpdateRestartWindowCloseGuard = options.armRestartWindowCloseGuard ?? null
  closeWindowsBeforeBrowserShellUpdateInstall = options.closeWindowsBeforeInstall ?? null
  if (registered) return
  registered = true
  registerUpdateIpc()
  app.once('will-quit', () => {
    updaterDisposed = true
    if (automaticTimer) clearInterval(automaticTimer)
    loadedUpdates?.stop()
  })
  if (!options.deferStartup) startBrowserShellAutoUpdater()
}

export function startBrowserShellAutoUpdater(): void {
  if (updaterDisposed || !updatesSupportedOnPlatform) return
  if (updaterInitialization === 'failed') throw updaterInitializationError
  if (updaterStarted) return
  const updates = getReleaseKitUpdates()
  // State publication can reenter commands. Install the start guard first.
  updaterStarted = true
  try {
    updates.start()
  } catch (error) {
    updaterInitialization = 'failed'
    updaterInitializationError = error
    throw error
  }
  if (updaterDisposed) {
    updates.stop()
    return
  }
  refreshAutomaticUpdateSettings()
  automaticTimer = setInterval(() => { void processAutomaticUpdate() }, 30_000)
  automaticTimer.unref()
}
