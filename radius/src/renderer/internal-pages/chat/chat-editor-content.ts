import type { buildSkillMentionContent } from '@renderer/features/chat/input/browser-shell-skill-command'
import type { BrowserShellChatEditorHandle } from '@renderer/features/chat/host/types'
import { exitBrowserShellComposerSuggestions } from '@renderer/features/chat/input/browser-shell-editor-suggestions'
import type { browserTabMentionPluginKey } from '@renderer/features/chat/input/browser-shell-tab-mention-suggestion'

export type BrowserShellTabMentionEditorHandle = BrowserShellChatEditorHandle & {
  state?: Parameters<typeof browserTabMentionPluginKey.getState>[0]
}

type SetupPromptParagraph = {
  type: 'paragraph'
  content: [ReturnType<typeof buildSkillMentionContent>, { type: 'text'; text: string }]
}

export type BrowserShellRichEditorHandle = BrowserShellChatEditorHandle & {
  commands?: {
    setContent?: (content: string, options?: { emitUpdate?: boolean }) => boolean
    focus?: (position?: 'start' | 'end' | number) => boolean
    setTextSelection?: (position: number | { from: number; to: number }) => boolean
    insertContentAt?: (position: number | { from: number; to: number }, content: SetupPromptParagraph) => boolean
    blur?: () => boolean
  }
  isEmpty?: boolean
  view?: {
    dom?: HTMLElement
    focus?: () => void
  }
  state?: { doc: { content: { size: number } } }
}

export function clearEditorContent(editor: BrowserShellChatEditorHandle | null): void {
  const richEditor = editor as BrowserShellRichEditorHandle | null
  exitBrowserShellComposerSuggestions(richEditor)
  richEditor?.commands?.setContent?.('', { emitUpdate: false })
}

function escapeEditorHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

export function editorHtmlFromText(value: string): string {
  const blocks = value
    .trim()
    .split(/\n{2,}/)
    .flatMap((block) => {
      const trimmed = block.trim()
      return trimmed ? [trimmed] : []
    })
  return blocks
    .map((block) => `<p>${block.split(/\n/).map(escapeEditorHtml).join('<br>')}</p>`)
    .join('')
}

export function editorHtmlFromContent(html: string | undefined, text: string): string {
  const trimmedHtml = html?.trim()
  if (trimmedHtml && trimmedHtml !== '<p></p>') return trimmedHtml
  return editorHtmlFromText(text)
}

export function joinEditorHtmlFragments(...fragments: string[]): string {
  return fragments.map((fragment) => fragment.trim()).filter(Boolean).join('')
}
