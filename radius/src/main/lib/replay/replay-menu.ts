// Replay submenu items installed into the existing application menu.
//
// All entries operate on the existing chat surface — they only swap
// the proxy mode/scenario underneath, so the user can record from
// the same UI they use day-to-day, then immediately replay it. There
// is no parallel chat page introduced here.

import { dialog, type MenuItemConstructorOptions } from 'electron'

import { getRadiusLocale, t } from '@shared/i18n'

import { getReplayController } from './replay-controller'

const LOG = '[browser-shell:replay-menu]'

export function buildReplayMenuItems(): MenuItemConstructorOptions[] {
  const controller = getReplayController()
  const status = controller.getStatus()
  const scenarios = controller.listScenarios()
  const providerListFormat = new Intl.ListFormat(getRadiusLocale(), {
    style: 'narrow',
    type: 'conjunction',
  })

  const replaySubmenu: MenuItemConstructorOptions[] = scenarios.length
    ? scenarios.map((info) => ({
        label: t('contextMenu.replay.scenarioEntry', {
          name: info.name,
          count: info.fixtureCount,
          providers: providerListFormat.format(info.providers),
        }),
        type: 'radio',
        checked: status.mode === 'replay' && status.scenario === info.name,
        click: () => {
          void activateReplay(info.name).catch((err) => {
            console.warn(`${LOG} failed to activate replay ${info.name}:`, err)
          })
        },
      }))
    : [{ label: t('contextMenu.replay.noScenariosRecorded'), enabled: false }]

  const recordSubmenu: MenuItemConstructorOptions[] = [
    {
      label: status.mode === 'record' && status.scenario
        ? t('contextMenu.replay.recordingScenario', { scenario: status.scenario })
        : t('contextMenu.replay.startRecording'),
      enabled: status.mode !== 'record',
      click: () => {
        void startRecordingFlow().catch((err) => {
          console.warn(`${LOG} failed to start recording:`, err)
        })
      },
    },
    ...(scenarios.length
      ? [
          { type: 'separator' as const },
          { label: t('contextMenu.replay.reRecordOverwrite'), enabled: false },
          ...scenarios.map((info) => ({
            label: `${info.name}`,
            click: () => {
              void activateRecord(info.name).catch((err) => {
                console.warn(`${LOG} failed to re-record ${info.name}:`, err)
              })
            },
          })),
        ]
      : []),
  ]

  const modeLabel = status.mode === 'record'
    ? t('contextMenu.replay.modeRecord')
    : t('contextMenu.replay.modeReplay')

  const items: MenuItemConstructorOptions[] = [
    {
      label: status.mode === 'off'
        ? t('contextMenu.replay.statusOff')
        : t('contextMenu.replay.statusActive', { mode: modeLabel, scenario: status.scenario ?? '—' }),
      enabled: false,
    },
    { type: 'separator' },
    {
      label: t('contextMenu.replay.activateScenario'),
      submenu: replaySubmenu,
    },
    {
      label: t('contextMenu.replay.record'),
      submenu: recordSubmenu,
    },
    {
      label: t('contextMenu.replay.rapidReplay'),
      type: 'checkbox',
      checked: status.rapid,
      enabled: status.mode === 'replay',
      click: () => {
        if (status.mode !== 'replay' || !status.scenario) return
        void controller
          .activate({ mode: 'replay', scenario: status.scenario, rapid: !status.rapid })
          .catch((err) => console.warn(`${LOG} failed to toggle rapid:`, err))
      },
    },
    { type: 'separator' },
    {
      label: t('contextMenu.replay.stopReplayRecording'),
      enabled: status.mode !== 'off',
      click: () => {
        void controller.stop().catch((err) => console.warn(`${LOG} stop failed:`, err))
      },
    },
    {
      label: t('contextMenu.replay.openFixturesFolder'),
      click: () => controller.openFixturesFolder(),
    },
  ]

  return items
}

async function activateReplay(scenario: string): Promise<void> {
  const controller = getReplayController()
  const result = await controller.activate({ mode: 'replay', scenario })
  if (!result.ok) {
    await dialog.showMessageBox({
      type: 'error',
      message: t('contextMenu.replay.replayFailedMessage', { scenario }),
      detail: result.error ?? t('contextMenu.replay.unknownError'),
    })
  }
}

async function activateRecord(scenario: string): Promise<void> {
  const controller = getReplayController()
  const result = await controller.activate({ mode: 'record', scenario })
  if (!result.ok) {
    await dialog.showMessageBox({
      type: 'error',
      message: t('contextMenu.replay.recordingFailedMessage', { scenario }),
      detail: result.error ?? t('contextMenu.replay.unknownError'),
    })
  }
}

async function startRecordingFlow(): Promise<void> {
  // Electron has no built-in text input. We use a confirmation
  // message-box that auto-generates a name — the user can rename the
  // scenario folder afterwards on disk via "Open Fixtures Folder".
  // Free-form prompts would require a hidden BrowserWindow which
  // crosses the "no parallel chat surface" line, so this stays
  // intentionally minimal.
  const defaultName = `recording-${new Date().toISOString().replace(/[:.]/g, '-')}`
  const { response } = await dialog.showMessageBox({
    type: 'question',
    message: t('contextMenu.replay.startRecordingConfirmMessage', { name: defaultName }),
    detail: t('contextMenu.replay.startRecordingConfirmDetail'),
    buttons: [t('contextMenu.replay.startRecordingButton'), t('contextMenu.replay.cancelButton')],
    defaultId: 0,
    cancelId: 1,
  })
  if (response !== 0) return
  await activateRecord(defaultName)
}
