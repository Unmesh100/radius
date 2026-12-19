import assert from 'node:assert/strict'
import test from 'node:test'

// The extension-hosted internal pages (new tab, chat) get `window.browserShell`
// from browser-shell-shim, which exposes only the async settings read and the
// update subscription — no `getSettingsPreferencesSync`. The store must hydrate
// `resolvedLanguage` without pulling in i18next, and opt-in `initRendererI18n()`
// must keep the shared i18n singleton synced across async hydration and updates.
test('settings store hydrates resolvedLanguage through an async-only bridge and opt-in renderer i18n stays synced', async () => {
  const listeners = new Set<(preferences: Record<string, unknown>) => void>()
  let fetchCount = 0
  const browserShell = {
    getSettingsPreferences: async () => {
      fetchCount += 1
      return { language: 'zh-CN', resolvedLanguage: 'zh-CN' }
    },
    onSettingsPreferencesUpdated: (listener: (preferences: Record<string, unknown>) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
  const globals = globalThis as { window?: unknown }
  const previousWindow = globals.window
  globals.window = { browserShell }

  try {
    const { settingsPreferencesStore } = await import(
      '../../src/renderer/features/settings/state/settings-preferences-store'
    )
    const { getRadiusLocale, syncRadiusLanguage } = await import('../../src/shared/i18n')
    const { initRendererI18n } = await import('../../src/renderer/shared/i18n/renderer-i18n')

    syncRadiusLanguage('en')
    assert.equal(settingsPreferencesStore.getSnapshot().hydrated, false)
    assert.equal(settingsPreferencesStore.getSnapshot().resolvedLanguage, 'en')
    assert.equal(getRadiusLocale(), 'en')

    // Subscribing only to the settings store hydrates snapshot.resolvedLanguage
    // without touching i18next as an import side effect.
    const unsubscribeStore = settingsPreferencesStore.subscribe(() => {})
    await new Promise((resolve) => setImmediate(resolve))

    assert.equal(fetchCount, 1)
    assert.equal(listeners.size, 1)
    assert.equal(settingsPreferencesStore.getSnapshot().hydrated, true)
    assert.equal(settingsPreferencesStore.getSnapshot().resolvedLanguage, 'zh-CN')
    assert.equal(getRadiusLocale(), 'en')

    // Opt-in renderer i18n picks up the already-hydrated locale immediately
    // and stays in sync on subsequent broadcasts; ref-counted disposers are idempotent.
    const stopA = initRendererI18n()
    const stopB = initRendererI18n()
    assert.equal(getRadiusLocale(), 'zh-CN')

    stopA()
    stopA()
    for (const listener of listeners) listener({ language: 'en', resolvedLanguage: 'en' })
    assert.equal(settingsPreferencesStore.getSnapshot().resolvedLanguage, 'en')
    assert.equal(getRadiusLocale(), 'en')

    for (const listener of listeners) listener({ language: 'zh-CN', resolvedLanguage: 'zh-CN' })
    assert.equal(getRadiusLocale(), 'zh-CN')

    stopB()
    unsubscribeStore()
    assert.equal(listeners.size, 0)
    syncRadiusLanguage('en')
  } finally {
    globals.window = previousWindow
  }
})
