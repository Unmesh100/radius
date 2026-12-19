import type {
  BrowserShellChatMode,
  BrowserShellChatTurnStartRequest,
  BrowserShellRuntimeProvider,
} from '@shared/chat/contracts'
import { isCodexBridgeRuntimeModel } from '@shared/codex/codex-bridge-runtime'
import { isClaudeCodeRuntimeModel } from '@shared/claude-code/claude-code-runtime'
import { ACP_RUNTIME_PROVIDERS, acpProviderForRuntimeModel } from '@shared/agent-runtime/acp-model-id'

export interface PlanContinuationRuntime {
  provider: BrowserShellRuntimeProvider
  chatMode: BrowserShellChatMode
}

export interface PendingPlanContinuationRuntime extends PlanContinuationRuntime {
  expectedUserText: string
}

export interface ConsumedPlanContinuationRuntime {
  request: BrowserShellChatTurnStartRequest
  continuation?: PendingPlanContinuationRuntime
}

/** Prefer the catalog-minted model identity over independently persisted provider state. */
export function harnessProviderForRuntimeModel(
  model?: string | null,
): BrowserShellRuntimeProvider | undefined {
  if (isClaudeCodeRuntimeModel(model)) return 'claude-code'
  if (isCodexBridgeRuntimeModel(model)) return 'codex-bridge'
  return acpProviderForRuntimeModel(model, ACP_RUNTIME_PROVIDERS)
}

/**
 * Apply a harness-authored plan continuation to the next turn without trusting
 * the renderer to win a runtime-selection race before its generated send.
 */
export function requestWithPlanContinuationRuntime(
  request: BrowserShellChatTurnStartRequest,
  continuation: PlanContinuationRuntime,
): BrowserShellChatTurnStartRequest {
  const model = request.context.runtime.model?.trim() || request.request.model?.trim()
  const requestProvider = harnessProviderForRuntimeModel(model) ?? request.context.runtime.provider
  if (requestProvider !== continuation.provider) return request
  if (request.context.runtime.chatMode === continuation.chatMode) return request
  return {
    ...request,
    context: {
      ...request.context,
      runtime: {
        ...request.context.runtime,
        chatMode: continuation.chatMode,
      },
    },
  }
}

function latestUserText(request: BrowserShellChatTurnStartRequest): string {
  const messages = request.request.messages ?? []
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message?.role !== 'user') continue
    const text = (message.parts ?? [])
      .map((part) => {
        if (!part || typeof part !== 'object') return ''
        const typed = part as { type?: unknown; text?: unknown }
        return typed.type === 'text' && typeof typed.text === 'string' ? typed.text : ''
      })
      .join('\n')
      .trim()
    if (text) return text
  }
  return ''
}

/** Conversation-scoped, one-shot handoff from a resolved plan to its next turn. */
export class PlanContinuationRuntimeGate {
  private readonly pendingByConversation = new Map<string, PendingPlanContinuationRuntime>()

  record(conversationId: string, continuation: PendingPlanContinuationRuntime): void {
    this.pendingByConversation.set(conversationId, continuation)
  }

  consume(request: BrowserShellChatTurnStartRequest): ConsumedPlanContinuationRuntime {
    const continuation = this.pendingByConversation.get(request.conversationId)
    if (!continuation) return { request }
    // Only the exact harness-authored follow-up can claim this transition. An
    // intervening user send must not steal the one-shot Agent-mode override.
    if (latestUserText(request) !== continuation.expectedUserText.trim()) return { request }
    this.pendingByConversation.delete(request.conversationId)
    return {
      request: requestWithPlanContinuationRuntime(request, continuation),
      continuation,
    }
  }
}
