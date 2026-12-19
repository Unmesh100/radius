import {
  abortAcpTurn,
  closeAllAcpSessions,
  replyToAcpPermission,
  runAcpTurn,
  steerAcpTurn,
} from '@main/lib/acp/runner.ts'
import type { RuntimeAgentTurnStartInput, RuntimeAgentTurnSteerInput } from '@main/lib/agent-runtime/extensions/types.ts'
import { AntigravityBackgroundWork } from './background-work.ts'
import {
  antigravitySupportsHttpMcp,
  antigravitySupportsSteering,
  type AntigravitySpawn,
} from './session.ts'

type StartAgentTurn = typeof import('@main/lib/chat/chat-turn-service.ts').chatTurnService.startAgentInitiatedTurn

type AntigravityTurnOptions = {
  spawnAcp: AntigravitySpawn
  onAuthRequired?: () => Promise<void>
  startAgentTurn?: StartAgentTurn
}

export {
  replyToAcpPermission as replyToAntigravityPermission,
  abortAcpTurn as abortAntigravityTurn,
}

export function steerAntigravityTurn(input: RuntimeAgentTurnSteerInput): Promise<void> {
  return steerAcpTurn(input, 'Antigravity')
}

export function closeAllAntigravitySessions(): Promise<void> {
  return closeAllAcpSessions('antigravity')
}

export function runAntigravityTurn(input: RuntimeAgentTurnStartInput, options: AntigravityTurnOptions): Promise<void> {
  return runAcpTurn(input, {
    provider: 'antigravity',
    label: 'Antigravity',
    sessionTable: 'antigravity_sessions',
    authRequiredMessage: 'Sign in to Antigravity in Settings → Agents and try again.',
    prefixErrorWithLabel: false,
    allowLegacyModelVariants: true,
    allowUnadvertisedLoadSession: true,
    recoverStaleSession: false,
    supportsSteering: antigravitySupportsSteering,
    supportsHttpMcp: antigravitySupportsHttpMcp,
    createBackgroundWork: () => new AntigravityBackgroundWork(),
    allowBackgroundTurns: true,
    spawnAcp: options.spawnAcp,
    onAuthRequired: options.onAuthRequired,
    startAgentTurn: options.startAgentTurn,
  })
}
