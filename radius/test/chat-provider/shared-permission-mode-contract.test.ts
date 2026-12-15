import { readChatPageSource } from '../helpers/chat-page-source.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import {
  permissionLabelForSetting,
  permissionPickMatchesSetting,
} from '../../src/renderer/internal-pages/newtab/helpers/control-options.ts'
import { runtimeGlobalSnapshotFromSettings } from '../../src/renderer/internal-pages/newtab/use-newtab-snapshot.ts'
import {
  applyRuntimeProviderModelsFromSettingsPreferences,
  clampPermissionModeForRuntimeProvider,
} from '../../src/renderer/features/chat/runtime/browser-shell-runtime-provider-data.ts'
import { permissionOptionsForRuntimeProvider } from '../../src/renderer/features/chat/runtime/permission-options.tsx'

const repoRoot = join(import.meta.dirname, '../..')

async function readSource(relativePath: string): Promise<string> {
  return readFile(join(repoRoot, relativePath), 'utf8')
}

test('settings does not expose the shared permission default on agent rows', async () => {
  const source = await readSource('src/main/features/settings/settings-snapshot-builder.ts')

  assert.doesNotMatch(source, /buildNativePermissionsControl/)
  assert.doesNotMatch(source, /permissionsControl/)
  assert.doesNotMatch(source, /type: 'set-default-agent-permissions'/)
})

test('new tab keeps one permission override while switching providers', async () => {
  const [source, hostBridgeSource, pageSnapshotSource] = await Promise.all([
    readSource('src/renderer/internal-pages/newtab/NewTab.tsx'),
    readSource('src/renderer/features/tabs/runtime/renderer-newtab-snapshot-service.ts'),
    readSource('src/renderer/internal-pages/newtab/use-newtab-snapshot.ts'),
  ])

  assert.match(source, /useState<PermissionOption \| null>\(null\)/)
  assert.match(source, /permissionPick\s*\?\? permissionLabelForSetting\(global\.permissions\)/)
  assert.match(source, /sendNewtabSetDefaultChatPermissions\(post, permissionModeForLabel\(next\)\)/)
  assert.match(source, /permissionPickMatchesSetting\(permissionPick, global\.permissions\)/)
  assert.doesNotMatch(source, /permissionPickByProvider/)
  assert.match(
    hostBridgeSource,
    /permissions: settings\.declaredChatDefaults\.permissions/,
  )
  assert.match(
    pageSnapshotSource,
    /runtimeSnapshot\.permissions = settingsPreferences\.declaredChatDefaults\.permissions/,
  )
})

test('new tab settings snapshot carries the raw shared permission value', () => {
  const snapshot = runtimeGlobalSnapshotFromSettings({
    preferences: {},
    piRuntimeModelOverrides: {},
    agentHarnessRuntimeCatalogs: {},
    agentHarnessModelCatalogs: {},
    declaredChatDefaults: {
      model: 'claude-code/fable-5',
      permissions: 'manual',
    },
    revision: 1,
    hydrated: true,
  })

  assert.equal(snapshot.permissions, 'manual')
  assert.equal(permissionLabelForSetting(snapshot.permissions), 'Ask every time')
})

test('optimistic new tab permissions survive stale snapshots until the setting matches', () => {
  assert.equal(permissionPickMatchesSetting('Auto approve', 'manual'), false)
  assert.equal(permissionPickMatchesSetting('Auto approve', 'auto'), false)
  assert.equal(permissionPickMatchesSetting('Auto approve', 'full'), true)
  assert.equal(permissionPickMatchesSetting(null, 'full'), false)
  assert.equal(permissionPickMatchesSetting('Supervised', 'auto'), true)
  assert.equal(permissionPickMatchesSetting('Auto-accept edits', 'edits'), true)
})

test('Antigravity exposes its specific policy choices and gates Auto on the session catalog', t => {
  t.after(() => applyRuntimeProviderModelsFromSettingsPreferences(null))
  const antigravity = {
    provider: 'antigravity', label: 'Antigravity', shortLabel: 'Antigravity',
    defaultModel: 'antigravity-default', models: [{ id: 'antigravity-default', label: 'Default' }],
  }
  applyRuntimeProviderModelsFromSettingsPreferences({
    agentHarnessRuntimeCatalogs: { antigravity: { ...antigravity, permissions: { unsupportedModes: ['auto-approve'] } } },
  })
  assert.deepEqual(permissionOptionsForRuntimeProvider('antigravity').map(option => option.label),
    ['Supervised', 'Auto-accept edits', 'Full access'])
  assert.equal(clampPermissionModeForRuntimeProvider('antigravity', 'auto-approve'), 'default')
  applyRuntimeProviderModelsFromSettingsPreferences({ agentHarnessRuntimeCatalogs: { antigravity } })
  assert.deepEqual(permissionOptionsForRuntimeProvider('antigravity').map(option => option.label),
    ['Supervised', 'Auto-accept edits', 'Auto', 'Full access'])
  assert.equal(clampPermissionModeForRuntimeProvider('antigravity', 'ask'), 'default')
  assert.equal(clampPermissionModeForRuntimeProvider('codex-bridge', 'auto-accept-edits'), 'ask')
})

test('new tab permission choices persist through the shared Settings default', async () => {
  const [
    newtabSource,
    internalPageSource,
    hostSource,
    settingsStoreSource,
    preloadSource,
    mainSource,
    settingsRouterSource,
  ] = await Promise.all([
    readSource('src/renderer/internal-pages/newtab/NewTab.tsx'),
    readChatPageSource(
      'use-chat-model-controls.ts', 'use-chat-runtime-selection.ts', 'use-chat-history.ts',
      'use-chat-page-bridge.ts',
    ),
    readSource('src/renderer/features/tabs/hooks/use-contentview-runtime.ts'),
    readSource('src/renderer/features/settings/state/settings-preferences-store.ts'),
    readSource('src/preload/lib/browser-shell.ts'),
    readSource('src/main/index.ts'),
    readSource('src/main/features/settings/settings-router.ts'),
  ])

  assert.match(
    newtabSource,
    /sendNewtabSetDefaultChatPermissions\(post, permissionModeForLabel\(next\)\)/,
  )
  assert.match(
    hostSource,
    /optimisticallySetDefaultChatPermissions\(permissions\)[\s\S]*applyOptimisticNewtabRuntimePatch\(\{ permissionMode \}\)[\s\S]*setDefaultChatPermissions\(permissionMode\)/,
  )
  assert.match(
    hostSource,
    /applyOptimisticNewtabRuntimePatch[\s\S]*currentNewtabPresentationSeedRef\.current = optimisticPresentationSeed[\s\S]*staleKeeper\.dispose\(\)[\s\S]*ready: false/,
  )
  assert.match(
    internalPageSource,
    /stageNextTabRuntimeDefaults\(runtimePatch\)[\s\S]*type: 'set-default-chat-permissions'/,
  )
  assert.match(
    hostSource,
    /const createActiveTab = React\.useCallback\([\s\S]*currentNewtabPresentationSeedRef\.current/,
  )
  assert.match(
    settingsStoreSource,
    /mutationId < latestDeclaredChatDefaultMutationId[\s\S]*return/,
  )
  assert.match(preloadSource, /ipcRenderer\.invoke\(\s*SETTINGS_SET_DEFAULT_CHAT_PERMISSIONS_CHANNEL,/)
  assert.match(
    mainSource,
    /agentPermissionSettingFromPermissionMode\(permissionMode\)[\s\S]*setNativeDefaultChatPermissions\(setting\)/,
  )
  assert.match(
    settingsRouterSource,
    /setNativeDefaultChatPermissions\(action.permissions\)/,
  )
  assert.match(await readSource('src/main/features/settings/settings-preference-actions.ts'),
    /function setNativeDefaultChatPermissions\([\s\S]*writeRadiusChatPermissions\(setting\)[\s\S]*broadcastSettingsPreferences\(\)[\s\S]*refreshSettingsPreferences\(\)/)
  assert.match(settingsRouterSource,
    /function refreshSettingsPreferences\(\)[\s\S]*scheduleMacPresenterRefresh\(\{ harnessAuthMode: 'cached' \}\)/)
  assert.match(
    settingsRouterSource,
    /requestedHarnessAuthMode === 'cached'[\s\S]*macRefreshHarnessAuthMode = requestedHarnessAuthMode/,
  )
})

test('thinking picks stay local while explicit Settings defaults retain their persistence and warm-seed bridge', async () => {
  const [
    newtabSource,
    internalPageSource,
    commandSource,
    capabilitiesSource,
    hostSource,
    settingsStoreSource,
    preloadSource,
    mainSource,
    settingsRouterSource,
  ] = await Promise.all([
    readSource('src/renderer/internal-pages/newtab/NewTab.tsx'),
    readChatPageSource(
      'use-chat-model-controls.ts', 'use-chat-runtime-selection.ts', 'use-chat-history.ts',
      'use-chat-page-bridge.ts',
    ),
    readSource('src/shared/internal-pages/newtab-commands.ts'),
    readSource('src/shared/radius-core-surfaces/capabilities.json'),
    readSource('src/renderer/features/tabs/hooks/use-contentview-runtime.ts'),
    readSource('src/renderer/features/settings/state/settings-preferences-store.ts'),
    readSource('src/preload/lib/browser-shell.ts'),
    readSource('src/main/index.ts'),
    readSource('src/main/features/settings/settings-router.ts'),
  ])

  assert.doesNotMatch(newtabSource, /sendNewtabSetDefaultChatEffort/)
  assert.doesNotMatch(newtabSource, /setIntelligenceLevel\(null\)/,
    'an explicit draft pick must not reset when it matches the default')
  assert.doesNotMatch(internalPageSource, /type: 'set-default-chat-effort'/)
  assert.match(internalPageSource,
    /applyOptimisticRuntimePatch\(runtimePatch, 'intelligence'\)[\s\S]*if \(!resolvedChatId\) return[\s\S]*type: 'select-runtime'/)
  assert.match(commandSource, /post\('newtab:set-default-chat-effort', \{ effort \}\)/)
  assert.match(capabilitiesSource, /"newtab:set-default-chat-effort"/)
  assert.match(
    hostSource,
    /optimisticallySetDefaultChatEffort\(effort\)[\s\S]*applyOptimisticNewtabRuntimePatch\(\{ intelligenceLevel: effort \}\)[\s\S]*setDefaultChatEffort\(effort\)/,
  )
  assert.match(
    hostSource,
    /applyOptimisticNewtabRuntimePatch[\s\S]*staleKeeper\.dispose\(\)[\s\S]*ready: false/,
  )
  assert.match(settingsStoreSource, /optimisticallySetDefaultChatEffort/)
  assert.match(preloadSource, /ipcRenderer\.invoke\(\s*SETTINGS_SET_DEFAULT_CHAT_EFFORT_CHANNEL,/)
  assert.match(
    mainSource,
    /isPiCodexIntelligenceLevel\(effort\)[\s\S]*setNativeDefaultChatEffort\(effort\)/,
  )
  assert.match(
    settingsRouterSource,
    /setNativeDefaultChatEffort\(action.effort\)/,
  )
  assert.match(await readSource('src/main/features/settings/settings-preference-actions.ts'),
    /function setNativeDefaultChatEffort\([\s\S]*writeRadiusDeclaredChatDefaults\(\{ intelligenceLevel: effort \}\)[\s\S]*broadcastSettingsPreferences\(\)[\s\S]*refreshSettingsPreferences\(\)/)
})

test('start-surface permission choices update defaults while conversation choices stay scoped', async () => {
  const [internalPageSource, commandBridgeSource, routingSource] = await Promise.all([
    readChatPageSource(
      'use-chat-model-controls.ts', 'use-chat-runtime-selection.ts', 'use-chat-history.ts',
      'use-chat-page-bridge.ts',
    ),
    readSource('src/renderer/features/tabs/hooks/chat-command-bridge.ts'),
    readSource('src/renderer/features/tabs/runtime/renderer-chat-tab-routing-service.ts'),
  ])

  assert.doesNotMatch(internalPageSource, /handlePermissionModeChange[\s\S]{0,700}setDefaultChatPermissions/)
  assert.match(
    internalPageSource,
    /if \(shouldUpdateSharedRuntimeDefaults\) \{[\s\S]*type: 'set-default-chat-permissions'[\s\S]*if \(!resolvedChatId\) return[\s\S]*type: 'select-runtime'/,
  )
  assert.match(
    commandBridgeSource,
    /'set-default-chat-permissions': \(command\)[\s\S]*getDeps\(\)\.setDefaultChatPermissions\(command\.permissionMode\)/,
  )
  assert.match(commandBridgeSource, /beginConversationTurn\([\s\S]*session\.context\.runtime/)
  assert.match(routingSource, /this\.runtime\.beginConversationTurn\([\s\S]*await this\.effects\.enqueueMessage\(context, initialMessage\)/)
  for (const source of [internalPageSource, commandBridgeSource, routingSource]) {
    assert.doesNotMatch(source, /scopeConversationRuntime/)
  }
})

test('full-screen and side-chat model switches do not rewrite the shared permission mode', async () => {
  const source = readChatPageSource(
    'use-chat-model-controls.ts', 'use-chat-runtime-selection.ts', 'use-chat-history.ts',
    'use-chat-page-bridge.ts',
  )
  assert.doesNotMatch(source, /permissionModeForProviderSwitch/)
  assert.doesNotMatch(source, /permissionModeByProvider/)
})
