import { readFileSync } from 'node:fs'
import { chmod, mkdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import {
  INFERENCE_AZURE_OPENAI_PROVIDER_ID,
  getInferenceProviderDefinition,
  type InferenceProviderId,
} from '../../../shared/agent-auth/inference-providers.ts'
import { getCatalogModel } from './provider-model-metadata'
import { writeUtf8File } from '../encoding/safe-utf8.ts'
import { getModelsPath, migrateLegacyAgentConfigForPath, isNodeError, prioritizeRecordEntry } from './provider-files'

const INFERENCE_AZURE_OPENAI_BASE_URL_PLACEHOLDER = 'https://YOUR_RESOURCE_NAME.openai.azure.com/openai/v1'
const INFERENCE_AZURE_OPENAI_DEPLOYMENT_PLACEHOLDER = 'YOUR_DEPLOYMENT_NAME'
const INFERENCE_AZURE_OPENAI_DEFAULT_MODEL_ID = 'gpt-5.5'
type ModelsProviderConfig = Record<string, unknown>
type ModelsConfig = Record<string, unknown> & {
  providers?: Record<string, ModelsProviderConfig>
}

export async function ensureModelsConfigFile(modelsPath = getModelsPath()): Promise<string> {
  migrateLegacyAgentConfigForPath(modelsPath)

  try {
    await readFile(modelsPath, 'utf8')
  } catch (error) {
    if (!isNodeError(error) || error.code !== 'ENOENT') throw error
    await mkdir(path.dirname(modelsPath), { recursive: true, mode: 0o700 })
    await writeUtf8File(modelsPath, `${JSON.stringify({ providers: {} }, null, 2)}\n`, { mode: 0o600 })
    try {
      await chmod(modelsPath, 0o600)
    } catch {
      // Permissions are best-effort on non-POSIX filesystems.
    }
  }
  return modelsPath
}

function stripJsonComments(input: string): string {
  // String-aware so `//` or `/*` inside a JSON string value (e.g. a header
  // value or deployment name containing "a//b") is never mistaken for a
  // comment, which a regex pass would corrupt.
  let out = ''
  let inString = false
  let inLineComment = false
  let inBlockComment = false
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    const next = input[i + 1]
    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false
        out += ch
      }
      continue
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false
        i++
      }
      continue
    }
    if (inString) {
      out += ch
      if (ch === '\\' && i + 1 < input.length) {
        out += next
        i++
      } else if (ch === '"') {
        inString = false
      }
      continue
    }
    if (ch === '"') {
      inString = true
      out += ch
      continue
    }
    if (ch === '/' && next === '/') {
      inLineComment = true
      i++
      continue
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true
      i++
      continue
    }
    out += ch
  }
  return out
}

/**
 * Pi's models.json parser also accepts trailing commas. Remove commas whose
 * next non-whitespace character closes an object or array, leaving strings
 * (and escapes) untouched.
 */
function stripTrailingCommas(input: string): string {
  let out = ''
  let inString = false
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    if (inString) {
      out += ch
      if (ch === '\\' && i + 1 < input.length) {
        out += input[i + 1]
        i++
      } else if (ch === '"') {
        inString = false
      }
      continue
    }
    if (ch === '"') {
      inString = true
      out += ch
      continue
    }
    if (ch === ',') {
      let next = i + 1
      while (next < input.length && /\s/.test(input[next] ?? '')) next++
      if (input[next] === '}' || input[next] === ']') continue
    }
    out += ch
  }
  return out
}

function addModelsConfigComments(json: string, config: ModelsConfig): string {
  if (!config.providers?.[INFERENCE_AZURE_OPENAI_PROVIDER_ID]) return json

  const lines = json.split('\n')
  const commented: string[] = []
  let inAzureProvider = false

  for (const line of lines) {
    const trimmed = line.trim()

    if (trimmed === `"${INFERENCE_AZURE_OPENAI_PROVIDER_ID}": {`) {
      commented.push(
        '    // Azure OpenAI Responses: replace these placeholders with your Azure resource endpoint and deployment names.',
        '    // The API key can stay as "AZURE_OPENAI_API_KEY" when that environment variable is set.',
      )
      inAzureProvider = true
    } else if (inAzureProvider) {
      if (trimmed.startsWith('"apiKey":')) {
        commented.push(
          '      // API key source. Use "AZURE_OPENAI_API_KEY" for an environment variable, or a literal key for local testing.',
        )
      } else if (trimmed.startsWith('"headers":')) {
        commented.push('      // Optional static request headers for gateways or enterprise routing.')
      } else if (trimmed.startsWith('"baseUrl":')) {
        commented.push(
          '      // Azure resource endpoint. Keep /openai/v1 here; deployment names are mapped below.',
          '      // If you paste a /openai/deployments/<name>/responses URL, Radius normalizes it and fills the map.',
        )
      } else if (trimmed.startsWith('"deploymentName":')) {
        commented.push('      // Default Azure deployment name used for the primary provider model.')
      } else if (trimmed.startsWith('"deploymentMap":')) {
        commented.push('      // Map Pi/OpenAI model IDs to Azure deployment names.')
      }
    }

    commented.push(line)

    if (inAzureProvider && /^ {4}},?$/.test(line)) {
      inAzureProvider = false
    }
  }

  return commented.join('\n')
}

function formatModelsConfig(config: ModelsConfig): string {
  return `${addModelsConfigComments(JSON.stringify(config, null, 2), config)}\n`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export async function readModelsConfig(modelsPath = getModelsPath()): Promise<ModelsConfig> {
  migrateLegacyAgentConfigForPath(modelsPath)

  let raw: string
  try {
    raw = await readFile(modelsPath, 'utf8')
  } catch (error) {
    if (!isNodeError(error) || error.code !== 'ENOENT') throw error
    return { providers: {} }
  }

  const parsed = JSON.parse(stripTrailingCommas(stripJsonComments(raw))) as ModelsConfig
  return typeof parsed === 'object' && parsed !== null ? parsed : { providers: {} }
}

function readModelsConfigSync(modelsPath = getModelsPath()): ModelsConfig {
  migrateLegacyAgentConfigForPath(modelsPath)

  let raw: string
  try {
    raw = readFileSync(modelsPath, 'utf8')
  } catch (error) {
    if (!isNodeError(error) || error.code !== 'ENOENT') throw error
    return { providers: {} }
  }

  const parsed = JSON.parse(stripTrailingCommas(stripJsonComments(raw))) as ModelsConfig
  return typeof parsed === 'object' && parsed !== null ? parsed : { providers: {} }
}

async function writeModelsConfig(config: ModelsConfig, modelsPath = getModelsPath()): Promise<void> {
  await mkdir(path.dirname(modelsPath), { recursive: true, mode: 0o700 })
  await writeUtf8File(modelsPath, formatModelsConfig(config), { mode: 0o600 })
  try {
    await chmod(modelsPath, 0o600)
  } catch {
    // Permissions are best-effort on non-POSIX filesystems.
  }
}

function isAzureOpenAIDeploymentPlaceholder(value: string): boolean {
  const trimmed = value.trim()
  return trimmed.length === 0 ||
    trimmed === INFERENCE_AZURE_OPENAI_DEPLOYMENT_PLACEHOLDER ||
    /^YOUR[_-]/i.test(trimmed)
}

function parseAzureOpenAIBaseUrl(value: string): { baseUrl: string; deploymentName?: string } {
  const trimmed = value.trim().replace(/\/+$/, '')
  if (!trimmed) return { baseUrl: value }

  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return { baseUrl: value }
  }

  const pathParts = url.pathname.split('/').filter(Boolean)
  const openAiIndex = pathParts.findIndex((part) => part.toLowerCase() === 'openai')
  const deploymentsIndex = pathParts.findIndex((part, index) => (
    index > 0 &&
    part.toLowerCase() === 'deployments' &&
    pathParts[index - 1]?.toLowerCase() === 'openai'
  ))
  const rawDeploymentName = deploymentsIndex >= 0 ? pathParts[deploymentsIndex + 1] : undefined
  let deploymentName: string | undefined
  if (rawDeploymentName) {
    try {
      deploymentName = decodeURIComponent(rawDeploymentName)
    } catch {
      deploymentName = rawDeploymentName
    }
  }

  const isAzureHost =
    url.hostname.endsWith('.openai.azure.com') ||
    url.hostname.endsWith('.cognitiveservices.azure.com')
  const normalizedPath = url.pathname.replace(/\/+$/, '')

  if (deploymentName && (isAzureHost || openAiIndex >= 0)) {
    url.pathname = '/openai/v1'
    url.search = ''
    url.hash = ''
    return {
      baseUrl: url.toString().replace(/\/+$/, ''),
      deploymentName,
    }
  }

  if (isAzureHost && (normalizedPath === '' || normalizedPath === '/' || normalizedPath === '/openai')) {
    url.pathname = '/openai/v1'
    url.search = ''
    url.hash = ''
    return { baseUrl: url.toString().replace(/\/+$/, '') }
  }

  return { baseUrl: trimmed }
}

function azureDeploymentModelConfig(
  deploymentName: string,
  logicalModelId?: string,
): Record<string, unknown> {
  const catalog = logicalModelId
    ? getCatalogModel(INFERENCE_AZURE_OPENAI_PROVIDER_ID, logicalModelId)
    : undefined
  return {
    id: deploymentName,
    name: deploymentName,
    ...(catalog?.contextWindow ? { contextWindow: catalog.contextWindow } : {}),
    ...(catalog?.maxTokens ? { maxTokens: catalog.maxTokens } : {}),
  }
}

function modelConfigDeploymentName(model: unknown): string | null {
  if (!isRecord(model)) return null
  const rawId = typeof model.id === 'string' ? model.id.trim() : ''
  if (!rawId || isAzureOpenAIDeploymentPlaceholder(rawId)) return null
  return rawId
}

function azureDeploymentMapEntries(providerConfig: ModelsProviderConfig): Array<{
  modelId: string
  deploymentName: string
}> {
  if (!isRecord(providerConfig.deploymentMap)) return []

  const entries: Array<{ modelId: string; deploymentName: string }> = []
  for (const [rawModelId, rawDeploymentName] of Object.entries(providerConfig.deploymentMap)) {
    if (typeof rawDeploymentName !== 'string') continue
    const modelId = rawModelId.trim()
    const deploymentName = rawDeploymentName.trim()
    if (!modelId || isAzureOpenAIDeploymentPlaceholder(modelId)) continue
    if (!deploymentName || isAzureOpenAIDeploymentPlaceholder(deploymentName)) continue
    entries.push({ modelId, deploymentName })
  }
  return entries
}

function defaultProviderModelsConfig(providerId: InferenceProviderId): ModelsProviderConfig {
  const provider = getInferenceProviderDefinition(providerId)
  const envVar = provider.envVars?.find((name) => name.endsWith('_API_KEY')) ?? provider.envVars?.[0]
  const config: ModelsProviderConfig = {
    apiKey: envVar ?? 'API_KEY',
    headers: {},
  }
  if (providerId === INFERENCE_AZURE_OPENAI_PROVIDER_ID) {
    config.baseUrl = INFERENCE_AZURE_OPENAI_BASE_URL_PLACEHOLDER
    config.deploymentName = INFERENCE_AZURE_OPENAI_DEPLOYMENT_PLACEHOLDER
    config.deploymentMap = {
      [INFERENCE_AZURE_OPENAI_DEFAULT_MODEL_ID]: INFERENCE_AZURE_OPENAI_DEPLOYMENT_PLACEHOLDER,
    }
  }
  return config
}

function ensureAzureDeploymentMapConfig(
  providerConfig: ModelsProviderConfig,
  deploymentName: string,
): { config: ModelsProviderConfig; changed: boolean } {
  const trimmed = deploymentName.trim()
  if (!trimmed || isAzureOpenAIDeploymentPlaceholder(trimmed)) {
    return { config: providerConfig, changed: false }
  }

  const rawDeploymentMap = isRecord(providerConfig.deploymentMap) ? providerConfig.deploymentMap : {}
  if (rawDeploymentMap[INFERENCE_AZURE_OPENAI_DEFAULT_MODEL_ID] === trimmed) {
    return { config: providerConfig, changed: false }
  }

  return {
    config: {
      ...providerConfig,
      deploymentName: trimmed,
      deploymentMap: {
        ...rawDeploymentMap,
        [INFERENCE_AZURE_OPENAI_DEFAULT_MODEL_ID]: trimmed,
      },
    },
    changed: true,
  }
}

function ensureProviderModelsConfigFields(
  providerId: InferenceProviderId,
  providerConfig: ModelsProviderConfig,
): { config: ModelsProviderConfig; changed: boolean } {
  if (providerId !== INFERENCE_AZURE_OPENAI_PROVIDER_ID) {
    return { config: providerConfig, changed: false }
  }

  let changed = false
  let nextConfig = { ...providerConfig }
  let deploymentNameFromBaseUrl: string | undefined

  if (typeof providerConfig.baseUrl === 'string') {
    const parsed = parseAzureOpenAIBaseUrl(providerConfig.baseUrl)
    deploymentNameFromBaseUrl = parsed.deploymentName
    if (parsed.baseUrl !== providerConfig.baseUrl) {
      nextConfig = {
        ...nextConfig,
        baseUrl: parsed.baseUrl,
      }
      changed = true
    }
  } else {
    nextConfig = {
      ...nextConfig,
      baseUrl: INFERENCE_AZURE_OPENAI_BASE_URL_PLACEHOLDER,
    }
    changed = true
  }

  if (!Array.isArray(nextConfig.models) || nextConfig.models.length === 0) {
    if (nextConfig.models !== undefined) {
      nextConfig = {
        ...nextConfig,
        models: undefined,
      }
      changed = true
    }
  } else {
    // Map each deployment back to the logical model it serves so model entries
    // can carry the context window / max output the catalog provides.
    const deploymentToModelId = new Map<string, string>()
    for (const { modelId, deploymentName } of azureDeploymentMapEntries(nextConfig)) {
      deploymentToModelId.set(deploymentName, modelId)
    }

    const normalizedModels: Record<string, unknown>[] = []
    let modelsChanged = false
    for (const model of nextConfig.models) {
      const deploymentName = modelConfigDeploymentName(model)
      if (!deploymentName) {
        modelsChanged = true
        continue
      }
      const logicalModelId = deploymentToModelId.get(deploymentName)
      if (isRecord(model)) {
        const catalog = logicalModelId
          ? getCatalogModel(INFERENCE_AZURE_OPENAI_PROVIDER_ID, logicalModelId)
          : undefined
        const additions: Record<string, unknown> = {}
        if (model.contextWindow === undefined && catalog?.contextWindow) {
          additions.contextWindow = catalog.contextWindow
        }
        if (model.maxTokens === undefined && catalog?.maxTokens) {
          additions.maxTokens = catalog.maxTokens
        }
        if (Object.keys(additions).length > 0) {
          normalizedModels.push({ ...model, ...additions })
          modelsChanged = true
        } else {
          normalizedModels.push(model)
        }
      } else {
        normalizedModels.push(azureDeploymentModelConfig(deploymentName, logicalModelId))
        modelsChanged = true
      }
    }

    if (modelsChanged) {
      nextConfig = normalizedModels.length > 0
        ? { ...nextConfig, models: normalizedModels }
        : { ...nextConfig, models: undefined }
      changed = true
    }
  }

  if (typeof nextConfig.deploymentName !== 'string') {
    nextConfig = {
      ...nextConfig,
      deploymentName: INFERENCE_AZURE_OPENAI_DEPLOYMENT_PLACEHOLDER,
    }
    changed = true
  }

  if (!isRecord(nextConfig.deploymentMap)) {
    nextConfig = {
      ...nextConfig,
      deploymentMap: {
        [INFERENCE_AZURE_OPENAI_DEFAULT_MODEL_ID]: INFERENCE_AZURE_OPENAI_DEPLOYMENT_PLACEHOLDER,
      },
    }
    changed = true
  }

  const deploymentNames = [
    deploymentNameFromBaseUrl,
    typeof nextConfig.deploymentName === 'string' ? nextConfig.deploymentName : undefined,
  ].filter((value): value is string => Boolean(value))

  for (const deploymentName of deploymentNames) {
    const ensured = ensureAzureDeploymentMapConfig(nextConfig, deploymentName)
    nextConfig = ensured.config
    changed = changed || ensured.changed
  }

  return { config: nextConfig, changed }
}

export function getAzureOpenAIDeploymentNameMap(modelsPath = getModelsPath()): string | undefined {
  let config: ModelsConfig
  try {
    config = readModelsConfigSync(modelsPath)
  } catch {
    return undefined
  }

  const providerConfig = config.providers?.[INFERENCE_AZURE_OPENAI_PROVIDER_ID]
  if (!providerConfig) return undefined

  const entries: Array<{ modelId: string; deploymentName: string }> = []
  entries.push(...azureDeploymentMapEntries(providerConfig))

  if (typeof providerConfig.deploymentName === 'string') {
    const deploymentName = providerConfig.deploymentName.trim()
    if (deploymentName && !isAzureOpenAIDeploymentPlaceholder(deploymentName)) {
      entries.push({ modelId: INFERENCE_AZURE_OPENAI_DEFAULT_MODEL_ID, deploymentName })
    }
  }

  if (typeof providerConfig.baseUrl === 'string') {
    const parsed = parseAzureOpenAIBaseUrl(providerConfig.baseUrl)
    if (parsed.deploymentName && !isAzureOpenAIDeploymentPlaceholder(parsed.deploymentName)) {
      entries.push({
        modelId: INFERENCE_AZURE_OPENAI_DEFAULT_MODEL_ID,
        deploymentName: parsed.deploymentName,
      })
    }
  }

  const seen = new Set<string>()
  const serializedEntries: string[] = []
  for (const { modelId, deploymentName } of entries) {
    const key = `${modelId}=${deploymentName}`
    if (seen.has(key)) continue
    seen.add(key)
    serializedEntries.push(key)
  }
  return serializedEntries.length > 0 ? serializedEntries.join(',') : undefined
}

export async function ensureProviderModelsConfig(
  providerId: InferenceProviderId,
  modelsPath = getModelsPath(),
): Promise<string> {
  const config = await readModelsConfig(modelsPath)
  const providers = config.providers && typeof config.providers === 'object'
    ? config.providers
    : {}
  const providerConfig = providers[providerId]
  if (providerConfig) {
    const ensured = ensureProviderModelsConfigFields(providerId, providerConfig)
    if (!ensured.changed) {
      return modelsPath
    }
    await writeModelsConfig({
      ...config,
      providers: {
        ...providers,
        [providerId]: ensured.config,
      },
    }, modelsPath)
    return modelsPath
  }

  await writeModelsConfig({
    ...config,
    providers: prioritizeRecordEntry(providers, providerId, defaultProviderModelsConfig(providerId)),
  }, modelsPath)
  return modelsPath
}

export async function readProviderModelsConfig(
  providerId: InferenceProviderId,
  modelsPath = getModelsPath(),
): Promise<ModelsProviderConfig | null> {
  const config = await readModelsConfig(modelsPath)
  const providerConfig = config.providers?.[providerId]
  return providerConfig && typeof providerConfig === 'object' ? providerConfig : null
}
