import type { BrowserShellBrowserSurface } from '@shared/browser-surfaces/contracts'

export const TRANSLATION_SHOW_OFFER_CHANNEL = 'browser-shell:translation:show-offer'
export const TRANSLATION_SELECTION_RESULT_CHANNEL = 'browser-shell:translation:selection-result'

export interface TranslationSelectionResult {
  ownerTabId?: number
  requestId?: string
  success: boolean
  translatedText: string
  targetLanguage: string
  error?: string
}

export interface TranslationOfferBrowserSurface extends BrowserShellBrowserSurface {
  type: 'translation-offer-bubble'
  anchorHint: 'translate-button'
}

export interface TranslationShowOfferRequest {
  ownerTabId?: number
  requestId?: string
  origin: string
  pageLanguage: string
  suggestedTarget: string
  selectedText?: string
  availableLanguages?: string[]
  anchorHint?: string
  preferredSide?: string
  browserSurface?: TranslationOfferBrowserSurface
}

export type TranslationOfferAction =
  | 'dismiss'
  | 'translate'
  | 'never-translate-language'
  | 'never-translate-site'
  | 'always-translate-language'

export type TranslationShowOfferResponse =
  | { action: 'dismiss' }
  | { action: 'never-translate-language' }
  | { action: 'never-translate-site' }
  | { action: 'always-translate-language'; targetLanguage: string }
  | { action: 'translate'; targetLanguage: string }
