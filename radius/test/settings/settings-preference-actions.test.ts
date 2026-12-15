import assert from 'node:assert/strict'
import test from 'node:test'
import { loadSourceDeclarations } from '../helpers/source-declarations'
import { recordChatLastUsedRuntime, type ChatLastUsedRuntimeMemory } from '../../src/shared/chat/last-used-runtime'
import { isAgentPermissionSetting } from '../../src/shared/chat/agent-permission-settings'
import { SETTINGS_PREFERENCES_UPDATED_EVENT } from '../../src/shared/settings/channels'
import { isPiCodexIntelligenceLevel } from '../../src/shared/pi/codex-runtime-settings'

function fixture() {
  let memory: ChatLastUsedRuntimeMemory = {
    global: { model: 'codex-bridge/old', credentialSource: 'native', intelligenceLevel: 'low', speed: 'fast' },
    projects: { '/project': { model: 'claude-code/project' } },
  }
  const effects: unknown[][] = []
  const api = loadSourceDeclarations('src/main/features/settings/settings-preference-actions.ts', [
    'observers', 'observeSettingsPreferenceChanges', 'notifySettingsPreferenceChanges',
    'broadcastSettingsPreferences', 'recordNativeChatRuntimeUse', 'alignLastUsedRuntimeWithDeclaredDefault',
    'setNativeDefaultChatModel', 'setNativeDefaultChatEffort', 'setNativeDefaultChatPermissions',
  ], {
    recordChatLastUsedRuntime, isAgentPermissionSetting, isPiCodexIntelligenceLevel, SETTINGS_PREFERENCES_UPDATED_EVENT,
    getNativeSettingsPreferences: () => ({ chatLastUsedRuntime: memory }),
    updateNativeSettingsPreferences: (update: { chatLastUsedRuntime: ChatLastUsedRuntimeMemory }) => {
      memory = update.chatLastUsedRuntime; effects.push(['remember', memory])
    },
    writeRadiusDeclaredChatDefaults: (patch: unknown) => effects.push(['defaults', patch]),
    writeRadiusChatPermissions: (value: string) => effects.push(['permissions', value]),
    getSettingsPreferencesPayload: () => ({ chatLastUsedRuntime: memory }),
    BrowserWindow: { getAllWindows: () => [
      { isDestroyed: () => true, webContents: { send: () => assert.fail('destroyed window') } },
      { isDestroyed: () => false, webContents: { send: (...args: unknown[]) => effects.push(['broadcast', ...args]) } },
    ] },
    refreshSettingsPreferences: () => effects.push(['refresh-loaded-settings']),
  })
  return { api, effects, memory: () => memory }
}

test('model defaults persist, invalidate only the global remembered pick and broadcast before returning', () => {
  const f = fixture()
  assert.equal(f.api.setNativeDefaultChatModel(' codex-bridge/new '), undefined)
  assert.deepEqual(f.memory(), { projects: { '/project': { model: 'claude-code/project' } } })
  assert.deepEqual(f.effects.map(effect => effect[0]), ['defaults', 'remember', 'broadcast', 'refresh-loaded-settings'])
  assert.deepEqual(f.effects[0], ['defaults', { model: 'codex-bridge/new' }])
  assert.deepEqual(f.effects[2], ['broadcast', 'settings-preferences-updated', { chatLastUsedRuntime: f.memory() }])
})

test('main policy receives accepted settings before renderer broadcasts and can unsubscribe', () => {
  const f = fixture()
  const off = f.api.observeSettingsPreferenceChanges((value: unknown) => f.effects.push(['native-policy', value])) as () => void
  f.api.setNativeDefaultChatEffort('high')
  assert.deepEqual(f.effects.map(effect => effect[0]), ['defaults', 'remember', 'native-policy', 'broadcast', 'refresh-loaded-settings'])
  off(); f.effects.length = 0
  f.api.setNativeDefaultChatPermissions('auto')
  assert.deepEqual(f.effects.map(effect => effect[0]), ['permissions', 'broadcast', 'refresh-loaded-settings'])
})

test('effort and permissions remain synchronous, preserving remembered credential/model and project picks', () => {
  const f = fixture()
  assert.equal(f.api.setNativeDefaultChatEffort('high'), undefined)
  assert.deepEqual(f.memory().global, { model: 'codex-bridge/old', credentialSource: 'native', intelligenceLevel: 'high', speed: 'fast' })
  assert.equal(f.memory().projects['/project'].model, 'claude-code/project')
  f.effects.length = 0
  assert.equal(f.api.setNativeDefaultChatPermissions('auto'), undefined)
  assert.deepEqual(f.effects.map(effect => effect[0]), ['permissions', 'broadcast', 'refresh-loaded-settings'])
})

test('invalid inputs and unchanged composer choices do not write, broadcast or load UI', () => {
  const f = fixture()
  f.api.setNativeDefaultChatModel('  ')
  f.api.setNativeDefaultChatEffort('invalid')
  f.api.setNativeDefaultChatPermissions('invalid')
  f.api.recordNativeChatRuntimeUse(null, f.memory().global)
  assert.deepEqual(f.effects, [])
  f.api.recordNativeChatRuntimeUse('/project', { model: 'codex-bridge/project' })
  assert.equal(f.memory().global?.model, 'codex-bridge/old')
  assert.equal(f.memory().projects['/project'].model, 'codex-bridge/project')
  assert.deepEqual(f.effects.map(effect => effect[0]), ['remember', 'broadcast'])
})
