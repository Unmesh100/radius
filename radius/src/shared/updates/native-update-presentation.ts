import type { BrowserShellUpdateState } from './contracts'
import type { RadiusPlainTranslationKey } from '../i18n'
import type { NativeSettingsInfoRowSnapshot, NativeSettingsSnapshot } from '../settings/contracts'

export type NativeUpdateAction = 'check-for-updates' | 'download-update' | 'install-update'

export type NativeUpdateButtonTranslation =
  | {
      buttonLabelKey: RadiusPlainTranslationKey
      buttonLabelParams?: undefined
    }
  | {
      buttonLabelKey: 'appMenu.updates.downloadingUpdateProgress'
      buttonLabelParams: { progress: number }
    }

export type NativeUpdatePresentation = NativeUpdateButtonTranslation & {
  action: NativeUpdateAction
  buttonLabel: string
  enabled: boolean
  detail: string
}

export type NativeSidebarUpdatePresentation = {
  visible: boolean
  enabled: boolean
  label: string
  tooltip: string
  action: 'download-update' | 'install-update'
}

export function getNativeSidebarUpdatePresentation(state: BrowserShellUpdateState): NativeSidebarUpdatePresentation {
  const view = getNativeUpdatePresentation(state)
  const actionable = view.enabled && view.action !== 'check-for-updates'
  const busy = state.updateChecksEnabled && state.channel === state.requestedChannel
    && (state.status === 'downloading' || state.status === 'installing')
  const preview = state.dev?.forceUpdateButtonVisible === true && !actionable && !busy
  return {
    visible: actionable || busy || preview,
    enabled: actionable,
    label: busy ? 'Updating…' : view.action === 'install-update' ? 'Restart' : state.status === 'error' ? 'Retry' : 'Update',
    tooltip: preview ? 'Update button preview' : view.detail || view.buttonLabel,
    action: view.action === 'install-update' ? 'install-update' : 'download-update',
  }
}

// Native Settings and the application menu must work without renderer chrome.
// Capabilities and channel ownership still come from the existing updater.
export function getNativeUpdatePresentation(state: BrowserShellUpdateState): NativeUpdatePresentation {
  const base: NativeUpdatePresentation = {
    action: 'check-for-updates',
    buttonLabel: 'Check for Updates…',
    buttonLabelKey: 'appMenu.updates.checkForUpdates',
    enabled: state.updateChecksEnabled,
    detail: '',
  }
  if (!state.updateChecksEnabled) {
    return { ...base, detail: 'Updates are unavailable in this build.' }
  }
  if (state.status === 'checking' || state.status === 'downloading' || state.status === 'installing') {
    const hasProgress = typeof state.progress === 'number' && Number.isFinite(state.progress)
    const progressValue = hasProgress
      ? Math.round(Math.max(0, Math.min(100, state.progress as number)))
      : undefined
    const label = state.status === 'checking'
      ? 'Checking for Updates…'
      : state.status === 'downloading'
        ? `Downloading Update${progressValue !== undefined ? ` ${progressValue}%` : ''}…`
        : 'Installing Update…'
    const translation: NativeUpdateButtonTranslation = state.status === 'checking'
      ? { buttonLabelKey: 'appMenu.updates.checkingForUpdates' }
      : state.status === 'downloading'
        ? (progressValue !== undefined
            ? {
                buttonLabelKey: 'appMenu.updates.downloadingUpdateProgress',
                buttonLabelParams: { progress: progressValue },
              }
            : { buttonLabelKey: 'appMenu.updates.downloadingUpdate' })
        : { buttonLabelKey: 'appMenu.updates.installingUpdate' }
    return {
      ...base,
      buttonLabel: label,
      ...translation,
      enabled: false,
      detail: state.message ?? label,
    }
  }
  // Never offer an artifact from a previously selected channel.
  if (state.channel !== state.requestedChannel) return base
  if (state.canInstall) {
    return {
      ...base,
      action: 'install-update',
      buttonLabel: 'Restart to Update',
      buttonLabelKey: 'appMenu.updates.restartToUpdate',
      // A cancelled restart keeps canInstall=true. Do not replace the reason
      // supplied by the updater with generic download-ready copy.
      detail: (state.status === 'error' && state.error?.trim()) || state.message?.trim()
        || (state.version ? `Version ${state.version} is ready to install.` : 'An update is ready to install.'),
    }
  }
  if (state.canDownload) {
    return {
      ...base,
      action: 'download-update',
      buttonLabel: state.status === 'error' ? 'Retry Update and Restart' : 'Update and Restart',
      buttonLabelKey: state.status === 'error'
        ? 'appMenu.updates.retryUpdateAndRestart'
        : 'appMenu.updates.updateAndRestart',
      detail: state.status === 'error'
        ? state.error || state.message || 'The update failed. Try again.'
        : state.forceReason || (state.version ? `Version ${state.version} is available.` : 'A new version is available.'),
    }
  }
  if (state.status === 'error') {
    return { ...base, detail: state.error || state.message || 'Unable to check for updates. Try again.' }
  }
  if (state.status === 'no-update') {
    return { ...base, detail: `Radius ${state.currentVersion} is up to date.` }
  }
  return { ...base, detail: state.message ?? '' }
}

export function generalSettingsUpdateRow(state: BrowserShellUpdateState): NativeSettingsInfoRowSnapshot {
  const view = getNativeUpdatePresentation(state)
  const checked = state.lastCheckedAt ? new Date(state.lastCheckedAt) : null
  const age = checked && Number.isFinite(checked.getTime()) ? Math.max(0, Math.floor((Date.now() - checked.getTime()) / 60000)) : null
  const recency = age === null ? '' : age < 1 ? ' Checked just now.' : age < 60 ? ` Checked ${age} min ago.` : ` Checked ${Math.floor(age / 60)} hr ago.`
  const detail = state.status === 'no-update' ? 'Up to date.' : view.detail
  return { id: 'general-update', label: `Radius ${state.currentVersion}`, leadingIcon: 'app-icon',
    description: `${detail}${recency}${state.updateChecksEnabled && !state.canDownload && !state.canInstall ? ' Checks every hour.' : ''}`.trim(),
    buttonLabel: view.action === 'check-for-updates' && view.enabled ? 'Check Now' : view.buttonLabel,
    buttonEnabled: view.enabled,
    actionPayload: { type: view.action },
  }
}

export const UPDATE_CHANNEL_ROW_ID = 'update-channel'

// Main owns the channel list and its copy (this module cannot import it).
// Update events only move the selection; a channel outside the list selects nothing.
export function withUpdateChannelSelection(row: NativeSettingsInfoRowSnapshot, state: BrowserShellUpdateState): NativeSettingsInfoRowSnapshot {
  const menuOptions = row.menuOptions?.map(option => ({ ...option, selected: option.id === state.requestedChannel }))
  const selected = menuOptions?.find(option => option.selected)
  return { ...row, menuOptions, value: selected?.label ?? state.requestedChannel, enabled: getNativeUpdatePresentation(state).enabled,
    description: selected?.description ?? '' }
}

// Progress must not rebuild Settings data or launch harness/auth probes.
export function withNativeSettingsUpdateState(snapshot: NativeSettingsSnapshot, state: BrowserShellUpdateState): NativeSettingsSnapshot {
  const general = snapshot.panes.general
  if (!general) return snapshot
  const generalRows = general.rows?.map(row => row.id === 'general-update' ? generalSettingsUpdateRow(state)
    : row.id === UPDATE_CHANNEL_ROW_ID ? withUpdateChannelSelection(row, state)
    : row)
  return { ...snapshot, panes: { ...snapshot.panes,
    general: { ...general, rows: generalRows },
  } }
}
