import i18next, {
  type i18n as I18nInstance,
  type InitOptions,
  type ParseKeys,
  type ParseKeysWithoutVariables,
} from 'i18next'

import {
  DEFAULT_LOCALE,
  DEFAULT_LOCALE_PREFERENCE,
  isLocalePreference,
  isSupportedLocale,
  LOCALE_PREFERENCES,
  matchSupportedLocale,
  normalizeLocalePreference,
  resolveRadiusLocale,
  SUPPORTED_LOCALES,
  type LocalePreference,
  type SupportedLocale,
} from './locale'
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

export {
  DEFAULT_LOCALE,
  DEFAULT_LOCALE_PREFERENCE,
  isLocalePreference,
  isSupportedLocale,
  LOCALE_PREFERENCES,
  matchSupportedLocale,
  normalizeLocalePreference,
  resolveRadiusLocale,
  SUPPORTED_LOCALES,
  type LocalePreference,
  type SupportedLocale,
}

export type RadiusTranslationKey = ParseKeys<'translation'>
export type RadiusPlainTranslationKey = ParseKeysWithoutVariables<'translation'>

export type CreateRadiusI18nOptions = {
  preference?: LocalePreference | string | null
  systemLocale?: string | null
  zhCNResources?: TranslationCatalogShape<RadiusEnCatalog>
}

function buildRadiusI18nInitOptions(
  initialLocale: SupportedLocale,
  zhCNResources: TranslationCatalogShape<RadiusEnCatalog> = zhCN,
): InitOptions {
  return {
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
      'zh-CN': { translation: zhCNResources },
    },
  }
}

export function createRadiusI18nInstance(options: CreateRadiusI18nOptions = {}): I18nInstance {
  const instance = i18next.createInstance()
  const initialLocale = resolveRadiusLocale(options.preference, options.systemLocale)
  void instance.init(buildRadiusI18nInitOptions(initialLocale, options.zhCNResources))
  return instance
}

export const i18n: I18nInstance = i18next

function ensureInitialized(initialLocale: SupportedLocale = DEFAULT_LOCALE): void {
  if (i18n.isInitialized) return
  void i18n.init(buildRadiusI18nInitOptions(initialLocale))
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
  return isSupportedLocale(i18n.language) ? i18n.language : DEFAULT_LOCALE
}

export const t: typeof i18n.t = i18n.t.bind(i18n)
