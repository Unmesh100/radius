import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import ts from 'typescript'

import type { NativeBrowserTabsSnapshot, NativeBrowserTabSnapshot } from '../../src/shared/native-browser/contracts.ts'

type MockLayoutLeaf = {
  id: string
  kind: 'leaf'
  tabId: number
}

type MockLayoutSplit = {
  axis: 'horizontal' | 'vertical'
  children: Array<MockLayoutLeaf | MockLayoutSplit>
  id: string
  kind: 'split'
}

type MockLayoutState = {
  activeSlotId: string | null
  focusedCellId: string | null
  slots: Array<{ id: string; root: MockLayoutLeaf | MockLayoutSplit }>
}

type MockCurrentWindowTabState = {
  browserTabId?: number
  browserWindowId?: number
  groupId?: number
  highlighted?: boolean
  id: number
  pinned?: boolean
  title?: string
  url?: string
}

type MockCurrentWindowSnapshot = {
  activeTabId?: number | null
  groups: Array<{
    collapsed: boolean
    color: string
    groupId: number
    id: number
    shared: boolean
    title?: string
    windowId: number
  }>
  ids: number[]
  layout?: MockLayoutState | null
  states: MockCurrentWindowTabState[]
}

const preloadPath = resolve(import.meta.dirname, '..', '..', 'src', 'preload', 'lib', 'browser-shell.ts')
const preloadSource = readFileSync(preloadPath, 'utf8')
const parsed = ts.createSourceFile('browser-shell.ts', preloadSource, ts.ScriptTarget.Latest, true)
const invokeDeclaration = parsed.statements.find(
  (node) => ts.isFunctionDeclaration(node) && node.name?.text === 'invokeNativeBrowserCurrentWindow',
)
assert(invokeDeclaration, 'invokeNativeBrowserCurrentWindow must exist in preload/lib/browser-shell.ts')

const transpiledInvoke = ts.transpileModule(invokeDeclaration.getText(parsed), {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText

function createPreloadHarness(initialSnapshot: MockCurrentWindowSnapshot) {
  let currentSnapshot = initialSnapshot
  const listeners = new Set<(ids: number[], details: { revision: number; layoutRevision: number }) => void>()
  let revision = 1

  const fakeWindow = {
    webContents: {
      fromId(id: number) {
        const state = currentSnapshot.states.find((candidate) => candidate.id === id)
        if (!state) return null
        return {
          ...state,
          setHighlighted(value: boolean) {
            state.highlighted = value
            return true
          },
        }
      },
      getCurrentWindowSnapshot: () => currentSnapshot,
      onCurrentWindowChanged(callback: (ids: number[], details: { revision: number; layoutRevision: number }) => void) {
        listeners.add(callback)
        return () => {
          listeners.delete(callback)
        }
      },
      setTabPinned(handle: { id: number }, pinned: boolean) {
        const state = currentSnapshot.states.find((candidate) => candidate.id === handle.id)
        if (state) state.pinned = pinned
        return Boolean(state)
      },
    },
  }

  const contextBridge = {
    executeInMainWorld({ func, args }: { func: (...fnArgs: unknown[]) => unknown; args: unknown[] }) {
      return func(...args)
    },
  }

  const invoke = new Function(
    'contextBridge',
    'window',
    `${transpiledInvoke}\nreturn invokeNativeBrowserCurrentWindow;`,
  )(contextBridge, fakeWindow) as (
    operation: string,
    request?: unknown,
    callback?: (snapshot: NativeBrowserTabsSnapshot) => void,
  ) => unknown

  return {
    emitChange(nextSnapshot: MockCurrentWindowSnapshot) {
      currentSnapshot = nextSnapshot
      revision += 1
      const details = { layoutRevision: revision, revision }
      for (const listener of listeners) {
        listener([...currentSnapshot.ids], details)
      }
    },
    getTabsSnapshot: () => invoke('getTabsSnapshot') as NativeBrowserTabsSnapshot,
    onTabsChanged: (callback: (snapshot: NativeBrowserTabsSnapshot) => void) => (
      invoke('subscribeTabsChanged', undefined, callback) as () => void
    ),
    setPinned: (tabId: number, value: boolean) => (
      invoke('setPinned', { tabId, value }) as NativeBrowserTabSnapshot | null
    ),
    setSnapshot(nextSnapshot: MockCurrentWindowSnapshot) {
      currentSnapshot = nextSnapshot
    },
  }
}

function splitLayout(focusedCellId: string | null): MockLayoutState {
  return {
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
  }
}

function tabFlags(tabs: NativeBrowserTabSnapshot[]) {
  return tabs.map((tab) => ({
    active: tab.active,
    focused: tab.focused,
    highlighted: tab.highlighted,
    id: tab.id,
    selected: tab.selected,
    webContentsId: tab.webContentsId,
  }))
}

test('preload nativeBrowser mapper reports a single active and focused tab for single-tab and split-view reads', () => {
  const harness = createPreloadHarness({
    activeTabId: 1,
    groups: [],
    ids: [1],
    layout: {
      activeSlotId: 'slot-1',
      focusedCellId: 'cell-1',
      slots: [{ id: 'slot-1', root: { id: 'cell-1', kind: 'leaf', tabId: 1 } }],
    },
    states: [
      { browserTabId: 101, browserWindowId: 7, highlighted: true, id: 1, title: 'One', url: 'https://one.test/' },
    ],
  })

  assert.deepEqual(tabFlags(harness.getTabsSnapshot().tabs), [
    { active: true, focused: true, highlighted: true, id: 101, selected: true, webContentsId: 1 },
  ])

  // Both panes highlighted, right pane (tab 2) active.
  harness.setSnapshot({
    activeTabId: 2,
    groups: [],
    ids: [1, 2],
    layout: splitLayout('cell-2'),
    states: [
      { browserTabId: 101, browserWindowId: 7, highlighted: true, id: 1, title: 'Left', url: 'https://left.test/' },
      { browserTabId: 102, browserWindowId: 7, highlighted: true, id: 2, title: 'Right', url: 'https://right.test/' },
    ],
  })
  assert.deepEqual(tabFlags(harness.getTabsSnapshot().tabs), [
    { active: false, focused: false, highlighted: true, id: 101, selected: false, webContentsId: 1 },
    { active: true, focused: true, highlighted: true, id: 102, selected: true, webContentsId: 2 },
  ])
  // Single-tab mutation snapshot respects the same single active tab.
  const leftPinned = harness.setPinned(101, true)
  assert.ok(leftPinned)
  assert.equal(leftPinned.active, false)
  assert.equal(leftPinned.focused, false)
  assert.equal(leftPinned.selected, false)
  assert.equal(leftPinned.highlighted, true)

  // Both panes highlighted, left pane (tab 1) active.
  harness.setSnapshot({
    activeTabId: 1,
    groups: [],
    ids: [1, 2],
    layout: splitLayout('cell-1'),
    states: [
      { browserTabId: 101, browserWindowId: 7, highlighted: true, id: 1, title: 'Left', url: 'https://left.test/' },
      { browserTabId: 102, browserWindowId: 7, highlighted: true, id: 2, title: 'Right', url: 'https://right.test/' },
    ],
  })
  assert.deepEqual(tabFlags(harness.getTabsSnapshot().tabs), [
    { active: true, focused: true, highlighted: true, id: 101, selected: true, webContentsId: 1 },
    { active: false, focused: false, highlighted: true, id: 102, selected: false, webContentsId: 2 },
  ])

  // Independent highlight state: activeTabId is honored without forcing highlighted.
  harness.setSnapshot({
    activeTabId: 2,
    groups: [],
    ids: [1, 2],
    layout: splitLayout('cell-2'),
    states: [
      { browserTabId: 101, browserWindowId: 7, highlighted: true, id: 1 },
      { browserTabId: 102, browserWindowId: 7, highlighted: false, id: 2 },
    ],
  })
  assert.deepEqual(tabFlags(harness.getTabsSnapshot().tabs), [
    { active: false, focused: false, highlighted: true, id: 101, selected: false, webContentsId: 1 },
    { active: true, focused: true, highlighted: false, id: 102, selected: true, webContentsId: 2 },
  ])
})

test('preload nativeBrowser mapper falls back to focused split leaf on missing or stale activeTabId and handles empty windows', () => {
  const harness = createPreloadHarness({
    activeTabId: null,
    groups: [],
    ids: [1, 2],
    layout: splitLayout('cell-2'),
    states: [
      { browserTabId: 101, browserWindowId: 7, highlighted: true, id: 1 },
      { browserTabId: 102, browserWindowId: 7, highlighted: true, id: 2 },
    ],
  })

  // Missing activeTabId -> focused right leaf (tab 2).
  assert.deepEqual(tabFlags(harness.getTabsSnapshot().tabs), [
    { active: false, focused: false, highlighted: true, id: 101, selected: false, webContentsId: 1 },
    { active: true, focused: true, highlighted: true, id: 102, selected: true, webContentsId: 2 },
  ])

  // Stale activeTabId (not in ids) -> focused left leaf (tab 1).
  harness.setSnapshot({
    activeTabId: 999,
    groups: [],
    ids: [1, 2],
    layout: splitLayout('cell-1'),
    states: [
      { browserTabId: 101, browserWindowId: 7, highlighted: true, id: 1 },
      { browserTabId: 102, browserWindowId: 7, highlighted: true, id: 2 },
    ],
  })
  assert.deepEqual(tabFlags(harness.getTabsSnapshot().tabs), [
    { active: true, focused: true, highlighted: true, id: 101, selected: true, webContentsId: 1 },
    { active: false, focused: false, highlighted: true, id: 102, selected: false, webContentsId: 2 },
  ])

  // Missing activeTabId and no layout -> first highlighted tab only.
  harness.setSnapshot({
    groups: [],
    ids: [1, 2],
    states: [
      { browserTabId: 101, browserWindowId: 7, highlighted: true, id: 1 },
      { browserTabId: 102, browserWindowId: 7, highlighted: true, id: 2 },
    ],
  })
  assert.deepEqual(tabFlags(harness.getTabsSnapshot().tabs), [
    { active: true, focused: true, highlighted: true, id: 101, selected: true, webContentsId: 1 },
    { active: false, focused: false, highlighted: true, id: 102, selected: false, webContentsId: 2 },
  ])

  // Empty window -> no tabs, windowId 0.
  harness.setSnapshot({
    activeTabId: null,
    groups: [],
    ids: [],
    layout: { activeSlotId: null, focusedCellId: null, slots: [] },
    states: [],
  })
  assert.deepEqual(harness.getTabsSnapshot(), {
    groups: [],
    surfaceTabs: [],
    tabs: [],
    windowId: 0,
  })
})

test('preload nativeBrowser onTabsChanged subscriptions preserve single active/focused tab across split focus changes', () => {
  const harness = createPreloadHarness({
    activeTabId: 1,
    groups: [],
    ids: [1, 2],
    layout: splitLayout('cell-1'),
    states: [
      { browserTabId: 101, browserWindowId: 7, highlighted: true, id: 1 },
      { browserTabId: 102, browserWindowId: 7, highlighted: true, id: 2 },
    ],
  })

  const received: NativeBrowserTabsSnapshot[] = []
  const unsubscribe = harness.onTabsChanged((snapshot) => {
    received.push(snapshot)
  })

  harness.emitChange({
    activeTabId: 2,
    groups: [],
    ids: [1, 2],
    layout: splitLayout('cell-2'),
    states: [
      { browserTabId: 101, browserWindowId: 7, highlighted: true, id: 1 },
      { browserTabId: 102, browserWindowId: 7, highlighted: true, id: 2 },
    ],
  })
  harness.emitChange({
    activeTabId: null,
    groups: [],
    ids: [1, 2],
    layout: splitLayout('cell-1'),
    states: [
      { browserTabId: 101, browserWindowId: 7, highlighted: true, id: 1 },
      { browserTabId: 102, browserWindowId: 7, highlighted: true, id: 2 },
    ],
  })
  harness.emitChange({
    activeTabId: null,
    groups: [],
    ids: [],
    layout: { activeSlotId: null, focusedCellId: null, slots: [] },
    states: [],
  })
  unsubscribe()

  assert.equal(received.length, 3)
  assert.deepEqual(tabFlags(received[0]!.tabs), [
    { active: false, focused: false, highlighted: true, id: 101, selected: false, webContentsId: 1 },
    { active: true, focused: true, highlighted: true, id: 102, selected: true, webContentsId: 2 },
  ])
  assert.deepEqual(tabFlags(received[1]!.tabs), [
    { active: true, focused: true, highlighted: true, id: 101, selected: true, webContentsId: 1 },
    { active: false, focused: false, highlighted: true, id: 102, selected: false, webContentsId: 2 },
  ])
  assert.deepEqual(received[2], {
    groups: [],
    surfaceTabs: [],
    tabs: [],
    windowId: 0,
  })
})
