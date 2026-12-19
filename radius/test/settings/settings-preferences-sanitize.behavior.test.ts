import assert from 'node:assert/strict'
import test from 'node:test'

import { normalizeReleaseKitSelectableUpdateChannel } from '@sandbox-technologies/release-kit/desktop'
import { loadSourceDeclarations } from '../helpers/source-declarations'
import { radiusReleaseKitProduct } from '../../src/main/lib/updates/release-kit-product'
import { EMPTY_CHAT_LAST_USED_RUNTIME_MEMORY, parseChatLastUsedRuntimeMemory } from '../../src/shared/chat/last-used-runtime'

// Runs the real preference sanitizer that every settings-preferences.json read
// passes through. Unrelated sub-normalizers are identity stubs.

const { sanitizePreferences } = loadSourceDeclarations('src/main/features/settings/settings-preferences-store.ts', [
  'VALID_PREFERRED_EDITORS', 'parseThemePreference', 'parseTabLayoutPreference', 'parseBookmarkBarVisibilityPreference',
  'parseEnterDuringTurnPreference', 'parsePreferredEditor', 'parseUpdateChannel', 'parseStringRecord',
  'DEFAULT_SETTINGS_PREFERENCES', 'sanitizePreferences',
], {
  EMPTY_CHAT_LAST_USED_RUNTIME_MEMORY, parseChatLastUsedRuntimeMemory,
  PROJECT_GIT_OPEN_FILE_APP_OPTIONS: [{ id: 'system' }, { id: 'cursor' }],
  DEFAULT_PREFERRED_EDITOR: 'system',
  DEFAULT_APP_ICON_ID: 'default',
  normalizeAppIconId: (value: unknown) => value,
  parseModelFavorites: () => ({}),
  normalizeAgentHarnessModelCatalogs: () => ({}),
  normalizeAgentHarnessModelCatalogsByCredentialSource: () => ({}),
  normalizeReleaseKitSelectableUpdateChannel, radiusReleaseKitProduct,
})

const sanitize = (input: Record<string, unknown> | null) => sanitizePreferences(input) as Record<string, unknown>

test('focus-mode overlay preference stays unset until chosen so the build default keeps applying', () => {
  assert.equal(sanitize(null).focusModeTabsOverlay, null)
  assert.equal(sanitize({ focusModeTabsOverlay: 'yes' }).focusModeTabsOverlay, null)
  assert.equal(sanitize({ focusModeTabsOverlay: false }).focusModeTabsOverlay, false)
  assert.equal(sanitize({ focusModeTabsOverlay: true }).focusModeTabsOverlay, true)
})

test('every user-selectable update channel survives a save; anything else falls back to Stable', () => {
  assert.equal(sanitize(null).updateChannel, 'stable')
  for (const channel of ['stable', 'nightly', 'wrecking-ball', 'ade']) assert.equal(sanitize({ updateChannel: channel }).updateChannel, channel)
  for (const channel of ['internal', 'beta', 'wrecking', '', 7]) assert.equal(sanitize({ updateChannel: channel }).updateChannel, 'stable')
})

test('bookmarks bar shows on new tabs unless the user picked always or never', () => {
  assert.equal(sanitize(null).bookmarkBarVisibility, 'newtab')
  assert.equal(sanitize({ bookmarkBarVisibility: 'always' }).bookmarkBarVisibility, 'always')
  assert.equal(sanitize({ bookmarkBarVisibility: 'never' }).bookmarkBarVisibility, 'never')
  assert.equal(sanitize({ bookmarkBarVisibility: 'sometimes' }).bookmarkBarVisibility, 'newtab')
})

test('reasoning events are hidden by default, and the old OpenAI-only setting carries over', () => {
  assert.equal(sanitize(null).hideReasoningEvents, true)
  assert.equal(sanitize({ hideOpenAIReasoningEvents: false }).hideReasoningEvents, false)
  assert.equal(sanitize({ hideOpenAIReasoningEvents: false, hideReasoningEvents: true }).hideReasoningEvents, true,
    'the provider-agnostic setting wins once saved')
})

test('follow-up messages steer by default and queue only when chosen', () => {
  assert.equal(sanitize(null).enterDuringTurn, 'steer')
  assert.equal(sanitize({ enterDuringTurn: 'queue' }).enterDuringTurn, 'queue')
  assert.equal(sanitize({ enterDuringTurn: 'interrupt' }).enterDuringTurn, 'steer')
})

test('active harness setup lanes keep only non-empty string choices', () => {
  assert.deepEqual(sanitize(null).agentHarnessActiveSetupLanes, {})
  assert.deepEqual(
    sanitize({ agentHarnessActiveSetupLanes: { codex: 'codex-api-key', claude: '', cursor: 3 } }).agentHarnessActiveSetupLanes,
    { codex: 'codex-api-key' },
  )
  assert.deepEqual(sanitize({ agentHarnessActiveSetupLanes: ['codex'] }).agentHarnessActiveSetupLanes, {})
})

test('theme preference falls back to system for unknown values', () => {
  assert.equal(sanitize(null).themePreference, 'system')
  assert.equal(sanitize({ themePreference: 'dark' }).themePreference, 'dark')
  assert.equal(sanitize({ themePreference: 'purple' }).themePreference, 'system')
})
