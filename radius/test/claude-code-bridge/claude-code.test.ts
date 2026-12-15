import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  CLAUDE_CODE_API_KEY_CREDENTIAL_SOURCE,
  CLAUDE_CODE_CONFIGURED_RUNTIME_MODEL_ID,
  CLAUDE_CODE_DEFAULT_RUNTIME_MODEL_ID,
  CLAUDE_CODE_NATIVE_CONFIG_CREDENTIAL_SOURCE,
  CLAUDE_CODE_PROVIDER_ID,
  clampClaudeCodeIntelligenceLevelForRuntimeModel,
  clampClaudeCodeSpeedForRuntimeModel,
  claudeCodeCanonicalModelIdFromRuntimeModel,
  claudeCodeEffortFromIntelligenceLevel,
  claudeCodeFallbackModelFromRuntimeModel,
  claudeCodeRuntimeModelId,
  claudeCodeSdkModelFromRuntimeModel,
  claudeCodeUsesNativeConfigurationDefaults,
  isClaudeCodeRuntimeModel,
  speedOptionsForClaudeCodeRuntimeModel,
  supportedIntelligenceLevelsForClaudeCodeRuntimeModel,
} from '../../src/shared/claude-code/claude-code-runtime.ts'
import { createClaudeCodeModelCatalog } from '../../src/shared/claude-code/claude-code-model-catalog.ts'
import { fetchClaudeCodeModelCatalog } from '../../src/main/lib/claude-code/model-catalog.ts'
import {
  createClaudeCodeRuntimeConfiguration,
  createClaudeCodeRuntimeExtension,
} from '../../src/main/extensions/agent-harnesses/claude-code/index.ts'
import type { BrowserShellChatStartRequest } from '../../src/shared/chat/contracts.ts'
import {
  buildClaudeCodeEnv,
  getUserClaudeCodeConfigStatus,
  scopeClaudeCodeEnvToHome,
  validateUserClaudeCodeApiKey,
} from '../../src/main/lib/claude-code/user-config.ts'
import {
  claudeMcpCallToolResultFromToolResult,
  zodRawShapeFromJsonSchema,
} from '../../src/main/lib/claude-code/dynamic-tools.ts'
import { parseAgentHarnessSettingsConfig } from '../../src/shared/agent-runtime/harness-settings-catalog.ts'
import { agentHarnessSettingsConfigToml } from '../../src/main/extensions/agent-harnesses/claude-code/config.generated.ts'

const CLAUDE_HARNESS_INDEX_PATH = join(
  process.cwd(),
  'src/main/extensions/agent-harnesses/claude-code/index.ts',
)

test('Claude browser MCP results preserve compact presentation metadata beside large content', () => {
  const result = claudeMcpCallToolResultFromToolResult({
    content: [{ type: 'text', text: 'x'.repeat(100_000) }],
    details: {
      claimed: {
        tabId: '6',
        browserTabId: '8',
        targetId: 'wc:8',
        url: 'https://www.reddit.com/',
        favicon: 'https://www.redditstatic.com/shreddit/assets/favicon/192x192.png',
        current: false,
      },
      observation: {
        tab: {
          tabId: '6',
          browserTabId: '8',
          url: 'https://www.reddit.com/',
          favicon: 'https://www.redditstatic.com/shreddit/assets/favicon/192x192.png',
        },
        dom: { nodes: Array.from({ length: 2_000 }, (_, index) => ({ index })) },
      },
    },
  })

  assert.equal(result.content[0]?.type, 'text')
  assert.equal(result.content[0]?.text?.length, 100_000)
  // structuredContent must stay absent: Claude Code renders it to the model in
  // place of the text content, hiding cell return values and observations.
  assert.equal(result.structuredContent, undefined)
})

test('runtime model id normalizes to the claude-code namespace', () => {
  assert.equal(claudeCodeRuntimeModelId('opus-5'), 'claude-code/opus-5')
  assert.equal(claudeCodeRuntimeModelId('opus-4-8'), 'claude-code/opus-4-8')
  assert.equal(claudeCodeRuntimeModelId('claude-code/sonnet-5'), 'claude-code/sonnet-5')
  assert.equal(claudeCodeRuntimeModelId(null), CLAUDE_CODE_DEFAULT_RUNTIME_MODEL_ID)
  assert.equal(isClaudeCodeRuntimeModel('claude-code/haiku-4-5'), true)
  assert.equal(isClaudeCodeRuntimeModel('codex-bridge/gpt-5.5'), false)
})

test('runtime model maps to native SDK model id', () => {
  assert.equal(claudeCodeSdkModelFromRuntimeModel('claude-code/opus-5'), 'claude-opus-5')
  assert.equal(claudeCodeSdkModelFromRuntimeModel('claude-code/opus-4-8'), 'claude-opus-4-8')
  assert.equal(claudeCodeSdkModelFromRuntimeModel('claude-code/fable-5-1'), 'claude-fable-5-1')
  assert.equal(claudeCodeSdkModelFromRuntimeModel('claude-code/fable-5'), 'claude-fable-5')
  assert.equal(claudeCodeSdkModelFromRuntimeModel('claude-code/sonnet-5'), 'claude-sonnet-5')
  assert.equal(claudeCodeSdkModelFromRuntimeModel('claude-code/haiku-4-5'), 'claude-haiku-4-5')
  assert.equal(claudeCodeSdkModelFromRuntimeModel(CLAUDE_CODE_CONFIGURED_RUNTIME_MODEL_ID), undefined)
  assert.equal(claudeCodeUsesNativeConfigurationDefaults(CLAUDE_CODE_CONFIGURED_RUNTIME_MODEL_ID), true)
  assert.equal(claudeCodeSdkModelFromRuntimeModel('claude-code/bedrock-custom-model'), 'bedrock-custom-model')
  // Default follows Claude Code's current Opus model.
  assert.equal(claudeCodeSdkModelFromRuntimeModel(null), 'claude-opus-5-5')
})

test('fast mode is offered for supported Opus models and speed clamps elsewhere', () => {
  assert.equal(clampClaudeCodeSpeedForRuntimeModel('claude-code/opus-5', 'fast'), 'fast')
  assert.equal(clampClaudeCodeSpeedForRuntimeModel('claude-code/opus-4-8', 'fast'), 'fast')
  assert.equal(clampClaudeCodeSpeedForRuntimeModel('claude-code/fable-5-1', 'fast'), 'standard')
  assert.equal(clampClaudeCodeSpeedForRuntimeModel('claude-code/fable-5', 'fast'), 'standard')
  assert.equal(clampClaudeCodeSpeedForRuntimeModel('claude-code/sonnet-5', 'fast'), 'standard')
  assert.equal(clampClaudeCodeSpeedForRuntimeModel('claude-code/haiku-4-5', 'fast'), 'standard')
  const speedIds = (model: string) => speedOptionsForClaudeCodeRuntimeModel(model).map((option) => option.id)
  assert.ok(speedIds('claude-code/opus-5').includes('fast'))
  assert.ok(speedIds('claude-code/opus-4-8').includes('fast'))
  assert.deepEqual(speedIds('claude-code/fable-5-1'), ['standard'])
  assert.deepEqual(speedIds('claude-code/fable-5'), ['standard'])
  assert.deepEqual(speedIds('claude-code/sonnet-5'), ['standard'])
})

test('Fable models drop thinking-off and Fable 5.1 supports max effort', () => {
  assert.deepEqual(
    [...supportedIntelligenceLevelsForClaudeCodeRuntimeModel('claude-code/fable-5-1')],
    ['low', 'medium', 'high', 'xhigh', 'max'],
  )
  assert.deepEqual(
    [...supportedIntelligenceLevelsForClaudeCodeRuntimeModel('claude-code/fable-5')],
    ['low', 'medium', 'high', 'xhigh'],
  )
  assert.ok(supportedIntelligenceLevelsForClaudeCodeRuntimeModel('claude-code/opus-4-8').includes('off'))
  assert.equal(clampClaudeCodeIntelligenceLevelForRuntimeModel('claude-code/fable-5-1', 'off'), 'high')
  assert.equal(clampClaudeCodeIntelligenceLevelForRuntimeModel('claude-code/fable-5-1', 'max'), 'max')
  assert.equal(clampClaudeCodeIntelligenceLevelForRuntimeModel('claude-code/fable-5', 'off'), 'high')
  assert.equal(clampClaudeCodeIntelligenceLevelForRuntimeModel('claude-code/opus-4-8', 'off'), 'off')
})

test('opus-5 alone exposes max effort and preserves the existing Claude ladders', () => {
  assert.deepEqual(
    [...supportedIntelligenceLevelsForClaudeCodeRuntimeModel('claude-code/opus-5')],
    ['off', 'low', 'medium', 'high', 'xhigh', 'max'],
  )
  assert.equal(
    supportedIntelligenceLevelsForClaudeCodeRuntimeModel('claude-code/opus-4-8').includes('max'),
    false,
  )
  assert.equal(
    supportedIntelligenceLevelsForClaudeCodeRuntimeModel('claude-code/sonnet-5').includes('max'),
    false,
  )
  assert.equal(clampClaudeCodeIntelligenceLevelForRuntimeModel('claude-code/opus-5', 'max'), 'max')
  assert.equal(clampClaudeCodeIntelligenceLevelForRuntimeModel('claude-code/opus-4-8', 'max'), 'high')
})

function startRequestForRuntime(runtime: {
  model?: string
  intelligenceLevel?: string
  speed?: string
  permissionMode?: string
}): BrowserShellChatStartRequest {
  return {
    context: {
      identity: {},
      runtime,
    },
  } as unknown as BrowserShellChatStartRequest
}

test('runtime configuration maps model constraints to SDK options', () => {
  // Fable 5.1 + stored 'off' clamps to effort high and never disables thinking (API 400).
  const fable = createClaudeCodeRuntimeConfiguration({
    request: startRequestForRuntime({ model: 'claude-code/fable-5-1', intelligenceLevel: 'off', speed: 'fast' }),
    cwd: '/tmp',
  }).options
  assert.equal(fable.effort, 'high')
  assert.equal('thinking' in fable, false)
  assert.equal(fable.fallbackModel, 'claude-opus-5')
  assert.deepEqual(fable.settings, { fastMode: false })
  assert.equal(typeof fable.systemPrompt, 'object')
  assert.equal((fable.systemPrompt as { snapshot?: boolean }).snapshot, true)
  // Other Macs sit beside the browser guidance in the system prompt, by the tool's real name.
  const appended = String((fable.systemPrompt as { append?: string }).append)
  assert.match(appended, /mcp__radius_workspace__switch_workspace tool/)
  assert.match(appended, /call that tool first, before any other tool/)
  assert.match(appended, /Do not do the work on the other Mac yourself with ssh/)
  assert.equal(fable.perTaskStopAffordance, true)

  const fableMax = createClaudeCodeRuntimeConfiguration({
    request: startRequestForRuntime({ model: 'claude-code/fable-5-1', intelligenceLevel: 'max' }),
    cwd: '/tmp',
  }).options
  assert.equal(fableMax.effort, 'max')

  // Opus 4.8 honors fast mode and keeps thinking-off behavior.
  const opusFast = createClaudeCodeRuntimeConfiguration({
    request: startRequestForRuntime({ model: 'claude-code/opus-4-8', intelligenceLevel: 'high', speed: 'fast' }),
    cwd: '/tmp',
  }).options
  assert.deepEqual(opusFast.settings, { fastMode: true })
  assert.equal(opusFast.fallbackModel, undefined)

  const opusOff = createClaudeCodeRuntimeConfiguration({
    request: startRequestForRuntime({ model: 'claude-code/opus-4-8', intelligenceLevel: 'off', speed: 'standard' }),
    cwd: '/tmp',
  }).options
  assert.deepEqual(opusOff.thinking, { type: 'disabled' })
  assert.equal(opusOff.effort, undefined)
  assert.deepEqual(opusOff.settings, { fastMode: false })

  const opus5Max = createClaudeCodeRuntimeConfiguration({
    request: startRequestForRuntime({ model: 'claude-code/opus-5', intelligenceLevel: 'max', speed: 'fast' }),
    cwd: '/tmp',
  }).options
  assert.equal(opus5Max.effort, 'max')
  assert.equal('thinking' in opus5Max, false)
  assert.deepEqual(opus5Max.settings, { fastMode: true })

  const configured = createClaudeCodeRuntimeConfiguration({
    request: startRequestForRuntime({
      model: CLAUDE_CODE_CONFIGURED_RUNTIME_MODEL_ID,
      intelligenceLevel: 'max',
      speed: 'fast',
    }),
    cwd: '/tmp',
  }).options
  assert.equal('effort' in configured, false)
  assert.equal('thinking' in configured, false)
  assert.equal('settings' in configured, false)
  assert.equal('fallbackModel' in configured, false)

  const discovered = createClaudeCodeRuntimeConfiguration({
    request: startRequestForRuntime({
      model: 'claude-code/bedrock-custom-model',
      intelligenceLevel: 'max',
      speed: 'fast',
    }),
    cwd: '/tmp',
  }).options
  assert.equal(discovered.effort, 'max')
  assert.deepEqual(discovered.settings, { fastMode: true })
})

test('runtime configuration grants extra workspace roots as additional directories', () => {
  const options = createClaudeCodeRuntimeConfiguration({
    request: startRequestForRuntime({ model: 'claude-code/opus-4-8', intelligenceLevel: 'high', speed: 'standard' }),
    cwd: '/tmp/project',
    extraWorkspaceRoots: ['/tmp/project', '/tmp/radius-chat-attachment-root'],
  }).options
  assert.deepEqual(options.additionalDirectories, ['/tmp/project', '/tmp/radius-chat-attachment-root'])
})

test('runtime configuration loads Radius product skills through native Claude plugins', () => {
  const options = createClaudeCodeRuntimeConfiguration({
    request: startRequestForRuntime({ model: 'claude-code/opus-4-8', intelligenceLevel: 'high', speed: 'standard' }),
    cwd: '/tmp/project',
    skillPluginPaths: [
      '/opt/radius/skills/radius-introduction',
      '/opt/radius/skills/radius-cli',
      '/opt/radius/skills/radius-introduction',
    ],
  }).options

  assert.deepEqual(options.plugins, [
    {
      type: 'local',
      path: '/opt/radius/skills/radius-introduction',
      skipMcpDiscovery: true,
    },
    {
      type: 'local',
      path: '/opt/radius/skills/radius-cli',
      skipMcpDiscovery: true,
    },
  ])
  assert.equal(options.skills, 'all')
})

test('runtime configuration explicitly enables the SDK bypass capability only when requested', () => {
  const bypass = createClaudeCodeRuntimeConfiguration({
    request: startRequestForRuntime({
      model: 'claude-code/opus-5',
      intelligenceLevel: 'high',
      speed: 'standard',
      permissionMode: 'bypass',
    }),
    cwd: '/tmp/project',
  }).options
  const ask = createClaudeCodeRuntimeConfiguration({
    request: startRequestForRuntime({
      model: 'claude-code/opus-5',
      intelligenceLevel: 'high',
      speed: 'standard',
      permissionMode: 'ask',
    }),
    cwd: '/tmp/project',
  }).options

  assert.equal(bypass.allowDangerouslySkipPermissions, true)
  assert.equal(ask.allowDangerouslySkipPermissions, undefined)
})

test('fallback model is wired for Fable models only', () => {
  assert.equal(claudeCodeFallbackModelFromRuntimeModel('claude-code/fable-5-1'), 'claude-opus-5')
  assert.equal(claudeCodeFallbackModelFromRuntimeModel('claude-code/fable-5'), 'claude-opus-5')
  assert.equal(claudeCodeFallbackModelFromRuntimeModel('claude-code/opus-5'), undefined)
  assert.equal(claudeCodeFallbackModelFromRuntimeModel('claude-code/opus-4-8'), undefined)
  assert.equal(claudeCodeFallbackModelFromRuntimeModel('claude-code/sonnet-5'), undefined)
})

test('intelligence level maps to SDK effort, off disables thinking', () => {
  assert.equal(claudeCodeEffortFromIntelligenceLevel('off'), null)
  assert.equal(claudeCodeEffortFromIntelligenceLevel('low'), 'low')
  assert.equal(claudeCodeEffortFromIntelligenceLevel('high'), 'high')
  assert.equal(claudeCodeEffortFromIntelligenceLevel('xhigh'), 'xhigh')
  assert.equal(claudeCodeEffortFromIntelligenceLevel('max'), 'max')
  assert.equal(claudeCodeEffortFromIntelligenceLevel('ultra'), 'max')
})

test('model catalog exposes concrete fallback models for the CLI lane', () => {
  const catalog = createClaudeCodeModelCatalog()
  assert.equal(catalog.provider, CLAUDE_CODE_PROVIDER_ID)
  assert.equal(catalog.credentialSource, CLAUDE_CODE_NATIVE_CONFIG_CREDENTIAL_SOURCE)
  assert.ok(catalog.models.every((model) => model.credentialSource === CLAUDE_CODE_NATIVE_CONFIG_CREDENTIAL_SOURCE))
  assert.equal(catalog.defaultModel, CLAUDE_CODE_DEFAULT_RUNTIME_MODEL_ID)
  assert.deepEqual(catalog.models.map((model) => model.label), [
    'Opus 5.5',
    'Opus 5',
    'Opus 4.8',
    'Fable 5.2',
    'Fable 5.1',
    'Fable 5',
    'Sonnet 5.5',
    'Sonnet 5',
    'Haiku 5.5',
    'Haiku 4.5',
  ])
  assert.equal(catalog.models.some((model) => model.label === 'Use Claude CLI model'), false)
})

test('API-key fallback catalog retains runtime metadata without claiming provider availability', () => {
  const catalog = createClaudeCodeModelCatalog({
    agentHarnessActiveSetupLanes: { 'claude-code': 'claude-api-key' },
  })
  assert.equal(catalog.provider, CLAUDE_CODE_PROVIDER_ID)
  assert.equal(catalog.credentialSource, CLAUDE_CODE_API_KEY_CREDENTIAL_SOURCE)
  assert.ok(catalog.models.every((model) => model.credentialSource === CLAUDE_CODE_API_KEY_CREDENTIAL_SOURCE))
  assert.equal(catalog.defaultModel, CLAUDE_CODE_DEFAULT_RUNTIME_MODEL_ID)
  assert.equal(catalog.models.every((model) => model.available === false), true)
  const labels = catalog.models.map((model) => model.label)
  assert.deepEqual(labels, ['Opus 5.5', 'Opus 5', 'Opus 4.8', 'Fable 5.2', 'Fable 5.1', 'Fable 5', 'Sonnet 5.5', 'Sonnet 5', 'Haiku 5.5', 'Haiku 4.5'])
  assert.equal(catalog.models.every((model) => model.thinking === true), true)
  const byLabel = new Map(catalog.models.map((model) => [model.label, model]))
  assert.equal(byLabel.get('Opus 5.5')?.rank, 'Default')
  assert.equal(byLabel.get('Opus 5')?.supportsPrioritySpeed, true)
  assert.deepEqual(byLabel.get('Opus 5')?.supportedThinkingLevels, ['off', 'low', 'medium', 'high', 'xhigh', 'max'])
  assert.equal(byLabel.get('Opus 4.8')?.rank, undefined)
  assert.equal(byLabel.get('Opus 4.8')?.supportsPrioritySpeed, true)
  assert.equal(byLabel.get('Fable 5.1')?.supportsPrioritySpeed, false)
  assert.deepEqual(byLabel.get('Fable 5.1')?.supportedThinkingLevels, ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.equal(byLabel.get('Fable 5')?.supportsPrioritySpeed, false)
  assert.deepEqual(byLabel.get('Fable 5')?.supportedThinkingLevels, ['low', 'medium', 'high', 'xhigh'])
  assert.ok(byLabel.get('Opus 4.8')?.supportedThinkingLevels?.includes('off'))
  assert.deepEqual(
    ['Fable 5.1', 'Fable 5', 'Opus 5', 'Sonnet 5'].map((label) => byLabel.get(label)?.canonicalModelId),
    ['claude-fable-5-1', 'claude-fable-5', 'claude-opus-5', 'claude-sonnet-5'],
  )
})

test('Claude model identity stays stable across CLI and API-key aliases', () => {
  assert.equal(
    claudeCodeCanonicalModelIdFromRuntimeModel('claude-code/opus-5'),
    'claude-opus-5',
  )
  assert.equal(
    claudeCodeCanonicalModelIdFromRuntimeModel('claude-code/opus'),
    'claude-opus-5-5',
  )
  assert.equal(
    claudeCodeCanonicalModelIdFromRuntimeModel('claude-code/opus[1m]'),
    'claude-opus-5-5',
  )
  assert.equal(
    claudeCodeCanonicalModelIdFromRuntimeModel('claude-code/claude-haiku-4-5-20251001'),
    'claude-haiku-4-5',
  )
})

test('live Claude model discovery uses the active CLI configuration and concrete model names', async () => {
  let closed = false
  let clientEnv: NodeJS.ProcessEnv | undefined
  let clientExecutablePath: string | undefined
  const catalog = await fetchClaudeCodeModelCatalog({
    setupLaneId: 'claude-cli',
  }, {
    env: {
      CLAUDE_CONFIG_DIR: '/tmp/native-claude-home',
      CLAUDE_CODE_USE_BEDROCK: '1',
      AWS_PROFILE: 'native-profile',
    },
    ensureExecutable: async () => '/tmp/pinned-claude-2.1.286',
    createClient: (options) => {
      clientEnv = options.env
      clientExecutablePath = options.executablePath
      return {
        supportedModels: async () => [
          {
            value: 'default',
            resolvedModel: 'claude-opus-5[1m]',
            displayName: 'Default (recommended)',
            description: 'Configured default',
            supportsEffort: true,
            supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
            supportsAdaptiveThinking: true,
            supportsFastMode: true,
          },
          {
            value: 'opus[1m]',
            resolvedModel: 'claude-opus-5[1m]',
            displayName: 'Opus (1M context)',
            description: 'Configured Opus model',
            supportsEffort: true,
            supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
            supportsAdaptiveThinking: true,
            supportsFastMode: true,
          },
          {
            value: 'fable',
            resolvedModel: 'claude-fable-5-1',
            displayName: 'Fable',
            description: 'Configured Fable model',
            supportsEffort: true,
            supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
            supportsAdaptiveThinking: true,
          },
          {
            value: 'claude-fable-5[1m]',
            resolvedModel: 'claude-fable-5',
            displayName: 'Fable 5',
            description: 'Previous Fable model',
            supportsEffort: true,
            supportedEffortLevels: ['low', 'medium', 'high', 'xhigh'],
            supportsAdaptiveThinking: true,
          },
          {
            value: 'sonnet',
            resolvedModel: 'claude-sonnet-5',
            displayName: 'Sonnet',
            description: 'Configured Sonnet model',
            supportsEffort: true,
            supportedEffortLevels: ['low', 'medium', 'high'],
            supportsAdaptiveThinking: true,
          },
          {
            value: 'haiku',
            resolvedModel: 'claude-haiku-4-5-20251001',
            displayName: 'Haiku',
            description: 'Configured Haiku model',
            supportsEffort: true,
            supportedEffortLevels: ['low', 'medium', 'high'],
            supportsAdaptiveThinking: true,
          },
        ],
        close: () => {
          closed = true
        },
      }
    },
  })

  assert.equal(closed, true)
  assert.equal(clientEnv?.CLAUDE_CONFIG_DIR, '/tmp/native-claude-home')
  assert.equal(clientEnv?.CLAUDE_CODE_USE_BEDROCK, '1')
  assert.equal(clientEnv?.AWS_PROFILE, 'native-profile')
  assert.equal(clientExecutablePath, '/tmp/pinned-claude-2.1.286')
  assert.equal(catalog.credentialSource, CLAUDE_CODE_NATIVE_CONFIG_CREDENTIAL_SOURCE)
  assert.equal(catalog.schemaVersion, 3)
  assert.match(catalog.cacheFingerprint ?? '', /^[a-f0-9]{24}$/)
  assert.equal(catalog.defaultModel, 'claude-code/opus[1m]')
  assert.equal(catalog.providerDefaultModel, 'claude-code/opus[1m]')
  assert.equal(catalog.nativeConfigDefaultModel, 'claude-code/opus[1m]')
  assert.deepEqual(catalog.models.map((model) => model.label), [
    'Opus 5 (1M context)',
    'Fable 5.1',
    'Fable 5',
    'Sonnet 5',
    'Haiku 4.5',
  ])
  assert.equal(catalog.models[0]?.rank, 'Default')
  assert.equal(catalog.models[0]?.supportsPrioritySpeed, true)
  assert.deepEqual(catalog.models[0]?.supportedThinkingLevels, ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.equal(catalog.models.some((model) => model.label === 'Use Claude CLI model'), false)
  assert.deepEqual(catalog.models.map((model) => model.canonicalModelId), [
    'claude-opus-5',
    'claude-fable-5-1',
    'claude-fable-5',
    'claude-sonnet-5',
    'claude-haiku-4-5',
  ])
  assert.equal(catalog.models[0]?.runtimeModelId, 'opus[1m]')
  assert.equal(catalog.models[0]?.resolvedModelId, 'claude-opus-5[1m]')
})

test('API-key discovery intersects Anthropic account models with pinned runtime capabilities', async () => {
  let clientOptions: { apiKey: string; baseURL?: string } | undefined
  const catalog = await fetchClaudeCodeModelCatalog({
    setupLaneId: 'claude-api-key',
    secretValues: { apiKey: 'sk-ant-test-key' },
  }, {
    env: {
      BROWSER_SHELL_RADIUS_CLAUDE_HOME: '/tmp/radius-claude-model-catalog',
    },
    ensureExecutable: async () => {
      throw new Error('API-key discovery must not launch Claude Code')
    },
    createClient: () => {
      throw new Error('API-key discovery must not create a Claude Code client')
    },
    createAnthropicClient: (options) => {
      clientOptions = options
      return {
        models: {
          list: async function* () {
            yield { id: 'claude-fable-5-2', display_name: 'Claude Fable 5.2' }
            yield { id: 'claude-haiku-5-5', display_name: 'Claude Haiku 5.5' }
            yield { id: 'claude-fable-5-1', display_name: 'Claude Fable 5.1' }
            yield { id: 'claude-opus-5-20260815', display_name: 'Claude Opus 5' }
            yield { id: 'claude-haiku-4-5-20251001', display_name: 'Claude Haiku 4.5' }
            yield { id: 'claude-unknown-6', display_name: 'Claude Unknown 6' }
          },
        },
      }
    },
  })

  assert.deepEqual(clientOptions, { apiKey: 'sk-ant-test-key' })
  assert.equal(catalog.credentialSource, CLAUDE_CODE_API_KEY_CREDENTIAL_SOURCE)
  assert.equal(catalog.defaultModel, 'claude-code/opus-5')
  assert.equal(catalog.models.filter((model) => model.providerDefault).length, 1)
  assert.deepEqual(catalog.models.map((model) => model.label), [
    'Opus 5',
    'Fable 5.2',
    'Fable 5.1',
    'Haiku 5.5',
    'Haiku 4.5',
  ])
  const fable = catalog.models.find((model) => model.canonicalModelId === 'claude-fable-5-1')
  assert.equal(fable?.id, 'claude-code/fable-5-1')
  assert.equal(fable?.runtimeModelId, 'claude-fable-5-1')
  assert.equal(fable?.providerModelId, 'claude-fable-5-1')
  assert.equal(catalog.models.find((model) => model.label === 'Opus 5')?.alias, true)
  assert.equal(catalog.models.some((model) => model.providerModelId === 'claude-unknown-6'), false)
})

test('API-key discovery excludes Fable 5.1 when the Anthropic account does not expose it', async () => {
  const catalog = await fetchClaudeCodeModelCatalog({
    setupLaneId: 'claude-api-key',
    secretValues: { apiKey: 'sk-ant-test-key' },
  }, {
    env: { BROWSER_SHELL_RADIUS_CLAUDE_HOME: '/tmp/radius-claude-model-catalog-no-fable' },
    createAnthropicClient: () => ({
      models: {
        list: async function* () {
          yield { id: 'claude-opus-5', display_name: 'Claude Opus 5' }
          yield { id: 'claude-sonnet-5', display_name: 'Claude Sonnet 5' }
        },
      },
    }),
  })

  assert.deepEqual(catalog.models.map((model) => model.label), ['Opus 5', 'Sonnet 5'])
  assert.equal(catalog.models.some((model) => model.canonicalModelId === 'claude-fable-5-1'), false)
})

test('API-key model catalog fingerprints differ across credentials without exposing the key', async () => {
  const fetchForKey = async (apiKey: string) => await fetchClaudeCodeModelCatalog({
    setupLaneId: 'claude-api-key',
    secretValues: { apiKey },
  }, {
    env: { BROWSER_SHELL_RADIUS_CLAUDE_HOME: '/tmp/radius-claude-model-catalog-fingerprint' },
    createAnthropicClient: () => ({
      models: {
        list: async function* () {
          yield { id: 'claude-opus-5', display_name: 'Claude Opus 5' }
        },
      },
    }),
  })

  const first = await fetchForKey('sk-ant-first-test-key')
  const second = await fetchForKey('sk-ant-second-test-key')
  assert.notEqual(first.cacheFingerprint, second.cacheFingerprint)
  assert.equal(first.cacheFingerprint?.includes('sk-ant-first-test-key'), false)
})

test('current Opus and Fable model identifiers declare the one-million-token context window', async () => {
  const source = await readFile(join(process.cwd(), '../packages/chat-core/src/context/config.ts'), 'utf8')
  assert.match(source, /'claude-opus-5': 1_000_000/)
  assert.match(source, /'anthropic\/claude-opus-5': 1_000_000/)
  assert.match(source, /'claude-code\/opus-5': 1_000_000/)
  assert.match(source, /'claude-fable-5-1': 1_000_000/)
  assert.match(source, /'anthropic\/claude-fable-5-1': 1_000_000/)
  assert.match(source, /'claude-code\/fable-5-1': 1_000_000/)
})

test('API key status uses the ephemeral encrypted secret without writing a credentials file', async () => {
  const radiusRoot = await mkdtemp(join(tmpdir(), 'radius-claude-user-config-'))
  const env = scopeClaudeCodeEnvToHome('radius-api-key', {
    BROWSER_SHELL_RADIUS_CLAUDE_HOME: radiusRoot,
  })
  const claudeHome = join(radiusRoot, 'api-key')
  const status = await getUserClaudeCodeConfigStatus(env, {
    allowOauth: false,
    secretValues: { apiKey: 'sk-ant-test-key' },
  })

  await assert.rejects(readFile(join(claudeHome, '.radius-credentials.json'), 'utf8'))
  assert.equal(status.connected, true)
  assert.equal(status.credentialSource, 'secure-store')
  assert.equal(status.credentialType, 'api-key')
})

test('Claude API key validation checks Anthropic before reporting the key as connected', async () => {
  let receivedApiKey = ''
  let receivedLimit: number | undefined
  let receivedTimeout: number | undefined
  let receivedMaxRetries: number | undefined
  await validateUserClaudeCodeApiKey('  sk-ant-valid  ', {
    createClient: (apiKey) => {
      receivedApiKey = apiKey
      return {
        models: {
          list: async (params, options) => {
            receivedLimit = params?.limit
            receivedTimeout = options?.timeout
            receivedMaxRetries = options?.maxRetries
            return {}
          },
        },
      }
    },
  })
  assert.equal(receivedApiKey, 'sk-ant-valid')
  assert.equal(receivedLimit, 1)
  assert.equal(receivedTimeout, 10_000)
  assert.equal(receivedMaxRetries, 0)

  await assert.rejects(
    validateUserClaudeCodeApiKey('sk-ant-invalid', {
      createClient: () => ({
        models: {
          list: async () => {
            throw Object.assign(new Error('authentication failed'), { status: 401 })
          },
        },
      }),
    }),
    /Anthropic rejected this API key/,
  )
})

test('Claude Code env preserves CLI configuration and isolates Radius API keys', async () => {
  const radiusRoot = await mkdtemp(join(tmpdir(), 'radius-claude-env-'))
  const env = { BROWSER_SHELL_RADIUS_CLAUDE_HOME: radiusRoot } as NodeJS.ProcessEnv
  const apiKeyLaneEnv = await buildClaudeCodeEnv({
    env,
    activeSetupLaneId: 'claude-api-key',
    secretValues: { apiKey: 'sk-ant-lane-key' },
  })
  const cliLaneEnv = await buildClaudeCodeEnv({
    env: {
      ...env,
      ANTHROPIC_API_KEY: 'sk-ant-env-key',
      ANTHROPIC_BASE_URL: 'https://ambient-proxy.example.test',
      CLAUDE_CODE_USE_BEDROCK: '1',
      AWS_PROFILE: 'native-profile',
      AWS_ACCESS_KEY_ID: 'ambient-access-key',
      GOOGLE_APPLICATION_CREDENTIALS: '/tmp/native-google-credentials.json',
    },
    activeSetupLaneId: 'claude-cli',
  })
  const legacyNativeLaneEnv = await buildClaudeCodeEnv({
    env: {
      ...env,
      CLAUDE_CONFIG_DIR: '/tmp/native-claude-home',
      CLAUDE_CODE_USE_BEDROCK: '1',
      AWS_PROFILE: 'native-profile',
      AWS_ACCESS_KEY_ID: 'native-access-key',
    },
    activeSetupLaneId: 'claude-native-config',
  })
  const legacyIsolatedOauthEnv = await buildClaudeCodeEnv({
    env,
    homeMode: 'radius-oauth',
    disableExperimentalBetas: true,
  })

  assert.equal(apiKeyLaneEnv.ANTHROPIC_API_KEY, 'sk-ant-lane-key')
  assert.equal(apiKeyLaneEnv.CLAUDE_CONFIG_DIR, join(radiusRoot, 'api-key'))
  assert.equal(cliLaneEnv.ANTHROPIC_API_KEY, 'sk-ant-env-key')
  assert.equal(cliLaneEnv.ANTHROPIC_BASE_URL, 'https://ambient-proxy.example.test')
  assert.equal(cliLaneEnv.CLAUDE_CODE_USE_BEDROCK, '1')
  assert.equal(cliLaneEnv.AWS_PROFILE, 'native-profile')
  assert.equal(cliLaneEnv.AWS_ACCESS_KEY_ID, 'ambient-access-key')
  assert.equal(cliLaneEnv.GOOGLE_APPLICATION_CREDENTIALS, '/tmp/native-google-credentials.json')
  assert.equal(apiKeyLaneEnv.CLAUDE_CODE_ENABLE_TODO_TOOLS, '1')
  assert.equal(cliLaneEnv.CLAUDE_CODE_ENABLE_TODO_TOOLS, '1')
  assert.equal(cliLaneEnv.CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS, undefined)
  assert.equal(legacyNativeLaneEnv.CLAUDE_CONFIG_DIR, '/tmp/native-claude-home')
  assert.equal(legacyNativeLaneEnv.CLAUDE_CODE_USE_BEDROCK, '1')
  assert.equal(legacyNativeLaneEnv.AWS_PROFILE, 'native-profile')
  assert.equal(legacyNativeLaneEnv.AWS_ACCESS_KEY_ID, 'native-access-key')
  assert.equal(legacyIsolatedOauthEnv.CLAUDE_CONFIG_DIR, join(radiusRoot, 'oauth'))
  assert.equal(legacyIsolatedOauthEnv.ANTHROPIC_API_KEY, undefined)
  assert.equal(legacyIsolatedOauthEnv.CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS, '1')
})

test('native OAuth credentials are classified as a Claude account connection', async () => {
  const radiusRoot = await mkdtemp(join(tmpdir(), 'radius-claude-oauth-'))
  const env = scopeClaudeCodeEnvToHome('radius-oauth', {
    BROWSER_SHELL_RADIUS_CLAUDE_HOME: radiusRoot,
    RADIUS_CLAUDE_SKIP_CLI_AUTH: '1',
  })
  const claudeHome = join(radiusRoot, 'oauth')
  await mkdir(claudeHome, { recursive: true })
  await writeFile(
    join(claudeHome, '.credentials.json'),
    JSON.stringify({ claudeAiOauth: { accessToken: 'oauth-token', refreshToken: 'r' } }),
  )
  const status = await getUserClaudeCodeConfigStatus(env)
  assert.equal(status.connected, true)
  assert.equal(status.credentialType, 'oauth')
})

test('missing auth reports disconnected', async () => {
  const radiusRoot = await mkdtemp(join(tmpdir(), 'radius-claude-empty-'))
  const env = scopeClaudeCodeEnvToHome('radius-oauth', {
    BROWSER_SHELL_RADIUS_CLAUDE_HOME: radiusRoot,
    RADIUS_CLAUDE_SKIP_CLI_AUTH: '1',
  })
  const status = await getUserClaudeCodeConfigStatus(env)
  assert.equal(status.connected, false)
  assert.equal(status.credentialType, 'none')
})

test('JSON Schema converts to a Zod raw shape with required/optional fields', () => {
  const shape = zodRawShapeFromJsonSchema({
    type: 'object',
    required: ['query'],
    properties: {
      query: { type: 'string', description: 'Search query' },
      maxResults: { type: 'number' },
      format: { type: 'string', enum: ['png', 'jpeg'] },
      flag: { type: 'boolean' },
    },
  }) as unknown as Record<string, { safeParse: (value: unknown) => { success: boolean } }>
  assert.deepEqual(Object.keys(shape).sort(), ['flag', 'format', 'maxResults', 'query'])
  // Required field parses a value; optional field accepts undefined.
  assert.equal(shape.query.safeParse('hello').success, true)
  assert.equal(shape.maxResults.safeParse(undefined).success, true)
  assert.equal(shape.format.safeParse('gif').success, false)
  assert.equal(shape.format.safeParse('png').success, true)
})

test('bundled config.toml exposes CLI and API-key setup lanes', () => {
  const config = parseAgentHarnessSettingsConfig(agentHarnessSettingsConfigToml, 'claude-code/config.toml')
  assert.equal(config.id, 'claude-code')
  assert.equal(config.runtimeProvider, 'claude-code')
  assert.equal(config.logo, 'claude')
  assert.equal(config.defaultSetupLane, 'claude-cli')
  const cliLane = config.setupLanes.find((lane) => lane.id === 'claude-cli')
  assert.equal(cliLane?.label, 'CLI')
  assert.equal(cliLane?.credentialSource, 'claude-native-config')
  assert.equal(cliLane?.credentialType, 'ambient')
  assert.equal(cliLane?.primaryActionId, 'claude.login')
  assert.equal(cliLane?.secondaryActionId, 'claude.openSettings')
  const apiKeyLane = config.setupLanes.find((lane) => lane.id === 'claude-api-key')
  assert.equal(apiKeyLane?.credentialType, 'api-key')
  assert.equal(apiKeyLane?.label, 'API Key')
  assert.deepEqual(apiKeyLane?.fields?.map((field) => field.id), ['apiKey'])
  assert.equal(apiKeyLane?.fields?.[0]?.placeholder, 'Anthropic API key')
  assert.deepEqual(config.setupLanes.map((lane) => lane.id), [
    'claude-cli',
    'claude-api-key',
  ])
  assert.equal(config.advancedSetup?.actionId, 'claude.openActiveSettings')
  assert.deepEqual(config.models, ['Opus 5.5', 'Fable 5.2', 'Sonnet 5.5', 'Haiku 5.5'])
})

test('extension owns settings status, API key submit, and native actions', async () => {
  const savedApiKeys: string[] = []
  const executedActions: string[] = []
  const loginSignals: Array<AbortSignal | undefined> = []
  const extension = createClaudeCodeRuntimeExtension({
    startTurn: async () => {},
    abortTurn: () => {},
    steerTurn: () => {},
    getAuthStatus: async () => ({
      connected: true,
      credentialSource: 'auth-file',
      credentialType: 'oauth',
      description: 'Claude Code will use your Claude subscription login.',
      providerLabel: 'Claude',
      authLabel: 'Claude account',
      homePath: '/tmp/.claude',
      settingsPath: '/tmp/.claude/settings.json',
      authPath: '/tmp/.claude/.credentials.json',
    }),
    saveApiKey: async (apiKey, setupLaneId) => {
      savedApiKeys.push(`${setupLaneId}:${apiKey}`)
    },
    runLogin: async (setupLaneId, signal) => {
      executedActions.push(`login:${setupLaneId}`)
      loginSignals.push(signal)
    },
    openConfig: async (target, setupLaneId) => {
      executedActions.push(`open:${target}:${setupLaneId}`)
    },
  })
  const settings = extension.settings
  assert.ok(settings)
  assert.ok(settings.submit)
  assert.ok(settings.execute)

  assert.deepEqual(await settings.status?.({ setupLaneId: 'claude-api-key' }), {
    connected: false,
    credentialSource: 'none',
    credentialType: 'api-key',
    description: 'Save an Anthropic API key for Claude Code',
    providerLabel: 'Claude',
    authLabel: 'Claude account',
  })

  await settings.submit!({
    setupLaneId: 'claude-api-key',
    values: { apiKey: '  sk-ant-settings  ' },
  })
  assert.deepEqual(savedApiKeys, ['claude-api-key:sk-ant-settings'])

  const loginController = new AbortController()
  await settings.execute!({
    actionId: 'claude.login',
    setupLaneId: 'claude-cli',
    signal: loginController.signal,
  })
  await settings.execute!({ actionId: 'claude.openActiveSettings', setupLaneId: 'claude-cli' })
  await settings.execute!({ actionId: 'claude.openIsolatedSettings', setupLaneId: 'claude-api-key' })
  assert.deepEqual(executedActions, [
    'login:claude-cli',
    'open:settings-file:claude-cli',
    'open:settings-file:claude-api-key',
  ])
  assert.deepEqual(loginSignals, [loginController.signal])
})

test('Claude login runs hidden without opening a Terminal command file', async () => {
  const source = await readFile(CLAUDE_HARNESS_INDEX_PATH, 'utf8')

  assert.match(source, /runHiddenCliLogin/)
  assert.match(source, /command: claudePath/)
  assert.match(source, /args: \['auth', 'login'\]/)
  assert.match(source, /scopeClaudeCodeEnvToHome\(homeMode\)/)
  assert.match(
    source,
    /clearClaudeCliAuthStatusCache\(\)[\s\S]*try \{[\s\S]*await runHiddenCliLogin\([\s\S]*\} finally \{[\s\S]*clearClaudeCliAuthStatusCache\(\)/,
  )
  assert.match(source, /signal,/)
  assert.doesNotMatch(source, /Run Claude Login\.command/)
  assert.doesNotMatch(source, /openPathInDefaultApp\(scriptPath\)/)
  assert.doesNotMatch(source, /writeFile\(scriptPath/)
})

test('Claude CLI lane accepts the native CLI auth method', async () => {
  const extension = createClaudeCodeRuntimeExtension({
    startTurn: async () => {},
    abortTurn: () => {},
    steerTurn: () => {},
    getAuthStatus: async () => ({
      connected: true,
      credentialSource: 'auth-file',
      credentialType: 'api-key',
      description: 'Claude Code will use the saved Anthropic API key.',
      providerLabel: 'Anthropic',
      authLabel: 'API key',
      homePath: '/tmp/.claude',
      settingsPath: '/tmp/.claude/settings.json',
      authPath: '/tmp/.claude/.credentials.json',
    }),
    saveApiKey: async () => {},
    runLogin: async () => {},
    openConfig: async () => {},
  })

  assert.deepEqual(await extension.settings?.status?.({ setupLaneId: 'claude-cli' }), {
    connected: true,
    credentialSource: 'auth-file',
    credentialType: 'api-key',
    description: 'Claude Code will use the saved Anthropic API key.',
    providerLabel: 'Anthropic',
    authLabel: 'API key',
  })
  assert.deepEqual(await extension.settings?.status?.({ setupLaneId: 'claude-api-key' }), {
    connected: true,
    credentialSource: 'auth-file',
    credentialType: 'api-key',
    description: 'Claude Code will use the saved Anthropic API key.',
    providerLabel: 'Anthropic',
    authLabel: 'API key',
    canClear: true,
  })
})

test('Claude CLI and API-key lanes stay connected independently and switch by lane', async () => {
  const requestedLanes: Array<string | undefined> = []
  const extension = createClaudeCodeRuntimeExtension({
    startTurn: async () => {},
    abortTurn: () => {},
    steerTurn: () => {},
    getAuthStatus: async (setupLaneId) => {
      requestedLanes.push(setupLaneId)
      const apiKey = setupLaneId === 'claude-api-key'
      return {
        connected: true,
        credentialSource: 'auth-file',
        credentialType: apiKey ? 'api-key' : 'oauth',
        description: apiKey ? 'API key profile' : 'CLI profile',
        providerLabel: apiKey ? 'Anthropic' : 'Claude',
        authLabel: apiKey ? 'API key' : 'Claude account',
        homePath: apiKey ? '/tmp/radius/claude/api-key' : '/tmp/.claude',
        settingsPath: apiKey ? '/tmp/radius/claude/api-key/settings.json' : '/tmp/.claude/settings.json',
        authPath: apiKey ? '/tmp/radius/claude/api-key/.credentials.json' : '/tmp/.claude/.credentials.json',
      }
    },
    saveApiKey: async () => {},
    runLogin: async () => {},
    openConfig: async () => {},
  })

  assert.equal((await extension.settings?.status?.({ setupLaneId: 'claude-cli' }))?.credentialType, 'oauth')
  assert.equal((await extension.settings?.status?.({ setupLaneId: 'claude-api-key' }))?.credentialType, 'api-key')
  assert.deepEqual(requestedLanes, ['claude-cli', 'claude-api-key'])
})

test('claude code steer throws when no live session can accept the message', async () => {
  // turn.steer contract: a steer that cannot reach a live SDK session must
  // throw (not silently return) so the chat turn service re-delivers the
  // message as the next turn instead of dropping it.
  const { steerClaudeCodeRun } = await import('../../src/main/lib/claude-code/session-manager.ts')
  assert.throws(
    () => steerClaudeCodeRun('claude-steer-request-without-active-session', 'follow up'),
    /No active Claude Code session to steer/,
  )
})
