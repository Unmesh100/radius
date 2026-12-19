import type {
  BrowserShellChatMode,
  BrowserShellPermissionMode,
  BrowserShellRuntimeProvider,
} from '@shared/chat/contracts'
import modelPickerResolver from '@inspector/chat-core/model-picker'
import { ACP_RUNTIME_PROVIDERS, acpDefaultModelId } from '@shared/agent-runtime/acp-model-id'
import { permissionModeFromAgentPermissionSetting } from '@shared/chat/agent-permission-settings'
import {
  PI_CODEX_DEFAULT_INTELLIGENCE_LEVEL,
  PI_CODEX_DEFAULT_SPEED,
  PI_CODEX_INTELLIGENCE_OPTIONS,
  PI_CODEX_SPEED_OPTIONS,
  type PiCodexIntelligenceLevel,
  type PiCodexSpeed,
} from '@shared/pi/codex-runtime-settings'
import {
  DEFAULT_AGENT_RUNTIME_PROVIDER,
  clampRuntimeIntelligenceLevelForRuntimeModel,
  clampRuntimeSpeedForRuntimeModel,
  defaultModelForProvider,
  enabledProviderForModel,
  intelligenceOptionsForRuntimeModel,
  modelPickerIdForRuntimeModel,
  modelsForProvider,
  providerForRuntimeModel,
  runtimeCatalogForProvider,
  runtimeModelForProvider,
  shouldShowIntelligenceControlForRuntimeModel,
  speedOptionsForRuntimeModel,
} from '@renderer/features/chat/runtime/browser-shell-runtime-provider-data'

export type NewtabMenu = 'permissions' | 'model' | 'branch' | 'project' | null

export const PERMISSION_OPTIONS = [
  'Default permissions',
  'Ask every time',
  'Auto approve',
  'Bypass permissions',
] as const

export const ANTIGRAVITY_PERMISSION_OPTIONS = ['Supervised', 'Auto-accept edits', 'Auto', 'Full access'] as const

export type PermissionOption = typeof PERMISSION_OPTIONS[number] | typeof ANTIGRAVITY_PERMISSION_OPTIONS[number]
export type ModeOption = 'Agent' | 'Plan'

const PERMISSION_OPTION_TO_MODE: Record<PermissionOption, BrowserShellPermissionMode> = {
  'Default permissions': 'default',
  'Ask every time': 'ask',
  'Auto approve': 'auto-approve',
  'Bypass permissions': 'bypass',
  'Supervised': 'default',
  'Auto-accept edits': 'auto-accept-edits',
  'Auto': 'auto-approve',
  'Full access': 'bypass',
}

export function permissionModeForLabel(label: PermissionOption): BrowserShellPermissionMode {
  return PERMISSION_OPTION_TO_MODE[label]
}

export function permissionLabelForMode(
  mode?: BrowserShellPermissionMode | null,
): PermissionOption {
  for (const option of PERMISSION_OPTIONS) {
    if (PERMISSION_OPTION_TO_MODE[option] === mode) return option
  }
  if (mode === 'auto-accept-edits') return 'Auto-accept edits'
  return PERMISSION_OPTIONS[0]
}

export function permissionLabelForSetting(setting?: string | null): PermissionOption {
  return permissionLabelForMode(permissionModeFromAgentPermissionSetting(setting))
}

export function permissionPickMatchesSetting(
  pick: PermissionOption | null,
  setting?: string | null,
): boolean {
  return pick !== null && permissionModeForLabel(pick) === permissionModeForLabel(permissionLabelForSetting(setting))
}

const MODE_OPTION_TO_CHAT_MODE: Record<ModeOption, BrowserShellChatMode> = {
  Agent: 'agent',
  Plan: 'plan',
}

export function chatModeForLabel(label: ModeOption): BrowserShellChatMode {
  return MODE_OPTION_TO_CHAT_MODE[label]
}

/**
 * Resolve the runtime provider for a send from the *selected model*, not a
 * hardcoded default. The model id is the single source of truth, so a Claude
 * model routes to the Claude Code harness even from the newtab surface.
 */
export function providerForRuntimeModelId(runtimeModelId?: string | null): BrowserShellRuntimeProvider {
  return providerForRuntimeModel(runtimeModelId) ?? DEFAULT_AGENT_RUNTIME_PROVIDER
}

/**
 * The provider whose catalog the newtab model menu lists: the user's pick when
 * it belongs to a registered catalog, else the host-declared seed's provider
 * (~/.radius/settings.toml), else the bundled default. This is what lets a
 * declared non-Claude default (e.g. a codex-bridge model) drive the newtab
 * surface instead of being silently rejected against a hardcoded catalog.
 */
export function newtabProviderForSelection(
  selectedRuntimeModelId?: string | null,
  seedRuntimeModelId?: string | null,
): BrowserShellRuntimeProvider {
  return enabledProviderForModel(selectedRuntimeModelId)
    ?? enabledProviderForModel(seedRuntimeModelId)
    ?? DEFAULT_AGENT_RUNTIME_PROVIDER
}

export function isPlanModeAvailableForRuntimeModel(runtimeModelId?: string | null): boolean {
  const provider = providerForRuntimeModelId(runtimeModelId)
  return runtimeCatalogForProvider(provider)?.chatModes?.includes('plan') === true
}

export type ModelOption = {
  id: string
  modelId: string
  runtimeModelId: string
  canonicalModelId?: string
  resolvedModelId?: string
  alias?: boolean
  label: string
  description?: string
  thinking?: boolean
  supportsImages?: boolean
  supportsPrioritySpeed?: boolean
  rank?: string
  available?: boolean
  hidden?: boolean
  disabled?: boolean
}
export type IntelligenceOption = PiCodexIntelligenceLevel
export type SpeedOption = PiCodexSpeed

export const INTELLIGENCE_OPTIONS = PI_CODEX_INTELLIGENCE_OPTIONS
export const SPEED_OPTIONS = PI_CODEX_SPEED_OPTIONS
export const DEFAULT_INTELLIGENCE_OPTION = PI_CODEX_DEFAULT_INTELLIGENCE_LEVEL
export const DEFAULT_SPEED_OPTION = PI_CODEX_DEFAULT_SPEED

function modelIdFromRuntimeModelId(runtimeModelId: string): string {
  return runtimeModelId.split('/').pop() ?? runtimeModelId
}

export function newtabModelOptions(provider: BrowserShellRuntimeProvider): readonly ModelOption[] {
  return modelsForProvider(provider).map((model) => ({
    id: model.id,
    modelId: modelIdFromRuntimeModelId(model.id),
    runtimeModelId: model.id,
    canonicalModelId: model.canonicalModelId,
    resolvedModelId: model.resolvedModelId,
    alias: model.alias,
    label: model.label,
    description: model.description ?? '',
    thinking: model.thinking,
    supportsImages: true,
    supportsPrioritySpeed: model.supportsPrioritySpeed,
    rank: model.rank,
    available: model.available,
    hidden: model.hidden,
    disabled: model.disabled,
  }))
}

function fallbackNewtabModelOption(provider: BrowserShellRuntimeProvider): ModelOption {
  const runtimeModelId = defaultModelForProvider(provider)
  return {
    id: runtimeModelId,
    modelId: modelIdFromRuntimeModelId(runtimeModelId),
    runtimeModelId,
    label: runtimeModelId,
    description: '',
    thinking: true,
    supportsImages: true,
  }
}

export function newtabModelOptionForRuntimeModelId(
  provider: BrowserShellRuntimeProvider,
  runtimeModelId: string,
): ModelOption | undefined {
  const pickerModelId = modelPickerIdForRuntimeModel(runtimeModelId)
  return newtabModelOptions(provider)
    .find((model) => model.runtimeModelId === pickerModelId)
}

export function defaultNewtabModelOption(provider: BrowserShellRuntimeProvider): ModelOption {
  const pickerModelId = modelPickerIdForRuntimeModel(defaultModelForProvider(provider))
  const models = newtabModelOptions(provider)
  return models.find((model) => model.runtimeModelId === pickerModelId)
    ?? models[0]
    ?? fallbackNewtabModelOption(provider)
}

/**
 * The runtime model id a newtab send should use: the picked model when it is
 * still offered by the provider's current catalog, else the seed, else the
 * catalog default. Membership is re-checked against the live catalog so a
 * stale pick (e.g. a model removed by a settings-driven catalog update)
 * falls back.
 */
export function newtabRuntimeModelId(
  provider: BrowserShellRuntimeProvider,
  selectedRuntimeModelId?: string | null,
  seedRuntimeModelId?: string | null,
): string {
  const models = newtabModelOptions(provider)
  const selectedModelId = selectedRuntimeModelId
    ? runtimeModelForProvider(provider, selectedRuntimeModelId)
    : undefined
  const seedModelId = seedRuntimeModelId
    ? runtimeModelForProvider(provider, seedRuntimeModelId)
    : defaultModelForProvider(provider)
  const defaultAlias = (ACP_RUNTIME_PROVIDERS as readonly string[]).includes(provider)
    ? acpDefaultModelId(provider)
    : undefined
  if (defaultAlias && (selectedModelId ?? seedModelId) === defaultAlias) return defaultAlias
  return modelPickerResolver.resolveModelPicker({
    models,
    presentationPolicy: runtimeCatalogForProvider(provider)?.presentationPolicy,
    selectedModelId,
    defaultModelId: modelPickerIdForRuntimeModel(seedModelId),
  }).selectedModelId ?? defaultModelForProvider(provider)
}

export function primaryNewtabModelOptions(provider: BrowserShellRuntimeProvider): readonly ModelOption[] {
  const models = newtabModelOptions(provider)
  return modelPickerResolver.resolveModelPicker({
    models,
    presentationPolicy: runtimeCatalogForProvider(provider)?.presentationPolicy,
    defaultModelId: modelPickerIdForRuntimeModel(defaultModelForProvider(provider)),
  }).primaryModels
}

export function otherNewtabModelOptions(provider: BrowserShellRuntimeProvider): readonly ModelOption[] {
  const models = newtabModelOptions(provider)
  return modelPickerResolver.resolveModelPicker({
    models,
    presentationPolicy: runtimeCatalogForProvider(provider)?.presentationPolicy,
    defaultModelId: modelPickerIdForRuntimeModel(defaultModelForProvider(provider)),
  }).overflowModels
}

export function fastNewtabModelOptions(provider: BrowserShellRuntimeProvider): readonly ModelOption[] {
  return newtabModelOptions(provider)
    .filter((model) => model.supportsPrioritySpeed === true)
}

export function compactModelLabel(label: string): string {
  return label.replace(/^GPT[-\s]*/i, '')
}

export function intelligenceLabelForId(id: IntelligenceOption): string {
  if (id === 'max') return 'Max'
  if (id === 'ultra') return 'Ultra'
  return INTELLIGENCE_OPTIONS.find((option) => option.id === id)?.label ?? 'Extra High'
}

export function intelligenceOptionsForModelId(runtimeModelId: string) {
  return intelligenceOptionsForRuntimeModel(runtimeModelId)
}

export function speedOptionsForModelId(runtimeModelId: string) {
  return speedOptionsForRuntimeModel(runtimeModelId)
}

export function shouldShowIntelligenceForModelId(runtimeModelId: string): boolean {
  return shouldShowIntelligenceControlForRuntimeModel(runtimeModelId)
}

export function clampIntelligenceForModelId(
  runtimeModelId: string,
  level?: string | null,
): IntelligenceOption {
  return clampRuntimeIntelligenceLevelForRuntimeModel(runtimeModelId, level)
}

export function clampSpeedForModelId(
  runtimeModelId: string,
  speed?: string | null,
): SpeedOption {
  return clampRuntimeSpeedForRuntimeModel(runtimeModelId, speed)
}
