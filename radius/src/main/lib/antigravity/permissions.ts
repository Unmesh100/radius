import type { RequestPermissionRequest, RequestPermissionResponse } from '@agentclientprotocol/sdk'
import { requestAcpPermission, type PermissionReply } from '@main/lib/acp/permissions.ts'
import type { RuntimeAgentTurnStartInput } from '@main/lib/agent-runtime/extensions/types.ts'
import type { AntigravityTranscript } from './transcript.ts'

export type { PermissionReply }

export function requestAntigravityPermission(
  params: RequestPermissionRequest,
  input: RuntimeAgentTurnStartInput,
  transcript: AntigravityTranscript,
  permissions: Map<string, PermissionReply>,
  isActive: () => boolean,
): Promise<RequestPermissionResponse> {
  return requestAcpPermission(params, input, transcript, permissions, isActive, {
    provider: 'antigravity',
  })
}
