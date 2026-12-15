import {
  PI_CODEX_DEFAULT_INTELLIGENCE_LEVEL,
  parsePiCodexIntelligenceLevel,
  parsePiCodexSpeed,
  type PiCodexIntelligenceLevel,
} from '../pi/codex-runtime-settings.ts'

export const CODEX_BRIDGE_PROVIDER_ID = 'codex-bridge' as const
export const CODEX_BRIDGE_ASTRA_6_2_MODEL_ID = 'gpt-6.2-astra' as const
export const CODEX_BRIDGE_SOL_6_2_MODEL_ID = 'gpt-6.2-sol' as const
export const CODEX_BRIDGE_ASTRA_MODEL_ID = 'gpt-6-astra' as const
export const CODEX_BRIDGE_SOL_MODEL_ID = 'gpt-6.1-sol' as const
export const CODEX_BRIDGE_TERRA_MODEL_ID = 'gpt-6.1-terra' as const
export const CODEX_BRIDGE_LUNA_MODEL_ID = 'gpt-6-luna' as const
export const CODEX_BRIDGE_DEFAULT_MODEL_ID = CODEX_BRIDGE_SOL_6_2_MODEL_ID
export const CODEX_BRIDGE_DEFAULT_RUNTIME_MODEL_ID =
  `${CODEX_BRIDGE_PROVIDER_ID}/${CODEX_BRIDGE_DEFAULT_MODEL_ID}` as const
export const CODEX_BRIDGE_PRIORITY_SERVICE_TIER = 'priority' as const
export const CODEX_BRIDGE_CHATGPT_CREDENTIAL_SOURCE = 'codex-chatgpt' as const
export const CODEX_BRIDGE_API_KEY_CREDENTIAL_SOURCE = 'codex-api-key' as const
export const CODEX_BRIDGE_CONFIG_CREDENTIAL_SOURCE = 'codex-config' as const
export const CODEX_BRIDGE_CONFIGURED_MODEL_ID = 'configured' as const
export const CODEX_BRIDGE_CONFIGURED_RUNTIME_MODEL_ID =
  `${CODEX_BRIDGE_PROVIDER_ID}/${CODEX_BRIDGE_CONFIGURED_MODEL_ID}` as const

export type CodexBridgeCredentialSource =
  | typeof CODEX_BRIDGE_CHATGPT_CREDENTIAL_SOURCE
  | typeof CODEX_BRIDGE_API_KEY_CREDENTIAL_SOURCE
  | typeof CODEX_BRIDGE_CONFIG_CREDENTIAL_SOURCE

export const CODEX_BRIDGE_DEFAULT_CREDENTIAL_SOURCE = CODEX_BRIDGE_CONFIG_CREDENTIAL_SOURCE

const CODEX_BRIDGE_CREDENTIAL_SOURCES = new Set<string>([
  CODEX_BRIDGE_CHATGPT_CREDENTIAL_SOURCE,
  CODEX_BRIDGE_API_KEY_CREDENTIAL_SOURCE,
  CODEX_BRIDGE_CONFIG_CREDENTIAL_SOURCE,
])

const CODEX_BRIDGE_RUNTIME_MODEL_PREFIX = `${CODEX_BRIDGE_PROVIDER_ID}/`
const CODEX_BRIDGE_LEGACY_CONFIG_MODEL_ID = 'default'
const CODEX_BRIDGE_LEGACY_SOL_MODEL_ID = 'gpt-5.6-radius'
// This alias names an existing deployment, not the current Sol default.
const CODEX_BRIDGE_LEGACY_SOL_TARGET_MODEL_ID = 'gpt-5.6-sol'
const CODEX_MODEL_DISPLAY_LABEL_PATTERN = /^gpt-(\d+(?:\.\d+)*)([^()]*)?(\s*\(.*\))?$/i
const CODEX_BRIDGE_LEGACY_CREDENTIAL_SEGMENTS = new Set([
  'openai',
  'openai-codex',
  'azure-openai',
  'azure-openai-responses',
  CODEX_BRIDGE_CONFIG_CREDENTIAL_SOURCE,
])
const CODEX_BRIDGE_REASONING_LEVELS: readonly PiCodexIntelligenceLevel[] = [
  'off',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
]
const CODEX_BRIDGE_PRIORITY_MODEL_IDS = new Set([
  CODEX_BRIDGE_ASTRA_6_2_MODEL_ID,
  CODEX_BRIDGE_SOL_6_2_MODEL_ID,
  CODEX_BRIDGE_ASTRA_MODEL_ID,
  CODEX_BRIDGE_SOL_MODEL_ID,
  CODEX_BRIDGE_TERRA_MODEL_ID,
  CODEX_BRIDGE_LUNA_MODEL_ID,
  'gpt-6-sol',
  'gpt-5.6-sol',
  'gpt-5.6-terra',
  'gpt-5.6-luna',
  'gpt-5.5',
  'gpt-5.4',
])

export interface ParsedCodexBridgeRuntimeModel {
  credentialSource: CodexBridgeCredentialSource
  modelId?: string
  runtimeModelId: string
}

export function isCodexBridgeCredentialSource(value: unknown): value is CodexBridgeCredentialSource {
  return typeof value === 'string' && CODEX_BRIDGE_CREDENTIAL_SOURCES.has(value)
}

export function normalizeCodexBridgeRuntimeModelAlias(value?: string | null): string | undefined {
  const trimmed = value?.trim()
  if (!trimmed) return undefined
  if (trimmed === CODEX_BRIDGE_LEGACY_SOL_MODEL_ID) return CODEX_BRIDGE_LEGACY_SOL_TARGET_MODEL_ID
  if (trimmed === `${CODEX_BRIDGE_RUNTIME_MODEL_PREFIX}${CODEX_BRIDGE_LEGACY_SOL_MODEL_ID}`) {
    return `${CODEX_BRIDGE_RUNTIME_MODEL_PREFIX}${CODEX_BRIDGE_LEGACY_SOL_TARGET_MODEL_ID}`
  }
  return trimmed
}

export function normalizeCodexBridgeModelDisplayLabel(value: string): string {
  const label = value.trim()
  const match = CODEX_MODEL_DISPLAY_LABEL_PATTERN.exec(label)
  if (!match) return label

  const version = match[1]
  const modelName = (match[2] ?? '')
    .split(/[\s-]+/)
    .filter(Boolean)
    .map((part) => `${part.charAt(0).toUpperCase()}${part.slice(1).toLowerCase()}`)
    .join(' ')
  const qualifier = match[3]?.trim()
  return [
    `GPT-${version}${modelName ? ` ${modelName}` : ''}`,
    qualifier,
  ].filter(Boolean).join(' ')
}

function normalizeCodexBridgeModelId(value?: string | null): string | undefined {
  const normalizedAlias = normalizeCodexBridgeRuntimeModelAlias(value)
  if (!normalizedAlias) return undefined

  const rawModelId = normalizedAlias.startsWith(CODEX_BRIDGE_RUNTIME_MODEL_PREFIX)
    ? normalizedAlias.slice(CODEX_BRIDGE_RUNTIME_MODEL_PREFIX.length).trim()
    : normalizedAlias
  if (!rawModelId) return undefined
  if (rawModelId === CODEX_BRIDGE_LEGACY_CONFIG_MODEL_ID) return CODEX_BRIDGE_DEFAULT_MODEL_ID

  const slashIndex = rawModelId.indexOf('/')
  if (slashIndex > 0) {
    const legacyCredentialSegment = rawModelId.slice(0, slashIndex)
    const legacyModelId = rawModelId.slice(slashIndex + 1).trim()
    if (CODEX_BRIDGE_LEGACY_CREDENTIAL_SEGMENTS.has(legacyCredentialSegment) && legacyModelId) {
      return legacyModelId
    }
  }

  return rawModelId
}

export function codexBridgeRuntimeModelId(modelId?: string | null): string {
  const normalizedModelId = normalizeCodexBridgeModelId(modelId)
  return normalizedModelId
    ? `${CODEX_BRIDGE_RUNTIME_MODEL_PREFIX}${normalizedModelId}`
    : CODEX_BRIDGE_DEFAULT_RUNTIME_MODEL_ID
}

export function isCodexBridgeRuntimeModel(model?: string | null): boolean {
  const value = model?.trim()
  return Boolean(value && (
    value === CODEX_BRIDGE_DEFAULT_RUNTIME_MODEL_ID ||
    value.startsWith(CODEX_BRIDGE_RUNTIME_MODEL_PREFIX)
  ))
}

export function parseCodexBridgeRuntimeModel(
  model?: string | null,
  credentialSource?: string | null,
): ParsedCodexBridgeRuntimeModel {
  const modelId = normalizeCodexBridgeModelId(model)
  const source = isCodexBridgeCredentialSource(credentialSource)
    ? credentialSource
    : CODEX_BRIDGE_DEFAULT_CREDENTIAL_SOURCE

  return {
    credentialSource: source,
    ...(modelId ? { modelId } : {}),
    runtimeModelId: codexBridgeRuntimeModelId(modelId),
  }
}

export function codexCredentialSourceFromRuntimeModel(
  model?: string | null,
  credentialSource?: string | null,
): CodexBridgeCredentialSource {
  return parseCodexBridgeRuntimeModel(model, credentialSource).credentialSource
}

export function codexModelFromRuntimeModel(
  model?: string | null,
  credentialSource?: string | null,
): string | undefined {
  const modelId = parseCodexBridgeRuntimeModel(model, credentialSource).modelId
  return modelId === CODEX_BRIDGE_CONFIGURED_MODEL_ID ? undefined : modelId
}

export function codexUsesNativeConfigurationDefaults(model?: string | null): boolean {
  return normalizeCodexBridgeModelId(model) === CODEX_BRIDGE_CONFIGURED_MODEL_ID
}

function codexIntelligenceLevelFromInput(
  level?: string | null,
): PiCodexIntelligenceLevel {
  const parsed = parsePiCodexIntelligenceLevel(level ?? PI_CODEX_DEFAULT_INTELLIGENCE_LEVEL)
  return parsed === 'minimal' ? 'off' : parsed
}

export function codexReasoningEffortFromIntelligenceLevel(
  level?: string | null,
): PiCodexIntelligenceLevel | null {
  const parsed = codexIntelligenceLevelFromInput(level)
  if (parsed === 'off') return null
  return parsed
}

export function supportedIntelligenceLevelsForCodexBridgeRuntimeModel(
  runtimeModelId?: string | null,
): readonly PiCodexIntelligenceLevel[] {
  if (!isCodexBridgeRuntimeModel(runtimeModelId)) return [PI_CODEX_DEFAULT_INTELLIGENCE_LEVEL]
  const modelId = codexModelFromRuntimeModel(runtimeModelId)
  // Match Codex's model catalog, including harness-level Ultra delegation.
  if (modelId === CODEX_BRIDGE_ASTRA_6_2_MODEL_ID || modelId === CODEX_BRIDGE_SOL_6_2_MODEL_ID
    || modelId === CODEX_BRIDGE_ASTRA_MODEL_ID || modelId === CODEX_BRIDGE_SOL_MODEL_ID
    || modelId === CODEX_BRIDGE_TERRA_MODEL_ID || modelId === 'gpt-6-sol') {
    return CODEX_BRIDGE_REASONING_LEVELS.filter((level) => level !== 'off')
  }
  if (modelId === CODEX_BRIDGE_LUNA_MODEL_ID) {
    return CODEX_BRIDGE_REASONING_LEVELS.filter((level) => level !== 'off' && level !== 'ultra')
  }
  if (modelId === 'gpt-5.6-sol' || modelId === 'gpt-5.6-terra') return CODEX_BRIDGE_REASONING_LEVELS
  if (modelId === 'gpt-5.6-luna') return CODEX_BRIDGE_REASONING_LEVELS.filter((level) => level !== 'ultra')
  // Live discovery supplies capabilities for other/custom models. The static
  // fallback must not advertise delegation or max effort for every Codex model.
  return CODEX_BRIDGE_REASONING_LEVELS.filter((level) => level !== 'max' && level !== 'ultra')
}

export function intelligenceOptionsForCodexBridgeRuntimeModel(runtimeModelId?: string | null) {
  return supportedIntelligenceLevelsForCodexBridgeRuntimeModel(runtimeModelId)
    .map((level) => ({
      id: level,
      label: level === 'xhigh'
        ? 'Extra High'
        : level.slice(0, 1).toUpperCase() + level.slice(1),
    }))
}

export function clampCodexBridgeIntelligenceLevelForRuntimeModel(
  runtimeModelId: string | null | undefined,
  level?: string | null,
): PiCodexIntelligenceLevel {
  if (!isCodexBridgeRuntimeModel(runtimeModelId)) return parsePiCodexIntelligenceLevel(level)
  const requested = codexIntelligenceLevelFromInput(level)
  const supported = supportedIntelligenceLevelsForCodexBridgeRuntimeModel(runtimeModelId)
  return supported.includes(requested) ? requested : PI_CODEX_DEFAULT_INTELLIGENCE_LEVEL
}

export function supportsCodexBridgePrioritySpeedForRuntimeModel(runtimeModelId?: string | null): boolean {
  const modelId = parseCodexBridgeRuntimeModel(runtimeModelId).modelId
  return Boolean(modelId && CODEX_BRIDGE_PRIORITY_MODEL_IDS.has(modelId))
}

export function codexServiceTierFromSpeed(speed?: string | null): string | undefined {
  return parsePiCodexSpeed(speed) === 'fast' ? CODEX_BRIDGE_PRIORITY_SERVICE_TIER : undefined
}
