import assert from 'node:assert/strict'
import test from 'node:test'

import {
  invokeRadiusCoreBrowserShellPath,
  subscribeRadiusCoreBrowserShellPath,
} from '../../src/renderer/features/radius-core-surfaces/host-api-dispatch.ts'

type CurrentWindowState = ElectronWebContentsObservedState & { id: number }

type HarnessCall = {
  method: string
  ids?: number[]
  id?: number
  value?: unknown
  options?: unknown
}

function installFakeWindow(value: unknown): () => void {
  const previousWindow = (globalThis as typeof globalThis & { window?: unknown }).window
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value,
  })
  return () => {
    if (previousWindow === undefined) {
      Reflect.deleteProperty(globalThis, 'window')
      return
    }
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: previousWindow,
    })
  }
}

function createRadiusCoreTabsHarness() {
  let revision = 1
  let layoutRevision = 1
  let nextWebContentsId = 4
  let nextBrowserTabId = 104
  let nextGroupId = 50
  const calls: HarnessCall[] = []
  const nativeBrowserCalls: string[] = []
  const handles = new Map<number, ElectronWebContents>()
  const states: CurrentWindowState[] = [
    {
      browserTabId: 101,
      browserWindowId: 1,
      groupId: -1,
      highlighted: true,
      id: 1,
      pinned: false,
      title: 'One',
      url: 'https://one.test/',
    },
    {
      browserTabId: 102,
      browserWindowId: 1,
      groupId: -1,
      highlighted: false,
      id: 2,
      pinned: false,
      title: 'Two',
      url: 'https://two.test/',
    },
    {
      browserTabId: 103,
      browserWindowId: 1,
      groupId: -1,
      highlighted: false,
      id: 3,
      pinned: false,
      title: 'Three',
      url: 'https://three.test/',
    },
  ]
  const groups: BrowserShellElectronWebContentsTabGroup[] = []

  function bump(): void {
    revision += 1
    layoutRevision += 1
  }

  function stateByWebContentsId(id: number): CurrentWindowState | undefined {
    return states.find((state) => state.id === id)
  }

  function handleForState(state: CurrentWindowState): ElectronWebContents {
    const existing = handles.get(state.id)
    if (existing) return existing
    const handle = {
      get browserTabId() {
        return state.browserTabId
      },
      get browserWindowId() {
        return state.browserWindowId
      },
      canGoBack: true,
      canGoForward: true,
      destroy() {},
      dispatchEvent: () => true,
      get groupId() {
        return state.groupId
      },
      goBack() {
        calls.push({ id: state.id, method: 'goBack' })
      },
      goForward() {
        calls.push({ id: state.id, method: 'goForward' })
      },
      get highlighted() {
        return state.highlighted
      },
      id: state.id,
      isDestroyed: false,
      loadURL(url: string) {
        calls.push({ id: state.id, method: 'loadURL', value: url })
        state.url = url
      },
      loading: false,
      observeState() {
        return () => {}
      },
      get pinned() {
        return state.pinned
      },
      reload(options?: { ignoreCache?: boolean }) {
        calls.push({ id: state.id, method: 'reload', options })
      },
      removeEventListener() {},
      setAudioMuted(value: boolean) {
        calls.push({ id: state.id, method: 'setAudioMuted', value })
        state.muted = value
      },
      setAutoDiscardable(value: boolean) {
        calls.push({ id: state.id, method: 'setAutoDiscardable', value })
        state.autoDiscardable = value
        return true
      },
      setFrozen(value: boolean) {
        calls.push({ id: state.id, method: 'setFrozen', value })
        state.frozen = value
        return true
      },
      setHighlighted(value: boolean) {
        calls.push({ id: state.id, method: 'setHighlighted', value })
        if (value) states.forEach((candidate) => {
          candidate.highlighted = candidate.id === state.id
        })
        else state.highlighted = false
        return true
      },
      stop() {
        calls.push({ id: state.id, method: 'stop' })
      },
      get title() {
        return state.title ?? ''
      },
      get url() {
        return state.url ?? ''
      },
    } as unknown as ElectronWebContents
    handles.set(state.id, handle)
    return handle
  }

  function snapshot(): BrowserShellElectronWebContentsCurrentWindowSnapshot {
    return {
      groups: groups.map((group) => ({ ...group })),
      handles: states.map((state) => handleForState(state)),
      ids: states.map((state) => state.id),
      membershipComplete: true,
      layout: {
        activeSlotId: null,
        focusedCellId: null,
        slots: [],
      },
      layoutRevision,
      revision,
      states: states.map((state) => ({ ...state })),
      validation: { issues: [], valid: true },
    }
  }

  function insertStateAfter(sourceId: number, next: CurrentWindowState): void {
    const sourceIndex = states.findIndex((state) => state.id === sourceId)
    states.splice(sourceIndex + 1, 0, next)
  }

  function groupById(groupId: number): BrowserShellElectronWebContentsTabGroup {
    let group = groups.find((candidate) => candidate.groupId === groupId)
    if (!group) {
      group = {
        collapsed: false,
        color: 'grey',
        groupId,
        id: groupId,
        shared: false,
        title: '',
        windowId: 1,
      }
      groups.push(group)
    }
    return group
  }

  const webContents = {
    closeTabs: async (tabs: readonly ElectronWebContents[]) => {
      const ids = tabs.map((tab) => tab.id)
      calls.push({ ids, method: 'closeTabs' })
      ids.forEach((id) => {
        const index = states.findIndex((state) => state.id === id)
        if (index >= 0) states.splice(index, 1)
      })
      bump()
      return {
        acceptedLayoutRevision: layoutRevision,
        acceptedRevision: revision,
        blockedTabIds: [],
        closedTabIds: ids,
        results: Object.fromEntries(ids.map((id) => [id, { closed: true }])),
        snapshot: snapshot(),
      }
    },
    duplicateTab: (source: ElectronWebContents) => {
      calls.push({ id: source.id, method: 'duplicateTab' })
      const sourceState = stateByWebContentsId(source.id)
      assert.ok(sourceState)
      const duplicate: CurrentWindowState = {
        ...sourceState,
        browserTabId: nextBrowserTabId,
        highlighted: true,
        id: nextWebContentsId,
        title: `${sourceState.title ?? ''} Copy`,
      }
      nextBrowserTabId += 1
      nextWebContentsId += 1
      states.forEach((state) => {
        state.highlighted = false
      })
      insertStateAfter(source.id, duplicate)
      bump()
      return handleForState(duplicate)
    },
    fromId: (id: number) => {
      const state = stateByWebContentsId(id)
      return state ? handleForState(state) : null
    },
    getAll: () => states.map((state) => handleForState(state)),
    getCurrentWindowSnapshot: () => snapshot(),
    groupTabs: (
      tabs: readonly ElectronWebContents[],
      options: BrowserShellElectronWebContentsTabGroupOptions = {},
    ) => {
      const ids = tabs.map((tab) => tab.id)
      calls.push({ ids, method: 'groupTabs', options })
      const groupId = options.groupId ?? nextGroupId
      if (options.groupId === undefined) nextGroupId += 1
      const group = groupById(groupId)
      if (typeof options.title === 'string') group.title = options.title
      if (typeof options.color === 'string') group.color = options.color
      if (typeof options.collapsed === 'boolean') group.collapsed = options.collapsed
      ids.forEach((id) => {
        const state = stateByWebContentsId(id)
        if (state) state.groupId = groupId
      })
      bump()
      return groupId
    },
    moveTabGroup: (groupId: number, index: number) => {
      calls.push({ id: groupId, method: 'moveTabGroup', value: index })
      const group = groupById(groupId)
      group.index = index
      bump()
      return { ...group }
    },
    moveTabs: (
      tabs: readonly ElectronWebContents[],
      options: { placement: BrowserShellElectronWebContentsPlacement },
    ) => {
      const ids = tabs.map((tab) => tab.id)
      calls.push({ ids, method: 'moveTabs', options })
      const moving = states.filter((state) => ids.includes(state.id))
      const remaining = states.filter((state) => !ids.includes(state.id))
      const index = typeof options.placement === 'object' && 'index' in options.placement
        ? options.placement.index
        : remaining.length
      states.splice(0, states.length, ...remaining.slice(0, index), ...moving, ...remaining.slice(index))
      bump()
      return { handles: tabs, order: states.map((state) => state.id) }
    },
    setTabPinned: (tab: ElectronWebContents, pinned: boolean) => {
      calls.push({ id: tab.id, method: 'setTabPinned', value: pinned })
      const state = stateByWebContentsId(tab.id)
      if (!state) return false
      state.pinned = pinned
      if (pinned) state.groupId = -1
      bump()
      return true
    },
    ungroupTabs: (tabs: readonly ElectronWebContents[]) => {
      const ids = tabs.map((tab) => tab.id)
      calls.push({ ids, method: 'ungroupTabs' })
      ids.forEach((id) => {
        const state = stateByWebContentsId(id)
        if (state) state.groupId = -1
      })
      bump()
      return true
    },
    updateTabGroup: (
      groupId: number,
      properties: { collapsed?: boolean; color?: string; title?: string },
    ) => {
      calls.push({ id: groupId, method: 'updateTabGroup', options: properties })
      const group = groupById(groupId)
      Object.assign(group, properties)
      bump()
      return { ...group }
    },
  } as unknown as ElectronWebContentsNamespace

  const nativeBrowser = new Proxy({}, {
    get(_target, property) {
      return (...args: unknown[]) => {
        nativeBrowserCalls.push(String(property))
        throw new Error(`nativeBrowser.${String(property)} must not handle current-window tabs: ${args.length}`)
      }
    },
  })

  return {
    calls,
    nativeBrowserCalls,
    snapshot,
    window: {
      browserShell: { nativeBrowser },
      location: { href: 'radius://radius-core.test/' },
      webContents,
    },
  }
}

test('Radius Core tabs dispatch reads current-window snapshots through webContents', async () => {
  const harness = createRadiusCoreTabsHarness()
  const restoreWindow = installFakeWindow(harness.window)
  try {
    const snapshot = await invokeRadiusCoreBrowserShellPath('tabs.getSnapshot', []) as {
      tabs: Array<{ id: number; index: number; webContentsId: number }>
      windowId: number
    }
    assert.equal(snapshot.windowId, 1)
    assert.deepEqual(snapshot.tabs.map((tab) => [tab.id, tab.index, tab.webContentsId]), [
      [101, 0, 1],
      [102, 1, 2],
      [103, 2, 3],
    ])
    assert.deepEqual(
      await invokeRadiusCoreBrowserShellPath('tabs.get', [{ tabId: 102 }]),
      { ...snapshot.tabs[1], active: false, focused: false, highlighted: false, selected: false },
    )
    assert.deepEqual(harness.nativeBrowserCalls, [])
  } finally {
    restoreWindow()
  }
})

test('Radius Core tabs dispatches tab mutations through current-window webContents APIs', async () => {
  const harness = createRadiusCoreTabsHarness()
  const restoreWindow = installFakeWindow(harness.window)
  try {
    const moved = await invokeRadiusCoreBrowserShellPath('tabs.move', [{ tabId: 102, index: 0 }]) as { index: number }
    assert.equal(moved.index, 0)

    await invokeRadiusCoreBrowserShellPath('tabs.activate', [{ tabId: 103 }])
    await invokeRadiusCoreBrowserShellPath('tabs.update', [{
      active: true,
      autoDiscardable: false,
      frozen: true,
      highlighted: true,
      muted: true,
      pinned: true,
      tabId: 103,
      url: 'https://updated.test/',
    }])
    const duplicated = await invokeRadiusCoreBrowserShellPath('tabs.duplicate', [{ tabId: 101 }]) as { id: number }
    assert.equal(duplicated.id, 104)
    await invokeRadiusCoreBrowserShellPath('tabs.navigate', [{ tabId: 101, url: 'https://next.test/' }])
    await invokeRadiusCoreBrowserShellPath('tabs.reload', [{ bypassCache: true, tabId: 101 }])
    await invokeRadiusCoreBrowserShellPath('tabs.goBack', [{ tabId: 101 }])
    await invokeRadiusCoreBrowserShellPath('tabs.goForward', [{ tabId: 101 }])
    await invokeRadiusCoreBrowserShellPath('tabs.stop', [{ tabId: 101 }])
    assert.equal(await invokeRadiusCoreBrowserShellPath('tabs.close', [{ tabId: 102 }]), true)

    assert.deepEqual(harness.calls.map((call) => call.method), [
      'moveTabs',
      'setHighlighted',
      'loadURL',
      'setHighlighted',
      'setTabPinned',
      'setAudioMuted',
      'setHighlighted',
      'setFrozen',
      'setAutoDiscardable',
      'duplicateTab',
      'loadURL',
      'reload',
      'goBack',
      'goForward',
      'stop',
      'closeTabs',
    ])
    assert.deepEqual(harness.nativeBrowserCalls, [])
  } finally {
    restoreWindow()
  }
})

test('Radius Core tabs dispatches group mutations through current-window webContents APIs', async () => {
  const harness = createRadiusCoreTabsHarness()
  const restoreWindow = installFakeWindow(harness.window)
  try {
    const group = await invokeRadiusCoreBrowserShellPath('tabs.group', [{
      color: 'blue',
      collapsed: true,
      groupKey: 'radius-core-test-group',
      tabIds: [101, 102],
      title: 'Work',
    }]) as { id: number; tabIds: number[]; title: string }
    assert.equal(group.id, 50)
    assert.deepEqual(group.tabIds, [101, 102])
    assert.equal(group.title, 'Work')

    const updated = await invokeRadiusCoreBrowserShellPath('tabs.updateGroup', [{
      groupKey: 'radius-core-test-group',
      title: 'Deep Work',
    }]) as { id: number; title: string }
    assert.equal(updated.id, 50)
    assert.equal(updated.title, 'Deep Work')

    const moved = await invokeRadiusCoreBrowserShellPath('tabs.moveGroup', [{
      groupKey: 'radius-core-test-group',
      index: 0,
    }]) as { id: number }
    assert.equal(moved.id, 50)

    assert.equal(
      await invokeRadiusCoreBrowserShellPath('tabs.ungroup', [{ groupKey: 'radius-core-test-group' }]),
      true,
    )
    assert.deepEqual(harness.calls.map((call) => call.method), [
      'groupTabs',
      'updateTabGroup',
      'moveTabGroup',
      'ungroupTabs',
    ])
    assert.deepEqual(harness.nativeBrowserCalls, [])
  } finally {
    restoreWindow()
  }
})

test('Radius Core tabs mapper reports a single active and focused tab across single-tab, split-view, fallback, empty-window, and subscription paths', async () => {
  type SnapshotState = {
    activeTabId: number | null
    ids: number[]
    layout: BrowserShellElectronWebContentsTabLayoutState
    states: CurrentWindowState[]
  }
  const splitLayout = (focusedCellId: string | null): BrowserShellElectronWebContentsTabLayoutState => ({
    activeSlotId: 'split-slot',
    focusedCellId,
    slots: [{
      id: 'split-slot',
      root: {
        axis: 'horizontal',
        children: [
          { id: 'cell-1', kind: 'leaf', tabId: 1 },
          { id: 'cell-2', kind: 'leaf', tabId: 2 },
        ],
        id: 'split-root',
        kind: 'split',
      },
    }],
  })

  let current: SnapshotState = {
    activeTabId: 1,
    ids: [1],
    layout: {
      activeSlotId: 'single-slot',
      focusedCellId: 'cell-1',
      slots: [{ id: 'single-slot', root: { id: 'cell-1', kind: 'leaf', tabId: 1 } }],
    },
    states: [
      { browserTabId: 101, browserWindowId: 1, groupId: -1, highlighted: true, id: 1, pinned: false, title: 'One', url: 'https://one.test/' },
    ],
  }
  const tabsChangedListeners = new Set<(payload: unknown) => void>()

  const currentWindowSnapshot = (): BrowserShellElectronWebContentsCurrentWindowSnapshot => ({
    activeTabId: current.activeTabId,
    groups: [],
    handles: [],
    ids: [...current.ids],
    layout: current.layout,
    layoutRevision: 1,
    membershipComplete: true,
    revision: 1,
    states: current.states.map((state) => ({ ...state })),
    validation: { issues: [], valid: true },
  })

  const restoreWindow = installFakeWindow({
    browserShell: {
      nativeBrowser: {
        onTabsChanged(callback: (payload: unknown) => void) {
          tabsChangedListeners.add(callback)
          return () => {
            tabsChangedListeners.delete(callback)
          }
        },
      },
    },
    location: { href: 'radius://radius-core.test/' },
    webContents: {
      getCurrentWindowSnapshot: currentWindowSnapshot,
    },
  })

  const flags = (tabs: Array<{
    active: boolean
    focused: boolean
    highlighted: boolean
    id: number
    selected: boolean
    webContentsId: number
  }>) => tabs.map((tab) => ({
    active: tab.active,
    focused: tab.focused,
    highlighted: tab.highlighted,
    id: tab.id,
    selected: tab.selected,
    webContentsId: tab.webContentsId,
  }))

  try {
    // Single tab.
    const single = await invokeRadiusCoreBrowserShellPath('tabs.getSnapshot', []) as {
      tabs: Array<{ active: boolean; focused: boolean; highlighted: boolean; id: number; selected: boolean; webContentsId: number }>
    }
    assert.deepEqual(flags(single.tabs), [
      { active: true, focused: true, highlighted: true, id: 101, selected: true, webContentsId: 1 },
    ])

    // Split view: both highlighted, right pane (tab 2) active.
    current = {
      activeTabId: 2,
      ids: [1, 2],
      layout: splitLayout('cell-2'),
      states: [
        { browserTabId: 101, browserWindowId: 1, groupId: -1, highlighted: true, id: 1, pinned: false, title: 'Left', url: 'https://left.test/' },
        { browserTabId: 102, browserWindowId: 1, groupId: -1, highlighted: true, id: 2, pinned: false, title: 'Right', url: 'https://right.test/' },
      ],
    }
    const splitRight = await invokeRadiusCoreBrowserShellPath('tabs.getSnapshot', []) as {
      tabs: Array<{ active: boolean; focused: boolean; highlighted: boolean; id: number; selected: boolean; webContentsId: number }>
    }
    assert.deepEqual(flags(splitRight.tabs), [
      { active: false, focused: false, highlighted: true, id: 101, selected: false, webContentsId: 1 },
      { active: true, focused: true, highlighted: true, id: 102, selected: true, webContentsId: 2 },
    ])
    const leftTab = await invokeRadiusCoreBrowserShellPath('tabs.get', [{ tabId: 101 }]) as {
      active: boolean
      focused: boolean
      highlighted: boolean
      selected: boolean
    }
    assert.deepEqual(
      { active: leftTab.active, focused: leftTab.focused, highlighted: leftTab.highlighted, selected: leftTab.selected },
      { active: false, focused: false, highlighted: true, selected: false },
    )

    // Split view: both highlighted, left pane (tab 1) active.
    current = {
      activeTabId: 1,
      ids: [1, 2],
      layout: splitLayout('cell-1'),
      states: current.states,
    }
    const splitLeftList = await invokeRadiusCoreBrowserShellPath('tabs.list', []) as Array<{
      active: boolean
      focused: boolean
      highlighted: boolean
      id: number
      selected: boolean
      webContentsId: number
    }>
    assert.deepEqual(flags(splitLeftList), [
      { active: true, focused: true, highlighted: true, id: 101, selected: true, webContentsId: 1 },
      { active: false, focused: false, highlighted: true, id: 102, selected: false, webContentsId: 2 },
    ])

    // Independent highlight state preserved even when active tab is not highlighted.
    current = {
      activeTabId: 2,
      ids: [1, 2],
      layout: splitLayout('cell-2'),
      states: [
        { browserTabId: 101, browserWindowId: 1, groupId: -1, highlighted: true, id: 1, pinned: false, title: 'Left', url: 'https://left.test/' },
        { browserTabId: 102, browserWindowId: 1, groupId: -1, highlighted: false, id: 2, pinned: false, title: 'Right', url: 'https://right.test/' },
      ],
    }
    const independentHighlight = await invokeRadiusCoreBrowserShellPath('tabs.list', []) as typeof splitLeftList
    assert.deepEqual(flags(independentHighlight), [
      { active: false, focused: false, highlighted: true, id: 101, selected: false, webContentsId: 1 },
      { active: true, focused: true, highlighted: false, id: 102, selected: true, webContentsId: 2 },
    ])

    // Missing / stale activeTabId falls back to focused split leaf in both directions.
    current = {
      activeTabId: null,
      ids: [1, 2],
      layout: splitLayout('cell-2'),
      states: [
        { browserTabId: 101, browserWindowId: 1, groupId: -1, highlighted: true, id: 1, pinned: false, title: 'Left', url: 'https://left.test/' },
        { browserTabId: 102, browserWindowId: 1, groupId: -1, highlighted: true, id: 2, pinned: false, title: 'Right', url: 'https://right.test/' },
      ],
    }
    const fallbackRight = await invokeRadiusCoreBrowserShellPath('tabs.list', []) as typeof splitLeftList
    assert.deepEqual(flags(fallbackRight), [
      { active: false, focused: false, highlighted: true, id: 101, selected: false, webContentsId: 1 },
      { active: true, focused: true, highlighted: true, id: 102, selected: true, webContentsId: 2 },
    ])

    current = {
      activeTabId: 999,
      ids: [1, 2],
      layout: splitLayout('cell-1'),
      states: current.states,
    }
    const fallbackLeft = await invokeRadiusCoreBrowserShellPath('tabs.list', []) as typeof splitLeftList
    assert.deepEqual(flags(fallbackLeft), [
      { active: true, focused: true, highlighted: true, id: 101, selected: true, webContentsId: 1 },
      { active: false, focused: false, highlighted: true, id: 102, selected: false, webContentsId: 2 },
    ])

    // Empty window.
    current = {
      activeTabId: null,
      ids: [],
      layout: { activeSlotId: null, focusedCellId: null, slots: [] },
      states: [],
    }
    const emptySnapshot = await invokeRadiusCoreBrowserShellPath('tabs.getSnapshot', []) as {
      groups: unknown[]
      surfaceTabs: unknown[]
      tabs: unknown[]
      windowId: number
    }
    assert.deepEqual(emptySnapshot, {
      groups: [],
      surfaceTabs: [],
      tabs: [],
      windowId: 0,
    })

    // Subscription path forwards onTabsChanged snapshots without losing single-active semantics.
    const emitted: unknown[] = []
    const unsubscribe = subscribeRadiusCoreBrowserShellPath('tabs.onChanged', [], (payload) => {
      emitted.push(payload)
    })
    assert.ok(unsubscribe)
    assert.equal(tabsChangedListeners.size, 1)
    for (const listener of tabsChangedListeners) {
      listener(splitRight)
    }
    unsubscribe()
    assert.equal(tabsChangedListeners.size, 0)
    assert.deepEqual(emitted, [splitRight])
  } finally {
    restoreWindow()
  }
})
