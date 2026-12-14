export const CURSOR_AGENT_PROVIDER_ID = 'cursor' as const
export const CURSOR_AGENT_DEFAULT_MODEL_ID = 'composer-2.5' as const
export const CURSOR_AGENT_DEFAULT_RUNTIME_MODEL_ID =
  `${CURSOR_AGENT_PROVIDER_ID}/${CURSOR_AGENT_DEFAULT_MODEL_ID}` as const
export const CURSOR_AGENT_API_KEY_CREDENTIAL_SOURCE = 'cursor-api-key' as const

const CURSOR_AGENT_RUNTIME_MODEL_PREFIX = `${CURSOR_AGENT_PROVIDER_ID}/`

export interface ParsedCursorAgentRuntimeModel {
  credentialSource: typeof CURSOR_AGENT_API_KEY_CREDENTIAL_SOURCE
  modelId: string
  runtimeModelId: string
}

function normalizeCursorModelId(value?: string | null): string | undefined {
  const trimmed = value?.trim()
  if (!trimmed) return undefined
  const rawModelId = trimmed.startsWith(CURSOR_AGENT_RUNTIME_MODEL_PREFIX)
    ? trimmed.slice(CURSOR_AGENT_RUNTIME_MODEL_PREFIX.length).trim()
    : trimmed
  return rawModelId || undefined
}

export function cursorAgentRuntimeModelId(modelId?: string | null): string {
  const normalizedModelId = normalizeCursorModelId(modelId) ?? CURSOR_AGENT_DEFAULT_MODEL_ID
  return `${CURSOR_AGENT_RUNTIME_MODEL_PREFIX}${normalizedModelId}`
}

export function parseCursorAgentRuntimeModel(
  model?: string | null,
): ParsedCursorAgentRuntimeModel {
  const modelId = normalizeCursorModelId(model) ?? CURSOR_AGENT_DEFAULT_MODEL_ID
  return {
    credentialSource: CURSOR_AGENT_API_KEY_CREDENTIAL_SOURCE,
    modelId,
    runtimeModelId: cursorAgentRuntimeModelId(modelId),
  }
}

export function cursorModelFromRuntimeModel(model?: string | null): string {
  return parseCursorAgentRuntimeModel(model).modelId
}

