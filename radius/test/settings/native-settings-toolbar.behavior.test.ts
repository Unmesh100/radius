import assert from 'node:assert/strict'
import test from 'node:test'

import { SETTINGS_NATIVE_TOOLBAR_ITEMS, SETTINGS_SECTION_DEFINITIONS } from '../../src/shared/settings/registry'
import { loadSourceDeclarations } from '../helpers/source-declarations'

// Runs the real toolbar builder of the native Settings snapshot over the real
// section registry.
const { buildNativeToolbarItems } = loadSourceDeclarations('src/main/features/settings/settings-snapshot-builder.ts', [
  'NATIVE_ICON_TO_SF_SYMBOL', 'nativePaneKindForSection', 'NATIVE_PANE_DEFINITIONS',
  'NATIVE_TOOLBAR_SECTION_ORDER', 'buildNativeToolbarItems',
], { SETTINGS_SECTION_DEFINITIONS })

test('native Settings toolbar lists its panes in order and hides the Account tab', () => {
  const items = buildNativeToolbarItems('Michael') as Array<{ id: string; label: string; paneId: string; icon: string }>
  assert.deepEqual(items.map(item => item.paneId), [
    'general', 'appearance', 'command-palette', 'sync', 'shortcuts', 'chat', 'spaces', 'profiles', 'autofill', 'privacy',
    'extensions', 'advanced', 'about',
  ])
  assert.equal(items.some(item => item.paneId === 'account' || item.label === 'Michael'), false,
    'account data stays in the snapshot but is never a toolbar tab')
  assert.equal(items.some(item => item.paneId === 'passwords'), false, 'the internal Passwords pane never reaches AppKit')
  for (const item of items) assert.equal(item.id, item.paneId)
})

test('native toolbar labels and icons agree with the shared registry the renderer uses', () => {
  const items = buildNativeToolbarItems('Account') as Array<{ paneId: string; label: string; icon: string }>
  assert.deepEqual(
    items.map(({ paneId, label }) => [paneId, label]),
    SETTINGS_NATIVE_TOOLBAR_ITEMS.map(({ paneId, label }) => [paneId, label]),
  )
  assert.equal(items.find(item => item.paneId === 'command-palette')?.icon, 'magnifyingglass')
  assert.equal(items.find(item => item.paneId === 'sync')?.icon, 'arrow.triangle.2.circlepath')
  assert.equal(items.find(item => item.paneId === 'about')?.icon, 'info.circle')
})
