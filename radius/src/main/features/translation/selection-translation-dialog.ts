import type { MessageBoxOptions } from 'electron'
import type {
  TranslationShowOfferRequest,
} from '../../../shared/translation/contracts'

// Native message boxes are not scrollable document viewers. Bound both text
// volume and explicit lines; label any omitted content rather than presenting
// the prefix as a complete translation.
const MAX_RESULT_DISPLAY_CHARACTERS = 2000
const MAX_RESULT_DISPLAY_LINES = 20
const MAX_TARGET_LANGUAGE_LENGTH = 35
const languageNames = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' })

function languageLabel(code: string): string {
  try { return languageNames.of(code) || 'the selected language' }
  catch { return 'the selected language' }
}

function translationPreview(text: string): { text: string; omitted: boolean } {
  let end = Math.min(text.length, MAX_RESULT_DISPLAY_CHARACTERS)
  let lines = 1
  for (const match of text.slice(0, end).matchAll(/\r\n|[\r\n\u0085\u2028\u2029]/g)) {
    if (++lines > MAX_RESULT_DISPLAY_LINES) {
      end = match.index
      break
    }
  }
  // Do not cut an astral character's UTF-16 surrogate pair in half.
  if (end < text.length && /[\uD800-\uDBFF]/.test(text.charAt(end - 1)) &&
      /[\uDC00-\uDFFF]/.test(text.charAt(end))) end--
  return { text: text.slice(0, end), omitted: end < text.length }
}

export function selectionTranslationOfferOptions(request: TranslationShowOfferRequest): MessageBoxOptions {
  return {
    type: 'question',
    title: 'Translate selected text?',
    message: 'Translate selected text?',
    detail: `Translate only the selected text to ${languageLabel(request.suggestedTarget)} using your browser's translation service?`,
    buttons: ['Not Now', 'Translate'],
    cancelId: 0,
    defaultId: 1,
    noLink: true,
  }
}

export function selectionTranslationResultOptions(payload: unknown): MessageBoxOptions | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null
  const result = payload as Record<string, unknown>
  if (typeof result.success !== 'boolean' || typeof result.translatedText !== 'string' ||
      typeof result.targetLanguage !== 'string' ||
      (result.error !== undefined && typeof result.error !== 'string')) return null
  const targetLanguage = result.targetLanguage
  if (targetLanguage.length > MAX_TARGET_LANGUAGE_LENGTH ||
      (targetLanguage !== '' && !/^[a-zA-Z]{2,8}(?:-[a-zA-Z0-9]{1,8})*$/.test(targetLanguage)) ||
      (result.success && !targetLanguage)) return null

  const preview = translationPreview(result.translatedText)
  const success = result.success && (preview.text.trim().length > 0 || preview.omitted)
  const incomplete = success && preview.omitted
  const targetLabel = languageLabel(targetLanguage)
  return {
    type: success ? 'info' : 'warning',
    title: incomplete ? 'Selected text translation preview' : success ? 'Selected text translation' : 'Translation unavailable',
    message: incomplete ? `Translation preview (${targetLabel})` : success ? `Translated to ${targetLabel}` : 'Could not translate the selected text',
    detail: success
      ? preview.text + (incomplete ? '\n\n[Remaining translation omitted from this preview. Select a shorter passage to see its full translation.]' : '')
      : 'Your search provider may not support selected-text translation, or its translation service may be unavailable. No page translation was performed.',
    buttons: ['OK'],
    noLink: true,
  }
}

type DialogOwner = { isDestroyed(): boolean }

export function createSelectionTranslationResultHandler<Sender extends DialogOwner, Owner extends DialogOwner>(
  getOwner: (sender: Sender) => Owner | null,
  showDialog: (owner: Owner, options: MessageBoxOptions) => Promise<unknown>,
) {
  return async (event: { sender: Sender }, payload: unknown): Promise<void> => {
    if (event.sender.isDestroyed()) return
    const owner = getOwner(event.sender)
    if (!owner || owner.isDestroyed()) return
    const options = selectionTranslationResultOptions(payload)
    if (!options) return
    // Results arriving after their window closes must not become app-wide
    // dialogs. Unlike the legacy full-page offer, there is no ownerless fallback.
    await showDialog(owner, options)
  }
}
