import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createAppIconController, shouldUseAdaptiveBundleIcon } from '../../src/main/features/appearance/app-icon-controller'
import { buildAppIconOptions } from '../../src/main/features/settings/app-icon-snapshot'
import { RadiusConfigFile, preferenceConfigPath, validateRadiusConfiguration } from '../../src/main/features/settings/radius-config-file'
import { APP_ICON_OPTIONS, DEFAULT_APP_ICON_ID, normalizeAppIconId, type AppIconId } from '../../src/shared/settings/app-icons'

test('default Dock artwork and dev/production icons use Cobalt Enamel', () => {
  const cobalt = readFileSync(new URL('../../assets/app-icons/cobalt.png', import.meta.url))
  for (const path of ['../../assets/app-icons/default.png', '../../resources/build/icons/radius-dev.png', '../../resources/build/icons/radius-prod.png']) {
    assert.deepEqual(readFileSync(new URL(path, import.meta.url)), cobalt, path)
  }
})

test('only the four approved blues are choosable; retired preferences remain readable', () => {
  assert.deepEqual(APP_ICON_OPTIONS.map(option => option.id), ['powder', 'cobalt', 'ink', 'glacier'])
  assert.doesNotThrow(() => validateRadiusConfiguration({ appearance: { app_icon: 'blue-medallion' } }))
  assert.equal(buildAppIconOptions('blue-medallion', path => path).some(option => option.selected), false)
})

test('icon snapshots expose the saved selection when it belongs to the approved set', () => {
  for (const selected of [...APP_ICON_OPTIONS.map(option => option.id), 'default', '../unknown', undefined]) {
    const options = buildAppIconOptions(selected, path => `/assets/${path}`)
    assert.equal(options.filter(option => option.selected).length, 1)
    assert.equal(options.find(option => option.selected)?.id, normalizeAppIconId(selected))
    for (const option of options) {
      assert.equal(option.imagePath, `/assets/app-icons/${option.id}.png`)
      assert.deepEqual(option.actionPayload, { type: 'update-preference', key: 'appIcon', value: option.id })
    }
  }
})

test('chosen icons persist across config instances and unknown IDs are rejected', t => {
  const folder = mkdtempSync(join(tmpdir(), 'radius-app-icons-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const path = join(folder, 'config.toml')
  const file = new RadiusConfigFile(path, [])
  file.update([{ path: preferenceConfigPath('appIcon'), value: 'glacier' }])
  assert.equal(new RadiusConfigFile(path, []).read().appearance?.app_icon, 'glacier')
  assert.throws(() => validateRadiusConfiguration({ appearance: { app_icon: '../../icon.png' } }), /bundled app icon/)
  file.update([{ path: preferenceConfigPath('appIcon'), value: 'default' }])
  assert.equal(new RadiusConfigFile(path, []).read().appearance?.app_icon, 'default')
})

test('Dock updates deduplicate successful selections and restore Default', () => {
  const applied: AppIconId[] = []
  const select = createAppIconController({
    load: id => ({ id, isEmpty: () => false }),
    apply: image => applied.push(image.id),
  })
  assert.equal(select('cobalt'), true)
  assert.equal(select('cobalt'), true)
  assert.equal(select('glacier'), true)
  assert.equal(select('default'), true)
  assert.equal(select('invalid'), true)
  assert.deepEqual(applied, ['cobalt', 'glacier', 'cobalt'])
})

test('missing artwork falls back safely and can be retried after it becomes available', () => {
  const applied: AppIconId[] = []
  const missing = new Set<AppIconId>(['ink', DEFAULT_APP_ICON_ID])
  const select = createAppIconController({
    load: id => ({ id, isEmpty: () => missing.has(id) }),
    apply: image => applied.push(image.id),
  })
  assert.equal(select('ink'), false)
  assert.deepEqual(applied, [])
  missing.delete(DEFAULT_APP_ICON_ID)
  assert.equal(select('ink'), false)
  assert.deepEqual(applied, [DEFAULT_APP_ICON_ID])
  missing.delete('ink')
  assert.equal(select('ink'), true)
  assert.deepEqual(applied, [DEFAULT_APP_ICON_ID, 'ink'])
})

test('packaged macOS 26+ keeps the adaptive bundle icon for Cobalt and restores it after alternates', () => {
  const events: string[] = []
  const select = createAppIconController({
    load: id => ({ id, isEmpty: () => false }),
    apply: image => events.push(`apply:${image.id}`),
    usesBundleIcon: id => id === DEFAULT_APP_ICON_ID,
    restoreBundleIcon: () => events.push('restore'),
  })
  assert.equal(select(undefined), true)
  assert.deepEqual(events, [], 'startup with the default icon leaves the bundle icon in place')
  assert.equal(select('glacier'), true)
  assert.equal(select('cobalt'), true)
  assert.equal(select('cobalt'), true)
  assert.deepEqual(events, ['apply:glacier', 'restore'])
})

test('a missing alternate falls back to the adaptive bundle icon and still reports failure', () => {
  const events: string[] = []
  const select = createAppIconController({
    load: id => ({ id, isEmpty: () => id === 'ink' }),
    apply: image => events.push(`apply:${image.id}`),
    usesBundleIcon: id => id === DEFAULT_APP_ICON_ID,
    restoreBundleIcon: () => events.push('restore'),
  })
  assert.equal(select('powder'), true)
  assert.equal(select('ink'), false)
  assert.deepEqual(events, ['apply:powder', 'restore'])
})

test('only packaged macOS 26 and later use the adaptive bundle icon', () => {
  assert.equal(shouldUseAdaptiveBundleIcon({ isPackaged: true, platform: 'darwin', osRelease: '25.0.0' }), true)
  assert.equal(shouldUseAdaptiveBundleIcon({ isPackaged: true, platform: 'darwin', osRelease: '27.2.0' }), true)
  assert.equal(shouldUseAdaptiveBundleIcon({ isPackaged: true, platform: 'darwin', osRelease: '24.6.0' }), false)
  assert.equal(shouldUseAdaptiveBundleIcon({ isPackaged: false, platform: 'darwin', osRelease: '25.0.0' }), false)
  assert.equal(shouldUseAdaptiveBundleIcon({ isPackaged: true, platform: 'linux', osRelease: '25.0.0' }), false)
  assert.equal(shouldUseAdaptiveBundleIcon({ isPackaged: true, platform: 'darwin', osRelease: '' }), false)
})

test('the Icon Composer source and compiled catalog ship together', () => {
  const iconJson = JSON.parse(readFileSync(new URL('../../resources/build/icons/AppIcon.icon/icon.json', import.meta.url), 'utf8'))
  const imageNames = iconJson.groups.flatMap((group: { layers: Array<{ 'image-name': string }> }) => group.layers.map(layer => layer['image-name']))
  assert.deepEqual(imageNames, ['glyph.svg'])
  for (const name of imageNames) {
    assert.ok(readFileSync(new URL(`../../resources/build/icons/AppIcon.icon/Assets/${name}`, import.meta.url)).length > 0, name)
  }
  assert.ok(readFileSync(new URL('../../resources/build/icons/Assets.car', import.meta.url)).length > 1024)
  const builderConfig = readFileSync(new URL('../../electron-builder.yml', import.meta.url), 'utf8')
  assert.match(builderConfig, /CFBundleIconName: AppIcon/)
  assert.match(builderConfig, /from: resources\/build\/icons\/Assets\.car\s+to: Assets\.car/)
})

test('new installs and legacy default preferences select Cobalt Enamel without overwriting explicit choices', () => {
  for (const value of [undefined, null, 'default', 'invalid']) assert.equal(normalizeAppIconId(value), 'cobalt')
  for (const value of ['powder', 'cobalt', 'ink', 'glacier', 'porcelain']) assert.equal(normalizeAppIconId(value), value)
})
