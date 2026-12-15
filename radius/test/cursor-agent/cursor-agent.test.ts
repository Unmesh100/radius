import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import type {
  InteractionUpdate,
  SDKMessage,
} from '@cursor/sdk'

import {
  BUNDLED_AGENT_HARNESS_EXTENSIONS,
  BUNDLED_AGENT_HARNESS_SETTINGS_CONFIGS,
} from '../../src/main/extensions/agent-harnesses/bundled.ts'
import {
  createCursorRuntimeExtension,
  cursorAgentHarnessExtensionModule,
} from '../../src/main/extensions/agent-harnesses/cursor/index.ts'
import {
  agentHarnessSettingsConfigSourceLabel as cursorAgentHarnessSettingsConfigSourceLabel,
  agentHarnessSettingsConfigToml as cursorAgentHarnessSettingsConfigToml,
} from '../../src/main/extensions/agent-harnesses/cursor/config.generated.ts'
import {
  agentHarnessManifestSourceLabel as cursorAgentHarnessManifestSourceLabel,
  agentHarnessManifestYaml as cursorAgentHarnessManifestYaml,
} from '../../src/main/extensions/agent-harnesses/cursor/manifest.generated.ts'
import { loadBundledAgentHarnessExtensions, parseAgentHarnessManifest } from '../../src/main/lib/agent-runtime/extensions/loader.ts'
import { createRuntimeManagedAgentExtensionRegistry } from '../../src/main/lib/agent-runtime/extensions/registry.ts'
import { CursorCanonicalEventNormalizer } from '../../src/main/lib/cursor/cursor-canonical-events.ts'
import { cursorCustomToolsFromDefinitions } from '../../src/main/lib/cursor/dynamic-tools.ts'
import { CursorAgentThreadStore } from '../../src/main/lib/cursor/thread-map.ts'
import { resolveCursorApiKey } from '../../src/main/lib/cursor/user-config.ts'
import { openAgentChatDatabase } from '../../src/main/lib/chat/chat-sqlite.ts'
import { parseAgentHarnessSettingsConfig } from '../../src/shared/agent-runtime/harness-settings-catalog.ts'
import {
  CURSOR_AGENT_API_KEY_CREDENTIAL_SOURCE,
  CURSOR_AGENT_DEFAULT_RUNTIME_MODEL_ID,
  CURSOR_AGENT_PROVIDER_ID,
  cursorAgentRuntimeModelId,
} from '../../src/shared/cursor/cursor-agent-runtime.ts'
import { createCursorAgentModelCatalog } from '../../src/shared/cursor/cursor-agent-model-catalog.ts'
import {
  applyRuntimeProviderModelsFromSettingsPreferences,
  credentialSourceForRuntimeModel,
  shouldShowIntelligenceControlForRuntimeModel,
  speedOptionsForRuntimeModel,
} from '../../src/renderer/features/chat/runtime/browser-shell-runtime-provider-data.ts'
import type { ToolDefinition } from '../../src/main/lib/pi/runtime-extension/types.ts'

const CURSOR_AGENT_HARNESS_MANIFEST_PATH = fileURLToPath(
  new URL('../../src/main/extensions/agent-harnesses/cursor/manifest.yaml', import.meta.url),
)
const INTERNAL_CHAT_PAGE_PATH = fileURLToPath(
  new URL('../../src/renderer/internal-pages/chat/use-chat-model-controls.ts', import.meta.url),
)
const CURSOR_AGENT_RUNNER_PATH = fileURLToPath(
  new URL('../../src/main/lib/cursor/cursor-agent-runner.ts', import.meta.url),
)

type CursorToolResultObject = {
  content: Array<{ type: string; text?: string }>
  isError?: boolean
  structuredContent?: Record<string, unknown>
}

function asRecord(value: unknown): Record<string, unknown> {
  assert.ok(value && typeof value === 'object' && !Array.isArray(value))
  return value as Record<string, unknown>
}

function asCursorToolResultObject(value: unknown): CursorToolResultObject {
  const record = asRecord(value)
  assert.ok(Array.isArray(record.content))
  return record as CursorToolResultObject
}

function eventPayload(
  events: ReturnType<CursorCanonicalEventNormalizer['normalizeInteractionUpdate']>,
  index = 0,
): Record<string, unknown> {
  const event = events[index]
  assert.ok(event)
  return asRecord(event.payload)
}

function asInteractionUpdate(value: unknown): InteractionUpdate {
  return value as InteractionUpdate
}

test('cursor agent harness manifest and settings parse from source and generated copies', async () => {
  const sourceYaml = await readFile(CURSOR_AGENT_HARNESS_MANIFEST_PATH, 'utf8')
  const sourceManifest = parseAgentHarnessManifest(sourceYaml, CURSOR_AGENT_HARNESS_MANIFEST_PATH)
  const packagedManifest = parseAgentHarnessManifest(cursorAgentHarnessManifestYaml, 'packaged-cursor-manifest')
  assert.deepEqual(sourceManifest, packagedManifest)
  assert.equal(sourceManifest.id, 'cursor')
  assert.equal(sourceManifest.runtime.provider, CURSOR_AGENT_PROVIDER_ID)
  assert.equal(sourceManifest.runtime.rawAdapter, 'cursor')
  assert.deepEqual(sourceManifest.runtime.transcript, { interleavedTools: 'all' })
  assert.deepEqual(sourceManifest.binaries, undefined)
  assert.ok(sourceManifest.capabilities?.includes('chat.turn.start'))
  assert.ok(sourceManifest.capabilities?.includes('chat.turn.abort'))
  assert.ok(sourceManifest.capabilities?.includes('chat.plan.respond'))
  assert.ok(sourceManifest.capabilities?.includes('browser.dynamic-tools'))

  const settingsConfig = parseAgentHarnessSettingsConfig(
    cursorAgentHarnessSettingsConfigToml,
    cursorAgentHarnessSettingsConfigSourceLabel,
  )
  assert.equal(settingsConfig.id, 'cursor')
  assert.equal(settingsConfig.runtimeProvider, CURSOR_AGENT_PROVIDER_ID)
  assert.equal(settingsConfig.setupLanes.length, 1)
  assert.deepEqual(settingsConfig.setupLanes[0], {
    id: 'cursor-api-key',
    credentialSource: 'cursor-api-key',
    label: 'API key',
    logo: 'cursor',
    description: 'Save a Cursor API key for Cursor Agent',
    credentialType: 'api-key',
    fields: [{
      id: 'apiKey',
      type: 'secret',
      placeholder: 'Cursor API key',
      saveButtonLabel: 'Save',
    }],
    default: true,
  })
})

test('cursor agent harness is bundled beside codex and exposes runtime-managed registration', () => {
  assert.ok(
    BUNDLED_AGENT_HARNESS_EXTENSIONS.some((definition) =>
      definition.manifestYaml === cursorAgentHarnessManifestYaml &&
      definition.sourceLabel === cursorAgentHarnessManifestSourceLabel
    ),
  )
  assert.ok(
    BUNDLED_AGENT_HARNESS_SETTINGS_CONFIGS.some((definition) =>
      definition.toml === cursorAgentHarnessSettingsConfigToml &&
      definition.sourceLabel === cursorAgentHarnessSettingsConfigSourceLabel
    ),
  )

  const logs: string[] = []
  const extensions = loadBundledAgentHarnessExtensions([
    {
      manifestYaml: cursorAgentHarnessManifestYaml,
      module: cursorAgentHarnessExtensionModule,
      sourceLabel: 'cursor-test-manifest',
    },
  ], {
    hostOptions: {
      log: (level, message) => logs.push(`${level}:${message}`),
    },
  })
  assert.equal(extensions.length, 1)
  assert.equal(extensions[0]?.id, 'cursor')
  assert.equal(extensions[0]?.provider, CURSOR_AGENT_PROVIDER_ID)
  assert.equal(extensions[0]?.rawAdapter, 'cursor')
  assert.ok(logs.some((line) => line.includes('Activating Cursor agent harness extension.')))

  const registry = createRuntimeManagedAgentExtensionRegistry(extensions)
  assert.equal(registry.getByProvider(CURSOR_AGENT_PROVIDER_ID)?.id, 'cursor')
})

test('cursor extension owns settings status, API key submit, and clear semantics', async () => {
  const savedApiKeys: string[] = []
  const clearedSetupLanes: string[] = []
  const fetchedCatalogKeys: string[] = []
  let resolvedApiKey: string | null = 'resolved-cursor-key'
  const extension = createCursorRuntimeExtension({
    startTurn: async () => {},
    abortTurn: () => {},
    steerTurn: () => {},
    getAuthStatus: async () => ({
      connected: true,
      credentialSource: 'auth-file',
      credentialType: 'api-key',
      description: 'Cursor Agent will use the API key saved in its local auth file.',
      providerLabel: 'Cursor',
      authLabel: 'API key',
    }),
    saveApiKey: async (apiKey) => {
      savedApiKeys.push(apiKey)
    },
    clearApiKey: async () => {
      clearedSetupLanes.push('cursor-api-key')
    },
    resolveApiKey: async () => resolvedApiKey
      ? { apiKey: resolvedApiKey, credentialSource: 'auth-file' }
      : null,
    fetchModelCatalog: async (apiKey) => {
      fetchedCatalogKeys.push(apiKey)
      return {
        provider: CURSOR_AGENT_PROVIDER_ID,
        harnessId: 'cursor',
        label: 'Cursor',
        shortLabel: 'Cursor',
        defaultModel: cursorAgentRuntimeModelId('fast'),
        models: [{ id: cursorAgentRuntimeModelId('fast'), label: 'Fast' }],
      }
    },
  })
  const settings = extension.settings
  assert.ok(settings)
  assert.ok(settings.submit)
  assert.ok(settings.clear)
  const auth = extension.auth
  assert.ok(auth)
  assert.ok(auth.saveApiKey)
  assert.ok(auth.clear)

  assert.deepEqual(await settings.status?.({ setupLaneId: 'cursor-api-key' }), {
    connected: true,
    credentialSource: 'auth-file',
    credentialType: 'api-key',
    description: 'Cursor Agent will use the API key saved in its local auth file.',
    providerLabel: 'Cursor',
    authLabel: 'API key',
    canClear: true,
  })
  const result = await settings.submit!({
    setupLaneId: 'cursor-api-key',
    values: { apiKey: '  cursor-key  ' },
  })
  assert.deepEqual(savedApiKeys, ['cursor-key'])
  assert.equal(result?.modelCatalog?.defaultModel, cursorAgentRuntimeModelId('fast'))

  await settings.clear!({ setupLaneId: 'cursor-api-key' })
  assert.deepEqual(clearedSetupLanes, ['cursor-api-key'])

  await auth.saveApiKey({
    setupLaneId: 'cursor-api-key',
    apiKey: 'wrapper-key',
  })
  assert.deepEqual(savedApiKeys, ['cursor-key', 'wrapper-key'])

  // models.fetch resolves the harness credential itself so the host can
  // fetch-on-connect for keys that never pass through settings submit
  // (env vars, keys saved before catalog fetching existed).
  const fetched = await extension.models?.fetch?.()
  assert.equal(fetched?.defaultModel, cursorAgentRuntimeModelId('fast'))
  assert.deepEqual(fetchedCatalogKeys.at(-1), 'resolved-cursor-key')

  resolvedApiKey = null
  await assert.rejects(
    async () => extension.models!.fetch!(),
    /Cursor API key is not configured/,
  )
})

test('cursor plan responses keep continuation semantics inside the harness extension', () => {
  const plan = createCursorRuntimeExtension().plan
  assert.ok(plan)
  assert.deepEqual(plan.respond({
    proposalId: 'plan-1',
    requestId: 'request-1',
    conversationId: 'conversation-1',
    provider: 'cursor',
    actionId: 'dismiss',
    markdown: '# Plan',
  }), {
    ok: true,
    resolution: 'dismissed',
    continuation: { kind: 'none' },
  })
  const revision = plan.respond({
    proposalId: 'plan-1',
    requestId: 'request-1',
    conversationId: 'conversation-1',
    provider: 'cursor',
    actionId: 'revise',
    markdown: '# Original',
    editedMarkdown: '# Edited',
    guidance: 'Handle rollback.',
  })
  assert.equal(revision.resolution, 'revision-requested')
  assert.equal(revision.continuation.kind, 'next-turn')
  assert.match(revision.continuation.kind === 'next-turn' ? revision.continuation.message : '', /# Edited/)
  assert.match(revision.continuation.kind === 'next-turn' ? revision.continuation.message : '', /Handle rollback\./)
})

test('cursor user config prefers encrypted Radius keys over ambient keys', async () => {
  assert.deepEqual(await resolveCursorApiKey(
    { apiKey: 'encrypted-cursor-key' },
    { CURSOR_API_KEY: 'env-cursor-key' },
  ), {
    apiKey: 'encrypted-cursor-key',
    credentialSource: 'secure-store',
  })
  assert.deepEqual(await resolveCursorApiKey({}, { CURSOR_API_KEY: 'env-cursor-key' }), {
    apiKey: 'env-cursor-key',
    credentialSource: 'environment',
  })
})

test('cursor model catalog uses fallback models and accepts cached settings catalog', async () => {
  const fallback = createCursorAgentModelCatalog()
  assert.equal(fallback.provider, CURSOR_AGENT_PROVIDER_ID)
  assert.equal(fallback.defaultModel, CURSOR_AGENT_DEFAULT_RUNTIME_MODEL_ID)
  assert.deepEqual(fallback.composerControls, { intelligence: false, speed: false })
  assert.deepEqual(fallback.models.map((model) => model.id), [
    cursorAgentRuntimeModelId('composer-2.5'),
    cursorAgentRuntimeModelId('auto'),
  ])
  assert.ok(fallback.models.every((model) => model.credentialSource === CURSOR_AGENT_API_KEY_CREDENTIAL_SOURCE))
  assert.ok(fallback.models.every((model) => model.thinking !== true))
  assert.ok(fallback.models.every((model) => model.supportedThinkingLevels === undefined))
  assert.ok(fallback.models.every((model) => model.supportsPrioritySpeed === false))
  assert.equal(fallback.capabilities.skills, true)

  const cached = {
    provider: CURSOR_AGENT_PROVIDER_ID,
    defaultModel: cursorAgentRuntimeModelId('fast'),
    models: [{
      id: cursorAgentRuntimeModelId('fast'),
      label: 'Fast',
      thinking: true,
      supportedThinkingLevels: ['medium'],
      supportsPrioritySpeed: true,
      credentialSource: CURSOR_AGENT_API_KEY_CREDENTIAL_SOURCE,
    }],
  }
  const expectedCached = {
    provider: CURSOR_AGENT_PROVIDER_ID,
    harnessId: 'cursor',
    brand: 'cursor',
    label: 'Cursor',
    shortLabel: 'Cursor',
    defaultModel: cursorAgentRuntimeModelId('fast'),
    chatModes: ['agent', 'plan'],
    composerControls: {
      intelligence: false,
      speed: false,
    },
    capabilities: {
      images: true,
      attachments: true,
      pdfs: true,
      skills: true,
    },
    permissions: {
      unsupportedModes: ['ask'],
    },
    models: [{
      id: cursorAgentRuntimeModelId('fast'),
      label: 'Fast',
      supportsPrioritySpeed: false,
      credentialSource: CURSOR_AGENT_API_KEY_CREDENTIAL_SOURCE,
    }],
  }
  assert.deepEqual(createCursorAgentModelCatalog({
    agentHarnessModelCatalogs: {
      cursor: cached,
    },
  }), expectedCached)

  const activated = cursorAgentHarnessExtensionModule.activate({
    apiVersion: 1,
    environment: 'main',
    extensionId: 'cursor',
    hasCapability: () => true,
    requireCapability: () => {},
    log: () => {},
  }, parseAgentHarnessManifest(cursorAgentHarnessManifestYaml, 'cursor-test-manifest'))
  assert.deepEqual(await activated.models?.list({ preferences: { agentHarnessModelCatalogs: { cursor: cached } } }), expectedCached)
})

test('cursor cached catalog is curated: ranks pinned picks and groups models by family', () => {
  const option = (bare: string, label: string) => ({
    id: cursorAgentRuntimeModelId(bare),
    label,
    credentialSource: CURSOR_AGENT_API_KEY_CREDENTIAL_SOURCE,
  })
  // Upstream account order interleaves families (mirrors Cursor.models.list).
  const catalog = createCursorAgentModelCatalog({
    agentHarnessModelCatalogs: {
      cursor: {
        provider: CURSOR_AGENT_PROVIDER_ID,
        defaultModel: CURSOR_AGENT_DEFAULT_RUNTIME_MODEL_ID,
        models: [
          option('default', 'Auto'),
          option('grok-4.5', 'Cursor Grok 4.5'),
          option('composer-2.5', 'Composer 2.5'),
          option('claude-opus-4-8', 'Opus 4.8'),
          option('gpt-5.5', 'GPT-5.5'),
          option('claude-fable-5', 'Fable 5'),
          option('gpt-5.3-codex', 'Codex 5.3'),
          option('gemini-3.1-pro', 'Gemini 3.1 Pro'),
          option('claude-sonnet-5', 'Sonnet 5'),
          option('kimi-k2.7-code', 'Kimi K2.7 Code'),
        ],
      },
    },
  })
  // Family blocks: Cursor house → Anthropic → OpenAI → Google → rest,
  // preserving upstream order within each family.
  assert.deepEqual(catalog.models.map((model) => model.id), [
    cursorAgentRuntimeModelId('default'),
    cursorAgentRuntimeModelId('grok-4.5'),
    cursorAgentRuntimeModelId('composer-2.5'),
    cursorAgentRuntimeModelId('claude-opus-4-8'),
    cursorAgentRuntimeModelId('claude-fable-5'),
    cursorAgentRuntimeModelId('claude-sonnet-5'),
    cursorAgentRuntimeModelId('gpt-5.5'),
    cursorAgentRuntimeModelId('gpt-5.3-codex'),
    cursorAgentRuntimeModelId('gemini-3.1-pro'),
    cursorAgentRuntimeModelId('kimi-k2.7-code'),
  ])
  // Composer is the pinned Default row; the frontier picks are Featured so
  // they render top-level instead of under More Models.
  const ranks = new Map(catalog.models.map((model) => [model.id, model.rank]))
  assert.equal(ranks.get(CURSOR_AGENT_DEFAULT_RUNTIME_MODEL_ID), 'Default')
  assert.equal(ranks.get(cursorAgentRuntimeModelId('claude-fable-5')), 'Featured')
  assert.equal(ranks.get(cursorAgentRuntimeModelId('claude-opus-4-8')), 'Featured')
  assert.equal(ranks.get(cursorAgentRuntimeModelId('gpt-5.5')), 'Featured')
  assert.equal(ranks.get(cursorAgentRuntimeModelId('default')), undefined)
  assert.equal(ranks.get(cursorAgentRuntimeModelId('claude-sonnet-5')), undefined)
})

test('cursor extension catalog owns composer control visibility and credentials', () => {
  const catalog = createCursorAgentModelCatalog({
    agentHarnessModelCatalogs: {
      cursor: {
        provider: CURSOR_AGENT_PROVIDER_ID,
        defaultModel: cursorAgentRuntimeModelId('fast'),
        models: [{
          id: cursorAgentRuntimeModelId('fast'),
          label: 'Fast',
          thinking: true,
          supportedThinkingLevels: ['medium'],
          supportsPrioritySpeed: true,
          credentialSource: CURSOR_AGENT_API_KEY_CREDENTIAL_SOURCE,
        }],
      },
    },
  })
  applyRuntimeProviderModelsFromSettingsPreferences({ agentHarnessModelCatalogs: { cursor: catalog } })
  try {
    assert.equal(shouldShowIntelligenceControlForRuntimeModel(cursorAgentRuntimeModelId('fast')), false)
    assert.deepEqual(
      speedOptionsForRuntimeModel(cursorAgentRuntimeModelId('fast')).map((option) => option.id),
      ['standard'],
    )
    assert.equal(
      credentialSourceForRuntimeModel(CURSOR_AGENT_PROVIDER_ID, cursorAgentRuntimeModelId('fast')),
      CURSOR_AGENT_API_KEY_CREDENTIAL_SOURCE,
    )
  } finally {
    applyRuntimeProviderModelsFromSettingsPreferences(null)
  }
})

test('cursor dynamic tools map Radius browser tool results and disable execution in plan mode', async () => {
  const calls: Array<{ id: string; params: Record<string, unknown> }> = []
  const definition: ToolDefinition = {
    name: 'browser_click',
    label: 'Click',
    description: 'Click on the page',
    promptGuidelines: ['Use only when a page is visible.'],
    parameters: {
      type: 'object',
      properties: {
        selector: { type: 'string' },
      },
    },
    prepareArguments(input) {
      return input && typeof input === 'object' ? input as Record<string, unknown> : {}
    },
    async execute(toolCallId, params) {
      calls.push({ id: toolCallId, params })
      return {
        content: [
          { type: 'text', text: 'clicked' },
          { type: 'image', mimeType: 'image/png', data: 'aGVsbG8=' },
        ],
        details: {
          ok: true,
        },
      }
    },
  }
  const tools = cursorCustomToolsFromDefinitions([definition])
  const result = await tools.browser_click?.execute({ selector: '#submit' }, { toolCallId: 'tool-1' })
  assert.equal(calls[0]?.id, 'tool-1')
  assert.deepEqual(calls[0]?.params, { selector: '#submit' })
  assert.deepEqual(result, {
    content: [
      { type: 'text', text: 'clicked' },
      { type: 'image', mimeType: 'image/png', data: 'aGVsbG8=' },
    ],
    structuredContent: {
      ok: true,
    },
  })

  const planTools = cursorCustomToolsFromDefinitions([definition], { planMode: true })
  const blocked = await planTools.browser_click?.execute({ selector: '#submit' }, { toolCallId: 'tool-2' })
  const blockedResult = asCursorToolResultObject(blocked)
  assert.equal(blockedResult.isError, true)
  assert.match(blockedResult.content[0]?.type === 'text' ? blockedResult.content[0].text ?? '' : '', /Plan mode/)
})

test('cursor thread store persists conversation to Cursor agent id mapping', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'radius-cursor-thread-map-'))
  try {
    const db = openAgentChatDatabase({ dbPath: join(dir, 'agent-chat.sqlite') })
    const store = new CursorAgentThreadStore(db)
    assert.equal(store.getCursorAgentId('conversation-1'), null)
    store.setCursorAgentId('conversation-1', 'cursor-agent-1', 10)
    assert.equal(store.getCursorAgentId('conversation-1'), 'cursor-agent-1')
    store.setCursorAgentId('conversation-1', 'cursor-agent-2', 20)
    assert.equal(store.getCursorAgentId('conversation-1'), 'cursor-agent-2')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('cursor canonical normalizer maps assistant, thinking, shell, edit, request, and usage events', () => {
  const normalizer = new CursorCanonicalEventNormalizer('cursor-run-test')
  const assistantItemId = 'cursor-run-test:assistant-message-1'
  const textEvents = normalizer.normalizeInteractionUpdate(asInteractionUpdate({
    type: 'text-delta',
    text: 'Hello',
  }))
  assert.equal(textEvents[0]?.kind, 'message.delta')
  assert.equal(textEvents[0]?.source, CURSOR_AGENT_PROVIDER_ID)
  assert.equal(eventPayload(textEvents).text, 'Hello')
  assert.equal(eventPayload(textEvents).itemId, assistantItemId)

  const thinkingEvents = normalizer.normalizeInteractionUpdate(asInteractionUpdate({
    type: 'thinking-delta',
    text: 'Considering',
  }))
  assert.deepEqual(thinkingEvents.map((event) => event.kind), ['reasoning.started', 'reasoning.delta'])

  const shellEvents = normalizer.normalizeInteractionUpdate(asInteractionUpdate({
    type: 'tool-call-started',
    callId: 'call-shell',
    toolCall: {
      type: 'shell',
      args: {
        command: 'pnpm test',
      },
    },
  }))
  assert.deepEqual(shellEvents.map((event) => event.kind), ['message.completed', 'tool.started'])
  assert.equal(eventPayload(shellEvents).text, 'Hello')
  assert.equal(eventPayload(shellEvents).itemId, assistantItemId)
  const shellPayload = eventPayload(shellEvents, 1)
  assert.equal(shellPayload.toolName, 'shell')
  assert.equal(asRecord(shellPayload.tool).protocol, 'bash')

  const outputEvents = normalizer.normalizeInteractionUpdate(asInteractionUpdate({
    type: 'shell-output-delta',
    event: {
      callId: 'call-shell',
      stdout: 'ok',
    },
  }))
  assert.equal(outputEvents[0]?.kind, 'tool.output.delta')
  assert.equal(eventPayload(outputEvents).text, 'ok')

  const editEvents = normalizer.normalizeInteractionUpdate(asInteractionUpdate({
    type: 'tool-call-completed',
    callId: 'call-edit',
    toolCall: {
      type: 'edit',
      args: {
        path: '/tmp/app.ts',
      },
      result: {
        status: 'success',
        value: {
          path: '/tmp/app.ts',
          diffString: '@@ -1 +1 @@',
          linesAdded: 1,
          linesRemoved: 1,
        },
      },
    },
  }))
  assert.deepEqual(editEvents.map((event) => event.kind), ['tool.completed', 'file.patch.updated'])
  const editFile = asRecord(eventPayload(editEvents, 1).file)
  assert.equal(editFile.path, '/tmp/app.ts')
  assert.equal(editFile.patch, '@@ -1 +1 @@')

  const requestEvents = normalizer.normalizeStreamMessage({
    type: 'request',
    request_id: 'approval-1',
  } as SDKMessage)
  assert.equal(requestEvents[0]?.kind, 'system.notice')
  assert.equal(requestEvents[0]?.status, 'blocked')

  const usageEvents = normalizer.normalizeStreamMessage({
    type: 'usage',
    usage: {
      inputTokens: 10,
      outputTokens: 5,
      totalTokens: 15,
      cacheReadTokens: 2,
      cacheWriteTokens: 3,
      reasoningTokens: 4,
    },
  } as SDKMessage)
  assert.equal(usageEvents[0]?.kind, 'context.updated')
  assert.equal(eventPayload(usageEvents).usedTokens, 15)

  const finalTextEvents = normalizer.normalizeInteractionUpdate(asInteractionUpdate({
    type: 'text-delta',
    text: 'Done',
  }))
  assert.equal(finalTextEvents[0]?.kind, 'message.delta')
  assert.equal(eventPayload(finalTextEvents).itemId, 'cursor-run-test:assistant-message-2')

  const endedEvents = normalizer.normalizeInteractionUpdate(asInteractionUpdate({
    type: 'turn-ended',
    usage: {
      inputTokens: 1,
      outputTokens: 2,
      cacheReadTokens: 3,
      cacheWriteTokens: 4,
    },
  }))
  assert.deepEqual(endedEvents.map((event) => event.kind), [
    // `call-shell` started earlier and never completed — turn-ended settles
    // it synthetically before the flushes.
    'tool.completed',
    'message.completed',
    'reasoning.completed',
    'context.updated',
  ])
  assert.equal(eventPayload(endedEvents).toolId, 'call-shell')
  assert.equal(eventPayload(endedEvents, 1).text, 'Done')
  assert.equal(eventPayload(endedEvents, 1).itemId, 'cursor-run-test:assistant-message-2')

  const lateAssistantEvents = normalizer.normalizeStreamMessage({
    type: 'assistant',
    agent_id: 'cursor-agent-test',
    run_id: 'cursor-run-test',
    message: {
      role: 'assistant',
      content: [{ type: 'text', text: 'Hello' }],
    },
  } as SDKMessage)
  assert.deepEqual(lateAssistantEvents, [])
})

test('cursor createPlan completion carries an after-turn plan proposal', () => {
  const normalizer = new CursorCanonicalEventNormalizer('cursor-run-plan', 'request-plan')
  const events = normalizer.normalizeInteractionUpdate(asInteractionUpdate({
    type: 'tool-call-completed',
    callId: 'create-plan-1',
    toolCall: {
      type: 'createPlan',
      args: { plan: '# Plan\n\n1. Change it.' },
      result: { status: 'success', value: {} },
    },
  }))
  const payload = eventPayload(events)
  assert.equal(asRecord(payload.tool).kind, 'plan')
  assert.deepEqual(payload.planProposal, {
    proposalId: 'create-plan-1',
    requestId: 'request-plan',
    provider: 'cursor',
    interaction: 'after-turn',
    state: 'awaiting-response',
    actions: [
      { id: 'implement', label: 'Build from this plan', intent: 'accept', primary: true },
      { id: 'revise', label: 'Revise the plan', intent: 'revise', requiresGuidance: true },
      { id: 'dismiss', label: 'Dismiss', intent: 'dismiss' },
    ],
  })
})

test('cursor file labels strip shell quotes from path args', () => {
  // The model sometimes passes shell-quoted paths; the label must not keep a
  // dangling quote (`Listing some-dir"`).
  const normalizer = new CursorCanonicalEventNormalizer('cursor-run-quoted')
  const events = normalizer.normalizeInteractionUpdate(asInteractionUpdate({
    type: 'tool-call-started',
    callId: 'call-ls',
    toolCall: {
      type: 'ls',
      args: { path: '"/Users/dev/Documents/Radius/2026-07-11-final-check"' },
    },
  }))
  const payload = eventPayload(events, events.length - 1)
  assert.equal(payload.label, 'Listing 2026-07-11-final-check')

  const readEvents = normalizer.normalizeInteractionUpdate(asInteractionUpdate({
    type: 'tool-call-started',
    callId: 'call-read',
    toolCall: {
      type: 'read',
      args: { path: "'/tmp/notes.md'" },
    },
  }))
  const readPayload = eventPayload(readEvents, readEvents.length - 1)
  assert.equal(readPayload.label, 'Reading notes.md')
})

test('cursor stream assistant fallback uses a stable assistant item id', () => {
  const normalizer = new CursorCanonicalEventNormalizer('cursor-run-stream-only')
  const streamAssistantEvents = normalizer.normalizeStreamMessage({
    type: 'assistant',
    agent_id: 'cursor-agent-test',
    run_id: 'cursor-run-stream-only',
    message: {
      role: 'assistant',
      content: [{ type: 'text', text: 'Streamed text' }],
    },
  } as SDKMessage)

  assert.equal(streamAssistantEvents[0]?.kind, 'message.completed')
  assert.equal(eventPayload(streamAssistantEvents).text, 'Streamed text')
  assert.equal(eventPayload(streamAssistantEvents).itemId, 'cursor-run-stream-only:assistant-message-1')
})

test('cursor canonical normalizer splits assistant segments around tool calls', () => {
  const normalizer = new CursorCanonicalEventNormalizer('cursor-run-split')

  const preToolText = normalizer.normalizeInteractionUpdate(asInteractionUpdate({
    type: 'text-delta',
    text: 'Before editing.',
  }))
  assert.equal(preToolText[0]?.kind, 'message.delta')
  assert.equal(eventPayload(preToolText).itemId, 'cursor-run-split:assistant-message-1')

  const startedEvents = normalizer.normalizeInteractionUpdate(asInteractionUpdate({
    type: 'tool-call-started',
    callId: 'call-edit',
    toolCall: {
      type: 'edit',
      args: {
        path: '/tmp/app.ts',
      },
    },
  }))
  assert.deepEqual(startedEvents.map((event) => event.kind), ['message.completed', 'tool.started'])
  assert.equal(eventPayload(startedEvents).text, 'Before editing.')
  assert.equal(eventPayload(startedEvents).itemId, 'cursor-run-split:assistant-message-1')

  const completedEvents = normalizer.normalizeInteractionUpdate(asInteractionUpdate({
    type: 'tool-call-completed',
    callId: 'call-edit',
    toolCall: {
      type: 'edit',
      args: {
        path: '/tmp/app.ts',
      },
      result: {
        status: 'success',
        value: {
          path: '/tmp/app.ts',
          diffString: '@@ -1 +1 @@',
          linesAdded: 1,
          linesRemoved: 1,
        },
      },
    },
  }))
  assert.deepEqual(completedEvents.map((event) => event.kind), ['tool.completed', 'file.patch.updated'])

  const postToolText = normalizer.normalizeInteractionUpdate(asInteractionUpdate({
    type: 'text-delta',
    text: 'After editing.',
  }))
  assert.equal(postToolText[0]?.kind, 'message.delta')
  assert.equal(eventPayload(postToolText).itemId, 'cursor-run-split:assistant-message-2')

  const endedEvents = normalizer.normalizeInteractionUpdate(asInteractionUpdate({
    type: 'turn-ended',
  }))
  assert.deepEqual(endedEvents.map((event) => event.kind), ['message.completed'])
  assert.equal(eventPayload(endedEvents).text, 'After editing.')
  assert.equal(eventPayload(endedEvents).itemId, 'cursor-run-split:assistant-message-2')
})

test('cursor catalog declares ask mode unsupported; selector options grey it with the reason', async () => {
  // @cursor/sdk has no interactive approval round-trip — escalations are
  // denied headlessly, so 'Ask every time' cannot be honored. The catalog
  // declares it; the composer branches only on the declaration.
  const catalog = createCursorAgentModelCatalog()
  assert.deepEqual(catalog.permissions, { unsupportedModes: ['ask'] })

  const { permissionOptionsForRuntimeProvider } = await import(
    '../../src/renderer/features/chat/runtime/permission-options.tsx'
  )
  const cursorOptions = permissionOptionsForRuntimeProvider(CURSOR_AGENT_PROVIDER_ID)
  const ask = cursorOptions.find((option) => option.id === 'ask')
  assert.equal(ask?.disabled, true)
  assert.equal(
    ask?.disabledReason,
    'Cursor SDK does not support this mode. Switch to default permissions or auto approve to get started.',
  )
  for (const id of ['default', 'auto-approve', 'bypass']) {
    const option = cursorOptions.find((entry) => entry.id === id)
    assert.equal(option?.disabled, undefined, `${id} stays enabled for cursor`)
  }

  // Harnesses with no declaration keep the untouched shared options.
  const claudeOptions = permissionOptionsForRuntimeProvider('claude-code')
  assert.ok(claudeOptions.every((option) => !option.disabled))
})

test('runtime selection preserves shared permissions and clamps Cursor at execution', async () => {
  // Persisted state keeps the user's shared choice so switching away from
  // Cursor can restore it. The execution copy still protects the harness
  // from modes it cannot honor.
  const { resolveBrowserShellRuntimeSelection, runtimeSelectionForProviderExecution } = await import(
    '../../src/renderer/features/chat/runtime/browser-shell-runtime-selection.ts'
  )
  const cursorSelection = resolveBrowserShellRuntimeSelection({
    patch: {
      provider: CURSOR_AGENT_PROVIDER_ID,
      model: CURSOR_AGENT_DEFAULT_RUNTIME_MODEL_ID,
      permissionMode: 'ask',
    },
  })
  assert.equal(cursorSelection.permissionMode, 'ask', 'persisted state keeps the shared choice')
  assert.equal(
    runtimeSelectionForProviderExecution(cursorSelection).permissionMode,
    'default',
    'Cursor execution clamps ask to default',
  )

  const claudeSelection = resolveBrowserShellRuntimeSelection({
    patch: { provider: 'claude-code', model: 'claude-code/claude-fable-5', permissionMode: 'ask' },
  })
  assert.equal(claudeSelection.permissionMode, 'ask', 'claude keeps ask — no declaration')
})

test('cursor chat surfaces consume catalog-owned composer controls', async () => {
  const source = await readFile(INTERNAL_CHAT_PAGE_PATH, 'utf8')
  assert.match(source, /const showIntelligence = shouldShowIntelligenceControlForRuntimeModel\(runtime\.model\)/)
  assert.match(source, /const showSpeed = speedOptions\.some\(\(option\) => option\.id === 'fast'\)/)
  assert.doesNotMatch(source, /CURSOR_AGENT_PROVIDER_ID/)
})

test('cursor harness runner is safe to import in the external worker process', async () => {
  const source = await readFile(CURSOR_AGENT_RUNNER_PATH, 'utf8')
  assert.doesNotMatch(source, /from ['"]electron['"]/)
  assert.match(source, /RADIUS_USER_DATA_PATH/)
})

test('cursor user messages include file mentions and selected skill instructions', async () => {
  const { buildCursorUserMessage } = await import('../../src/main/lib/cursor/cursor-agent-runner.ts')
  const root = await mkdtemp(join(tmpdir(), 'radius-cursor-selected-skill-'))
  const skillPath = join(root, 'SKILL.md')
  await writeFile(skillPath, [
    '---',
    'name: review',
    'description: Review code carefully.',
    '---',
    'Check the error path before approving.',
  ].join('\n'), 'utf8')

  try {
    const message = await buildCursorUserMessage({
      request: {
        messages: [{ role: 'user', parts: [{ type: 'text', text: 'Inspect this.' }] }],
        mentionContexts: [
          { kind: 'file', path: '/workspace/src/send.ts', label: 'send.ts' },
          { kind: 'browser-tab', path: 'browser-tab', label: 'Docs' },
          { kind: 'skill', path: skillPath, label: 'review' },
        ],
      },
    } as unknown as import('../../src/shared/chat/contracts.ts').BrowserShellChatStartRequest)

    assert.match(message.text, /- File: send\.ts \(\/workspace\/src\/send\.ts\)/)
    assert.match(message.text, /\[Selected Skill Context\]/)
    assert.match(message.text, /## \/review/)
    assert.match(message.text, /Check the error path before approving\./)
    assert.doesNotMatch(message.text, /browser-tab/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('cursor user messages materialize inline pasted files before referencing them', async () => {
  const { buildCursorUserMessage } = await import('../../src/main/lib/cursor/cursor-agent-runner.ts')
  const pastedText = 'Cursor must be able to read this inline attachment.'
  const message = await buildCursorUserMessage({
    request: {
      messages: [{ role: 'user', parts: [{ type: 'text', text: 'Inspect this.' }] }],
      attachments: [{
        id: `cursor-paste-${Date.now()}`,
        source: 'paste',
        attachmentKind: 'text',
        originalName: 'pasted-text.txt',
        mimeType: 'text/plain',
        size: Buffer.byteLength(pastedText),
        createdAt: Date.now(),
        dataUrl: `data:text/plain;base64,${Buffer.from(pastedText).toString('base64')}`,
      }],
    },
  } as unknown as import('../../src/shared/chat/contracts.ts').BrowserShellChatStartRequest)

  const referenced = /- File: pasted-text\.txt \(([^)]+)\)/.exec(message.text)
  assert.ok(referenced?.[1])
  try {
    assert.equal(await readFile(referenced[1], 'utf8'), pastedText)
    assert.match(message.text, /\[Attached Files\]/)
  } finally {
    await rm(dirname(referenced[1]), { recursive: true, force: true })
  }
})

test('cursor auto-review follows the session permission mode', async () => {
  // autoReview: true selects the SDK's classifier-backed allowlist approval
  // mode, which rejects unclassified shell commands — under auto-approve or
  // bypass the run must be unrestricted instead of silently rejecting tools.
  const { cursorAutoReview } = await import('../../src/main/lib/cursor/cursor-agent-runner.ts')
  assert.equal(cursorAutoReview('bypass'), false)
  assert.equal(cursorAutoReview('auto-approve'), false)
  assert.equal(cursorAutoReview('ask'), true)
  assert.equal(cursorAutoReview('default'), true)
  assert.equal(cursorAutoReview(undefined), true)
  // The runner must wire it from the request instead of hardcoding true.
  const source = await readFile(CURSOR_AGENT_RUNNER_PATH, 'utf8')
  assert.match(source, /autoReview: cursorAutoReview\(args\.request\.context\.runtime\.permissionMode\)/)
})

test('cursor steer throws instead of dropping the message', async () => {
  // turn.steer contract: Cursor has no steer API, so the runner must throw —
  // the chat turn service then re-delivers the message as the next turn. The
  // old behavior swallowed the text behind a "send a follow-up" notice.
  const { steerCursorAgentRun } = await import('../../src/main/lib/cursor/cursor-agent-runner.ts')
  assert.throws(
    () => steerCursorAgentRun('cursor-steer-request-without-active-run'),
    /does not support steering/,
  )
})

test('cursor normalizer settles never-completed tools at turn end', () => {
  // @cursor/sdk 1.0.22 omits completion frames for the parent agent's plain
  // tools when a turn also runs subagents — without settlement those rows
  // shimmer as `started` forever (bare group headers, stuck lines).
  const normalizer = new CursorCanonicalEventNormalizer('cursor-run-settle')

  // Two tools start (update path + stream path); only one completes.
  normalizer.normalizeInteractionUpdate(asInteractionUpdate({
    type: 'tool-call-started',
    callId: 'call-read',
    toolCall: { type: 'read', args: { path: '/tmp/README.md' } },
  }))
  normalizer.normalizeStreamMessage({
    type: 'tool_call',
    call_id: 'call-glob',
    name: 'glob',
    status: 'running',
    args: { pattern: '**/*.ts' },
  } as unknown as SDKMessage)
  normalizer.normalizeInteractionUpdate(asInteractionUpdate({
    type: 'tool-call-completed',
    callId: 'call-read',
    toolCall: { type: 'read', args: { path: '/tmp/README.md' }, result: { status: 'success', value: {} } },
  }))

  const endEvents = normalizer.normalizeInteractionUpdate(asInteractionUpdate({ type: 'turn-ended' }))
  const settled = endEvents.filter((event) => event.kind === 'tool.completed')
  assert.equal(settled.length, 1, 'only the never-completed tool settles')
  const payload = eventPayload(settled)
  assert.equal(payload.toolId, 'call-glob')
  assert.equal(payload.toolName, 'glob')
  assert.equal(String(payload.label), 'Searched files')
  assert.equal(asRecord(payload.tool).kind, 'search')
  // The SDK gave no outcome signal, so the journal must not fabricate one.
  assert.equal('result' in payload, false, 'settlement fabricates no result payload')

  // Settlement is idempotent: a second turn-ended settles nothing.
  const again = normalizer.normalizeInteractionUpdate(asInteractionUpdate({ type: 'turn-ended' }))
  assert.equal(again.filter((event) => event.kind === 'tool.completed').length, 0)
})

test('settled file tools still emit file.patch.updated for turn diffs', () => {
  // A write whose completion frame never arrives must not vanish from
  // Last-turn diffs — the args carry the path and full content.
  const normalizer = new CursorCanonicalEventNormalizer('cursor-run-settle-write')
  normalizer.normalizeInteractionUpdate(asInteractionUpdate({
    type: 'tool-call-started',
    callId: 'call-write',
    toolCall: { type: 'write', args: { path: '/tmp/motto.html', fileText: '<html>\n</html>' } },
  }))

  const endEvents = normalizer.normalizeInteractionUpdate(asInteractionUpdate({ type: 'turn-ended' }))
  const completed = endEvents.filter((event) => event.kind === 'tool.completed')
  assert.equal(completed.length, 1)
  const patches = endEvents.filter((event) => event.kind === 'file.patch.updated')
  assert.equal(patches.length, 1, 'settled write emits a patch event')
  const patchPayload = eventPayload(patches)
  assert.equal(patchPayload.toolId, 'call-write')
  const file = asRecord(patchPayload.file)
  assert.equal(file.path, '/tmp/motto.html')
  assert.equal(file.afterFullFileContent, '<html>\n</html>')
  assert.equal(file.linesAdded, 2)
})
