import { syncRadiusLanguage, type SupportedLocale } from '@shared/i18n'
import { initRadiusReactI18n } from '@shared/i18n/react'
import {
  resolveRendererLanguage,
  settingsPreferencesStore,
} from '@renderer/features/settings/state/settings-preferences-store'

let activeRendererI18nBindings = 0
let stopRendererLanguageSync: (() => void) | null = null

export function syncRendererLanguage(preferences: Record<string, unknown>): SupportedLocale {
  return syncRadiusLanguage(resolveRendererLanguage(preferences))
}

/**
 * Opt-in renderer i18n bootstrap. Call from a renderer entry point (or the
 * first surface that uses `useTranslation`) so renderers that do not translate
 * yet do not bundle or parse `i18next` and `react-i18next` through the shared
 * settings store.
 */
export function initRendererI18n(): () => void {
  initRadiusReactI18n()
  activeRendererI18nBindings += 1
  if (!stopRendererLanguageSync) {
    const syncFromStore = () => {
      syncRadiusLanguage(settingsPreferencesStore.getSnapshot().resolvedLanguage)
    }
    syncFromStore()
    stopRendererLanguageSync = settingsPreferencesStore.subscribe(syncFromStore)
  }

  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    activeRendererI18nBindings = Math.max(0, activeRendererI18nBindings - 1)
    if (activeRendererI18nBindings === 0) {
      stopRendererLanguageSync?.()
      stopRendererLanguageSync = null
    }
  }
}
