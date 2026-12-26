import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createServer, get, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'

import type { OAuthCredentials } from '@earendil-works/pi-ai/oauth'
import {
  INFERENCE_AZURE_OPENAI_PROVIDER_ID,
  INFERENCE_PROVIDERS,
  type InferenceProviderId,
} from '../../src/shared/agent-auth/inference-providers.ts'

import {
  clearOAuthProviderAuth,
  clearOpenAICodexAuth,
  createOpenAICodexCredentialsFromIdToken,
  ensureModelsConfigFile,
  ensureProviderAuthConfig,
  ensureProviderModelsConfig,
  getLegacyAgentDir,
  getAgentDir,
  getAzureOpenAIDeploymentNameMap,
  getAuthPath,
  getModelsPath,
  getProviderCredentialAuthStatus,
  getProviderAuthStatus,
  hasOAuthProviderAuth,
  hasOpenAICodexAuth,
  hasProviderAuth,
  loginToAnthropicOAuth,
  loginToOpenAICodex,
  migrateLegacyAgentConfigIfNeeded,
  parseAnthropicAuthorizationInput,
  parseOpenAICodexAuthorizationInput,
  INFERENCE_ANTHROPIC_PROVIDER_ID,
  INFERENCE_OPENAI_API_PROVIDER_ID,
  INFERENCE_OPENAI_CODEX_PROVIDER_ID,
  readAuthFile,
  refreshOAuthProviderAuth,
  requestClaudeCodeLongLivedToken,
  saveOAuthProviderAuth,
  saveOpenAICodexAuth,
  saveProviderApiKey,
  writeAuthFile,
  __anthropicAuthTest,
  __openAICodexAuthTest,
} from '../../src/main/lib/agent-auth/provider-auth.ts'

function credentials(overrides: Partial<OAuthCredentials> = {}): OAuthCredentials {
  return {
    access: 'access-token',
    refresh: 'refresh-token',
    expires: Date.now() + 60_000,
    accountId: 'chatgpt-account',
    ...overrides,
  }
}

function fakeJwt(payload: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${encode({ alg: 'none' })}.${encode(payload)}.signature`
}

function stripJsonCommentsForTest(input: string): string {
  return input
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
}

function parseModelsJsonForTest<T>(input: string): T {
  return JSON.parse(stripJsonCommentsForTest(input)) as T
}

async function tempAuthPath(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'radius-pi-auth-'))
  return join(dir, 'nested', 'auth.json')
}

async function withEnv<T>(
  updates: Record<string, string | undefined>,
  run: () => T | Promise<T>,
): Promise<T> {
  const previous = new Map<string, string | undefined>()
  for (const [key, value] of Object.entries(updates)) {
    previous.set(key, process.env[key])
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }

  try {
    return await run()
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  }
}

function listenOn(host: string, port = 0): Promise<{ server: Server; port: number }> {
  return new Promise((resolve, reject) => {
    const server = createServer((_request, response) => {
      response.statusCode = 204
      response.end()
    })
    const onError = (error: Error) => {
      reject(error)
    }
    server.once('error', onError)
    server.listen(port, host, () => {
      server.off('error', onError)
      const address = server.address()
      if (!address || typeof address !== 'object') {
        reject(new Error('Missing test server address.'))
        return
      }
      resolve({ server, port: address.port })
    })
  })
}

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('waitFor timed out')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    if (!server.listening) {
      resolve()
      return
    }
    server.close(() => resolve())
  })
}

function requestUrl(url: string): Promise<{ statusCode: number; body: string }> {
  return new Promise((resolve, reject) => {
    const request = get(url, (response) => {
      const chunks: Buffer[] = []
      response.on('data', (chunk: Buffer) => chunks.push(chunk))
      response.on('end', () => {
        resolve({
          statusCode: response.statusCode ?? 0,
          body: Buffer.concat(chunks).toString('utf8'),
        })
      })
    })
    request.on('error', reject)
  })
}

async function supportsDualLoopback(): Promise<boolean> {
  let first: { server: Server; port: number } | undefined
  let second: { server: Server; port: number } | undefined
  try {
    first = await listenOn('127.0.0.1')
    second = await listenOn('::1', first.port)
    return true
  } catch {
    return false
  } finally {
    if (second) await closeServer(second.server)
    if (first) await closeServer(first.server)
  }
}

function fakeListeningServer(): Server {
  let listening = true
  return {
    get listening() {
      return listening
    },
    close(callback?: () => void) {
      listening = false
      callback?.()
      return this
    },
  } as unknown as Server
}

test('provider auth path resolves inside the provider directory', () => {
  assert.equal(getAuthPath('/tmp/radius-pi-agent'), '/tmp/radius-pi-agent/auth.json')
})

test('provider directory defaults inside Radius Browser home unless explicitly overridden', async () => {
  const radiusHome = await mkdtemp(join(tmpdir(), 'radius-browser-home-'))
  const explicitAgentDir = join(radiusHome, 'explicit-pi-agent')

  await withEnv({
    PI_CODING_AGENT_DIR: undefined,
    RADIUS_HOME: radiusHome,
  }, () => {
    assert.equal(getAgentDir(), join(radiusHome, 'pi', 'agent'))
    assert.equal(getAuthPath(), join(radiusHome, 'pi', 'agent', 'auth.json'))
    assert.equal(getModelsPath(), join(radiusHome, 'pi', 'agent', 'models.json'))
  })

  await withEnv({
    PI_CODING_AGENT_DIR: explicitAgentDir,
    RADIUS_HOME: radiusHome,
  }, () => {
    assert.equal(getAgentDir(), explicitAgentDir)
    assert.equal(getAuthPath(), join(explicitAgentDir, 'auth.json'))
  })
})

test('legacy provider auth and models config migrate into Radius Browser home', async () => {
  const radiusHome = await mkdtemp(join(tmpdir(), 'radius-browser-home-'))
  const legacyAgentDir = await mkdtemp(join(tmpdir(), 'legacy-pi-agent-'))
  const legacyAuth = `${JSON.stringify({
    [INFERENCE_OPENAI_CODEX_PROVIDER_ID]: {
      type: 'oauth',
      ...credentials(),
    },
  }, null, 2)}\n`
  const legacyModels = `${JSON.stringify({
    providers: {
      [INFERENCE_OPENAI_API_PROVIDER_ID]: {
        apiKey: 'OPENAI_API_KEY',
      },
    },
  }, null, 2)}\n`

  await writeFile(join(legacyAgentDir, 'auth.json'), legacyAuth)
  await writeFile(join(legacyAgentDir, 'models.json'), legacyModels)

  await withEnv({
    PI_CODING_AGENT_DIR: undefined,
    RADIUS_HOME: radiusHome,
  }, async () => {
    migrateLegacyAgentConfigIfNeeded({ legacyAgentDir })

    const targetAgentDir = join(radiusHome, 'pi', 'agent')
    assert.equal(await readFile(join(targetAgentDir, 'auth.json'), 'utf8'), legacyAuth)
    assert.equal(await readFile(join(targetAgentDir, 'models.json'), 'utf8'), legacyModels)
    assert.notEqual(getLegacyAgentDir(), targetAgentDir)
  })
})

test('ensureModelsConfigFile migrates legacy models before creating fallback config', async () => {
  const home = await mkdtemp(join(tmpdir(), 'radius-home-'))
  const radiusHome = await mkdtemp(join(tmpdir(), 'radius-browser-home-'))
  const legacyAgentDir = join(home, '.pi', 'agent')
  const legacyModels = `${JSON.stringify({
    providers: {
      [INFERENCE_OPENAI_API_PROVIDER_ID]: {
        apiKey: 'OPENAI_API_KEY',
      },
    },
  }, null, 2)}\n`

  await mkdir(legacyAgentDir, { recursive: true })
  await writeFile(join(legacyAgentDir, 'models.json'), legacyModels)

  await withEnv({
    HOME: home,
    PI_CODING_AGENT_DIR: undefined,
    RADIUS_HOME: radiusHome,
  }, async () => {
    const modelsPath = getModelsPath()
    assert.equal(await ensureModelsConfigFile(), modelsPath)
    assert.equal(await readFile(modelsPath, 'utf8'), legacyModels)
  })
})

test('legacy provider config migration skips individual copy failures', async () => {
  const radiusHome = await mkdtemp(join(tmpdir(), 'radius-browser-home-'))
  const legacyAgentDir = await mkdtemp(join(tmpdir(), 'legacy-pi-agent-'))
  const legacyModels = `${JSON.stringify({
    providers: {
      [INFERENCE_OPENAI_API_PROVIDER_ID]: {
        apiKey: 'OPENAI_API_KEY',
      },
    },
  }, null, 2)}\n`

  await mkdir(join(legacyAgentDir, 'auth.json'))
  await writeFile(join(legacyAgentDir, 'models.json'), legacyModels)

  await withEnv({
    PI_CODING_AGENT_DIR: undefined,
    RADIUS_HOME: radiusHome,
  }, async () => {
    migrateLegacyAgentConfigIfNeeded({ legacyAgentDir })

    const targetAgentDir = join(radiusHome, 'pi', 'agent')
    await assert.rejects(readFile(join(targetAgentDir, 'auth.json'), 'utf8'))
    assert.equal(await readFile(join(targetAgentDir, 'models.json'), 'utf8'), legacyModels)
  })
})

test('legacy provider config migration retries after copy failures', async () => {
  const radiusHome = await mkdtemp(join(tmpdir(), 'radius-browser-home-'))
  const legacyAgentDir = await mkdtemp(join(tmpdir(), 'legacy-pi-agent-'))
  const legacyAuth = `${JSON.stringify({
    [INFERENCE_OPENAI_CODEX_PROVIDER_ID]: {
      type: 'oauth',
      ...credentials(),
    },
  }, null, 2)}\n`

  await mkdir(join(legacyAgentDir, 'auth.json'))

  await withEnv({
    PI_CODING_AGENT_DIR: undefined,
    RADIUS_HOME: radiusHome,
  }, async () => {
    migrateLegacyAgentConfigIfNeeded({ legacyAgentDir })
    const targetAgentDir = join(radiusHome, 'pi', 'agent')
    await assert.rejects(readFile(join(targetAgentDir, 'auth.json'), 'utf8'))

    await rm(join(legacyAgentDir, 'auth.json'), { recursive: true })
    await writeFile(join(legacyAgentDir, 'auth.json'), legacyAuth)
    migrateLegacyAgentConfigIfNeeded({ legacyAgentDir })

    assert.equal(await readFile(join(targetAgentDir, 'auth.json'), 'utf8'), legacyAuth)
  })
})

test('saving ChatGPT OAuth credentials preserves other Pi providers', async () => {
  const authPath = await tempAuthPath()

  await writeAuthFile({
    anthropic: {
      type: 'api_key',
      key: 'sk-ant-existing',
    },
  }, authPath)
  await saveOpenAICodexAuth(credentials(), authPath)

  const auth = await readAuthFile(authPath)
  const chatgpt = auth[INFERENCE_OPENAI_CODEX_PROVIDER_ID]
  assert.equal(auth.anthropic?.type, 'api_key')
  assert.equal(chatgpt?.type, 'oauth')
  assert.equal(chatgpt?.type === 'oauth' ? chatgpt.access : undefined, 'access-token')
  assert.equal(chatgpt?.type === 'oauth' ? chatgpt.refresh : undefined, 'refresh-token')
  assert.equal(await hasOpenAICodexAuth(authPath), true)

  if (process.platform !== 'win32') {
    const mode = (await stat(authPath)).mode & 0o777
    assert.equal(mode, 0o600)
  }
})

test('clearing ChatGPT OAuth credentials removes only the ChatGPT entry', async () => {
  const authPath = await tempAuthPath()

  await writeAuthFile({
    [INFERENCE_OPENAI_CODEX_PROVIDER_ID]: {
      type: 'oauth',
      ...credentials(),
    },
    anthropic: {
      type: 'api_key',
      key: 'sk-ant-existing',
    },
  }, authPath)

  await clearOpenAICodexAuth(authPath)

  const auth = await readAuthFile(authPath)
  assert.equal(auth[INFERENCE_OPENAI_CODEX_PROVIDER_ID], undefined)
  assert.equal(auth.anthropic?.type, 'api_key')
  assert.equal(await hasOpenAICodexAuth(authPath), false)
})

test('saving inference provider OAuth credentials targets the selected provider', async () => {
  const authPath = await tempAuthPath()

  await writeAuthFile({
    [INFERENCE_OPENAI_CODEX_PROVIDER_ID]: {
      type: 'oauth',
      ...credentials({ access: 'codex-access' }),
    },
  }, authPath)

  await saveOAuthProviderAuth('anthropic', credentials({ access: 'claude-access' }), authPath)

  let auth = await readAuthFile(authPath)
  assert.equal(auth[INFERENCE_OPENAI_CODEX_PROVIDER_ID]?.type === 'oauth' ? auth[INFERENCE_OPENAI_CODEX_PROVIDER_ID].access : undefined, 'codex-access')
  assert.equal(auth.anthropic?.type === 'oauth' ? auth.anthropic.access : undefined, 'claude-access')
  assert.equal(await hasOAuthProviderAuth('anthropic', authPath), true)
  assert.deepEqual(await getProviderAuthStatus('anthropic', authPath), {
    connected: true,
    source: 'auth-file',
    credentialType: 'oauth',
  })

  await clearOAuthProviderAuth('anthropic', authPath)
  auth = await readAuthFile(authPath)
  assert.equal(auth.anthropic, undefined)
  assert.equal(await hasOpenAICodexAuth(authPath), true)
})

test('saving API key provider auth writes auth.json and prioritizes the selected provider', async () => {
  const authPath = await tempAuthPath()

  await writeAuthFile({
    deepseek: {
      type: 'api_key',
      key: 'sk-deepseek-existing',
    },
  }, authPath)

  await saveProviderApiKey(INFERENCE_OPENAI_API_PROVIDER_ID, '  sk-openai-nux  ', authPath)

  const auth = await readAuthFile(authPath)
  assert.deepEqual(Object.keys(auth), [INFERENCE_OPENAI_API_PROVIDER_ID, 'deepseek'])
  assert.deepEqual(auth[INFERENCE_OPENAI_API_PROVIDER_ID], {
    type: 'api_key',
    key: 'sk-openai-nux',
  })
  assert.equal(auth.deepseek?.type === 'api_key' ? auth.deepseek.key : undefined, 'sk-deepseek-existing')
  assert.deepEqual(await getProviderAuthStatus(INFERENCE_OPENAI_API_PROVIDER_ID, authPath), {
    connected: true,
    source: 'auth-file',
    credentialType: 'api-key',
  })
})

test('saving Anthropic API key auth selects the Claude API-key credential path', async () => {
  const authPath = await tempAuthPath()

  await writeAuthFile({
    [INFERENCE_ANTHROPIC_PROVIDER_ID]: {
      type: 'oauth',
      ...credentials({ access: 'claude-oauth-access' }),
    },
  }, authPath)

  await saveProviderApiKey(INFERENCE_ANTHROPIC_PROVIDER_ID, 'sk-anthropic-nux', authPath)

  const auth = await readAuthFile(authPath)
  assert.deepEqual(auth[INFERENCE_ANTHROPIC_PROVIDER_ID], {
    type: 'api_key',
    key: 'sk-anthropic-nux',
  })
  assert.deepEqual(await getProviderAuthStatus(INFERENCE_ANTHROPIC_PROVIDER_ID, authPath), {
    connected: true,
    source: 'auth-file',
    credentialType: 'api-key',
  })
  assert.deepEqual(await getProviderCredentialAuthStatus(INFERENCE_ANTHROPIC_PROVIDER_ID, 'api-key', authPath), {
    connected: true,
    source: 'auth-file',
    credentialType: 'api-key',
  })
  assert.deepEqual(await getProviderCredentialAuthStatus(INFERENCE_ANTHROPIC_PROVIDER_ID, 'oauth', authPath), {
    connected: false,
    source: 'none',
    credentialType: 'none',
  })
})

test('configured provider auth accepts API key fallback while OAuth check stays strict', async () => {
  const authPath = await tempAuthPath()

  await writeAuthFile({
    [INFERENCE_OPENAI_CODEX_PROVIDER_ID]: {
      type: 'api_key',
      key: 'sk-openai-codex-existing',
    },
  }, authPath)

  assert.equal(await hasProviderAuth(INFERENCE_OPENAI_CODEX_PROVIDER_ID, authPath), true)
  assert.equal(await hasOpenAICodexAuth(authPath), true)
  assert.equal(await hasOAuthProviderAuth(INFERENCE_OPENAI_CODEX_PROVIDER_ID, authPath), false)
})

test('OpenAI API provider auth accepts runtime OPENAI_API_KEY', async () => {
  const authPath = await tempAuthPath()
  const previous = process.env.OPENAI_API_KEY
  process.env.OPENAI_API_KEY = 'sk-test-openai-provider-key'

  try {
    assert.equal(await hasProviderAuth(INFERENCE_OPENAI_API_PROVIDER_ID, authPath), true)
    assert.deepEqual(await getProviderAuthStatus(INFERENCE_OPENAI_API_PROVIDER_ID, authPath), {
      connected: true,
      source: 'environment',
      credentialType: 'api-key',
    })
    assert.equal(await hasOAuthProviderAuth(INFERENCE_OPENAI_API_PROVIDER_ID, authPath), false)
  } finally {
    if (previous === undefined) delete process.env.OPENAI_API_KEY
    else process.env.OPENAI_API_KEY = previous
  }
})

test('provider auth config files are editable provider auth and models.json files', async () => {
  const authPath = await tempAuthPath()
  const modelsPath = getModelsPath(dirname(authPath))

  assert.equal(await ensureProviderAuthConfig('deepseek', authPath), authPath)
  let auth = await readAuthFile(authPath)
  assert.deepEqual(auth.deepseek, { type: 'api_key', key: '' })
  assert.deepEqual(await getProviderAuthStatus('deepseek', authPath), {
    connected: false,
    source: 'none',
    credentialType: 'none',
  })

  auth.deepseek = { type: 'api_key', key: 'sk-deepseek' }
  await writeAuthFile(auth, authPath)
  assert.deepEqual(await getProviderAuthStatus('deepseek', authPath), {
    connected: true,
    source: 'auth-file',
    credentialType: 'api-key',
  })

  const existingAuth = {
    xai: { type: 'api_key' as const, key: 'sk-xai' },
    deepseek: { type: 'api_key' as const, key: 'sk-deepseek' },
  }
  await writeAuthFile(existingAuth, authPath)
  assert.equal(await ensureProviderAuthConfig('deepseek', authPath), authPath)
  auth = await readAuthFile(authPath)
  assert.deepEqual(auth, existingAuth)

  await clearOAuthProviderAuth('deepseek', authPath)
  auth = await readAuthFile(authPath)
  assert.equal(auth.deepseek, undefined)

  assert.equal(await ensureModelsConfigFile(modelsPath), modelsPath)
  await writeFile(modelsPath, `${JSON.stringify({
    providers: {
      deepseek: {
        apiKey: 'DEEPSEEK_API_KEY',
        models: [{ id: 'deepseek-chat' }],
      },
      'azure-openai-responses': {
        apiKey: 'AZURE_OPENAI_API_KEY',
        headers: {},
      },
    },
  }, null, 2)}\n`)

  assert.equal(await ensureProviderModelsConfig('deepseek', modelsPath), modelsPath)

  assert.deepEqual(await getProviderAuthStatus('deepseek', authPath), {
    connected: true,
    source: 'models-json',
    credentialType: 'api-key',
  })

  const modelsJson = parseModelsJsonForTest<{ providers?: Record<string, unknown> }>(
    await readFile(modelsPath, 'utf8'),
  )
  assert.ok(modelsJson.providers?.deepseek)
  assert.deepEqual(Object.keys(modelsJson.providers ?? {}), ['deepseek', 'azure-openai-responses'])
})

test('Anthropic OAuth and API key auth statuses are reported separately', async () => {
  const authPath = await tempAuthPath()
  const modelsPath = getModelsPath(dirname(authPath))

  await writeAuthFile({
    anthropic: { type: 'oauth', ...credentials({ access: 'claude-access' }) },
  }, authPath)
  await ensureModelsConfigFile(modelsPath)
  await writeFile(modelsPath, `${JSON.stringify({
    providers: {
      'azure-openai-responses': {
        apiKey: 'AZURE_OPENAI_API_KEY',
        headers: {},
      },
      anthropic: {
        apiKey: 'ANTHROPIC_API_KEY',
        headers: {},
      },
    },
  }, null, 2)}\n`)
  assert.equal(await ensureProviderModelsConfig('anthropic', modelsPath), modelsPath)

  assert.deepEqual(await getProviderAuthStatus('anthropic', authPath), {
    connected: true,
    source: 'auth-file',
    credentialType: 'oauth',
  })
  assert.deepEqual(await getProviderCredentialAuthStatus('anthropic', 'oauth', authPath), {
    connected: true,
    source: 'auth-file',
    credentialType: 'oauth',
  })
  assert.deepEqual(await getProviderCredentialAuthStatus('anthropic', 'api-key', authPath), {
    connected: true,
    source: 'models-json',
    credentialType: 'api-key',
  })
  const modelsJson = parseModelsJsonForTest<{ providers?: Record<string, unknown> }>(
    await readFile(modelsPath, 'utf8'),
  )
  assert.deepEqual(Object.keys(modelsJson.providers ?? {}), ['azure-openai-responses', 'anthropic'])
})

test('provider-specific config helpers surface every API-key provider first', async () => {
  const apiKeyProviders = INFERENCE_PROVIDERS.filter((provider) => provider.authKind === 'api-key')
  const fallbackProvider = 'openai' as InferenceProviderId
  const alternateProvider = 'deepseek' as InferenceProviderId

  for (const provider of apiKeyProviders) {
    const authPath = await tempAuthPath()
    const modelsPath = getModelsPath(dirname(authPath))
    const distractorProvider = provider.id === fallbackProvider ? alternateProvider : fallbackProvider

    const existingAuth = {
      [distractorProvider]: { type: 'api_key' as const, key: 'sk-distractor' },
    }
    await writeAuthFile(existingAuth, authPath)
    assert.equal(await ensureProviderAuthConfig(provider.id, authPath), authPath)
    const auth = await readAuthFile(authPath)
    assert.deepEqual(auth, {
      [provider.id]: { type: 'api_key', key: '' },
      ...existingAuth,
    })

    await ensureModelsConfigFile(modelsPath)
    await writeFile(modelsPath, `${JSON.stringify({
      providers: {
        [distractorProvider]: {
          apiKey: 'DISTRACTOR_API_KEY',
          headers: {},
        },
      },
    }, null, 2)}\n`)
    assert.equal(await ensureProviderModelsConfig(provider.id, modelsPath), modelsPath)
    const modelsJson = parseModelsJsonForTest<{ providers?: Record<string, unknown> }>(
      await readFile(modelsPath, 'utf8'),
    )
    assert.equal(Object.keys(modelsJson.providers ?? {})[0], provider.id)
  }
})

test('provider config helpers do not rewrite existing provider entries', async () => {
  const authPath = await tempAuthPath()
  const modelsPath = getModelsPath(dirname(authPath))

  await writeAuthFile({
    xai: { type: 'api_key', key: 'sk-xai' },
    deepseek: { type: 'api_key', key: 'sk-deepseek' },
  }, authPath)
  const authBefore = await readFile(authPath, 'utf8')
  assert.equal(await ensureProviderAuthConfig('deepseek', authPath), authPath)
  assert.equal(await readFile(authPath, 'utf8'), authBefore)

  await ensureModelsConfigFile(modelsPath)
  await writeFile(modelsPath, `${JSON.stringify({
    providers: {
      xai: {
        apiKey: 'XAI_API_KEY',
        headers: {},
      },
      deepseek: {
        apiKey: 'DEEPSEEK_API_KEY',
        headers: {},
      },
    },
  }, null, 2)}\n`)
  const modelsBefore = await readFile(modelsPath, 'utf8')
  assert.equal(await ensureProviderModelsConfig('deepseek', modelsPath), modelsPath)
  assert.equal(await readFile(modelsPath, 'utf8'), modelsBefore)
})

test('Azure OpenAI models.json config includes base URL and deployment affordances', async () => {
  const authPath = await tempAuthPath()
  const modelsPath = getModelsPath(dirname(authPath))

  await ensureModelsConfigFile(modelsPath)
  assert.equal(await ensureProviderModelsConfig(INFERENCE_AZURE_OPENAI_PROVIDER_ID, modelsPath), modelsPath)
  let modelsText = await readFile(modelsPath, 'utf8')
  assert.match(modelsText, /\/\/ Azure OpenAI Responses:/)
  assert.match(modelsText, /\/\/ Map Pi\/OpenAI model IDs to Azure deployment names\./)
  let modelsJson = parseModelsJsonForTest<{
    providers?: Record<string, {
      apiKey?: unknown
      baseUrl?: unknown
      deploymentMap?: unknown
      deploymentName?: unknown
      headers?: unknown
      models?: unknown
    }>
  }>(modelsText)
  assert.deepEqual(modelsJson.providers?.[INFERENCE_AZURE_OPENAI_PROVIDER_ID], {
    apiKey: 'AZURE_OPENAI_API_KEY',
    headers: {},
    baseUrl: 'https://YOUR_RESOURCE_NAME.openai.azure.com/openai/v1',
    deploymentName: 'YOUR_DEPLOYMENT_NAME',
    deploymentMap: {
      'gpt-5.5': 'YOUR_DEPLOYMENT_NAME',
    },
  })
  assert.deepEqual(await getProviderAuthStatus(INFERENCE_AZURE_OPENAI_PROVIDER_ID, authPath), {
    connected: true,
    source: 'models-json',
    credentialType: 'api-key',
  })

  await writeFile(modelsPath, `${JSON.stringify({
    providers: {
      [INFERENCE_AZURE_OPENAI_PROVIDER_ID]: {
        apiKey: 'AZURE_OPENAI_API_KEY',
        headers: {},
      },
    },
  }, null, 2)}\n`)
  assert.equal(await ensureProviderModelsConfig(INFERENCE_AZURE_OPENAI_PROVIDER_ID, modelsPath), modelsPath)
  modelsJson = parseModelsJsonForTest<{
    providers?: Record<string, {
      apiKey?: unknown
      baseUrl?: unknown
      deploymentMap?: unknown
      deploymentName?: unknown
      headers?: unknown
      models?: unknown
    }>
  }>(await readFile(modelsPath, 'utf8'))
  assert.equal(
    modelsJson.providers?.[INFERENCE_AZURE_OPENAI_PROVIDER_ID]?.baseUrl,
    'https://YOUR_RESOURCE_NAME.openai.azure.com/openai/v1',
  )
  assert.deepEqual(
    modelsJson.providers?.[INFERENCE_AZURE_OPENAI_PROVIDER_ID]?.deploymentMap,
    {
      'gpt-5.5': 'YOUR_DEPLOYMENT_NAME',
    },
  )

  await writeFile(modelsPath, `${JSON.stringify({
    providers: {
      [INFERENCE_AZURE_OPENAI_PROVIDER_ID]: {
        apiKey: 'AZURE_OPENAI_API_KEY',
        headers: {},
        baseUrl: 'https://my-resource.openai.azure.com/openai/deployments/radius-gpt-55/responses?api-version=2025-04-01-preview',
      },
    },
  }, null, 2)}\n`)
  assert.equal(await ensureProviderModelsConfig(INFERENCE_AZURE_OPENAI_PROVIDER_ID, modelsPath), modelsPath)
  modelsText = await readFile(modelsPath, 'utf8')
  assert.match(modelsText, /\/\/ If you paste a \/openai\/deployments\/<name>\/responses URL/)
  modelsJson = parseModelsJsonForTest<{
    providers?: Record<string, {
      apiKey?: unknown
      baseUrl?: unknown
      deploymentMap?: unknown
      deploymentName?: unknown
      headers?: unknown
      models?: unknown
    }>
  }>(modelsText)
  assert.deepEqual(modelsJson.providers?.[INFERENCE_AZURE_OPENAI_PROVIDER_ID], {
    apiKey: 'AZURE_OPENAI_API_KEY',
    headers: {},
    baseUrl: 'https://my-resource.openai.azure.com/openai/v1',
    deploymentName: 'radius-gpt-55',
    deploymentMap: {
      'gpt-5.5': 'radius-gpt-55',
    },
  })
  assert.equal(getAzureOpenAIDeploymentNameMap(modelsPath), 'gpt-5.5=radius-gpt-55')

  const modelsBefore = await readFile(modelsPath, 'utf8')
  assert.equal(await ensureProviderModelsConfig(INFERENCE_AZURE_OPENAI_PROVIDER_ID, modelsPath), modelsPath)
  assert.equal(await readFile(modelsPath, 'utf8'), modelsBefore)
})

test('OpenAI Codex callback server uses preferred port when both loopbacks bind', async (t) => {
  if (!await supportsDualLoopback()) {
    t.skip('dual loopback binding is unavailable on this host')
    return
  }

  const probe = await listenOn('127.0.0.1')
  const preferredPort = probe.port
  await closeServer(probe.server)

  const server = await __openAICodexAuthTest.startOpenAICodexLocalServer('expected-state', {
    preferredPort,
  })
  try {
    assert.equal(server.port, preferredPort)
    assert.equal(server.redirectUri, __openAICodexAuthTest.createOpenAICodexRedirectUri(preferredPort))
    assert.equal(server.usedFallbackPort, false)
    assert.deepEqual(server.boundHosts.sort(), ['127.0.0.1', '::1'])
  } finally {
    server.close()
  }
})

test('OpenAI Codex callback server keeps preferred port when one loopback host is occupied', async (t) => {
  if (!await supportsDualLoopback()) {
    t.skip('dual loopback binding is unavailable on this host')
    return
  }

  const blocker = await listenOn('127.0.0.1')
  const server = await __openAICodexAuthTest.startOpenAICodexLocalServer('expected-state', {
    preferredPort: blocker.port,
  })
  try {
    assert.equal(server.usedFallbackPort, false)
    assert.equal(server.port, blocker.port)
    assert.equal(server.redirectUri, __openAICodexAuthTest.createOpenAICodexRedirectUri(blocker.port))
    assert.deepEqual(server.boundHosts, ['::1'])
    assert.equal(server.bindFailures.some((failure) => failure.host === '127.0.0.1'), true)
  } finally {
    server.close()
    await closeServer(blocker.server)
  }
})

test('OpenAI Codex callback server retries dynamic bind when preferred port fails on every host', async () => {
  const preferredPort = 49_998
  let nextDynamicPort = 61_000
  let simulatedSecondHostFailures = 0

  __openAICodexAuthTest.setCallbackListenForTesting(async (_createCallbackServer, host, port) => {
    if (port === preferredPort) {
      return {
        host,
        port,
        code: 'EADDRINUSE',
        error: 'simulated preferred-port conflict',
      }
    }

    if (host === '127.0.0.1' && port === 0) {
      const selectedPort = nextDynamicPort
      nextDynamicPort += 1
      return {
        host,
        port: selectedPort,
        server: fakeListeningServer(),
      }
    }

    if (host === '::1' && port === 61_000 && simulatedSecondHostFailures === 0) {
      simulatedSecondHostFailures += 1
      return {
        host,
        port,
        code: 'EADDRINUSE',
        error: 'simulated dynamic-port race',
      }
    }

    return {
      host,
      port,
      server: fakeListeningServer(),
    }
  })

  try {
    const server = await __openAICodexAuthTest.startOpenAICodexLocalServer('expected-state', {
      preferredPort,
    })
    try {
      assert.equal(server.usedFallbackPort, true)
      assert.equal(server.port, 61_001)
      assert.equal(server.bindFailures.some((failure) => failure.host === '::1' && failure.port === 61_000), true)
      assert.equal(simulatedSecondHostFailures, 1)
    } finally {
      server.close()
    }
  } finally {
    __openAICodexAuthTest.setCallbackListenForTesting(null)
  }
})

test('OpenAI Codex callback server reports a clear error when no dual-loopback port binds', async () => {
  await assert.rejects(
    __openAICodexAuthTest.startOpenAICodexLocalServer('expected-state', {
      hosts: ['203.0.113.1', '203.0.113.2'],
      preferredPort: 49_997,
      dynamicPortAttempts: 1,
    }),
    /dual-loopback localhost port/,
  )
})

test('OpenAI Codex callback parser accepts authorization-code redirects', () => {
  const result = parseOpenAICodexAuthorizationInput('http://localhost:32123/auth/callback?code=abc123&state=expected', 'expected')
  assert.deepEqual(result, { type: 'code', code: 'abc123' })
})

test('OpenAI Codex callback parser accepts simplified id-token success redirects', () => {
  const idToken = fakeJwt({
    exp: 4_102_444_800,
    'https://api.openai.com/auth': {
      chatgpt_account_id: 'chatgpt-account',
    },
  })

  const result = parseOpenAICodexAuthorizationInput(`http://localhost:45678/success?id_token=${idToken}`, 'expected')
  assert.deepEqual(result, { type: 'id_token', idToken })

  const credentials = createOpenAICodexCredentialsFromIdToken(idToken)
  assert.equal(credentials.access, idToken)
  assert.equal(credentials.refresh, idToken)
  assert.equal(credentials.accountId, 'chatgpt-account')
  assert.equal(credentials.expires, 4_102_444_800_000)
})

test('OpenAI Codex callback parser rejects mismatched authorization state', () => {
  assert.throws(
    () => parseOpenAICodexAuthorizationInput('http://localhost:32123/auth/callback?code=abc123&state=wrong', 'expected'),
    /State mismatch/,
  )
})

test('OpenAI Codex authorization URL matches bundled Pi OAuth parameters', async () => {
  const flow = await __openAICodexAuthTest.createOpenAICodexAuthorizationFlow(
    'expected-state',
    'http://localhost:1455/auth/callback',
  )
  const url = new URL(flow.url)

  assert.equal(url.origin, 'https://auth.openai.com')
  assert.equal(url.pathname, '/oauth/authorize')
  assert.equal(url.searchParams.get('response_type'), 'code')
  assert.equal(url.searchParams.get('client_id'), 'app_EMoamEEZ73f0CkXaXp7hrann')
  assert.equal(url.searchParams.get('redirect_uri'), 'http://localhost:1455/auth/callback')
  assert.equal(url.searchParams.get('scope'), 'openid profile email offline_access')
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(url.searchParams.get('state'), 'expected-state')
  assert.equal(url.searchParams.get('id_token_add_organizations'), 'true')
  assert.equal(url.searchParams.get('codex_cli_simplified_flow'), 'true')
  assert.equal(url.searchParams.get('originator'), 'pi')
})

test('Claude Code authorization URL matches installed CLI OAuth parameters', async () => {
  const flow = await __anthropicAuthTest.createAnthropicAuthorizationFlow(
    'expected-state',
    'http://localhost:53692/callback',
  )
  const url = new URL(flow.url)

  assert.equal(url.origin, 'https://claude.com')
  assert.equal(url.pathname, '/cai/oauth/authorize')
  assert.equal(url.searchParams.get('code'), 'true')
  assert.equal(url.searchParams.get('client_id'), '9d1c250a-e61b-44d9-88ed-5944d1962f5e')
  assert.equal(url.searchParams.get('response_type'), 'code')
  assert.equal(url.searchParams.get('redirect_uri'), 'http://localhost:53692/callback')
  assert.equal(
    url.searchParams.get('scope'),
    'org:create_api_key user:profile user:inference user:sessions:claude_code user:mcp_servers user:file_upload',
  )
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(url.searchParams.get('state'), 'expected-state')
})

test('Claude Code callback parser accepts authorization-code redirects', () => {
  const result = parseAnthropicAuthorizationInput('http://localhost:53692/callback?code=abc123&state=expected', 'expected')
  assert.deepEqual(result, { code: 'abc123', state: 'expected' })
})

test('Claude Code callback server returns a confirmation page on localhost callback', async (t) => {
  if (!await supportsDualLoopback()) {
    t.skip('dual loopback binding is unavailable on this host')
    return
  }

  const probe = await listenOn('127.0.0.1')
  const preferredPort = probe.port
  await closeServer(probe.server)

  const server = await __anthropicAuthTest.startAnthropicLocalServer('expected-state', {
    preferredPort,
  })
  try {
    assert.equal(server.port, preferredPort)
    assert.equal(server.redirectUri, __anthropicAuthTest.createAnthropicRedirectUri(preferredPort))
    assert.deepEqual(server.boundHosts.sort(), ['127.0.0.1', '::1'])

    const response = await requestUrl(`http://[::1]:${preferredPort}/callback?code=mock-code&state=expected-state`)
    assert.equal(response.statusCode, 200)
    assert.match(response.body, /You&#39;re all set\./)
    assert.doesNotMatch(response.body, /Signed in to/)
    assert.match(response.body, /<link rel="icon" type="image\/png" href="data:image\/png;base64,/)
    assert.match(response.body, /radius-auth-hero-image/)
    assert.match(response.body, /radius-auth-round-logo/)
    assert.doesNotMatch(response.body, /radius-auth-logomark/)
    assert.match(response.body, /Return to Radius to continue\./)
    assert.doesNotMatch(response.body, /font-family: "Atelia"/)
    assert.match(response.body, /font-family: "DM Sans"/)
    assert.match(response.body, /data:image\/jpeg;base64/)
    assert.match(response.body, /data:image\/png;base64/)
    assert.deepEqual(await server.waitForCallback(), { code: 'mock-code', state: 'expected-state' })
  } finally {
    server.close()
  }
})

test('OpenAI Codex login can be cancelled while waiting for the browser callback', async () => {
  const authPath = await tempAuthPath()
  const controller = new AbortController()
  let promptCalled = false

  await assert.rejects(
    loginToOpenAICodex({
      authPath,
      signal: controller.signal,
      openExternal: async () => {
        controller.abort()
      },
      onPrompt: async () => {
        promptCalled = true
        return ''
      },
    }),
    (error) => error instanceof Error && error.name === 'AbortError',
  )

  assert.equal(promptCalled, false)
  assert.equal(await hasOpenAICodexAuth(authPath), false)
})

test('Claude Code login can be cancelled while waiting for the browser callback', async () => {
  const authPath = await tempAuthPath()
  const controller = new AbortController()

  await assert.rejects(
    loginToAnthropicOAuth({
      authPath,
      signal: controller.signal,
      openExternal: async () => {
        controller.abort()
      },
    }),
    (error) => error instanceof Error && error.name === 'AbortError',
  )

  assert.equal(await hasOAuthProviderAuth(INFERENCE_ANTHROPIC_PROVIDER_ID, authPath), false)
})

test('OpenAI Codex login keeps preferred callback port and exchanges the same redirect URI when one host is occupied', async (t) => {
  if (!await supportsDualLoopback()) {
    t.skip('dual loopback binding is unavailable on this host')
    return
  }

  const authPath = await tempAuthPath()
  const blocker = await listenOn('127.0.0.1')
  const originalFetch = globalThis.fetch
  let redirectUriFromAuthorize: string | null = null
  let redirectUriFromTokenExchange: string | null = null

  globalThis.fetch = (async (_url, init) => {
    const body = init?.body
    assert.ok(body instanceof URLSearchParams)
    redirectUriFromTokenExchange = body.get('redirect_uri')
    assert.equal(redirectUriFromTokenExchange, redirectUriFromAuthorize)
    assert.equal(redirectUriFromTokenExchange, __openAICodexAuthTest.createOpenAICodexRedirectUri(blocker.port))

    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => ({
        access_token: fakeJwt({
          exp: Math.floor(Date.now() / 1000) + 3_600,
          'https://api.openai.com/auth': {
            chatgpt_account_id: 'chatgpt-account',
          },
        }),
        refresh_token: 'refresh-token',
        expires_in: 3_600,
      }),
      text: async () => '',
    } as Response
  }) as typeof fetch

  try {
    await loginToOpenAICodex({
      authPath,
      callbackServerOptions: {
        preferredPort: blocker.port,
      },
      timeoutMs: 5_000,
      openExternal: async (authorizeUrl) => {
        const url = new URL(authorizeUrl)
        redirectUriFromAuthorize = url.searchParams.get('redirect_uri')
        const state = url.searchParams.get('state')
        assert.ok(redirectUriFromAuthorize)
        assert.ok(state)
        assert.equal(redirectUriFromAuthorize, __openAICodexAuthTest.createOpenAICodexRedirectUri(blocker.port))

        const callbackUrl = new URL(redirectUriFromAuthorize)
        callbackUrl.searchParams.set('code', 'mock-authorization-code')
        callbackUrl.searchParams.set('state', state)
        const response = await requestUrl(`http://[::1]:${callbackUrl.port}${callbackUrl.pathname}${callbackUrl.search}`)
        assert.equal(response.statusCode, 200)
        assert.match(response.body, /You&#39;re all set\./)
        assert.doesNotMatch(response.body, /Signed in to/)
        assert.match(response.body, /<link rel="icon" type="image\/png" href="data:image\/png;base64,/)
        assert.match(response.body, /radius-auth-hero-image/)
        assert.match(response.body, /radius-auth-round-logo/)
        assert.doesNotMatch(response.body, /radius-auth-logomark/)
        assert.match(response.body, /Return to Radius to continue\./)
      },
      onPrompt: async () => '',
    })

    const auth = await readAuthFile(authPath)
    const codex = auth[INFERENCE_OPENAI_CODEX_PROVIDER_ID]
    assert.equal(codex?.type, 'oauth')
    assert.equal(codex?.type === 'oauth' ? codex.accountId : undefined, 'chatgpt-account')
    assert.equal(redirectUriFromTokenExchange, redirectUriFromAuthorize)
  } finally {
    globalThis.fetch = originalFetch
    await closeServer(blocker.server)
  }
})

test('Claude Code login keeps localhost callback reachable and stores OAuth credentials', async (t) => {
  if (!await supportsDualLoopback()) {
    t.skip('dual loopback binding is unavailable on this host')
    return
  }

  const authPath = await tempAuthPath()
  const blocker = await listenOn('127.0.0.1')
  const originalFetch = globalThis.fetch
  let redirectUriFromAuthorize: string | null = null
  let redirectUriFromTokenExchange: string | null = null

  globalThis.fetch = (async (url, init) => {
    assert.equal(url, 'https://platform.claude.com/v1/oauth/token')
    const body = init?.body
    assert.equal(typeof body, 'string')
    const parsed = JSON.parse(String(body)) as {
      grant_type?: string
      client_id?: string
      code?: string
      state?: string
      redirect_uri?: string
      code_verifier?: string
    }
    redirectUriFromTokenExchange = parsed.redirect_uri ?? null
    assert.equal(parsed.grant_type, 'authorization_code')
    assert.equal(parsed.client_id, '9d1c250a-e61b-44d9-88ed-5944d1962f5e')
    assert.equal(parsed.code, 'mock-claude-code')
    assert.equal(parsed.state, parsed.code_verifier)
    assert.equal(redirectUriFromTokenExchange, redirectUriFromAuthorize)

    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      text: async () => JSON.stringify({
        access_token: 'claude-access-token',
        refresh_token: 'claude-refresh-token',
        expires_in: 3_600,
      }),
    } as Response
  }) as typeof fetch

  try {
    await loginToAnthropicOAuth({
      authPath,
      callbackServerOptions: {
        preferredPort: blocker.port,
      },
      timeoutMs: 5_000,
      openExternal: async (authorizeUrl) => {
        const url = new URL(authorizeUrl)
        redirectUriFromAuthorize = url.searchParams.get('redirect_uri')
        const state = url.searchParams.get('state')
        assert.ok(redirectUriFromAuthorize)
        assert.ok(state)
        assert.equal(redirectUriFromAuthorize, __anthropicAuthTest.createAnthropicRedirectUri(blocker.port))

        const callbackUrl = new URL(redirectUriFromAuthorize)
        callbackUrl.searchParams.set('code', 'mock-claude-code')
        callbackUrl.searchParams.set('state', state)
        const response = await requestUrl(`http://[::1]:${callbackUrl.port}${callbackUrl.pathname}${callbackUrl.search}`)
        assert.equal(response.statusCode, 200)
        assert.match(response.body, /You&#39;re all set\./)
        assert.doesNotMatch(response.body, /Signed in to/)
        assert.match(response.body, /<link rel="icon" type="image\/png" href="data:image\/png;base64,/)
        assert.match(response.body, /radius-auth-hero-image/)
        assert.match(response.body, /radius-auth-round-logo/)
        assert.doesNotMatch(response.body, /radius-auth-logomark/)
        assert.match(response.body, /Return to Radius to continue\./)
      },
      onPrompt: async () => '',
    })

    const auth = await readAuthFile(authPath)
    const anthropic = auth[INFERENCE_ANTHROPIC_PROVIDER_ID]
    assert.equal(anthropic?.type, 'oauth')
    assert.equal(anthropic?.type === 'oauth' ? anthropic.access : undefined, 'claude-access-token')
    assert.equal(anthropic?.type === 'oauth' ? anthropic.refresh : undefined, 'claude-refresh-token')
    assert.equal(redirectUriFromTokenExchange, redirectUriFromAuthorize)
  } finally {
    globalThis.fetch = originalFetch
    await closeServer(blocker.server)
  }
})

test('the long-lived Claude Code token is the inference-only, one-year token and is saved nowhere', async () => {
  const authPath = await tempAuthPath()
  const originalFetch = globalThis.fetch
  let scopeFromAuthorize: string | null = null
  let tokenRequest: Record<string, unknown> = {}

  globalThis.fetch = (async (url, init) => {
    assert.equal(url, 'https://platform.claude.com/v1/oauth/token')
    tokenRequest = JSON.parse(String(init?.body)) as Record<string, unknown>
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      // No refresh token comes with this grant, and none is required.
      text: async () => JSON.stringify({ access_token: 'sk-ant-oat01-year', expires_in: 31_536_000, scope: 'user:inference' }),
    } as Response
  }) as typeof fetch

  try {
    const before = Date.now()
    const minted = await requestClaudeCodeLongLivedToken({
      authPath,
      timeoutMs: 5_000,
      openExternal: async (authorizeUrl) => {
        const url = new URL(authorizeUrl)
        scopeFromAuthorize = url.searchParams.get('scope')
        const callbackUrl = new URL(url.searchParams.get('redirect_uri') ?? '')
        callbackUrl.searchParams.set('code', 'mock-claude-code')
        callbackUrl.searchParams.set('state', url.searchParams.get('state') ?? '')
        const response = await requestUrl(`http://127.0.0.1:${callbackUrl.port}${callbackUrl.pathname}${callbackUrl.search}`)
        assert.equal(response.statusCode, 200)
      },
    })

    assert.equal(scopeFromAuthorize, 'user:inference')
    assert.equal(tokenRequest.grant_type, 'authorization_code')
    assert.equal(tokenRequest.expires_in, 31_536_000)
    assert.equal(tokenRequest.code, 'mock-claude-code')
    assert.equal(minted.token, 'sk-ant-oat01-year')
    assert.ok(minted.expiresAt >= before + 31_536_000_000 && minted.expiresAt <= Date.now() + 31_536_000_000)
    // The Claude Code login Radius keeps for its own chats is untouched.
    assert.equal((await readAuthFile(authPath))[INFERENCE_ANTHROPIC_PROVIDER_ID], undefined)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('refreshOAuthProviderAuth refreshes stored Claude Code OAuth credentials', async () => {
  const authPath = await tempAuthPath()
  await writeAuthFile({
    [INFERENCE_ANTHROPIC_PROVIDER_ID]: {
      type: 'oauth',
      access: 'old-access',
      refresh: 'old-refresh',
      expires: Date.now() - 1_000,
    },
  }, authPath)

  const originalFetch = globalThis.fetch
  let requestBody: string | null = null
  globalThis.fetch = (async (url, init) => {
    assert.equal(url, 'https://platform.claude.com/v1/oauth/token')
    requestBody = typeof init?.body === 'string' ? init.body : null
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      text: async () => JSON.stringify({
        access_token: 'new-access',
        refresh_token: 'new-refresh',
        expires_in: 3_600,
      }),
    } as Response
  }) as typeof fetch

  try {
    const refreshed = await refreshOAuthProviderAuth(INFERENCE_ANTHROPIC_PROVIDER_ID, authPath)
    assert.equal(refreshed, true)

    const parsed = JSON.parse(String(requestBody)) as { grant_type?: string; client_id?: string; refresh_token?: string }
    assert.equal(parsed.grant_type, 'refresh_token')
    assert.equal(parsed.client_id, '9d1c250a-e61b-44d9-88ed-5944d1962f5e')
    assert.equal(parsed.refresh_token, 'old-refresh')

    const auth = await readAuthFile(authPath)
    const anthropic = auth[INFERENCE_ANTHROPIC_PROVIDER_ID]
    assert.equal(anthropic?.type === 'oauth' ? anthropic.access : undefined, 'new-access')
    assert.equal(anthropic?.type === 'oauth' ? anthropic.refresh : undefined, 'new-refresh')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('refreshOAuthProviderAuth returns false without a stored oauth credential', async () => {
  const authPath = await tempAuthPath()
  await writeAuthFile({
    [INFERENCE_ANTHROPIC_PROVIDER_ID]: { type: 'api_key', key: 'sk-ant-key' },
  }, authPath)

  const originalFetch = globalThis.fetch
  let fetched = false
  globalThis.fetch = (async () => {
    fetched = true
    throw new Error('fetch should not be called when no oauth credential is stored')
  }) as typeof fetch

  try {
    assert.equal(await refreshOAuthProviderAuth(INFERENCE_ANTHROPIC_PROVIDER_ID, authPath), false)
    assert.equal(await refreshOAuthProviderAuth(INFERENCE_OPENAI_API_PROVIDER_ID, authPath), false)
    assert.equal(fetched, false)
  } finally {
    globalThis.fetch = originalFetch
  }
})


test('cancelling Claude Code login during token exchange rejects without saving credentials', async () => {
  const authPath = await tempAuthPath()
  const originalFetch = globalThis.fetch
  let resolveFetch: ((response: Response) => void) | undefined
  let fetchSignal: AbortSignal | null | undefined
  globalThis.fetch = ((_url, init) => {
    fetchSignal = init?.signal
    return new Promise<Response>((resolve, reject) => {
      resolveFetch = resolve
      init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })
    })
  }) as typeof fetch

  const controller = new AbortController()
  try {
    const login = loginToAnthropicOAuth({
      authPath,
      timeoutMs: 5_000,
      signal: controller.signal,
      openExternal: async (authorizeUrl) => {
        const url = new URL(authorizeUrl)
        const callbackUrl = new URL(url.searchParams.get('redirect_uri') ?? '')
        callbackUrl.searchParams.set('code', 'mock-cancelled-code')
        callbackUrl.searchParams.set('state', url.searchParams.get('state') ?? '')
        await requestUrl(callbackUrl.toString())
      },
      onPrompt: async () => '',
    })
    await waitFor(() => resolveFetch !== undefined)
    controller.abort()
    resolveFetch?.({
      ok: true,
      status: 200,
      statusText: 'OK',
      text: async () => JSON.stringify({
        access_token: 'late-access-token',
        refresh_token: 'late-refresh-token',
        expires_in: 3_600,
      }),
    } as Response)
    await assert.rejects(login, /cancel/i)
    assert.ok(fetchSignal, 'token exchange fetch receives the abort signal')
    assert.equal((await readAuthFile(authPath))[INFERENCE_ANTHROPIC_PROVIDER_ID], undefined)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('refreshOAuthProviderAuth aborts a pending refresh and keeps stored credentials intact', async () => {
  const authPath = await tempAuthPath()
  await writeAuthFile({
    [INFERENCE_ANTHROPIC_PROVIDER_ID]: {
      type: 'oauth',
      access: 'old-access',
      refresh: 'old-refresh',
      expires: Date.now() - 1_000,
    },
  }, authPath)

  const originalFetch = globalThis.fetch
  let resolveFetch: ((response: Response) => void) | undefined
  let fetchSignal: AbortSignal | null | undefined
  globalThis.fetch = ((_url, init) => {
    fetchSignal = init?.signal
    return new Promise<Response>((resolve, reject) => {
      resolveFetch = resolve
      init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })
    })
  }) as typeof fetch

  const controller = new AbortController()
  try {
    const refresh = refreshOAuthProviderAuth(INFERENCE_ANTHROPIC_PROVIDER_ID, authPath, { signal: controller.signal })
    await waitFor(() => resolveFetch !== undefined)
    controller.abort()
    resolveFetch?.({
      ok: true,
      status: 200,
      statusText: 'OK',
      text: async () => JSON.stringify({
        access_token: 'late-access',
        refresh_token: 'late-refresh',
        expires_in: 3_600,
      }),
    } as Response)
    await assert.rejects(refresh, /cancel/i)
    assert.ok(fetchSignal, 'refresh fetch receives the abort signal')
    const auth = await readAuthFile(authPath)
    const anthropic = auth[INFERENCE_ANTHROPIC_PROVIDER_ID]
    assert.equal(anthropic?.type === 'oauth' ? anthropic.access : undefined, 'old-access')
    assert.equal(anthropic?.type === 'oauth' ? anthropic.refresh : undefined, 'old-refresh')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('refreshOAuthProviderAuth times out a stalled token endpoint without saving', async () => {
  const authPath = await tempAuthPath()
  await writeAuthFile({
    [INFERENCE_ANTHROPIC_PROVIDER_ID]: {
      type: 'oauth',
      access: 'old-access',
      refresh: 'old-refresh',
      expires: Date.now() - 1_000,
    },
  }, authPath)

  const originalFetch = globalThis.fetch
  globalThis.fetch = ((_url, init) => new Promise<Response>((resolve, reject) => {
    const response = {
      ok: true,
      status: 200,
      statusText: 'OK',
      text: async () => JSON.stringify({
        access_token: 'late-access',
        refresh_token: 'late-refresh',
        expires_in: 3_600,
      }),
    } as Response
    if (init?.signal) init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })
    setTimeout(() => resolve(response), 100)
  })) as typeof fetch

  try {
    await assert.rejects(
      refreshOAuthProviderAuth(INFERENCE_ANTHROPIC_PROVIDER_ID, authPath, { timeoutMs: 10 }),
      /timed out/i,
    )
    const auth = await readAuthFile(authPath)
    const anthropic = auth[INFERENCE_ANTHROPIC_PROVIDER_ID]
    assert.equal(anthropic?.type === 'oauth' ? anthropic.access : undefined, 'old-access')
  } finally {
    globalThis.fetch = originalFetch
  }
})
