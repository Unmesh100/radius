import {
  applyPiRuntimeModelOverridesFromSettingsPreferences,
  clampPiCodexIntelligenceLevelForRuntimeModel,
  clampPiCodexSpeedForRuntimeModel,
  defaultRuntimeModelForPiInferenceProvider,
  getPiRuntimeModelsForProvider,
  intelligenceOptionsForPiRuntimeModel,
  isPiCodexRuntimeModel,
  PI_CODEX_DEFAULT_RUNTIME_MODEL_ID,
  parsePiRuntimeModel,
  runtimeModelForDefaultPiInferenceProvider,
  shouldShowPiIntelligenceControl,
  speedOptionsForPiRuntimeModel,
} from '@shared/pi/codex-models'
import {
  PI_CODEX_DEFAULT_INTELLIGENCE_LEVEL,
  PI_CODEX_DEFAULT_SPEED,
  PI_CODEX_SPEED_OPTIONS,
  parsePiCodexIntelligenceLevel,
  parsePiCodexSpeed,
} from '@shared/pi/codex-runtime-settings'
import {
  PI_DEFAULT_INFERENCE_PROVIDER_ID,
  type PiInferenceProviderId,
} from '@shared/pi/inference-providers'
import type {
  BrowserShellChatCapabilities,
} from '@shared/chat/capabilities'
import type { NewtabPresentationSeed } from '@shared/internal-pages/newtab-presentation-seed'
import {
  PI_RUNTIME_PROVIDER_ID,
  type BrowserShellPermissionMode,
  type BrowserShellRuntimeProvider,
} from '@shared/chat/contracts'
import {
  CODEX_BRIDGE_PROVIDER_ID,
  normalizeCodexBridgeModelDisplayLabel,
  normalizeCodexBridgeRuntimeModelAlias,
} from '@shared/codex/codex-bridge-runtime'
import { createCodexBridgeModelCatalog } from '@shared/codex/codex-bridge-model-catalog'
import {
  claudeCodeCanonicalModelIdFromRuntimeModel,
  CLAUDE_CODE_PROVIDER_ID,
} from '@shared/claude-code/claude-code-runtime'
import { createClaudeCodeModelCatalog } from '@shared/claude-code/claude-code-model-catalog'
import {
  CURSOR_AGENT_PROVIDER_ID,
} from '@shared/cursor/cursor-agent-runtime'
import { createCursorAgentModelCatalog } from '@shared/cursor/cursor-agent-model-catalog'
import {
  ACP_RUNTIME_PROVIDERS,
  acpDefaultModelId,
  acpNativeModelId,
  acpProviderForRuntimeModel,
} from '@shared/agent-runtime/acp-model-id'
import {
  agentHarnessRuntimeCatalogsFromSettingsPreferences,
  DEFAULT_AGENT_HARNESS_INTELLIGENCE_LEVELS,
  intelligenceLabelForLevel,
  type AgentHarnessRuntimeCatalogsByProvider,
  type AgentHarnessRuntimeProviderRuntimeCatalog,
} from '@shared/agent-runtime/harness-model-catalog'
import { applyAgentHarnessModelPresentationPolicy } from '@shared/agent-runtime/harness-model-presentation-policy'
let debugHarnessSelection: (stage: string, detail: Record<string, unknown>) => void = () => {}
export function setRuntimeProviderDebugSink(sink: typeof debugHarnessSelection): void {
  debugHarnessSelection = sink
}

export type RuntimeProviderModel = {
  id: string
  runtimeModelId?: string
  canonicalModelId?: string
  resolvedModelId?: string
  providerModelId?: string
  alias?: boolean
  label: string
  description?: string
  thinking?: boolean
  supportedThinkingLevels?: readonly string[]
  supportsPrioritySpeed?: boolean
  rank?: string
  providerDefault?: boolean
  available?: boolean
  hidden?: boolean
  provider?: string
  credentialSource?: string
  disabled?: boolean
}

export type RuntimeProviderModelGroup = {
  id: string
  provider: BrowserShellRuntimeProvider
  credentialSource?: string
  label: string
  shortLabel: string
  defaultModelId?: string
  presentationPolicy?: AgentHarnessRuntimeProviderRuntimeCatalog['presentationPolicy']
  options: RuntimeProviderModel[]
}

export type RuntimeProviderDataEntry = {
  label: string
  shortLabel: string
  defaultModel: string
  models: RuntimeProviderModel[]
}

const UNSUPPORTED_CAPABILITIES: BrowserShellChatCapabilities = {
  images: false,
  attachments: false,
  pdfs: false,
  mcp: false,
  skills: false,
  checkpoints: false,
}

const PI_RUNTIME_PROVIDER_DATA: RuntimeProviderDataEntry = {
  label: 'Internal runtime',
  shortLabel: 'Runtime',
  defaultModel: PI_CODEX_DEFAULT_RUNTIME_MODEL_ID,
  models: getPiRuntimeModelsForProvider(PI_DEFAULT_INFERENCE_PROVIDER_ID).map((model) => ({
    id: model.runtimeModelId,
    label: model.label,
    description: model.description,
    thinking: model.thinking,
    supportedThinkingLevels: model.supportedThinkingLevels,
    supportsPrioritySpeed: model.supportsPrioritySpeed,
    rank: model.rank,
    provider: PI_RUNTIME_PROVIDER_ID,
    disabled: model.disabled,
  })),
}

export const DEFAULT_AGENT_RUNTIME_PROVIDER: BrowserShellRuntimeProvider = CLAUDE_CODE_PROVIDER_ID

const DEFAULT_AGENT_HARNESS_RUNTIME_CATALOGS: AgentHarnessRuntimeCatalogsByProvider = {
  [CLAUDE_CODE_PROVIDER_ID]: applyAgentHarnessModelPresentationPolicy(createClaudeCodeModelCatalog()),
  [CODEX_BRIDGE_PROVIDER_ID]: applyAgentHarnessModelPresentationPolicy(createCodexBridgeModelCatalog()),
  [CURSOR_AGENT_PROVIDER_ID]: applyAgentHarnessModelPresentationPolicy(createCursorAgentModelCatalog()),
}

let agentHarnessRuntimeCatalogs: AgentHarnessRuntimeCatalogsByProvider =
  DEFAULT_AGENT_HARNESS_RUNTIME_CATALOGS

/**
 * Version signal for the module-level catalog registry above. Every function
 * in this module reads that hidden mutable state, so React memos keyed only
 * on runtime.model/provider go stale when a catalog update lands after first
 * render (the internal chat page always receives catalogs via an async
 * snapshot push). Components include the version in their memo deps via
 * `useRuntimeProviderCatalogsVersion` so catalog updates recompute them.
 */
let runtimeProviderCatalogsVersion = 0
const runtimeProviderCatalogsListeners = new Set<() => void>()

export function getRuntimeProviderCatalogsVersion(): number {
  return runtimeProviderCatalogsVersion
}

export function subscribeToRuntimeProviderCatalogs(listener: () => void): () => void {
  runtimeProviderCatalogsListeners.add(listener)
  return () => {
    runtimeProviderCatalogsListeners.delete(listener)
  }
}

function notifyRuntimeProviderCatalogsChanged(): void {
  runtimeProviderCatalogsVersion += 1
  for (const listener of runtimeProviderCatalogsListeners) {
    try {
      listener()
    } catch {
      // Keep catalog notifications best-effort.
    }
  }
}

const DEFAULT_HIDDEN_INTELLIGENCE_OPTIONS = [{
  id: PI_CODEX_DEFAULT_INTELLIGENCE_LEVEL,
  label: 'Default',
}]
const DEFAULT_SPEED_OPTIONS = PI_CODEX_SPEED_OPTIONS.filter((option) => option.id === PI_CODEX_DEFAULT_SPEED)

function isNonEmptyRuntimeProvider(value: unknown): value is BrowserShellRuntimeProvider {
  return typeof value === 'string' && value.trim().length > 0
}

export function providerForRuntimeModel(model?: string | null): BrowserShellRuntimeProvider | undefined {
  const value = model?.trim()
  if (!value) return undefined
  const acpProvider = acpProviderForRuntimeModel(value, ACP_RUNTIME_PROVIDERS)
  if (acpProvider) return acpProvider
  const colonIndex = value.indexOf(':')
  const slashIndex = value.indexOf('/')
  if (colonIndex > 0 && (slashIndex < 0 || colonIndex < slashIndex)) {
    const colonProvider = value.slice(0, colonIndex)
    if (runtimeCatalogForProvider(colonProvider)) {
      return colonProvider
    }
  }
  if (slashIndex <= 0) return undefined
  return value.slice(0, slashIndex) as BrowserShellRuntimeProvider
}

function runtimeCatalogEntries(): AgentHarnessRuntimeProviderRuntimeCatalog[] {
  return Object.values(agentHarnessRuntimeCatalogs)
    .filter((catalog): catalog is AgentHarnessRuntimeProviderRuntimeCatalog => Boolean(catalog))
}

function visibleRuntimeCatalogEntries(): AgentHarnessRuntimeProviderRuntimeCatalog[] {
  return runtimeCatalogEntries()
    .filter((catalog) => catalog.provider !== PI_RUNTIME_PROVIDER_ID && catalog.models.length > 0)
}

function isSelectableRuntimeModel(model: AgentHarnessRuntimeProviderRuntimeCatalog['models'][number]): boolean {
  return model.hidden !== true && model.available !== false
}

export function runtimeCatalogForProvider(
  provider?: BrowserShellRuntimeProvider | null,
): AgentHarnessRuntimeProviderRuntimeCatalog | undefined {
  return provider ? agentHarnessRuntimeCatalogs[provider] : undefined
}

function modelCatalogForProvider(
  provider: BrowserShellRuntimeProvider,
): AgentHarnessRuntimeProviderRuntimeCatalog | undefined {
  return runtimeCatalogForProvider(provider)
}

function modelCatalogForRuntimeModel(
  model?: string | null,
): AgentHarnessRuntimeProviderRuntimeCatalog | undefined {
  const normalizedModel = normalizeCodexBridgeRuntimeModelAlias(model)
  if (!normalizedModel) return undefined
  const exact = runtimeCatalogEntries()
    .find((catalog) => catalog.models.some((option) => (
      option.id === normalizedModel && isSelectableRuntimeModel(option)
    )))
  if (exact) return exact
  const provider = providerForRuntimeModel(normalizedModel)
  return provider ? modelCatalogForProvider(provider) : undefined
}

function selectableModelOptionForProvider(
  provider: BrowserShellRuntimeProvider,
  model?: string | null,
): AgentHarnessRuntimeProviderRuntimeCatalog['models'][number] | undefined {
  const normalizedModel = normalizeCodexBridgeRuntimeModelAlias(model)
  const catalog = modelCatalogForProvider(provider)
  if (!catalog || !normalizedModel) return undefined

  const exact = catalog.models.find((option) => (
    option.id === normalizedModel && isSelectableRuntimeModel(option)
  ))
  if (exact) return exact

  if (provider !== CLAUDE_CODE_PROVIDER_ID) return undefined
  const canonicalModelId = claudeCodeCanonicalModelIdFromRuntimeModel(normalizedModel)
  if (!canonicalModelId) return undefined
  return catalog.models.find((option) => (
    option.canonicalModelId === canonicalModelId && isSelectableRuntimeModel(option)
  ))
}

function unavailableHarnessRuntimeModel(model?: string | null): boolean {
  if (!model || isPiCodexRuntimeModel(model)) return false
  const provider = providerForRuntimeModel(model)
  return Boolean(provider && provider !== PI_RUNTIME_PROVIDER_ID && !runtimeCatalogForProvider(provider))
}

function discoveredAcpDefaultModel(provider: BrowserShellRuntimeProvider): string | undefined {
  const defaultAlias = acpDefaultModelId(provider)
  const catalog = modelCatalogForProvider(provider)
  if (catalog?.defaultModel !== defaultAlias) return undefined
  return catalog.models.find((model) => (
    model.id === catalog.providerDefaultModel
    && model.id !== defaultAlias
    && !model.disabled
    && isSelectableRuntimeModel(model)
  ))?.id
}

/** Display the CLI's current model for the alias stored in existing chats. */
export function modelPickerIdForRuntimeModel(model: string): string {
  for (const provider of ACP_RUNTIME_PROVIDERS) {
    if (model === acpDefaultModelId(provider)) {
      return discoveredAcpDefaultModel(provider) ?? model
    }
  }
  return model
}

function modelOptionForRuntimeModel(model: string | null | undefined): RuntimeProviderModel | undefined {
  const normalizedModel = normalizeCodexBridgeRuntimeModelAlias(model)
  const catalog = modelCatalogForRuntimeModel(normalizedModel)
  if (!catalog || !normalizedModel) return undefined
  return selectableModelOptionForProvider(catalog.provider, modelPickerIdForRuntimeModel(normalizedModel))
}

function modelsFromCatalog(provider: BrowserShellRuntimeProvider): RuntimeProviderModel[] | null {
  const catalog = modelCatalogForProvider(provider)
  if (!catalog) return null
  const defaultAlias = acpDefaultModelId(provider)
  const hideDefaultAlias = catalog.defaultModel === defaultAlias && Boolean(discoveredAcpDefaultModel(provider))
  return catalog.models
    .filter((model) => isSelectableRuntimeModel(model) && (!hideDefaultAlias || model.id !== defaultAlias))
    .map((model) => ({
      ...model,
      provider,
    }))
}

export function isRuntimeProvider(value: string): value is BrowserShellRuntimeProvider {
  return isNonEmptyRuntimeProvider(value)
}

export function isEnabledRuntimeProvider(provider?: BrowserShellRuntimeProvider): provider is BrowserShellRuntimeProvider {
  if (!provider) return false
  if (provider === PI_RUNTIME_PROVIDER_ID) return true
  return Boolean(runtimeCatalogForProvider(provider))
}

export function defaultModelForProvider(provider: BrowserShellRuntimeProvider): string {
  if (provider === PI_RUNTIME_PROVIDER_ID) return PI_RUNTIME_PROVIDER_DATA.defaultModel
  return modelCatalogForProvider(provider)?.defaultModel ?? provider
}

export function defaultModelForPiInferenceProvider(provider: PiInferenceProviderId): string {
  return defaultRuntimeModelForPiInferenceProvider(provider)
}

export function modelForDefaultPiInferenceProvider(
  model: string | null | undefined,
  provider: PiInferenceProviderId,
): string {
  return runtimeModelForDefaultPiInferenceProvider(model, provider)
}

export function isRuntimeModelForProvider(
  provider: BrowserShellRuntimeProvider,
  model?: string | null,
): boolean {
  if (provider === PI_RUNTIME_PROVIDER_ID) return isPiCodexRuntimeModel(model)
  return Boolean(selectableModelOptionForProvider(provider, model))
}

export function runtimeModelForProvider(
  provider: BrowserShellRuntimeProvider,
  model?: string | null,
  defaultInferenceProvider: PiInferenceProviderId = PI_DEFAULT_INFERENCE_PROVIDER_ID,
): string {
  if (provider === PI_RUNTIME_PROVIDER_ID) {
    return runtimeModelForDefaultPiInferenceProvider(model, defaultInferenceProvider)
  }
  const normalizedModel = normalizeCodexBridgeRuntimeModelAlias(model)
  const candidate = selectableModelOptionForProvider(provider, normalizedModel)?.id
  return candidate ?? modelCatalogForProvider(provider)?.defaultModel ?? normalizedModel ?? defaultModelForProvider(provider)
}

export function credentialSourceForRuntimeModel(
  provider: BrowserShellRuntimeProvider,
  model?: string | null,
): string | undefined {
  const catalog = modelCatalogForProvider(provider)
  if (!catalog) return undefined
  const runtimeModel = runtimeModelForProvider(provider, model ?? catalog.defaultModel)
  return catalog.models.find((option) => option.id === runtimeModel && isSelectableRuntimeModel(option))?.credentialSource
    ?? catalog.models.find((option) => option.id === catalog.defaultModel && isSelectableRuntimeModel(option))?.credentialSource
    ?? catalog.models.find(isSelectableRuntimeModel)?.credentialSource
}

/** Whether this provider's current catalog offers the model under that exact sign-in or configuration. */
export function runtimeModelOffersCredentialSource(
  provider: BrowserShellRuntimeProvider,
  model: string | null | undefined,
  credentialSource: string | null | undefined,
): boolean {
  const source = credentialSource?.trim()
  const catalog = modelCatalogForProvider(provider)
  if (!source || !catalog || !model) return false
  const runtimeModel = runtimeModelForProvider(provider, model)
  return catalog.models.some((option) => (
    option.id === runtimeModel && isSelectableRuntimeModel(option) && option.credentialSource === source
  ))
}

export function capabilitiesForRuntimeProvider(
  provider?: BrowserShellRuntimeProvider | null,
): BrowserShellChatCapabilities {
  if (provider === PI_RUNTIME_PROVIDER_ID) {
    return { ...UNSUPPORTED_CAPABILITIES, images: true, attachments: true, pdfs: true, skills: true }
  }
  const catalogCapabilities = provider ? runtimeCatalogForProvider(provider)?.capabilities : undefined
  return {
    ...UNSUPPORTED_CAPABILITIES,
    ...(catalogCapabilities ?? {}),
  }
}

export function modelsForProvider(provider: BrowserShellRuntimeProvider): RuntimeProviderModel[] {
  if (provider === PI_RUNTIME_PROVIDER_ID) return PI_RUNTIME_PROVIDER_DATA.models
  return modelsFromCatalog(provider) ?? []
}

/**
 * Align the renderer's bootstrap catalog with the resolved controls carried by a
 * new-tab presentation seed. Internal chat pages do not have synchronous
 * access to the host's discovered catalog, so without this overlay React's
 * first render briefly falls back to bundled labels or hides effort/speed
 * controls for a discovered alias. The host catalog replaces this overlay.
 */
export function applyRuntimeProviderPresentationSeed(
  seed: Pick<NewtabPresentationSeed, 'runtime'> | null | undefined,
): void {
  if (!seed || seed.runtime.selection.provider === PI_RUNTIME_PROVIDER_ID) return
  const provider = seed.runtime.selection.provider
  const catalog = modelCatalogForProvider(provider)
  const modelId = normalizeCodexBridgeRuntimeModelAlias(seed.runtime.selection.model)
  const rawModelLabel = seed.runtime.modelLabel.trim()
  const modelLabel = provider === CODEX_BRIDGE_PROVIDER_ID
    ? normalizeCodexBridgeModelDisplayLabel(rawModelLabel)
    : rawModelLabel
  if (!catalog || !modelId || !modelLabel) return
  if (modelPickerIdForRuntimeModel(modelId) !== modelId) return

  const existingIndex = catalog.models.findIndex((model) => model.id === modelId)
  const existingModel = existingIndex >= 0 ? catalog.models[existingIndex] : null
  if (existingModel?.label === modelLabel
    && existingModel.thinking === seed.runtime.showIntelligence
    && existingModel.supportsPrioritySpeed === seed.runtime.showSpeed) return

  const seededModel = {
    ...(existingModel ?? {
      id: modelId,
      runtimeModelId: acpNativeModelId(provider, modelId)
        ?? (modelId.includes('/') ? modelId.slice(modelId.indexOf('/') + 1) : modelId),
      credentialSource: seed.runtime.selection.credentialSource,
      available: true,
    }),
    label: modelLabel,
    thinking: seed.runtime.showIntelligence,
    supportsPrioritySpeed: seed.runtime.showSpeed,
  }
  const models = [...catalog.models]
  if (existingIndex >= 0) models[existingIndex] = seededModel
  else models.push(seededModel)

  agentHarnessRuntimeCatalogs = {
    ...agentHarnessRuntimeCatalogs,
    [provider]: {
      ...catalog,
      models,
    },
  }
  notifyRuntimeProviderCatalogsChanged()
}

/**
 * The registered runtime provider whose current catalog contains the given
 * model, or null. Catalog membership (not id-prefix) so selections pointing at
 * models removed from the catalog fall back instead of being trusted.
 */
export function enabledProviderForModel(model?: string | null): BrowserShellRuntimeProvider | null {
  const normalizedModel = normalizeCodexBridgeRuntimeModelAlias(model)
  if (!normalizedModel) return null
  const catalog = runtimeCatalogEntries()
    .find((entry) => entry.models.some((option) => (
      option.id === normalizedModel && !option.disabled && isSelectableRuntimeModel(option)
    )))
  if (catalog) return catalog.provider
  const provider = providerForRuntimeModel(normalizedModel)
  return provider && selectableModelOptionForProvider(provider, normalizedModel)
    ? provider
    : null
}

export function modelsForPiInferenceProvider(provider: PiInferenceProviderId): RuntimeProviderModel[] {
  return getPiRuntimeModelsForProvider(provider).map((model) => ({
    id: model.runtimeModelId,
    label: model.label,
    description: model.description,
    thinking: model.thinking,
    supportedThinkingLevels: model.supportedThinkingLevels,
    supportsPrioritySpeed: model.supportsPrioritySpeed,
    rank: model.rank,
    provider: PI_RUNTIME_PROVIDER_ID,
    disabled: model.disabled,
  }))
}

export function modelsForRuntimeModel(model: string): RuntimeProviderModel[] {
  const catalog = modelCatalogForRuntimeModel(model)
  if (catalog) return modelsForProvider(catalog.provider)
  if (unavailableHarnessRuntimeModel(model)) return []
  const parsed = parsePiRuntimeModel(model)
  const providerModels = modelsForPiInferenceProvider(parsed.provider)
  return providerModels.length > 0 ? providerModels : modelsForProvider(PI_RUNTIME_PROVIDER_ID)
}

function unavailableRuntimeModelGroup(
  provider: BrowserShellRuntimeProvider,
  model?: string | null,
): RuntimeProviderModelGroup {
  const modelId = model?.trim() || provider
  return {
    id: provider,
    provider,
    label: 'Harness unavailable',
    shortLabel: 'Unavailable',
    options: [{
      id: modelId,
      label: modelId,
      description: `The ${provider} harness is not registered in this app session.`,
      provider,
      disabled: true,
    }],
  }
}

export function runtimeModelGroupsForModel(
  model: string,
  provider?: BrowserShellRuntimeProvider | null,
): RuntimeProviderModelGroup[] {
  const selectedProvider = provider ?? providerForRuntimeModel(model)
  const groups = visibleRuntimeCatalogEntries()
    .map((catalog) => ({
      id: catalog.provider,
      provider: catalog.provider,
      label: catalog.label,
      shortLabel: catalog.shortLabel,
      defaultModelId: modelPickerIdForRuntimeModel(catalog.defaultModel),
      presentationPolicy: catalog.presentationPolicy,
      options: modelsForProvider(catalog.provider),
    }))
    .filter((group) => group.options.length > 0)

  if (
    selectedProvider &&
    selectedProvider !== PI_RUNTIME_PROVIDER_ID &&
    !runtimeCatalogForProvider(selectedProvider)
  ) {
    return [unavailableRuntimeModelGroup(selectedProvider, model), ...groups]
  }

  return groups
}

export function applyRuntimeProviderModelsFromSettingsPreferences(
  preferences: Record<string, unknown> | null | undefined,
): void {
  applyPiRuntimeModelOverridesFromSettingsPreferences(preferences)
  agentHarnessRuntimeCatalogs = {
    ...DEFAULT_AGENT_HARNESS_RUNTIME_CATALOGS,
    ...Object.fromEntries(
      Object.entries(agentHarnessRuntimeCatalogsFromSettingsPreferences(preferences))
        .map(([provider, catalog]) => [
          provider,
          catalog ? applyAgentHarnessModelPresentationPolicy(catalog) : catalog,
        ]),
    ),
  }
  debugHarnessSelection('renderer:runtime-catalog-applied', {
    providerCount: Object.keys(agentHarnessRuntimeCatalogs).length,
    providers: Object.values(agentHarnessRuntimeCatalogs).filter((catalog): catalog is NonNullable<typeof catalog> =>
      catalog !== undefined
    ).map((catalog) => ({
      provider: catalog.provider,
      harnessId: catalog.harnessId,
      defaultModel: catalog.defaultModel,
      modelCount: catalog.models.length,
      chatModes: catalog.chatModes,
    })),
  })
  notifyRuntimeProviderCatalogsChanged()
}

export function intelligenceOptionsForRuntimeModel(model: string) {
  const catalog = modelCatalogForRuntimeModel(model)
  if (catalog) {
    if (catalog.composerControls?.intelligence === false) return DEFAULT_HIDDEN_INTELLIGENCE_OPTIONS
    const selectedModel = modelOptionForRuntimeModel(model)
    if (selectedModel?.thinking === false) return DEFAULT_HIDDEN_INTELLIGENCE_OPTIONS
    const levels = selectedModel?.supportedThinkingLevels?.length
      ? selectedModel.supportedThinkingLevels
      : selectedModel?.thinking === true || catalog.composerControls?.intelligence === true
        ? DEFAULT_AGENT_HARNESS_INTELLIGENCE_LEVELS
        : []
    return levels.length > 0
      ? levels.map((level) => ({ id: level, label: intelligenceLabelForLevel(level) }))
      : DEFAULT_HIDDEN_INTELLIGENCE_OPTIONS
  }
  if (unavailableHarnessRuntimeModel(model)) return DEFAULT_HIDDEN_INTELLIGENCE_OPTIONS
  return intelligenceOptionsForPiRuntimeModel(model)
}

export function shouldShowIntelligenceControlForRuntimeModel(model: string): boolean {
  const catalog = modelCatalogForRuntimeModel(model)
  if (catalog) {
    if (catalog.composerControls?.intelligence === false) return false
    const selectedModel = modelOptionForRuntimeModel(model)
    if (!selectedModel) return catalog.composerControls?.intelligence === true
    return selectedModel.thinking === true
  }
  if (unavailableHarnessRuntimeModel(model)) return false
  return shouldShowPiIntelligenceControl(model)
}

export function speedOptionsForRuntimeModel(model: string) {
  const catalog = modelCatalogForRuntimeModel(model)
  if (catalog) {
    if (catalog.composerControls?.speed === false) return DEFAULT_SPEED_OPTIONS
    const selectedModel = modelOptionForRuntimeModel(model)
    return selectedModel?.supportsPrioritySpeed === true
      ? PI_CODEX_SPEED_OPTIONS
      : DEFAULT_SPEED_OPTIONS
  }
  if (unavailableHarnessRuntimeModel(model)) return DEFAULT_SPEED_OPTIONS
  return speedOptionsForPiRuntimeModel(model)
}

export function clampRuntimeIntelligenceLevelForRuntimeModel(
  model: string | null | undefined,
  level?: string | null,
) {
  const catalog = modelCatalogForRuntimeModel(model)
  if (catalog && model) {
    const supported = intelligenceOptionsForRuntimeModel(model).map((option) => option.id)
    const parsed = parsePiCodexIntelligenceLevel(level ?? PI_CODEX_DEFAULT_INTELLIGENCE_LEVEL)
    const requested = parsed === 'minimal' && supported.includes('off') ? 'off' : parsed
    return supported.includes(requested) ? requested : PI_CODEX_DEFAULT_INTELLIGENCE_LEVEL
  }
  if (unavailableHarnessRuntimeModel(model)) return PI_CODEX_DEFAULT_INTELLIGENCE_LEVEL
  return clampPiCodexIntelligenceLevelForRuntimeModel(model, level)
}

/**
 * Clamp a permission mode to what the provider's catalog can honor: modes the
 * harness declares in `permissions.unsupportedModes` fall back to 'default'
 * (e.g. cursor's 'ask' — no interactive approval round-trip). Mirrors the
 * intelligence/speed clamps above so persisted or inherited selections never
 * send a harness a mode it declared it cannot keep.
 */
export function clampPermissionModeForRuntimeProvider(
  provider: BrowserShellRuntimeProvider | undefined,
  mode: BrowserShellPermissionMode,
): BrowserShellPermissionMode {
  const catalog = runtimeCatalogForProvider(provider)
  if (provider === 'antigravity') {
    if (mode === 'ask' || (mode === 'auto-approve' && !catalog)) return 'default'
  } else if (mode === 'auto-accept-edits') {
    mode = 'ask'
  }
  return catalog?.permissions?.unsupportedModes?.includes(mode) ? 'default' : mode
}

export function clampRuntimeSpeedForRuntimeModel(
  model: string | null | undefined,
  speed?: string | null,
) {
  const catalog = modelCatalogForRuntimeModel(model)
  if (catalog && model) {
    const parsed = parsePiCodexSpeed(speed)
    return speedOptionsForRuntimeModel(model).some((option) => option.id === parsed)
      ? parsed
      : PI_CODEX_DEFAULT_SPEED
  }
  if (unavailableHarnessRuntimeModel(model)) return PI_CODEX_DEFAULT_SPEED
  return clampPiCodexSpeedForRuntimeModel(model, speed)
}
