import assert from 'node:assert/strict'
import test from 'node:test'
import { buildGeneralSettingsRows } from '../../src/main/features/settings/general-settings-snapshot'
import { withNativeSettingsUpdateState } from '../../src/shared/updates/native-update-presentation'
import type { BrowserShellUpdateState } from '../../src/shared/updates/contracts'
import type { NativeSettingsInfoRowSnapshot, NativeSettingsSnapshot } from '../../src/shared/settings/types'
import { releaseKitSelectableUpdateChannels } from '@sandbox-technologies/release-kit/desktop'
import { radiusReleaseKitProduct } from '../../src/main/lib/updates/release-kit-product'
const preferences = { keepMacAwake: false, warnBeforeQuitting: true, updateAutomatically: true, spaceSwipeHaptics: true, fitPdfsInSplitView: true }
const state = { status: 'no-update', currentVersion: '1.2.3', channel: 'stable', requestedChannel: 'stable', updateChecksEnabled: true, buildMetadata: {} } as BrowserShellUpdateState
const updateChannels = releaseKitSelectableUpdateChannels({ appConfig: radiusReleaseKitProduct.appConfig, releaseChannel: 'stable' })
const runtime = { openAtLogin: true, loginSupported: true, downloads: { defaultDirectory: '/Downloads', promptForDownload: false }, updateChannels }
const channelRow = (rows: NativeSettingsInfoRowSnapshot[] | undefined) => rows?.find(row => row.id === 'update-channel')
const selectedChannels = (rows: NativeSettingsInfoRowSnapshot[] | undefined) => channelRow(rows)?.menuOptions?.filter(option => option.selected).map(option => option.id)
test('PDF split fitting is a live configurable checkbox', () => {
  for (const fitPdfsInSplitView of [true, false]) {
    const row = buildGeneralSettingsRows({ ...preferences, fitPdfsInSplitView }, state, runtime).find(row => row.id === 'fit-pdfs-in-split-view')
    assert.equal(row?.checkboxValue, fitPdfsInSplitView)
    assert.deepEqual(row?.actionPayload, { type: 'update-preference', key: 'fitPdfsInSplitView', value: !fitPdfsInSplitView })
  }
})
test('General omits the pane insertion animation checkbox', () => {
  const rows = buildGeneralSettingsRows(preferences, state, runtime)
  assert.ok(!rows.some(row => row.id === 'animate-pane-insertion'))
})
test('General reflects runtime state and exposes real actions in three groups', () => {
  const rows = buildGeneralSettingsRows(preferences, state, runtime)
  assert.equal(rows.filter(row => row.kind === 'section-header').length, 2)
  assert.equal(rows.find(row => row.id === 'open-at-login')?.checkboxValue, true)
  assert.deepEqual(rows.find(row => row.id === 'ask-download-location')?.actionPayload, { type: 'set-ask-download-location', value: true })
  assert.equal(rows.find(row => row.id === 'default-download-directory')?.description, '/Downloads')
  assert.equal(rows.find(row => row.id === 'finder-file-uploads')?.enabled, false)
  assert.equal(rows.find(row => row.id === 'finder-file-uploads')?.actionPayload, undefined)
})
test('update channel is a dropdown including ADE', () => {
  const row = channelRow(buildGeneralSettingsRows(preferences, state, runtime))
  assert.equal(row?.kind, undefined)
  assert.equal(row?.checkboxValue, undefined)
  assert.deepEqual(row?.menuOptions?.map(option => [option.label, option.actionPayload]), [
    ['Stable', { type: 'set-update-channel', channel: 'stable' }],
    ['Nightly', { type: 'set-update-channel', channel: 'nightly' }],
    ['Wrecking Ball', { type: 'set-update-channel', channel: 'wrecking-ball' }],
    ['ADE', { type: 'set-update-channel', channel: 'ade' }],
  ])
  assert.equal(row?.segmentOptions, undefined)
  assert.equal(row?.value, 'Stable')
  assert.equal(row?.enabled, true)
  for (const [requestedChannel, description] of [['ade', /redesigned/], ['stable', /^Recommended/], ['nightly', /before Stable/], ['wrecking-ball', /wrecking-ball branch.*breakage/]] as const) {
    const rows = buildGeneralSettingsRows(preferences, { ...state, requestedChannel }, runtime)
    assert.deepEqual(selectedChannels(rows), [requestedChannel])
    assert.match(channelRow(rows)?.description ?? '', description)
  }
})
test('a channel outside the list selects no segment and switching stays gated on the updater', () => {
  const internal = buildGeneralSettingsRows(preferences, { ...state, requestedChannel: 'internal', channel: 'internal' }, runtime)
  assert.deepEqual(selectedChannels(internal), [])
  assert.equal(channelRow(internal)?.description, '')
  for (const blocked of [{ updateChecksEnabled: false }, { status: 'checking' }, { status: 'downloading' }, { status: 'installing' }] as const) {
    assert.equal(channelRow(buildGeneralSettingsRows(preferences, { ...state, ...blocked }, runtime))?.enabled, false)
  }
  const snapshot = { panes: { general: { rows: buildGeneralSettingsRows(preferences, state, runtime) } } } as unknown as NativeSettingsSnapshot
  const downloading = withNativeSettingsUpdateState(snapshot, { ...state, requestedChannel: 'wrecking-ball', channel: 'wrecking-ball', status: 'downloading' })
  assert.deepEqual(selectedChannels(downloading.panes.general.rows), ['wrecking-ball'])
  assert.equal(channelRow(downloading.panes.general.rows)?.enabled, false)
  assert.deepEqual(channelRow(downloading.panes.general.rows)?.menuOptions?.map(option => option.actionPayload),
    channelRow(snapshot.panes.general.rows)?.menuOptions?.map(option => option.actionPayload))
})
test('policy-managed download preferences and unpackaged login remain read-only', () => {
  const rows = buildGeneralSettingsRows(preferences, state, { ...runtime, loginSupported: false,
    downloads: { ...runtime.downloads, defaultDirectoryPref: { userModifiable: false }, promptForDownloadPref: { userModifiable: false } } })
  assert.equal(rows.find(row => row.id === 'open-at-login')?.enabled, false)
  assert.equal(rows.find(row => row.id === 'ask-download-location')?.enabled, false)
  assert.equal(rows.find(row => row.id === 'default-download-directory')?.buttonEnabled, false)
})
test('live update events refresh General without probing any other settings', () => {
  const general = { rows: buildGeneralSettingsRows(preferences, state, runtime) }
  const snapshot = { panes: { general } } as unknown as NativeSettingsSnapshot
  const next = withNativeSettingsUpdateState(snapshot, { ...state, requestedChannel: 'nightly', channel: 'nightly', status: 'ready-to-install', canInstall: true })
  assert.deepEqual(selectedChannels(next.panes.general.rows), ['nightly'])
  assert.equal(channelRow(next.panes.general.rows)?.description, 'Install new builds before Stable.')
  assert.deepEqual(next.panes.general.rows?.find(row => row.id === 'general-update')?.actionPayload, { type: 'install-update' })
  assert.equal(next.panes.general.rows?.find(row => row.id === 'keep-mac-awake'), general.rows.find(row => row.id === 'keep-mac-awake'))
})

test('space swipe haptics toggle reflects both values and sends the inverse action', () => {
  for (const enabled of [true, false]) {
    const row = buildGeneralSettingsRows({ ...preferences, spaceSwipeHaptics: enabled }, state, runtime)
      .find(row => row.id === 'space-swipe-haptics')
    assert.equal(row?.checkboxValue, enabled)
    assert.deepEqual(row?.actionPayload, { type: 'update-preference', key: 'spaceSwipeHaptics', value: !enabled })
  }
})
