import type {
  BrowserTabAttachmentDescriptor,
  ChatAttachment,
  MentionContextDescriptor,
} from '@inspector/contracts'
import {
  type ChatPageReadyCapabilities,
  type ChatPageCommand,
  type ChatPageReviewDiffFile,
} from '@shared/internal-pages/contracts/chat'
import {
  resolveChatLinkNavigationTarget,
  type ChatLinkNavigationTarget,
} from '@shared/chat/link-navigation'
import type {
  BrowserShellChatQuoteAttachment,
  BrowserShellPermissionReplyPayload,
  BrowserShellRuntimeSelection,
} from '@shared/chat/contracts'
import { isBrowserShellPermissionMode } from '@shared/chat/agent-permission-settings'
import {
  isPiCodexIntelligenceLevel,
} from '@shared/pi/codex-runtime-settings'
import { normalizeRuntimeSelection } from '@shared/internal-pages/newtab-presentation-seed'

type InternalPageMessagePayload = Record<string, unknown>

export function summarizeChatPageCommand(command: ChatPageCommand | null): Record<string, unknown> {
  if (!command) return { parsed: false }
  if (command.type === 'send' || command.type === 'steer') {
    return {
      parsed: true,
      type: command.type,
      chatId: command.chatId,
      clientMessageId: command.clientMessageId ?? null,
      textLength: command.text.length,
      hasHtmlContent: Boolean(command.htmlContent),
      mentionContextCount: command.mentionContexts?.length ?? 0,
      imageAttachmentCount: command.imageAttachments?.length ?? 0,
      quoteAttachmentCount: command.quoteAttachments?.length ?? 0,
      tabAttachmentCount: command.tabAttachments?.length ?? 0,
      isResubmit: command.type === 'send' && Boolean(command.resubmit),
      resubmitMessageIndex: command.type === 'send' ? command.resubmit?.messageIndex ?? null : null,
      runtimeProvider: command.runtime?.provider ?? null,
      runtimeModel: command.runtime?.model ?? null,
      runtimeRevision: command.runtime?.revision ?? null,
    }
  }
  if (command.type === 'open-review-diff') {
    return {
      parsed: true,
      type: command.type,
      chatId: command.chatId,
      projectPath: command.projectPath,
      projectLabel: command.projectLabel ?? null,
      turnId: command.turnId ?? null,
      turnIndex: command.turnIndex ?? null,
      initialFilePath: command.initialFilePath ?? null,
      fileCount: command.files.length,
      filePaths: command.files.map((file) => file.path).slice(0, 25),
    }
  }
  if (command.type === 'open-link') {
    return {
      parsed: true,
      type: command.type,
      targetKind: command.target.kind,
      url: command.target.url,
    }
  }
  if (command.type === 'set-default-chat-model') {
    return {
      parsed: true,
      type: command.type,
      model: command.model,
    }
  }
  if (command.type === 'set-default-chat-effort') {
    return {
      parsed: true,
      type: command.type,
      effort: command.effort,
    }
  }
  if (command.type === 'set-default-chat-permissions') {
    return {
      parsed: true,
      type: command.type,
      permissionMode: command.permissionMode,
    }
  }
  if ('chatId' in command) {
    return {
      parsed: true,
      type: command.type,
      chatId: command.chatId,
    }
  }
  return {
    parsed: true,
    type: command.type,
  }
}

function toMessagePayload(payload: unknown): InternalPageMessagePayload {
  return payload !== null && typeof payload === 'object' ? payload as InternalPageMessagePayload : {}
}

function toChatAttachments(value: unknown): ChatAttachment[] | undefined {
  if (!Array.isArray(value)) return undefined
  const attachments = value.filter((item): item is ChatAttachment => (
    item !== null &&
    typeof item === 'object' &&
    typeof (item as Partial<ChatAttachment>).originalName === 'string'
  ))
  return attachments.length > 0 ? attachments : undefined
}

function toQuoteAttachments(value: unknown): BrowserShellChatQuoteAttachment[] | undefined {
  if (!Array.isArray(value)) return undefined
  const attachments = value.flatMap((item) => {
    const record = toMessagePayload(item)
    const id = typeof record.id === 'string' ? record.id.trim() : ''
    const text = typeof record.text === 'string' ? record.text.trim().slice(0, 20_000) : ''
    return id && text ? [{ id, text }] : []
  }).slice(0, 10)
  return attachments.length > 0 ? attachments : undefined
}

function toReviewDiffFiles(value: unknown): ChatPageReviewDiffFile[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    const record = toMessagePayload(item)
    const path = typeof record.path === 'string' ? record.path.trim() : ''
    if (!path) return []
    const projectPath = typeof record.projectPath === 'string' ? record.projectPath.trim() : ''
    const additions = Number(record.additions)
    const deletions = Number(record.deletions)
    const firstChangedLine = Number(record.firstChangedLine)
    return [{
      path,
      ...(projectPath ? { projectPath } : {}),
      additions: Number.isFinite(additions) ? additions : 0,
      deletions: Number.isFinite(deletions) ? deletions : 0,
      ...(typeof record.displayDiffContent === 'string' ? { displayDiffContent: record.displayDiffContent } : {}),
      ...(typeof record.diffContent === 'string' ? { diffContent: record.diffContent } : {}),
      ...(Number.isFinite(firstChangedLine) ? { firstChangedLine } : {}),
    }]
  })
}

function toTabAttachments(value: unknown): BrowserTabAttachmentDescriptor[] | undefined {
  if (!Array.isArray(value)) return undefined
  const attachments = value.filter((item): item is BrowserTabAttachmentDescriptor => (
    item !== null &&
    typeof item === 'object' &&
    Array.isArray((item as Partial<BrowserTabAttachmentDescriptor>).tabIds)
  ))
  return attachments.length > 0 ? attachments : undefined
}

function toRuntimeSelectionPatch(value: unknown): Partial<BrowserShellRuntimeSelection> | undefined {
  const record = toMessagePayload(value)
  const patch: Partial<BrowserShellRuntimeSelection> = {}
  if (typeof record.provider === 'string' && record.provider.trim()) {
    patch.provider = record.provider.trim() as BrowserShellRuntimeSelection['provider']
  }
  if (typeof record.model === 'string' && record.model.trim()) {
    patch.model = record.model.trim()
  }
  if (typeof record.credentialSource === 'string' && record.credentialSource.trim()) {
    patch.credentialSource = record.credentialSource.trim()
  }
  if (typeof record.intelligenceLevel === 'string') {
    patch.intelligenceLevel = record.intelligenceLevel as BrowserShellRuntimeSelection['intelligenceLevel']
  }
  if (typeof record.speed === 'string') {
    patch.speed = record.speed as BrowserShellRuntimeSelection['speed']
  }
  if (record.agentExecutionMode === 'project' || record.agentExecutionMode === 'no-project-browsing') {
    patch.agentExecutionMode = record.agentExecutionMode
  }
  if (record.chatMode === 'agent' || record.chatMode === 'plan') {
    patch.chatMode = record.chatMode
  }
  if (typeof record.permissionMode === 'string') {
    patch.permissionMode = record.permissionMode as BrowserShellRuntimeSelection['permissionMode']
  }
  if (typeof record.revision === 'number' && Number.isFinite(record.revision)) {
    patch.revision = record.revision
  }
  return Object.keys(patch).length > 0 ? patch : undefined
}

export function toChatPageCommand(payload: unknown): ChatPageCommand | null {
  const message = toMessagePayload(payload)
  const type = typeof message.type === 'string' ? message.type : ''
  if (type === 'ready') {
    const rawCapabilities = message.capabilities && typeof message.capabilities === 'object'
      ? message.capabilities as Record<string, unknown>
      : null
    const surfaceOwnedTurnHydration = rawCapabilities?.surfaceOwnedTurnHydration
    const capabilities: ChatPageReadyCapabilities | undefined =
      typeof surfaceOwnedTurnHydration === 'number' && Number.isFinite(surfaceOwnedTurnHydration)
        ? {
            surfaceOwnedTurnHydration: Math.max(0, Math.floor(surfaceOwnedTurnHydration)),
            messageReferences: rawCapabilities?.messageReferences === true,
          }
        : undefined
    return {
      type,
      chatId: typeof message.chatId === 'string' ? message.chatId : null,
      ...(capabilities ? { capabilities } : {}),
      ...(message.requireMessages === true ? { requireMessages: true } : {}),
    }
  }
  if (type === 'preview-tab') {
    const tabId = typeof message.tabId === 'number' && Number.isFinite(message.tabId)
      ? message.tabId
      : null
    return {
      type,
      tabId,
    }
  }
  if (
    type === 'focus-chat-action' &&
    typeof message.browserTabId === 'number' &&
    Number.isSafeInteger(message.browserTabId) &&
    (message.actionKind === 'question' || message.actionKind === 'plan') &&
    typeof message.actionId === 'string' &&
    message.actionId.trim()
  ) {
    return {
      type,
      browserTabId: message.browserTabId,
      actionKind: message.actionKind,
      actionId: message.actionId.trim(),
    }
  }
  if ((type === 'send' || type === 'steer' || type === 'queue') && typeof message.chatId === 'string') {
    const text = typeof message.text === 'string' ? message.text : ''
    if (!text.trim()) return null
    const runtime = toRuntimeSelectionPatch(message.runtime)
    const imageAttachments = toChatAttachments(message.imageAttachments)
    const quoteAttachments = toQuoteAttachments(message.quoteAttachments)
    const tabAttachments = toTabAttachments(message.tabAttachments)
    const content = {
      chatId: message.chatId,
      text,
      ...(typeof message.clientMessageId === 'string' ? { clientMessageId: message.clientMessageId } : {}),
      ...(runtime ? { runtime } : {}),
      ...(typeof message.htmlContent === 'string' ? { htmlContent: message.htmlContent } : {}),
      ...(Array.isArray(message.mentionContexts)
        ? { mentionContexts: message.mentionContexts as MentionContextDescriptor[] }
        : {}),
      ...(imageAttachments ? { imageAttachments } : {}),
      ...(quoteAttachments ? { quoteAttachments } : {}),
      ...(tabAttachments ? { tabAttachments } : {}),
    }
    if (type === 'queue') {
      return { type, ...content, ...(typeof message.inputText === 'string' ? { inputText: message.inputText } : {}) }
    }
    const preserveDraft = message.preserveDraft === true ? { preserveDraft: true } : {}
    if (type === 'steer') {
      return {
        type, ...content, ...preserveDraft,
        ...(typeof message.expectedTurnId === 'string' ? { expectedTurnId: message.expectedTurnId } : {}),
      }
    }
    const { messageIndex } = toMessagePayload(message.resubmit)
    return {
      type, ...content, ...preserveDraft,
      ...(message.codexContextRecovery === 'image-limit' ? { codexContextRecovery: 'image-limit' as const } : {}),
      ...(typeof messageIndex === 'number'
        ? { resubmit: { messageIndex: Math.max(0, Math.floor(messageIndex)) } }
        : {}),
    }
  }
  if (
    (type === 'queue-steer' || type === 'queue-remove')
    && typeof message.chatId === 'string'
    && typeof message.queuedMessageId === 'string'
  ) {
    return { type, chatId: message.chatId, queuedMessageId: message.queuedMessageId }
  }
  if (type === 'queue-clear' && typeof message.chatId === 'string') {
    return { type, chatId: message.chatId }
  }
  if (
    (
      type === 'cancel' ||
      type === 'continue' ||
      type === 'set-draft' ||
      type === 'select-runtime' ||
      type === 'update-runtime' ||
      type === 'generate-title'
    ) &&
    typeof message.chatId === 'string'
  ) {
    if (type === 'set-draft') {
      return { type, chatId: message.chatId, value: typeof message.value === 'string' ? message.value : '' }
    }
    if (type === 'select-runtime' || type === 'update-runtime') {
      const runtime = toMessagePayload(message.runtime)
      return type === 'select-runtime' && message.userPick === true
        ? { type, chatId: message.chatId, runtime, userPick: true }
        : { type, chatId: message.chatId, runtime }
    }
    if (type === 'generate-title') {
      const userMessage = typeof message.userMessage === 'string' ? message.userMessage.trim() : ''
      if (!userMessage) return null
      return { type, chatId: message.chatId, userMessage }
    }
    return { type, chatId: message.chatId }
  }
  if (type === 'select-start-runtime') {
    const runtime = normalizeRuntimeSelection(message.runtime)
    const revision = toMessagePayload(message.runtime).revision
    return runtime ? { type, runtime: { ...runtime, ...(typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? { revision } : {}) }, ...(message.userPick === true ? { userPick: true } : {}) } : null
  }
  if (type === 'set-default-chat-model') {
    const model = typeof message.model === 'string' ? message.model.trim() : ''
    if (!model) return null
    return { type, model }
  }
  if (type === 'set-default-chat-effort') {
    if (typeof message.effort !== 'string' || !isPiCodexIntelligenceLevel(message.effort)) return null
    return { type, effort: message.effort }
  }
  if (type === 'set-default-chat-permissions') {
    if (!isBrowserShellPermissionMode(message.permissionMode)) return null
    return { type, permissionMode: message.permissionMode }
  }
  if (type === 'open-link') {
    const target = toMessagePayload(message.target)
    const kind = target.kind
    const url = typeof target.url === 'string' ? target.url.trim() : ''
    if ((kind !== 'web' && kind !== 'internal-split') || !url) return null
    const normalizedTarget = resolveChatLinkNavigationTarget(url)
    if (!normalizedTarget || normalizedTarget.kind !== kind) return null
    return {
      type,
      target: normalizedTarget satisfies ChatLinkNavigationTarget,
    }
  }
  if (type === 'open-review-diff' && typeof message.chatId === 'string') {
    return {
      type,
      chatId: message.chatId,
      projectPath: typeof message.projectPath === 'string' ? message.projectPath : null,
      projectLabel: typeof message.projectLabel === 'string' ? message.projectLabel : null,
      turnId: typeof message.turnId === 'string' ? message.turnId : null,
      turnIndex: typeof message.turnIndex === 'number' && Number.isSafeInteger(message.turnIndex) && message.turnIndex >= 0
        ? message.turnIndex
        : null,
      initialFilePath: typeof message.initialFilePath === 'string' ? message.initialFilePath : null,
      files: toReviewDiffFiles(message.files),
    }
  }
  if (type === 'open-settings') {
    return {
      type,
      ...(typeof message.section === 'string' ? { section: message.section } : {}),
    }
  }
  if (type === 'permission-reply') {
    const payload = toMessagePayload(message.payload)
    if (
      typeof payload.requestId === 'string' &&
      typeof payload.permissionId === 'string' &&
      typeof payload.decision === 'string'
    ) {
      const answers = toQuestionAnswers(payload.answers)
      return {
        type,
        payload: {
          requestId: payload.requestId,
          permissionId: payload.permissionId,
          decision: payload.decision as BrowserShellPermissionReplyPayload['decision'],
          ...(typeof payload.guidance === 'string' ? { guidance: payload.guidance } : {}),
          ...(answers ? { answers } : {}),
        },
      }
    }
  }
  return null
}

/** Question-card answers: a plain string→string record, else dropped. */
function toQuestionAnswers(value: unknown): Record<string, string> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const answers: Record<string, string> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== 'string') return null
    answers[key] = entry
  }
  return Object.keys(answers).length > 0 ? answers : null
}
