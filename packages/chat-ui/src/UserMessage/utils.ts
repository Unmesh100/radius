import type { ChatAttachment } from '@inspector/contracts'

import type { ExistingAttachmentEntry } from './UserMessage.types'

export const mapExistingAttachments = (
  source?: ChatAttachment[],
): ExistingAttachmentEntry[] =>
  (source ?? []).map((attachment, index) => ({
    ...attachment,
    id:
      attachment.id ??
      `${attachment.absolutePath ?? attachment.originalName}-${index}`,
  }))

// A single unformatted paragraph can be rendered as a text node. Leave
// markup, entities, links and whitespace normalization to the rich editor.
export function plainSentText(text: string, html: boolean): string | null {
  if (html && !(text.startsWith('<p>') && text.endsWith('</p>'))) return null
  const value = html ? text.slice(3, -4) : text
  return !value || value.trim() !== value || /[<>&\r\n\t\f\u0000]|  |https?:|www\./i.test(value) ? null : value
}
