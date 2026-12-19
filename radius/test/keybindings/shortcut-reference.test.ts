import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'
import {
  getShortcut, getDefaultShortcutAccelerator, normalizeAcceleratorForCompare, formatShortcutForDisplay,
  isShortcutEnabledOnPlatform, type BrowserKeybindingsSnapshot,
} from '../../src/shared/shortcuts/contracts'
import { buildShortcutReference } from '../../src/shared/settings/shortcut-reference'
import { validateRadiusConfiguration } from '../../src/main/features/settings/radius-config-file'
import { parse } from 'smol-toml'

test('capture uses a valid isolated custom-binding config', () => {
  const config = parse(readFileSync(new URL('./fixtures/shortcut-reference-config.toml', import.meta.url), 'utf8'))
  assert.doesNotThrow(() => validateRadiusConfiguration(config))
})

test('reference is a remappable main command on Cmd+Shift+/ with a Help menu placement', () => {
  const command = getShortcut('help.shortcuts')!
  assert.equal(command.target, 'main')
  assert.equal(getDefaultShortcutAccelerator(command.id, 'darwin'), 'Command+Shift+/')
  assert.equal(normalizeAcceleratorForCompare(command.accelerator, 'darwin'), 'shift+command+/')
  assert.equal(command.remappable, undefined, 'remappable by default')
  assert.deepEqual(command.menu, { menuId: 'help', order: 10 })
  assert(isShortcutEnabledOnPlatform(command, 'darwin'))
  assert(!isShortcutEnabledOnPlatform(command, 'linux'), 'native Settings is macOS-only')
})

test('reference uses effective custom, alternate and disabled bindings without consulting defaults', () => {
  const snapshot = {
    version: 1, platform: 'darwin',
    commands: [
      { id: 'tabs.new', label: 'My new tab', category: 'tabs', accelerator: 'Command+Alt+T',
        display: '⌥⌘T', defaultAccelerator: 'Command+T', normalizedAlternateAccelerators: ['control+alt+t'] },
      { id: 'custom.dashboard', label: 'My dashboard', category: 'radius', accelerator: 'Command+Alt+K',
        display: '⌥⌘K', normalizedAlternateAccelerators: [] },
      { id: 'tabs.close', label: 'Close Tab', category: 'tabs', accelerator: null, display: null,
        defaultAccelerator: 'Command+W', normalizedAlternateAccelerators: [] },
    ],
  } as unknown as BrowserKeybindingsSnapshot
  const reference = buildShortcutReference(snapshot)
  assert.equal(reference.commands.length, snapshot.commands.length)
  assert.equal(reference.commands[0].display, '⌥⌘T')
  assert.deepEqual(reference.commands[0].alternateDisplays, ['⌃⌥T'])
  assert.equal(reference.commands[1].id, 'custom.dashboard')
  assert.equal(reference.commands[2].display, null)
  assert(reference.categories.some(category => category.id === 'help'))
  const updated = buildShortcutReference({ ...snapshot, commands: [
    { ...snapshot.commands[0], accelerator: 'F8', display: 'F8', normalizedAlternateAccelerators: [] },
  ] })
  assert.equal(updated.commands[0].display, 'F8')
  assert.deepEqual(updated.commands[0].alternateDisplays, [])
  assert.equal(reference.commands[0].display, '⌥⌘T', 'projection does not mutate its source')
})

test('alternate function-key labels match primary bindings after comparison normalization', () => {
  for (const [accelerator, expectedDisplay] of [
    ['F8', 'F8'], ['Shift+F12', '⇧F12'], ['Control+F20', '⌃F20'],
  ]) {
    const normalized = normalizeAcceleratorForCompare(accelerator, 'darwin')!
    const snapshot = {
      version: 1, platform: 'darwin', commands: [{
        ...getShortcut('tabs.new'), accelerator, display: formatShortcutForDisplay(accelerator, 'darwin'),
        normalizedAlternateAccelerators: [normalized],
      }],
    } as BrowserKeybindingsSnapshot
    const command = buildShortcutReference(snapshot).commands[0]
    assert.equal(command.display, expectedDisplay)
    assert.deepEqual(command.alternateDisplays, [expectedDisplay])
    assert.deepEqual(snapshot.commands[0].normalizedAlternateAccelerators, [normalized], 'comparison keys stay unchanged')
  }
})

test('registered main handler opens the live native Shortcuts pane in reference mode', () => {
  const source = ts.createSourceFile('main.ts',
    readFileSync(new URL('../../src/main/index.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true)
  let handler: ts.Expression | undefined
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && node.expression.getText(source) === 'registerBrowserShortcuts') {
      const registration = node.arguments[0] as ts.ObjectLiteralExpression
      const main = registration.properties.find(property => property.name?.getText(source) === 'mainHandlers') as ts.PropertyAssignment
      const entry = (main.initializer as ts.ObjectLiteralExpression).properties.find(
        property => property.name?.getText(source) === "'help.shortcuts'",
      ) as ts.PropertyAssignment
      handler = entry?.initializer
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  assert(handler)
  const executable = ts.transpileModule('return (' + handler.getText(source) + ')', {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText
  const calls: unknown[] = []
  const owner = { id: 7 }
  const run = new Function('openSettingsWindow', 'profileWindowManager', 'focusedBrowserShellWindowForShortcut', executable)(
    (options: unknown) => calls.push(options), { getWindowProfileId: (id: number) => {
      assert.equal(id, 7); return 'test-profile'
    } }, (options: { targetWindow: unknown }) => options.targetWindow,
  )
  run({ targetWindow: owner })
  assert.deepEqual(calls, [{ section: 'shortcuts', shortcutReference: true, profileId: 'test-profile' }])
})
