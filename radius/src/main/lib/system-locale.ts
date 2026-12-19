import * as electron from 'electron'

export type SystemLocaleAppLike = {
  getPreferredSystemLanguages?: () => string[]
  getLocale?: () => string
}

function defaultElectronApp(): SystemLocaleAppLike | undefined {
  return typeof electron.app === 'object' && electron.app !== null ? electron.app : undefined
}

/**
 * Reads the OS preferred language list instead of Chromium's UI locale
 * (`app.getLocale()`). When `--lang` overrides Chromium's UI locale at startup,
 * `app.getLocale()` keeps reporting that override until relaunch, whereas
 * `app.getPreferredSystemLanguages()[0]` continues to reflect the OS setting.
 */
export function getPreferredSystemLocale(
  electronApp: SystemLocaleAppLike | null | undefined = defaultElectronApp(),
): string | undefined {
  if (typeof electronApp?.getPreferredSystemLanguages === 'function') {
    const preferred = electronApp.getPreferredSystemLanguages()
    const primary = Array.isArray(preferred) ? preferred[0] : undefined
    if (typeof primary === 'string' && primary.trim().length > 0) {
      return primary
    }
  }
  return typeof electronApp?.getLocale === 'function' ? electronApp.getLocale() : undefined
}
