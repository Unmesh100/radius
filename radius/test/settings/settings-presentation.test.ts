import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { arrangeNativeSettingsPanes } from '../../src/shared/settings/presentation'
import { getNativeToolbarItemIdForSection, getSettingsGroupForSection, normalizeSettingsSection, SETTINGS_NATIVE_TOOLBAR_ITEMS } from '../../src/shared/settings/registry'
import type { NativeSettingsPaneSnapshot, SettingsSectionId } from '../../src/shared/settings/types'

test('settings reorganization preserves control payloads and separates tasks', () => {
  const pane = (id: SettingsSectionId, ids: string[]): NativeSettingsPaneSnapshot => ({
    id, label: id, title: id, toolbarLabel: id, toolbarIcon: 'gearshape', kind: 'rows',
    rows: ids.map(id => ({ id, label: id, actionPayload: { type: 'open-radius-config' } })),
  })
  const panes = {
    account: pane('account', ['appearance-header', 'theme-preference']),
    tabs: pane('tabs', []),
    advanced: pane('advanced', ['files-header', 'radius-config', 'preferred-editor', 'advanced-extensions-header', 'disable-extension-newtab-overrides', 'advanced-chat-header', 'default-chat-effort', 'enter-during-turn', 'hide-reasoning-events', 'add-co-author-trailer', 'share-chat-telemetry', 'completion-sound']),
    chat: pane('chat', []), privacy: pane('privacy', ['share-content-data']), about: pane('about', []),
  } as Record<SettingsSectionId, NativeSettingsPaneSnapshot>
  const editor = panes.advanced.rows!.find(row => row.id === 'preferred-editor')!
  const effort = panes.advanced.rows!.find(row => row.id === 'default-chat-effort')!
  const telemetry = panes.advanced.rows!.find(row => row.id === 'share-chat-telemetry')!
  arrangeNativeSettingsPanes(panes)
  assert.deepEqual(panes.account.rows, [])
  assert.deepEqual(panes.general.rows, [])
  assert.deepEqual(panes.appearance.rows!.map(row => row.id), ['theme-preference'])
  assert.deepEqual(panes.extensions.rows!.map(row => row.id), ['disable-extension-newtab-overrides'])
  assert.deepEqual(panes.advanced.rows!.map(row => row.id), ['radius-config', 'preferred-editor'])
  assert.ok(panes.advanced.rows!.includes(editor), 'Default IDE keeps its original preference action')
  assert.ok(panes.chat.rows!.includes(effort), 'Moving controls must retain the exact action object')
  assert.ok(panes.privacy.rows!.includes(telemetry))
  assert.ok(!panes.chat.rows!.includes(telemetry))
})

test('sidebar exposes task pages and legacy visual links reach Appearance', () => {
  assert.equal(normalizeSettingsSection('tabs'), 'appearance')
  assert.equal(normalizeSettingsSection('layout'), 'appearance')
  assert.equal(normalizeSettingsSection('advanced'), 'advanced')
  assert.equal(normalizeSettingsSection(), 'general')
  assert.equal(normalizeSettingsSection('field'), 'command-palette')
  assert.equal(normalizeSettingsSection('search-sites'), 'command-palette')
  assert.equal(SETTINGS_NATIVE_TOOLBAR_ITEMS.find(item => item.paneId === 'command-palette')?.label, 'Field')
  assert.equal(getSettingsGroupForSection('search-sites'), 'command-palette')
  assert.equal(getNativeToolbarItemIdForSection('search-sites'), 'command-palette')
  assert.deepEqual(SETTINGS_NATIVE_TOOLBAR_ITEMS.map(item => item.paneId), [
    'general', 'appearance', 'command-palette', 'sync', 'shortcuts', 'chat', 'spaces', 'profiles', 'autofill', 'privacy', 'extensions', 'advanced', 'about',
  ])
})

test('standalone fixture includes the relocated controls for visual iteration', () => {
  const fixture = JSON.parse(readFileSync(new URL('../../native/macos-settings/preview/fixture.json', import.meta.url), 'utf8'))
  const hasRow = (pane: string, id: string) => fixture.panes[pane].rows.some((row: { id: string }) => row.id === id)
  assert.ok(hasRow('advanced', 'preferred-editor'))
  assert.ok(!hasRow('general', 'preferred-editor'))
  assert.ok(hasRow('appearance', 'theme-preference'))
  assert.ok(hasRow('extensions', 'disable-extension-newtab-overrides'))
  assert.ok(hasRow('privacy', 'share-chat-telemetry'))
  for (const id of ['default-chat-effort', 'enter-during-turn', 'add-co-author-trailer']) {
    assert.ok(hasRow('chat', id), `AI fixture is missing ${id}`)
  }
  assert.ok(!hasRow('chat', 'default-chat-model'), 'Default model is not offered in Settings')
})
