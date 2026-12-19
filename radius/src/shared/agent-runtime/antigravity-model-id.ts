import {
  acpDefaultModelId,
  acpNativeModelId,
  acpRuntimeModelId,
} from './acp-model-id.ts'

const ANTIGRAVITY_PROVIDER = 'antigravity'
export const ANTIGRAVITY_DEFAULT_MODEL = acpDefaultModelId(ANTIGRAVITY_PROVIDER)

export function antigravityRuntimeModelId(modelId: string): string {
  return acpRuntimeModelId(ANTIGRAVITY_PROVIDER, modelId)
}

export function antigravityNativeModelId(model?: string | null): string | undefined {
  return acpNativeModelId(ANTIGRAVITY_PROVIDER, model)
}
