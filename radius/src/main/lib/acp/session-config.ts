import type { ClientSideConnection, LoadSessionResponse, SessionConfigOption } from '@agentclientprotocol/sdk'
import { acpNativeModelId } from '@shared/agent-runtime/acp-model-id.ts'
import type { BrowserShellChatMode, BrowserShellPermissionMode } from '@shared/chat/contracts.ts'

const EXPLICIT_PERMISSION_MODE_IDS = new Set(['auto', 'plan', 'yolo', 'ask', 'bypass'])
const NORMAL_MODE_CANDIDATES = ['default', 'agent', 'code', 'ask'] as const

function hasLegacyPermissionModes(modes?: LoadSessionResponse['modes']): boolean {
  const available = modes?.availableModes
  if (!available?.length) return false
  return available.some(mode => EXPLICIT_PERMISSION_MODE_IDS.has(mode.id))
}

function resolveDesiredModeId(
  availableIds: readonly string[],
  policy: BrowserShellPermissionMode | undefined,
  chatMode?: BrowserShellChatMode,
): string | undefined {
  if (chatMode === 'plan' && availableIds.includes('plan')) return 'plan'
  if (policy === 'auto-approve' && availableIds.includes('auto')) return 'auto'
  return NORMAL_MODE_CANDIDATES.find(candidate => availableIds.includes(candidate))
}

export function acpSelectConfig(config: readonly SessionConfigOption[] | null | undefined, category: string) {
  const option = config?.find(entry => entry.category === category || entry.id === category)
  if (option?.type !== 'select') return undefined
  return { ...option, options: option.options.flatMap(entry => 'value' in entry ? [entry] : entry.options) }
}

export interface ApplyAcpModelOptions {
  provider: string
  label: string
  /** Antigravity legacy saved model IDs append `-<thinkingLevel>` to a family ID. */
  allowLegacyVariants?: boolean
}

export async function applyAcpModel(
  acp: Pick<ClientSideConnection, 'setSessionConfigOption' | 'unstable_setSessionModel'>,
  sessionId: string,
  session: LoadSessionResponse,
  model: string | undefined,
  intelligence: string | undefined,
  options: ApplyAcpModelOptions,
): Promise<LoadSessionResponse> {
  const modelId = acpNativeModelId(options.provider, model)
  let config = session.configOptions
  const select = acpSelectConfig(config, 'model')
  if (modelId && select?.options.length) {
    const isExact = select.options.some(option => option.value === modelId)
    const isLegacyVariant = options.allowLegacyVariants === true
      && !isExact
      && select.options.some(option => modelId.startsWith(`${option.value}-`))
    if (!isExact && !isLegacyVariant) {
      throw unavailableModel(options.label)
    }
    if (isLegacyVariant || select.currentValue !== modelId) {
      config = (await acp.setSessionConfigOption({ sessionId, configId: select.id, value: modelId })).configOptions
    }
    // A saved Antigravity variant already specifies its thinking level.
    if (isLegacyVariant) return { ...session, configOptions: config }
  } else if (modelId && session.models?.currentModelId !== modelId) {
    // Older ACP versions only expose a flat list of native model IDs.
    if (!session.models?.availableModels.some(option => option.modelId === modelId)) {
      throw unavailableModel(options.label)
    }
    await acp.unstable_setSessionModel({ sessionId, modelId })
    return { ...session, models: { ...session.models, currentModelId: modelId } }
  }
  const thought = acpSelectConfig(config, 'thought_level')
  if (intelligence && thought && thought.currentValue !== intelligence
      && thought.options.some(option => option.value === intelligence)) {
    config = (await acp.setSessionConfigOption({ sessionId, configId: thought.id, value: intelligence })).configOptions
  }
  return { ...session, configOptions: config }
}

function unavailableModel(label: string): Error {
  return new Error(`This model is no longer available for this ${label} session. Choose another model and try again.`)
}

function acpSupportsMode(
  session: Pick<LoadSessionResponse, 'modes' | 'configOptions'>,
  modeId: string,
): boolean {
  const config = acpSelectConfig(session.configOptions, 'mode')
  if (config?.options.length) {
    return config.options.some(option => option.value === modeId)
  }
  if (!hasLegacyPermissionModes(session.modes)) return false
  return session.modes?.availableModes.some(mode => mode.id === modeId) === true
}

export function acpSupportsAuto(session: Pick<LoadSessionResponse, 'modes' | 'configOptions'>): boolean {
  return acpSupportsMode(session, 'auto')
}

export function acpSupportsPlan(session: Pick<LoadSessionResponse, 'modes' | 'configOptions'>): boolean {
  return acpSupportsMode(session, 'plan')
}

export async function applyAcpApprovalMode(
  acp: Pick<ClientSideConnection, 'setSessionConfigOption' | 'setSessionMode'>,
  sessionId: string,
  session: LoadSessionResponse,
  policy: BrowserShellPermissionMode | undefined,
  chatMode?: BrowserShellChatMode,
): Promise<LoadSessionResponse> {
  const modes = session.modes
  const config = acpSelectConfig(session.configOptions, 'mode')
  if (config?.options.length) {
    const desired = resolveDesiredModeId(config.options.map(option => option.value), policy, chatMode)
    if (desired) {
      if (config.currentValue === desired) return session
      const { configOptions } = await acp.setSessionConfigOption({ sessionId, configId: config.id, value: desired })
      const syncLegacyModes = modes && hasLegacyPermissionModes(modes)
        && modes.availableModes.some(mode => mode.id === desired)
      return {
        ...session,
        configOptions,
        ...(syncLegacyModes ? { modes: { ...modes, currentModeId: desired } } : {}),
      }
    }
  }
  // Some ACP adapters expose thinking levels in legacy `modes` instead of
  // approval modes. Only invoke `setSessionMode` when `modes` actually declares
  // permission modes (requiring at least one explicit permission/plan mode ID
  // so thinking-level lists containing `'default'` are never overwritten).
  if (!modes || !hasLegacyPermissionModes(modes)) return session
  const desired = resolveDesiredModeId(modes.availableModes.map(mode => mode.id), policy, chatMode)
  if (!desired || modes.currentModeId === desired) return session
  await acp.setSessionMode({ sessionId, modeId: desired })
  return { ...session, modes: { ...modes, currentModeId: desired } }
}
