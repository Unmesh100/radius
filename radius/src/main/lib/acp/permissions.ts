import { randomUUID } from 'node:crypto'
import type { RequestPermissionRequest, RequestPermissionResponse } from '@agentclientprotocol/sdk'
import type { AgentPermissionDecisionId } from '@inspector/chat-core'
import type { RuntimeAgentTurnStartInput } from '@main/lib/agent-runtime/extensions/types.ts'
import { buildQuestionPermissionRequest } from '@main/lib/agent-runtime/user-questions.ts'
import type { BrowserShellPermissionReplyPayload } from '@shared/chat/contracts'
import type { AcpTranscript } from './transcript.ts'
import { acpEditStaysInWorkspace } from './workspace-edits.ts'

export type PermissionReply = (reply?: BrowserShellPermissionReplyPayload) => void

function decisionId(kind: RequestPermissionRequest['options'][number]['kind']): AgentPermissionDecisionId {
  if (kind === 'reject_once' || kind === 'reject_always') return 'deny'
  return kind
}

export async function requestAcpPermission(
  params: RequestPermissionRequest,
  input: RuntimeAgentTurnStartInput,
  transcript: AcpTranscript,
  permissions: Map<string, PermissionReply>,
  isActive: () => boolean,
  options: { provider: string },
): Promise<RequestPermissionResponse> {
  const mode = input.request.context.runtime.permissionMode
  const isQuestion = params.toolCall.toolCallId.startsWith('interaction_')
  const tracked = transcript.trackedToolCall(params.toolCall.toolCallId)
  const kind = params.toolCall.kind ?? tracked?.kind
  const isRead = kind === 'read' || kind === 'search' || kind === 'think'
  const allow = !isQuestion && (
    mode === 'bypass'
    || ((mode === undefined || mode === 'default' || mode === 'auto-accept-edits') && isRead)
    || (mode === 'auto-accept-edits' && await acpEditStaysInWorkspace(input.cwd, params.toolCall, tracked))
  )
  if (!isActive()) return { outcome: { outcome: 'cancelled' } }
  // Native Auto has already considered the request when it asks the host.
  // Never fall back to `allow_always`: scoped approvals (workspace edits, reads,
  // or a temporary bypass mode) must not persist unscoped standing grants inside
  // the ACP agent.
  if (allow) {
    const option = params.options.find(candidate => candidate.kind === 'allow_once')
    if (option) return { outcome: { outcome: 'selected', optionId: option.optionId } }
  }
  const permissionId = randomUUID()
  if (isQuestion) {
    const title = params.toolCall.title?.trim() || 'Choose an option.'
    const question = {
      question: title, header: 'Question', multiSelect: false,
      options: params.options.map(option => ({ label: option.name.trim() || option.optionId })),
    }
    if (!question.options.length) return { outcome: { outcome: 'cancelled' } }
    return new Promise(resolve => {
      permissions.set(permissionId, (reply) => {
        permissions.delete(permissionId)
        const answer = reply?.answers?.[title]
        const exact = params.options.find(candidate => candidate.optionId === answer)
        const matching = params.options.filter(candidate => candidate.name.trim() === answer)
        const option = reply?.decision === 'allow_once' && (exact ?? (matching.length === 1 ? matching[0] : undefined))
        const decision = option ? 'allow_once' : undefined
        transcript.resolvePermission(params.toolCall, permissionId, decision)
        resolve({ outcome: option
          ? { outcome: 'selected', optionId: option.optionId }
          : { outcome: 'cancelled' } })
      })
      transcript.requestPermission(params.toolCall, permissionId, [], buildQuestionPermissionRequest({
        provider: options.provider, requestId: input.requestId, permissionId, questions: [question],
      }))
    })
  }
  // Use the one-time rejection if the agent offers both rejection scopes.
  const optionsMap = new Map<AgentPermissionDecisionId, RequestPermissionRequest['options'][number]>()
  for (const option of params.options) {
    const id = decisionId(option.kind)
    if (!optionsMap.has(id) || option.kind === 'reject_once') optionsMap.set(id, option)
  }
  return new Promise((resolve) => {
    permissions.set(permissionId, (reply) => {
      permissions.delete(permissionId)
      const decision = reply?.decision
      const option = decision && optionsMap.get(decision)
      transcript.resolvePermission(params.toolCall, permissionId, option ? decision : undefined)
      resolve({ outcome: option
        ? { outcome: 'selected', optionId: option.optionId }
        : { outcome: 'cancelled' } })
    })
    transcript.requestPermission(params.toolCall, permissionId, [...optionsMap].map(([id, option]) => ({
      id, label: option.name,
    })))
  })
}
