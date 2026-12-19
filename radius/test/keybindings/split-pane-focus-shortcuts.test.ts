import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  BROWSER_SHORTCUTS,
  formatShortcutForDisplay,
  getDefaultConflictPolicy,
  getDefaultShortcutAccelerator,
  getShortcut,
  isShortcutRemappable,
} from '../../src/shared/shortcuts/contracts.ts'

for (const [id, direction, accelerator, display] of [
  ['tabs.focus-pane-above', 'up', 'Command+Alt+Up', '⌥⌘↑'],
  ['tabs.focus-pane-below', 'down', 'Command+Alt+Down', '⌥⌘↓'],
  ['tabs.focus-previous-pane', 'previous', 'Control+Alt+Left', '⌃⌥←'],
  ['tabs.focus-next-pane', 'next', 'Control+Alt+Right', '⌃⌥→'],
] as const) {
  test(`${id} exposes a remappable Mac shortcut in settings and View`, () => {
    const shortcut = getShortcut(id)!
    assert.equal(getDefaultShortcutAccelerator(id, 'darwin'), accelerator)
    assert.equal(formatShortcutForDisplay(accelerator, 'darwin'), display)
    // Alt+arrows remain browser history navigation on other platforms.
    assert.equal(getDefaultShortcutAccelerator(id, 'win32'), null)
    assert.equal(getDefaultShortcutAccelerator(id, 'linux'), null)
    assert.equal(shortcut.target, 'renderer')
    assert.equal(shortcut.menu?.menuId, 'view')
    assert.equal(shortcut.category, 'tabs')
    assert.equal(isShortcutRemappable(shortcut), true)
    assert.equal(getDefaultConflictPolicy(shortcut), 'radius-first')
    assert.equal(shortcut.alternateAccelerators?.some(key => key === 'Alt+Left' || key === 'Alt+Right') ?? false, false,
      'Option alone must not remain bound as an alternate')
    assert.equal(BROWSER_SHORTCUTS.filter(entry =>
      getDefaultShortcutAccelerator(entry.id, 'darwin') === accelerator).length, 1)
  })

  test(`${id} routes to the live window service rather than a captured active tab`, () => {
    const source = readFileSync(new URL('../../src/renderer/features/tabs/context/tabs-context.tsx', import.meta.url), 'utf8')
    assert.ok(source.includes(`useBrowserShortcut('${id}', () => {\n    void rendererTabContentRuntimeService.focusAdjacentSplitPane('${direction}')`))
  })
}
