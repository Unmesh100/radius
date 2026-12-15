import i18next, {
  type i18n as I18nInstance,
  type ParseKeys,
  type ParseKeysWithoutVariables,
} from 'i18next'

import { en, type RadiusEnCatalog } from './locales/en'
import { zhCN, type TranslationCatalogShape } from './locales/zh-CN'

declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'translation'
    returnNull: false
    returnObjects: false
    resources: {
      translation: RadiusEnCatalog
    }
  }
}

export const LOCALE_PREFERENCES = ['en', 'zh-CN', 'system'] as const
export type LocalePreference = (typeof LOCALE_PREFERENCES)[number]

export const SUPPORTED_LOCALES = ['en', 'zh-CN'] as const
export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number]

export const DEFAULT_LOCALE_PREFERENCE: LocalePreference = 'en'
export const DEFAULT_LOCALE: SupportedLocale = 'en'

export type RadiusTranslationKey = ParseKeys<'translation'>
export type RadiusPlainTranslationKey = ParseKeysWithoutVariables<'translation'>

export function isLocalePreference(value: unknown): value is LocalePreference {
  return value === 'en' || value === 'zh-CN' || value === 'system'
}

export function isSupportedLocale(value: unknown): value is SupportedLocale {
  return value === 'en' || value === 'zh-CN'
}

export function normalizeLocalePreference(value: unknown): LocalePreference {
  return isLocalePreference(value) ? value : DEFAULT_LOCALE_PREFERENCE
}

function isSimplifiedChineseSystemLocale(rawLocale: string | null | undefined): boolean {
  if (typeof rawLocale !== 'string') return false
  const normalized = rawLocale.trim().toLowerCase().replace(/_/g, '-')
  if (normalized !== 'zh' && !normalized.startsWith('zh-')) return false
  const subtags = normalized.split('-').slice(1)
  // Fall back to English for Traditional Chinese locales until a zh-TW / zh-Hant catalog exists.
  if (subtags.includes('hant')) return false
  if (subtags.includes('hans')) return true
  if (subtags.some((tag) => tag === 'tw' || tag === 'hk' || tag === 'mo')) return false
  return true
}

export function resolveRadiusLocale(
  preference?: LocalePreference | string | null,
  systemLocale?: string | null,
): SupportedLocale {
  if (preference === 'zh-CN') return 'zh-CN'
  if (preference === 'en') return 'en'
  if (preference === 'system') {
    return isSimplifiedChineseSystemLocale(systemLocale) ? 'zh-CN' : 'en'
  }
  return DEFAULT_LOCALE
}

export type CreateRadiusI18nOptions = {
  preference?: LocalePreference | string | null
  systemLocale?: string | null
  zhCNResources?: TranslationCatalogShape<RadiusEnCatalog>
}

export function createRadiusI18nInstance(options: CreateRadiusI18nOptions = {}): I18nInstance {
  const instance = i18next.createInstance()
  const initialLocale = resolveRadiusLocale(options.preference, options.systemLocale)
  void instance.init({
    initAsync: false,
    lng: initialLocale,
    fallbackLng: DEFAULT_LOCALE,
    supportedLngs: [...SUPPORTED_LOCALES],
    defaultNS: 'translation',
    ns: ['translation'],
    returnEmptyString: false,
    returnNull: false,
    interpolation: {
      escapeValue: false,
    },
    resources: {
      en: { translation: en },
      'zh-CN': { translation: options.zhCNResources ?? zhCN },
    },
  })
  return instance
}

export const i18n: I18nInstance = i18next

function ensureInitialized(initialLocale: SupportedLocale = DEFAULT_LOCALE): void {
  if (i18n.isInitialized) return
  void i18n.init({
    initAsync: false,
    lng: initialLocale,
    fallbackLng: DEFAULT_LOCALE,
    supportedLngs: [...SUPPORTED_LOCALES],
    defaultNS: 'translation',
    ns: ['translation'],
    returnEmptyString: false,
    returnNull: false,
    interpolation: {
      escapeValue: false,
    },
    resources: {
      en: { translation: en },
      'zh-CN': { translation: zhCN },
    },
  })
}

ensureInitialized(DEFAULT_LOCALE)

export function initRadiusI18n(options: {
  preference?: LocalePreference | string | null
  systemLocale?: string | null
} = {}): SupportedLocale {
  const resolved = resolveRadiusLocale(options.preference, options.systemLocale)
  if (!i18n.isInitialized) {
    ensureInitialized(resolved)
    return resolved
  }
  if (i18n.language !== resolved) {
    void i18n.changeLanguage(resolved)
  }
  return resolved
}

export function syncRadiusLanguage(
  preference?: LocalePreference | string | null,
  systemLocale?: string | null,
): SupportedLocale {
  return initRadiusI18n({ preference, systemLocale })
}

export function getRadiusLocale(): SupportedLocale {
  ensureInitialized(DEFAULT_LOCALE)
  return i18n.language === 'zh-CN' ? 'zh-CN' : 'en'
}

export const t: typeof i18n.t = i18n.t.bind(i18n)
