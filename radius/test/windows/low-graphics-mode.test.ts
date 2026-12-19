import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildBrowserWindowOptions,
  resolveLowGraphicsMode,
} from '../../src/main/windows/browser-window-options.ts'

function withPlatform<T>(platform: NodeJS.Platform, run: () => T): T {
  const original = process.platform
  Object.defineProperty(process, 'platform', { value: platform })
  try {
    return run()
  } finally {
    Object.defineProperty(process, 'platform', { value: original })
  }
}

test('resolveLowGraphicsMode honors explicit RADIUS_LOW_GRAPHICS overrides and falls back to native detection', () => {
  assert.equal(resolveLowGraphicsMode('1', false), true)
  assert.equal(resolveLowGraphicsMode('true', false), true)
  assert.equal(resolveLowGraphicsMode('0', true), false)
  assert.equal(resolveLowGraphicsMode('false', true), false)
  assert.equal(resolveLowGraphicsMode(undefined, true), true)
  assert.equal(resolveLowGraphicsMode('', true), true)
  assert.equal(resolveLowGraphicsMode(undefined, false), false)
})

test('buildBrowserWindowOptions drops transparency and vibrancy in low-graphics mode while preserving hiddenInset', () => withPlatform('darwin', () => {
  const prev = process.env.RADIUS_LOW_GRAPHICS
  const prevDebug = process.env.RADIUS_DISABLE_WINDOW_EFFECTS_FOR_RESIZE_DEBUG
  try {
    delete process.env.RADIUS_LOW_GRAPHICS
    delete process.env.RADIUS_DISABLE_WINDOW_EFFECTS_FOR_RESIZE_DEBUG

    const normal = buildBrowserWindowOptions(undefined, '/tmp/host.js', '/tmp/content.js', false, 'sidebar')
    assert.equal(normal.transparent, true)
    assert.equal(normal.backgroundColor, '#00000000')
    assert.equal(normal.vibrancy, 'under-window')
    assert.equal(normal.titleBarStyle, 'hiddenInset')

    const autoDetected = buildBrowserWindowOptions(
      undefined,
      '/tmp/host.js',
      '/tmp/content.js',
      false,
      'sidebar',
      [],
      null,
      undefined,
      'browser',
      undefined,
      'foreground',
      true,
    )
    assert.equal(autoDetected.transparent, false)
    assert.equal(autoDetected.backgroundColor, '#f6f6f8')
    assert.equal(autoDetected.vibrancy, undefined)
    assert.equal(autoDetected.visualEffectState, undefined)
    assert.equal(autoDetected.titleBarStyle, 'hiddenInset')

    process.env.RADIUS_LOW_GRAPHICS = '0'
    const forcedOff = buildBrowserWindowOptions(
      undefined,
      '/tmp/host.js',
      '/tmp/content.js',
      false,
      'sidebar',
      [],
      null,
      undefined,
      'browser',
      undefined,
      'foreground',
      true,
    )
    assert.equal(forcedOff.transparent, true)
    assert.equal(forcedOff.vibrancy, 'under-window')

    process.env.RADIUS_LOW_GRAPHICS = '1'
    const forcedOn = buildBrowserWindowOptions(undefined, '/tmp/host.js', '/tmp/content.js', false, 'sidebar')
    assert.equal(forcedOn.transparent, false)
    assert.equal(forcedOn.backgroundColor, '#f6f6f8')
    assert.equal(forcedOn.vibrancy, undefined)
  } finally {
    if (prev === undefined) delete process.env.RADIUS_LOW_GRAPHICS
    else process.env.RADIUS_LOW_GRAPHICS = prev
    if (prevDebug === undefined) delete process.env.RADIUS_DISABLE_WINDOW_EFFECTS_FOR_RESIZE_DEBUG
    else process.env.RADIUS_DISABLE_WINDOW_EFFECTS_FOR_RESIZE_DEBUG = prevDebug
  }
}))

test('buildBrowserWindowOptions keeps window chrome opaque off macOS', () => {
  const prev = process.env.RADIUS_LOW_GRAPHICS
  try {
    // Even an explicit opt-out cannot enable transparency without vibrancy.
    process.env.RADIUS_LOW_GRAPHICS = '0'
    for (const platform of ['win32', 'linux'] as const) {
      const options = withPlatform(platform, () =>
        buildBrowserWindowOptions(undefined, '/tmp/host.js', '/tmp/content.js', false, 'sidebar'))
      assert.equal(options.transparent, false, platform)
      assert.equal(options.backgroundColor, '#f6f6f8', platform)
      assert.equal(options.vibrancy, undefined, platform)
    }
  } finally {
    if (prev === undefined) delete process.env.RADIUS_LOW_GRAPHICS
    else process.env.RADIUS_LOW_GRAPHICS = prev
  }
})
