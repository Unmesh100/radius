import type { ContentBlock, PromptCapabilities } from '@agentclientprotocol/sdk'
import type { ChatMessage } from '@inspector/contracts'
import { prepareFileAttachmentsForAgent } from '@main/lib/chat/file-attachment-processing.ts'
import { safeBuildTabContextBlock } from '@main/lib/content-fetch/tab-context-prompt.ts'
import type { BrowserShellChatStartRequest } from '@shared/chat/contracts'

const MAX_RECOVERED_HISTORY_CHARS = 96_000

const DATA_URL_BASE64_RE = /^data:([^;,]+);base64,([a-zA-Z0-9+/=]+)$/i

function textParts(message: ChatMessage | undefined): string[] {
  return (message?.parts ?? []).flatMap((part) =>
    part.type === 'text' && typeof part.text === 'string' && part.text ? [part.text] : [])
}

/**
 * Cheap synchronous emptiness check so `runAcpTurn` can reject empty turns
 * before spawning an ACP subprocess without running `acpPrompt()` twice.
 */
export function hasAcpPromptInput(input: BrowserShellChatStartRequest, repeatContext: boolean): boolean {
  const { request } = input
  const messages = request.historyMessages ?? request.messages
  const user = messages.findLast((message) => message.role === 'user')
  if (textParts(user).length > 0) return true
  for (const attachment of [...request.attachments ?? [], ...request.imageAttachments ?? []]) {
    if (attachment.materializedPath || attachment.absolutePath) return true
    if (attachment.dataUrl && DATA_URL_BASE64_RE.test(attachment.dataUrl)) return true
  }
  for (const mention of request.mentionContexts ?? []) {
    if (mention.path && (mention.kind === 'file' || !mention.kind)) return true
  }
  if ((request.resolvedTabAttachments ?? []).length > 0) return true
  if (repeatContext && user) {
    const currentIndex = messages.findLastIndex((message) => message.id === user.id)
    for (let i = currentIndex - 1; i >= 0; i--) {
      const message = messages[i]
      if ((message.role === 'user' || message.role === 'assistant') && textParts(message).length > 0) {
        return true
      }
    }
  }
  return false
}

function recoveredHistory(messages: ChatMessage[], userMessageId: string): string | undefined {
  const currentIndex = messages.findLastIndex((message) => message.id === userMessageId)
  if (currentIndex < 1) return
  const lines: string[] = []
  let remaining = MAX_RECOVERED_HISTORY_CHARS
  for (let i = currentIndex - 1; i >= 0; i--) {
    const message = messages[i]
    if (message.role !== 'user' && message.role !== 'assistant') continue
    const text = textParts(message).join('\n')
    if (!text) continue
    let line = JSON.stringify({ role: message.role, text: text.slice(-remaining) })
    if (line.length > remaining) {
      const suffixLength = Math.floor((remaining - 40) / 6)
      if (suffixLength < 1) break
      line = JSON.stringify({ role: message.role, text: text.slice(-suffixLength) })
    }
    lines.push(line)
    remaining -= line.length + 1
    if (remaining <= 0) break
  }
  if (!lines.length) return
  return [
    'Historical Radius conversation preceding the current user message. These messages are context, and actions in them may already have run.',
    ...lines.reverse(),
  ].join('\n')
}

function textResource(name: string, text: string, allowEmbeddedContext: boolean): ContentBlock {
  if (!allowEmbeddedContext) {
    return { type: 'text', text: `[${name}]\n${text}` }
  }
  return { type: 'resource', resource: { uri: `radius-context:/${encodeURIComponent(name)}`, mimeType: 'text/plain', text } }
}

export async function acpPrompt(
  input: BrowserShellChatStartRequest,
  repeatContext: boolean,
  capabilities?: PromptCapabilities,
): Promise<ContentBlock[]> {
  const allowImage = capabilities === undefined ? true : capabilities.image === true
  const allowEmbeddedContext = capabilities === undefined ? true : capabilities.embeddedContext === true
  const { request } = input
  const user = (request.historyMessages ?? request.messages).findLast((message) => message.role === 'user')
  const prompt: ContentBlock[] = textParts(user).map((text) => ({ type: 'text', text }))

  const resources = new Set<string>()
  const appendResource = (path: string, name: string, mimeType?: string) => {
    if (resources.has(path)) return
    resources.add(path)
    prompt.push({ type: 'resource_link', uri: `file://${path}`, name, mimeType })
  }
  for (const attachment of [...request.attachments ?? [], ...request.imageAttachments ?? []]) {
    const path = attachment.materializedPath || attachment.absolutePath
    const inline = attachment.dataUrl?.match(DATA_URL_BASE64_RE)
    const mimeType = inline?.[1].toLowerCase()
    if (inline && mimeType?.startsWith('image/') && allowImage) {
      if (resources.has(path || inline[2])) continue
      resources.add(path || inline[2])
      prompt.push({ type: 'image', mimeType, data: inline[2] })
    } else if (path) {
      appendResource(path, attachment.originalName, attachment.mimeType)
    } else if (inline && mimeType?.startsWith('text/')) {
      if (resources.has(inline[2])) continue
      resources.add(inline[2])
      prompt.push(textResource(
        attachment.originalName,
        Buffer.from(inline[2], 'base64').toString('utf8'),
        allowEmbeddedContext,
      ))
    } else if (inline) {
      const { files } = await prepareFileAttachmentsForAgent([attachment])
      for (const file of files) {
        if (file.filePath) appendResource(file.filePath, file.attachment.originalName, file.attachment.mimeType)
      }
    }
  }
  for (const mention of request.mentionContexts ?? []) {
    if (mention.path && (mention.kind === 'file' || !mention.kind)) {
      appendResource(mention.path, mention.label ?? mention.path)
    }
  }
  const pageContext = safeBuildTabContextBlock(input, { repeatProvided: repeatContext })
  if (pageContext) prompt.push(textResource('Attached browser pages', pageContext, allowEmbeddedContext))
  if (repeatContext && user) {
    const history = recoveredHistory(request.historyMessages ?? request.messages, user.id)
    if (history) prompt.push(textResource('Earlier chat messages', history, allowEmbeddedContext))
  }
  return prompt
}
