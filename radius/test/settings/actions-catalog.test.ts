import assert from 'node:assert/strict'
import test from 'node:test'
import { actionDisabledReason, buildActionCatalog, selectedActionId, type ActionContext } from '../../src/shared/actions/catalog'
import { BROWSER_SHORTCUTS, type BrowserKeybindingsSnapshot } from '../../src/shared/shortcuts/contracts'
import { DEFAULT_PINNED_ACTIONS } from '../../src/shared/actions/contracts'

const bindings: BrowserKeybindingsSnapshot = { version: 1, platform: 'darwin', commands: BROWSER_SHORTCUTS.map(command => ({
  ...command, defaultAccelerator: command.accelerator, display: 'configured key', defaultDisplay: null,
  normalizedAccelerator: null, normalizedAlternateAccelerators: [], remappable: true,
  conflictPolicy: 'radius-first', defaultConflictPolicy: 'radius-first', conflicts: [],
})) }
const context: ActionContext = {
  hasTab: true, hasGroup: true, hasProject: true, isChat: true, isNewChat: true,
  profileCount: 2, tabCount: 3, tabSlotCount: 3, activeTabIndex: 1,
  canGoBack: true, canGoForward: true, isLoading: true, canBookmark: true,
  canOpenHistory: true, isPrivate: false, hasRecentlyClosed: true,
}

test('Actions use shared labels and shortcuts, honor overrides, and order pins before recents', () => {
  const rows = buildActionCatalog('prompt', { pinned: ['tabs.next'], overrides: {
    'tabs.next': { label: 'Next document', keywords: ['forward'] }, 'tabs.previous': { visible: false },
  } }, bindings, context, ['tabs.close'])
  assert.deepEqual(rows.slice(0, 2).map(row => row.actionId), ['tabs.next', 'tabs.close'])
  assert.equal(rows[0].title, 'Next document')
  assert.equal(rows[0].affordance, 'configured key')
  assert.deepEqual(rows[0].actionKeywords, ['forward'])
  assert.ok(rows.every(row => !('subtitle' in row)), 'Actions are title-only, including disabled actions')
  assert.ok(!rows.some(row => row.actionId === 'tabs.previous' || row.actionId === 'actions.open'))
  assert.equal(selectedActionId(rows, 'prompt:command:tabs.next'), 'tabs.next')
  assert.equal(selectedActionId(rows, 'stale:command:tabs.next'), null)
})

test('default actions prioritize tab recovery/navigation and Radius creation over developer recents', () => {
  const rows = buildActionCatalog('prompt', {}, bindings, context, ['dev-tools.toggle'])
  assert.deepEqual(rows.slice(0, DEFAULT_PINNED_ACTIONS.length).map(row => row.actionId), DEFAULT_PINNED_ACTIONS)
  assert.deepEqual(rows.slice(0, 8).map(row => row.title), [
    'Close Tab', 'Reopen Closed Tab', 'Next Tab', 'Previous Tab',
    'Add Left Split', 'Add Right Split', 'New Chat', 'New Terminal',
  ])
  const customOrder = buildActionCatalog('prompt', { pinned: ['help.contact'] }, bindings, context)
  assert.equal(customOrder[0].actionId, 'help.contact', 'user-defined ordering remains authoritative')
})

test('Copy Branch Name is absent from Actions even when pinned, recent, or explicitly visible', () => {
  for (const configuration of [{}, {
    pinned: ['chat.copy-branch'],
    overrides: { 'chat.copy-branch': { visible: true } },
  }]) {
    const rows = buildActionCatalog('prompt', configuration, bindings, context, ['chat.copy-branch'])
    assert.ok(!rows.some(row => row.actionId === 'chat.copy-branch'))
    assert.equal(selectedActionId(rows, 'prompt:command:chat.copy-branch'), null)
  }
})

test('the retired terminal toggle never appears as an action or owns a shortcut', () => {
  const rows = buildActionCatalog('prompt', { pinned: ['terminal.toggle'] }, bindings, context, ['terminal.toggle'])
  assert.ok(!rows.some(row => row.actionId === 'terminal.toggle'))
  assert.equal(rows.filter(row => row.actionId === 'terminal.split-down').length, 1)
  assert.equal(selectedActionId(rows, 'prompt:command:terminal.toggle'), null)
})

test('unavailable contexts hide commands and cannot resolve to executable selections', () => {
  const unavailable = { ...context, hasTab: false, hasGroup: false, hasProject: false, isChat: false }
  const rows = buildActionCatalog('prompt', {}, bindings, unavailable)
  for (const id of ['tabs.close', 'tabs.new-in-active-group', 'profiles.switch-3']) {
    assert.ok(actionDisabledReason(id, unavailable), id)
    assert.ok(!rows.some(row => row.actionId === id), id)
    assert.equal(selectedActionId(rows, `prompt:command:${id}`), null)
  }
})

test('pane navigation remains available in its direction with a single Space', () => {
  const splitNavigation = { panes: [{ id: 'left', tabId: 9 }, { id: 'right', tabId: 3 }], activeTabId: 9 }
  const oneSpace = { ...context, spaceCount: 1, splitNavigation }
  assert.equal(actionDisabledReason('spaces.next', oneSpace), undefined)
  assert.ok(actionDisabledReason('spaces.previous', oneSpace))
})

test('all contextual filters win over pins, recents and explicit visibility', () => {
  const cases: Array<[string, Partial<ActionContext>]> = [
    ['spaces.next', { profileCount: 1 }], ['spaces.previous', { profileCount: 0 }],
    ['spaces.next', { isPrivate: true }], ['spaces.previous', { isPrivate: true }],
    ['profiles.switch-1', { profileCount: 0 }],
    ['profiles.switch-3', { profileCount: 2 }],
    ['tabs.select-4', { tabSlotCount: 3 }],
    ['tabs.select-9', { tabSlotCount: 0 }],
    ['tabs.next', { tabSlotCount: 1 }], ['tabs.previous', { tabSlotCount: 1 }],
    ['tabs.move-left', { activeTabIndex: 0 }], ['tabs.move-right', { activeTabIndex: 2 }],
    ['tabs.new-in-active-group', { hasGroup: false }], ['worktrees.new', { hasProject: false }],
    ['chat.attach-project', { isNewChat: false, isChat: true }],
    ['chat.focus-composer', { isChat: false }],
    ['nav.back', { canGoBack: false }], ['nav.forward', { canGoForward: false }],
    ['nav.stop', { isLoading: false }], ['bookmark.toggle', { canBookmark: false }],
    ['history.open', { canOpenHistory: false }], ['theme.toggle', { isPrivate: true }],
    ['tabs.reopen-closed', { hasRecentlyClosed: false }], ['tabs.reopen-closed', { isPrivate: true }],
    ...['tabs.close', 'tabs.reload', 'tabs.reload-bypass-cache', 'tabs.split', 'tabs.split-left',
      'tabs.split-right', 'chat.split-with-page', 'chat.attach-project', 'chat.focus-composer', 'terminal.split-down',
      'page.find', 'page.find-next', 'page.find-prev', 'page.zoom-in', 'page.zoom-out',
      'page.zoom-reset', 'dev-tools.toggle', 'address-bar.focus'].map(id => [id, { hasTab: false }] as [string, Partial<ActionContext>]),
  ]
  for (const [id, overrides] of cases) {
    const config = { pinned: [id], overrides: { [id]: { visible: true } } }
    const rows = buildActionCatalog('prompt', config, bindings, { ...context, ...overrides }, [id])
    assert.ok(!rows.some(row => row.actionId === id), id)
    assert.equal(selectedActionId(rows, `prompt:command:${id}`), null, id)
    const available = buildActionCatalog('prompt', config, bindings, context, [id])
    if (!id.startsWith('profiles.switch-3') && id !== 'tabs.select-4') {
      assert.ok(available.some(row => row.actionId === id), `${id} returns when available`)
    }
  }
})

test('Search Tabs is a nested action available even in an empty window, retaining configured labels and shortcuts', () => {
  const rows = buildActionCatalog('prompt', { overrides: { 'tabs.search': { label: 'Find a Tab' } } }, bindings,
    { ...context, hasTab: false, tabCount: 0 })
  const search = rows.find(row => row.actionId === 'tabs.search')
  assert.equal(search?.title, 'Find a Tab')
  assert.equal(search?.subaction?.id, 'tabs')
  assert.equal(search?.allowedToBeDefaultMatch, true)
})

test('numbered profiles and native tab slots have real targets; Cmd+9 selects the last even with fewer than nine', () => {
  for (const count of [0, 1, 2, 8, 9, 12]) {
    const rows = buildActionCatalog('prompt', {}, bindings, { ...context, profileCount: count, tabSlotCount: count })
    const ids = new Set(rows.map(row => row.actionId))
    for (let number = 1; number <= 9; number++) {
      assert.equal(ids.has(`profiles.switch-${number}`), number <= count)
      assert.equal(ids.has(`tabs.select-${number}`), number === 9 ? count > 0 : number <= count)
    }
  }
})

test('commands without handlers and platform-specific commands stay hidden; unbound executable commands stay available', () => {
  const availableRendererCommands = new Set(['tabs.next', 'terminal.new'] as const)
  const rows = buildActionCatalog('prompt', { pinned: ['nav.stop'] }, bindings, { ...context, availableRendererCommands })
  const ids = new Set(rows.map(row => row.actionId))
  assert.ok(!ids.has('nav.stop'))
  assert.ok(!ids.has('bookmark.toggle'))
  assert.ok(!ids.has('app.close-window'), 'macOS does not have this command')
  assert.ok(ids.has('app.open-config'), 'Main handlers do not need a renderer registration')
  assert.ok(ids.has('tabs.next'))
  assert.ok(ids.has('terminal.new'), 'An unbound action is not an unavailable action')
  assert.ok(rows.every(row => !row.actionDisabledReason && row.allowedToBeDefaultMatch))
})

test('custom current-tab URLs require a tab; new-tab actions remain available in an empty window', () => {
  const custom = ['current-tab', 'new-tab'].map(target => ({ id: `custom.${target}` as const,
    label: target, command: 'browser.open-url' as const, args: { url: 'https://example.com', target: target as 'current-tab' | 'new-tab' } }))
  const withCustom = { ...bindings, commands: [...bindings.commands, ...custom.map(action => ({ ...bindings.commands[0], id: action.id, target: 'renderer' as const }))] }
  const rows = buildActionCatalog('prompt', { custom }, withCustom, { ...context, hasTab: false })
  assert.ok(!rows.some(row => row.actionId === 'custom.current-tab'))
  assert.ok(rows.some(row => row.actionId === 'custom.new-tab'))
  assert.ok(!buildActionCatalog('prompt', {}, withCustom, context).some(row => row.actionId?.startsWith('custom.')), 'Deleted custom definitions cannot linger in a stale keybinding snapshot')
})

test('New Worktree is hidden without an active project group, even when pinned, recent, or explicitly visible', () => {
  for (const unavailable of [
    { ...context, hasTab: false },
    { ...context, hasGroup: false },
    { ...context, hasProject: false },
    { ...context, hasTab: false, hasGroup: false, hasProject: false },
  ]) {
    for (const configuration of [{}, {
      pinned: ['worktrees.new'], overrides: { 'worktrees.new': { visible: true } },
    }]) {
      const rows = buildActionCatalog('prompt', configuration, bindings, unavailable, ['worktrees.new'])
      assert.ok(!rows.some(row => row.actionId === 'worktrees.new'))
      assert.equal(selectedActionId(rows, 'prompt:command:worktrees.new'), null)
    }
  }
})

test('New Worktree returns in project context, keeps its configured shortcut, and honors explicit hiding', () => {
  const configuration = { pinned: ['worktrees.new'], overrides: { 'worktrees.new': { label: 'Create Worktree' } } }
  const rows = buildActionCatalog('prompt', configuration, bindings, context)
  assert.equal(rows[0].actionId, 'worktrees.new')
  assert.equal(rows[0].title, 'Create Worktree')
  assert.equal(rows[0].affordance, 'configured key')
  assert.equal(rows[0].actionDisabledReason, undefined)
  assert.equal(selectedActionId(rows, rows[0].id), 'worktrees.new')
  const withoutProject = buildActionCatalog('prompt', configuration, bindings, { ...context, hasProject: false })
  assert.equal(selectedActionId(withoutProject, rows[0].id), null, 'A stale menu selection cannot execute')
  const hidden = buildActionCatalog('prompt', { overrides: { 'worktrees.new': { visible: false } } }, bindings, context)
  assert.ok(!hidden.some(row => row.actionId === 'worktrees.new'))
})
