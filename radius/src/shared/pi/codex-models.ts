import {
  clampThinkingLevel,
  getModels,
  getSupportedThinkingLevels,
} from '@earendil-works/pi-ai/models'
import type { ModelThinkingLevel } from '@earendil-works/pi-ai'

import {
  isPiInferenceProviderId,
  PI_AZURE_OPENAI_PROVIDER_ID,
  PI_OPENAI_API_PROVIDER_ID,
  PI_OPENAI_CODEX_PROVIDER_ID,
  parsePiInferenceProviderId,
  type PiInferenceProviderId,
} from './inference-providers.ts'
import {
  isPiCodexIntelligenceLevel,
  PI_CODEX_DEFAULT_INTELLIGENCE_LEVEL,
  PI_CODEX_DEFAULT_SPEED,
  PI_CODEX_SPEED_OPTIONS,
  parsePiCodexIntelligenceLevel,
  parsePiCodexSpeed,
  type PiCodexIntelligenceLevel,
  type PiCodexSpeed,
  type PiCodexSpeedOption,
} from './codex-runtime-settings.ts'

export { PI_AZURE_OPENAI_PROVIDER_ID, PI_OPENAI_API_PROVIDER_ID, PI_OPENAI_CODEX_PROVIDER_ID }

import { PI_CODEX_DEFAULT_MODEL_ID, PI_ANTHROPIC_DEFAULT_MODEL_ID } from './model-defaults.ts'
export { PI_CODEX_DEFAULT_MODEL_ID, PI_ANTHROPIC_DEFAULT_MODEL_ID } from './model-defaults.ts'
export const PI_PROVIDER_FEATURED_MODEL_IDS: Partial<Record<PiInferenceProviderId, readonly string[]>> = {
  'openai-codex': ['gpt-5.5', 'gpt-5.4'],
  anthropic: ['claude-opus-4-8', 'claude-sonnet-4-6'],
  'github-copilot': ['gpt-5-mini', 'claude-haiku-4.5'],
  openai: ['gpt-5.5', 'gpt-5.5-pro'],
  google: ['gemini-3.1-pro-preview', 'gemini-3-flash-preview'],
  deepseek: ['deepseek-v4-pro', 'deepseek-v4-flash'],
  mistral: ['devstral-2512', 'mistral-medium-2604'],
  xai: ['grok-4.3', 'grok-code-fast-1'],
  openrouter: ['~anthropic/claude-opus-latest', '~openai/gpt-latest'],
  'azure-openai-responses': ['gpt-5.5', 'gpt-5.5-pro'],
  'amazon-bedrock': ['anthropic.claude-opus-4-7', 'anthropic.claude-sonnet-4-6'],
  'google-vertex': ['gemini-3.1-pro-preview', 'gemini-3-flash-preview'],
  'vercel-ai-gateway': ['anthropic/claude-opus-4.7', 'google/gemini-3.1-pro-preview'],
  'cloudflare-ai-gateway': ['gpt-5.5', 'claude-opus-4-7'],
  'cloudflare-workers-ai': ['@cf/moonshotai/kimi-k2.6', '@cf/zai-org/glm-4.7-flash'],
  'kimi-coding': ['kimi-for-coding', 'kimi-k2-thinking'],
  moonshotai: ['kimi-k2.6', 'kimi-k2.5'],
  minimax: ['MiniMax-M2.7', 'MiniMax-M2.7-highspeed'],
  zai: ['glm-5.1', 'glm-5-turbo'],
}

export const PI_GITHUB_COPILOT_CALLABLE_MODEL_IDS = [
  'gpt-5-mini',
  'claude-haiku-4.5',
  'gpt-4.1',
] as const

export type PiCodexModelOption = {
  modelId: string
  runtimeModelId: string
  label: string
  description: string
  thinking: boolean
  supportsImages: boolean
  supportedThinkingLevels?: readonly PiCodexIntelligenceLevel[]
  supportsPrioritySpeed?: boolean
  rank?: string
  disabled?: boolean
}

export type PiRuntimeModelOverridesByProvider = Partial<Record<PiInferenceProviderId, readonly PiCodexModelOption[]>>

function runtimeModelId(modelId: string, providerId: PiInferenceProviderId = PI_OPENAI_CODEX_PROVIDER_ID): string {
  return `${providerId}/${modelId}`
}

export const PI_AZURE_OPENAI_CONFIGURE_MODEL_ID = '__configure_azure_openai_deployment__'
export const PI_AZURE_OPENAI_CONFIGURE_RUNTIME_MODEL_ID = runtimeModelId(
  PI_AZURE_OPENAI_CONFIGURE_MODEL_ID,
  PI_AZURE_OPENAI_PROVIDER_ID,
)

const PI_AZURE_OPENAI_UNCONFIGURED_MODELS: readonly PiCodexModelOption[] = Object.freeze([
  {
    modelId: PI_AZURE_OPENAI_CONFIGURE_MODEL_ID,
    runtimeModelId: PI_AZURE_OPENAI_CONFIGURE_RUNTIME_MODEL_ID,
    label: 'Configure Azure deployment',
    description: 'Add deploymentName, deploymentMap, or models entries in Pi models.json.',
    thinking: false,
    supportsImages: false,
    disabled: true,
  },
])

let piRuntimeModelOverridesByProvider: PiRuntimeModelOverridesByProvider = {}

function normalizeRuntimeModelOverrides(
  value: PiRuntimeModelOverridesByProvider | null | undefined,
): PiRuntimeModelOverridesByProvider {
  const overrides: PiRuntimeModelOverridesByProvider = {}
  if (!value || typeof value !== 'object') return overrides

  for (const [rawProviderId, rawModels] of Object.entries(value)) {
    if (!isPiInferenceProviderId(rawProviderId) || !Array.isArray(rawModels)) continue
    const models = rawModels.filter((model): model is PiCodexModelOption => (
      Boolean(model)
      && typeof model.modelId === 'string'
      && typeof model.runtimeModelId === 'string'
      && typeof model.label === 'string'
    ))
    if (models.length > 0) overrides[rawProviderId] = Object.freeze([...models])
  }
  return overrides
}

export function setPiRuntimeModelOverridesByProvider(
  value: PiRuntimeModelOverridesByProvider | null | undefined,
): void {
  piRuntimeModelOverridesByProvider = normalizeRuntimeModelOverrides(value)
}

export function piRuntimeModelOverridesFromSettingsPreferences(
  preferences: Record<string, unknown> | null | undefined,
): PiRuntimeModelOverridesByProvider {
  return normalizeRuntimeModelOverrides(
    preferences?.piRuntimeModelOverrides as PiRuntimeModelOverridesByProvider | null | undefined,
  )
}

export function applyPiRuntimeModelOverridesFromSettingsPreferences(
  preferences: Record<string, unknown> | null | undefined,
): void {
  setPiRuntimeModelOverridesByProvider(piRuntimeModelOverridesFromSettingsPreferences(preferences))
}

function runtimeModelOverridesForProvider(
  providerId: PiInferenceProviderId,
): readonly PiCodexModelOption[] | undefined {
  return piRuntimeModelOverridesByProvider[providerId]
}

export type PiAgentModel = {
  id?: string
  name?: string
  api?: string
  provider?: string
  reasoning?: boolean
  thinkingLevelMap?: Partial<Record<ModelThinkingLevel, string | null>>
  input?: readonly string[]
  contextWindow?: number
  maxTokens?: number
}

const PI_SUPPORTED_PRIORITY_SPEED_PROVIDERS = new Set<PiInferenceProviderId>([
  PI_OPENAI_CODEX_PROVIDER_ID,
  PI_OPENAI_API_PROVIDER_ID,
])

const PI_THINKING_LEVEL_ORDER: readonly PiCodexIntelligenceLevel[] = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
]

function supportedThinkingLevelsForPiModel(model: PiAgentModel): readonly PiCodexIntelligenceLevel[] {
  return getSupportedThinkingLevels(model as never)
    .filter((level): level is PiCodexIntelligenceLevel => isPiCodexIntelligenceLevel(level))
}

function supportsPrioritySpeed(providerId: PiInferenceProviderId, model: PiAgentModel): boolean {
  return PI_SUPPORTED_PRIORITY_SPEED_PROVIDERS.has(providerId)
    && (model.api === 'openai-responses' || model.api === 'openai-codex-responses')
}

function rankForPiRuntimeModel(providerId: PiInferenceProviderId, modelId: string): string | undefined {
  const featuredIds = PI_PROVIDER_FEATURED_MODEL_IDS[providerId]
  const rankIndex = featuredIds?.indexOf(modelId) ?? -1
  if (rankIndex === 0) return 'Default'
  if (rankIndex > 0) return 'Featured'
  return undefined
}

function formatCompactCount(value: number | undefined): string | null {
  if (!Number.isFinite(value) || !value) return null
  if (value >= 1_000 && Math.round(value / 1_000) < 1_000) return `${Math.round(value / 1_000)}K`
  if (value >= 1_000) return `${Math.round(value / 100_000) / 10}M`
  return String(value)
}

export function displayLabelForPiModel(model: Pick<PiAgentModel, 'id' | 'name'>): string {
  const label = model.name?.trim() || model.id?.trim() || ''
  return label.replace(/\s+\(latest\)$/i, '')
}

function descriptionForPiModel(model: PiAgentModel): string {
  const capabilities: string[] = []
  if (model.reasoning) capabilities.push('reasoning')
  if (model.input?.includes('image')) capabilities.push('image input')

  const contextWindow = formatCompactCount(model.contextWindow)
  if (contextWindow) capabilities.push(`${contextWindow} context`)

  const maxTokens = formatCompactCount(model.maxTokens)
  if (maxTokens) capabilities.push(`${maxTokens} max output`)

  if (capabilities.length === 0) return 'Model available in this harness.'
  return `Supports ${capabilities.join(', ')}.`
}

function piModelOptionForProvider(
  providerId: PiInferenceProviderId,
  model: PiAgentModel,
): PiCodexModelOption | null {
  const modelId = model.id?.trim()
  if (!modelId) return null

  const label = displayLabelForPiModel(model)
  return {
    modelId,
    runtimeModelId: runtimeModelId(modelId, providerId),
    label,
    description: descriptionForPiModel(model),
    thinking: Boolean(model.reasoning),
    supportsImages: model.input?.includes('image') ?? false,
    supportedThinkingLevels: supportedThinkingLevelsForPiModel(model),
    supportsPrioritySpeed: supportsPrioritySpeed(providerId, model),
    rank: rankForPiRuntimeModel(providerId, modelId),
  }
}

const piRuntimeModelsByProvider = new Map<PiInferenceProviderId, readonly PiCodexModelOption[]>()
const piGitHubCopilotCallableModelIds = new Set<string>(PI_GITHUB_COPILOT_CALLABLE_MODEL_IDS)
const piGitHubCopilotCallableModelRanks = new Map<string, number>(
  PI_GITHUB_COPILOT_CALLABLE_MODEL_IDS.map((modelId, index) => [modelId, index]),
)

function shouldExposePiRuntimeModel(providerId: PiInferenceProviderId, model: PiAgentModel): boolean {
  if (providerId !== 'github-copilot') return true

  // GitHub's global supported-model list and Pi's static catalog are wider than
  // the set this pinned Copilot transport can actually send without a 400.
  const modelId = model.id?.trim()
  return Boolean(modelId && piGitHubCopilotCallableModelIds.has(modelId))
}

export function getPiRuntimeModelsForProvider(
  providerId: PiInferenceProviderId,
  runtimeModelOverrides?: PiRuntimeModelOverridesByProvider | null,
): readonly PiCodexModelOption[] {
  const overrideModels = runtimeModelOverrides
    ? normalizeRuntimeModelOverrides(runtimeModelOverrides)[providerId]
    : runtimeModelOverridesForProvider(providerId)
  if (overrideModels) return overrideModels

  if (providerId === PI_AZURE_OPENAI_PROVIDER_ID) {
    return PI_AZURE_OPENAI_UNCONFIGURED_MODELS
  }

  const cached = piRuntimeModelsByProvider.get(providerId)
  if (cached) return cached

  const models = getModels(providerId as never) as PiAgentModel[]
  const sortedModels = providerId === 'github-copilot'
    ? [...models].sort((a, b) => (
        (piGitHubCopilotCallableModelRanks.get(a.id ?? '') ?? Number.MAX_SAFE_INTEGER) -
        (piGitHubCopilotCallableModelRanks.get(b.id ?? '') ?? Number.MAX_SAFE_INTEGER)
      ))
    : models
  const options = Object.freeze(
    sortedModels
      .filter((model) => shouldExposePiRuntimeModel(providerId, model))
      .map((model) => piModelOptionForProvider(providerId, model))
      .filter((model): model is PiCodexModelOption => Boolean(model)),
  )
  piRuntimeModelsByProvider.set(providerId, options)
  return options
}

export const PI_CODEX_MODELS: readonly PiCodexModelOption[] = [
  {
    modelId: 'gpt-5.5',
    runtimeModelId: runtimeModelId('gpt-5.5'),
    label: 'GPT-5.5',
    description: 'ChatGPT Codex model with reasoning, image input, 272K context, and 128K max output.',
    thinking: true,
    supportsImages: true,
    rank: 'Default',
  },
  {
    modelId: 'gpt-5.5',
    runtimeModelId: runtimeModelId('gpt-5.5', PI_AZURE_OPENAI_PROVIDER_ID),
    label: 'GPT-5.5 (Azure Foundry)',
    description: 'Azure OpenAI Foundry deployment with reasoning, image input, 1.0M context, and 128K max output.',
    thinking: true,
    supportsImages: true,
    rank: 'Foundry',
  },
  {
    modelId: 'gpt-5.5',
    runtimeModelId: runtimeModelId('gpt-5.5', PI_OPENAI_API_PROVIDER_ID),
    label: 'GPT-5.5 (OpenAI API)',
    description: 'OpenAI API model with reasoning, image input, 272K context, and 128K max output.',
    thinking: true,
    supportsImages: true,
    rank: 'API',
  },
  {
    modelId: 'gpt-4o',
    runtimeModelId: runtimeModelId('gpt-4o', PI_OPENAI_API_PROVIDER_ID),
    label: 'GPT-4o (OpenAI API)',
    description: 'OpenAI API model with image input for browser task regression runs.',
    thinking: false,
    supportsImages: true,
  },
  {
    modelId: 'gpt-5.6-radius',
    runtimeModelId: runtimeModelId('gpt-5.6-radius'),
    label: 'GPT-5.6 Sol',
    description: 'ChatGPT Codex model with reasoning, image input, 272K context, and 128K max output.',
    thinking: true,
    supportsImages: true,
  },
  {
    modelId: 'gpt-5.6-luna',
    runtimeModelId: runtimeModelId('gpt-5.6-luna'),
    label: 'GPT-5.6 Luna',
    description: 'ChatGPT Codex model with reasoning, image input, 272K context, and 128K max output.',
    thinking: true,
    supportsImages: true,
  },
  {
    modelId: 'gpt-5.6-terra',
    runtimeModelId: runtimeModelId('gpt-5.6-terra'),
    label: 'GPT-5.6 Terra',
    description: 'ChatGPT Codex model with reasoning, image input, 272K context, and 128K max output.',
    thinking: true,
    supportsImages: true,
  },
  {
    modelId: 'gpt-5.4',
    runtimeModelId: runtimeModelId('gpt-5.4'),
    label: 'GPT-5.4',
    description: 'ChatGPT Codex model with reasoning, image input, 272K context, and 128K max output.',
    thinking: true,
    supportsImages: true,
  },
  {
    modelId: 'gpt-5.4-mini',
    runtimeModelId: runtimeModelId('gpt-5.4-mini'),
    label: 'GPT-5.4 mini',
    description: 'Smaller ChatGPT Codex model with reasoning, image input, 272K context, and 128K max output.',
    thinking: true,
    supportsImages: true,
  },
  {
    modelId: 'gpt-5.3-codex-spark',
    runtimeModelId: runtimeModelId('gpt-5.3-codex-spark'),
    label: 'GPT-5.3 Codex Spark',
    description: 'Text-only ChatGPT Codex research preview with reasoning, 128K context, and 128K max output.',
    thinking: true,
    supportsImages: false,
  },
] as const

export const PI_CODEX_DEFAULT_RUNTIME_MODEL_ID = runtimeModelId(PI_CODEX_DEFAULT_MODEL_ID)
export const PI_ANTHROPIC_DEFAULT_RUNTIME_MODEL_ID = runtimeModelId(
  PI_ANTHROPIC_DEFAULT_MODEL_ID,
  'anthropic',
)

export function defaultRuntimeModelForPiInferenceProvider(
  providerId: PiInferenceProviderId,
): string {
  const models = getPiRuntimeModelsForProvider(providerId)
  const featuredModelIds = PI_PROVIDER_FEATURED_MODEL_IDS[providerId] ?? []
  for (const modelId of featuredModelIds) {
    const featuredModel = models.find((model) => model.modelId === modelId)
    if (featuredModel) return featuredModel.runtimeModelId
  }

  return models.find((model) => model.modelId === PI_CODEX_DEFAULT_MODEL_ID)?.runtimeModelId
    ?? models[0]?.runtimeModelId
    ?? PI_CODEX_DEFAULT_RUNTIME_MODEL_ID
}

export function runtimeModelForDefaultPiInferenceProvider(
  model: string | null | undefined,
  providerId: PiInferenceProviderId,
): string {
  const fallbackModel = defaultRuntimeModelForPiInferenceProvider(providerId)
  if (!model) return fallbackModel

  const overrideModels = runtimeModelOverridesForProvider(providerId)
  if (overrideModels && !overrideModels.some((option) => option.runtimeModelId === model)) {
    return fallbackModel
  }

  const parsed = parsePiRuntimeModel(model)
  return parsed.provider === providerId ? model : fallbackModel
}

export function parsePiRuntimeModelForDefaultProvider(
  model: string | null | undefined,
  providerId: PiInferenceProviderId,
): ParsedPiRuntimeModel {
  return parsePiRuntimeModel(runtimeModelForDefaultPiInferenceProvider(model, providerId))
}

const PI_CODEX_RUNTIME_MODEL_IDS = new Set(PI_CODEX_MODELS.map((model) => model.runtimeModelId))

function hasPiRuntimeModel(provider: PiInferenceProviderId, modelId: string): boolean {
  return getPiRuntimeModelsForProvider(provider).some((model) => model.modelId === modelId)
}

export type ParsedPiRuntimeModel = {
  provider: PiInferenceProviderId
  modelId: string
  runtimeModelId: string
}

export function parsePiRuntimeModel(value?: string | null): ParsedPiRuntimeModel {
  const trimmed = value?.trim()
  if (!trimmed || trimmed === 'pi-selected-model') {
    return {
      provider: PI_OPENAI_CODEX_PROVIDER_ID,
      modelId: PI_CODEX_DEFAULT_MODEL_ID,
      runtimeModelId: PI_CODEX_DEFAULT_RUNTIME_MODEL_ID,
    }
  }

  const slashIndex = trimmed.indexOf('/')
  const rawProvider = slashIndex >= 0 ? trimmed.slice(0, slashIndex) : PI_OPENAI_CODEX_PROVIDER_ID
  const modelId = slashIndex >= 0 ? trimmed.slice(slashIndex + 1) : trimmed
  const rawProviderIsKnown = isPiInferenceProviderId(rawProvider)
  const provider = rawProviderIsKnown
    ? rawProvider
    : parsePiInferenceProviderId(rawProvider)
  const candidateRuntimeModelId = runtimeModelId(modelId, provider)

  if (
    (slashIndex >= 0 && !rawProviderIsKnown && provider === PI_OPENAI_CODEX_PROVIDER_ID) ||
    !hasPiRuntimeModel(provider, modelId)
  ) {
    return {
      provider: PI_OPENAI_CODEX_PROVIDER_ID,
      modelId: PI_CODEX_DEFAULT_MODEL_ID,
      runtimeModelId: PI_CODEX_DEFAULT_RUNTIME_MODEL_ID,
    }
  }

  return {
    provider,
    modelId,
    runtimeModelId: candidateRuntimeModelId,
  }
}

export function isPiCodexRuntimeModel(value?: string | null): boolean {
  const trimmed = value?.trim()
  if (!trimmed) return false
  const slashIndex = trimmed.indexOf('/')
  if (slashIndex < 0) return PI_CODEX_RUNTIME_MODEL_IDS.has(trimmed)
  const rawProvider = trimmed.slice(0, slashIndex)
  const modelId = trimmed.slice(slashIndex + 1)
  if (!isPiInferenceProviderId(rawProvider)) return false
  return hasPiRuntimeModel(rawProvider, modelId)
}

// Pi's own model catalog entry for a provider/modelId, or undefined when the id
// is not a catalog model (e.g. a bare Azure deployment name). This is the source
// of truth for context window / max output / reasoning that Pi actually employs,
// read dynamically so it stays correct across Pi version bumps.
export function getPiCatalogModel(
  provider: PiInferenceProviderId,
  modelId: string,
): PiAgentModel | undefined {
  return (getModels(provider as never) as PiAgentModel[])
    .find((model) => model.id === modelId)
}

function getPiAgentModel(provider: PiInferenceProviderId, modelId: string): PiAgentModel | undefined {
  const overrideModel = runtimeModelOverridesForProvider(provider)
    ?.find((model) => model.modelId === modelId)
  if (overrideModel) {
    const catalog = getPiCatalogModel(provider, modelId)
    return {
      id: overrideModel.modelId,
      name: overrideModel.label,
      provider,
      reasoning: overrideModel.thinking,
      input: overrideModel.supportsImages ? ['text', 'image'] : ['text'],
      ...(catalog?.contextWindow ? { contextWindow: catalog.contextWindow } : {}),
      ...(catalog?.maxTokens ? { maxTokens: catalog.maxTokens } : {}),
    }
  }

  if (provider === PI_AZURE_OPENAI_PROVIDER_ID) {
    const azureOption = getPiRuntimeModelsForProvider(provider)
      .find((model) => model.modelId === modelId)
    if (azureOption) {
      const catalog = getPiCatalogModel(provider, modelId)
      return {
        id: azureOption.modelId,
        name: azureOption.label,
        api: PI_AZURE_OPENAI_PROVIDER_ID,
        provider,
        reasoning: azureOption.thinking,
        input: azureOption.supportsImages ? ['text', 'image'] : ['text'],
        ...(catalog?.contextWindow ? { contextWindow: catalog.contextWindow } : {}),
        ...(catalog?.maxTokens ? { maxTokens: catalog.maxTokens } : {}),
      }
    }
  }

  return getPiCatalogModel(provider, modelId)
}

export function getPiRuntimeModelOption(runtimeModelId?: string | null): PiCodexModelOption | undefined {
  const parsed = parsePiRuntimeModel(runtimeModelId)
  return getPiRuntimeModelsForProvider(parsed.provider)
    .find((model) => model.modelId === parsed.modelId)
}

export function supportedIntelligenceLevelsForPiRuntimeModel(
  runtimeModelId?: string | null,
): readonly PiCodexIntelligenceLevel[] {
  const parsed = parsePiRuntimeModel(runtimeModelId)
  const model = getPiAgentModel(parsed.provider, parsed.modelId)
  if (!model) return [PI_CODEX_DEFAULT_INTELLIGENCE_LEVEL]
  const levels = supportedThinkingLevelsForPiModel(model)
  return levels.length > 0 ? levels : [PI_CODEX_DEFAULT_INTELLIGENCE_LEVEL]
}

export function intelligenceOptionsForPiRuntimeModel(runtimeModelId?: string | null) {
  const levels = new Set(supportedIntelligenceLevelsForPiRuntimeModel(runtimeModelId))
  return PI_THINKING_LEVEL_ORDER
    .filter((level) => levels.has(level))
    .map((level) => ({
      id: level,
      label: level === 'xhigh'
        ? 'Extra High'
        : level.slice(0, 1).toUpperCase() + level.slice(1),
    }))
}

export function shouldShowPiIntelligenceControl(runtimeModelId?: string | null): boolean {
  const levels = supportedIntelligenceLevelsForPiRuntimeModel(runtimeModelId)
  return levels.some((level) => level !== 'off')
}

export function clampPiCodexIntelligenceLevelForRuntimeModel(
  runtimeModelId: string | null | undefined,
  level?: string | null,
): PiCodexIntelligenceLevel {
  const parsed = parsePiRuntimeModel(runtimeModelId)
  const model = getPiAgentModel(parsed.provider, parsed.modelId)
  const requested = parsePiCodexIntelligenceLevel(level)
  if (!model) return requested
  const clamped = clampThinkingLevel(model as never, requested)
  return isPiCodexIntelligenceLevel(clamped) ? clamped : requested
}

export function supportsPiPrioritySpeedForRuntimeModel(runtimeModelId?: string | null): boolean {
  const option = getPiRuntimeModelOption(runtimeModelId)
  return option?.supportsPrioritySpeed === true
}

export function clampPiCodexSpeedForRuntimeModel(
  runtimeModelId: string | null | undefined,
  speed?: string | null,
): PiCodexSpeed {
  const parsedSpeed = parsePiCodexSpeed(speed)
  if (parsedSpeed === 'fast' && !supportsPiPrioritySpeedForRuntimeModel(runtimeModelId)) {
    return PI_CODEX_DEFAULT_SPEED
  }
  return parsedSpeed
}

export function speedOptionsForPiRuntimeModel(
  runtimeModelId?: string | null,
): readonly PiCodexSpeedOption[] {
  return supportsPiPrioritySpeedForRuntimeModel(runtimeModelId)
    ? PI_CODEX_SPEED_OPTIONS
    : PI_CODEX_SPEED_OPTIONS.filter((option) => option.id === PI_CODEX_DEFAULT_SPEED)
}
