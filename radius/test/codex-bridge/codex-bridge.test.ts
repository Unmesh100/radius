import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { openAgentChatDatabase } from '../../src/main/lib/chat/chat-sqlite.ts'
import { BUNDLED_AGENT_HARNESS_EXTENSIONS } from '../../src/main/extensions/agent-harnesses/bundled.ts'
import {
  codexAgentHarnessExtensionModule,
} from '../../src/main/extensions/agent-harnesses/codex/index.ts'
import {
  agentHarnessManifestSourceLabel as codexAgentHarnessManifestSourceLabel,
  agentHarnessManifestYaml as codexAgentHarnessManifestYaml,
} from '../../src/main/extensions/agent-harnesses/codex/manifest.generated.ts'
import {
  AGENT_HARNESS_DEV_MODE_ENV,
  AGENT_HARNESS_EXTENSION_DIRS_ENV,
  createExternalAgentHarnessExtensionDescriptor,
  discoverExternalAgentHarnessExtensionDescriptors,
  loadBundledAgentHarnessExtensions,
  parseAgentHarnessManifest,
  readAgentHarnessManifestFile,
} from '../../src/main/lib/agent-runtime/extensions/loader.ts'
// Namespace import + unwrap: chat-core value imports only link reliably via
// subpath + CJS default-interop unwrapping under the node:test tsx loader.
import * as canonicalEventGrammarModule from '@inspector/chat-core/agent/canonical-event-grammar'
import { createRuntimeManagedAgentExtensionRegistry } from '../../src/main/lib/agent-runtime/extensions/registry.ts'
import {
  codexVendorTriple,
  CodexAppServerClient,
  requireCodexAppServerCommand,
  resolveBundledCodexPath,
  resolveCodexAppServerCommand,
} from '../../src/main/lib/codex/app-server-client.ts'
import {
  codexDynamicToolsFromDefinitions,
  handleCodexDynamicToolCall,
} from '../../src/main/lib/codex/dynamic-tools.ts'
import { CodexBridgeThreadStore } from '../../src/main/lib/codex/thread-map.ts'
import { resolveCodexBridgeNativeConfigForRequest } from '../../src/main/lib/codex/native-config.ts'
import {
  createCodexRuntimeConfiguration,
  createCodexRuntimeExtension,
} from '../../src/main/lib/codex/codex-runtime-extension.ts'
import { CodexCanonicalEventNormalizer } from '../../src/main/lib/codex/codex-canonical-events.ts'
import { getRuntimeManagedAgentExtensionForProvider } from '../../src/main/lib/agent-runtime/extensions/service.ts'
import {
  awaitPermissionDecision,
  resolvePermissionReply,
} from '../../src/main/lib/agent-runtime/permission-router.ts'
import {
  abortCodexBridgeRun,
  buildCodexTurnInput,
  codexSkillExtraRoots,
  handleCodexUserInputRequest,
  runCodexBridgeChat,
  steerCodexBridgeRun,
} from '../../src/main/lib/codex/codex-bridge-runner.ts'
import {
  CODEX_BRIDGE_API_KEY_CREDENTIAL_SOURCE,
  CODEX_BRIDGE_CHATGPT_CREDENTIAL_SOURCE,
  CODEX_BRIDGE_CONFIGURED_RUNTIME_MODEL_ID,
  CODEX_BRIDGE_CONFIG_CREDENTIAL_SOURCE,
  CODEX_BRIDGE_DEFAULT_RUNTIME_MODEL_ID,
  CODEX_BRIDGE_PRIORITY_SERVICE_TIER,
  codexModelFromRuntimeModel,
  parseCodexBridgeRuntimeModel,
} from '../../src/shared/codex/codex-bridge-runtime.ts'
import type { ToolDefinition } from '../../src/main/lib/pi/runtime-extension/types.ts'
import type { BrowserShellChatEndPayload, BrowserShellChatStartRequest } from '../../src/shared/chat/contracts.ts'
import { buildHarnessFailureReport } from '../../src/main/lib/observability/agent-harness-failure-data.ts'

type CanonicalEventGrammarModule = typeof import('@inspector/chat-core/agent/canonical-event-grammar')

function unwrapModuleNamespace<T extends object>(module: T): T {
  const defaultExport = Reflect.get(module, 'default')
  return defaultExport && typeof defaultExport === 'object' ? defaultExport as T : module
}

const { canonicalEventGrammarErrors, validateCanonicalEventStream } =
  unwrapModuleNamespace(canonicalEventGrammarModule) as CanonicalEventGrammarModule

test('Codex product skill paths collapse into native extra skill roots', () => {
  assert.deepEqual(codexSkillExtraRoots([
    '/opt/radius/assets/default-skills/radius-introduction/SKILL.md',
    '/opt/radius/assets/default-skills/radius-cli/SKILL.md',
    '/Users/test/.codex/skills/radius-project-settings/SKILL.md',
  ]), [
    '/opt/radius/assets/default-skills/radius-introduction',
    '/opt/radius/assets/default-skills/radius-cli',
    '/Users/test/.codex/skills/radius-project-settings',
  ])
})

const CODEX_AGENT_HARNESS_MANIFEST_PATH = fileURLToPath(
  new URL('../../src/main/extensions/agent-harnesses/codex/manifest.yaml', import.meta.url),
)
const CODEX_BRIDGE_RUNNER_PATH = fileURLToPath(
  new URL('../../src/main/lib/codex/codex-bridge-runner.ts', import.meta.url),
)
const CODEX_HARNESS_INDEX_PATH = fileURLToPath(
  new URL('../../src/main/extensions/agent-harnesses/codex/index.ts', import.meta.url),
)
const CODEX_ACCOUNT_LOGIN_PATH = fileURLToPath(
  new URL('../../src/main/lib/codex/account-login.ts', import.meta.url),
)

function testCodexExecutableName(): string {
  return process.platform === 'win32' ? 'codex.exe' : 'codex'
}

async function writeFakeBundledCodex(
  root: string,
  source: string,
): Promise<{ resourcesPath: string; platform: NodeJS.Platform; arch: string }> {
  const resourcesPath = join(root, 'resources')
  const vendorTriple = codexVendorTriple(process.platform, process.arch)
  assert.ok(vendorTriple)
  const binaryPath = join(
    resourcesPath,
    'codex',
    `${process.platform}-${process.arch}`,
    'vendor',
    vendorTriple,
    'bin',
    testCodexExecutableName(),
  )
  await mkdir(dirname(binaryPath), { recursive: true })
  await writeFile(binaryPath, `#!/usr/bin/env node\n${source}`, { mode: 0o755 })
  await chmod(binaryPath, 0o755)
  return {
    resourcesPath,
    platform: process.platform,
    arch: process.arch,
  }
}

function useProcessResourcesPath(resourcesPath: string): () => void {
  const electronProcess = process as NodeJS.Process & { resourcesPath?: string }
  const descriptor = Object.getOwnPropertyDescriptor(process, 'resourcesPath')
  Object.defineProperty(process, 'resourcesPath', {
    configurable: true,
    value: resourcesPath,
  })
  return () => {
    if (descriptor) {
      Object.defineProperty(process, 'resourcesPath', descriptor)
    } else {
      delete electronProcess.resourcesPath
    }
  }
}

test('codex app-server command resolves staged package and dev resources, never ambient user Codex', () => {
  const resourcesPath = '/Applications/Radius.app/Contents/Resources'
  const bundledPath = join(
    resourcesPath,
    'codex',
    'darwin-arm64',
    'vendor',
    'aarch64-apple-darwin',
    'bin',
    'codex',
  )
  const devRadiusRoot = '/Users/example/inspector-monorepo/radius'
  const devPath = join(
    devRadiusRoot,
    'resources',
    'codex',
    'darwin-arm64',
    'vendor',
    'aarch64-apple-darwin',
    'bin',
    'codex',
  )
  const repoRootDevPath = join(
    '/Users/example/inspector-monorepo',
    'radius',
    'resources',
    'codex',
    'darwin-arm64',
    'vendor',
    'aarch64-apple-darwin',
    'bin',
    'codex',
  )
  const binaryRuntime = {
    resourcesPath,
    platform: 'darwin' as const,
    arch: 'arm64',
    existsSync: (candidate: string) => candidate === bundledPath,
  }
  const originalRadiusCodexPath = process.env.RADIUS_CODEX_PATH
  const originalCodexPath = process.env.CODEX_PATH
  try {
    process.env.RADIUS_CODEX_PATH = '/tmp/radius-codex-override'
    process.env.CODEX_PATH = '/tmp/user-codex'
    assert.equal(resolveBundledCodexPath(binaryRuntime), bundledPath)
    assert.equal(resolveCodexAppServerCommand(binaryRuntime), bundledPath)
    assert.equal(resolveCodexAppServerCommand({
      resourcesPath: '/Applications/Electron.app/Contents/Resources',
      cwd: devRadiusRoot,
      platform: 'darwin' as const,
      arch: 'arm64',
      existsSync: (candidate: string) => candidate === devPath,
    }), devPath)
    assert.equal(resolveCodexAppServerCommand({
      resourcesPath: '/Applications/Electron.app/Contents/Resources',
      cwd: '/Users/example/inspector-monorepo',
      platform: 'darwin' as const,
      arch: 'arm64',
      existsSync: (candidate: string) => candidate === repoRootDevPath,
    }), repoRootDevPath)
    assert.equal(resolveCodexAppServerCommand({ existsSync: () => false }), null)
    assert.throws(
      () => requireCodexAppServerCommand({ existsSync: () => false }),
      /Codex app-server is not installed/,
    )
  } finally {
    if (originalRadiusCodexPath === undefined) delete process.env.RADIUS_CODEX_PATH
    else process.env.RADIUS_CODEX_PATH = originalRadiusCodexPath
    if (originalCodexPath === undefined) delete process.env.CODEX_PATH
    else process.env.CODEX_PATH = originalCodexPath
  }
})

test('codex agent harness manifest parses from source yaml and packaged copy', async () => {
  const sourceYaml = await readFile(CODEX_AGENT_HARNESS_MANIFEST_PATH, 'utf8')
  const sourceManifest = parseAgentHarnessManifest(sourceYaml, CODEX_AGENT_HARNESS_MANIFEST_PATH)
  const packagedManifest = parseAgentHarnessManifest(codexAgentHarnessManifestYaml, 'packaged-codex-manifest')
  assert.deepEqual(sourceManifest, packagedManifest)
  assert.deepEqual(readAgentHarnessManifestFile(CODEX_AGENT_HARNESS_MANIFEST_PATH), sourceManifest)
  assert.equal(sourceManifest.id, 'codex')
  assert.equal(sourceManifest.runtime.provider, 'codex-bridge')
  assert.equal(sourceManifest.runtime.rawAdapter, 'codex')
  assert.ok(sourceManifest.capabilities?.includes('questions.radius-ui'))
  assert.equal(sourceManifest.binaries?.[0]?.versionSource, 'resources/agent-binaries.yaml#agents.codex.version')
  assert.equal(codexAgentHarnessManifestSourceLabel, 'src/main/extensions/agent-harnesses/codex/manifest.yaml')
  assert.equal(BUNDLED_AGENT_HARNESS_EXTENSIONS[0]?.manifestYaml, codexAgentHarnessManifestYaml)
  assert.equal(BUNDLED_AGENT_HARNESS_EXTENSIONS[0]?.sourceLabel, codexAgentHarnessManifestSourceLabel)
})

test('bundled agent harness loader activates manifest-backed extensions', () => {
  const hostLogs: string[] = []
  const extensions = loadBundledAgentHarnessExtensions([
    {
      manifestYaml: codexAgentHarnessManifestYaml,
      module: codexAgentHarnessExtensionModule,
      sourceLabel: 'codex-test-manifest',
    },
  ], {
    hostOptions: {
      log: (level, message) => hostLogs.push(`${level}:${message}`),
    },
  })

  assert.equal(extensions.length, 1)
  assert.equal(extensions[0]?.id, 'codex')
  assert.equal(extensions[0]?.provider, 'codex-bridge')
  assert.equal(extensions[0]?.rawAdapter, 'codex')
  assert.equal(extensions[0]?.metadata?.label, 'Codex Harness')
  assert.ok(hostLogs.some((line) => line.includes('Activating Codex agent harness extension.')))
})

test('bundled agent harness loader rejects extensions that do not match their manifest', () => {
  assert.throws(
    () => loadBundledAgentHarnessExtensions([
      {
        manifestYaml: codexAgentHarnessManifestYaml,
        sourceLabel: 'bad-codex-test-manifest',
        module: {
          activate: () => ({
            id: 'wrong-codex',
            provider: 'codex-bridge',
            rawAdapter: 'codex',
            turn: {
              start: async () => {},
              abort: () => {},
            },
          }),
        },
      },
    ]),
    /mismatched id wrong-codex/,
  )
})

test('codex agent harness activation enforces declared capabilities', () => {
  const manifestWithoutBrowserTools = codexAgentHarnessManifestYaml.replace(
    '  - browser.dynamic-tools\n',
    '',
  )
  assert.throws(
    () => loadBundledAgentHarnessExtensions([
      {
        manifestYaml: manifestWithoutBrowserTools,
        module: codexAgentHarnessExtensionModule,
        sourceLabel: 'codex-missing-capability-test-manifest',
      },
    ]),
    /requires undeclared capability browser\.dynamic-tools/,
  )
})

test('external agent harness descriptors are discoverable only in dev mode and require a process host', () => {
  assert.throws(
    () => discoverExternalAgentHarnessExtensionDescriptors({
      env: {
        [AGENT_HARNESS_EXTENSION_DIRS_ENV]: '/tmp/radius-dev-codex-extension',
      },
      readFile: () => codexAgentHarnessManifestYaml,
    }),
    /require signed loading or RADIUS_AGENT_HARNESS_DEV_MODE=1/,
  )

  const descriptors = discoverExternalAgentHarnessExtensionDescriptors({
    env: {
      [AGENT_HARNESS_DEV_MODE_ENV]: '1',
      [AGENT_HARNESS_EXTENSION_DIRS_ENV]: '/tmp/radius-dev-codex-extension',
    },
    readFile: (path) => {
      assert.equal(path, '/tmp/radius-dev-codex-extension/manifest.yaml')
      return codexAgentHarnessManifestYaml
    },
  })

  assert.equal(descriptors.length, 1)
  assert.equal(descriptors[0]?.manifest.id, 'codex')
  assert.equal(descriptors[0]?.trustLevel, 'dev')
  assert.equal(descriptors[0]?.activationMode, 'external-process-required')
})

test('external agent harness descriptor parses signed manifests without main-process activation', () => {
  const descriptor = createExternalAgentHarnessExtensionDescriptor({
    manifestYaml: codexAgentHarnessManifestYaml,
    manifestPath: '/tmp/codex/manifest.yaml',
    sourceLabel: '/tmp/codex/manifest.yaml',
    trustLevel: 'signed',
  })
  assert.equal(descriptor.manifest.id, 'codex')
  assert.equal(descriptor.trustLevel, 'signed')
  assert.equal(descriptor.activationMode, 'external-process-required')
})

test('runtime managed extension registry supports unload and reload semantics', () => {
  const extension = createCodexRuntimeExtension()
  const registry = createRuntimeManagedAgentExtensionRegistry([extension])
  assert.equal(registry.getByProvider('codex-bridge')?.id, 'codex')
  assert.equal(registry.unregisterExtension('codex')?.provider, 'codex-bridge')
  assert.equal(registry.getByProvider('codex-bridge'), null)

  registry.replaceAll([extension])
  assert.equal(registry.getByProvider('codex-bridge')?.id, 'codex')
  assert.equal(registry.unregisterProvider('codex-bridge')?.id, 'codex')
  assert.equal(registry.list().length, 0)
})

test('codex bridge is exposed through the runtime managed extension envelope', async () => {
  const registryExtension = getRuntimeManagedAgentExtensionForProvider('codex-bridge')
  assert.equal(registryExtension?.id, 'codex')
  assert.equal(registryExtension?.provider, 'codex-bridge')
  assert.equal(registryExtension?.rawAdapter, 'codex')

  const calls: string[] = []
  const extension = createCodexRuntimeExtension({
    startTurn: async (input) => {
      calls.push(`start:${input.requestId}:${input.chatId}`)
      input.sink.end({ ok: true })
    },
    abortTurn: (requestId) => {
      calls.push(`abort:${requestId}`)
    },
    steerTurn: (input) => {
      calls.push(`steer:${input.requestId}:${input.message}`)
    },
    getAuthStatus: async () => ({
      connected: true,
      credentialSource: 'auth-file',
      credentialType: 'oauth',
      description: 'Codex will read auth.json and config.toml from your Codex home.',
      providerLabel: 'openai',
      authLabel: 'Codex OAuth',
    }),
    saveApiKey: async () => {},
    runLogin: async () => {},
    openConfig: async () => {},
  })

  await extension.turn.start({
    requestId: 'request-1',
    chatId: 'chat-1',
    cwd: '/tmp/project',
    request: {
      requestId: 'request-1',
      conversationId: 'conversation-1',
      sessionId: 'chat-1',
      context: {
        identity: {
          browserTabId: 1,
          conversationId: 'conversation-1',
          sessionId: 'chat-1',
          scopeId: 'scope-1',
          persistenceRootPath: '/tmp/persist',
        },
        runtime: {
          provider: 'codex-bridge',
          model: 'codex-bridge/default',
          intelligenceLevel: 'medium',
          speed: 'standard',
          agentExecutionMode: 'project',
        },
        openBrowserTabs: [],
      },
      request: {
        scopeId: 'scope-1',
        messages: [],
      },
    },
    sink: {
      emitEvent: () => {},
      authFallback: () => {},
      end: (payload) => calls.push(`end:${payload.ok}`),
    },
  })
  await extension.turn.steer?.({ requestId: 'request-1', message: 'keep going' })
  await extension.turn.abort({ requestId: 'request-1' })

  assert.deepEqual(calls, [
    'start:request-1:chat-1',
    'end:true',
    'steer:request-1:keep going',
    'abort:request-1',
  ])
})

test('codex plan responses keep continuation semantics inside the harness extension', () => {
  const plan = createCodexRuntimeExtension().plan
  assert.ok(plan)
  assert.deepEqual(plan.respond({
    proposalId: 'plan-1',
    requestId: 'request-1',
    conversationId: 'conversation-1',
    provider: 'codex-bridge',
    actionId: 'implement',
    markdown: '# Original',
    editedMarkdown: '# Edited',
  }), {
    ok: true,
    resolution: 'accepted',
    continuation: {
      kind: 'next-turn',
      chatMode: 'agent',
      message: 'Implement this approved plan:\n\n# Edited',
    },
  })
  const revision = plan.respond({
    proposalId: 'plan-1',
    requestId: 'request-1',
    conversationId: 'conversation-1',
    provider: 'codex-bridge',
    actionId: 'revise',
    markdown: '# Original',
    editedMarkdown: '# Edited',
    guidance: 'Add tests.',
  })
  assert.equal(revision.resolution, 'revision-requested')
  assert.equal(revision.continuation.kind, 'next-turn')
  assert.match(revision.continuation.kind === 'next-turn' ? revision.continuation.message : '', /# Edited/)
  assert.match(revision.continuation.kind === 'next-turn' ? revision.continuation.message : '', /Add tests\./)
})

test('codex extension relays permission and question replies into its own process router', async () => {
  const pending = awaitPermissionDecision({
    requestId: 'request-extension-question',
    permissionId: 'permission-extension-question',
    decisions: [{ id: 'allow_once', label: 'Submit answers' }],
  })
  const permissions = createCodexRuntimeExtension().permissions
  assert.ok(permissions)
  assert.equal(await permissions.respond({
    requestId: 'request-extension-question',
    permissionId: 'permission-extension-question',
    decision: 'allow_once',
    answers: { layout: 'Editorial' },
  }), true)
  assert.deepEqual(await pending, {
    decision: 'allow_once',
    guidance: undefined,
    answers: { layout: 'Editorial' },
  })
})

test('codex runtime extension owns settings status, actions, and API key submit semantics', async () => {
  const savedApiKeys: string[] = []
  const executedActions: string[] = []
  const loginSignals: Array<AbortSignal | undefined> = []
  const extension = createCodexRuntimeExtension({
    startTurn: async () => {},
    abortTurn: () => {},
    steerTurn: () => {},
    getAuthStatus: async () => ({
      connected: false,
      credentialSource: 'none',
      credentialType: 'none',
      description: 'Create config.toml or run codex login to set up your Codex harness.',
      providerLabel: 'openai',
      authLabel: 'Needs login',
    }),
    saveApiKey: async (apiKey) => {
      savedApiKeys.push(apiKey)
    },
    runLogin: async (setupLaneId, signal) => {
      executedActions.push(`codex.login:${setupLaneId ?? ''}`)
      loginSignals.push(signal)
    },
    openConfig: async (target, setupLaneId) => {
      executedActions.push(`open:${target}:${setupLaneId ?? ''}`)
    },
  })
  const settings = extension.settings
  assert.ok(settings)
  assert.ok(settings.submit)
  assert.ok(settings.execute)
  const auth = extension.auth
  assert.ok(auth)
  assert.ok(auth.saveApiKey)

  assert.deepEqual(await settings.status?.({ setupLaneId: 'codex-cli' }), {
    connected: false,
    credentialSource: 'none',
    credentialType: 'none',
    description: 'Create config.toml or run codex login to set up your Codex harness.',
    providerLabel: 'openai',
    authLabel: 'Needs login',
  })
  assert.deepEqual(await settings.status?.({ setupLaneId: 'codex-api-key' }), {
    connected: false,
    credentialSource: 'none',
    credentialType: 'api-key',
    description: 'Save an API key for Codex',
    providerLabel: 'openai',
    authLabel: 'Not configured',
  })

  await settings.submit!({
    setupLaneId: 'codex-api-key',
    values: { apiKey: '  sk-test-codex-key  ' },
  })
  assert.deepEqual(savedApiKeys, ['sk-test-codex-key'])
  await assert.rejects(
    async () => {
      await settings.submit!({
        setupLaneId: 'codex-cli',
        values: { apiKey: 'sk-test-codex-key' },
      })
    },
    /Codex only supports API key submission from the API key setup lane\./,
  )
  const loginController = new AbortController()
  await settings.execute!({
    actionId: 'codex.login',
    setupLaneId: 'codex-cli',
    signal: loginController.signal,
  })
  await settings.execute!({ actionId: 'codex.openConfig' })
  await settings.execute!({ actionId: 'codex.openActiveConfig', setupLaneId: 'codex-cli' })
  await settings.execute!({ actionId: 'codex.openIsolatedConfig', setupLaneId: 'codex-api-key' })
  await settings.execute!({ actionId: 'codex.openAuth', setupLaneId: 'codex-cli' })
  await settings.execute!({ actionId: 'codex.openHome', setupLaneId: 'codex-native-config' })
  assert.deepEqual(executedActions, [
    'codex.login:codex-cli',
    'open:config-file:codex-cli',
    'open:config-file:codex-cli',
    'open:config-file:codex-api-key',
    'open:auth-file:codex-cli',
    'open:home:codex-native-config',
  ])
  assert.deepEqual(loginSignals, [loginController.signal])

  await auth.saveApiKey({
    setupLaneId: 'codex-api-key',
    apiKey: 'sk-wrapper-key',
  })
  assert.deepEqual(savedApiKeys, ['sk-test-codex-key', 'sk-wrapper-key'])
})

test('codex login uses app-server browser OAuth without opening a Terminal command file', async () => {
  const source = await readFile(CODEX_HARNESS_INDEX_PATH, 'utf8')
  const accountLoginSource = await readFile(CODEX_ACCOUNT_LOGIN_PATH, 'utf8')

  assert.match(source, /runCodexAppServerAccountLogin/)
  assert.match(accountLoginSource, /account\/login\/start/)
  assert.match(accountLoginSource, /type: 'chatgpt'/)
  assert.match(accountLoginSource, /openUrlInDefaultBrowser/)
  assert.match(accountLoginSource, /account\/login\/completed/)
  assert.match(accountLoginSource, /account\/login\/cancel/)
  assert.match(accountLoginSource, /signal\?: AbortSignal/)
  assert.doesNotMatch(source, /runHiddenCliLogin/)
  assert.doesNotMatch(source, /Run Codex Login\.command/)
  assert.doesNotMatch(source, /openPathInDefaultApp\(scriptPath\)/)
  assert.doesNotMatch(source, /writeFile\(scriptPath/)
})

test('codex API key settings status prefers native auth file state for immediate UI refresh', async () => {
  let defaultAuthStatusReads = 0
  let apiKeyAuthStatusReads = 0
  const extension = createCodexRuntimeExtension({
    startTurn: async () => {},
    abortTurn: () => {},
    steerTurn: () => {},
    getAuthStatus: async () => {
      defaultAuthStatusReads += 1
      return {
        connected: true,
        credentialSource: 'auth-file',
        credentialType: 'oauth',
        description: 'Codex app-server reported an OAuth account.',
        providerLabel: 'openai',
        authLabel: 'Codex OAuth (user@example.test)',
      }
    },
    getApiKeyAuthStatus: async () => {
      apiKeyAuthStatusReads += 1
      return {
        connected: true,
        credentialSource: 'auth-file',
        credentialType: 'api-key',
        description: 'Codex auth.json is configured for API key auth.',
        providerLabel: 'openai',
        authLabel: 'API key',
      }
    },
    saveApiKey: async () => {},
    runLogin: async () => {},
    openConfig: async () => {},
  })

  assert.deepEqual(await extension.settings?.status?.({ setupLaneId: 'codex-api-key' }), {
    connected: true,
    credentialSource: 'auth-file',
    credentialType: 'api-key',
    description: 'Codex auth.json is configured for API key auth.',
    providerLabel: 'openai',
    authLabel: 'API key',
    canClear: true,
  })
  assert.equal(apiKeyAuthStatusReads, 1)
  assert.equal(defaultAuthStatusReads, 0)

  assert.deepEqual(await extension.settings?.status?.({ setupLaneId: 'codex-cli' }), {
    connected: true,
    credentialSource: 'auth-file',
    credentialType: 'oauth',
    description: 'Codex app-server reported an OAuth account.',
    providerLabel: 'openai',
    authLabel: 'Codex OAuth (user@example.test)',
  })
  assert.equal(defaultAuthStatusReads, 1)
})

test('Codex CLI lane accepts the native CLI auth method', async () => {
  const extension = createCodexRuntimeExtension({
    startTurn: async () => {},
    abortTurn: () => {},
    steerTurn: () => {},
    getAuthStatus: async () => ({
      connected: true,
      credentialSource: 'auth-file',
      credentialType: 'api-key',
      description: 'Codex is using auth.json API key auth.',
      providerLabel: 'openai',
      authLabel: 'API key',
    }),
    saveApiKey: async () => {},
    runLogin: async () => {},
    openConfig: async () => {},
  })

  assert.deepEqual(await extension.settings?.status?.({ setupLaneId: 'codex-cli' }), {
    connected: true,
    credentialSource: 'auth-file',
    credentialType: 'api-key',
    description: 'Codex is using auth.json API key auth.',
    providerLabel: 'openai',
    authLabel: 'API key',
  })
  assert.deepEqual(await extension.settings?.status?.({ setupLaneId: 'codex-api-key' }), {
    connected: true,
    credentialSource: 'auth-file',
    credentialType: 'api-key',
    description: 'Codex is using auth.json API key auth.',
    providerLabel: 'openai',
    authLabel: 'API key',
    canClear: true,
  })
})

test('codex app-server client handles initialize, notifications, and server requests', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'radius-codex-client-'))
  const serverPath = join(dir, 'fake-codex-app-server.mjs')
  await writeFile(serverPath, `
    import readline from 'node:readline'
    const rl = readline.createInterface({ input: process.stdin })
    let pendingClientRequestId = null
    rl.on('line', (line) => {
      const message = JSON.parse(line)
      if (message.method === 'initialize') {
        process.stdout.write(JSON.stringify({ id: message.id, result: { codexHome: '/tmp/codex-home' } }) + '\\n')
        process.stdout.write(JSON.stringify({ method: 'thread/status/changed', params: { threadId: 'thread-1', status: 'ready' } }) + '\\n')
        return
      }
      if (message.method === 'test/serverRequest') {
        pendingClientRequestId = message.id
        process.stdout.write(JSON.stringify({
          id: 'server-request-1',
          method: 'item/tool/call',
          params: { tool: 'browser_tabs', arguments: {} }
        }) + '\\n')
        return
      }
      if (message.id === 'server-request-1') {
        process.stdout.write(JSON.stringify({ id: pendingClientRequestId, result: message.result }) + '\\n')
      }
    })
  `)
  const binaryRuntime = await writeFakeBundledCodex(dir, `
    const expectedArgs = [
      'app-server',
      '--stdio',
      '--disable',
      'image_generation',
      '--enable',
      'apply_patch_streaming_events',
    ]
    if (JSON.stringify(process.argv.slice(2)) !== JSON.stringify(expectedArgs)) {
      throw new Error('unexpected app-server arguments: ' + JSON.stringify(process.argv.slice(2)))
    }
    await import(${JSON.stringify(serverPath)})
  `)
  const restoreResourcesPath = useProcessResourcesPath(binaryRuntime.resourcesPath)

  try {
    const client = new CodexAppServerClient({
      env: process.env,
    })
    const notifications: string[] = []
    const sawStatusNotification = new Promise<void>((resolve) => {
      client.on('notification', (message) => {
        if (message.method === 'thread/status/changed') resolve()
      })
    })
    client.on('notification', (message) => {
      if (message.method) notifications.push(message.method)
    })
    client.onServerRequest('item/tool/call', () => ({
      contentItems: [{ type: 'inputText', text: 'ok' }],
      success: true,
    }))
    await client.initialize('test')
    await sawStatusNotification
    assert.deepEqual(notifications, ['thread/status/changed'])
    assert.deepEqual(await client.request('test/serverRequest', {}), {
      contentItems: [{ type: 'inputText', text: 'ok' }],
      success: true,
    })
    client.close()
  } finally {
    restoreResourcesPath()
    await rm(dir, { recursive: true, force: true })
  }
})

test('codex app-server client rejects JSON-RPC errors and pending requests on exit', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'radius-codex-client-errors-'))
  const serverPath = join(dir, 'fake-codex-error-server.mjs')
  await writeFile(serverPath, `
    import readline from 'node:readline'
    const rl = readline.createInterface({ input: process.stdin })
    rl.on('line', (line) => {
      const message = JSON.parse(line)
      if (message.method === 'initialize') {
        process.stdout.write(JSON.stringify({ id: message.id, result: {} }) + '\\n')
        return
      }
      if (message.method === 'test/error') {
        process.stdout.write(JSON.stringify({ id: message.id, error: { code: -32000, message: 'boom' } }) + '\\n')
        return
      }
      if (message.method === 'test/exit') {
        setTimeout(() => process.exit(7), 0)
      }
    })
  `)
  const binaryRuntime = await writeFakeBundledCodex(dir, `
    import ${JSON.stringify(serverPath)}
  `)
  const restoreResourcesPath = useProcessResourcesPath(binaryRuntime.resourcesPath)

  try {
    const client = new CodexAppServerClient({
      env: process.env,
    })
    await client.initialize('test')
    await assert.rejects(
      () => client.request('test/error', {}),
      /Codex request test\/error failed: boom/,
    )
    await assert.rejects(
      () => client.request('test/exit', {}),
      /Codex app-server exited with code 7/,
    )
    client.close()
  } finally {
    restoreResourcesPath()
    await rm(dir, { recursive: true, force: true })
  }
})

test('codex client bounds exit draining plus diagnostics when a descendant retains stderr', { timeout: 10000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'radius-codex-exit-drain-'))
  const runtime = await writeFakeBundledCodex(dir, `
    const { spawn } = await import('node:child_process')
    const { writeSync } = await import('node:fs')
    spawn(process.execPath, ['-e', 'setTimeout(() => {}, 4500)'], { stdio: ['ignore', 'ignore', 2] })
    writeSync(2, 'Error: failed to initialize sqlite state runtime under /tmp/example: failed to initialize state runtime at /tmp/example\\n')
    process.exit(1)
  `)
  const restore = useProcessResourcesPath(runtime.resourcesPath)
  const client = new CodexAppServerClient()
  let exits = 0
  client.on('exit', (_code, _signal, failure) => {
    exits += 1
    assert.equal(failure.failureCode, 'sqlite_state_init_failed')
  })
  try {
    const started = Date.now()
    await assert.rejects(client.initialize(), /exited with code 1/)
    // The 1s pipe drain and 1.5s snapshot deadline both precede RPC rejection.
    assert.ok(Date.now() - started < 3500, 'bounded drain and diagnostics should finish before the inherited pipe closes')
    assert.equal(exits, 1)
    // A later close event must not report the same exit a second time.
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, started + 5000 - Date.now())))
    assert.equal(exits, 1)
  } finally {
    client.close()
    restore()
    await rm(dir, { recursive: true, force: true })
  }
})

test('codex dynamic tools convert definitions and tool results to app-server content items', async () => {
  const capturedResults: unknown[] = []
  const definition: ToolDefinition = {
    name: 'browser_tabs',
    label: 'Browser tabs',
    description: 'List tabs',
    parameters: { type: 'object', properties: {} },
    prepareArguments: () => ({}),
    execute: async () => ({
      content: [
        { type: 'text', text: 'tabs listed' },
        { type: 'image', mimeType: 'image/png', data: 'abc123' },
      ],
      details: {
        tab: {
          id: 7,
          url: 'https://canvas.example.edu/courses/1',
          title: 'Assignment',
          favicon: 'https://canvas.example.edu/favicon.ico',
        },
        visibleDom: { nodes: Array.from({ length: 100 }, (_, index) => ({ index })) },
      },
    }),
  }

  assert.deepEqual(codexDynamicToolsFromDefinitions([definition]), [{
    type: 'function',
    name: 'browser_tabs',
    description: 'List tabs',
    inputSchema: { type: 'object', properties: {} },
  }])

  assert.deepEqual(await handleCodexDynamicToolCall({
    params: { tool: 'browser_tabs', callId: 'call-1', arguments: {} },
    definitions: [definition],
    planMode: false,
    onResult: (metadata) => capturedResults.push(metadata),
  }), {
    success: true,
    contentItems: [
      { type: 'inputText', text: 'tabs listed' },
      { type: 'inputImage', imageUrl: 'data:image/png;base64,abc123' },
    ],
  })
  assert.deepEqual(capturedResults, [{
    callId: 'call-1',
    toolName: 'browser_tabs',
    details: {
      tab: {
        id: 7,
        url: 'https://canvas.example.edu/courses/1',
        title: 'Assignment',
        favicon: 'https://canvas.example.edu/favicon.ico',
      },
    },
  }])
})

test('codex dynamic tool results carry the verification ledger and action trace to the transcript, not the model', async () => {
  const capturedResults: Array<{ details?: unknown }> = []
  const ledger = [{
    claim: 'Cart shows one item',
    ok: true,
    decisive: true,
    url: 'https://shop.example/cart',
    assertions: [{ matcher: 'toHaveText', target: 'role "status"', expected: '1 item', actual: '1 item', ok: true }],
    image: { mimeType: 'image/png', data: 'iVBORw0KGgo=' },
  }]
  const definition: ToolDefinition = {
    name: 'browser_run',
    label: 'Browser run',
    description: 'Run code',
    parameters: { type: 'object', properties: {} },
    prepareArguments: () => ({}),
    execute: async () => ({
      content: [{ type: 'text', text: '{"ok":true,"result":"done","verificationLedger":"[redacted for model]"}' }],
      details: {
        ok: true,
        result: 'done',
        tab: { id: 3, url: 'https://shop.example/cart', title: 'Cart' },
        observation: { url: 'https://shop.example/cart', title: 'Cart', text: 'FULL PAGE TEXT', visibleDom: { nodes: [1, 2, 3] } },
        actionTrace: [{ action: 'CLICK', source: 'tab.radiuswright.locator.click', ok: true, url: 'https://shop.example/cart' }],
        verificationLedger: ledger,
      },
    }),
  }

  const response = await handleCodexDynamicToolCall({
    params: { tool: 'browser_run', callId: 'call-2', arguments: { code: 'return 1' } },
    definitions: [definition],
    planMode: false,
    onResult: (metadata) => capturedResults.push(metadata),
  })
  // The model sees only the tool's own text rendering.
  assert.deepEqual(response.contentItems, [{ type: 'inputText', text: '{"ok":true,"result":"done","verificationLedger":"[redacted for model]"}' }])
  const details = capturedResults[0]?.details as Record<string, unknown>
  assert.deepEqual(details.tab, { id: 3, url: 'https://shop.example/cart', title: 'Cart' })
  assert.deepEqual(details.verificationLedger, ledger)
  assert.equal((details.actionTrace as unknown[]).length, 1)
  // Identity-only observation; the DOM never rides the transcript.
  assert.deepEqual(details.observation, { url: 'https://shop.example/cart', title: 'Cart' })
  assert.doesNotMatch(JSON.stringify(details), /FULL PAGE TEXT|nodes/)
})

test('codex dynamic tools report unsupported and plan-mode calls as failed tool output', async () => {
  const definition: ToolDefinition = {
    name: 'browser_tabs',
    label: 'Browser tabs',
    description: 'List tabs',
    parameters: { type: 'object', properties: {} },
    prepareArguments: () => ({}),
    execute: async () => ({
      content: [{ type: 'text', text: 'should not run' }],
    }),
  }

  assert.deepEqual(await handleCodexDynamicToolCall({
    params: { tool: 'missing_tool', callId: 'call-1', arguments: {} },
    definitions: [definition],
    planMode: false,
  }), {
    success: false,
    contentItems: [{ type: 'inputText', text: 'Unsupported Radius browser tool: missing_tool' }],
  })

  assert.deepEqual(await handleCodexDynamicToolCall({
    params: { tool: 'browser_tabs', callId: 'call-1', arguments: {} },
    definitions: [definition],
    planMode: true,
  }), {
    success: false,
    contentItems: [{
      type: 'inputText',
      text: 'Plan mode: Radius browser harness tools are disabled. Switch to agent mode to operate the browser.',
    }],
  })
})

test('codex structured user input uses Radius question cards and native answer ids', async () => {
  const events: Array<{ kind: string; payload?: Record<string, unknown> }> = []
  const pending = handleCodexUserInputRequest({
    params: {
      itemId: 'question-tool-1',
      threadId: 'thread-1',
      turnId: 'turn-1',
      questions: [
        {
          id: 'layout',
          header: 'Layout',
          question: 'Which direction should the landing page take?',
          options: [
            { label: 'Editorial', description: 'Content-led product story' },
            { label: 'Visual', description: 'Browser imagery first' },
          ],
        },
        {
          id: 'token',
          header: 'Token',
          question: 'Enter the temporary token',
          options: null,
          isSecret: true,
        },
      ],
    },
    requestId: 'request-questions',
    modelId: 'codex-bridge/gpt-5.5',
    sink: {
      emitCanonicalEvents: (nextEvents) => events.push(...nextEvents),
      authFallback: () => {},
      end: () => {},
    },
    normalizer: new CodexCanonicalEventNormalizer('codex-run-questions'),
  })
  const request = events[0]?.payload?.request as {
    permissionId: string
    kind: string
    questions: Array<Record<string, unknown>>
  }
  assert.equal(events[0]?.kind, 'permission.requested')
  assert.equal(events[0]?.payload?.toolName, 'CodexRequestUserInput')
  assert.deepEqual(events[0]?.payload?.tool, {
    kind: 'question',
    protocol: 'native',
    isExploreLike: false,
  })
  assert.equal(request.kind, 'question')
  assert.deepEqual(request.questions, [
    {
      question: 'Which direction should the landing page take?',
      answerKey: 'layout',
      header: 'Layout',
      options: [
        { label: 'Editorial', description: 'Content-led product story' },
        { label: 'Visual', description: 'Browser imagery first' },
      ],
    },
    {
      question: 'Enter the temporary token',
      answerKey: 'token',
      header: 'Token',
      options: [],
      isSecret: true,
    },
  ])

  resolvePermissionReply({
    requestId: 'request-questions',
    permissionId: request.permissionId,
    decision: 'allow_once',
    answers: { layout: 'Editorial', token: 'transient-secret' },
  })
  assert.deepEqual(await pending, {
    answers: {
      layout: { answers: ['Editorial'] },
      token: { answers: ['transient-secret'] },
    },
  })
})

test('codex structured user input honors native auto-resolution deadlines', async () => {
  const eventKinds: string[] = []
  const response = await handleCodexUserInputRequest({
    params: {
      itemId: 'question-tool-timeout',
      threadId: 'thread-1',
      turnId: 'turn-1',
      autoResolutionMs: 0,
      questions: [{
        id: 'layout',
        header: 'Layout',
        question: 'Choose a layout',
        options: [{ label: 'Editorial', description: 'Content-led' }],
      }],
    },
    requestId: 'request-timeout',
    modelId: 'codex-bridge/gpt-5.5',
    sink: {
      emitCanonicalEvents: (events) => eventKinds.push(...events.map((event) => event.kind)),
      authFallback: () => {},
      end: () => {},
    },
    normalizer: new CodexCanonicalEventNormalizer('codex-run-timeout'),
  })
  assert.deepEqual(response, { answers: {} })
  assert.deepEqual(eventKinds, ['permission.requested', 'permission.expired'])
})

test('Codex partial-answer phase survives item start, streamed deltas, and completion', () => {
  const normalizer = new CodexCanonicalEventNormalizer('codex-partial-answer')
  assert.deepEqual(normalizer.normalize({
    method: 'item/started',
    params: { item: { id: 'partial', type: 'agentMessage', phase: 'partial_answer', text: '' } },
  }), [])
  const [delta] = normalizer.normalize({
    method: 'item/agentMessage/delta', params: { itemId: 'partial', delta: 'First result.' },
  })
  assert.equal(delta.kind, 'message.delta')
  assert.equal(delta.payload.phase, 'partial_answer')
  const [completed] = normalizer.normalize({
    method: 'item/completed',
    params: { item: { id: 'partial', type: 'agentMessage', text: 'First result.' } },
  })
  assert.equal(completed.kind, 'message.completed')
  assert.equal(completed.payload.phase, 'partial_answer')
  assert.equal(completed.payload.startedAtMs, delta.payload.startedAtMs)
})

test('codex app-server notifications normalize directly to canonical Radius events', () => {
  const normalizer = new CodexCanonicalEventNormalizer('codex-run-test')

  assert.deepEqual(normalizer.normalize({
    method: 'remoteControl/status/changed',
    params: { status: 'ready' },
  }), [])

  const assistantEvents = normalizer.normalize({
    method: 'item/agentMessage/delta',
    params: { itemId: 'message-1', delta: 'Done' },
  })
  const assistantEvent = assistantEvents[0]
  assert.ok(assistantEvent)
  assert.equal(assistantEvent.kind, 'message.delta')
  assert.equal(assistantEvent.source, 'codex-bridge')
  assert.equal((assistantEvent.payload as { text?: string } | undefined)?.text, 'Done')

  const commandEvents = normalizer.normalize({
    method: 'item/completed',
    params: {
      item: {
        id: 'cmd-1',
        type: 'command_execution',
        status: 'completed',
        command: 'rg "stream-event-gap" radius/src',
        commandActions: [{
          type: 'search',
          command: 'rg "stream-event-gap" radius/src',
          query: 'stream-event-gap',
          path: 'radius/src',
        }],
        result: { stdout: 'match', stderr: '', exitCode: 0 },
      },
    },
  })
  const commandEvent = commandEvents[0]
  assert.ok(commandEvent)
  assert.equal(commandEvent.kind, 'tool.completed')
  assert.equal(commandEvent.source, 'codex-bridge')
  const commandPayload = commandEvent.payload as { toolId?: string; tool?: unknown } | undefined
  assert.equal(commandPayload?.toolId, 'cmd-1')
  assert.equal((commandPayload?.tool as { kind?: string } | undefined)?.kind, 'grep')
  assert.equal((commandPayload?.tool as { protocol?: string } | undefined)?.protocol, 'bash')

  const fileStartedEvents = normalizer.normalize({
    method: 'item/started',
    params: {
      turnId: 'turn-file-1',
      item: {
        id: 'file-1',
        type: 'file_change',
        status: 'in_progress',
        changes: [],
      },
    },
  })
  assert.equal(fileStartedEvents[0]?.kind, 'tool.started')

  const liveFileEvents = normalizer.normalize({
    method: 'item/fileChange/patchUpdated',
    params: {
      turnId: 'turn-file-1',
      itemId: 'file-1',
      changes: [{
        path: 'src/app.ts',
        kind: { type: 'update' },
        diff: '@@ -1 +1 @@\n-old\n+new\n',
      }],
    },
  })
  assert.deepEqual(liveFileEvents.map((event) => event.kind), ['file.patch.updated'])
  assert.equal(liveFileEvents[0]?.status, 'running')
  const liveFilePayload = liveFileEvents[0]?.payload as { file?: unknown; snapshotPaths?: unknown } | undefined
  assert.deepEqual(liveFilePayload?.snapshotPaths, ['src/app.ts'])
  assert.match(String((liveFilePayload?.file as { patch?: string } | undefined)?.patch), /diff --git a\/src\/app\.ts b\/src\/app\.ts/)

  const turnDiffEvents = normalizer.normalize({
    method: 'turn/diff/updated',
    params: {
      turnId: 'turn-file-1',
      diff: 'diff --git a/src/app.ts b/src/app.ts\n--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1 +1,2 @@\n-old\n+new\n+extra\n',
    },
  })
  assert.deepEqual(turnDiffEvents.map((event) => event.kind), ['file.patch.updated'])
  const turnDiffFile = turnDiffEvents[0]?.payload.file as { linesAdded?: number; linesRemoved?: number } | undefined
  assert.deepEqual(
    { linesAdded: turnDiffFile?.linesAdded, linesRemoved: turnDiffFile?.linesRemoved },
    { linesAdded: 2, linesRemoved: 1 },
  )

  const clearedTurnDiffEvents = normalizer.normalize({
    method: 'turn/diff/updated',
    params: {
      turnId: 'turn-file-1',
      diff: '',
    },
  })
  assert.deepEqual(clearedTurnDiffEvents.map((event) => event.kind), ['file.patch.updated'])
  assert.deepEqual(clearedTurnDiffEvents[0]?.payload.snapshotPaths, [])
  assert.equal(clearedTurnDiffEvents[0]?.payload.snapshotCleared, true)

  const fileEvents = normalizer.normalize({
    method: 'item/completed',
    params: {
      turnId: 'turn-file-1',
      item: {
        id: 'file-1',
        type: 'file_change',
        status: 'completed',
        changes: [{ path: 'src/app.ts', kind: 'modify', diff: 'diff --git a/src/app.ts b/src/app.ts\n@@ -1 +1 @@\n-old\n+new\n' }],
      },
    },
  })
  assert.deepEqual(fileEvents.map((event) => event.kind), ['tool.completed', 'file.patch.updated'])
  const filePatchEvent = fileEvents[1]
  assert.ok(filePatchEvent)
  const filePatchPayload = filePatchEvent.payload as { toolId?: string; file?: unknown } | undefined
  assert.equal(filePatchPayload?.toolId, 'file-1')
  assert.equal((filePatchPayload?.file as { path?: string } | undefined)?.path, 'src/app.ts')

  const modifiedContentEvents = normalizer.normalize({
    method: 'item/completed',
    params: {
      item: {
        id: 'file-2',
        type: 'file_change',
        status: 'completed',
        changes: [{
          path: '/tmp/work/test.md',
          kind: 'modify',
          diff: '# Test Markdown File\n\nCreated by Codex.\n',
        }],
      },
    },
  })
  const modifiedContent = (modifiedContentEvents[1]?.payload as { file?: Record<string, unknown> } | undefined)?.file
  assert.equal(modifiedContent?.kind, 'modify')
  assert.equal(modifiedContent?.newFile, false)
  assert.equal(modifiedContent?.linesAdded, 3)
  assert.equal(modifiedContent?.afterFullFileContent, '# Test Markdown File\n\nCreated by Codex.\n')

  const deletedFileEvents = normalizer.normalize({
    method: 'item/completed',
    params: {
      item: {
        id: 'file-3',
        type: 'fileChange',
        status: 'completed',
        changes: [{
          path: '/tmp/work/test.md',
          kind: { type: 'delete' },
          diff: '# Test Markdown File\n\nDeleted by Codex.\n',
        }],
      },
    },
  })
  const deletedFile = (deletedFileEvents[1]?.payload as { file?: Record<string, unknown> } | undefined)?.file
  assert.equal(deletedFile?.kind, 'delete')
  assert.equal(deletedFile?.newFile, false)
  assert.equal(deletedFile?.linesAdded, 0)
  assert.equal(deletedFile?.linesRemoved, 3)
  assert.match(String(deletedFile?.patch), /deleted file mode 100644/)
  assert.match(String(deletedFile?.patch), /\+\+\+ \/dev\/null/)
  assert.match(String(deletedFile?.patch), /-# Test Markdown File/)

  const webEvents = normalizer.normalize({
    method: 'item/completed',
    params: {
      item: {
        id: 'search-1',
        type: 'web_search',
        status: 'completed',
        query: 'Codex app server events',
      },
    },
  })
  const webEvent = webEvents[0]
  assert.ok(webEvent)
  assert.equal(webEvent.kind, 'tool.completed')
  const webPayload = webEvent.payload as { tool?: unknown } | undefined
  assert.equal((webPayload?.tool as { protocol?: string } | undefined)?.protocol, 'web')

  normalizer.recordDynamicToolResult('browser-1', {
    tab: {
      url: 'https://canvas.example.edu/courses/1',
      title: 'Assignment',
      favicon: 'https://canvas.example.edu/favicon.ico',
    },
  })
  const browserEvents = normalizer.normalize({
    method: 'item/completed',
    params: {
      item: {
        id: 'browser-1',
        type: 'dynamicToolCall',
        tool: 'browser_run',
        status: 'completed',
        arguments: {
          title: 'Read assignment requirements',
          code: 'return document.title',
        },
        content_items: [{ type: 'inputText', text: '{"ok":true}' }],
      },
    },
  })
  const browserPayload = browserEvents[0]?.payload as {
    args?: Record<string, unknown>
    result?: { success?: { details?: unknown } }
    tool?: { kind?: string }
  } | undefined
  assert.equal(browserPayload?.args?.title, 'Read assignment requirements')
  assert.equal(browserPayload?.tool?.kind, 'browser')
  assert.deepEqual(browserPayload?.result?.success?.details, {
    tab: {
      url: 'https://canvas.example.edu/courses/1',
      title: 'Assignment',
      favicon: 'https://canvas.example.edu/favicon.ico',
    },
  })
})

test('codex browser tool starts carry the selected target before the result arrives', () => {
  const initialTarget = {
    browserTabId: 'tab-12',
    url: 'https://x.com/home',
    title: 'Home / X',
    favicon: 'https://abs.twimg.com/favicons/twitter.3.ico',
  }
  const normalizer = new CodexCanonicalEventNormalizer(
    'codex-run-browser-target',
    'request-browser-target',
    initialTarget,
  )

  const startedEvents = normalizer.normalize({
    method: 'item/started',
    params: {
      item: {
        id: 'browser-started-1',
        type: 'dynamicToolCall',
        tool: 'browser_run',
        status: 'in_progress',
        arguments: {
          title: 'Sample more timeline stories',
          code: 'return true',
        },
      },
    },
  })
  const startedPayload = startedEvents[0]?.payload as { args?: Record<string, unknown> } | undefined
  assert.deepEqual(startedPayload?.args?.browserTarget, initialTarget)

  const nextTarget = {
    browserTabId: 'tab-18',
    url: 'https://news.example/latest',
    title: 'Latest news',
    favicon: 'https://news.example/favicon.ico',
  }
  normalizer.recordDynamicToolResult('browser-started-1', { tab: nextTarget })
  const nextStartedEvents = normalizer.normalize({
    method: 'item/started',
    params: {
      item: {
        id: 'browser-started-2',
        type: 'dynamicToolCall',
        tool: 'browser_run',
        status: 'in_progress',
        arguments: {
          title: 'Scan deeper for news',
          code: 'return true',
        },
      },
    },
  })
  const nextStartedPayload = nextStartedEvents[0]?.payload as { args?: Record<string, unknown> } | undefined
  assert.deepEqual(nextStartedPayload?.args?.browserTarget, nextTarget)
})

test('codex browser claim arguments immediately become the selected target', () => {
  const normalizer = new CodexCanonicalEventNormalizer('codex-run-browser-claim')
  const claimEvents = normalizer.normalize({
    method: 'item/started',
    params: {
      item: {
        id: 'browser-claim-1',
        type: 'dynamicToolCall',
        tool: 'browser_claim_tab',
        status: 'in_progress',
        arguments: { browserTabId: 2 },
      },
    },
  })
  const claimPayload = claimEvents[0]?.payload as { args?: Record<string, unknown> } | undefined
  assert.deepEqual(claimPayload?.args?.browserTarget, { browserTabId: '2' })

  const runEvents = normalizer.normalize({
    method: 'item/started',
    params: {
      item: {
        id: 'browser-run-after-claim',
        type: 'dynamicToolCall',
        tool: 'browser_run',
        status: 'in_progress',
        arguments: { title: 'Inspect claimed tab', code: 'return true' },
      },
    },
  })
  const runPayload = runEvents[0]?.payload as { args?: Record<string, unknown> } | undefined
  assert.deepEqual(runPayload?.args?.browserTarget, { browserTabId: '2' })
})

test('codex cua_repl calls use the model title and retain the selected application', () => {
  const normalizer = new CodexCanonicalEventNormalizer('codex-run-computer-use')
  const startedEvents = normalizer.normalize({
    method: 'item/started',
    params: {
      item: {
        id: 'computer-use-1',
        type: 'mcpToolCall',
        server: 'cua_repl',
        tool: 'js',
        status: 'inProgress',
        arguments: {
          code: 'let app = await cua.getApp("Preview");',
          title: 'Inspect the open PDF',
        },
      },
    },
  })
  const startedPayload = startedEvents[0]?.payload as {
    toolName?: string
    label?: string
    args?: Record<string, unknown>
    tool?: { kind?: string; protocol?: string; mcp?: unknown; browser?: unknown }
  } | undefined
  assert.equal(startedPayload?.toolName, 'computer_use')
  assert.equal(startedPayload?.label, 'Inspect the open PDF')
  assert.deepEqual(startedPayload?.args?.browserTarget, {
    applicationName: 'Preview',
    label: 'Preview',
  })
  assert.deepEqual(startedPayload?.tool, {
    kind: 'browser',
    protocol: 'mcp',
    isExploreLike: true,
    mcp: { serverId: 'cua_repl', toolName: 'js' },
    browser: {
      action: 'computer_use',
      target: { applicationName: 'Preview', label: 'Preview' },
    },
  })

  const continuedEvents = normalizer.normalize({
    method: 'item/started',
    params: {
      item: {
        id: 'computer-use-2',
        type: 'mcpToolCall',
        server: 'cua_repl',
        tool: 'js',
        status: 'inProgress',
        arguments: {
          code: 'await app.click(42); await app.getAXState();',
          title: 'Open the selected document',
        },
      },
    },
  })
  const continuedPayload = continuedEvents[0]?.payload as {
    args?: Record<string, unknown>
    label?: string
  } | undefined
  assert.equal(continuedPayload?.label, 'Open the selected document')
  assert.deepEqual(continuedPayload?.args?.browserTarget, {
    applicationName: 'Preview',
    label: 'Preview',
  })

  const discoveryEvents = normalizer.normalize({
    method: 'item/started',
    params: {
      item: {
        id: 'computer-use-3',
        type: 'mcpToolCall',
        server: 'cua_repl',
        tool: 'js',
        status: 'inProgress',
        arguments: {
          code: 'await cua.getState ();',
          title: 'Inspect available applications',
        },
      },
    },
  })
  const discoveryPayload = discoveryEvents[0]?.payload as { args?: Record<string, unknown> } | undefined
  assert.equal(discoveryPayload?.args?.browserTarget, undefined)
})

test('codex cua_repl target fallback fails closed on malformed source', () => {
  const normalizer = new CodexCanonicalEventNormalizer('codex-run-malformed-computer-use')
  const startedAt = performance.now()
  const [event] = normalizer.normalize({
    method: 'item/started',
    params: {
      item: {
        id: 'computer-use-malformed',
        type: 'mcpToolCall',
        server: 'cua_repl',
        tool: 'js',
        status: 'inProgress',
        arguments: {
          code: `await cua.getApp("${'\\'.repeat(128)}`,
          title: 'Inspect an application',
        },
      },
    },
  })

  assert.equal((event.payload.args as Record<string, unknown>).browserTarget, undefined)
  assert.ok(performance.now() - startedAt < 100)
})

test('codex turn diffs create a synthetic file tool when dynamic tools made the edits', () => {
  const normalizer = new CodexCanonicalEventNormalizer('codex-run-turn-diff')
  const diff = [
    'diff --git a/src/app.ts b/src/app.ts',
    '--- a/src/app.ts',
    '+++ b/src/app.ts',
    '@@ -1 +1 @@',
    '-old',
    '+new',
    'diff --git a/src/new.ts b/src/new.ts',
    'new file mode 100644',
    '--- /dev/null',
    '+++ b/src/new.ts',
    '@@ -0,0 +1,2 @@',
    '+one',
    '+two',
  ].join('\n')

  const events = normalizer.normalize({
    method: 'turn/diff/updated',
    params: { threadId: 'thread-1', turnId: 'turn-1', diff },
  })

  assert.deepEqual(events.map((event) => event.kind), [
    'file.patch.updated',
    'file.patch.updated',
  ])
  assert.deepEqual(events.map((event) => ({
    toolId: event.payload.toolId,
    snapshotScope: event.payload.snapshotScope,
    path: (event.payload.file as { path?: string } | undefined)?.path,
  })), [
    { toolId: 'codex-turn-diff-turn-1', snapshotScope: 'turn', path: 'src/app.ts' },
    { toolId: 'codex-turn-diff-turn-1', snapshotScope: 'turn', path: 'src/new.ts' },
  ])
})

test('codex turn diff updates send only the files that changed', () => {
  const normalizer = new CodexCanonicalEventNormalizer('codex-run-1', 'request-1')
  const fileDiff = (path: string, lines: string[]) => [
    `diff --git a/${path} b/${path}`,
    'new file mode 100644',
    '--- /dev/null',
    `+++ b/${path}`,
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines.map((line) => `+${line}`),
  ].join('\n')
  const update = (files: Record<string, string[]>, turnId = 'turn-1') => normalizer.normalize({
    method: 'turn/diff/updated',
    params: { threadId: 'thread-1', turnId, diff: Object.entries(files).map(([path, lines]) => fileDiff(path, lines)).join('\n') },
  })
  const sent = (events: ReturnType<typeof update>) => events.map((event) => ({
    path: (event.payload.file as { path?: string } | undefined)?.path ?? null,
    snapshotPaths: event.payload.snapshotPaths,
    args: event.payload.args,
  }))

  // The first update of a turn sends every file.
  assert.deepEqual(sent(update({ 'a.json': ['1'], 'b.json': ['1'] })), [
    { path: 'a.json', snapshotPaths: ['a.json', 'b.json'], args: { path: '2 files' } },
    { path: 'b.json', snapshotPaths: undefined, args: { path: '2 files' } },
  ])
  // A third file appears: only it is sent, and the path list still names all three.
  assert.deepEqual(sent(update({ 'a.json': ['1'], 'b.json': ['1'], 'c.json': ['1'] })), [
    { path: 'c.json', snapshotPaths: ['a.json', 'b.json', 'c.json'], args: { path: '3 files' } },
  ])
  // The same diff again says nothing new.
  assert.deepEqual(update({ 'a.json': ['1'], 'b.json': ['1'], 'c.json': ['1'] }), [])
  // One file changes.
  assert.deepEqual(sent(update({ 'a.json': ['1'], 'b.json': ['1', '2'], 'c.json': ['1'] })), [
    { path: 'b.json', snapshotPaths: ['a.json', 'b.json', 'c.json'], args: { path: '3 files' } },
  ])
  // A file leaves the diff and nothing else changes: the shorter path list
  // has to reach consumers, so one remaining file carries it.
  assert.deepEqual(sent(update({ 'b.json': ['1', '2'], 'c.json': ['1'] })), [
    { path: 'b.json', snapshotPaths: ['b.json', 'c.json'], args: { path: '2 files' } },
  ])
  // The diff empties once; a repeated empty diff is not resent.
  const cleared = update({})
  assert.deepEqual(cleared.map((event) => [event.payload.snapshotCleared, event.payload.snapshotPaths]), [[true, []]])
  assert.deepEqual(update({}), [])

  // Another turn starts from nothing, and so does this turn after it ends.
  assert.deepEqual(sent(update({ 'a.json': ['1'] }, 'turn-2')).map((entry) => entry.path), ['a.json'])
  assert.deepEqual(sent(update({ 'a.json': ['1'] })).map((entry) => entry.path), ['a.json'])
  normalizer.normalize({ method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed' } } })
  assert.deepEqual(sent(update({ 'a.json': ['1'] })).map((entry) => entry.path), ['a.json'])
})

test('codex turn diff updates stay proportional to what a turn writes', () => {
  // The shape that exhausted the renderers' heap: a turn writes many large
  // files one after another, and every write republishes the turn's diff.
  const normalizer = new CodexCanonicalEventNormalizer('codex-run-1', 'request-1')
  const body = Array.from({ length: 2_000 }, (_, line) => `+{"row": ${line}, "value": "${'x'.repeat(80)}"}`).join('\n')
  const files: string[] = []
  let patchChars = 0
  let events = 0
  for (let index = 0; index < 15; index++) {
    files.push(`diff --git a/data-${index}.json b/data-${index}.json\nnew file mode 100644\n--- /dev/null\n+++ b/data-${index}.json\n@@ -0,0 +1,2000 @@\n${body}`)
    // Codex republishes after the write and again after each later command.
    for (let repeat = 0; repeat < 3; repeat++) {
      for (const event of normalizer.normalize({ method: 'turn/diff/updated', params: { turnId: 'turn-1', diff: files.join('\n') } })) {
        events += 1
        patchChars += String((event.payload.file as { patch?: string } | undefined)?.patch ?? '').length
      }
    }
  }
  assert.equal(events, 15)
  assert.ok(patchChars < 15 * (body.length + 200), `sent ${patchChars} patch characters for ${15 * body.length} written`)
})

test('codex final plan item carries an after-turn review proposal', () => {
  const normalizer = new CodexCanonicalEventNormalizer('codex-run-plan', 'request-plan')
  const [event] = normalizer.normalize({
    method: 'item/completed',
    params: { item: { id: 'plan-1', type: 'plan', text: '# Plan\n\n1. Change it.' } },
  })
  assert.equal(event?.kind, 'tool.completed')
  assert.equal(event?.payload?.result && typeof event.payload.result, 'object')
  assert.deepEqual(event?.payload?.planProposal, {
    proposalId: 'codex-plan-codex-run-plan-plan-1',
    requestId: 'request-plan',
    provider: 'codex-bridge',
    interaction: 'after-turn',
    state: 'awaiting-response',
    actions: [
      { id: 'implement', label: 'Implement plan', intent: 'accept', primary: true },
      { id: 'revise', label: 'Revise the plan', intent: 'revise', requiresGuidance: true },
      { id: 'dismiss', label: 'Dismiss', intent: 'dismiss' },
    ],
  })
})

test('codex app-server citation markers are hidden across streamed deltas and completed text', () => {
  const normalizer = new CodexCanonicalEventNormalizer('codex-run-citations')

  const streamed = [
    { itemId: 'message-1', delta: 'OpenRouter is compatible. \uE200ci' },
    { itemId: 'message-1', delta: 'te\uE202turn0search4\uE202turn0' },
    { itemId: 'message-1', delta: 'search7\uE201 Next sentence.' },
  ].flatMap((params) => normalizer.normalize({
    method: 'item/agentMessage/delta',
    params,
  }))

  assert.deepEqual(
    streamed.map((event) => (event.payload as { text?: string } | undefined)?.text),
    ['OpenRouter is compatible. ', ' Next sentence.'],
  )

  const completed = normalizer.normalize({
    method: 'item/completed',
    params: {
      item: {
        id: 'message-1',
        type: 'agentMessage',
        text: 'OpenRouter is compatible. \uE200cite\uE202turn0search4\uE202turn0search7\uE201 Next sentence.',
      },
    },
  })

  assert.equal(
    (completed[0]?.payload as { text?: string } | undefined)?.text,
    'OpenRouter is compatible.  Next sentence.',
  )
})

test('codex bridge runner emits canonical Radius events without the legacy Codex adapter', async () => {
  const runnerSource = await readFile(CODEX_BRIDGE_RUNNER_PATH, 'utf8')
  assert.doesNotMatch(runnerSource, /CodexAgentAdapter/)
  assert.doesNotMatch(runnerSource, /sink\.emitEvent/)
  assert.match(runnerSource, /CodexCanonicalEventNormalizer/)
  assert.match(runnerSource, /skills\/extraRoots\/set/)
  assert.match(runnerSource, /emitCanonicalEvents\(sink, normalizer\.normalize\(message\), modelId\)/)
})

test('codex bridge runner emits app-server thread names before turn end', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'radius-codex-thread-name-'))
  const serverPath = join(dir, 'fake-codex-thread-name-server.mjs')
  await writeFile(serverPath, `
    import readline from 'node:readline'
    const rl = readline.createInterface({ input: process.stdin })
    const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n')
    rl.on('line', (line) => {
      const message = JSON.parse(line)
      if (message.method === 'initialize') {
        send({ id: message.id, result: {} })
        return
      }
      if (message.method === 'thread/start') {
        send({ id: message.id, result: { thread: { id: 'thread-title-1' }, model: 'gpt-test' } })
        return
      }
      if (message.method === 'turn/start') {
        send({ id: message.id, result: { turn: { id: 'turn-title-1', status: 'running' } } })
        setTimeout(() => {
          send({ method: 'turn/started', params: { threadId: 'thread-title-1', turnId: 'turn-title-1' } })
          send({ method: 'turn/completed', params: { threadId: 'thread-title-1', turnId: 'turn-title-1' } })
        }, 0)
        return
      }
      if (message.method === 'thread/read') {
        send({ id: message.id, result: { thread: { id: 'thread-title-1', name: 'Implement tab naming' } } })
      }
    })
  `)
  const binaryRuntime = await writeFakeBundledCodex(dir, `
    import ${JSON.stringify(serverPath)}
  `)
  const restoreResourcesPath = useProcessResourcesPath(binaryRuntime.resourcesPath)
  const events: string[] = []

  try {
    const request: BrowserShellChatStartRequest = {
      requestId: 'request-thread-name',
      conversationId: `conversation-thread-name-${Date.now()}`,
      sessionId: 'chat-thread-name',
      context: {
        identity: {
          browserTabId: 1,
          conversationId: 'conversation-thread-name',
          sessionId: 'chat-thread-name',
          scopeId: 'scope-thread-name',
          projectPath: dir,
          persistenceRootPath: join(dir, 'persist'),
        },
        runtime: {
          provider: 'codex-bridge',
          model: CODEX_BRIDGE_DEFAULT_RUNTIME_MODEL_ID,
          intelligenceLevel: 'medium',
          speed: 'standard',
          agentExecutionMode: 'project',
          chatMode: 'agent',
          permissionMode: 'ask',
        },
        openBrowserTabs: [],
      },
      request: {
        scopeId: 'scope-thread-name',
        messages: [
          {
            id: 'user-thread-name',
            role: 'user',
            parts: [{ type: 'text', text: 'Please implement tab naming.' }],
          },
        ],
      },
    }

    await runCodexBridgeChat({
      requestId: request.requestId,
      chatId: request.sessionId,
      cwd: dir,
      request,
      sink: {
        emitCanonicalEvents: () => {},
        updateConversationTitle: (update) => {
          events.push(`title:${update.title}:${update.source}:${update.replacePolicy}`)
        },
        authFallback: (message) => {
          events.push(`auth:${message}`)
        },
        end: (payload) => {
          events.push(`end:${payload.ok}`)
        },
      },
    })

    assert.ok(events.includes('title:Implement tab naming:harness-native:if-not-user'))
    assert.ok(events.indexOf('title:Implement tab naming:harness-native:if-not-user') < events.indexOf('end:true'))
  } finally {
    restoreResourcesPath()
    await rm(dir, { recursive: true, force: true })
  }
})

test('codex bridge runner does not emit app-server thread preview as a title', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'radius-codex-thread-preview-title-'))
  const serverPath = join(dir, 'fake-codex-thread-preview-title-server.mjs')
  await writeFile(serverPath, `
    import readline from 'node:readline'
    const rl = readline.createInterface({ input: process.stdin })
    const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n')
    rl.on('line', (line) => {
      const message = JSON.parse(line)
      if (message.method === 'initialize') {
        send({ id: message.id, result: {} })
        return
      }
      if (message.method === 'thread/start') {
        send({ id: message.id, result: { thread: { id: 'thread-preview-1', preview: 'Please implement tab naming.' }, model: 'gpt-test' } })
        return
      }
      if (message.method === 'turn/start') {
        send({ id: message.id, result: { turn: { id: 'turn-preview-1', status: 'running' } } })
        setTimeout(() => {
          send({ method: 'turn/started', params: { threadId: 'thread-preview-1', turnId: 'turn-preview-1' } })
          send({ method: 'turn/completed', params: { threadId: 'thread-preview-1', turnId: 'turn-preview-1' } })
        }, 0)
        return
      }
      if (message.method === 'thread/read') {
        send({ id: message.id, result: { thread: { id: 'thread-preview-1', preview: 'Please implement tab naming.' } } })
      }
    })
  `)
  const binaryRuntime = await writeFakeBundledCodex(dir, `
    import ${JSON.stringify(serverPath)}
  `)
  const restoreResourcesPath = useProcessResourcesPath(binaryRuntime.resourcesPath)
  const events: string[] = []

  try {
    const request: BrowserShellChatStartRequest = {
      requestId: 'request-thread-preview-title',
      conversationId: `conversation-thread-preview-title-${Date.now()}`,
      sessionId: 'chat-thread-preview-title',
      context: {
        identity: {
          browserTabId: 1,
          conversationId: 'conversation-thread-preview-title',
          sessionId: 'chat-thread-preview-title',
          scopeId: 'scope-thread-preview-title',
          projectPath: dir,
          persistenceRootPath: join(dir, 'persist'),
        },
        runtime: {
          provider: 'codex-bridge',
          model: CODEX_BRIDGE_DEFAULT_RUNTIME_MODEL_ID,
          intelligenceLevel: 'medium',
          speed: 'standard',
          agentExecutionMode: 'project',
          chatMode: 'agent',
          permissionMode: 'ask',
        },
        openBrowserTabs: [],
      },
      request: {
        scopeId: 'scope-thread-preview-title',
        messages: [
          {
            id: 'user-thread-preview-title',
            role: 'user',
            parts: [{ type: 'text', text: 'Please implement tab naming.' }],
          },
        ],
      },
    }

    await runCodexBridgeChat({
      requestId: request.requestId,
      chatId: request.sessionId,
      cwd: dir,
      request,
      sink: {
        emitCanonicalEvents: () => {},
        updateConversationTitle: (update) => {
          events.push(`title:${update.title}:${update.source}:${update.replacePolicy}`)
        },
        authFallback: (message) => {
          events.push(`auth:${message}`)
        },
        end: (payload) => {
          events.push(`end:${payload.ok}`)
        },
      },
    })

    assert.ok(events.includes('end:true'))
    assert.deepEqual(events.filter((event) => event.startsWith('title:')), [])
  } finally {
    restoreResourcesPath()
    await rm(dir, { recursive: true, force: true })
  }
})

test('codex bridge thread store persists conversation to Codex thread mapping', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'radius-codex-thread-map-'))
  try {
    const db = openAgentChatDatabase({ dbPath: join(dir, 'agent-chat.sqlite') })
    const store = new CodexBridgeThreadStore(db)
    assert.equal(store.getCodexThreadId('conversation-1'), null)
    store.setCodexThreadId('conversation-1', 'codex-thread-1', 10)
    assert.equal(store.getCodexThreadId('conversation-1'), 'codex-thread-1')
    store.setCodexThreadId('conversation-1', 'codex-thread-2', 20)
    assert.equal(store.getCodexThreadId('conversation-1'), 'codex-thread-2')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('codex bridge runtime model defaults to a visible harness model and preserves overrides', () => {
  assert.equal(CODEX_BRIDGE_DEFAULT_RUNTIME_MODEL_ID, 'codex-bridge/gpt-6.2-sol')
  assert.equal(codexModelFromRuntimeModel(CODEX_BRIDGE_DEFAULT_RUNTIME_MODEL_ID), 'gpt-6.2-sol')
  assert.equal(codexModelFromRuntimeModel('codex-bridge/gpt-5.1-codex'), 'gpt-5.1-codex')
  assert.equal(codexModelFromRuntimeModel('gpt-5.1-codex'), 'gpt-5.1-codex')
  assert.equal(codexModelFromRuntimeModel('codex-bridge/gpt-5.6-radius'), 'gpt-5.6-sol')
  assert.equal(codexModelFromRuntimeModel('gpt-5.6-radius'), 'gpt-5.6-sol')
  assert.deepEqual(parseCodexBridgeRuntimeModel('codex-bridge/default'), {
    credentialSource: CODEX_BRIDGE_CONFIG_CREDENTIAL_SOURCE,
    modelId: 'gpt-6.2-sol',
    runtimeModelId: CODEX_BRIDGE_DEFAULT_RUNTIME_MODEL_ID,
  })
  assert.deepEqual(parseCodexBridgeRuntimeModel('codex-bridge/openai/gpt-5.5'), {
    credentialSource: CODEX_BRIDGE_CONFIG_CREDENTIAL_SOURCE,
    modelId: 'gpt-5.5',
    runtimeModelId: 'codex-bridge/gpt-5.5',
  })
  assert.deepEqual(parseCodexBridgeRuntimeModel('codex-bridge/gpt-5.6-radius'), {
    credentialSource: CODEX_BRIDGE_CONFIG_CREDENTIAL_SOURCE,
    modelId: 'gpt-5.6-sol',
    runtimeModelId: 'codex-bridge/gpt-5.6-sol',
  })
  assert.deepEqual(parseCodexBridgeRuntimeModel(
    'codex-bridge/gpt-5.5',
    CODEX_BRIDGE_CONFIG_CREDENTIAL_SOURCE,
  ), {
    credentialSource: CODEX_BRIDGE_CONFIG_CREDENTIAL_SOURCE,
    modelId: 'gpt-5.5',
    runtimeModelId: 'codex-bridge/gpt-5.5',
  })
})

test('codex native config isolates OAuth and API-key homes from explicit CLI config', async () => {
  const root = await mkdtemp(join(tmpdir(), 'radius-codex-native-config-'))
  const globalHome = join(root, 'global-codex')
  const radiusCodexRoot = join(root, 'radius-codex')
  await mkdir(globalHome, { recursive: true })
  await writeFile(join(globalHome, 'config.toml'), 'model_provider = "azure-openai"\n')
  const env = {
    CODEX_HOME: globalHome,
    BROWSER_SHELL_RADIUS_CODEX_HOME: radiusCodexRoot,
    AZURE_OPENAI_API_KEY: 'native-azure-key',
    AZURE_OPENAI_ENDPOINT: 'https://native.openai.azure.com',
  }
  const requestForSource = (credentialSource: string): BrowserShellChatStartRequest => ({
    context: {
      runtime: {
        model: 'codex-bridge/gpt-5.5',
        credentialSource,
      },
    },
  } as BrowserShellChatStartRequest)

  const chatgpt = await resolveCodexBridgeNativeConfigForRequest(
    requestForSource(CODEX_BRIDGE_CHATGPT_CREDENTIAL_SOURCE),
    { cwd: '/tmp/project', env },
  )
  assert.equal(chatgpt.configMode, 'radius-chatgpt')
  assert.equal(chatgpt.env.CODEX_HOME, join(radiusCodexRoot, 'chatgpt'))

  const apiKey = await resolveCodexBridgeNativeConfigForRequest(
    requestForSource(CODEX_BRIDGE_API_KEY_CREDENTIAL_SOURCE),
    { cwd: '/tmp/project', env },
  )
  assert.equal(apiKey.configMode, 'radius-api-key')
  assert.equal(apiKey.env.CODEX_HOME, join(radiusCodexRoot, 'api-key'))

  const cli = await resolveCodexBridgeNativeConfigForRequest(
    requestForSource(CODEX_BRIDGE_CONFIG_CREDENTIAL_SOURCE),
    { cwd: '/tmp/project', env, environment: { PROJECT_ONLY: 'present' } },
  )
  assert.equal(cli.configMode, 'user')
  assert.equal(cli.env.CODEX_HOME, globalHome)
  assert.equal(cli.env.AZURE_OPENAI_API_KEY, 'native-azure-key')
  assert.equal(cli.env.AZURE_OPENAI_ENDPOINT, 'https://native.openai.azure.com')
  assert.equal(cli.env.PROJECT_ONLY, 'present')
})

test('codex runtime extension sends model overrides with sandbox config but without provider config', () => {
  const config = createCodexRuntimeConfiguration({
    cwd: '/tmp/project',
    request: {
      requestId: 'request-1',
      conversationId: 'conversation-config',
      sessionId: 'chat-config',
      context: {
        identity: {
          browserTabId: 1,
          conversationId: 'conversation-config',
          sessionId: 'chat-config',
          scopeId: 'scope-config',
          projectPath: '/tmp/project',
          persistenceRootPath: '/tmp/persist',
        },
        runtime: {
          provider: 'codex-bridge',
          model: 'codex-bridge/gpt-5.1-codex',
          intelligenceLevel: 'medium',
          speed: 'standard',
          agentExecutionMode: 'project',
          chatMode: 'plan',
          permissionMode: 'ask',
        },
        openBrowserTabs: [],
      },
      request: {
        scopeId: 'scope-config',
        messages: [],
      },
    },
  })

  assert.equal(config.thread.model, 'gpt-5.1-codex')
  assert.equal(config.turn.model, 'gpt-5.1-codex')
  assert.equal('modelProvider' in config.thread, false)
  assert.deepEqual(config.thread.config, {
    sandbox_mode: 'workspace-write',
    sandbox_workspace_write: {
      writable_roots: ['/tmp/project'],
      network_access: true,
    },
  })
  assert.equal(config.thread.cwd, '/tmp/project')
  assert.equal(config.thread.approvalPolicy, 'on-request')
  assert.equal(config.thread.approvalsReviewer, 'user')
  assert.equal(config.thread.serviceName, 'Radius Browser')
  assert.equal(config.turn.effort, 'medium')
  assert.match(String(config.thread.developerInstructions), /Radius Browser hosts this Codex app-server session/)
  assert.match(String(config.thread.developerInstructions), /other Macs .* with the switch_workspace tool\./)
  assert.equal('baseInstructions' in config.thread, false)
  assert.deepEqual(config.thread.runtimeWorkspaceRoots, ['/tmp/project'])
  assert.deepEqual(config.turn.collaborationMode, {
    mode: 'plan',
    settings: {
      model: 'gpt-5.1-codex',
      reasoning_effort: 'medium',
      developer_instructions: null,
    },
  })
})

test('configured Codex model leaves model, reasoning, service tier, and collaboration mode to config.toml', () => {
  const options: Parameters<typeof createCodexRuntimeConfiguration>[0] = {
    cwd: '/tmp/project',
    nativeConfig: { credentialSource: CODEX_BRIDGE_CONFIG_CREDENTIAL_SOURCE },
    request: {
      requestId: 'request-native-defaults',
      conversationId: 'conversation-native-defaults',
      sessionId: 'chat-native-defaults',
      context: {
        identity: {
          browserTabId: 1,
          conversationId: 'conversation-native-defaults',
          sessionId: 'chat-native-defaults',
          scopeId: 'scope-native-defaults',
          projectPath: '/tmp/project',
          persistenceRootPath: '/tmp/persist',
        },
        runtime: {
          provider: 'codex-bridge',
          model: CODEX_BRIDGE_CONFIGURED_RUNTIME_MODEL_ID,
          credentialSource: CODEX_BRIDGE_CONFIG_CREDENTIAL_SOURCE,
          intelligenceLevel: 'xhigh',
          speed: 'fast',
          agentExecutionMode: 'project',
          chatMode: 'plan',
          permissionMode: 'ask',
        },
        openBrowserTabs: [],
      },
      request: {
        scopeId: 'scope-native-defaults',
        messages: [],
      },
    },
  }
  const config = createCodexRuntimeConfiguration(options)

  assert.equal('model' in config.thread, false)
  assert.equal('serviceTier' in config.thread, false)
  assert.equal('model' in config.turn, false)
  assert.equal('effort' in config.turn, false)
  assert.equal('collaborationMode' in config.turn, false)

  // On another Mac there is no config.toml of the person's: what theirs names here is said outright.
  const away = createCodexRuntimeConfiguration({ ...options, configuredDefaults: { model: 'gpt-6-sol', reasoningEffort: 'high' } })
  assert.equal(away.thread.model, 'gpt-6-sol')
  assert.equal(away.turn.model, 'gpt-6-sol')
  assert.equal(away.turn.effort, 'high')
  assert.deepEqual(away.turn.collaborationMode, {
    mode: 'plan',
    settings: { model: 'gpt-6-sol', reasoning_effort: 'high', developer_instructions: null },
  })
  assert.equal('serviceTier' in away.thread, false)
  // An effort Codex does not know, or one with no model beside it, is left out.
  assert.equal('effort' in createCodexRuntimeConfiguration({ ...options, configuredDefaults: { model: 'gpt-6-sol', reasoningEffort: 'maximum' } }).turn, false)
  const effortOnly = createCodexRuntimeConfiguration({ ...options, configuredDefaults: { reasoningEffort: 'high' } })
  assert.equal('model' in effortOnly.turn, false)
  assert.equal('effort' in effortOnly.turn, false)
  // A chat that names its model is not touched by them.
  const named = createCodexRuntimeConfiguration({
    ...options,
    request: { ...options.request, context: { ...options.request.context, runtime: { ...options.request.context.runtime, model: CODEX_BRIDGE_DEFAULT_RUNTIME_MODEL_ID } } },
    configuredDefaults: { model: 'gpt-6-sol', reasoningEffort: 'high' },
  })
  assert.notEqual(named.turn.model, 'gpt-6-sol')
})

test('codex runtime extension includes prepared attachment roots', () => {
  const config = createCodexRuntimeConfiguration({
    cwd: '/tmp/project',
    extraWorkspaceRoots: ['/tmp/project', '/tmp/radius-chat-attachment-root'],
    request: {
      requestId: 'request-roots',
      conversationId: 'conversation-config-roots',
      sessionId: 'chat-config-roots',
      context: {
        identity: {
          browserTabId: 1,
          conversationId: 'conversation-config-roots',
          sessionId: 'chat-config-roots',
          scopeId: 'scope-config-roots',
          projectPath: '/tmp/project',
          persistenceRootPath: '/tmp/persist',
        },
        runtime: {
          provider: 'codex-bridge',
          model: 'codex-bridge/gpt-5.1-codex',
          intelligenceLevel: 'medium',
          speed: 'standard',
          agentExecutionMode: 'project',
          chatMode: 'agent',
          permissionMode: 'ask',
        },
        openBrowserTabs: [],
      },
      request: {
        scopeId: 'scope-config-roots',
        messages: [],
      },
    },
  })

  assert.deepEqual(config.thread.runtimeWorkspaceRoots, ['/tmp/project', '/tmp/radius-chat-attachment-root'])
  assert.deepEqual(config.turn.runtimeWorkspaceRoots, ['/tmp/project', '/tmp/radius-chat-attachment-root'])
})

test('codex turn input encodes file mentions as readable text, not app-server mention inputs', async () => {
  const request = {
    request: {
      messages: [{ role: 'user', parts: [{ type: 'text', text: 'Inspect this.' }] }],
      mentionContexts: [
        { kind: 'file', path: '/workspace/src/send.ts', label: 'send.ts' },
        { kind: 'browser-tab', path: 'browser-tab', label: 'Docs' },
        { kind: 'skill', path: '/skills/review/SKILL.md', label: 'review' },
      ],
    },
  } as unknown as BrowserShellChatStartRequest

  const prepared = await buildCodexTurnInput({ request })

  assert.deepEqual(prepared.input, [
    { type: 'text', text: 'Inspect this.', text_elements: [] },
    { type: 'skill', name: 'review', path: '/skills/review/SKILL.md' },
    {
      type: 'text',
      text: 'Referenced files:\n- /workspace/src/send.ts (send.ts)',
      text_elements: [],
    },
  ])
  assert.deepEqual(prepared.extraWorkspaceRoots, ['/skills/review'])
  assert.equal(prepared.input.some((item) => item.type === 'mention'), false)
})

test('codex turn input materializes pasted text attachments into readable scoped references', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'radius-codex-pasted-text-'))
  const pastedText = [
    'out/main/chunks/browser-shell.js',
    'The pasted payload should be readable by Codex.',
    'This line proves the inline data URL was decoded.',
  ].join('\n')
  const request: BrowserShellChatStartRequest = {
    requestId: 'request-pasted-text',
    conversationId: `conversation-pasted-text-${Date.now()}`,
    sessionId: 'chat-pasted-text',
    context: {
      identity: {
        browserTabId: 1,
        conversationId: 'conversation-pasted-text',
        sessionId: 'chat-pasted-text',
        scopeId: 'scope-pasted-text',
        projectPath: dir,
        persistenceRootPath: join(dir, 'persist'),
      },
      runtime: {
        provider: 'codex-bridge',
        model: 'codex-bridge/gpt-5.1-codex',
        intelligenceLevel: 'medium',
        speed: 'standard',
        agentExecutionMode: 'project',
        chatMode: 'agent',
        permissionMode: 'ask',
      },
      openBrowserTabs: [],
    },
    request: {
      scopeId: 'scope-pasted-text',
      messages: [
        {
          id: 'user-pasted-text',
          role: 'user',
          parts: [{ type: 'text', text: 'Please inspect the pasted text.\n\nAttached file:\n1. pasted-text.txt' }],
        },
      ],
      attachments: [
        {
          id: 'pasted-text-1',
          source: 'paste',
          attachmentKind: 'text',
          originalName: 'pasted-text.txt',
          mimeType: 'text/plain',
          size: Buffer.byteLength(pastedText),
          createdAt: 123,
          dataUrl: `data:text/plain;base64,${Buffer.from(pastedText).toString('base64')}`,
        },
      ],
    },
  }

  let materializedDir: string | null = null
  try {
    const prepared = await buildCodexTurnInput({ request })
    const references = prepared.input.find((item) =>
      item.type === 'text' && typeof item.text === 'string' && item.text.startsWith('Referenced files:'),
    ) as { text?: string } | undefined
    const referencedPath = /^- (.+) \(pasted-text\.txt\)$/m.exec(references?.text ?? '')?.[1]
    assert.ok(referencedPath)
    materializedDir = dirname(referencedPath)
    assert.equal(await readFile(referencedPath, 'utf8'), pastedText)
    assert.deepEqual(prepared.extraWorkspaceRoots, [materializedDir])

    const preview = prepared.input.find((item) =>
      item.type === 'text' && typeof item.text === 'string' && item.text.includes('[Attached Files]'),
    ) as { text?: string } | undefined
    assert.match(preview?.text ?? '', /The pasted payload should be readable by Codex\./)

    const config = createCodexRuntimeConfiguration({
      cwd: dir,
      request,
      extraWorkspaceRoots: prepared.extraWorkspaceRoots,
    })
    assert.ok((config.turn.runtimeWorkspaceRoots as string[]).includes(materializedDir))
  } finally {
    if (materializedDir) await rm(materializedDir, { recursive: true, force: true })
    await rm(dir, { recursive: true, force: true })
  }
})

test('codex runtime extension sends the default harness model with sandbox config only', () => {
  const config = createCodexRuntimeConfiguration({
    cwd: '/tmp/project',
    request: {
      requestId: 'request-1',
      conversationId: 'conversation-config-default',
      sessionId: 'chat-config-default',
      context: {
        identity: {
          browserTabId: 1,
          conversationId: 'conversation-config-default',
          sessionId: 'chat-config-default',
          scopeId: 'scope-config-default',
          projectPath: '/tmp/project',
          persistenceRootPath: '/tmp/persist',
        },
        runtime: {
          provider: 'codex-bridge',
          model: CODEX_BRIDGE_DEFAULT_RUNTIME_MODEL_ID,
          intelligenceLevel: 'medium',
          speed: 'standard',
          agentExecutionMode: 'project',
          chatMode: 'agent',
          permissionMode: 'ask',
        },
        openBrowserTabs: [],
      },
      request: {
        scopeId: 'scope-config-default',
        messages: [],
      },
    },
  })

  assert.equal(config.thread.model, 'gpt-6.2-sol')
  assert.equal(config.turn.model, 'gpt-6.2-sol')
  assert.equal('modelProvider' in config.thread, false)
  assert.deepEqual(config.thread.config, {
    sandbox_mode: 'workspace-write',
    sandbox_workspace_write: {
      writable_roots: ['/tmp/project'],
      network_access: true,
    },
  })
  assert.equal(config.turn.effort, 'medium')
})

test('codex runtime extension falls back to the default app-server model for turn starts', () => {
  const config = createCodexRuntimeConfiguration({
    cwd: '/tmp/project',
    request: {
      requestId: 'request-1',
      conversationId: 'conversation-config-default-fallback',
      sessionId: 'chat-config-default-fallback',
      context: {
        identity: {
          browserTabId: 1,
          conversationId: 'conversation-config-default-fallback',
          sessionId: 'chat-config-default-fallback',
          scopeId: 'scope-config-default-fallback',
          projectPath: '/tmp/project',
          persistenceRootPath: '/tmp/persist',
        },
        runtime: {
          provider: 'codex-bridge',
          model: '',
          intelligenceLevel: 'medium',
          speed: 'standard',
          agentExecutionMode: 'project',
          chatMode: 'agent',
          permissionMode: 'ask',
        },
        openBrowserTabs: [],
      },
      request: {
        scopeId: 'scope-config-default-fallback',
        messages: [],
      },
    },
  })

  assert.equal(config.thread.model, 'gpt-6.2-sol')
  assert.equal(config.turn.model, 'gpt-6.2-sol')
})

test('codex runtime extension maps auto-approve to native auto-review', () => {
  const config = createCodexRuntimeConfiguration({
    cwd: '/tmp/project',
    nativeConfig: {
      credentialSource: CODEX_BRIDGE_CONFIG_CREDENTIAL_SOURCE,
    },
    request: {
      requestId: 'request-1',
      conversationId: 'conversation-config-openai',
      sessionId: 'chat-config-openai',
      context: {
        identity: {
          browserTabId: 1,
          conversationId: 'conversation-config-openai',
          sessionId: 'chat-config-openai',
          scopeId: 'scope-config-openai',
          projectPath: '/tmp/project',
          persistenceRootPath: '/tmp/persist',
        },
        runtime: {
          provider: 'codex-bridge',
          model: 'codex-bridge/gpt-5.5',
          credentialSource: CODEX_BRIDGE_CONFIG_CREDENTIAL_SOURCE,
          intelligenceLevel: 'xhigh',
          speed: 'fast',
          agentExecutionMode: 'project',
          chatMode: 'agent',
          permissionMode: 'auto-approve',
        },
        openBrowserTabs: [],
      },
      request: {
        scopeId: 'scope-config-openai',
        messages: [],
      },
    },
  })

  assert.equal(config.thread.model, 'gpt-5.5')
  assert.equal(config.turn.model, 'gpt-5.5')
  assert.equal('modelProvider' in config.thread, false)
  assert.equal(config.thread.serviceTier, CODEX_BRIDGE_PRIORITY_SERVICE_TIER)
  assert.equal(config.thread.approvalPolicy, 'on-request')
  assert.equal(config.thread.approvalsReviewer, 'auto_review')
  // Radius defaults Codex network access on while keeping a workspace sandbox.
  assert.equal(config.thread.sandbox, 'workspace-write')
  assert.deepEqual(config.thread.config, {
    sandbox_mode: 'workspace-write',
    sandbox_workspace_write: {
      writable_roots: ['/tmp/project'],
      network_access: true,
    },
  })
  assert.equal('modelProvider' in config.turn, false)
  assert.equal('serviceTier' in config.turn, false)
  assert.equal(config.turn.effort, 'xhigh')
  assert.equal(config.turn.approvalPolicy, 'on-request')
  assert.equal(config.turn.approvalsReviewer, 'auto_review')
  assert.equal('sandbox' in config.turn, false)
  assert.deepEqual(config.turn.sandboxPolicy, {
    type: 'workspaceWrite',
    writableRoots: ['/tmp/project'],
    networkAccess: true,
  })
  assert.deepEqual(config.turn.collaborationMode, {
    mode: 'default',
    settings: {
      model: 'gpt-5.5',
      reasoning_effort: 'xhigh',
      developer_instructions: null,
    },
  })
})

test('codex runtime extension maps bypass to never + danger-full-access', () => {
  const config = createCodexRuntimeConfiguration({
    cwd: '/tmp/project',
    nativeConfig: {
      credentialSource: CODEX_BRIDGE_CONFIG_CREDENTIAL_SOURCE,
    },
    request: {
      requestId: 'request-1',
      conversationId: 'conversation-config-bypass',
      sessionId: 'chat-config-bypass',
      context: {
        identity: {
          browserTabId: 1,
          conversationId: 'conversation-config-bypass',
          sessionId: 'chat-config-bypass',
          scopeId: 'scope-config-bypass',
          projectPath: '/tmp/project',
          persistenceRootPath: '/tmp/persist',
        },
        runtime: {
          provider: 'codex-bridge',
          model: 'codex-bridge/gpt-5.5',
          credentialSource: CODEX_BRIDGE_CONFIG_CREDENTIAL_SOURCE,
          intelligenceLevel: 'xhigh',
          speed: 'fast',
          agentExecutionMode: 'project',
          chatMode: 'agent',
          permissionMode: 'bypass',
        },
        openBrowserTabs: [],
      },
      request: {
        scopeId: 'scope-config-bypass',
        messages: [],
      },
    },
  })

  assert.equal(config.thread.approvalPolicy, 'never')
  assert.equal(config.thread.approvalsReviewer, 'user')
  assert.equal(config.thread.sandbox, 'danger-full-access')
  assert.equal(config.turn.approvalPolicy, 'never')
  assert.equal(config.turn.approvalsReviewer, 'user')
  assert.equal('sandbox' in config.turn, false)
  assert.deepEqual(config.turn.sandboxPolicy, { type: 'dangerFullAccess' })
})

test('codex bridge ignores legacy Radius network settings and enables network access', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'radius-codex-turn-config-'))
  const serverPath = join(dir, 'fake-codex-turn-config-server.mjs')
  const capturePath = join(dir, 'requests.jsonl')
  const codexHome = join(dir, 'codex-home')
  const radiusHome = join(dir, 'radius-home')
  const fileAttachmentPath = join(dir, 'notes.txt')
  await mkdir(codexHome, { recursive: true })
  await mkdir(radiusHome, { recursive: true })
  await writeFile(
    join(radiusHome, 'settings.toml'),
    '[agents.codex-bridge]\nnetwork_access = false\n',
  )
  await writeFile(fileAttachmentPath, 'attachment notes')
  await writeFile(serverPath, `
    import { appendFileSync } from 'node:fs'
    import readline from 'node:readline'

    const capturePath = process.env.RADIUS_CODEX_TEST_CAPTURE_PATH
    const capture = (method, params) => {
      appendFileSync(capturePath, JSON.stringify({ method, params }) + '\\n')
    }
    capture('env', {
      CODEX_HOME: process.env.CODEX_HOME ?? null,
      CODEX_WORKING_DIR: process.env.CODEX_WORKING_DIR ?? null,
      CODEX_ACCESS_TOKEN: process.env.CODEX_ACCESS_TOKEN ?? null,
      OPENAI_BASE_URL: process.env.OPENAI_BASE_URL ?? null
    })
    const rl = readline.createInterface({ input: process.stdin })
    rl.on('line', (line) => {
      const message = JSON.parse(line)
      if (message.method === 'initialize') {
        process.stdout.write(JSON.stringify({ id: message.id, result: {} }) + '\\n')
        return
      }
      if (message.method === 'account/login/start') {
        capture('account/login/start', message.params)
        process.stdout.write(JSON.stringify({ id: message.id, error: { code: -32000, message: 'Radius must not log Codex in' } }) + '\\n')
        return
      }
      if (message.method === 'skills/extraRoots/set') {
        capture('skills/extraRoots/set', message.params)
        process.stdout.write(JSON.stringify({ id: message.id, result: {} }) + '\\n')
        return
      }
      if (message.method === 'thread/start') {
        capture('thread/start', message.params)
        process.stdout.write(JSON.stringify({ id: message.id, result: { thread: { id: 'thread-turn-config' }, model: message.params.model } }) + '\\n')
        return
      }
      if (message.method === 'turn/start') {
        capture('turn/start', message.params)
        process.stdout.write(JSON.stringify({ id: message.id, result: { turn: { id: 'turn-config', status: 'running' } } }) + '\\n')
        setTimeout(() => {
          process.stdout.write(JSON.stringify({ method: 'turn/started', params: { threadId: 'thread-turn-config', turnId: 'turn-config' } }) + '\\n')
          process.stdout.write(JSON.stringify({ method: 'item/agentMessage/delta', params: { threadId: 'thread-turn-config', turnId: 'turn-config', itemId: 'message-1', delta: 'Canonical hello' } }) + '\\n')
          process.stdout.write(JSON.stringify({ method: 'turn/completed', params: { threadId: 'thread-turn-config', turnId: 'turn-config' } }) + '\\n')
        }, 0)
      }
    })
  `)
  const binaryRuntime = await writeFakeBundledCodex(dir, `
    import ${JSON.stringify(serverPath)}
  `)
  const restoreResourcesPath = useProcessResourcesPath(binaryRuntime.resourcesPath)
  const previousCodexHome = process.env.CODEX_HOME
  const previousRadiusCodexHome = process.env.BROWSER_SHELL_RADIUS_CODEX_HOME
  const previousCodexAccessToken = process.env.CODEX_ACCESS_TOKEN
  const previousOpenAIBaseUrl = process.env.OPENAI_BASE_URL
  const previousCapturePath = process.env.RADIUS_CODEX_TEST_CAPTURE_PATH
  const previousRadiusHome = process.env.RADIUS_HOME

  try {
    process.env.RADIUS_HOME = radiusHome
    process.env.CODEX_HOME = join(dir, 'global-codex-home')
    process.env.BROWSER_SHELL_RADIUS_CODEX_HOME = codexHome
    process.env.CODEX_ACCESS_TOKEN = 'ambient-access-token'
    process.env.OPENAI_BASE_URL = 'https://ambient.example.test/v1'
    process.env.RADIUS_CODEX_TEST_CAPTURE_PATH = capturePath
    const endPayloads: unknown[] = []
    const canonicalEvents: Array<{ kind?: string; source?: string; payload?: Record<string, unknown> }> = []
    await runCodexBridgeChat({
      requestId: 'request-turn-config',
      chatId: 'chat-turn-config',
      cwd: dir,
      request: {
        requestId: 'request-turn-config',
        conversationId: `conversation-turn-config-${Date.now()}`,
        sessionId: 'chat-turn-config',
        context: {
          identity: {
            browserTabId: 1,
            conversationId: 'conversation-turn-config',
            sessionId: 'chat-turn-config',
            scopeId: 'scope-turn-config',
            projectPath: dir,
            persistenceRootPath: join(dir, 'persist'),
          },
          runtime: {
            provider: 'codex-bridge',
            model: 'codex-bridge/gpt-5.1-codex',
            credentialSource: CODEX_BRIDGE_CONFIG_CREDENTIAL_SOURCE,
            intelligenceLevel: 'medium',
            speed: 'standard',
            agentExecutionMode: 'project',
            permissionMode: 'auto-approve',
          },
          openBrowserTabs: [],
        },
        request: {
          scopeId: 'scope-turn-config',
          messages: [
            { id: 'system-1', role: 'system', parts: [{ type: 'text', text: 'PI SYSTEM SHOULD NOT BE SENT' }] },
            { id: 'user-1', role: 'user', parts: [{ type: 'text', text: 'Fix the send button' }] },
          ],
          attachments: [
            { originalName: 'notes.txt', materializedPath: fileAttachmentPath },
            {
              originalName: 'screenshot.png',
              mimeType: 'image/png',
              dataUrl: 'data:image/png;base64,QUJD',
            },
          ],
        },
      },
      radiusProductSkillPaths: [
        join(dir, 'skills', 'radius-introduction', 'SKILL.md'),
        join(dir, 'skills', 'radius-cli', 'SKILL.md'),
      ],
      sink: {
        emitCanonicalEvents: (events) => canonicalEvents.push(...events),
        authFallback: (message) => endPayloads.push({ authFallback: message }),
        end: (payload) => endPayloads.push(payload),
      },
    })

    assert.deepEqual(endPayloads, [{ ok: true }])
    assert.deepEqual(canonicalEvents.map((event) => [event.kind, event.source, event.payload?.text]), [
      ['message.delta', 'codex-bridge', 'Canonical hello'],
    ])
    // Conformance: the adapter's canonical event stream must be grammar-legal.
    assert.deepEqual(
      canonicalEventGrammarErrors(validateCanonicalEventStream(
        canonicalEvents as Parameters<typeof validateCanonicalEventStream>[0],
      )),
      [],
    )
    const captured = (await readFile(capturePath, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { method: string; params: Record<string, unknown> })
    const threadStart = captured.find((entry) => entry.method === 'thread/start')?.params
    const turnStart = captured.find((entry) => entry.method === 'turn/start')?.params
    const skillsExtraRoots = captured.find((entry) => entry.method === 'skills/extraRoots/set')?.params
    const envCapture = captured.find((entry) => entry.method === 'env')?.params
    assert.ok(threadStart)
    assert.ok(turnStart)
    assert.deepEqual(skillsExtraRoots, {
      extraRoots: [
        join(dir, 'skills', 'radius-introduction'),
        join(dir, 'skills', 'radius-cli'),
      ],
    })
    assert.deepEqual(captured.filter((entry) => entry.method === 'account/login/start'), [])
    assert.deepEqual(envCapture, {
      CODEX_HOME: join(dir, 'global-codex-home'),
      CODEX_WORKING_DIR: dir,
      CODEX_ACCESS_TOKEN: null,
      OPENAI_BASE_URL: 'https://ambient.example.test/v1',
    })
    assert.match(String(threadStart.developerInstructions), /Radius Browser hosts this Codex app-server session/)
    assert.equal('baseInstructions' in threadStart, false)
    assert.equal(threadStart.model, 'gpt-5.1-codex')
    assert.equal('modelProvider' in threadStart, false)
    assert.equal(threadStart.approvalPolicy, 'on-request')
    assert.equal(threadStart.approvalsReviewer, 'auto_review')
    assert.equal(threadStart.sandbox, 'workspace-write')
    assert.deepEqual(threadStart.config, {
      sandbox_mode: 'workspace-write',
      sandbox_workspace_write: {
        writable_roots: [dir],
        network_access: true,
      },
    })
    assert.equal(turnStart.model, 'gpt-5.1-codex')
    assert.equal(turnStart.effort, 'medium')
    assert.equal(turnStart.approvalPolicy, 'on-request')
    assert.equal(turnStart.approvalsReviewer, 'auto_review')
    assert.deepEqual(turnStart.sandboxPolicy, {
      type: 'workspaceWrite',
      writableRoots: [dir],
      networkAccess: true,
    })
    assert.deepEqual(turnStart.collaborationMode, {
      mode: 'default',
      settings: {
        model: 'gpt-5.1-codex',
        reasoning_effort: 'medium',
        developer_instructions: null,
      },
    })

    assert.deepEqual(turnStart.input, [
      { type: 'text', text: 'Fix the send button', text_elements: [] },
      {
        type: 'text',
        text: `Referenced files:\n- ${fileAttachmentPath} (notes.txt)`,
        text_elements: [],
      },
      { type: 'image', url: 'data:image/png;base64,QUJD' },
    ])
    assert.equal(JSON.stringify(turnStart.input).includes('PI SYSTEM SHOULD NOT BE SENT'), false)
    assert.equal(JSON.stringify(turnStart.input).includes('[User Request]'), false)
  } finally {
    restoreResourcesPath()
    if (previousCodexHome === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = previousCodexHome
    if (previousRadiusCodexHome === undefined) delete process.env.BROWSER_SHELL_RADIUS_CODEX_HOME
    else process.env.BROWSER_SHELL_RADIUS_CODEX_HOME = previousRadiusCodexHome
    if (previousCodexAccessToken === undefined) delete process.env.CODEX_ACCESS_TOKEN
    else process.env.CODEX_ACCESS_TOKEN = previousCodexAccessToken
    if (previousOpenAIBaseUrl === undefined) delete process.env.OPENAI_BASE_URL
    else process.env.OPENAI_BASE_URL = previousOpenAIBaseUrl
    if (previousCapturePath === undefined) delete process.env.RADIUS_CODEX_TEST_CAPTURE_PATH
    else process.env.RADIUS_CODEX_TEST_CAPTURE_PATH = previousCapturePath
    if (previousRadiusHome === undefined) delete process.env.RADIUS_HOME
    else process.env.RADIUS_HOME = previousRadiusHome
    await rm(dir, { recursive: true, force: true })
  }
})

for (const { status, error, reason } of [
  { status: 'failed', error: { message: 'model overloaded' }, reason: 'error' },
  { status: 'interrupted', error: { message: 'Approval review stopped this turn', codexErrorInfo: 'tooManyDenials' }, reason: 'error' },
  { status: 'interrupted', error: null, reason: 'aborted' },
] as const) {
test(`codex bridge reports ${status} turns (${reason}) from turn/completed`, async () => {
  // 0.159 also carries errors on interrupted turns. Neither interruption
  // nor failure may be presented as successful completion.
  const dir = await mkdtemp(join(tmpdir(), 'radius-codex-turn-failed-'))
  const serverPath = join(dir, 'fake-codex-turn-failed-server.mjs')
  const codexHome = join(dir, 'codex-home')
  await mkdir(codexHome, { recursive: true })
  await writeFile(serverPath, `
    import readline from 'node:readline'

    const rl = readline.createInterface({ input: process.stdin })
    rl.on('line', (line) => {
      const message = JSON.parse(line)
      if (message.method === 'initialize') {
        process.stdout.write(JSON.stringify({ id: message.id, result: {} }) + '\\n')
        return
      }
      if (message.method === 'thread/start') {
        process.stdout.write(JSON.stringify({ id: message.id, result: { thread: { id: 'thread-turn-failed' } } }) + '\\n')
        return
      }
      if (message.method === 'turn/start') {
        process.stdout.write(JSON.stringify({ id: message.id, result: { turn: { id: 'turn-failed', status: 'running' } } }) + '\\n')
        setTimeout(() => {
          process.stdout.write(JSON.stringify({ method: 'turn/started', params: { threadId: 'thread-turn-failed', turnId: 'turn-failed' } }) + '\\n')
          process.stdout.write(JSON.stringify({
            method: 'turn/completed',
            params: {
              threadId: 'thread-turn-failed',
              turn: { id: 'turn-failed', items: [], status: ${JSON.stringify(status)}, error: ${JSON.stringify(error)} },
            },
          }) + '\\n')
        }, 0)
      }
    })
  `)
  const binaryRuntime = await writeFakeBundledCodex(dir, `
    import ${JSON.stringify(serverPath)}
  `)
  const restoreResourcesPath = useProcessResourcesPath(binaryRuntime.resourcesPath)
  const previousCodexHome = process.env.CODEX_HOME

  try {
    process.env.CODEX_HOME = codexHome
    const endPayloads: unknown[] = []
    await runCodexBridgeChat({
      requestId: 'request-turn-failed',
      chatId: 'chat-turn-failed',
      cwd: dir,
      request: {
        requestId: 'request-turn-failed',
        // Unique per run: the codex thread store persists conversation->thread
        // mappings globally, and a reused id makes the runner send
        // thread/resume, which this fake server does not implement.
        conversationId: `conversation-turn-failed-${Date.now()}`,
        sessionId: 'chat-turn-failed',
        context: {
          identity: {
            browserTabId: 1,
            conversationId: 'conversation-turn-failed',
            sessionId: 'chat-turn-failed',
            scopeId: 'scope-turn-failed',
            projectPath: dir,
            persistenceRootPath: join(dir, 'persist'),
          },
          runtime: {
            provider: 'codex-bridge',
            model: 'codex-bridge/gpt-5.6-radius',
            intelligenceLevel: 'medium',
            speed: 'standard',
            agentExecutionMode: 'project',
            permissionMode: 'ask',
          },
          openBrowserTabs: [],
        },
        request: {
          scopeId: 'scope-turn-failed',
          messages: [
            { id: 'user-1', role: 'user', parts: [{ type: 'text', text: 'Fail this turn' }] },
          ],
        },
      },
      sink: {
        emitCanonicalEvents: () => {},
        authFallback: () => {},
        end: (payload) => endPayloads.push(payload),
      },
    })

    assert.deepEqual(endPayloads, [{ ok: false, reason, message: error?.message }])
  } finally {
    restoreResourcesPath()
    if (previousCodexHome === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = previousCodexHome
    await rm(dir, { recursive: true, force: true })
  }
})
}

test('codex stop interrupts the active app-server turn and finishes as aborted', { timeout: 10_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'radius-codex-stop-'))
  const receiptPath = join(dir, 'interrupt.json')
  const codexHomePath = join(dir, 'codex-home')
  await mkdir(codexHomePath, { recursive: true })
  const runtime = await writeFakeBundledCodex(dir, `
    import readline from 'node:readline'
    import { writeFileSync } from 'node:fs'
    const send = message => process.stdout.write(JSON.stringify(message) + '\\n')
    readline.createInterface({ input: process.stdin }).on('line', line => {
      const message = JSON.parse(line)
      if (message.method === 'initialize') send({ id: message.id, result: {} })
      if (message.method === 'thread/start') send({ id: message.id, result: { thread: { id: 'thread-stop' } } })
      if (message.method === 'turn/start') {
        send({ id: message.id, result: { turn: { id: 'turn-stop', status: 'running' } } })
        send({ method: 'turn/started', params: { threadId: 'thread-stop', turnId: 'turn-stop' } })
        send({ method: 'item/agentMessage/delta', params: { threadId: 'thread-stop', turnId: 'turn-stop', itemId: 'message-stop', delta: 'Working' } })
      }
      if (message.method === 'turn/interrupt') {
        writeFileSync(${JSON.stringify(receiptPath)}, JSON.stringify(message.params))
        send({ id: message.id, result: {} })
        send({ method: 'turn/completed', params: { threadId: 'thread-stop', turn: { id: 'turn-stop', status: 'interrupted', items: [], error: null } } })
      }
    })
  `)
  const restoreResourcesPath = useProcessResourcesPath(runtime.resourcesPath)
  const requestId = 'request-native-stop'
  const endPayloads: unknown[] = []
  let stopped = false
  try {
    await runCodexBridgeChat({
      requestId, chatId: 'chat-native-stop', cwd: dir,
      environment: { CODEX_HOME: codexHomePath },
      request: {
        requestId, conversationId: `conversation-native-stop-${Date.now()}`, sessionId: 'chat-native-stop',
        context: {
          identity: { browserTabId: 1, conversationId: 'conversation-native-stop', sessionId: 'chat-native-stop',
            scopeId: 'scope-native-stop', projectPath: dir, persistenceRootPath: join(dir, 'persist') },
          runtime: { provider: 'codex-bridge', model: CODEX_BRIDGE_DEFAULT_RUNTIME_MODEL_ID,
            intelligenceLevel: 'medium', speed: 'standard', agentExecutionMode: 'project', permissionMode: 'ask' },
          openBrowserTabs: [],
        },
        request: { scopeId: 'scope-native-stop', messages: [
          { id: 'user-stop', role: 'user', parts: [{ type: 'text', text: 'Wait until stopped.' }] },
        ] },
      },
      sink: {
        emitCanonicalEvents: events => {
          if (!stopped && events.some(event => event.kind === 'message.delta')) {
            stopped = true
            abortCodexBridgeRun(requestId)
          }
        },
        authFallback: message => assert.fail(message),
        end: payload => { endPayloads.push(payload) },
      },
    })
    assert.equal(stopped, true, 'Stop must be exercised while the run is streaming')
    assert.deepEqual(JSON.parse(await readFile(receiptPath, 'utf8')), { threadId: 'thread-stop', turnId: 'turn-stop' })
    assert.deepEqual(endPayloads, [{ ok: false, reason: 'aborted', message: undefined }])
  } finally {
    abortCodexBridgeRun(requestId)
    restoreResourcesPath()
    await rm(dir, { recursive: true, force: true })
  }
})
for (const scenario of ['sqlite', 'signal', 'early-clean-exit', 'completed', 'cancelled'] as const) {
test(`codex bridge preserves terminal diagnostics for ${scenario}`, { timeout: 15000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'radius-codex-exit-'))
  const codexHome = join(dir, 'codex-home')
  await mkdir(codexHome)
  const runtime = await writeFakeBundledCodex(dir, `
    const { createInterface } = await import('node:readline')
    const { writeSync } = await import('node:fs')
    const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n')
    createInterface({ input: process.stdin }).on('line', (line) => {
      const message = JSON.parse(line)
      if (message.method === 'initialize') {
        if (${JSON.stringify(scenario)} === 'sqlite') {
          // No newline: preserve the last stderr fragment on stream end.
          writeSync(2, 'Error: failed to initialize sqlite state runtime under /Users/private-name/.codex: failed to initialize state runtime at /Users/private-name/.codex')
          process.exit(1)
        }
        send({ id: message.id, result: {} })
      } else if (message.method === 'thread/start') {
        send({ id: message.id, result: { thread: { id: 'thread-exit-test' } } })
      } else if (message.method === 'turn/start') {
        send({ id: message.id, result: { turn: { id: 'turn-exit-test', status: 'running' } } })
        setTimeout(() => {
          if (${JSON.stringify(scenario)} === 'signal') process.kill(process.pid, 'SIGTERM')
          else if (${JSON.stringify(scenario)} === 'early-clean-exit') process.exit(0)
          else if (${JSON.stringify(scenario)} === 'completed') {
            // Completion and process exit can arrive together.
            writeSync(1, JSON.stringify({ method: 'turn/completed', params: { turn: { id: 'turn-exit-test', status: 'completed' } } }) + '\\n')
            process.exit(0)
          } else {
            send({ method: 'turn/started', params: { threadId: 'thread-exit-test', turnId: 'turn-exit-test' } })
            send({ method: 'item/started', params: { threadId: 'thread-exit-test', turnId: 'turn-exit-test', item: { id: 'message-exit-test', type: 'agentMessage', text: '' } } })
            send({ method: 'item/agentMessage/delta', params: { threadId: 'thread-exit-test', turnId: 'turn-exit-test', itemId: 'message-exit-test', delta: 'Ready to cancel' } })
          }
        }, 10)
      } else if (message.method === 'turn/interrupt') {
        process.kill(process.pid, 'SIGTERM')
      }
    })
  `)
  const restore = useProcessResourcesPath(runtime.resourcesPath)
  const requestId = `request-exit-${scenario}`
  const endPayloads: BrowserShellChatEndPayload[] = []
  try {
    await runCodexBridgeChat({
      requestId, chatId: 'chat-exit-test', cwd: dir,
      environment: { CODEX_HOME: codexHome },
      request: {
        requestId, conversationId: `conversation-${dir}`, sessionId: 'chat-exit-test',
        context: {
          identity: { browserTabId: 1, conversationId: 'conversation-exit-test', sessionId: 'chat-exit-test', scopeId: 'scope-exit-test', projectPath: dir, persistenceRootPath: join(dir, 'persist') },
          runtime: { provider: 'codex-bridge', model: 'codex-bridge/gpt-5.6-radius', intelligenceLevel: 'medium', speed: 'standard', agentExecutionMode: 'project', permissionMode: 'ask' },
          openBrowserTabs: [],
        },
        request: { scopeId: 'scope-exit-test', messages: [{ id: 'user-1', role: 'user', parts: [{ type: 'text', text: 'Run the exit test' }] }] },
      },
      sink: {
        emitCanonicalEvents: () => { if (scenario === 'cancelled') abortCodexBridgeRun(requestId) },
        authFallback: () => {},
        end: (payload) => endPayloads.push(payload),
      },
    })
    assert.equal(endPayloads.length, 1, 'exit and pending-RPC rejection must settle once')
    const end = endPayloads[0]
    const report = buildHarnessFailureReport(JSON.parse(JSON.stringify(end)), {
      requestId, runId: 'run-exit-test', turnId: 'turn-exit-test', conversationId: 'conversation-exit-test', provider: 'codex-bridge', model: 'test-model',
    })
    if (scenario === 'completed' || scenario === 'cancelled') {
      assert.equal(end.ok, scenario === 'completed')
      if (scenario === 'cancelled') assert.equal(end.reason, 'aborted')
      assert.equal(end.harnessFailure, undefined)
      assert.equal(report, null)
      return
    }
    assert.equal(end.ok, false)
    assert.equal(end.reason, 'error')
    assert.ok(end.harnessFailure)
    assert.ok(end.harnessFailure.processAgeMs >= 0)
    assert.equal(end.harnessFailure.phase, scenario === 'sqlite' ? 'startup' : 'turn')
    assert.equal(end.harnessFailure.failureCode, scenario === 'sqlite' ? 'sqlite_state_init_failed' : 'app_server_exited')
    assert.equal(end.harnessFailure.exitCode, scenario === 'signal' ? null : scenario === 'sqlite' ? 1 : 0)
    assert.equal(end.harnessFailure.signal, scenario === 'signal' ? 'SIGTERM' : null)
    assert.ok(report)
    assert.equal(report.options.extra.runId, 'run-exit-test')
    assert.equal(report.options.extra.failureCode, end.harnessFailure.failureCode)
    if (scenario === 'sqlite') {
      assert.match(end.message ?? '', /couldn't initialize its local database/)
      assert.equal(end.harnessFailure.sqliteCause, 'unknown')
    }
    assert.doesNotMatch(JSON.stringify({ end, report }), /private-name|database is locked|corrupt/)
  } finally {
    restore()
    await rm(dir, { recursive: true, force: true })
  }
})
}

test('codex bridge steer rejects when there is no active run', async () => {
  // The app-server has no queue: turn/steer only lands on the in-flight turn.
  // A steer with no active run must reject (not silently drop) so the chat
  // turn service reports ok:false and the renderer queues the message as the
  // next turn.
  await assert.rejects(
    steerCodexBridgeRun('codex-steer-request-without-active-run', 'follow up'),
    /No active Codex turn to steer/,
  )
})

for (const signal of ['notification', 'response'] as const) {
  test(`codex accepts steering as soon as native turn startup exposes its ${signal}`, { timeout: 10_000 }, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'radius-codex-startup-steer-'))
    const receiptPath = join(dir, 'steer.json')
    const codexHomePath = join(dir, 'codex-home')
    await mkdir(codexHomePath)
    const runtime = await writeFakeBundledCodex(dir, `
      import readline from 'node:readline'
      import { writeFileSync } from 'node:fs'
      const send = message => process.stdout.write(JSON.stringify(message) + '\\n')
      let startId
      readline.createInterface({ input: process.stdin }).on('line', line => {
        const message = JSON.parse(line)
        if (message.method === 'initialize') send({ id: message.id, result: {} })
        if (message.method === 'thread/start') send({ id: message.id, result: { thread: { id: 'thread-steer' } } })
        if (message.method === 'turn/start') {
          startId = message.id
          if (${JSON.stringify(signal)} === 'notification') {
            // Hold the start response until steering arrives: waiting for that
            // response instead of turn/started would deadlock this fixture.
            send({ method: 'turn/started', params: { threadId: 'thread-steer', turn: { id: 'turn-steer' } } })
          } else {
            send({ id: startId, result: { turn: { id: 'turn-steer', status: 'running' } } })
          }
        }
        if (message.method === 'turn/steer') {
          writeFileSync(${JSON.stringify(receiptPath)}, JSON.stringify(message.params))
          send({ id: message.id, result: { turnId: 'turn-steer' } })
          if (${JSON.stringify(signal)} === 'notification') send({ id: startId, result: { turn: { id: 'turn-steer' } } })
          send({ method: 'turn/completed', params: { threadId: 'thread-steer', turn: { id: 'turn-steer', status: 'completed', items: [], error: null } } })
        }
      })
    `)
    const restoreResourcesPath = useProcessResourcesPath(runtime.resourcesPath)
    const requestId = `request-startup-steer-${signal}`
    const endPayloads: BrowserShellChatEndPayload[] = []
    let delivery: Promise<void> | undefined
    try {
      await runCodexBridgeChat({
        requestId, chatId: requestId, cwd: dir, environment: { CODEX_HOME: codexHomePath },
        request: {
          requestId, conversationId: `${requestId}-${Date.now()}`, sessionId: requestId,
          context: {
            identity: { browserTabId: 1, conversationId: requestId, sessionId: requestId,
              scopeId: requestId, projectPath: dir, persistenceRootPath: join(dir, 'persist') },
            runtime: { provider: 'codex-bridge', model: CODEX_BRIDGE_DEFAULT_RUNTIME_MODEL_ID,
              intelligenceLevel: 'medium', speed: 'standard', agentExecutionMode: 'project', permissionMode: 'ask' },
            openBrowserTabs: [],
          },
          request: { scopeId: requestId, messages: [
            { id: 'user-start', role: 'user', parts: [{ type: 'text', text: 'Begin.' }] },
          ] },
        },
        sink: {
          readyForSteer: () => { delivery ??= steerCodexBridgeRun(requestId, 'Use the new approach') },
          emitCanonicalEvents: () => {},
          authFallback: message => assert.fail(message),
          end: payload => { endPayloads.push(payload) },
        },
      })
      assert.ok(delivery, 'native readiness must release the waiting steer')
      await delivery
      const receipt = JSON.parse(await readFile(receiptPath, 'utf8'))
      assert.equal(receipt.threadId, 'thread-steer')
      assert.equal(receipt.expectedTurnId, 'turn-steer')
      assert.ok(receipt.input.some((item: { text?: string }) => item.text === 'Use the new approach'))
      assert.equal(endPayloads.at(-1)?.ok, true)
    } finally {
      abortCodexBridgeRun(requestId)
      restoreResourcesPath()
      await rm(dir, { recursive: true, force: true })
    }
  })
}
