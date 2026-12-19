import type { ClientSideConnection, LoadSessionResponse } from '@agentclientprotocol/sdk'
import {
  acpSelectConfig,
  acpSupportsAuto,
  applyAcpApprovalMode,
  applyAcpModel,
} from '@main/lib/acp/session-config.ts'
import type { BrowserShellPermissionMode } from '@shared/chat/contracts.ts'

export {
  acpSelectConfig as antigravitySelectConfig,
  acpSupportsAuto as antigravitySupportsAuto,
}

export function applyAntigravityApprovalMode(
  acp: Pick<ClientSideConnection, 'setSessionConfigOption' | 'setSessionMode'>,
  sessionId: string,
  session: LoadSessionResponse,
  policy: BrowserShellPermissionMode | undefined,
): Promise<LoadSessionResponse> {
  return applyAcpApprovalMode(acp, sessionId, session, policy)
}

export function applyAntigravityModel(
  acp: Pick<ClientSideConnection, 'setSessionConfigOption' | 'unstable_setSessionModel'>,
  sessionId: string,
  session: LoadSessionResponse,
  model: string | undefined,
  intelligence: string | undefined,
): Promise<LoadSessionResponse> {
  return applyAcpModel(acp, sessionId, session, model, intelligence, {
    provider: 'antigravity',
    label: 'Antigravity',
    allowLegacyVariants: true,
  })
}
