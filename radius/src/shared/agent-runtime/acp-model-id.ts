export const ACP_RUNTIME_PROVIDERS = ['antigravity'] as const

export type AcpRuntimeProviderId = (typeof ACP_RUNTIME_PROVIDERS)[number]

export function acpDefaultModelId(provider: string): string {
  return `${provider}-default`
}

export function acpRuntimeModelId(provider: string, modelId: string): string {
  return `${provider}:${modelId}`
}

export function acpNativeModelId(provider: string, model?: string | null): string | undefined {
  const prefix = `${provider}:`
  if (!model?.startsWith(prefix)) return undefined
  return model.slice(prefix.length) || undefined
}

export function acpProviderForRuntimeModel(
  model: string | null | undefined,
  knownProviders: readonly string[] = ACP_RUNTIME_PROVIDERS,
): string | undefined {
  const trimmed = model?.trim()
  if (!trimmed) return undefined
  for (const provider of knownProviders) {
    if (trimmed === acpDefaultModelId(provider) || acpNativeModelId(provider, trimmed)) {
      return provider
    }
  }
  return undefined
}
