import assert from 'node:assert/strict'
import test from 'node:test'

import type { NativeBrowserShellTabsSourceSnapshot } from '../../src/renderer/features/native-shell/native-browser-shell-tabs-source.ts'
import { RendererBrowserShortcutRegistry } from '../../src/renderer/lib/shortcuts/renderer-browser-shortcut-registry.ts'
import { RendererNativeBrowserShortcutService } from '../../src/renderer/lib/shortcuts/renderer-native-browser-shortcut-service.ts'
import { RendererBrowserShortcutTransport } from '../../src/renderer/lib/shortcuts/renderer-browser-shortcut-transport.ts'
import type { WebsiteKeybindingEventDetail } from '../../src/renderer/lib/shortcuts/keybindings-state.ts'
import { FOCUSED_NEWTAB_URL } from '../../src/shared/internal-pages/urls'
import { hasInitialChatComposerFocus } from '../../src/shared/chat/chat-url'
import { getShortcut, type BrowserShortcutSnapshotEntry, type BrowserShortcutTriggerEvent } from '../../src/shared/shortcuts/contracts.ts'

test('native browser shortcuts resolve the latest exact tab target outside React', async () => {
  const registry = new RendererBrowserShortcutRegistry()
  const calls: Array<{ action: string; value?: unknown }> = []
  let activeTabId: number | null = 7
  const snapshot = {
    get activeTabId() { return activeTabId },
    tabs: [],
    tabSlots: [],
    addTab: async (url?: string) => {
      calls.push({ action: 'add-tab', value: url })
      return 10
    },
    goBack: (options?: { tabId?: number | null }) => {
      calls.push({ action: 'back', value: options?.tabId })
    },
    goForward: (options?: { tabId?: number | null }) => {
      calls.push({ action: 'forward', value: options?.tabId })
    },
    reload: (options?: { bypassCache?: boolean; tabId?: number | null }) => {
      calls.push({ action: options?.bypassCache ? 'reload-bypass' : 'reload', value: options?.tabId })
    },
    restoreLastRecentlyClosedEntry: async () => {
      calls.push({ action: 'reopen' })
      return true
    },
  } as NativeBrowserShellTabsSourceSnapshot
  const findCommands: string[] = []
  const focusedTabIds: number[] = []
  const failures: string[] = []
  const service = new RendererNativeBrowserShortcutService(
    registry,
    { runCommand: (command) => { findCommands.push(command) } },
    { requestFocus: (tabId) => {
      focusedTabIds.push(tabId)
      return { id: 1, targetTabId: tabId }
    } },
    {
      openNewTabSearch: async () => { calls.push({ action: 'open-new-tab-search' }); return true },
      reportFailure: (operation) => { failures.push(operation) },
    },
  )

  service.update({ getSnapshot: () => snapshot })
  registry.get('nav.back')?.()
  registry.get('nav.forward')?.()
  registry.get('tabs.reload')?.()
  registry.get('tabs.reload-bypass-cache')?.()
  registry.get('address-bar.focus')?.()
  registry.get('page.find')?.()
  registry.get('page.find-next')?.()
  registry.get('page.find-prev')?.()
  registry.get('history.open')?.()
  registry.get('tabs.reopen-closed')?.()
  await Promise.resolve()

  assert.deepEqual(calls, [
    { action: 'back', value: 7 },
    { action: 'forward', value: 7 },
    { action: 'reload', value: 7 },
    { action: 'reload-bypass', value: 7 },
    { action: 'add-tab', value: 'chrome://history' },
    { action: 'reopen' },
  ])
  assert.deepEqual(focusedTabIds, [7])
  assert.deepEqual(findCommands, ['open', 'next', 'previous'])
  assert.deepEqual(failures, [])

  activeTabId = null
  registry.get('nav.back')?.()
  registry.get('tabs.reload')?.()
  registry.get('address-bar.focus')?.()
  assert.equal(calls.length, 7)
  assert.deepEqual(calls[6], { action: 'open-new-tab-search' })
  assert.deepEqual(focusedTabIds, [7])

  service.stop()
  assert.equal(registry.get('nav.back'), undefined)
  assert.equal(registry.get('chat.toggle-side-panel'), undefined)
  assert.equal(registry.get('page.find'), undefined)
  assert.equal(registry.get('tabs.reopen-closed'), undefined)
})

test('native browser shortcut service retargets without re-registering handlers', () => {
  const registry = new RendererBrowserShortcutRegistry()
  const calls: number[] = []
  const makeSource = (tabId: number) => ({
    getSnapshot: () => ({
      activeTabId: tabId,
      goBack: (options?: { tabId?: number | null }) => {
        calls.push(options?.tabId ?? -1)
      },
    } as NativeBrowserShellTabsSourceSnapshot),
  })
  const service = new RendererNativeBrowserShortcutService(
    registry,
    { runCommand: () => {} },
    { requestFocus: (tabId) => ({ id: 1, targetTabId: tabId }) },
    { openNewTabSearch: async () => false, reportFailure: () => {} },
  )

  service.update(makeSource(2))
  registry.get('nav.back')?.()
  service.update(makeSource(9))
  registry.get('nav.back')?.()

  assert.deepEqual(calls, [2, 9])
})

function splitRightFixture() {
  const registry = new RendererBrowserShortcutRegistry()
  const calls: unknown[][] = []
  const failures: unknown[][] = []
  let current = {
    activeTabId: 7,
    tabs: [
      { tabId: 3, url: 'radius://chat/?id=left', highlighted: true },
      { tabId: 7, url: 'radius://terminal/', highlighted: true },
    ],
    splitTabWithNewTab: async (...args: unknown[]) => { calls.push(args); return 21 },
    splitTabWithUrl: async (...args: unknown[]) => { calls.push(args); return 21 },
    focusAdjacentSplitPane: async (...args: unknown[]) => { calls.push(args) },
  } as NativeBrowserShellTabsSourceSnapshot
  const service = new RendererNativeBrowserShortcutService(
    registry,
    { runCommand: () => { throw new Error('unexpected find') } },
    { requestFocus: () => { throw new Error('do not refocus the source') } },
    {
      openNewTabSearch: async () => { throw new Error('unexpected new-tab search') },
      reportFailure: (...args) => { failures.push(args) },
    },
  )
  service.update({ getSnapshot: () => current })
  return {
    registry, service, calls, failures,
    update: (patch: Partial<NativeBrowserShellTabsSourceSnapshot>) => { current = { ...current, ...patch } },
  }
}

for (const [id, direction, accelerator] of [
  ['tabs.focus-pane-above', 'up', 'Command+Alt+Up'],
  ['tabs.focus-pane-below', 'down', 'Command+Alt+Down'],
  ['tabs.focus-previous-pane', 'previous', 'Control+Alt+Left'],
  ['tabs.focus-next-pane', 'next', 'Control+Alt+Right'],
] as const) {
  test(`${accelerator} reaches native pane focus once even when the page also forwards the key`, async () => {
    const fixture = splitRightFixture()
    let main!: (event: BrowserShortcutTriggerEvent) => void
    let page!: (event: WebsiteKeybindingEventDetail) => void
    const scheduled: Array<() => void> = []
    fixture.registry.register(id, {}, () => assert.fail('native mode must not use the React fallback'), 'feature')
    const transport = new RendererBrowserShortcutTransport(fixture.registry, {
      addWebsiteKeybindingListener: listener => { page = listener; return () => {} },
      onBrowserShortcut: listener => { main = listener; return () => {} },
      dispatchUnhandled: () => assert.fail('unhandled pane focus'), now: () => 100,
      schedule: callback => { scheduled.push(callback) }, confirmWebsiteConflict: () => false,
      setKeybindingConflictPolicy: async () => {}, runBrowserShortcut: async () => assert.fail('loop'),
    }, { ensureSubscription: () => {}, findWebsiteEntry: () => ({
      ...getShortcut(id)!, conflictPolicy: 'radius-first',
    } as BrowserShortcutSnapshotEntry) })
    transport.start()
    page({ accelerator, defaultPrevented: true })
    main({ id })
    scheduled.splice(0).forEach(callback => callback())
    await Promise.resolve()
    assert.deepEqual(fixture.calls, [[direction]])

    const error = new Error('native pane activation failed')
    fixture.update({ focusAdjacentSplitPane: async () => { throw error } })
    main({ id })
    await Promise.resolve()
    assert.deepEqual(fixture.failures, [[id, error]])
    const run = fixture.registry.get(id)!
    fixture.service.stop()
    run()
    assert.deepEqual(fixture.calls, [[direction]], 'Released native owners do not keep acting')
    transport.dispose()
  })
}

for (const [shortcutId, direction, accelerator] of [
  ['tabs.split-right', 'right', 'Command+D'],
  ['tabs.split-down', 'down', 'Command+Shift+D'],
] as const) {
  const destination = direction === 'right' ? [FOCUSED_NEWTAB_URL] : []
  test(`${direction} split uses the latest singular active pane`, async () => {
    if (direction === 'right') assert.ok(hasInitialChatComposerFocus(FOCUSED_NEWTAB_URL))
    const fixture = splitRightFixture()
    const run = fixture.registry.get(shortcutId)!
    assert.equal(typeof run, 'function')
    run()
    fixture.update({ activeTabId: 3 })
    run()
    await Promise.resolve()
    assert.deepEqual(fixture.calls, [
      [...destination, direction, { anchorTabId: 7 }],
      [...destination, direction, { anchorTabId: 3 }],
    ])
    assert.deepEqual(fixture.failures, [])
    fixture.service.stop()
    assert.equal(fixture.registry.get(shortcutId), undefined)
    run()
    assert.equal(fixture.calls.length, 2)
  })

  test(`${direction} split ignores missing anchors and reports native rejection without fallback creation`, async () => {
    const fixture = splitRightFixture()
    const run = fixture.registry.get(shortcutId)!
    for (const activeTabId of [null, 999]) {
      fixture.update({ activeTabId })
      run()
    }
    assert.deepEqual(fixture.calls, [])
    const rejection = new Error('native rejected split')
    fixture.update({ activeTabId: 7, [direction === 'right' ? 'splitTabWithUrl' : 'splitTabWithNewTab']: async () => { throw rejection } })
    run()
    await Promise.resolve()
    assert.deepEqual(fixture.failures, [[shortcutId, rejection]])
    fixture.service.stop()
  })

  test(`${accelerator} creates only one split when main and the focused page both report the keypress`, async () => {
    const fixture = splitRightFixture()
    let main: (event: BrowserShortcutTriggerEvent) => void = () => {}
    let page: (event: WebsiteKeybindingEventDetail) => void = () => {}
    const scheduled: Array<() => void> = []
    let now = 100
    let legacyCalls = 0
    const release = fixture.registry.register(shortcutId, {}, () => { legacyCalls += 1 }, 'feature')
    const entry = {
      ...getShortcut(shortcutId)!, normalizedAccelerator: accelerator,
      conflictPolicy: 'radius-first', normalizedAlternateAccelerators: [],
    } as BrowserShortcutSnapshotEntry
    const transport = new RendererBrowserShortcutTransport(fixture.registry, {
      addWebsiteKeybindingListener: listener => { page = listener; return () => {} },
      onBrowserShortcut: listener => { main = listener; return () => {} },
      dispatchUnhandled: () => { throw new Error('unhandled shortcut') }, now: () => now,
      schedule: callback => { scheduled.push(callback) }, confirmWebsiteConflict: () => false,
      setKeybindingConflictPolicy: async () => {}, runBrowserShortcut: async () => { throw new Error('loop') },
    }, { ensureSubscription: () => {}, findWebsiteEntry: candidate => candidate === accelerator ? entry : null })
    transport.start()
    page({ accelerator, defaultPrevented: true })
    main({ id: shortcutId })
    scheduled.splice(0).forEach(callback => callback())
    await Promise.resolve()
    assert.deepEqual(fixture.calls, [[...destination, direction, { anchorTabId: 7 }]])
    now += 1000
    page({ accelerator, defaultPrevented: true })
    main({ id: shortcutId, handledByMain: true })
    scheduled.splice(0).forEach(callback => callback())
    assert.equal(fixture.calls.length, 1, 'a main-owned split must never create a second pane in the renderer')
    assert.equal(legacyCalls, 0)
    assert.deepEqual(fixture.failures, [])
    transport.dispose()
    release()
    fixture.service.stop()
  })

}
