import { normalizeLocalePreference, t, type LocalePreference } from '@shared/i18n'
import type { NativeSettingsInfoRowSnapshot, NativeSettingsMenuOptionSnapshot } from '@shared/settings/types'
import type { BrowserShellUpdateState } from '@shared/updates/contracts'
import { ADE_UPDATE_CHANNEL, WRECKING_BALL_UPDATE_CHANNEL } from '@shared/updates/channels'
import { generalSettingsUpdateRow, UPDATE_CHANNEL_ROW_ID, withUpdateChannelSelection } from '@shared/updates/native-update-presentation'
import type { NativeSettingsPreferences } from './settings-preferences-store'

const UPDATE_CHANNEL_DESCRIPTIONS: Record<string, string> = {
  stable: 'Recommended releases.',
  nightly: 'Install new builds before Stable.',
  [WRECKING_BALL_UPDATE_CHANNEL]: 'Experimental builds from the wrecking-ball branch. Expect breakage.',
  [ADE_UPDATE_CHANNEL]: 'Early access to the redesigned Radius interface. Expect experimental changes.',
}

function buildLanguageRow(selectedPreference: LocalePreference): NativeSettingsInfoRowSnapshot {
  const options: Array<{ id: LocalePreference; label: string }> = [
    { id: 'en', label: t('settings.general.languageEnglish') },
    { id: 'zh-CN', label: t('settings.general.languageChineseSimplified') },
    { id: 'system', label: t('settings.general.languageSystem') },
  ]
  const menuOptions: NativeSettingsMenuOptionSnapshot[] = options.map((option) => ({
    id: option.id,
    label: option.label,
    selected: option.id === selectedPreference,
    actionPayload: {
      type: 'update-preference',
      key: 'language',
      value: option.id,
    },
  }))
  const selectedLabel = options.find((option) => option.id === selectedPreference)?.label ?? options[0].label
  return {
    id: 'language',
    label: t('settings.general.language'),
    value: selectedLabel,
    menuOptions,
  }
}

export function buildGeneralSettingsRows(preferences: Pick<NativeSettingsPreferences,
  'keepMacAwake' | 'warnBeforeQuitting' | 'updateAutomatically' | 'spaceSwipeHaptics' | 'fitPdfsInSplitView'> & {
  language?: LocalePreference
}, updates: BrowserShellUpdateState, runtime: {
  downloads: { defaultDirectory: string; promptForDownload: boolean; defaultDirectoryPref?: { userModifiable?: boolean }; promptForDownloadPref?: { userModifiable?: boolean } }
  openAtLogin: boolean
  loginSupported: boolean
  updateChannels: Array<{ id: string; label: string }>
}): NativeSettingsInfoRowSnapshot[] {
  const selectedLanguage = normalizeLocalePreference(preferences.language)
  const toggle = (id: string, label: string, key: 'keepMacAwake' | 'warnBeforeQuitting' | 'updateAutomatically' | 'spaceSwipeHaptics' | 'fitPdfsInSplitView', description?: string): NativeSettingsInfoRowSnapshot => ({
    id, label, kind: 'checkbox', description, checkboxValue: preferences[key],
    actionPayload: { type: 'update-preference', key, value: !preferences[key] },
  })
  return [
    generalSettingsUpdateRow(updates),
    // 100 pt per segment fits "Wrecking Ball" and leaves the caption more room than native auto-sizing.
    withUpdateChannelSelection({ id: UPDATE_CHANNEL_ROW_ID, label: 'Update channel',
      menuOptions: runtime.updateChannels.map(({ id, label }) => ({ id, label: id === ADE_UPDATE_CHANNEL ? 'ADE' : label, description: UPDATE_CHANNEL_DESCRIPTIONS[id],
        actionPayload: { type: 'set-update-channel', channel: id } })) }, updates),
    { ...toggle('update-automatically', 'Update automatically', 'updateAutomatically', 'Restart Radius to install updates while your Mac is idle.'), enabled: updates.updateChecksEnabled },
    { id: 'general-startup', label: '', kind: 'section-header' },
    buildLanguageRow(selectedLanguage),
    { id: 'open-at-login', label: 'Open at Login', kind: 'checkbox', checkboxValue: runtime.openAtLogin,
      enabled: runtime.loginSupported, description: runtime.loginSupported ? undefined : 'Available in the installed macOS app.',
      actionPayload: { type: 'update-preference', key: 'openAtLogin', value: !runtime.openAtLogin } },
    toggle('keep-mac-awake', 'Keep Mac Awake', 'keepMacAwake', 'While plugged in, so tasks keep running.'),
    toggle('warn-before-quitting', 'Warn Before Quitting', 'warnBeforeQuitting'),
    toggle('space-swipe-haptics', 'Space Swipe Haptics', 'spaceSwipeHaptics', 'Feel a subtle tick when swiping between spaces.'),
    toggle('fit-pdfs-in-split-view', 'Fit PDFs to split pane width', 'fitPdfsInSplitView', 'Keep the full page width visible when tabs are split. Restore the previous zoom when unsplit.'),
    { id: 'general-downloads', label: '', kind: 'section-header' },
    { id: 'default-download-directory', label: 'Save downloads to', description: runtime.downloads.defaultDirectory,
      buttonLabel: 'Change…', buttonEnabled: runtime.downloads.defaultDirectoryPref?.userModifiable !== false,
      actionPayload: { type: 'choose-default-download-directory' } },
    { id: 'ask-download-location', label: 'Ask where to save each file', kind: 'checkbox', checkboxValue: runtime.downloads.promptForDownload,
      enabled: runtime.downloads.promptForDownloadPref?.userModifiable !== false,
      actionPayload: { type: 'set-ask-download-location', value: !runtime.downloads.promptForDownload } },
    { id: 'finder-file-uploads', label: 'Choose files to upload in Finder', kind: 'checkbox', checkboxValue: true,
      enabled: false, description: 'Radius currently uses the macOS file picker for all uploads.' },
  ]
}
