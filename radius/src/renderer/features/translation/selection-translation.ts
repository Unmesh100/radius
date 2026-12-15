import type {
  TranslationShowOfferRequest,
  TranslationShowOfferResponse,
  TranslationSelectionResult,
} from '../../../shared/translation/contracts'

type TranslationPrompt = {
  kind?: string
  origin?: string
  respond?: (response?: unknown) => Promise<void> | void
}

const handledOffers = new WeakSet<TranslationPrompt>()
const pendingSelections = new Map<number, { requestId: string; selectedText: string }>()

export function forgetSelectionTranslation(ownerTabId: number): void {
  pendingSelections.delete(ownerTabId)
}

export function handleSelectionTranslationOffer(
  prompt: TranslationPrompt,
  payload: Record<string, unknown>,
  ownerTabId?: number,
): boolean {
  // Automatic full-page offers retain their existing policy. The native menu
  // sends selectedText and owns partial translation; never call translatePage.
  if (prompt.kind !== 'translation-offer' ||
      typeof payload.selectedText !== 'string' || !payload.selectedText) return false
  if (handledOffers.has(prompt)) return true
  handledOffers.add(prompt)
  // The fork has one partial-translation manager per page. Do not overlap
  // requests while its current callback is pending (results have no native ID).
  if (ownerTabId !== undefined && pendingSelections.has(ownerTabId)) {
    void Promise.resolve(prompt.respond?.({ action: 'dismiss' })).catch(() => {})
    return true
  }

  const request: TranslationShowOfferRequest = {
    ...(ownerTabId === undefined ? {} : { ownerTabId, requestId: crypto.randomUUID() }),
    origin: prompt.origin || '',
    pageLanguage: typeof payload.pageLanguage === 'string' ? payload.pageLanguage : '',
    suggestedTarget: typeof payload.suggestedTarget === 'string' ? payload.suggestedTarget : '',
    selectedText: payload.selectedText,
    availableLanguages: Array.isArray(payload.availableLanguages)
      ? payload.availableLanguages.filter((language): language is string => typeof language === 'string')
      : [],
    anchorHint: 'context-menu',
  }
  void (async () => {
    let response: TranslationShowOfferResponse = { action: 'dismiss' }
    try {
      response = await window.browserShell.showTranslationOffer(request)
    } catch {
      console.warn('[translation] selected-text offer could not be shown')
    }
    // Selection requests must not accidentally change page/site preferences.
    const targetLanguage = response?.action === 'translate' ? response.targetLanguage : undefined
    const accepted = Boolean(targetLanguage)
    if (accepted && ownerTabId !== undefined && request.requestId) {
      pendingSelections.set(ownerTabId, { requestId: request.requestId, selectedText: String(payload.selectedText) })
    }
    try {
      await prompt.respond?.(accepted
        ? { action: 'translate', targetLanguage }
        : { action: 'dismiss' })
    } catch {
      if (ownerTabId !== undefined) forgetSelectionTranslation(ownerTabId)
    }
  })().catch(() => console.warn('[translation] selected-text prompt is no longer available'))
  return true
}

export function showSelectionTranslationResult(event: Event, ownerTabId?: number): void {
  const result = event as Event & Partial<TranslationSelectionResult> & { selectedText?: string }
  const pending = ownerTabId === undefined ? undefined : pendingSelections.get(ownerTabId)
  if (ownerTabId !== undefined && (!pending || result.selectedText !== pending.selectedText)) return
  if (ownerTabId !== undefined) forgetSelectionTranslation(ownerTabId)
  const translatedText = typeof result.translatedText === 'string' ? result.translatedText : ''
  // A transport success with no translated text is not a successful translation.
  const response: TranslationSelectionResult = {
    ...(pending ? { ownerTabId, requestId: pending.requestId } : {}),
    success: result.success === true && translatedText.trim().length > 0,
    translatedText,
    targetLanguage: typeof result.targetLanguage === 'string' ? result.targetLanguage : '',
    error: typeof result.error === 'string' ? result.error : undefined,
  }
  void (async () => {
    await window.browserShell.showTranslationSelectionResult(response)
  })().catch(() => console.warn('[translation] selected-text result could not be shown'))
}
