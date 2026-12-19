export const SUPPORTED_LOCALES = ['en', 'zh-CN'] as const
export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number]

export const LOCALE_PREFERENCES = [...SUPPORTED_LOCALES, 'system'] as const
export type LocalePreference = (typeof LOCALE_PREFERENCES)[number]

export const DEFAULT_LOCALE_PREFERENCE: LocalePreference = 'en'
export const DEFAULT_LOCALE: SupportedLocale = 'en'

const maximizedLocaleCache = new Map<string, Intl.Locale | null>()

function parseMaximizedLocale(rawLocale: string | null | undefined): Intl.Locale | null {
  if (typeof rawLocale !== 'string') return null
  const tag = rawLocale.trim().split(/[.@]/, 1)[0]?.replace(/_/g, '-')
  if (!tag) return null
  const cached = maximizedLocaleCache.get(tag)
  if (cached !== undefined) return cached
  let parsed: Intl.Locale | null = null
  try {
    parsed = new Intl.Locale(tag).maximize()
  } catch {
    parsed = null
  }
  if (maximizedLocaleCache.size < 128) {
    maximizedLocaleCache.set(tag, parsed)
  }
  return parsed
}

export function isSupportedLocale(value: unknown): value is SupportedLocale {
  return typeof value === 'string' && (SUPPORTED_LOCALES as readonly string[]).includes(value)
}

export function isLocalePreference(value: unknown): value is LocalePreference {
  return value === 'system' || isSupportedLocale(value)
}

export function normalizeLocalePreference(value: unknown): LocalePreference {
  return isLocalePreference(value) ? value : DEFAULT_LOCALE_PREFERENCE
}

/**
 * Matches a system BCP 47 locale tag against a list of supported locales using
 * `Intl.Locale(...).maximize()`. Prefers an exact language+script+region match,
 * then falls back to language+script so script variants (e.g. `zh-Hant-TW` vs
 * `zh-Hans-CN`) never cross-match unintentionally.
 */
export function matchSupportedLocale<T extends string>(
  rawLocale: string | null | undefined,
  supportedLocales: readonly T[],
): T | undefined {
  const target = parseMaximizedLocale(rawLocale)
  if (!target) return undefined

  let languageAndScriptMatch: T | undefined
  for (const candidate of supportedLocales) {
    const maximized = parseMaximizedLocale(candidate)
    if (!maximized) continue
    if (maximized.language !== target.language || maximized.script !== target.script) continue
    if (maximized.region === target.region) return candidate
    languageAndScriptMatch ??= candidate
  }
  return languageAndScriptMatch
}

export function resolveRadiusLocale(
  preference?: LocalePreference | string | null,
  systemLocale?: string | null,
): SupportedLocale {
  if (isSupportedLocale(preference)) return preference
  if (preference === 'system') {
    return matchSupportedLocale(systemLocale, SUPPORTED_LOCALES) ?? DEFAULT_LOCALE
  }
  return DEFAULT_LOCALE
}
