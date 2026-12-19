import assert from 'node:assert/strict'
import test from 'node:test'

import { t } from '../../src/shared/i18n'
import { loadSourceDeclarations } from '../helpers/source-declarations'

// Runs the real bookmark and bookmarks-bar context menus against a fake
// Electron Menu that records the template and lets the test click an item or
// dismiss the menu.

type Item = { label?: string; type?: string; checked?: boolean; submenu?: Item[]; click?: () => void }

function menus() {
  const shown: Array<{ template: Item[]; popup: { window: unknown; x: number; y: number; callback: () => void } }> = []
  const Menu = {
    buildFromTemplate: (template: Item[]) => {
      const entry = { template, popup: undefined as never }
      shown.push(entry)
      return { popup: (options: never) => { entry.popup = options } }
    },
  }
  const api = loadSourceDeclarations('src/main/features/bookmarks/bookmark-overflow-menu.ts', [
    'showBookmarkContextMenuAt', 'normalizeBookmarkBarVisibility', 'showBookmarkBarContextMenuAt',
  ], { Menu, t })
  return { api, shown }
}

const labels = (items: Item[]): unknown[] => items.map(item => (item.type === 'separator'
  ? '---'
  : item.submenu ? { [item.label!]: labels(item.submenu) } : item.label))

const find = (items: Item[], ...path: string[]): Item => {
  const [head, ...rest] = path
  const item = items.find(candidate => candidate.label === head)
  assert.ok(item, `menu item ${head}`)
  return rest.length ? find(item.submenu!, ...rest) : item
}

test('bookmark context menu offers rename, address edit, move, delete and manage', async () => {
  const { api, shown } = menus()
  const window = { id: 1 }
  const result = api.showBookmarkContextMenuAt(window, 40, 12, 'bookmark')
  const { template, popup } = shown[0]
  assert.deepEqual(labels(template), [
    'Rename...', 'Edit Address...', { 'Move To': ['Other Bookmarks', '---', 'New Folder...'] }, '---', 'Delete', '---', 'Manage Bookmarks...',
  ])
  assert.deepEqual([popup.window, popup.x, popup.y], [window, 40, 12], 'menu opens where the user right-clicked')
  find(template, 'Edit Address...').click!()
  assert.deepEqual(await result, { action: 'edit-address' })
})

test('folder context menu has no address to edit, and each item reports its action', async () => {
  const { api, shown } = menus()
  void api.showBookmarkContextMenuAt({}, 0, 0, 'folder')
  assert.equal(shown[0].template.some(item => item.label === 'Edit Address...'), false)

  const expected: Array<[string[], string]> = [
    [['Rename...'], 'rename'],
    [['Move To', 'Other Bookmarks'], 'move-to-other-bookmarks'],
    [['Move To', 'New Folder...'], 'new-folder'],
    [['Delete'], 'delete'],
    [['Manage Bookmarks...'], 'manage-bookmarks'],
  ]
  for (const [path, action] of expected) {
    const run = menus()
    const result = run.api.showBookmarkContextMenuAt({}, 0, 0)
    find(run.shown[0].template, ...path).click!()
    assert.deepEqual(await result, { action }, path.join(' > '))
  }
})

test('dismissing a bookmark context menu reports no action', async () => {
  const { api, shown } = menus()
  const result = api.showBookmarkContextMenuAt({}, 0, 0)
  shown[0].popup.callback()
  assert.deepEqual(await result, { action: null })
})

test('bookmarks bar menu shows the current visibility and changes it', async () => {
  const { api, shown } = menus()
  const result = api.showBookmarkBarContextMenuAt({}, 5, 6, 'always')
  const { template } = shown[0]
  assert.deepEqual(labels(template), [
    'New Folder...', 'Manage Bookmarks...', '---', { 'Show Bookmarks Bar': ['Always', 'On New Tab Only', 'Never'] },
  ])
  const options = find(template, 'Show Bookmarks Bar').submenu!
  assert.deepEqual(options.map(option => [option.type, option.checked]), [['radio', true], ['radio', false], ['radio', false]])
  find(template, 'Show Bookmarks Bar', 'Never').click!()
  assert.deepEqual(await result, { action: null, visibility: 'never' })
})

test('bookmarks bar menu treats unknown visibility as On New Tab Only and reports its actions', async () => {
  const { api, shown } = menus()
  void api.showBookmarkBarContextMenuAt({}, 0, 0, 'sometimes')
  const checked = find(shown[0].template, 'Show Bookmarks Bar').submenu!.filter(option => option.checked)
  assert.deepEqual(checked.map(option => option.label), ['On New Tab Only'])

  for (const [label, action] of [['New Folder...', 'new-folder'], ['Manage Bookmarks...', 'manage-bookmarks']]) {
    const run = menus()
    const result = run.api.showBookmarkBarContextMenuAt({}, 0, 0, 'newtab')
    find(run.shown[0].template, label).click!()
    assert.deepEqual(await result, { action, visibility: null })
  }

  const dismissed = menus()
  const result = dismissed.api.showBookmarkBarContextMenuAt({}, 0, 0, 'newtab')
  dismissed.shown[0].popup.callback()
  assert.deepEqual(await result, { action: null, visibility: null })
})
