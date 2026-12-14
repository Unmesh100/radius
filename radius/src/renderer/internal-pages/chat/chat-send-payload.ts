import {
  type BrowserTabAttachmentDescriptor, type MentionContextDescriptor,
} from '@inspector/contracts'
import type { BrowserShellRuntimeSelection } from '@shared/chat/contracts'
import {
  descriptorToTabAttachment, partitionMentionContexts,
} from '@renderer/features/chat/input/browser-shell-mention-context'

export function runtimeCommandSnapshot(runtime: BrowserShellRuntimeSelection): BrowserShellRuntimeSelection {
  return {
    provider: runtime.provider,
    model: runtime.model,
    ...(runtime.credentialSource ? { credentialSource: runtime.credentialSource } : {}),
    intelligenceLevel: runtime.intelligenceLevel,
    speed: runtime.speed,
    agentExecutionMode: runtime.agentExecutionMode,
    ...(runtime.chatMode ? { chatMode: runtime.chatMode } : {}),
    ...(runtime.permissionMode ? { permissionMode: runtime.permissionMode } : {}),
    ...(typeof runtime.revision === 'number' ? { revision: runtime.revision } : {}),
  }
}

export function createClientMessageId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

export function buildTabAttachments(mentionContexts: readonly MentionContextDescriptor[]): BrowserTabAttachmentDescriptor[] {
  const { tabMentions } = partitionMentionContexts(mentionContexts)
  return tabMentions
    .map((mention) => descriptorToTabAttachment(mention, { expandGroup: () => [] }))
    .filter((attachment): attachment is BrowserTabAttachmentDescriptor => attachment !== null)
}
