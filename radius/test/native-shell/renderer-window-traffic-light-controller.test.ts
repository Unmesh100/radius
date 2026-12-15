import assert from 'node:assert/strict'
import test from 'node:test'

import { RendererNativeBrowserShellModeStore } from '../../src/renderer/features/native-shell/native-browser-shell-mode.ts'
import { RendererWindowContextStore } from '../../src/renderer/features/native-shell/renderer-window-context-store.ts'
import { RendererWindowTrafficLightController } from '../../src/renderer/features/native-shell/renderer-window-traffic-light-controller.ts'
import { RendererTabLayoutPreferenceStore } from '../../src/renderer/features/tabs/state/renderer-tab-layout-preference-store.ts'

test('traffic-light controller serves React fallback and yields to AppKit', async () => {
  const context = new RendererWindowContextStore()
  const mode = new RendererNativeBrowserShellModeStore()
  const tabLayout = new RendererTabLayoutPreferenceStore()
  tabLayout.resolve('sidebar')
  mode.configure({
    allowLegacyReactFallback: true,
    isStandaloneWindow: false,
    nativeShellPreference: 'react',
    platform: 'darwin',
  })
  const visibility: boolean[] = []
  const controller = new RendererWindowTrafficLightController(
    {
      setVisible: async (visible) => {
        visibility.push(visible)
        return true
      },
    },
    context,
    mode,
    tabLayout,
  )
  assert.deepEqual(visibility, [false])
  tabLayout.resolve('sidebar', true)
  assert.deepEqual(visibility, [false])

  mode.configure({
    isStandaloneWindow: false,
    nativeShellPreference: 'native',
    platform: 'darwin',
  })
  context.resolve({ mode: 'page-popup', url: 'https://example.com/popup' })
  assert.deepEqual(visibility, [false])
  mode.reportUnavailable('native shell unavailable')
  assert.deepEqual(visibility, [false, true])
  context.resolve({ appId: 'app-1', mode: 'pwa', url: 'https://example.com/app' })
  assert.deepEqual(visibility, [false, true, false])

  controller.dispose()
})
