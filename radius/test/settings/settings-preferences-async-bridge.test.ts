import assert from 'node:assert/strict'
import test from 'node:test'

// The extension-hosted internal pages (new tab, chat) get `window.browserShell`
// from browser-shell-shim, which exposes only the async settings read and the
// update subscription — no `getSettingsPreferencesSync`. The store must still
// fetch, subscribe, and keep the renderer i18n language in sync there.
test('settings store hydrates and syncs language through an async-only settings bridge', async () => {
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
    const { getRadiusLocale } = await import('../../src/shared/i18n')

    assert.equal(settingsPreferencesStore.getSnapshot().hydrated, false)
    assert.equal(getRadiusLocale(), 'en')

    const unsubscribe = settingsPreferencesStore.subscribe(() => {})
    await new Promise((resolve) => setImmediate(resolve))

    assert.equal(fetchCount, 1)
    assert.equal(listeners.size, 1)
    assert.equal(settingsPreferencesStore.getSnapshot().hydrated, true)
    assert.equal(getRadiusLocale(), 'zh-CN')

    for (const listener of listeners) listener({ language: 'en', resolvedLanguage: 'en' })
    assert.equal(getRadiusLocale(), 'en')

    unsubscribe()
    assert.equal(listeners.size, 0)
  } finally {
    globals.window = previousWindow
  }
})
