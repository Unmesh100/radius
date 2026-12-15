import assert from 'node:assert/strict'
import test from 'node:test'

import {
  parseRendererTabLayoutPreference,
  RendererTabLayoutPreferenceStore,
} from '../../src/renderer/features/tabs/state/renderer-tab-layout-preference-store.ts'

test('renderer tab-layout store owns settings subscription outside React', async () => {
  let settingsListener: ((preferences: Record<string, unknown>) => void) | null = null
  let unsubscribed = false
  const store = new RendererTabLayoutPreferenceStore()
  store.initialize({
    getSettingsPreferences: async () => ({ tabLayout: 'top' }),
    onSettingsPreferencesUpdated: (listener) => {
      settingsListener = listener
      return () => { unsubscribed = true }
    },
  })
  await Promise.resolve()

  assert.equal(parseRendererTabLayoutPreference('top'), 'sidebar')
  assert.deepEqual(store.getSnapshot(), {
    layout: 'sidebar',
    sidebarOnRight: false,
    ready: true,
    revision: 1,
  })
  settingsListener?.({ tabLayout: 'sidebar' })
  assert.equal(store.getSnapshot().revision, 1)

  settingsListener?.({ tabLayout: 'sidebar', sidebarOnRight: true })
  assert.equal(store.getSnapshot().sidebarOnRight, true)
  store.dispose()
  assert.equal(unsubscribed, true)
})
