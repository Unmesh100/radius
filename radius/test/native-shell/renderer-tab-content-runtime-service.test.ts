import assert from 'node:assert/strict'
import test from 'node:test'
import { startWindowSession } from '../../src/renderer/browser-runtime/window-session'
import type { BrowserWindowCommand } from '@inspector/browser-runtime'
import type { BrowserFocusIntent } from '../../src/shared/tabs/browser-focus-intent.ts'

import {
  NativeBrowserShellTabsBridgeStore,
} from '../../src/renderer/features/native-shell/native-browser-shell-tabs-bridge.ts'
import {
  NativeBrowserShellTabsSource,
  type NativeBrowserShellTabsSourceSnapshot,
} from '../../src/renderer/features/native-shell/native-browser-shell-tabs-source.ts'
import {
  RendererProjectCommandService,
  type RendererProjectCommandRuntimeContext,
} from '../../src/renderer/features/tabs/runtime/renderer-project-command-service.ts'
import {
  RendererTabContentRuntimeService,
  type RendererTabContentRuntimeBinding,
} from '../../src/renderer/features/tabs/runtime/renderer-tab-content-runtime-service.ts'
import type { RendererTabCloseService } from '../../src/renderer/features/tabs/runtime/renderer-tab-close-service.ts'
import type { RendererSidebarTabDragService } from '../../src/renderer/features/tabs/runtime/renderer-sidebar-tab-drag-service.ts'
import type { RendererTabSplitService } from '../../src/renderer/features/tabs/runtime/renderer-tab-split-service.ts'
import type { RendererTabTearOutService } from '../../src/renderer/features/tabs/runtime/renderer-tab-tear-out-service.ts'
import {
  RendererTabProductService,
  type RendererTabProductRuntimeBinding,
} from '../../src/renderer/features/tabs/runtime/renderer-tab-product-service.ts'
import type {
  WebContentsHandle,
  WebContentsObservedState,
} from '../../src/renderer/features/tabs/runtime/tab-manager.ts'
import {
  rendererContentViewRegistryService,
} from '../../src/renderer/features/tabs/state/active-contentview-registry.ts'

function sourceSnapshot(overrides: Partial<NativeBrowserShellTabsSourceSnapshot> = {}) {
  return {
    workspaceRevision: 1,
    nativeRevision: 2,
    nativeLayoutRevision: 3,
    tabs: [],
    tabGroups: [],
    tabGroupSections: [],
    tabSlots: [],
    splitLayout: { slots: [], activeSlotId: null, focusedCellId: null },
    activeTabId: null,
    addTab: async () => null,
    addTabToGroup: () => {},
    addTabToGroupRight: async () => null,
    addTabToRight: async () => null,
    beginTabTearOutPreview: async () => null,
    commitTabTearOut: async () => {},
    duplicateTab: async () => null,
    removeTab: async () => ({ closed: false }),
    closeTabs: async () => null,
    closeOtherTabs: async () => {},
    closeTabsOutsideGroup: async () => {},
    closeTabsToRight: async () => {},
    closeTabsToRightOfGroup: async () => {},
    restoreLastRecentlyClosedEntry: async () => false,
    restoreRecentlyClosedEntry: async () => false,
    reorderTabEntryBlock: () => {},
    reorderTabGroup: () => {},
    moveTabToSidebarSlot: async () => null,
    setActiveTab: async () => {},
    focusSplitCell: async () => {},
    splitTabWithTab: async () => {},
    splitTabWithNewTab: async () => null,
    splitTabWithUrl: async () => null,
    separateTabFromSplit: async () => {},
    moveSplitTab: async () => {},
    createGroupWithTab: () => null,
    setTabTitleOverride: () => false,
    toggleTabGroupCollapsed: () => {},
    setTabGroupPinned: () => {},
    ungroupTab: () => {},
    ungroupTabGroup: () => {},
    setTabPinned: () => {},
    setTabMuted: () => false,
    stopTabMediaCapture: () => false,
    deleteTabGroup: () => {},
    getWebContentsById: () => null,
    goBack: () => {},
    goForward: () => {},
    reload: () => {},
    ...overrides,
  } as NativeBrowserShellTabsSourceSnapshot
}

function nativeWindowSnapshot(
  revision: number,
  ids: readonly number[] = [revision],
): BrowserShellElectronWebContentsCurrentWindowSnapshot {
  return {
    activeTabId: ids[0] ?? null,
    cause: null,
    groups: [],
    handles: [],
    ids: [...ids],
    layout: { activeSlotId: null, focusedCellId: null, slots: [] },
    layoutRevision: revision,
    membershipComplete: true,
    revision,
    states: ids.map((id) => ({ id, highlighted: id === ids[0] })),
    validation: { issues: [], valid: true },
  }
}

function workspaceModel(
  overrides: Partial<RendererTabContentRuntimeBinding['workspaceModel']> = {},
): RendererTabContentRuntimeBinding['workspaceModel'] {
  return {
    addTabToGroup: () => false,
    adoptCommittedClose: () => null,
    activateTab: () => null,
    clearAutoLastTabReplacement: () => {},
    closeActiveTab: async () => null,
    closeTabs: async () => null,
    commitGroupRename: async () => null,
    commitProjectAttachment: () => null,
    createActiveTab: async () => null,
    createGroup: () => null,
    dissolveGroup: () => null,
    moveTabsToSlot: async () => null,
    moveSplitTab: () => null,
    renameGroup: () => null,
    reorderGroup: () => null,
    setGroupPinned: () => null,
    setTabPinned: () => null,
    setSplitSizes: () => null,
    splitTabs: () => null,
    splitWithNewTab: () => null,
    ungroupTab: () => null,
    unsplitTab: () => null,
    markAutoLastTabReplacement: () => {},
    restoreCommittedSnapshot: () => false,
    publishCoherent: () => {},
    foldNativeCommit: () => true,
    foldWorkspaceChange: () => {},
    subscribe: () => () => {},
    getLatest: () => ({
      workspaceRevision: 0,
      nativeRevision: 0,
      nativeLayoutRevision: 0,
      orderedTabIds: [],
      displayTabIds: [],
      statesById: new Map(),
      activeTabId: null,
      groups: [],
      sections: [],
      splits: { slots: [], activeSlotId: null, focusedCellId: null },
      cause: null,
    }),
    ...overrides,
  }
}

function sidebarDragLifecycle(
  overrides: Partial<RendererTabContentRuntimeBinding['sidebarDragLifecycle']> = {},
): RendererTabContentRuntimeBinding['sidebarDragLifecycle'] {
  return {
    foldNativeSnapshot: () => {},
    presentCommitted: () => {},
    ...overrides,
  }
}

function tearOutLifecycle(
  overrides: Partial<RendererTabContentRuntimeBinding['tearOutLifecycle']> = {},
): RendererTabContentRuntimeBinding['tearOutLifecycle'] {
  return {
    browserShell: {
      beginTabTearOutLift: async () => {},
      beginTabTearOutPreview: async () => ({ previewSessionId: 'preview-1', windowId: 1 }),
      cancelTabTearOutPreview: async () => {},
      commitTabTearOut: async () => {},
      discardTabTearOutPrime: async () => {},
      primeTabTearOutPreview: async () => {},
      returnTabTearOutToDockedReplica: async () => {},
      updateTabTearOutPreview: async () => {},
    },
    getAccentColor: () => undefined,
    presentSourceProjection: () => {},
    scheduleInFlightClear: () => {},
    ...overrides,
  }
}

function tearOutAdoptionLifecycle(
  overrides: Partial<RendererTabContentRuntimeBinding['tearOutAdoptionLifecycle']> = {},
): RendererTabContentRuntimeBinding['tearOutAdoptionLifecycle'] {
  return {
    browserShell: {
      consumePendingTabTearOut: async () => null,
      hasPendingTabTearOut: () => false,
      markTabTearOutTargetAdopted: async () => {},
      onTabTearOutPendingAdoption: () => () => {},
    },
    nativeWindow: {
      transferTabsIntoCurrentWindow: () => {
        throw new Error('unexpected tear-out target transfer')
      },
      getCurrentWindowSnapshot: () => {
        throw new Error('unexpected tear-out target snapshot read')
      },
      resolveHandlesById: () => [],
    },
    now: () => 1,
    ...overrides,
  }
}

function splitLifecycle(
  overrides: Partial<RendererTabContentRuntimeBinding['splitLifecycle']> = {},
): RendererTabContentRuntimeBinding['splitLifecycle'] {
  return {
    getTargetCellIdAtClientPoint: () => null,
    prepareFocus: () => ({
      focusMode: 'web-content',
      focusedGuest: false,
      hasContentView: false,
      postedComposerFocus: false,
    }),
    resolveBlankTabUrl: () => 'radius://newtab/',
    onCommitted: () => {},
    onFocusCommitted: () => {},
    ...overrides,
  }
}

function closeLifecycle(
  overrides: Partial<RendererTabContentRuntimeBinding['closeLifecycle']> = {},
): RendererTabContentRuntimeBinding['closeLifecycle'] {
  return {
    canAdoptNativeActiveClose: () => true,
    getNativeRevision: () => 0,
    resolveHandles: () => [],
    onCommitted: () => {},
    activateRetainedTab: async () => {},
    afterDerivedClose: () => {},
    closeWindow: () => {},
    closeWindowOnLastTab: () => false,
    createLastTabReplacement: async () => ({ outcome: 'created', tabId: null }),
    subscribeNativeActiveClose: () => null,
    ...overrides,
  }
}

function recentlyClosed(
  overrides: Partial<RendererTabContentRuntimeBinding['recentlyClosed']> = {},
): RendererTabContentRuntimeBinding['recentlyClosed'] {
  return {
    tabManager: tabManager(),
    offTheRecord: false,
    getActiveTabId: () => null,
    getGroups: () => [],
    getNavigationHistory: () => undefined,
    getOrderedTabIds: () => [],
    isTabPinned: () => false,
    listEntries: async () => ({ version: 1, tabs: [], tabGroups: [], windows: [] }),
    recordTab: async () => {},
    recordTabGroup: async () => {},
    removeEntry: async () => {},
    restoreWindow: async () => ({ restored: false }),
    ...overrides,
  }
}

function tabSessionRestore(
  overrides: Partial<RendererTabContentRuntimeBinding['tabSessionRestore']> = {},
): RendererTabContentRuntimeBinding['tabSessionRestore'] {
  return {
    tabManager: {
      adopt: () => {},
      batch: <T>(operation: () => T) => operation(),
      foldNativeSnapshotOrder: () => true,
      list: () => [],
      open: () => {
        throw new Error('unexpected startup tab creation')
      },
      partition: 'persist:test',
      allowChromeHistory: true,
      allowChromeSettings: true,
      allowChromeWebUI: true,
      browserName: 'Radius',
      browserLogo: '',
    },
    applyNativeTransaction: () => {
      throw new Error('unexpected native tab transaction')
    },
    getContentViewKeybindingsPreloadPath: () => undefined,
    getContentWebPreferences: () => '',
    getCurrentWindowSnapshot: () => {
      throw new Error('unexpected native window snapshot read')
    },
    getNewtabPresentationSeed: () => null,
    restoreNativeSession: () => {
      throw new Error('unexpected native session restore')
    },
    warmFavicons: () => {},
    onCommitted: () => {},
    ...overrides,
  }
}

function tabManager(
  handles: readonly WebContentsHandle[] = [],
  overrides: Partial<RendererTabContentRuntimeBinding['tabManager']> = {},
): RendererTabContentRuntimeBinding['tabManager'] {
  const observedStates = new Map<WebContentsHandle, WebContentsObservedState>()
  return {
    adopt: () => {},
    close: () => {},
    foldNativeSnapshotOrder: () => true,
    list: () => handles,
    move: () => {},
    observedState: (handle) => observedStates.get(handle),
    open: () => {
      throw new Error('unexpected tab creation')
    },
    updateObservedState: (handle, state) => {
      observedStates.set(handle, {
        ...observedStates.get(handle),
        ...state,
      })
    },
    removeWithoutDestroy: (handle) => handle,
    size: () => handles.length,
    has: (handle) => handles.includes(handle),
    foldNativeSnapshotStates: () => false,
    getSnapshot: () => ({ tabs: handles, observedStates }),
    subscribe: () => () => {},
    onTabAdded: () => () => {},
    onTabRemoved: () => () => {},
    ...overrides,
  }
}

test('runtime service keeps the native source installed while disabling a released adapter', async () => {
  const bridge = new NativeBrowserShellTabsBridgeStore()
  const projectCommands = new RendererProjectCommandService()
  const tabProduct = new RendererTabProductService()
  const service = new RendererTabContentRuntimeService(bridge, projectCommands, tabProduct)
  const owner = {}
  const calls: string[] = []
  const shortcutCalls: string[] = []
  const snapshot = sourceSnapshot({
    addTab: async () => {
      calls.push('add')
      return 7
    },
  })
  const source = new NativeBrowserShellTabsSource(snapshot)

  service.update(owner, {
    canCreateTabs: true,
    closeLifecycle: closeLifecycle(),
    recentlyClosed: recentlyClosed(),
    sidebarDragLifecycle: sidebarDragLifecycle(),
    tearOutLifecycle: tearOutLifecycle(),
    tearOutAdoptionLifecycle: tearOutAdoptionLifecycle(),
    tabSessionRestore: tabSessionRestore(),
    source,
    sourceSnapshot: snapshot,
    shortcuts: {
      closeActiveTab: async () => {
        shortcutCalls.push('close')
        return true
      },
      focusActiveTabSurface: (focusMode) => {
        shortcutCalls.push(`focus:${focusMode}`)
      },
      reorderTab: (tabId, newIndex) => {
        shortcutCalls.push(`move:${tabId}:${newIndex}`)
      },
      switchToAdjacentTabSlot: (direction) => {
        shortcutCalls.push(`adjacent:${direction}`)
      },
      switchToTabSlot: (target) => {
        shortcutCalls.push(`slot:${target}`)
      },
    },
    splitLifecycle: splitLifecycle(),
    tabManager: tabManager(),
    workspaceModel: workspaceModel(),
  })
  assert.equal(bridge.getSnapshot()?.source, source)
  assert.equal(await source.getSnapshot().addTab(), 7)
  assert.equal(await service.closeActiveTabFromShortcut(), true)
  assert.equal(service.focusActiveTabSurfaceFromShortcut('chat-composer'), true)
  assert.equal(service.runFocusedContentTerminalShortcut('new-tab'), false)
  assert.equal(service.switchToAdjacentTabSlotFromShortcut(-1), true)
  assert.equal(service.switchToTabSlotFromShortcut('last'), true)
  assert.equal(service.reorderTabFromShortcut(7, 2), true)
  assert.deepEqual(shortcutCalls, [
    'close',
    'focus:chat-composer',
    'adjacent:-1',
    'slot:last',
    'move:7:2',
  ])

  assert.equal(service.release(owner), true)
  assert.equal(bridge.getSnapshot()?.source, source)
  assert.equal(await source.getSnapshot().addTab(), null)
  assert.equal(await service.closeActiveTabFromShortcut(), false)
  assert.equal(service.focusActiveTabSurfaceFromShortcut('chat-composer'), false)
  assert.equal(service.runFocusedContentTerminalShortcut('close-tab'), false)
  assert.equal(service.switchToAdjacentTabSlotFromShortcut(1), false)
  assert.equal(service.switchToTabSlotFromShortcut(0), false)
  assert.equal(service.reorderTabFromShortcut(7, 0), false)
  assert.deepEqual(calls, ['add'])
  assert.equal(shortcutCalls.length, 5)
})

test('runtime service exposes canonical omnibox navigation and focus outside React', async () => {
  const bridge = new NativeBrowserShellTabsBridgeStore()
  const service = new RendererTabContentRuntimeService(
    bridge,
    new RendererProjectCommandService(),
    new RendererTabProductService(),
  )
  const owner = {}
  const navigationCalls: Array<{ rawValue: string; tabId: number | null | undefined }> = []
  const acceptedNavigationIntents: BrowserFocusIntent[] = []
  const submitIntent: BrowserFocusIntent = { requestId: 1, targetTabId: 7, target: 'address-bar' }
  const internalPageMessages: Array<{ channel: string; payload: unknown }> = []
  const handle = {
    id: 7,
    internalPages: {
      send: (channel: string, payload?: unknown) => {
        internalPageMessages.push({ channel, payload })
      },
    },
    isDestroyed: false,
    url: 'radius://newtab/',
  } as unknown as WebContentsHandle
  const contentView = {
    getBoundWebContentsId: () => 7,
  } as ContentViewElement
  const contentViews = rendererContentViewRegistryService.forOwner(owner)
  contentViews.bind('cell-7', contentView)
  contentViews.setActiveCellId('cell-7')
  const snapshot = sourceSnapshot({ activeTabId: 7 })
  const source = new NativeBrowserShellTabsSource(snapshot)

  service.update(owner, {
    canCreateTabs: true,
    closeLifecycle: closeLifecycle(),
    omnibox: {
      focusAcceptedNavigation: (intent) => { acceptedNavigationIntents.push(intent) },
      navigate: async (rawValue, options) => {
        navigationCalls.push({ rawValue, tabId: options?.tabId })
        return rawValue
      },
    },
    recentlyClosed: recentlyClosed(),
    sidebarDragLifecycle: sidebarDragLifecycle(),
    tearOutLifecycle: tearOutLifecycle(),
    tearOutAdoptionLifecycle: tearOutAdoptionLifecycle(),
    tabSessionRestore: tabSessionRestore(),
    source,
    sourceSnapshot: snapshot,
    splitLifecycle: splitLifecycle(),
    tabManager: tabManager([handle]),
    workspaceModel: workspaceModel(),
  })

  assert.equal(service.getOmniboxContentViewElement(7), contentView)
  assert.equal(service.getOmniboxContentViewElement(8), null)
  service.navigateFromOmnibox(7, 'https://example.test/')
  service.focusAcceptedOmniboxNavigation(submitIntent)
  service.focusChatFromOmnibox(7)
  await Promise.resolve()

  assert.deepEqual(navigationCalls, [{
    rawValue: 'https://example.test/',
    tabId: 7,
  }])
  assert.equal(acceptedNavigationIntents.length, 1)
  assert.equal(acceptedNavigationIntents[0], submitIntent, 'preserve the submitting focus lease')
  assert.deepEqual(internalPageMessages, [{
    channel: 'newtab:focus-input',
    payload: undefined,
  }])
  assert.equal(service.release(owner), true)
  service.focusAcceptedOmniboxNavigation(submitIntent)
  assert.equal(acceptedNavigationIntents.length, 1, 'released adapters cannot receive late submissions')
  assert.equal(rendererContentViewRegistryService.getActive(), null)
})

test('stale runtime cleanup cannot release the current adapter', async () => {
  const bridge = new NativeBrowserShellTabsBridgeStore()
  const service = new RendererTabContentRuntimeService(
    bridge,
    new RendererProjectCommandService(),
    new RendererTabProductService(),
  )
  const oldOwner = {}
  const currentOwner = {}
  const source = new NativeBrowserShellTabsSource(sourceSnapshot())
  service.update(oldOwner, {
    canCreateTabs: true,
    closeLifecycle: closeLifecycle(),
    recentlyClosed: recentlyClosed(),
    sidebarDragLifecycle: sidebarDragLifecycle(),
    tearOutLifecycle: tearOutLifecycle(),
    tearOutAdoptionLifecycle: tearOutAdoptionLifecycle(),
    tabSessionRestore: tabSessionRestore(),
    source,
    sourceSnapshot: sourceSnapshot({ addTab: async () => 1 }),
    splitLifecycle: splitLifecycle(),
    tabManager: tabManager(),
    workspaceModel: workspaceModel(),
  })
  service.update(currentOwner, {
    canCreateTabs: true,
    closeLifecycle: closeLifecycle(),
    recentlyClosed: recentlyClosed(),
    sidebarDragLifecycle: sidebarDragLifecycle(),
    tearOutLifecycle: tearOutLifecycle(),
    tearOutAdoptionLifecycle: tearOutAdoptionLifecycle(),
    tabSessionRestore: tabSessionRestore(),
    source,
    sourceSnapshot: sourceSnapshot({ addTab: async () => 2 }),
    splitLifecycle: splitLifecycle(),
    tabManager: tabManager(),
    workspaceModel: workspaceModel(),
  })

  assert.equal(service.release(oldOwner), false)
  assert.equal(await source.getSnapshot().addTab(), 2)
})

test('runtime native-window state port folds snapshots and fences replaced owners', () => {
  const service = new RendererTabContentRuntimeService(
    new NativeBrowserShellTabsBridgeStore(),
    new RendererProjectCommandService(),
    new RendererTabProductService(),
  )
  const firstOwner = {}
  const secondOwner = {}
  const firstFolds: Array<{ commit: unknown; containers: unknown }> = []
  const secondFolds: Array<{ commit: unknown; containers: unknown }> = []
  const source = new NativeBrowserShellTabsSource(sourceSnapshot())
  const nativeTabWindowEvents = {
    enabled: true,
    onSnapshotReconcile: () => {},
    onWindowChanged: () => {},
    prepareSnapshotReconcile: () => false,
    revalidateSnapshot: () => false,
  }
  const binding = (
    model: RendererTabContentRuntimeBinding['workspaceModel'],
  ): RendererTabContentRuntimeBinding => ({
    canCreateTabs: true,
    closeLifecycle: closeLifecycle(),
    nativeTabWindowEvents,
    recentlyClosed: recentlyClosed(),
    sidebarDragLifecycle: sidebarDragLifecycle(),
    source,
    sourceSnapshot: source.getSnapshot(),
    splitLifecycle: splitLifecycle(),
    tabManager: tabManager(),
    tabSessionRestore: tabSessionRestore(),
    tearOutAdoptionLifecycle: tearOutAdoptionLifecycle(),
    tearOutLifecycle: tearOutLifecycle(),
    workspaceModel: model,
  })

  service.update(firstOwner, binding(workspaceModel({
    foldNativeCommit: (commit, containers) => {
      firstFolds.push({ commit, containers })
      return true
    },
  })))
  const firstPort = service.nativeTabWindowStateForOwner(firstOwner)
  const acceptedSnapshot = nativeWindowSnapshot(4, [4, 5])
  const acceptedContainers = {
    groups: [],
    splits: acceptedSnapshot.layout,
  }
  assert.equal(firstPort.foldAcceptedSnapshot(acceptedSnapshot, 5, acceptedContainers), true)
  assert.equal(firstPort.getAcceptedTabRevision(), 4)
  assert.equal(firstPort.getAcceptedLayoutRevision(), 4)
  assert.equal(firstPort.getFoldedSnapshotRevision(), 4)
  assert.equal(firstFolds.length, 1)
  assert.deepEqual(firstFolds[0]?.containers, acceptedContainers)

  service.update(secondOwner, binding(workspaceModel({
    foldNativeCommit: (commit, containers) => {
      secondFolds.push({ commit, containers })
      return true
    },
  })))
  const secondPort = service.nativeTabWindowStateForOwner(secondOwner)
  assert.equal(firstPort.acceptCompleteSnapshot(nativeWindowSnapshot(9)), null)
  assert.equal(firstPort.foldAcceptedSnapshot(nativeWindowSnapshot(9), 9), false)
  assert.equal(firstPort.noteAcceptedTabRevision(9), 0)
  assert.equal(secondPort.getAcceptedTabRevision(), 0)
  assert.deepEqual(secondFolds, [])

  assert.equal(service.release(secondOwner), true)
})

test('runtime service routes native close commands through the close lifecycle service', async () => {
  const calls: unknown[][] = []
  const closeResult = { closedTabIds: [] } as BrowserShellElectronWebContentsCloseTabsResult
  const closeService = {
    bind: (owner: object) => {
      calls.push(['bind', owner])
      return () => true
    },
    release: (owner: object) => {
      calls.push(['release', owner])
      return true
    },
    requestCloseTab: async (tabId: number, options?: unknown) => {
      calls.push(['close-tab', tabId, options])
      return { closed: true }
    },
    closeTabs: async (tabIds: readonly number[], options?: unknown) => {
      calls.push(['close-tabs', tabIds, options])
      return closeResult
    },
    closeOtherTabs: async (tabId: number) => {
      calls.push(['close-others', tabId])
    },
    closeTabsOutsideGroup: async (tabIds: readonly number[]) => {
      calls.push(['close-outside-group', tabIds])
    },
    closeTabsToRight: async (tabId: number) => {
      calls.push(['close-right', tabId])
    },
    closeTabsToRightOfGroup: async (tabIds: readonly number[]) => {
      calls.push(['close-right-of-group', tabIds])
    },
    deleteTabGroup: async (groupId: string) => {
      calls.push(['delete-group', groupId])
    },
  } as unknown as RendererTabCloseService
  const service = new RendererTabContentRuntimeService(
    new NativeBrowserShellTabsBridgeStore(),
    new RendererProjectCommandService(),
    new RendererTabProductService(),
    closeService,
  )
  const owner = {}
  const legacyCalls: string[] = []
  const workspace = workspaceModel()
  const groupWorkspace = { ...workspace.getLatest(), groups: [
    { id: 'group-41', name: 'Group', tabIds: [41, 42], collapsed: false, createdAt: 0 },
  ] }
  const source = new NativeBrowserShellTabsSource(sourceSnapshot({
    nativeRevision: 7,
    closeTabs: async () => {
      legacyCalls.push('close-tabs')
      return null
    },
    closeOtherTabs: async () => {
      legacyCalls.push('close-others')
    },
  }))
  service.update(owner, {
    canCreateTabs: true,
    closeLifecycle: closeLifecycle(),
    recentlyClosed: recentlyClosed(),
    sidebarDragLifecycle: sidebarDragLifecycle(),
    tearOutLifecycle: tearOutLifecycle(),
    tearOutAdoptionLifecycle: tearOutAdoptionLifecycle(),
    tabSessionRestore: tabSessionRestore(),
    source,
    sourceSnapshot: source.getSnapshot(),
    splitLifecycle: splitLifecycle(),
    tabManager: tabManager(),
    workspaceModel: workspaceModel({ getLatest: () => groupWorkspace }),
  })

  assert.equal(await source.getSnapshot().closeTabs([41, 42], {
    causeLabel: 'native.context-menu.close',
  }), closeResult)
  assert.deepEqual(await source.getSnapshot().removeTab(41), { closed: true })
  await source.getSnapshot().closeOtherTabs(41)
  await source.getSnapshot().closeTabsOutsideGroup('group-41')
  await source.getSnapshot().closeTabsToRight(41)
  await source.getSnapshot().closeTabsToRightOfGroup('group-41')
  source.getSnapshot().deleteTabGroup('group-41')
  await Promise.resolve()

  assert.deepEqual(calls.slice(1), [
    ['close-tabs', [41, 42], {
      causeLabel: 'native.context-menu.close',
      expectedRevision: 7,
    }],
    ['close-tab', 41, { expectedRevision: 7 }],
    ['close-others', 41],
    ['close-outside-group', [41, 42]],
    ['close-right', 41],
    ['close-right-of-group', [41, 42]],
    ['delete-group', 'group-41'],
  ])
  assert.deepEqual(legacyCalls, [])

  assert.equal(service.release(owner), true)
  assert.deepEqual(calls.at(-1), ['release', owner])
})

test('runtime service routes native split commands through the split lifecycle service', async () => {
  const calls: unknown[][] = []
  const resizeResult = { nativeResult: { acceptedRevision: 7, acceptedLayoutRevision: 8 } }
  const splitService = {
    bind: (owner: object) => {
      calls.push(['bind', owner])
      return () => true
    },
    release: (owner: object) => {
      calls.push(['release', owner])
      return true
    },
    splitTabWithTab: async (...args: unknown[]) => {
      calls.push(['split-tab-with-tab', ...args])
    },
    splitTabWithNewTab: async (...args: unknown[]) => {
      calls.push(['split-tab-with-new-tab', ...args])
      return 43
    },
    splitTabWithUrl: async (...args: unknown[]) => {
      calls.push(['split-tab-with-url', ...args])
      return 44
    },
    focusAdjacentSplitPane: async (...args: unknown[]) => {
      calls.push(['focus-adjacent-split-pane', ...args])
    },
    focusSplitCell: async (...args: unknown[]) => {
      calls.push(['focus-split-cell', ...args])
    },
    requestCloseSplitCell: async (...args: unknown[]) => {
      calls.push(['close-split-cell', ...args])
      return { closed: true }
    },
    setSplitSizes: (...args: unknown[]) => {
      calls.push(['set-split-sizes', ...args])
      return resizeResult
    },
    separateTabFromSplit: async (...args: unknown[]) => {
      calls.push(['separate-tab-from-split', ...args])
    },
    moveSplitTab: async (...args: unknown[]) => {
      calls.push(['move-split-tab', ...args])
    },
  } as unknown as RendererTabSplitService
  const service = new RendererTabContentRuntimeService(
    new NativeBrowserShellTabsBridgeStore(),
    new RendererProjectCommandService(),
    new RendererTabProductService(),
    undefined,
    undefined,
    undefined,
    splitService,
  )
  const owner = {}
  const legacyCalls: string[] = []
  const source = new NativeBrowserShellTabsSource(sourceSnapshot({
    splitTabWithTab: async () => legacyCalls.push('split-tab-with-tab'),
    splitTabWithNewTab: async () => {
      legacyCalls.push('split-tab-with-new-tab')
      return null
    },
    splitTabWithUrl: async () => {
      legacyCalls.push('split-tab-with-url')
      return null
    },
    separateTabFromSplit: async () => legacyCalls.push('separate-tab-from-split'),
    moveSplitTab: async () => legacyCalls.push('move-split-tab'),
  }))
  service.update(owner, {
    canCreateTabs: true,
    closeLifecycle: closeLifecycle(),
    recentlyClosed: recentlyClosed(),
    sidebarDragLifecycle: sidebarDragLifecycle(),
    tearOutLifecycle: tearOutLifecycle(),
    tearOutAdoptionLifecycle: tearOutAdoptionLifecycle(),
    tabSessionRestore: tabSessionRestore(),
    source,
    sourceSnapshot: source.getSnapshot(),
    splitLifecycle: splitLifecycle(),
    tabManager: tabManager(),
    workspaceModel: workspaceModel(),
  })

  await source.getSnapshot().splitTabWithTab(41, 'left', {
    targetClientPoint: { x: 12, y: 18 },
  })
  assert.equal(await source.getSnapshot().splitTabWithNewTab('right'), 43)
  assert.equal(await source.getSnapshot().splitTabWithUrl(
    'https://example.com',
    'left',
    { anchorTabId: 41 },
  ), 44)
  await source.getSnapshot().separateTabFromSplit(41)
  await source.getSnapshot().separateTabFromSplit(41, { wholeSplit: true })
  await source.getSnapshot().moveSplitTab(41, 'right')
  await source.getSnapshot().focusSplitCell('cell-41')
  await source.getSnapshot().focusAdjacentSplitPane('next')
  assert.deepEqual(await source.getSnapshot().closeSplitCell('cell-41'), { closed: true })
  const resize = source.getSnapshot().setSplitSizes
  assert.equal(resize('split-41', [0.4, 0.6]), resizeResult)

  assert.deepEqual(calls.slice(1), [
    ['split-tab-with-tab', 41, 'left', { targetClientPoint: { x: 12, y: 18 } }],
    ['split-tab-with-new-tab', 'right'],
    ['split-tab-with-url', 'https://example.com', 'left', { anchorTabId: 41 }],
    ['separate-tab-from-split', 41],
    ['separate-tab-from-split', 41, { wholeSplit: true }],
    ['move-split-tab', 41, 'right'],
    ['focus-split-cell', 'cell-41'],
    ['focus-adjacent-split-pane', 'next'],
    ['close-split-cell', 'cell-41'],
    ['set-split-sizes', 'split-41', [0.4, 0.6]],
  ])
  assert.deepEqual(legacyCalls, [])

  assert.equal(service.release(owner), true)
  assert.deepEqual(calls.at(-1), ['release', owner])
  assert.equal(await source.getSnapshot().splitTabWithNewTab('right'), null)
  assert.equal(resize('split-41', [0.3, 0.7]), null)
  assert.deepEqual(calls.at(-1), ['release', owner])
})

test('runtime service routes native sidebar moves and observer quarantine through the drag service', async () => {
  const calls: unknown[][] = []
  const dragResult = { acceptedRevision: 8, acceptedLayoutRevision: 9 }
  const dragService = {
    bind: (owner: object, binding: unknown) => {
      calls.push(['bind', owner, binding])
      return () => true
    },
    moveTabToSidebarSlot: async (...args: unknown[]) => {
      calls.push(['move', ...args])
      return dragResult
    },
    quarantineNativeSnapshot: (snapshot: unknown) => {
      calls.push(['quarantine', snapshot])
      return true
    },
    release: (owner: object) => {
      calls.push(['release', owner])
      return true
    },
  } as unknown as RendererSidebarTabDragService
  const service = new RendererTabContentRuntimeService(
    new NativeBrowserShellTabsBridgeStore(),
    new RendererProjectCommandService(),
    new RendererTabProductService(),
    undefined,
    undefined,
    undefined,
    undefined,
    dragService,
  )
  const owner = {}
  const legacyCalls: string[] = []
  const source = new NativeBrowserShellTabsSource(sourceSnapshot({
    moveTabToSidebarSlot: async () => {
      legacyCalls.push('move')
      return null
    },
  }))
  const lifecycle = sidebarDragLifecycle()
  service.update(owner, {
    canCreateTabs: true,
    closeLifecycle: closeLifecycle(),
    recentlyClosed: recentlyClosed(),
    sidebarDragLifecycle: lifecycle,
    tearOutLifecycle: tearOutLifecycle(),
    tearOutAdoptionLifecycle: tearOutAdoptionLifecycle(),
    tabSessionRestore: tabSessionRestore(),
    source,
    sourceSnapshot: source.getSnapshot(),
    splitLifecycle: splitLifecycle(),
    tabManager: tabManager(),
    workspaceModel: workspaceModel(),
  })

  assert.equal(await source.getSnapshot().moveTabToSidebarSlot([41], 2, null, {
    operationId: 'native-drag',
  }), dragResult)
  const nativeSnapshot = {
    ids: [41],
    revision: 8,
    layoutRevision: 9,
  } as unknown as BrowserShellElectronWebContentsCurrentWindowSnapshot
  assert.equal(service.quarantineSidebarDragSnapshot(nativeSnapshot), true)
  assert.deepEqual(calls.slice(1), [
    ['move', [41], 2, null, { operationId: 'native-drag' }],
    ['quarantine', nativeSnapshot],
  ])
  assert.deepEqual(legacyCalls, [])

  assert.equal(service.release(owner), true)
  assert.deepEqual(calls.at(-1), ['release', owner])
})

test('runtime service routes native tear-out commands and source guards through the tear-out service', async () => {
  const calls: unknown[][] = []
  const tearOutService = {
    beginTabGroupTearOutPreview: async (...args: unknown[]) => {
      calls.push(['begin-group', ...args])
      return null
    },
    beginTabTearOutLift: async (...args: unknown[]) => { calls.push(['lift', ...args]) },
    beginTabTearOutPreview: async (...args: unknown[]) => {
      calls.push(['begin-tab', ...args])
      return { previewSessionId: 'preview-1', windowId: 1 }
    },
    bind: (owner: object, binding: unknown) => {
      calls.push(['bind', owner, binding])
      return () => true
    },
    cancelTabTearOutPreview: async (...args: unknown[]) => { calls.push(['cancel', ...args]) },
    commitTabGroupTearOut: async (...args: unknown[]) => { calls.push(['commit-group', ...args]) },
    commitTabTearOut: async (...args: unknown[]) => { calls.push(['commit-tab', ...args]) },
    discardTabTearOutPrime: async () => { calls.push(['discard-prime']) },
    getInFlightTabIds: () => new Set([41]),
    isSourceClosePending: () => true,
    markTabsAdopted: (tabIds: readonly number[]) => { calls.push(['adopted', tabIds]) },
    primeTabTearOutPreview: async (...args: unknown[]) => { calls.push(['prime', ...args]) },
    release: (owner: object) => {
      calls.push(['release', owner])
      return true
    },
    resetSourceWindowState: () => { calls.push(['reset']) },
    returnTabTearOutToDockedReplica: async (...args: unknown[]) => { calls.push(['return', ...args]) },
    updateTabTearOutPreview: async (...args: unknown[]) => { calls.push(['update', ...args]) },
  } as unknown as RendererTabTearOutService
  const service = new RendererTabContentRuntimeService(
    new NativeBrowserShellTabsBridgeStore(),
    new RendererProjectCommandService(),
    new RendererTabProductService(),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    tearOutService,
  )
  const owner = {}
  const legacyCalls: string[] = []
  const source = new NativeBrowserShellTabsSource(sourceSnapshot({
    beginTabTearOutPreview: async () => {
      legacyCalls.push('begin')
      return null
    },
    commitTabTearOut: async () => { legacyCalls.push('commit') },
  }))
  service.update(owner, {
    canCreateTabs: true,
    closeLifecycle: closeLifecycle(),
    recentlyClosed: recentlyClosed(),
    sidebarDragLifecycle: sidebarDragLifecycle(),
    tearOutLifecycle: tearOutLifecycle(),
    tearOutAdoptionLifecycle: tearOutAdoptionLifecycle(),
    tabSessionRestore: tabSessionRestore(),
    source,
    sourceSnapshot: source.getSnapshot(),
    splitLifecycle: splitLifecycle(),
    tabManager: tabManager(),
    workspaceModel: workspaceModel(),
  })

  assert.deepEqual(await source.getSnapshot().beginTabTearOutPreview(
    41,
    { x: 1, y: 2 },
    { x: 3, y: 4, width: 100, height: 30 },
  ), { previewSessionId: 'preview-1', windowId: 1 })
  await source.getSnapshot().commitTabTearOut('preview-1', 41)
  assert.equal(service.isTearOutSourceClosePending(), true)
  assert.deepEqual([...service.getTearOutInFlightTabIds()], [41])
  service.markTearOutTabsAdopted([41])
  service.resetTearOutSourceWindowState()

  assert.deepEqual(calls.slice(1), [
    ['begin-tab', 41, { x: 1, y: 2 }, { x: 3, y: 4, width: 100, height: 30 }, undefined],
    ['commit-tab', 'preview-1', 41],
    ['adopted', [41]],
    ['reset'],
  ])
  assert.deepEqual(legacyCalls, [])
})

test('runtime service binds target tear-out adoption as a window-lifetime service', () => {
  const calls: unknown[][] = []
  const adoptionService = {
    bind: (owner: object, binding: unknown) => {
      calls.push(['bind', owner, binding])
      return () => true
    },
    release: (owner: object) => {
      calls.push(['release', owner])
      return true
    },
  }
  const service = new RendererTabContentRuntimeService(
    new NativeBrowserShellTabsBridgeStore(),
    new RendererProjectCommandService(),
    new RendererTabProductService(),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    adoptionService,
  )
  const owner = {}
  const source = new NativeBrowserShellTabsSource(sourceSnapshot())
  service.update(owner, {
    canCreateTabs: true,
    closeLifecycle: closeLifecycle(),
    recentlyClosed: recentlyClosed(),
    sidebarDragLifecycle: sidebarDragLifecycle(),
    tearOutLifecycle: tearOutLifecycle(),
    tearOutAdoptionLifecycle: tearOutAdoptionLifecycle(),
    tabSessionRestore: tabSessionRestore(),
    source,
    sourceSnapshot: source.getSnapshot(),
    splitLifecycle: splitLifecycle(),
    tabManager: tabManager(),
    workspaceModel: workspaceModel(),
  })

  assert.equal(calls[0]?.[0], 'bind')
  assert.equal(service.release(owner), true)
  assert.deepEqual(calls.at(-1), ['release', owner])
})

test('runtime service routes recently-closed queries and restores through the window service', async () => {
  const restoreCalls: string[] = []
  const restoreService = {
    adoptPrecreated: () => null,
    bind: () => () => true,
    bootstrapEmptyWindow: () => null,
    release: () => true,
    restore: async (snapshot: { tabs: Array<{ url: string }> }) => {
      restoreCalls.push(`restore:${snapshot.tabs[0]?.url}`)
      return {
        activeTabId: 77,
        kind: 'runtime-restore' as const,
        nativeSnapshot: {} as BrowserShellElectronWebContentsCurrentWindowSnapshot,
        restoredTabIds: [77],
        snapshot: workspaceModel().getLatest(),
      }
    },
  }
  const service = new RendererTabContentRuntimeService(
    new NativeBrowserShellTabsBridgeStore(),
    new RendererProjectCommandService(),
    new RendererTabProductService(),
    undefined,
    undefined,
    restoreService,
  )
  const owner = {}
  const legacyCalls: string[] = []
  const source = new NativeBrowserShellTabsSource(sourceSnapshot({
    restoreLastRecentlyClosedEntry: async () => {
      legacyCalls.push('latest')
      return false
    },
    restoreRecentlyClosedEntry: async () => {
      legacyCalls.push('target')
      return false
    },
  }))
  service.update(owner, {
    canCreateTabs: true,
    closeLifecycle: closeLifecycle(),
    recentlyClosed: recentlyClosed({
      listEntries: async () => ({
        version: 1,
        tabs: [{
          id: 'closed-tab-7',
          closedAt: 7,
          url: 'https://example.com/restored',
        }],
        tabGroups: [],
        windows: [],
      }),
      removeEntry: async (request) => {
        restoreCalls.push(`remove:${request.type}:${request.id}`)
      },
    }),
    sidebarDragLifecycle: sidebarDragLifecycle(),
    tearOutLifecycle: tearOutLifecycle(),
    tearOutAdoptionLifecycle: tearOutAdoptionLifecycle(),
    tabSessionRestore: tabSessionRestore(),
    source,
    sourceSnapshot: source.getSnapshot(),
    splitLifecycle: splitLifecycle(),
    tabManager: tabManager(),
    workspaceModel: workspaceModel(),
  })

  assert.equal(await service.hasRecentlyClosedEntry(), true)
  assert.equal(await service.getRecentlyClosedEntryType(), 'tab')
  assert.equal(await source.getSnapshot().restoreRecentlyClosedEntry({
    id: 'closed-tab-7',
    type: 'tab',
  }), true)
  assert.deepEqual(restoreCalls, [
    'restore:https://example.com/restored',
    'remove:tab:closed-tab-7',
  ])
  assert.deepEqual(legacyCalls, [])

  assert.equal(service.release(owner), true)
  assert.equal(await source.getSnapshot().restoreLastRecentlyClosedEntry(), false)
})

test('runtime service derives project and tab-product adapters from the live source', async () => {
  let readProjectContext: (() => RendererProjectCommandRuntimeContext | null) | null = null
  let tabProductBinding: RendererTabProductRuntimeBinding | null = null
  const projectCommands = {
    bind: (_owner: object, getContext: () => RendererProjectCommandRuntimeContext | null) => {
      readProjectContext = getContext
      return () => true
    },
    clear: () => true,
  }
  const tabProduct = {
    bindRuntime: (_owner: object, binding: RendererTabProductRuntimeBinding) => {
      tabProductBinding = binding
      return () => true
    },
    releaseRuntime: () => true,
  }
  const service = new RendererTabContentRuntimeService(
    new NativeBrowserShellTabsBridgeStore(),
    projectCommands,
    tabProduct,
  )
  const owner = {}
  const firstTab = { tabId: 41, title: 'First' } as NativeBrowserShellTabsSourceSnapshot['tabs'][number]
  const writtenMetadata: unknown[] = []
  const navigationCalls: string[] = []
  let loading = false
  const handle = {
    id: 41,
    isDestroyed: false,
    canGoBack: true,
    canGoForward: true,
    get loading() {
      return loading
    },
    goBack: () => navigationCalls.push('back'),
    goForward: () => navigationCalls.push('forward'),
    reload: (options?: { ignoreCache?: boolean }) => {
      navigationCalls.push(options?.ignoreCache ? 'reload-bypass' : 'reload')
    },
    setAudioMuted: (muted: boolean) => navigationCalls.push(`muted:${muted}`),
    stop: () => navigationCalls.push('stop'),
    stopMediaCapture: () => {
      navigationCalls.push('stop-capture')
      return true
    },
    metadata: { retained: true },
    setMetadata: (metadata: unknown) => {
      writtenMetadata.push(metadata)
      return true
    },
  } as unknown as WebContentsHandle
  const renamedGroups: string[] = []
  const structuralCalls: string[] = []
  const createCalls: unknown[][] = []
  const createdHandle = { id: 42, isDestroyed: false } as unknown as WebContentsHandle
  const projectManager = tabManager([handle], {
    open: (...args) => {
      createCalls.push(args)
      return createdHandle
    },
  })
  let clearedAutoReplacement = 0
  const source = new NativeBrowserShellTabsSource(sourceSnapshot({
    activeTabId: 41,
    goBack: () => navigationCalls.push('legacy-back'),
    goForward: () => navigationCalls.push('legacy-forward'),
    nativeRevision: 7,
    reload: () => navigationCalls.push('legacy-reload'),
    setTabMuted: () => {
      navigationCalls.push('legacy-muted')
      return false
    },
    stopTabMediaCapture: () => {
      navigationCalls.push('legacy-stop-capture')
      return false
    },
    tabs: [firstTab],
  }))
  const runtimeBinding: RendererTabContentRuntimeBinding = {
    canCreateTabs: true,
    closeLifecycle: closeLifecycle({ getNativeRevision: () => 7 }),
    recentlyClosed: recentlyClosed({ tabManager: projectManager }),
    sidebarDragLifecycle: sidebarDragLifecycle(),
    tearOutLifecycle: tearOutLifecycle(),
    tearOutAdoptionLifecycle: tearOutAdoptionLifecycle(),
    tabSessionRestore: tabSessionRestore(),
    source,
    sourceSnapshot: source.getSnapshot(),
    splitLifecycle: splitLifecycle(),
    tabManager: projectManager,
    workspaceModel: workspaceModel({
      clearAutoLastTabReplacement: () => {
        clearedAutoReplacement += 1
      },
      addTabToGroup: (tabId, groupId, tabIndex, options) => {
        structuralCalls.push(`add:${tabId}:${groupId}:${tabIndex ?? 'end'}:${options.pinned ?? 'same'}`)
        return false
      },
      createGroup: (tabId) => {
        structuralCalls.push(`create:${tabId}`)
        return { groupId: 'group-created', groups: [] }
      },
      dissolveGroup: (groupId) => {
        structuralCalls.push(`dissolve:${groupId}`)
        return { groups: [] }
      },
      renameGroup: (groupId) => {
        renamedGroups.push(groupId)
        return []
      },
      reorderGroup: (groupId, newIndex, options) => {
        structuralCalls.push(`reorder:${groupId}:${newIndex}:${options.pinned ?? 'same'}`)
        return null
      },
      setGroupPinned: (groupId, pinned) => {
        structuralCalls.push(`pin:${groupId}:${pinned}`)
        return { groups: [] }
      },
      setTabPinned: (tabId, pinned, options) => {
        structuralCalls.push(`tab-pin:${tabId}:${pinned}:${options.expectedRevision}`)
        return null
      },
      ungroupTab: (tabId) => {
        structuralCalls.push(`ungroup:${tabId}`)
        return { groups: [], clearedEditingGroupId: null }
      },
    }),
  }

  service.update(owner, runtimeBinding)

  const initialContext = readProjectContext?.()
  assert.equal(initialContext?.nativeRevision, 7)
  assert.equal(initialContext?.tabs[0], firstTab)
  assert.equal(initialContext?.renameNativeTabGroup('group-1', 'Renamed'), true)
  assert.deepEqual(renamedGroups, ['group-1'])
  assert.equal(await initialContext?.createBackgroundTab('radius://newtab/?projectAttached=1', {
    placement: { index: 3 },
    metadata: { radius: { tabExtras: { projectPath: '/repo', projectLabel: 'Repo' } } },
  }), 42)
  assert.equal(clearedAutoReplacement, 1)
  assert.deepEqual(createCalls, [[
    'radius://newtab/?projectAttached=1',
    {
      active: false, placement: { index: 3 },
      metadata: { radius: { tabExtras: { projectPath: '/repo', projectLabel: 'Repo' } } },
    },
  ]])
  assert.equal(source.getSnapshot().createGroupWithTab(41), 'group-created')
  source.getSnapshot().addTabToGroup(41, 'group-created', 2, { pinned: true })
  source.getSnapshot().reorderTabGroup('group-created', 4, { pinned: false })
  source.getSnapshot().setTabGroupPinned('group-created', true)
  source.getSnapshot().setTabPinned(41, true, { index: 0 })
  source.getSnapshot().ungroupTab(41)
  source.getSnapshot().ungroupTabGroup('group-created')
  assert.deepEqual(structuralCalls, [
    'create:41',
    'add:41:group-created:2:true',
    'reorder:group-created:4:false',
    'pin:group-created:true',
    'tab-pin:41:true:7',
    'ungroup:41',
    'dissolve:group-created',
  ])
  assert.equal(tabProductBinding?.getTab(41), firstTab)
  assert.equal(tabProductBinding?.setNativeTitleOverride(41, 'Pinned'), true)
  assert.deepEqual(writtenMetadata, [{
    retained: true,
    radius: { tab: { titleOverride: 'Pinned' } },
  }])
  source.getSnapshot().goBack()
  source.getSnapshot().goForward()
  source.getSnapshot().reload({ bypassCache: true })
  assert.equal(source.getSnapshot().setTabMuted(41, true), true)
  assert.equal(source.getSnapshot().stopTabMediaCapture(), true)
  loading = true
  source.getSnapshot().reload()
  assert.deepEqual(navigationCalls, [
    'back',
    'forward',
    'reload-bypass',
    'muted:true',
    'stop-capture',
    'stop',
  ])

  service.update(owner, {
    ...runtimeBinding,
    sourceSnapshot: sourceSnapshot({ nativeRevision: 9, tabs: [] }),
  })
  assert.equal(readProjectContext?.()?.nativeRevision, 9)
  assert.equal(tabProductBinding?.getTab(41), null)

  assert.equal(service.release(owner), true)
  assert.equal(readProjectContext?.(), null)
  assert.equal(tabProductBinding?.setNativeTitleOverride(41, 'Ignored'), false)
})

test('managed content navigation and closes use main; released adapters cannot dispatch retained callbacks', async () => {
  const commands: BrowserWindowCommand[] = []
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  let unload = () => {}
  let forbidRead = false
  let closeReceipt: unknown = { closed: false, reason: 'beforeunload-cancelled' }
  let rejectMute = false
  let rejectJoin = false
  let rejectTitle = false
  const batchReceipt = { closedTabIds: [42], blockedTabIds: [43], ids: [43], activeTabId: 43,
    acceptedRevision: 8, acceptedLayoutRevision: 4,
    results: { 42: { closed: true }, 43: { closed: false, reason: 'beforeunload-cancelled' } } }
  const product = new RendererTabProductService()
  const service = new RendererTabContentRuntimeService(new NativeBrowserShellTabsBridgeStore(),
    new RendererProjectCommandService(), product, {
      bind: () => () => {}, release: () => true,
      requestCloseTab: () => { assert.fail('Managed close reached renderer lifecycle') },
      closeTabs: () => { assert.fail('Managed batch close reached renderer lifecycle') },
    } as unknown as RendererTabCloseService)
  let loads = 0
  const owner = {}, snapshot = sourceSnapshot({ activeTabId: 41, loadAddress: async url => { loads++; return url } })
  const source = new NativeBrowserShellTabsSource(snapshot)
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    webContents: {}, addEventListener(event: string, callback: () => void) { if (event === 'unload') unload = callback },
    removeEventListener() {},
    browserShell: { windowSession: {
      connect: async () => ({ revision: 1, model: { revision: 7, layoutRevision: 3, activeTabId: 42, ids: [42, 43],
        states: [{ id: 42, loading: true }, { id: 43 }], groups: [], layout: { slots: [], activeSlotId: null, focusedCellId: null } } }),
      subscribe: () => () => {}, disconnect: async () => {},
      command: async (_token: string, command: BrowserWindowCommand) => {
        commands.push(command)
        if (command.type === 'close') return closeReceipt
        if (command.type === 'close-tabs') return batchReceipt
        if (command.type === 'set-muted') {
          if (rejectMute) throw Error('Native mute rejected')
          return { tabId: command.tabId, accepted: true }
        }
        if (command.type === 'capability' && command.command === 'set-title') {
          if (rejectTitle) throw Error('Native title rejected')
          return { tabId: 42, accepted: true }
        }
        if (command.type === 'capability' && command.command === 'ungroup-tab') return { clearedEditingGroupId: null }
        if (command.type === 'capability' && command.command === 'pin-tab') return { tabId: 42, accepted: true }
        if (command.type === 'capability' && command.command === 'join') {
          if (rejectJoin) throw Error('Native membership rejected')
          return { tabId: 42, groupId: 'owned-group', accepted: true, clearedEditingGroupId: null }
        }
        return { accepted: true }
      },
    } },
  } })
  try {
    await startWindowSession()
    service.update(owner, {
      canCreateTabs: true, closeLifecycle: closeLifecycle(), recentlyClosed: recentlyClosed(),
      sidebarDragLifecycle: sidebarDragLifecycle(), tearOutLifecycle: tearOutLifecycle(),
      tearOutAdoptionLifecycle: tearOutAdoptionLifecycle(), tabSessionRestore: tabSessionRestore(),
      splitLifecycle: splitLifecycle(), source, sourceSnapshot: snapshot, workspaceModel: workspaceModel({
        addTabToGroup: () => assert.fail('Managed membership reached the renderer workspace'),
      }),
      tabManager: tabManager([], { list: () => {
        if (forbidRead) throw Error('Managed navigation consulted renderer handles')
        return []
      } }),
    })
    forbidRead = true
    const retained = source.getSnapshot()
    assert.equal(await retained.loadAddress('https://example.test/'), 'https://example.test/')
    assert.equal(loads, 1)
    retained.goBack()
    retained.goForward({ tabId: 43 })
    retained.reload({ bypassCache: true })
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(commands, [{ type: 'navigate-active', action: 'back' }, { type: 'forward', tabId: 43 },
      { type: 'navigate-active', action: 'reload-or-stop', ignoreCache: true }])
    assert.deepEqual(await retained.removeTab(43), closeReceipt, 'native beforeunload cancellation is not repaired locally')
    closeReceipt = { closed: true }
    assert.deepEqual(await retained.removeTab(42), closeReceipt)
    assert.equal(await retained.closeTabs([42, 43]), batchReceipt, 'do not supply the stale adapter revision')
    assert.equal(await retained.closeTabs([42, 43], { expectedRevision: 7 }), batchReceipt)
    await assert.rejects(retained.closeTabs([42], { nextActiveTabId: 43 }), /successor belongs to the native model/)
    assert.deepEqual(commands.slice(3), [{ type: 'close', tabId: 43 }, { type: 'close', tabId: 42 },
      { type: 'close-tabs', tabIds: [42, 43] }, { type: 'close-tabs', tabIds: [42, 43], expectedRevision: 7 }])
    assert.equal(retained.activeTabId, 41, 'commands never stage native acceptance as optimistic renderer state')
    assert.equal(await retained.setTabMuted(42, true), true)
    rejectMute = true
    assert.equal(await retained.setTabMuted(42, false), false)
    retained.setTabGroupPinned('owned-group', true)
    retained.ungroupTabGroup('owned-group')
    retained.ungroupTab(42)
    retained.setTabPinned(42, true, { index: 1 })
    const joined = retained.addTabToGroup(42, 'owned-group', 0, { pinned: true })
    assert(joined instanceof Promise, 'the native menu must receive the command completion promise')
    await joined
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(commands.slice(7), [
      { type: 'set-muted', tabId: 42, value: true }, { type: 'set-muted', tabId: 42, value: false },
      { type: 'capability', capability: 'tab-groups', command: 'set-pinned', argument: { groupId: 'owned-group', pinned: true, expectedRevision: 7 } },
      { type: 'capability', capability: 'tab-groups', command: 'ungroup', argument: { groupId: 'owned-group', expectedRevision: 7 } },
      { type: 'capability', capability: 'tab-groups', command: 'ungroup-tab', argument: { tabId: 42 } },
      { type: 'capability', capability: 'tab-groups', command: 'pin-tab', argument: { tabId: 42, pinned: true, options: { index: 1 } } },
      { type: 'capability', capability: 'tab-groups', command: 'join', argument: { tabId: 42, groupId: 'owned-group', tabIndex: 0, pinned: true, expectedRevision: 7 } },
    ])
    rejectJoin = true
    await assert.rejects(Promise.resolve(retained.addTabToGroup(42, 'owned-group')), /Native membership rejected/)
    assert.equal(await product.setTabTitleOverride(42, ' Saved '), true)
    assert.deepEqual(commands.at(-1), { type: 'capability', capability: 'tab-metadata', command: 'set-title', argument: { tabId: 42, title: 'Saved' } })
    rejectTitle = true
    assert.equal(await product.setTabTitleOverride(42, null), false)
    forbidRead = false
    service.release(owner)
    assert.equal(await product.setTabTitleOverride(42, 'Released'), false)
    retained.goBack(); retained.goForward(); retained.reload()
    assert.equal(await retained.loadAddress('https://example.test/stale'), null)
    assert.equal(loads, 1, 'released URL callback cannot reach the retained hook')
    assert.deepEqual(await retained.removeTab(42), { closed: false, reason: 'runtime-unbound' })
    assert.equal(await retained.closeTabs([42]), null)
    assert.equal(await retained.setTabMuted(42, true), false)
    retained.setTabGroupPinned('owned-group', true)
    retained.ungroupTabGroup('owned-group')
    retained.ungroupTab(42)
    retained.setTabPinned(42, true)
    retained.addTabToGroup(42, 'owned-group')
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(commands.length, 17)
  } finally {
    service.release(owner)
    unload()
    if (previous) Object.defineProperty(globalThis, 'window', previous)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})
