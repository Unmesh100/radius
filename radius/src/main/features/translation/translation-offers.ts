import { BrowserWindow, ipcMain } from 'electron'
import { showBrowserMessageBox } from '@main/features/dialogs/native-browser-dialog'

import {
  TRANSLATION_SHOW_OFFER_CHANNEL,
  TRANSLATION_SELECTION_RESULT_CHANNEL,
  type TranslationShowOfferRequest,
  type TranslationShowOfferResponse,
} from '@shared/translation/contracts'
import { showSelectionTranslationPopover, updateSelectionTranslationPopover } from './native-selection-translation-popover'

// Compatibility fallback for older renderer paths. Browser-shell's normal
// translate offer UI is the in-window renderer bubble.
function displayOrigin(request: TranslationShowOfferRequest): string {
  try {
    return new URL(request.origin).host || request.origin
  } catch {
    return request.origin || 'this page'
  }
}

function displayLanguage(code: string): string {
  return code.trim() || 'the detected language'
}

export function registerTranslationHandlers(): void {
  ipcMain.handle(TRANSLATION_SELECTION_RESULT_CHANNEL, (event, payload: unknown) => {
    if (event.sender.isDestroyed()) return
    const owner = BrowserWindow.fromWebContents(event.sender)
    if (owner) updateSelectionTranslationPopover(owner, payload)
  })
  ipcMain.handle(
    TRANSLATION_SHOW_OFFER_CHANNEL,
    async (
      event,
      request: TranslationShowOfferRequest,
    ): Promise<TranslationShowOfferResponse> => {
      const sourceWindow = BrowserWindow.fromWebContents(event.sender)
      if (!request || typeof request !== 'object') return { action: 'dismiss' }
      if (typeof request.selectedText === 'string' && request.selectedText.length > 0) {
        if (!sourceWindow || sourceWindow.isDestroyed()) return { action: 'dismiss' }
        return showSelectionTranslationPopover(sourceWindow, request)
      }
      const sourceLanguage = displayLanguage(request.pageLanguage)
      const targetLanguage = displayLanguage(request.suggestedTarget)
      const result = await showBrowserMessageBox(sourceWindow, {
        type: 'question',
        title: 'Translate page?',
        message: `Translate ${displayOrigin(request)}?`,
        detail: `Chromium detected ${sourceLanguage}. Translate this page to ${targetLanguage}?`,
        buttons: [
          'Not Now',
          `Never ${sourceLanguage}`,
          'Never Site',
          `Always ${sourceLanguage}`,
          'Translate',
        ],
        cancelId: 0,
        defaultId: 4,
        noLink: true,
      })

      if (result.response === 1) {
        return { action: 'never-translate-language' }
      }
      if (result.response === 2) {
        return { action: 'never-translate-site' }
      }
      if (result.response === 3) {
        return {
          action: 'always-translate-language',
          targetLanguage: request.suggestedTarget,
        }
      }
      if (result.response === 4) {
        return {
          action: 'translate',
          targetLanguage: request.suggestedTarget,
        }
      }
      return { action: 'dismiss' }
    },
  )
}
