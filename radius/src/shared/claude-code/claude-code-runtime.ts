import {
  PI_CODEX_DEFAULT_SPEED,
  PI_CODEX_SPEED_OPTIONS,
  parsePiCodexIntelligenceLevel,
  parsePiCodexSpeed,
  type PiCodexIntelligenceLevel,
  type PiCodexSpeed,
  type PiCodexSpeedOption,
} from '../pi/codex-runtime-settings.ts'

export const CLAUDE_CODE_PROVIDER_ID = 'claude-code' as const
export const CLAUDE_CODE_DEFAULT_MODEL_ID = 'opus-5-5' as const
export const CLAUDE_CODE_RUNTIME_MODEL_PREFIX = `${CLAUDE_CODE_PROVIDER_ID}/`
export const CLAUDE_CODE_DEFAULT_RUNTIME_MODEL_ID =
  `${CLAUDE_CODE_RUNTIME_MODEL_PREFIX}${CLAUDE_CODE_DEFAULT_MODEL_ID}` as const
export const CLAUDE_CODE_CONFIGURED_MODEL_ID = 'configured' as const
export const CLAUDE_CODE_CONFIGURED_RUNTIME_MODEL_ID =
  `${CLAUDE_CODE_RUNTIME_MODEL_PREFIX}${CLAUDE_CODE_CONFIGURED_MODEL_ID}` as const
export const CLAUDE_CODE_OAUTH_CREDENTIAL_SOURCE = 'claude-oauth' as const
export const CLAUDE_CODE_API_KEY_CREDENTIAL_SOURCE = 'claude-api-key' as const
export const CLAUDE_CODE_NATIVE_CONFIG_CREDENTIAL_SOURCE = 'claude-native-config' as const
export const CLAUDE_CODE_DEFAULT_INTELLIGENCE_LEVEL: PiCodexIntelligenceLevel = 'high'

export type ClaudeCodeCredentialSource =
  | typeof CLAUDE_CODE_OAUTH_CREDENTIAL_SOURCE
  | typeof CLAUDE_CODE_API_KEY_CREDENTIAL_SOURCE
  | typeof CLAUDE_CODE_NATIVE_CONFIG_CREDENTIAL_SOURCE
export const CLAUDE_CODE_DEFAULT_CREDENTIAL_SOURCE = CLAUDE_CODE_NATIVE_CONFIG_CREDENTIAL_SOURCE

const CLAUDE_CODE_CREDENTIAL_SOURCES = new Set<string>([
  CLAUDE_CODE_OAUTH_CREDENTIAL_SOURCE,
  CLAUDE_CODE_API_KEY_CREDENTIAL_SOURCE,
  CLAUDE_CODE_NATIVE_CONFIG_CREDENTIAL_SOURCE,
])

export type ClaudeCodeEffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

/**
 * Radius runtime model id (`claude-code/<modelId>`) mapped to the native Claude
 * Agent SDK model id passed to `query({ options: { model } })`.
 */
export interface ClaudeCodeModelDefinition {
  modelId: string
  runtimeModelId: string
  sdkModel: string
  canonicalModelId: string
  label: string
  description: string
  rank?: string
  supportsPrioritySpeed?: boolean
  /** false ⇒ the 'off' level is not offered; the model rejects explicit thinking-disabled. */
  supportsThinkingOff?: boolean
  /** Model-specific effort ladder; defaults to the pre-Opus-5 Claude ladder. */
  supportedIntelligenceLevels?: readonly PiCodexIntelligenceLevel[]
  /** SDK `Options.fallbackModel` used when the primary model declines or is unavailable. */
  fallbackSdkModel?: string
}

export const CLAUDE_CODE_MODELS: readonly ClaudeCodeModelDefinition[] = [
  {
    modelId: 'opus-5-5',
    runtimeModelId: `${CLAUDE_CODE_RUNTIME_MODEL_PREFIX}opus-5-5`,
    sdkModel: 'claude-opus-5-5',
    canonicalModelId: 'claude-opus-5-5',
    label: 'Opus 5.5',
    description: 'For complex work and everyday tasks through the Claude Code harness.',
    rank: 'Default',
    supportsPrioritySpeed: true,
    supportedIntelligenceLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
  {
    modelId: 'opus-5',
    runtimeModelId: `${CLAUDE_CODE_RUNTIME_MODEL_PREFIX}opus-5`,
    sdkModel: 'claude-opus-5',
    canonicalModelId: 'claude-opus-5',
    label: 'Opus 5',
    description: 'Use Claude Opus 5 for complex agentic coding and long-horizon work through the Claude Code harness.',
    supportsPrioritySpeed: true,
    supportedIntelligenceLevels: ['off', 'low', 'medium', 'high', 'xhigh', 'max'],
  },
  {
    modelId: 'opus-4-8',
    runtimeModelId: `${CLAUDE_CODE_RUNTIME_MODEL_PREFIX}opus-4-8`,
    sdkModel: 'claude-opus-4-8',
    canonicalModelId: 'claude-opus-4-8',
    label: 'Opus 4.8',
    description: 'Use Claude Opus 4.8 through the Claude Code harness with your native Claude auth and config.',
    supportsPrioritySpeed: true,
  },
  {
    modelId: 'fable-5-2',
    runtimeModelId: `${CLAUDE_CODE_RUNTIME_MODEL_PREFIX}fable-5-2`,
    sdkModel: 'claude-fable-5-2',
    canonicalModelId: 'claude-fable-5-2',
    label: 'Fable 5.2',
    description: 'Use Claude Fable 5.2 for demanding long-running work through the Claude Code harness.',
    rank: 'Featured',
    supportsThinkingOff: false,
    supportedIntelligenceLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
    fallbackSdkModel: 'claude-opus-5-5',
  },
  {
    modelId: 'fable-5-1',
    runtimeModelId: `${CLAUDE_CODE_RUNTIME_MODEL_PREFIX}fable-5-1`,
    sdkModel: 'claude-fable-5-1',
    canonicalModelId: 'claude-fable-5-1',
    label: 'Fable 5.1',
    description: 'Use Claude Fable 5.1 for demanding long-horizon coding, research, and knowledge work through the Claude Code harness.',
    rank: 'Featured',
    supportsThinkingOff: false,
    supportedIntelligenceLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
    fallbackSdkModel: 'claude-opus-5',
  },
  {
    modelId: 'fable-5',
    runtimeModelId: `${CLAUDE_CODE_RUNTIME_MODEL_PREFIX}fable-5`,
    sdkModel: 'claude-fable-5',
    canonicalModelId: 'claude-fable-5',
    label: 'Fable 5',
    description: 'Use Claude Fable 5, the most capable Claude model, through the Claude Code harness with your native Claude auth and config.',
    rank: 'Featured',
    supportsThinkingOff: false,
    fallbackSdkModel: 'claude-opus-5',
  },
  {
    modelId: 'sonnet-5-5',
    runtimeModelId: `${CLAUDE_CODE_RUNTIME_MODEL_PREFIX}sonnet-5-5`,
    sdkModel: 'claude-sonnet-5-5',
    canonicalModelId: 'claude-sonnet-5-5',
    label: 'Sonnet 5.5',
    description: 'Efficient for simpler tasks through the Claude Code harness.',
    rank: 'Featured',
    supportedIntelligenceLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
  {
    modelId: 'sonnet-5',
    runtimeModelId: `${CLAUDE_CODE_RUNTIME_MODEL_PREFIX}sonnet-5`,
    sdkModel: 'claude-sonnet-5',
    canonicalModelId: 'claude-sonnet-5',
    label: 'Sonnet 5',
    description: 'Use Claude Sonnet 5 through the Claude Code harness with your native Claude auth and config.',
    rank: 'Featured',
  },
  {
    modelId: 'haiku-5-5',
    runtimeModelId: `${CLAUDE_CODE_RUNTIME_MODEL_PREFIX}haiku-5-5`,
    sdkModel: 'claude-haiku-5-5',
    canonicalModelId: 'claude-haiku-5-5',
    label: 'Haiku 5.5',
    description: 'Use the faster, lighter Claude Haiku 5.5 model for this chat.',
    supportedIntelligenceLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
  {
    modelId: 'haiku-4-5',
    runtimeModelId: `${CLAUDE_CODE_RUNTIME_MODEL_PREFIX}haiku-4-5`,
    sdkModel: 'claude-haiku-4-5',
    canonicalModelId: 'claude-haiku-4-5',
    label: 'Haiku 4.5',
    description: 'Use the faster, lighter Claude Haiku 4.5 model for this chat.',
  },
]

const CLAUDE_CODE_REASONING_LEVELS: readonly PiCodexIntelligenceLevel[] = [
  'off',
  'low',
  'medium',
  'high',
  'xhigh',
]

const CLAUDE_CODE_MODEL_BY_ID = new Map<string, ClaudeCodeModelDefinition>(
  CLAUDE_CODE_MODELS.map((model) => [model.modelId, model]),
)

export interface ParsedClaudeCodeRuntimeModel {
  credentialSource: ClaudeCodeCredentialSource
  modelId?: string
  runtimeModelId: string
}

function normalizeClaudeCodeModelId(value?: string | null): string | undefined {
  const trimmed = value?.trim()
  if (!trimmed) return undefined
  const rawModelId = trimmed.startsWith(CLAUDE_CODE_RUNTIME_MODEL_PREFIX)
    ? trimmed.slice(CLAUDE_CODE_RUNTIME_MODEL_PREFIX.length).trim()
    : trimmed
  if (!rawModelId) return undefined
  return rawModelId
}

function normalizedClaudeCodeModelIdentity(value?: string | null): string | undefined {
  const normalized = normalizeClaudeCodeModelId(value)
    ?.replace(/\[[^\]]+\]$/g, '')
    .replace(/-\d{8}$/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
  return normalized || undefined
}

/**
 * Resolve Radius's stable model ids and Claude's lane-specific aliases to the
 * same canonical model family. For example, `opus-5-5`, `opus`, and `opus[1m]`
 * all identify Claude Opus 5.5 even when the active auth lane exposes a
 * different provider-native alias.
 */
export function claudeCodeCanonicalModelIdFromRuntimeModel(
  runtimeModelId?: string | null,
): string | undefined {
  const identity = normalizedClaudeCodeModelIdentity(runtimeModelId)
  if (!identity) return undefined

  for (const model of CLAUDE_CODE_MODELS) {
    const knownIdentities = [model.modelId, model.sdkModel, model.canonicalModelId]
      .map(normalizedClaudeCodeModelIdentity)
    if (knownIdentities.includes(identity)) return model.canonicalModelId
  }

  for (const model of CLAUDE_CODE_MODELS) {
    const family = model.modelId.split('-')[0]
    if (
      identity === normalizedClaudeCodeModelIdentity(family)
      || identity === normalizedClaudeCodeModelIdentity(`claude-${family}`)
    ) {
      return model.canonicalModelId
    }
  }
  return undefined
}

export function claudeCodeRuntimeModelId(modelId?: string | null): string {
  const normalized = normalizeClaudeCodeModelId(modelId)
  return normalized
    ? `${CLAUDE_CODE_RUNTIME_MODEL_PREFIX}${normalized}`
    : CLAUDE_CODE_DEFAULT_RUNTIME_MODEL_ID
}

export function isClaudeCodeRuntimeModel(model?: string | null): boolean {
  const value = model?.trim()
  return Boolean(value && (
    value === CLAUDE_CODE_DEFAULT_RUNTIME_MODEL_ID ||
    value.startsWith(CLAUDE_CODE_RUNTIME_MODEL_PREFIX)
  ))
}

export function parseClaudeCodeRuntimeModel(
  model?: string | null,
  credentialSource?: string | null,
): ParsedClaudeCodeRuntimeModel {
  const modelId = normalizeClaudeCodeModelId(model)
  const source = typeof credentialSource === 'string' && CLAUDE_CODE_CREDENTIAL_SOURCES.has(credentialSource)
    ? credentialSource as ClaudeCodeCredentialSource
    : credentialSource === 'claude-config'
      ? CLAUDE_CODE_NATIVE_CONFIG_CREDENTIAL_SOURCE
    : CLAUDE_CODE_DEFAULT_CREDENTIAL_SOURCE
  return {
    credentialSource: source,
    ...(modelId ? { modelId } : {}),
    runtimeModelId: claudeCodeRuntimeModelId(modelId),
  }
}

export function claudeCodeCredentialSourceFromRuntimeModel(
  model?: string | null,
  credentialSource?: string | null,
): ClaudeCodeCredentialSource {
  return parseClaudeCodeRuntimeModel(model, credentialSource).credentialSource
}

/** The native Claude Agent SDK model id for `Options.model`. */
export function claudeCodeSdkModelFromRuntimeModel(
  model?: string | null,
): string | undefined {
  const modelId = normalizeClaudeCodeModelId(model)
  if (!modelId) return CLAUDE_CODE_MODEL_BY_ID.get(CLAUDE_CODE_DEFAULT_MODEL_ID)?.sdkModel
  if (modelId === CLAUDE_CODE_CONFIGURED_MODEL_ID) return undefined
  return CLAUDE_CODE_MODEL_BY_ID.get(modelId)?.sdkModel ?? modelId
}

export function claudeCodeUsesNativeConfigurationDefaults(model?: string | null): boolean {
  return normalizeClaudeCodeModelId(model) === CLAUDE_CODE_CONFIGURED_MODEL_ID
}

function claudeCodeIntelligenceLevelFromInput(
  level?: string | null,
): PiCodexIntelligenceLevel {
  const parsed = parsePiCodexIntelligenceLevel(level ?? CLAUDE_CODE_DEFAULT_INTELLIGENCE_LEVEL)
  return parsed === 'minimal' ? 'low' : parsed
}

/** Maps the Radius intelligence level to the SDK `effort`, or null to disable thinking. */
export function claudeCodeEffortFromIntelligenceLevel(
  level?: string | null,
): ClaudeCodeEffortLevel | null {
  const parsed = claudeCodeIntelligenceLevelFromInput(level)
  if (parsed === 'off') return null
  if (parsed === 'minimal') return 'low'
  if (parsed === 'ultra') return 'max'
  return parsed
}

export function supportedIntelligenceLevelsForClaudeCodeRuntimeModel(
  runtimeModelId?: string | null,
): readonly PiCodexIntelligenceLevel[] {
  if (!isClaudeCodeRuntimeModel(runtimeModelId)) return [CLAUDE_CODE_DEFAULT_INTELLIGENCE_LEVEL]
  const modelId = parseClaudeCodeRuntimeModel(runtimeModelId).modelId ?? CLAUDE_CODE_DEFAULT_MODEL_ID
  const definition = CLAUDE_CODE_MODEL_BY_ID.get(modelId)
  if (!definition) return [...CLAUDE_CODE_REASONING_LEVELS, 'max']
  const levels = definition?.supportedIntelligenceLevels ?? CLAUDE_CODE_REASONING_LEVELS
  return definition?.supportsThinkingOff === false
    ? levels.filter((level) => level !== 'off')
    : levels
}

export function clampClaudeCodeIntelligenceLevelForRuntimeModel(
  runtimeModelId: string | null | undefined,
  level?: string | null,
): PiCodexIntelligenceLevel {
  if (!isClaudeCodeRuntimeModel(runtimeModelId)) return parsePiCodexIntelligenceLevel(level)
  const requested = claudeCodeIntelligenceLevelFromInput(level)
  const supported = supportedIntelligenceLevelsForClaudeCodeRuntimeModel(runtimeModelId)
  return supported.includes(requested) ? requested : CLAUDE_CODE_DEFAULT_INTELLIGENCE_LEVEL
}

export function supportsClaudeCodePrioritySpeedForRuntimeModel(
  runtimeModelId?: string | null,
): boolean {
  const modelId = parseClaudeCodeRuntimeModel(runtimeModelId).modelId
  return Boolean(modelId && CLAUDE_CODE_MODEL_BY_ID.get(modelId)?.supportsPrioritySpeed)
}

export function speedOptionsForClaudeCodeRuntimeModel(
  runtimeModelId?: string | null,
): readonly PiCodexSpeedOption[] {
  return supportsClaudeCodePrioritySpeedForRuntimeModel(runtimeModelId)
    ? PI_CODEX_SPEED_OPTIONS
    : PI_CODEX_SPEED_OPTIONS.filter((option) => option.id === PI_CODEX_DEFAULT_SPEED)
}

export function clampClaudeCodeSpeedForRuntimeModel(
  runtimeModelId: string | null | undefined,
  speed?: string | null,
): PiCodexSpeed {
  const parsed = parsePiCodexSpeed(speed)
  const modelId = parseClaudeCodeRuntimeModel(runtimeModelId).modelId
  if (modelId && !CLAUDE_CODE_MODEL_BY_ID.has(modelId)) return parsed
  if (parsed === 'fast' && !supportsClaudeCodePrioritySpeedForRuntimeModel(runtimeModelId)) {
    return PI_CODEX_DEFAULT_SPEED
  }
  return parsed
}

/** Whether the Radius speed selection maps to Claude Code fast mode (`Settings.fastMode`). */
export function claudeCodeFastModeFromSpeed(speed?: string | null): boolean {
  return parsePiCodexSpeed(speed) === 'fast'
}

/** The SDK `Options.fallbackModel` for the given runtime model, if any. */
export function claudeCodeFallbackModelFromRuntimeModel(
  runtimeModelId?: string | null,
): string | undefined {
  const modelId = parseClaudeCodeRuntimeModel(runtimeModelId).modelId
  return modelId ? CLAUDE_CODE_MODEL_BY_ID.get(modelId)?.fallbackSdkModel : undefined
}
