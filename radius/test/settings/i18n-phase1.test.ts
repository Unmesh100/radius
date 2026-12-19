import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { releaseKitSelectableUpdateChannels } from '@sandbox-technologies/release-kit/desktop'

import { buildGeneralSettingsRows } from '../../src/main/features/settings/general-settings-snapshot'
import {
  preferenceConfigPath,
  RadiusConfigFile,
  validateRadiusConfiguration,
} from '../../src/main/features/settings/radius-config-file'
import { getPreferredSystemLocale } from '../../src/main/lib/system-locale'
import { radiusReleaseKitProduct } from '../../src/main/lib/updates/release-kit-product'
import { resolveRendererLanguage } from '../../src/renderer/features/settings/state/settings-preferences-store'
import { syncRendererLanguage } from '../../src/renderer/shared/i18n/renderer-i18n'
import {
  createRadiusI18nInstance,
  DEFAULT_LOCALE,
  DEFAULT_LOCALE_PREFERENCE,
  en,
  getRadiusLocale,
  isLocalePreference,
  isSupportedLocale,
  LOCALE_PREFERENCES,
  matchSupportedLocale,
  normalizeLocalePreference,
  resolveRadiusLocale,
  syncRadiusLanguage,
  t,
  zhCN,
} from '../../src/shared/i18n'
import type { BrowserShellUpdateState } from '../../src/shared/updates/contracts'

function collectLeafEntries(
  record: Record<string, unknown>,
  prefix = '',
): Array<[string, unknown]> {
  const entries: Array<[string, unknown]> = []
  for (const [key, value] of Object.entries(record)) {
    const path = prefix ? `${prefix}.${key}` : key
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      entries.push(...collectLeafEntries(value as Record<string, unknown>, path))
    } else {
      entries.push([path, value])
    }
  }
  return entries
}

function getNestedValue(record: Record<string, unknown>, dottedPath: string): unknown {
  let cursor: unknown = record
  for (const segment of dottedPath.split('.')) {
    if (!cursor || typeof cursor !== 'object') return undefined
    cursor = (cursor as Record<string, unknown>)[segment]
  }
  return cursor
}

test('resolveRadiusLocale resolves Simplified Chinese system locales to zh-CN and falls back to en for Traditional Chinese', (context) => {
  context.after(() => {
    syncRadiusLanguage('en')
  })

  assert.deepEqual(LOCALE_PREFERENCES, ['en', 'zh-CN', 'system'])
  assert.equal(DEFAULT_LOCALE_PREFERENCE, 'en')
  assert.equal(DEFAULT_LOCALE, 'en')
  assert.equal(getRadiusLocale(), 'en')

  assert.equal(isLocalePreference('en'), true)
  assert.equal(isLocalePreference('zh-CN'), true)
  assert.equal(isLocalePreference('system'), true)
  assert.equal(isLocalePreference('zh-TW'), false)
  assert.equal(isSupportedLocale('en'), true)
  assert.equal(isSupportedLocale('zh-CN'), true)
  assert.equal(isSupportedLocale('system'), false)

  assert.equal(normalizeLocalePreference('en'), 'en')
  assert.equal(normalizeLocalePreference('zh-CN'), 'zh-CN')
  assert.equal(normalizeLocalePreference('system'), 'system')
  assert.equal(normalizeLocalePreference('fr-FR'), 'en')
  assert.equal(normalizeLocalePreference(null), 'en')
  assert.equal(normalizeLocalePreference(undefined), 'en')

  assert.equal(resolveRadiusLocale('en', 'zh-Hans-CN'), 'en')
  assert.equal(resolveRadiusLocale('zh-CN', 'en-US'), 'zh-CN')
  assert.equal(resolveRadiusLocale('system', 'zh'), 'zh-CN')
  assert.equal(resolveRadiusLocale('system', 'zh-CN'), 'zh-CN')
  assert.equal(resolveRadiusLocale('system', 'zh_CN'), 'zh-CN')
  assert.equal(resolveRadiusLocale('system', 'zh-SG'), 'zh-CN')
  assert.equal(resolveRadiusLocale('system', 'zh-Hans'), 'zh-CN')
  assert.equal(resolveRadiusLocale('system', 'zh-Hans-CN'), 'zh-CN')
  assert.equal(resolveRadiusLocale('system', 'zh-Hans-HK'), 'zh-CN')
  assert.equal(resolveRadiusLocale('system', 'zh_CN.UTF-8'), 'zh-CN')
  assert.equal(resolveRadiusLocale('system', 'zh-TW'), 'en')
  assert.equal(resolveRadiusLocale('system', 'zh_TW'), 'en')
  assert.equal(resolveRadiusLocale('system', 'zh-HK'), 'en')
  assert.equal(resolveRadiusLocale('system', 'zh-MO'), 'en')
  assert.equal(resolveRadiusLocale('system', 'zh-Hant'), 'en')
  assert.equal(resolveRadiusLocale('system', 'ZH-Hant-TW'), 'en')
  assert.equal(resolveRadiusLocale('system', 'zh-Hant-HK'), 'en')
  assert.equal(resolveRadiusLocale('system', 'fr-FR'), 'en')
  assert.equal(resolveRadiusLocale('system', 'en-US'), 'en')
  assert.equal(resolveRadiusLocale('system', ''), 'en')
  assert.equal(resolveRadiusLocale('system', undefined), 'en')
  assert.equal(resolveRadiusLocale(undefined, 'zh-CN'), 'en')

  // Generic Intl.Locale.maximize() matcher scales to additional languages without per-locale branches.
  assert.equal(matchSupportedLocale('ja-JP', ['en', 'zh-CN', 'ja']), 'ja')
  assert.equal(matchSupportedLocale('zh-HK', ['en', 'zh-CN']), undefined)
  assert.equal(matchSupportedLocale('zh-HK', ['en', 'zh-CN', 'zh-TW']), 'zh-TW')
  assert.equal(matchSupportedLocale('zh-SG', ['en', 'zh-CN', 'zh-TW']), 'zh-CN')
  assert.equal(matchSupportedLocale('fr-CA', ['en', 'fr-FR', 'fr-CA']), 'fr-CA')
  assert.equal(matchSupportedLocale('fr-BE', ['en', 'fr-FR']), 'fr-FR')
  assert.equal(matchSupportedLocale('C', ['en', 'zh-CN']), undefined)
  assert.equal(matchSupportedLocale('not_a_valid_locale_123456789', ['en', 'zh-CN']), undefined)
})

test('missing or empty zh-CN keys fall back silently to English without throwing', () => {
  const partialZhInstance = createRadiusI18nInstance({
    preference: 'zh-CN',
    zhCNResources: {
      settings: {
        general: {
          language: '语言',
          languageSystem: '',
        },
      },
    },
  })

  assert.equal(partialZhInstance.t('settings.general.language'), '语言')
  assert.equal(
    partialZhInstance.t('settings.general.languageSystem'),
    'System',
    'empty string in zh-CN falls back to English',
  )
  assert.equal(
    partialZhInstance.t('settings.general.languageEnglish'),
    'English',
    'omitted key in zh-CN falls back to English',
  )
})

test('zh-CN catalog covers every English key without empty values or ASCII triple-dot ellipses', () => {
  const englishLeaves = collectLeafEntries(en as unknown as Record<string, unknown>)
  assert.ok(englishLeaves.length >= 4)

  for (const [path, enValue] of englishLeaves) {
    assert.equal(typeof enValue, 'string', `en.${path} must be a string`)
    const zhValue = getNestedValue(zhCN as unknown as Record<string, unknown>, path)
    assert.equal(typeof zhValue, 'string', `zhCN.${path} must be translated`)
    assert.ok((zhValue as string).trim().length > 0, `zhCN.${path} must not be empty`)
    assert.equal(
      (zhValue as string).includes('...'),
      false,
      `zhCN.${path} must use standard ellipsis "…" instead of ASCII "...": ${String(zhValue)}`,
    )
  }
})

test('config.toml validates and persists preferences.language', (context) => {
  const home = mkdtempSync(join(tmpdir(), 'radius-i18n-config-'))
  context.after(() => rmSync(home, { recursive: true, force: true }))

  assert.deepEqual(preferenceConfigPath('language'), ['preferences', 'language'])

  for (const valid of ['en', 'zh-CN', 'system']) {
    assert.doesNotThrow(() => {
      validateRadiusConfiguration({ version: 1, preferences: { language: valid } })
    })
  }

  for (const invalid of ['fr', 'zh', 'english', '', 123, true, ['en']]) {
    assert.throws(
      () => validateRadiusConfiguration({ version: 1, preferences: { language: invalid } }),
      /Invalid preferences\.language\./,
    )
  }

  const file = new RadiusConfigFile(join(home, 'config.toml'))
  file.update([{ path: preferenceConfigPath('language'), value: 'zh-CN' }])
  assert.equal(file.read().preferences?.language, 'zh-CN')
  file.update([{ path: preferenceConfigPath('language'), value: 'system' }])
  assert.equal(new RadiusConfigFile(file.path).read().preferences?.language, 'system')
})

test('buildGeneralSettingsRows exposes Language popup options and localizes labels in zh-CN', (context) => {
  context.after(() => {
    syncRadiusLanguage('en')
  })

  const basePreferences = {
    keepMacAwake: false,
    warnBeforeQuitting: true,
    updateAutomatically: true,
    spaceSwipeHaptics: true,
    fitPdfsInSplitView: true,
  }
  const updateState = {
    status: 'no-update',
    currentVersion: '1.2.3',
    channel: 'stable',
    requestedChannel: 'stable',
    updateChecksEnabled: true,
    buildMetadata: {},
  } as BrowserShellUpdateState
  const runtime = {
    openAtLogin: false,
    loginSupported: true,
    downloads: { defaultDirectory: '/Downloads', promptForDownload: false },
    updateChannels: releaseKitSelectableUpdateChannels({
      appConfig: radiusReleaseKitProduct.appConfig,
      releaseChannel: 'stable',
    }),
  }

  syncRadiusLanguage('en')
  const enRow = buildGeneralSettingsRows(basePreferences, updateState, runtime).find(
    (row) => row.id === 'language',
  )
  assert.ok(enRow)
  assert.equal(enRow.label, 'Language')
  assert.equal(enRow.value, 'English')
  assert.deepEqual(
    enRow.menuOptions?.map((opt) => ({
      id: opt.id,
      label: opt.label,
      selected: opt.selected,
      actionPayload: opt.actionPayload,
    })),
    [
      {
        id: 'en',
        label: 'English',
        selected: true,
        actionPayload: { type: 'update-preference', key: 'language', value: 'en' },
      },
      {
        id: 'zh-CN',
        label: '简体中文',
        selected: false,
        actionPayload: { type: 'update-preference', key: 'language', value: 'zh-CN' },
      },
      {
        id: 'system',
        label: 'System',
        selected: false,
        actionPayload: { type: 'update-preference', key: 'language', value: 'system' },
      },
    ],
  )

  syncRadiusLanguage('system', 'zh-Hans-CN')
  const zhRow = buildGeneralSettingsRows(
    { ...basePreferences, language: 'system' },
    updateState,
    runtime,
  ).find((row) => row.id === 'language')
  assert.ok(zhRow)
  assert.equal(zhRow.label, '语言')
  assert.equal(zhRow.value, '跟随系统')
  assert.deepEqual(
    zhRow.menuOptions?.map((opt) => [opt.id, opt.label, opt.selected]),
    [
      ['en', 'English', false],
      ['zh-CN', '简体中文', false],
      ['system', '跟随系统', true],
    ],
  )
})

test('renderer syncRendererLanguage uses main-resolved resolvedLanguage and main keeps language side effects in one hook', (context) => {
  const originalNavigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  context.after(() => {
    if (originalNavigatorDescriptor) {
      Object.defineProperty(globalThis, 'navigator', originalNavigatorDescriptor)
    } else {
      Reflect.deleteProperty(globalThis, 'navigator')
    }
    syncRadiusLanguage('en')
  })

  // Simulate navigator.language disagreeing with main's OS preferred locale resolution.
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { language: 'en-US' },
  })
  assert.equal(resolveRendererLanguage({ language: 'system', resolvedLanguage: 'zh-CN' }), 'zh-CN')
  syncRendererLanguage({ language: 'system', resolvedLanguage: 'zh-CN' })
  assert.equal(getRadiusLocale(), 'zh-CN')
  assert.equal(t('settings.general.language'), '语言')

  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { language: 'zh-CN' },
  })
  assert.equal(resolveRendererLanguage({ language: 'system', resolvedLanguage: 'en' }), 'en')
  syncRendererLanguage({ language: 'system', resolvedLanguage: 'en' })
  assert.equal(getRadiusLocale(), 'en')
  assert.equal(t('settings.general.language'), 'Language')

  const mainSource = readFileSync(new URL('../../src/main/index.ts', import.meta.url), 'utf8')
  const routerSource = readFileSync(
    new URL('../../src/main/features/settings/settings-router.ts', import.meta.url),
    'utf8',
  )
  const payloadSource = readFileSync(
    new URL('../../src/main/features/settings/settings-preferences-payload.ts', import.meta.url),
    'utf8',
  )
  const storeSource = readFileSync(
    new URL('../../src/renderer/features/settings/state/settings-preferences-store.ts', import.meta.url),
    'utf8',
  )
  const i18nSource = readFileSync(new URL('../../src/shared/i18n/i18n.ts', import.meta.url), 'utf8')
  assert.match(
    mainSource,
    /function handleSettingsPreferenceSideEffects[\s\S]*if \('language' in updates\) \{\s*if \(syncMainRadiusLanguage\(\)\) \{\s*refreshApplicationMenu\(\)\s*\}/,
  )
  assert.doesNotMatch(routerSource, /syncRadiusLanguage|refreshInstalledApplicationMenu/)
  assert.match(payloadSource, /resolvedLanguage:\s*resolveRadiusLocale\(\s*preferences\.language,\s*getPreferredSystemLocale\(\)/)
  assert.doesNotMatch(storeSource, /initRadiusReactI18n|@shared\/i18n\/react|from '@shared\/i18n'|from 'i18next'|from 'react-i18next'/)
  assert.match(i18nSource, /function buildRadiusI18nInitOptions\(/)
})

test('getPreferredSystemLocale prefers OS language list over Chromium app.getLocale()', () => {
  // Simulates --lang=zh-CN overriding Chromium's app.getLocale() while macOS OS preference is English.
  assert.equal(
    getPreferredSystemLocale({
      getPreferredSystemLanguages: () => ['en-US', 'zh-Hans-CN'],
      getLocale: () => 'zh-CN',
    }),
    'en-US',
  )
  assert.equal(
    resolveRadiusLocale(
      'system',
      getPreferredSystemLocale({
        getPreferredSystemLanguages: () => ['en-US'],
        getLocale: () => 'zh-CN',
      }),
    ),
    'en',
  )
  assert.equal(
    resolveRadiusLocale(
      'system',
      getPreferredSystemLocale({
        getPreferredSystemLanguages: () => ['zh-Hans-CN', 'en-US'],
        getLocale: () => 'en-US',
      }),
    ),
    'zh-CN',
  )
  assert.equal(
    getPreferredSystemLocale({
      getPreferredSystemLanguages: () => ['   '],
      getLocale: () => 'zh-CN',
    }),
    'zh-CN',
  )
  assert.equal(
    getPreferredSystemLocale({
      getPreferredSystemLanguages: () => [],
      getLocale: () => 'en-US',
    }),
    'en-US',
  )
  assert.equal(
    getPreferredSystemLocale({
      getLocale: () => 'en-GB',
    }),
    'en-GB',
  )
  assert.equal(getPreferredSystemLocale(undefined), undefined)
})
