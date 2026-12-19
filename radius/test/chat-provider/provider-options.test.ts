import { readChatPageSource } from '../helpers/chat-page-source.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import {
  PI_CODEX_DEFAULT_RUNTIME_MODEL_ID,
} from '../../src/shared/pi/codex-models.ts'
import {
  resolveBrowserShellRuntimeSelection,
  resolveBrowserShellRuntimeSelectionForModelSelection,
  resolveInitialRuntimeSelection,
  resolveRuntimeSelectionForConversation,
  runtimeSelectionForProviderExecution,
} from '../../src/renderer/features/chat/runtime/browser-shell-runtime-selection.ts'
import {
  CLAUDE_CODE_API_KEY_CREDENTIAL_SOURCE,
  CLAUDE_CODE_DEFAULT_CREDENTIAL_SOURCE,
  CLAUDE_CODE_DEFAULT_RUNTIME_MODEL_ID,
  CLAUDE_CODE_NATIVE_CONFIG_CREDENTIAL_SOURCE,
  CLAUDE_CODE_PROVIDER_ID,
} from '../../src/shared/claude-code/claude-code-runtime.ts'
import {
  CURSOR_AGENT_DEFAULT_RUNTIME_MODEL_ID,
  CURSOR_AGENT_PROVIDER_ID,
} from '../../src/shared/cursor/cursor-agent-runtime.ts'
import {
  CODEX_BRIDGE_DEFAULT_RUNTIME_MODEL_ID,
  CODEX_BRIDGE_PROVIDER_ID,
} from '../../src/shared/codex/codex-bridge-runtime.ts'
import type { BrowserShellAgentAuthStatuses } from '../../src/shared/agent-auth/contracts.ts'
import { ANTIGRAVITY_DEFAULT_MODEL } from '../../src/shared/agent-runtime/antigravity-model-id.ts'
import {
  defaultNewtabModelOption,
  newtabModelOptionForRuntimeModelId,
  newtabModelOptions,
  newtabRuntimeModelId,
  primaryNewtabModelOptions,
} from '../../src/renderer/internal-pages/newtab/helpers/control-options.ts'
import {
  applyRuntimeProviderModelsFromSettingsPreferences,
  intelligenceOptionsForRuntimeModel,
  runtimeModelGroupsForModel,
  runtimeModelForProvider,
} from '../../src/renderer/features/chat/runtime/browser-shell-runtime-provider-data.ts'
import {
  settingsPreferencesRuntimeSignature,
  settingsPreferencesSnapshotFromPreferences,
} from '../../src/renderer/features/settings/state/settings-preferences-store.ts'

const runtimeProvidersPath = join(
  import.meta.dirname,
  '../../src/renderer/features/chat/runtime/browser-shell-runtime-providers.ts',
)
const runtimeProviderDataPath = join(
  import.meta.dirname,
  '../../src/shared/chat/browser-shell-runtime-provider-data.ts',
)
const codexModelCatalogPath = join(
  import.meta.dirname,
  '../../src/shared/codex/codex-bridge-model-catalog.ts',
)

function agentAuthStatuses(entries: Record<string, boolean>): BrowserShellAgentAuthStatuses {
  return Object.fromEntries(
    Object.entries(entries).map(([provider, connected]) => [provider, {
      connected,
      source: connected ? provider : 'none',
      credentialSource: connected ? 'auth-file' : 'none',
      credentialType: connected ? 'oauth' : 'none',
    }]),
  ) as BrowserShellAgentAuthStatuses
}

test('initial runtime selection seeds from the enabled catalog default when nothing is declared', () => {
  const selection = resolveInitialRuntimeSelection(null, { agentExecutionMode: 'project' })

  assert.equal(selection.provider, CLAUDE_CODE_PROVIDER_ID)
  assert.equal(selection.model, CLAUDE_CODE_DEFAULT_RUNTIME_MODEL_ID)
  assert.equal(selection.credentialSource, CLAUDE_CODE_DEFAULT_CREDENTIAL_SOURCE)
  assert.equal(selection.agentExecutionMode, 'project')
})

test('Claude promotes three developer-configured models before More Models', () => {
  assert.deepEqual(
    primaryNewtabModelOptions(CLAUDE_CODE_PROVIDER_ID).map((model) => model.label),
    ['Fable 5.2', 'Opus 5.5', 'Sonnet 5.5'],
  )
})

test('Antigravity displays the discovered CLI default while preserving the runtime alias', () => {
  const provider = 'antigravity'
  const hydrogen = 'antigravity:hydrogen'
  const catalog = {
    provider,
    label: 'Antigravity',
    defaultModel: ANTIGRAVITY_DEFAULT_MODEL,
    models: [{ id: ANTIGRAVITY_DEFAULT_MODEL, label: 'Default' }],
  }
  try {
    applyRuntimeProviderModelsFromSettingsPreferences({ agentHarnessRuntimeCatalogs: { [provider]: catalog } })
    assert.equal(defaultNewtabModelOption(provider).label, 'Default')

    applyRuntimeProviderModelsFromSettingsPreferences({
      agentHarnessRuntimeCatalogs: {
        [provider]: {
          ...catalog,
          providerDefaultModel: hydrogen,
          models: [
            ...catalog.models,
            { id: 'antigravity:another-model', label: 'Another model' },
            { id: hydrogen, label: 'Gemini 4 Hydrogen', thinking: true, supportedThinkingLevels: ['low', 'high'] },
          ],
        },
      },
    })
    const modelGroup = runtimeModelGroupsForModel(ANTIGRAVITY_DEFAULT_MODEL, provider)
      .find((group) => group.id === provider)
    assert.equal(modelGroup?.defaultModelId, hydrogen)
    assert.deepEqual(modelGroup?.options.map((model) => model.label), ['Another model', 'Gemini 4 Hydrogen'])
    assert.equal(defaultNewtabModelOption(provider).id, hydrogen)
    assert.equal(newtabModelOptionForRuntimeModelId(provider, ANTIGRAVITY_DEFAULT_MODEL)?.id, hydrogen)
    assert.equal(newtabRuntimeModelId(provider), ANTIGRAVITY_DEFAULT_MODEL)
    assert.equal(newtabRuntimeModelId(provider, hydrogen, ANTIGRAVITY_DEFAULT_MODEL), hydrogen)
    assert.equal(runtimeModelForProvider(provider, ANTIGRAVITY_DEFAULT_MODEL), ANTIGRAVITY_DEFAULT_MODEL)
    assert.deepEqual(intelligenceOptionsForRuntimeModel(ANTIGRAVITY_DEFAULT_MODEL).map((option) => option.id), ['low', 'high'])
  } finally {
    applyRuntimeProviderModelsFromSettingsPreferences({})
  }
})

test('Codex promotes the current fallback models and preserves explicit legacy selections', () => {
  assert.deepEqual(
    primaryNewtabModelOptions(CODEX_BRIDGE_PROVIDER_ID).map((model) => model.label),
    ['GPT-6.2 Sol', 'GPT-6.2 Astra', 'GPT-6.1 Terra'],
  )
  const terra = resolveInitialRuntimeSelection({
    model: 'codex-bridge/gpt-6.1-terra', intelligenceLevel: 'ultra', speed: 'fast',
  })
  assert.equal(terra.model, 'codex-bridge/gpt-6.1-terra')
  assert.equal(terra.intelligenceLevel, 'ultra')
  assert.equal(terra.speed, 'fast')
  for (const model of ['gpt-6-astra', 'gpt-6.1-sol', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna', 'gpt-6-luna']) {
    const selection = resolveInitialRuntimeSelection({ model: `codex-bridge/${model}` })
    assert.equal(selection.model, `codex-bridge/${model}`)
  }
})

test('initial runtime selection honors a valid declared model and clamps its settings', () => {
  const selection = resolveInitialRuntimeSelection({
    model: 'claude-code/fable-5',
    intelligenceLevel: 'xhigh',
    speed: 'fast',
  })

  assert.equal(selection.provider, CLAUDE_CODE_PROVIDER_ID)
  assert.equal(selection.model, 'claude-code/fable-5')
  assert.equal(selection.intelligenceLevel, 'xhigh')
  // Fable 5 has no fast mode; the last-used speed clamps to standard.
  assert.equal(selection.speed, 'standard')
})

test('Claude model selection follows the same canonical model when the auth lane changes', () => {
  const claudeCatalog = (
    credentialSource: 'claude-native-config' | 'claude-api-key',
    defaultModel: string,
    opusModel: string,
  ) => ({
    provider: CLAUDE_CODE_PROVIDER_ID,
    harnessId: 'claude-code',
    label: 'Claude Code',
    shortLabel: 'Claude',
    credentialSource,
    defaultModel,
    models: [
      {
        id: opusModel,
        runtimeModelId: opusModel.slice('claude-code/'.length),
        canonicalModelId: 'claude-opus-5-5',
        label: 'Opus 5.5',
        credentialSource,
      },
      {
        id: 'claude-code/sonnet',
        runtimeModelId: 'sonnet',
        canonicalModelId: 'claude-sonnet-5-5',
        label: 'Sonnet 5.5',
        credentialSource,
      },
    ],
  })

  try {
    applyRuntimeProviderModelsFromSettingsPreferences({
      agentHarnessRuntimeCatalogs: {
        [CLAUDE_CODE_PROVIDER_ID]: claudeCatalog(
          CLAUDE_CODE_NATIVE_CONFIG_CREDENTIAL_SOURCE,
          'claude-code/sonnet',
          'claude-code/opus',
        ),
      },
    })
    assert.equal(
      resolveInitialRuntimeSelection({ model: CLAUDE_CODE_DEFAULT_RUNTIME_MODEL_ID }).model,
      'claude-code/opus',
    )

    applyRuntimeProviderModelsFromSettingsPreferences({
      agentHarnessRuntimeCatalogs: {
        [CLAUDE_CODE_PROVIDER_ID]: claudeCatalog(
          CLAUDE_CODE_API_KEY_CREDENTIAL_SOURCE,
          'claude-code/opus[1m]',
          'claude-code/opus[1m]',
        ),
      },
    })
    assert.equal(
      resolveInitialRuntimeSelection({ model: CLAUDE_CODE_DEFAULT_RUNTIME_MODEL_ID }).model,
      'claude-code/opus[1m]',
    )
    assert.equal(
      runtimeModelForProvider(CLAUDE_CODE_PROVIDER_ID, 'claude-code/opus'),
      'claude-code/opus[1m]',
    )
    assert.equal(
      newtabRuntimeModelId(
        CLAUDE_CODE_PROVIDER_ID,
        'claude-code/opus',
        CLAUDE_CODE_DEFAULT_RUNTIME_MODEL_ID,
      ),
      'claude-code/opus[1m]',
    )
  } finally {
    applyRuntimeProviderModelsFromSettingsPreferences({})
  }
})

test('legacy Codex Sol selections migrate before renderer catalog validation', () => {
  const declared = resolveInitialRuntimeSelection({
    model: 'codex-bridge/gpt-5.6-radius',
  })
  assert.equal(declared.provider, 'codex-bridge')
  assert.equal(declared.model, 'codex-bridge/gpt-5.6-sol')

  const persisted = resolveRuntimeSelectionForConversation({
    provider: 'codex-bridge',
    model: 'codex-bridge/gpt-5.6-radius',
  })
  assert.equal(persisted.provider, 'codex-bridge')
  assert.equal(persisted.model, 'codex-bridge/gpt-5.6-sol')
})

test('initial runtime selection preserves Opus 5 max effort without leaking it to other models', () => {
  const opus5 = resolveInitialRuntimeSelection({
    model: 'claude-code/opus-5',
    intelligenceLevel: 'max',
    speed: 'fast',
  })
  assert.equal(opus5.model, 'claude-code/opus-5')
  assert.equal(opus5.intelligenceLevel, 'max')
  assert.equal(opus5.speed, 'fast')

  const opus48 = resolveInitialRuntimeSelection({
    model: 'claude-code/opus-4-8',
    intelligenceLevel: 'max',
  })
  assert.equal(opus48.model, 'claude-code/opus-4-8')
  assert.equal(opus48.intelligenceLevel, 'xhigh')

  const codex = resolveInitialRuntimeSelection({
    model: 'codex-bridge/gpt-5.5',
    intelligenceLevel: 'max',
  })
  assert.equal(codex.intelligenceLevel, 'xhigh')
})

test('initial runtime selection falls back when the declared model is not in a catalog', () => {
  const staleModel = resolveInitialRuntimeSelection({ model: 'claude-code/removed-model' })
  assert.equal(staleModel.model, CLAUDE_CODE_DEFAULT_RUNTIME_MODEL_ID)

  // Codex is a registered runtime catalog, so a declared codex model is honored.
  const codexModel = resolveInitialRuntimeSelection({ model: 'codex-bridge/gpt-5.5' })
  assert.equal(codexModel.provider, 'codex-bridge')
  assert.equal(codexModel.model, 'codex-bridge/gpt-5.5')

  // Pi models have no runtime catalog and fall back to the default harness.
  const piModel = resolveInitialRuntimeSelection({ model: PI_CODEX_DEFAULT_RUNTIME_MODEL_ID })
  assert.equal(piModel.provider, CLAUDE_CODE_PROVIDER_ID)
  assert.equal(piModel.model, CLAUDE_CODE_DEFAULT_RUNTIME_MODEL_ID)
})

test('new and inheriting chats fall back from a disconnected provider to a connected provider', () => {
  const statuses = agentAuthStatuses({
    [CLAUDE_CODE_PROVIDER_ID]: false,
    [CODEX_BRIDGE_PROVIDER_ID]: true,
    [CURSOR_AGENT_PROVIDER_ID]: false,
  })

  const initial = resolveInitialRuntimeSelection({
    model: 'claude-code/fable-5',
    intelligenceLevel: 'max',
  }, { agentAuthStatuses: statuses })
  assert.equal(initial.provider, CODEX_BRIDGE_PROVIDER_ID)
  assert.equal(initial.model, CODEX_BRIDGE_DEFAULT_RUNTIME_MODEL_ID)
  assert.equal(initial.intelligenceLevel, 'xhigh')

  const inheriting = resolveRuntimeSelectionForConversation(
    {
      provider: CLAUDE_CODE_PROVIDER_ID,
      model: CLAUDE_CODE_DEFAULT_RUNTIME_MODEL_ID,
    },
    null,
    'inheriting',
    { agentAuthStatuses: statuses },
  )
  assert.equal(inheriting.provider, CODEX_BRIDGE_PROVIDER_ID)
  assert.equal(inheriting.model, CODEX_BRIDGE_DEFAULT_RUNTIME_MODEL_ID)

  const scoped = resolveRuntimeSelectionForConversation(
    {
      provider: CLAUDE_CODE_PROVIDER_ID,
      model: CLAUDE_CODE_DEFAULT_RUNTIME_MODEL_ID,
    },
    null,
    'conversation-scoped',
    { agentAuthStatuses: statuses },
  )
  assert.equal(scoped.provider, CLAUDE_CODE_PROVIDER_ID)
  assert.equal(scoped.model, CLAUDE_CODE_DEFAULT_RUNTIME_MODEL_ID)
})

test('initial runtime selection stays stable before auth is known or when no provider is connected', () => {
  const optimistic = resolveInitialRuntimeSelection({ model: 'claude-code/fable-5' })
  assert.equal(optimistic.model, 'claude-code/fable-5')

  const disconnected = resolveInitialRuntimeSelection({ model: 'claude-code/fable-5' }, {
    agentAuthStatuses: agentAuthStatuses({
      [CLAUDE_CODE_PROVIDER_ID]: false,
      [CODEX_BRIDGE_PROVIDER_ID]: false,
      [CURSOR_AGENT_PROVIDER_ID]: false,
    }),
  })
  assert.equal(disconnected.model, 'claude-code/fable-5')
})

test('initial runtime selection seeds one shared permission mode for every provider', () => {
  const bypass = resolveInitialRuntimeSelection({
    model: 'claude-code/fable-5',
    permissions: 'bypass',
  })
  assert.equal(bypass.permissionMode, 'bypass')

  const manual = resolveInitialRuntimeSelection({
    model: 'codex-bridge/gpt-5.5',
    permissions: 'manual',
  })
  assert.equal(manual.permissionMode, 'ask')

  // Missing or invalid settings fall back to the hardcoded default.
  assert.equal(resolveInitialRuntimeSelection(null).permissionMode, 'default')
  assert.equal(
    resolveInitialRuntimeSelection({
      model: 'claude-code/fable-5',
      permissions: 'yolo',
    }).permissionMode,
    'default',
  )
})

test('permission mode is retained across provider and model switches', () => {
  const runtime = resolveBrowserShellRuntimeSelection({
    patch: {
      provider: CLAUDE_CODE_PROVIDER_ID,
      model: 'claude-code/fable-5',
      permissionMode: 'bypass',
    },
  })

  // Model-selection resolution applies the switch too.
  const switched = resolveBrowserShellRuntimeSelectionForModelSelection({
    runtime,
    selection: { model: 'codex-bridge/gpt-5.5', provider: 'codex-bridge' },
  })
  assert.equal(switched.provider, 'codex-bridge')
  assert.equal(switched.permissionMode, 'bypass')
})

test('unsupported providers clamp only their execution copy of the shared permission mode', () => {
  const claude = resolveBrowserShellRuntimeSelection({
    patch: {
      provider: CLAUDE_CODE_PROVIDER_ID,
      model: CLAUDE_CODE_DEFAULT_RUNTIME_MODEL_ID,
      permissionMode: 'ask',
    },
  })
  const cursor = resolveBrowserShellRuntimeSelectionForModelSelection({
    runtime: claude,
    selection: {
      model: CURSOR_AGENT_DEFAULT_RUNTIME_MODEL_ID,
      provider: CURSOR_AGENT_PROVIDER_ID,
    },
  })

  assert.equal(cursor.permissionMode, 'ask', 'conversation keeps the shared choice')
  assert.equal(
    runtimeSelectionForProviderExecution(cursor).permissionMode,
    'default',
    'Cursor receives its supported fallback',
  )

  const backToClaude = resolveBrowserShellRuntimeSelectionForModelSelection({
    runtime: cursor,
    selection: { model: CLAUDE_CODE_DEFAULT_RUNTIME_MODEL_ID, provider: CLAUDE_CODE_PROVIDER_ID },
  })
  assert.equal(backToClaude.permissionMode, 'ask', 'round trip restores the unchanged shared choice')
})

test('conversation runtime resolution seeds unpicked chats from declared defaults', () => {
  const declared = {
    model: 'codex-bridge/gpt-5.5',
    permissions: 'full' as const,
  }

  // No stored patch at all: the side-chat composer and send path track the
  // declared settings default, not the hardcoded bundled default.
  const unpicked = resolveRuntimeSelectionForConversation(undefined, declared)
  assert.equal(unpicked.provider, 'codex-bridge')
  assert.equal(unpicked.model, 'codex-bridge/gpt-5.5')
  assert.equal(unpicked.permissionMode, 'auto-approve')

  // A partial patch without a harness/model pick wins field-wise while the
  // rest keeps tracking the declared default.
  const permissionTweak = resolveRuntimeSelectionForConversation(
    { permissionMode: 'ask' },
    declared,
  )
  assert.equal(permissionTweak.provider, 'codex-bridge')
  assert.equal(permissionTweak.model, 'codex-bridge/gpt-5.5')
  assert.equal(permissionTweak.permissionMode, 'ask')

  // Same for an effort-only tweak (reducer-shaped: tweak + revision only):
  // model and permissions keep tracking settings.
  const effortTweak = resolveRuntimeSelectionForConversation(
    { intelligenceLevel: 'high', revision: 2 },
    declared,
  )
  assert.equal(effortTweak.model, 'codex-bridge/gpt-5.5')
  assert.equal(effortTweak.intelligenceLevel, 'high')
  assert.equal(effortTweak.permissionMode, 'auto-approve')
  assert.equal(effortTweak.revision, 2)

  // Once the first message scopes the conversation, its snapshot resolves
  // alone and declared defaults stop applying.
  const picked = resolveRuntimeSelectionForConversation(
    {
      provider: CLAUDE_CODE_PROVIDER_ID,
      model: CLAUDE_CODE_DEFAULT_RUNTIME_MODEL_ID,
      permissionMode: 'bypass',
    },
    declared,
    'conversation-scoped',
  )
  assert.equal(picked.provider, CLAUDE_CODE_PROVIDER_ID)
  assert.equal(picked.model, CLAUDE_CODE_DEFAULT_RUNTIME_MODEL_ID)
  assert.equal(picked.permissionMode, 'bypass')

  const changedDefaults = { ...declared, permissions: 'manual' as const }
  const inheritingAfterDefaultChange = resolveRuntimeSelectionForConversation(
    { intelligenceLevel: 'high' },
    changedDefaults,
    'inheriting',
  )
  assert.equal(inheritingAfterDefaultChange.permissionMode, 'ask')
  const inheritingHarnessChoice = resolveRuntimeSelectionForConversation(
    {
      provider: CLAUDE_CODE_PROVIDER_ID,
      model: CLAUDE_CODE_DEFAULT_RUNTIME_MODEL_ID,
    },
    changedDefaults,
    'inheriting',
  )
  assert.equal(inheritingHarnessChoice.permissionMode, 'ask', 'a model pick alone does not scope an empty chat')
  const scopedAfterDefaultChange = resolveRuntimeSelectionForConversation(
    picked,
    changedDefaults,
    'conversation-scoped',
  )
  assert.equal(scopedAfterDefaultChange.permissionMode, 'bypass')

  // No declaration degrades to the bundled default, exactly as before.
  const bare = resolveRuntimeSelectionForConversation(undefined, null)
  assert.equal(bare.provider, CLAUDE_CODE_PROVIDER_ID)
  assert.equal(bare.model, CLAUDE_CODE_DEFAULT_RUNTIME_MODEL_ID)
  assert.equal(bare.permissionMode, 'default')
})

test('settings preferences store validates the shared declared permission mode', () => {
  const snapshot = settingsPreferencesSnapshotFromPreferences({
    radiusChatDefaults: {
      model: 'claude-code/fable-5',
      permissions: 'full',
      agentNetworkAccess: {
        'codex-bridge': false,
        'claude-code': 'yes',
      },
    },
  })
  assert.deepEqual(snapshot.declaredChatDefaults, {
    model: 'claude-code/fable-5',
    permissions: 'full',
  })

  const invalid = settingsPreferencesSnapshotFromPreferences({
    radiusChatDefaults: { permissions: 'yolo' },
  })
  assert.equal(invalid.declaredChatDefaults, null)
})

test('browser-shell runtime selection defaults to the enabled Claude Code harness', () => {
  assert.equal(
    resolveBrowserShellRuntimeSelection().provider,
    CLAUDE_CODE_PROVIDER_ID,
  )
  assert.equal(
    resolveBrowserShellRuntimeSelection().model,
    CLAUDE_CODE_DEFAULT_RUNTIME_MODEL_ID,
  )
  assert.equal(
    resolveBrowserShellRuntimeSelection().credentialSource,
    CLAUDE_CODE_DEFAULT_CREDENTIAL_SOURCE,
  )
})

test('existing Pi runtime patches remain on the internal runtime', () => {
  const selection = resolveBrowserShellRuntimeSelection({
    patch: {
      provider: 'pi',
      model: PI_CODEX_DEFAULT_RUNTIME_MODEL_ID,
    },
  })

  assert.equal(selection.provider, 'pi')
  assert.equal(selection.model, PI_CODEX_DEFAULT_RUNTIME_MODEL_ID)
})

test('browser-shell runtime selection preserves Claude Code model overrides', () => {
  const selection = resolveBrowserShellRuntimeSelection({
    patch: {
      provider: CLAUDE_CODE_PROVIDER_ID,
      model: 'claude-code/sonnet-5',
      intelligenceLevel: 'xhigh',
      agentExecutionMode: 'project',
      chatMode: 'plan',
    },
  })

  assert.equal(selection.provider, CLAUDE_CODE_PROVIDER_ID)
  assert.equal(selection.model, 'claude-code/sonnet-5')
  assert.equal(selection.credentialSource, CLAUDE_CODE_DEFAULT_CREDENTIAL_SOURCE)
  assert.equal(selection.intelligenceLevel, 'xhigh')
  assert.equal(selection.chatMode, 'plan')
})

test('newtab model selection uses Claude runtime model ids instead of display labels', () => {
  // A stale pick from a disabled provider falls back to the catalog default.
  assert.equal(
    newtabRuntimeModelId(CLAUDE_CODE_PROVIDER_ID, PI_CODEX_DEFAULT_RUNTIME_MODEL_ID),
    CLAUDE_CODE_DEFAULT_RUNTIME_MODEL_ID,
  )
  // A valid pick wins; a valid seed is used when nothing is picked.
  assert.equal(
    newtabRuntimeModelId(CLAUDE_CODE_PROVIDER_ID, 'claude-code/fable-5', 'claude-code/sonnet-5'),
    'claude-code/fable-5',
  )
  assert.equal(
    newtabRuntimeModelId(CLAUDE_CODE_PROVIDER_ID, undefined, 'claude-code/sonnet-5'),
    'claude-code/sonnet-5',
  )
  assert.equal(
    defaultNewtabModelOption(CLAUDE_CODE_PROVIDER_ID).runtimeModelId,
    CLAUDE_CODE_DEFAULT_RUNTIME_MODEL_ID,
  )
  assert.ok(
    newtabModelOptions(CLAUDE_CODE_PROVIDER_ID)
      .some((model) => model.runtimeModelId === CLAUDE_CODE_DEFAULT_RUNTIME_MODEL_ID),
  )
  assert.ok(
    newtabModelOptions(CLAUDE_CODE_PROVIDER_ID)
      .some((model) => model.runtimeModelId === 'claude-code/fable-5'),
  )
})

test('settings preferences snapshot derives catalogs at the renderer boundary', () => {
  const snapshot = settingsPreferencesSnapshotFromPreferences({
    piRuntimeModelOverrides: {
      anthropic: [
        {
          modelId: 'claude-test',
          runtimeModelId: 'anthropic/claude-test',
          label: 'Claude Test',
        },
      ],
    },
  })

  assert.deepEqual(Object.keys(snapshot.piRuntimeModelOverrides), ['anthropic'])
  assert.deepEqual(snapshot.agentHarnessRuntimeCatalogs, {})
  assert.deepEqual(snapshot.agentHarnessModelCatalogs, {})
  assert.equal(
    settingsPreferencesRuntimeSignature(snapshot),
    JSON.stringify([
      snapshot.piRuntimeModelOverrides,
      snapshot.agentHarnessRuntimeCatalogs,
      snapshot.declaredChatDefaults,
      snapshot.chatLastUsedRuntime,
    ]),
  )
})

test('browser-shell chat exposes bundled Claude Code as the enabled harness', async () => {
  const source = await readFile(runtimeProviderDataPath, 'utf8')

  assert.match(source, /DEFAULT_AGENT_HARNESS_RUNTIME_CATALOGS/)
  assert.match(source, /\[CLAUDE_CODE_PROVIDER_ID\]: applyAgentHarnessModelPresentationPolicy\(createClaudeCodeModelCatalog\(\)\)/)
  assert.match(source, /\[CODEX_BRIDGE_PROVIDER_ID\]: applyAgentHarnessModelPresentationPolicy\(createCodexBridgeModelCatalog\(\)\)/)
  assert.match(source, /DEFAULT_AGENT_RUNTIME_PROVIDER: BrowserShellRuntimeProvider = CLAUDE_CODE_PROVIDER_ID/)
  assert.match(source, /export function enabledProviderForModel/)
  assert.doesNotMatch(source, /ENABLED_RUNTIME_PROVIDERS/)
  // The old defaultChatAgent-to-provider mapping is gone with the preference.
  assert.doesNotMatch(source, /DefaultChatAgent/)
  assert.doesNotMatch(source, /VITE_RADIUS_CODEX_BRIDGE/)
  assert.doesNotMatch(source, /CODEX_BRIDGE_RUNTIME_ENABLED/)
})

test('browser-shell provider options are rendered from the runtime catalog', async () => {
  const source = await readFile(runtimeProvidersPath, 'utf8')

  assert.match(source, /providerOptionsForRuntimeCatalog/)
  assert.match(source, /runtimeModelGroupsForModel\(''\)/)
  assert.doesNotMatch(source, /ENABLED_RUNTIME_PROVIDERS/)
  assert.doesNotMatch(source, /RUNTIME_PROVIDER_CATALOG/)
  assert.doesNotMatch(source, /providerIcon\('pi'\)/)
  assert.doesNotMatch(source, /createElement\(Radius/)
})

test('browser-shell Codex harness exposes models through its extension catalog', async () => {
  const [runtimeSource, catalogSource] = await Promise.all([
    readFile(runtimeProviderDataPath, 'utf8'),
    readFile(codexModelCatalogPath, 'utf8'),
  ])

  assert.match(runtimeSource, /agentHarnessRuntimeCatalogsFromSettingsPreferences/)
  assert.match(runtimeSource, /modelsFromCatalog\(provider\)/)
  assert.match(runtimeSource, /applyAgentHarnessModelPresentationPolicy\(createCodexBridgeModelCatalog\(\)\)/)
  assert.match(catalogSource, /createCodexBridgeModelCatalog/)
  assert.doesNotMatch(catalogSource, /label: 'Codex config'/)
  assert.match(catalogSource, /CODEX_BRIDGE_HARNESS_MODELS/)
  assert.match(catalogSource, /codexModelIdentity\('gpt-5\.6-sol'\)/)
  assert.doesNotMatch(catalogSource, /codexBridgeRuntimeModelId\('gpt-5\.6-radius'\)/)
  assert.match(catalogSource, /codexModelIdentity\('gpt-5\.5'\)/)
  assert.match(catalogSource, /rank: 'Default'/)
  assert.match(catalogSource, /supportedThinkingLevels: \['off', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'\]/)
  assert.match(catalogSource, /CODEX_BRIDGE_CONFIG_CREDENTIAL_SOURCE/)
  assert.doesNotMatch(catalogSource, /getPiRuntimeModelsForProvider/)
  assert.doesNotMatch(catalogSource, /PI_OPENAI_CODEX_PROVIDER_ID/)
  assert.doesNotMatch(catalogSource, /PI_OPENAI_API_PROVIDER_ID/)
  assert.doesNotMatch(catalogSource, /PI_AZURE_OPENAI_PROVIDER_ID/)
  assert.doesNotMatch(runtimeSource, /getPiRuntimeModelsForProvider\(credentialSource\)/)
  assert.doesNotMatch(runtimeSource, /modelsForCodexBridgeCredentialSource/)
  assert.doesNotMatch(runtimeSource, /pi-selected-model/)
})

test('browser-shell chat wires Codex intelligence and speed settings into the composer', async () => {
  const source = readChatPageSource(
    'use-chat-model-controls.ts', 'use-chat-composer.tsx', 'use-chat-runtime-selection.ts',
  )

  assert.match(source, /intelligenceOptionsForRuntimeModel/)
  assert.match(source, /speedOptionsForRuntimeModel/)
  assert.match(source, /clampRuntimeIntelligenceLevelForRuntimeModel/)
  assert.match(source, /clampRuntimeSpeedForRuntimeModel/)
  assert.match(source, /credentialSource: selection\?\.credentialSource/)
  assert.match(source, /intelligence: intelligenceFeature/)
  assert.match(source, /speed: speedFeature/)
  assert.match(source, /contextUsage: false/)
  const core = await readFile(join(import.meta.dirname, '../../src/renderer/features/chat/components/chat-surface.tsx'), 'utf8')
  assert.match(core, /intelligence=\{controller\.intelligence\}/)
  assert.match(core, /speed=\{controller\.speed\}/)
  assert.match(core, /contextUsage=\{controller\.contextUsage\}/)
})

test('browser-shell chat composer keeps Pi implicit and uses the newtab-style left context control', async () => {
  const source = readChatPageSource('use-chat-model-controls.ts', 'use-chat-composer.tsx', 'use-chat-project.tsx')

  assert.doesNotMatch(source, /providers=\{providersFeature\}/)
  assert.doesNotMatch(source, /PROVIDER_OPTIONS/)
  assert.match(source, /projectContext: projectContextFeature/)
  const core = await readFile(join(import.meta.dirname, '../../src/renderer/features/chat/components/chat-surface.tsx'), 'utf8')
  assert.match(core, /projectContext=\{controller\.projectContext\}/)
  assert.match(source, /ariaLabel: 'Add context'/)
  assert.match(source, /disabled: capabilities\.images === false/)
  assert.doesNotMatch(source, /disabled: isStreaming \|\| capabilities\.images === false/)
})

test('chat composer toolbar controls share the same hover surface', async () => {
  const [inputSource, permissionSource, modelSource, providerSource] = await Promise.all([
    readFile(
      join(import.meta.dirname, '../../../packages/chat-ui/src/composer/ChatInput.tsx'),
      'utf8',
    ),
    readFile(
      join(import.meta.dirname, '../../../packages/chat-ui/src/composer/PermissionSelector.tsx'),
      'utf8',
    ),
    readFile(
      join(import.meta.dirname, '../../../packages/chat-ui/src/composer/ModelSelector.tsx'),
      'utf8',
    ),
    readFile(
      join(import.meta.dirname, '../../../packages/chat-ui/src/composer/ProviderSelector.tsx'),
      'utf8',
    ),
  ])

  assert.match(inputSource, /size-8 rounded-full[\s\S]*hover:bg-\[var\(--chat-surface-muted\)\]/)
  assert.match(inputSource, /className="-ml-1 shrink-0"/)
  assert.match(inputSource, /className="-ml-1 min-w-0 shrink-0"/)
  assert.match(permissionSource, /inline-flex h-8[\s\S]*hover:bg-\[var\(--chat-surface-muted\)\]/)
  assert.match(permissionSource, /text-\[13px\] leading-\[18px\]/)
  assert.doesNotMatch(permissionSource, /text-\[12px\] leading-\[1\.15\]/)
  assert.match(modelSource, /inline-flex h-8[\s\S]*hover:bg-\[var\(--chat-surface-muted\)\]/)
  assert.match(providerSource, /inline-flex h-8[\s\S]*hover:bg-\[var\(--chat-surface-muted\)\]/)
  assert.doesNotMatch(providerSource, /border-\[#ECEDED\]/)
  assert.doesNotMatch(providerSource, /bg-neutral-100/)
  assert.match(providerSource, /text-\[13px\] leading-\[18px\]/)
  assert.match(providerSource, /rounded-\[18px\]/)
  assert.doesNotMatch(providerSource, /text-sm/)
})

test('composer runtime picker groups models by harness and keeps runtime chips adjacent', async () => {
  const [
    modelSource,
    inputSource,
    composerTypesSource,
    chatSurfaceSource,
    runtimeSource,
    runtimeDataSource,
    piModelsSource,
    streamingTokensCss,
  ] = await Promise.all([
    readFile(
      join(import.meta.dirname, '../../../packages/chat-ui/src/composer/ModelSelector.tsx'),
      'utf8',
    ),
    readFile(
      join(import.meta.dirname, '../../../packages/chat-ui/src/composer/ChatInput.tsx'),
      'utf8',
    ),
    readFile(
      join(import.meta.dirname, '../../../packages/chat-ui/src/composer/composerTypes.ts'),
      'utf8',
    ),
    readChatPageSource('use-chat-model-controls.ts', 'use-chat-composer.tsx', 'use-chat-runtime-selection.ts'),
    readFile(runtimeProvidersPath, 'utf8'),
    readFile(runtimeProviderDataPath, 'utf8'),
    readFile(
      join(import.meta.dirname, '../../src/shared/pi/codex-models.ts'),
      'utf8',
    ),
    readFile(
      join(import.meta.dirname, '../../../packages/chat-ui/src/styles/streaming-tokens.css'),
      'utf8',
    ),
  ])
  const triggerBlock = modelSource.match(/<button[\s\S]*?aria-haspopup="menu"[\s\S]*?>/)?.[0] ?? ''

  assert.match(composerTypesSource, /export type ChatInputModelGroup/)
  assert.match(composerTypesSource, /export type ChatInputModelSelection/)
  assert.match(composerTypesSource, /export type ChatInputEditorContent/)
  assert.match(modelSource, /function flattenModelGroups/)
  assert.match(modelSource, /function buildGroupedModelMenuRows/)
  assert.match(modelSource, /resolveModelPicker\(/)
  assert.match(modelSource, /presentationPolicy: group\.presentationPolicy/)
  assert.doesNotMatch(modelSource, /option\.rank === 'Default'/)
  assert.doesNotMatch(modelSource, /option\.primaryOrder !== undefined/)
  assert.doesNotMatch(modelSource, /GROUPED_MODEL_MENU_PROMOTED_MODEL_IDS/)
  assert.doesNotMatch(modelSource, /modelIdFromOptionId/)
  assert.match(modelSource, /resolution\.primaryModels/)
  assert.match(modelSource, /resolution\.overflowModels/)
  assert.match(modelSource, /const useGroupedHarnessMenu = groupedModelMenuRows\.length > 0/)
  assert.match(modelSource, /modelGroups\.map\(\(group, groupIndex\)/)
  assert.match(modelSource, /group\.label/)
  assert.match(modelSource, /More Models/)
  assert.match(modelSource, /row\.kind === 'more'/)
  assert.match(modelSource, /activeGroupedMoreRow/)
  assert.match(modelSource, /getGroupedMoreSubmenuStyle/)
  assert.doesNotMatch(modelSource, /activeGroupedMoreRow\.group\.label/)
  assert.match(modelSource, /showGroupedHarnessesRow/)
  assert.match(modelSource, /settingsLabel/)
  assert.match(modelSource, /groupedModelMenuRows\[highlightedIndex\]/)
  assert.doesNotMatch(modelSource, /const groupEntries = groupedModelEntries\.filter/)
  assert.match(modelSource, /onChange\?\.\(option\.id, \{/)
  assert.match(modelSource, /provider: option\.provider \?\? selection\?\.provider/)
  assert.match(modelSource, /id="model-selector-tooltip"[\s\S]*highlightedOption\.label/)
  assert.match(modelSource, /function isModelSelectorShortcut\(event: KeyboardEvent\)/)
  assert.match(modelSource, /event\.metaKey/)
  assert.match(modelSource, /!event\.altKey/)
  assert.match(modelSource, /event\.code === 'KeyP'/)
  assert.match(modelSource, /setOpen\(true\)/)
  assert.match(modelSource, /const handleMenuNavigationKeyDown = React\.useCallback/)
  assert.match(modelSource, /event\.key === 'ArrowDown'/)
  assert.match(modelSource, /event\.key === 'ArrowUp'/)
  assert.match(modelSource, /event\.key === 'ArrowRight'/)
  assert.match(modelSource, /event\.key === 'ArrowLeft'/)
  assert.match(modelSource, /event\.key === 'Enter'/)
  assert.match(modelSource, /type ActiveGroupedMoreMenu/)
  assert.match(modelSource, /activeGroupedMoreMenu/)
  assert.match(modelSource, /activeGroupedMoreEntryIndex/)
  assert.match(modelSource, /setActiveGroupedMoreMenu/)
  assert.match(modelSource, /openGroupedMoreRow\(groupedRow\)/)
  assert.match(modelSource, /closeGroupedMoreRow\(\)/)
  assert.match(modelSource, /React\.useEffectEvent/)
  assert.match(modelSource, /function focusWithoutScrolling\(element: HTMLElement \| null\)/)
  assert.match(modelSource, /focusWithoutScrolling\(searchInputRef\.current \?\? buttonRef\.current\)/)
  assert.match(modelSource, /focusWithoutScrolling\(buttonRef\.current\)/)
  assert.match(modelSource, /document\.addEventListener\('keydown', handleKeyDown, true\)/)
  assert.match(modelSource, /document\.addEventListener\('keydown', onMenuKeyDown, true\)/)
  assert.match(modelSource, /const MODEL_SELECTOR_SHORTCUT = MODEL_SELECTOR_MAC_KEYBOARD \? '⌘P' : 'Ctrl\+P'/)
  assert.match(modelSource, /function ModelSelectorButtonTooltip/)
  assert.match(modelSource, /<ModelSelectorButtonTooltip id=\{tooltipId\}/)
  assert.match(modelSource, /chat-input-runtime-tooltip/)
  assert.doesNotMatch(modelSource, /<Tooltip\s+title="Change agent"\s+shortcut="⌥P"/)
  assert.match(triggerBlock, /rounded-full/)
  assert.match(triggerBlock, /h-8/)
  assert.match(triggerBlock, /leading-\[18px\]/)
  assert.doesNotMatch(triggerBlock, /leading-none/)
  assert.match(triggerBlock, /hover:bg-\[var\(--chat-surface-muted\)\]/)
  assert.match(triggerBlock, /aria-label="Select model"/)
  assert.match(triggerBlock, /aria-keyshortcuts=\{MODEL_SELECTOR_SHORTCUT_ARIA\}/)
  assert.doesNotMatch(modelSource, /selectedMoreModel/)
  assert.doesNotMatch(modelSource, /highlightedIndex === row\.index \|\| selectedModel/)
  assert.doesNotMatch(modelSource, /selectedModel \|\| activeMoreModel/)
  assert.match(modelSource, /text-\[13px\] leading-\[18px\]/)
  assert.doesNotMatch(modelSource, /text-\[15px\] leading-5/)
  assert.match(modelSource, /selected-model-label/)
  assert.match(modelSource, /text-neutral-800/)
  assert.match(modelSource, /text-neutral-500/)
  assert.match(modelSource, /text-neutral-400/)

  assert.match(inputSource, /groupedModelPicker \? \(\s*<T3RuntimePicker/)
  assert.match(inputSource, /const groupedModelPicker = Boolean\(modelFeature\?\.groups\?\.length\)/)
  assert.match(inputSource, /const modelFeatureValue = modelFeature/)
  assert.match(inputSource, /setModelValue\(modelFeatureValue\)/)
  // The model mirror resyncs during render (not in an effect) so outside
  // runtime changes paint in the same commit; keyed on the same pair the
  // old effect used as deps.
  assert.match(inputSource, /prevModelSync\.hasModelFeature !== hasModelFeature \|\| prevModelSync\.modelFeatureValue !== modelFeatureValue/)
  assert.match(inputSource, /const modelSelectionRef = React\.useRef<ChatInputModelSelection \| null>\(null\)/)
  assert.match(inputSource, /modelSelectionRef\.current = nextSelection/)
  assert.match(inputSource, /const modelSelection = explicitSelection \?\? visibleSelection/)
  assert.match(inputSource, /editor\?\.onSendWithContent\?\.\(getCurrentEditorContent\(\)\)/)
  assert.doesNotMatch(inputSource, /onSendWithContent && editorRef\.current/)
  assert.doesNotMatch(inputSource, /onSend\?: \(\) => void/)
  assert.doesNotMatch(inputSource, /onSend\?\.\(/)
  assert.match(inputSource, /groups=\{modelFeature\.groups\}/)
  assert.match(inputSource, /intelligenceFeature && !groupedModelPicker/)
  assert.match(inputSource, /speedFeature && !groupedModelPicker/)
  assert.match(inputSource, /function RuntimeSpeedToggle/)
  assert.match(inputSource, /keybindingsRef\.current\.matches\(event, 'speed-toggle'\)/)
  assert.match(inputSource, /shortcut=\{keybindings\.label\('speed-toggle'\)\}/)
  assert.match(inputSource, /nextSpeedToggleValue\(speedValue, speedFeature\.options\)/)
  assert.match(inputSource, /onToggleSpeed=\{toggleSpeed\}/)
  assert.match(inputSource, /effort=\{intelligenceFeature \? \{ \.\.\.intelligenceFeature, value: intelligenceValue/)
  assert.match(streamingTokensCss, /@keyframes chat-input-speed-toggle-icon/)
  assert.match(streamingTokensCss, /\.chat-input-speed-toggle-icon\[data-animate="true"\]/)
  assert.match(streamingTokensCss, /\.chat-input-speed-toggle-label/)
  assert.match(streamingTokensCss, /\.chat-input-speed-toggle-label\[data-visible="true"\]/)
  assert.match(streamingTokensCss, /animation: chat-input-speed-toggle-icon 160ms cubic-bezier\(0\.2, 0\.8, 0\.2, 1\) both/)
  assert.match(streamingTokensCss, /max-width 180ms cubic-bezier\(0\.2, 0\.8, 0\.2, 1\)/)
  assert.match(streamingTokensCss, /margin-left: 2px/)
  assert.match(streamingTokensCss, /max-width: 32px/)
  assert.match(streamingTokensCss, /opacity: 1/)
  assert.match(streamingTokensCss, /prefers-reduced-motion: reduce[\s\S]*chat-input-speed-toggle-icon\[data-animate="true"\]\s*\{\s*animation: none/)
  assert.match(streamingTokensCss, /prefers-reduced-motion: reduce[\s\S]*chat-input-speed-toggle-label[\s\S]*transition: none/)

  assert.match(chatSurfaceSource, /modelGroupsForRuntimeModel\(runtime\.model, runtime\.provider\)/)
  assert.match(chatSurfaceSource, /modelGroupsWithProviderConnectionStatus\(modelGroups, providerConnectionStatus\)/)
  assert.match(chatSurfaceSource, /groups: gatedModelGroups/)
  assert.match(chatSurfaceSource, /settingsLabel: 'Harnesses'/)
  assert.match(chatSurfaceSource, /provider: nextProvider/)
  assert.match(runtimeSource, /export function modelGroupsForRuntimeModel\([\s\S]*provider\?: BrowserShellRuntimeProvider/)
  assert.match(runtimeSource, /runtimeModelGroupsForModel\(model, provider\)/)
  assert.match(runtimeDataSource, /visibleRuntimeCatalogEntries\(\)/)
  assert.match(runtimeDataSource, /options: modelsForProvider\(catalog\.provider\)/)
  assert.match(runtimeDataSource, /label: catalog\.label/)
  assert.doesNotMatch(runtimeDataSource, /CODEX_BRIDGE_CREDENTIAL_SOURCES\.map/)
  assert.doesNotMatch(runtimeDataSource, /getPiInferenceProviderDefinition\(credentialSource\)/)
  assert.match(runtimeDataSource, /label: 'Internal runtime'/)
  assert.match(runtimeDataSource, /shortLabel: 'Runtime'/)
  assert.match(runtimeDataSource, /createCodexBridgeModelCatalog\(\)/)
  assert.doesNotMatch(runtimeDataSource, /label: provider === 'pi'/)
  assert.doesNotMatch(runtimeDataSource, /label: 'Inference Provider'/)
  assert.doesNotMatch(runtimeDataSource, /label: 'Pi'/)
  assert.match(piModelsSource, /return `Supports \$\{capabilities\.join\(', '\)\}\.`/)
  assert.doesNotMatch(piModelsSource, /Pi-managed/)
})

test('composer renders a context usage indicator with a compaction explanation', async () => {
  const [inputSource, indicatorSource] = await Promise.all([
    readFile(join(import.meta.dirname, '../../../packages/chat-ui/src/composer/ChatInput.tsx'), 'utf8'),
    readFile(join(import.meta.dirname, '../../../packages/chat-ui/src/components/ContextUsageIndicator.tsx'), 'utf8'),
  ])
  assert.match(inputSource, /<ContextUsageIndicatorMini\s*contextState=\{contextUsageFeature\.contextState\}/)
  assert.match(indicatorSource, /<circle/)
  assert.match(indicatorSource, /Context window:/)
  assert.match(indicatorSource, /Radius automatically compacts its context/)
})

test('browser-shell chat composer exposes modes instead of runtime providers', async () => {
  const [runtimeSource, chatSurfaceSource, inputSource, planToggleSource, tooltipSource] = await Promise.all([
    readFile(runtimeProvidersPath, 'utf8'),
    readChatPageSource('use-chat-model-controls.ts', 'use-chat-composer.tsx', 'use-chat-runtime-selection.ts'),
    readFile(
      join(import.meta.dirname, '../../../packages/chat-ui/src/composer/ChatInput.tsx'),
      'utf8',
    ),
    readFile(
      join(import.meta.dirname, '../../../packages/chat-ui/src/composer/PlanModeToggle.tsx'),
      'utf8',
    ),
    readFile(
      join(import.meta.dirname, '../../../packages/ui/src/tooltip.tsx'),
      'utf8',
    ),
  ])

  assert.match(runtimeSource, /import \{ Infinity as InfinityIcon, ListTodo \} from 'lucide-react'/)
  assert.match(runtimeSource, /export function chatModeOptionsForProvider\(provider: BrowserShellRuntimeProvider\)/)
  assert.match(runtimeSource, /id: 'agent' satisfies BrowserShellChatMode/)
  assert.match(runtimeSource, /label: 'Agent'/)
  assert.match(runtimeSource, /icon: createElement\(InfinityIcon, \{ className: 'size-3\.5' \}\)/)
  assert.match(runtimeSource, /id: 'plan' satisfies BrowserShellChatMode/)
  assert.match(runtimeSource, /label: 'Plan'/)
  assert.match(runtimeSource, /icon: createElement\(ListTodo, \{ className: 'size-3\.5' \}\)/)
  assert.match(runtimeSource, /export function isPlanModeProvider\(provider: BrowserShellRuntimeProvider\)/)
  assert.match(runtimeSource, /runtimeCatalogForProvider\(provider\)\?\.chatModes\?\.includes\('plan'\) === true/)
  assert.doesNotMatch(runtimeSource, /provider === 'pi' \|\| provider === CODEX_BRIDGE_PROVIDER_ID/)
  assert.doesNotMatch(runtimeSource, /provider === 'codex' \|\| provider === 'pi'/)
  assert.match(runtimeSource, /disabled: !isPlanModeProvider\(provider\)/)
  assert.match(chatSurfaceSource, /chatModeOptionsForProvider\(runtime\.provider\)/)
  assert.match(chatSurfaceSource, /modelsForRuntimeModel\(runtime\.model\)/)
  assert.match(chatSurfaceSource, /presentation: 'plan-toggle' as const/)
  assert.doesNotMatch(chatSurfaceSource, /options: PROVIDER_OPTIONS/)
  assert.match(inputSource, /providerPresentation === 'plan-toggle'/)
  assert.match(inputSource, /handlePlanModeToggle/)
  assert.match(inputSource, /showPlanPrompt/)
  assert.match(inputSource, /\\bplan\\b/i)
  assert.match(inputSource, /Tip:/)
  assert.match(inputSource, /to use Plan Mode/)
  assert.match(inputSource, /handlePlanPromptToggle/)
  assert.match(inputSource, /event\.key === 'Tab' && event\.shiftKey/)
  assert.match(inputSource, /providerPresentation !== 'plan-toggle' \|\| showPlanToggle/)
  assert.match(planToggleSource, /title="Create a plan"/)
  assert.match(planToggleSource, /shortcut="Shift \+ Tab"/)
  assert.match(planToggleSource, /shortcutDescription="to toggle"/)
  assert.match(planToggleSource, /bg-transparent/)
  assert.match(planToggleSource, /hover:bg-\[var\(--chat-surface-muted\)\]/)
  assert.match(planToggleSource, /<X\b/)
  assert.match(tooltipSource, /shortcutDescription\?: string/)
})

test('newtab composer exposes chat modes and forwards mode on start-chat', async () => {
  const newtabSource = await readFile(
    join(
      import.meta.dirname,
      '../../src/renderer/internal-pages/newtab/NewTab.tsx',
    ),
    'utf8',
  )
  const controlSource = await readFile(
    join(
      import.meta.dirname,
      '../../src/renderer/internal-pages/newtab/helpers/control-options.ts',
    ),
    'utf8',
  )

  assert.doesNotMatch(controlSource, /MODE_OPTIONS/)
  assert.match(controlSource, /export type ModeOption = 'Agent' \| 'Plan'/)
  assert.match(controlSource, /export function chatModeForLabel\(label: ModeOption\): BrowserShellChatMode/)
  assert.match(controlSource, /export function isPlanModeAvailableForRuntimeModel\(runtimeModelId\?: string \| null\): boolean/)
  assert.match(controlSource, /runtimeCatalogForProvider\(provider\)\?\.chatModes\?\.includes\('plan'\) === true/)
  assert.doesNotMatch(controlSource, /provider === 'codex' \|\| provider === 'pi'/)
  assert.match(newtabSource, /togglePlanMode/)
  assert.match(newtabSource, /event\.key === 'Tab' && event\.shiftKey/)
  assert.match(newtabSource, /<PlanModeToggle/)
  assert.doesNotMatch(newtabSource, /activeMenu === 'mode'/)
  assert.doesNotMatch(newtabSource, /renderModeOptionIcon/)
  assert.doesNotMatch(newtabSource, /isOptionDisabled=\{\(option\) => option === 'Plan'/)
  assert.match(newtabSource, /chatMode: chatModeForLabel\(effectiveModeLabel\)/)
})


test('browser-shell keeps Pi catalog internal while Claude Code remains visible', async () => {
  const source = await readFile(runtimeProviderDataPath, 'utf8')

  assert.match(source, /defaultModel: PI_CODEX_DEFAULT_RUNTIME_MODEL_ID/)
  assert.match(source, /models: getPiRuntimeModelsForProvider\(PI_DEFAULT_INFERENCE_PROVIDER_ID\)\.map/)
  assert.match(source, /catalog\.provider !== PI_RUNTIME_PROVIDER_ID/)
  assert.match(source, /\[CLAUDE_CODE_PROVIDER_ID\]: applyAgentHarnessModelPresentationPolicy\(createClaudeCodeModelCatalog\(\)\)/)
  assert.match(source, /\[CODEX_BRIDGE_PROVIDER_ID\]: applyAgentHarnessModelPresentationPolicy\(createCodexBridgeModelCatalog\(\)\)/)
  assert.match(source, /modelsForPiInferenceProvider/)
  assert.match(source, /modelsForRuntimeModel/)
})

test('browser-shell chat host no longer reads a default inference provider preference', async () => {
  const [runtimeServiceSource, settingsStoreSource] = await Promise.all([
    readFile(
      join(
        import.meta.dirname,
        '../../src/renderer/features/chat/host/renderer-chat-runtime-service.ts',
      ),
      'utf8',
    ),
    readFile(
      join(
        import.meta.dirname,
        '../../src/renderer/features/settings/state/settings-preferences-store.ts',
      ),
      'utf8',
    ),
  ])

  assert.doesNotMatch(runtimeServiceSource, /defaultInferenceProvider/)
  // Unpicked conversations (the side chat) resolve against the declared
  // settings defaults, not the hardcoded bundled default.
  assert.match(
    runtimeServiceSource,
    /const settings = this\.settings\.getSnapshot\(\)\s+const resolved = resolveRuntimeSelectionForConversation\([\s\S]*?settings\.declaredChatDefaults,[\s\S]*?agentAuthStatuses: this\.auth\.getSnapshot\(\)\.statuses/,
  )
  assert.match(runtimeServiceSource, /settingsPreferencesStore/)
  assert.match(runtimeServiceSource, /rendererAgentAuthStatusStore/)
  // New-chat identity comes from ~/.radius/settings.toml, not host-remembered state.
  assert.doesNotMatch(runtimeServiceSource, /lastUsedRuntimeSelection/)
  assert.doesNotMatch(runtimeServiceSource, /getSettingsPreferences\(\)/)
  assert.doesNotMatch(runtimeServiceSource, /onSettingsPreferencesUpdated/)
  assert.match(settingsStoreSource, /createExternalStore<SettingsPreferencesSnapshot>/)
  assert.match(settingsStoreSource, /getSettingsPreferences\(\)/)
  assert.match(settingsStoreSource, /onSettingsPreferencesUpdated/)
  assert.doesNotMatch(settingsStoreSource, /defaultInferenceProvider/)
  assert.doesNotMatch(settingsStoreSource, /defaultChatAgent/)
  assert.match(settingsStoreSource, /applyRuntimeProviderModelsFromSettingsPreferences\(preferences\)/)
  assert.match(settingsStoreSource, /agentHarnessRuntimeCatalogs/)
  assert.match(settingsStoreSource, /agentHarnessModelCatalogs/)
})

test('fresh chat starts with the tab runtime and keeps model picks made before first send', async () => {
  const [bridgeSource, internalChatSource] = await Promise.all([
    readFile(
      join(
        import.meta.dirname,
        '../../src/renderer/features/tabs/hooks/chat-command-bridge.ts',
      ),
      'utf8',
    ),
    readChatPageSource('use-chat-model-controls.ts', 'use-chat-composer.tsx', 'use-chat-runtime-selection.ts'),
  ])

  assert.match(bridgeSource, /function buildStartComposerContext\([\s\S]*rendererChatRuntimeService\.getRuntimeSelectionForTab\(activeTab\.tabId\)/)
  assert.match(bridgeSource, /rendererChatRuntimeService\.setStartRuntimeSelection\(tab\.tabId, command\.runtime\)/)
  assert.doesNotMatch(bridgeSource, /lastUsedRuntimeSelection/)
  assert.doesNotMatch(bridgeSource, /defaultInferenceProvider/)
  assert.match(internalChatSource, /newtabGlobalSnapshot\.defaultRuntimeSelection/)
  // The start composer must hold picks made before a chat id exists —
  // otherwise a model pick is dropped and the send ships the default.
  assert.match(internalChatSource, /startRuntimeOverride/)
  assert.match(internalChatSource, /applyOptimisticRuntimePatch/)
  assert.doesNotMatch(internalChatSource, /defaultInferenceProvider/)
})

test('composer content carries the visible model selection on send', async () => {
  const [inputSource, composerTypesSource] = await Promise.all([
    readFile(
      join(import.meta.dirname, '../../../packages/chat-ui/src/composer/ChatInput.tsx'),
      'utf8',
    ),
    readFile(
      join(import.meta.dirname, '../../../packages/chat-ui/src/composer/composerTypes.ts'),
      'utf8',
    ),
  ])

  assert.match(composerTypesSource, /export type ChatInputEditorContent = \{[\s\S]*modelSelection\?: ChatInputModelSelection/)
  assert.match(composerTypesSource, /onSendWithContent\?: \(content: ChatInputEditorContent\) => void/)
  assert.match(inputSource, /const modelSelectionRef = React\.useRef<ChatInputModelSelection \| null>\(null\)/)
  assert.match(inputSource, /modelSelectionRef\.current = nextSelection/)
  assert.match(inputSource, /\.\.\.\(modelSelection \? \{ modelSelection \} : \{\}\)/)
  assert.match(inputSource, /editor\?\.onSendWithContent\?\.\(getCurrentEditorContent\(\)\)/)
  assert.doesNotMatch(inputSource, /onSendWithContent && editorRef\.current/)
  assert.doesNotMatch(inputSource, /onSend\?: \(\) => void/)
  assert.doesNotMatch(inputSource, /onSend\?\.\(/)
})

test('extension newtab derives its model menu from the runtime catalog and last-used seed', async () => {
  const [source, snapshotBridgeSource] = await Promise.all([
    readFile(
      join(
        import.meta.dirname,
        '../../src/renderer/internal-pages/newtab/NewTab.tsx',
      ),
      'utf8',
    ),
    readFile(
      join(
        import.meta.dirname,
        '../../src/renderer/features/tabs/runtime/renderer-newtab-snapshot-service.ts',
      ),
      'utf8',
    ),
  ])

  assert.match(snapshotBridgeSource, /buildNewtabGlobalSnapshot/)
  assert.match(snapshotBridgeSource, /resolveInitialRuntimeSelection\([\s\S]*settings\.declaredChatDefaults/)
  assert.match(snapshotBridgeSource, /agentHarnessRuntimeCatalogs: settings\.agentHarnessRuntimeCatalogs/)
  assert.doesNotMatch(snapshotBridgeSource, /defaultInferenceProvider/)
  assert.doesNotMatch(snapshotBridgeSource, /defaultChatAgent/)
  assert.match(source, /const defaultRuntimeSelection = global\.defaultRuntimeSelection/)
  assert.match(source, /readNewtabModelCatalog\([\s\S]*global\.piRuntimeModelOverrides,[\s\S]*global\.agentHarnessRuntimeCatalogs,[\s\S]*global\.agentHarnessModelCatalogs/)
  assert.match(source, /defaultNewtabModelOption\(provider\)/)
  assert.match(source, /newtabModelOptions\(provider\)/)
  assert.match(source, /primaryNewtabModelOptions\(provider\)/)
  assert.match(source, /otherNewtabModelOptions\(provider\)/)
  assert.match(source, /fastNewtabModelOptions\(provider\)/)
  assert.match(source, /selectedRuntimeModelId/)
  assert.match(source, /newtabRuntimeModelId\(newtabProvider, selectedRuntimeModelId, defaultRuntimeSelection\.model\)/)
  assert.match(source, /newtabModelOptionForRuntimeModelId\(newtabProvider, runtimeModelId\)/)
  // Hazard guard: the model-id memo must re-run when the catalog identities
  // change, or a settings-driven catalog update reads stale membership.
  assert.match(
    source,
    /newtabRuntimeModelId\(newtabProvider, selectedRuntimeModelId, defaultRuntimeSelection\.model\)[\s\S]{0,400}global\.agentHarnessModelCatalogs,[\s\S]{0,80}global\.piRuntimeModelOverrides,/,
  )
  assert.match(source, /primaryModelOptions=\{primaryModelOptions\}/)
  assert.match(
    await readFile(
      join(
        import.meta.dirname,
        '../../src/renderer/internal-pages/newtab/helpers/control-options.ts',
      ),
      'utf8',
    ),
    /modelsForProvider\(provider\)/,
  )
  assert.doesNotMatch(source, /modelOptions\.includes\(modelLabel\)/)
  assert.doesNotMatch(source, /modelIdForLabel/)
  assert.doesNotMatch(source, /modelsForProvider\('pi'\)/)
})
