import assert from 'node:assert/strict'
import test from 'node:test'
import { RendererContentViewRegistryService } from '../../src/renderer/features/tabs/state/active-contentview-registry.ts'

import type { NativeBrowserShellTabsSourceSnapshot } from '../../src/renderer/features/native-shell/native-browser-shell-tabs-source.ts'
import type { TabSlotLeaf, TabSlotView } from '../../src/renderer/features/tabs/lib/tab-slots.ts'
import type { BrowserTab } from '../../src/renderer/features/tabs/runtime/browser-tab-model.ts'
import {
  RendererTabSwitcherService,
  type RendererTabSwitcherRuntimeBinding,
  type RendererTabSwitcherTransport,
} from '../../src/renderer/features/tabs/runtime/renderer-tab-switcher-service.ts'
import type {
  TabSwitcherEndRequest,
  TabSwitcherInputEvent,
  TabSwitcherSetIndexRequest,
  TabSwitcherStartRequest,
  TabSwitcherUpdateRequest,
} from '../../src/shared/tabs/tab-switcher.ts'

type Listener = () => void
type Dependencies = NonNullable<ConstructorParameters<typeof RendererTabSwitcherService>[0]>
type ActivationOptions = Parameters<NativeBrowserShellTabsSourceSnapshot['setActiveTab']>[1]

interface ActivationCall {
  tabId: number
  options: ActivationOptions
}

interface Deferred<T> {
  promise: Promise<T>
  reject: (reason?: unknown) => void
  resolve: (value: T | PromiseLike<T>) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: Deferred<T>['resolve']
  let reject!: Deferred<T>['reject']
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, reject, resolve }
}

async function flushAsync(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve))
}

function browserTab(tabId: number, active = false): BrowserTab {
  return {
    tabId,
    openerTabId: -1,
    webContentsId: tabId + 100,
    rendererWebContentsId: tabId + 100,
    browserTabId: tabId,
    browserOpenerTabId: -1,
    browserWindowId: 1,
    url: `https://example.com/${tabId}`,
    title: `Tab ${tabId}`,
    active,
    pinned: false,
    highlighted: active,
    groupId: -1,
    frozen: false,
    discarded: false,
    needsAttention: false,
    autoDiscardable: true,
    audible: false,
    muted: false,
    mediaCapture: {
      capturingAudio: false,
      capturingVideo: false,
      capturingTab: false,
      capturingWindow: false,
      capturingDisplay: false,
      beingMirrored: false,
      beingCaptured: false,
    },
    materialized: true,
    loading: false,
    loadProgress: 1,
    canGoBack: false,
    canGoForward: false,
    devToolsOpened: false,
    favicons: [],
  }
}

function leaf(tabId: number): TabSlotLeaf {
  return { kind: 'leaf', id: `cell-${tabId}`, tabId }
}

function singleSlot(tabId: number, activeTabId: number | null): TabSlotView {
  const tabLeaf = leaf(tabId)
  return {
    slotId: `slot-${tabId}`,
    root: tabLeaf,
    leaves: [tabLeaf],
    active: tabId === activeTabId,
    split: false,
  }
}

function splitSlot(
  slotId: string,
  tabIds: readonly number[],
  activeTabId: number | null,
): TabSlotView {
  const leaves = tabIds.map(leaf)
  return {
    slotId,
    root: {
      kind: 'split',
      id: `${slotId}-root`,
      axis: 'horizontal',
      children: leaves,
      sizes: leaves.map(() => 1),
    },
    leaves,
    active: tabIds.includes(activeTabId ?? -1),
    split: true,
  }
}

function sourceSnapshot(options: {
  activeTabId: number | null
  activations?: ActivationCall[]
  slots?: readonly TabSlotView[]
  tabIds: readonly number[]
}): NativeBrowserShellTabsSourceSnapshot {
  const { activeTabId, activations, tabIds } = options
  const tabs = tabIds.map((tabId) => browserTab(tabId, tabId === activeTabId))
  return {
    workspaceRevision: 1,
    nativeRevision: 1,
    nativeLayoutRevision: 1,
    tabs,
    tabGroups: [],
    tabGroupSections: [],
    tabSlots: options.slots ?? tabIds.map((tabId) => singleSlot(tabId, activeTabId)),
    splitLayout: { slots: [], activeSlotId: null, focusedCellId: null },
    activeTabId,
    ready: true,
    getWebContentsById: () => null,
    setActiveTab: async (tabId, activationOptions) => {
      activations?.push({ tabId, options: activationOptions })
    },
  } as NativeBrowserShellTabsSourceSnapshot
}

class FakeSource {
  private readonly listeners = new Set<Listener>()
  private snapshot: NativeBrowserShellTabsSourceSnapshot
  subscribeCount = 0
  unsubscribeCount = 0

  constructor(snapshot: NativeBrowserShellTabsSourceSnapshot) {
    this.snapshot = snapshot
  }

  readonly getSnapshot = (): NativeBrowserShellTabsSourceSnapshot => this.snapshot

  readonly subscribe = (listener: Listener): (() => void) => {
    this.subscribeCount += 1
    this.listeners.add(listener)
    return () => {
      if (this.listeners.delete(listener)) this.unsubscribeCount += 1
    }
  }

  publish(snapshot: NativeBrowserShellTabsSourceSnapshot): void {
    this.snapshot = snapshot
    for (const listener of [...this.listeners]) listener()
  }
}

class FakeTransport implements RendererTabSwitcherTransport {
  private readonly listeners = new Set<(event: TabSwitcherInputEvent) => void>()
  readonly endRequests: TabSwitcherEndRequest[] = []
  readonly indexRequests: TabSwitcherSetIndexRequest[] = []
  readonly startRequests: TabSwitcherStartRequest[] = []
  readonly updateRequests: TabSwitcherUpdateRequest[] = []
  subscribeCount = 0
  unsubscribeCount = 0
  startHandler: (request: TabSwitcherStartRequest) => Promise<boolean> = async () => true

  readonly endTabSwitcher = async (request: TabSwitcherEndRequest): Promise<boolean> => {
    this.endRequests.push(request)
    return true
  }

  readonly onTabSwitcherInput = (
    listener: (event: TabSwitcherInputEvent) => void,
  ): (() => void) => {
    this.subscribeCount += 1
    this.listeners.add(listener)
    return () => {
      if (this.listeners.delete(listener)) this.unsubscribeCount += 1
    }
  }

  readonly setTabSwitcherIndex = async (
    request: TabSwitcherSetIndexRequest,
  ): Promise<boolean> => {
    this.indexRequests.push(request)
    return true
  }

  readonly startTabSwitcher = async (
    request: TabSwitcherStartRequest,
  ): Promise<boolean> => {
    this.startRequests.push(request)
    return this.startHandler(request)
  }

  readonly updateTabSwitcher = async (
    request: TabSwitcherUpdateRequest,
  ): Promise<boolean> => {
    this.updateRequests.push(request)
    return true
  }

  emit(event: TabSwitcherInputEvent): void {
    for (const listener of [...this.listeners]) listener(event)
  }
}

function createDependencies(): {
  dependencies: Dependencies
  prefetchCalls: Array<ReadonlyArray<string | undefined | null>>
} {
  let clock = 0
  let session = 0
  const prefetchCalls: Array<ReadonlyArray<string | undefined | null>> = []
  const dependencies: Dependencies = {
    captureActiveThumbnail: async () => null,
    ensureFavicon: async () => null,
    ensurePreview: async () => null,
    getCachedFavicon: () => undefined,
    getCachedPreview: (tab) => ({
      capturedAt: 1,
      identity: { tabId: typeof tab === 'number' ? tab : tab.tabId, webContentsId: 1, url: '' },
      previewSource: 'native',
      previewDataUri: 'data:image/png;base64,preview',
    }),
    now: () => ++clock,
    prefetch: (urls) => {
      prefetchCalls.push([...urls])
    },
    setLivePreview: () => null,
    sessionId: () => `session-${++session}`,
  }
  return { dependencies, prefetchCalls }
}

function binding(
  source: FakeSource,
  transport: FakeTransport,
): RendererTabSwitcherRuntimeBinding {
  return {
    getContentViewElement: () => null,
    source,
    transport,
  }
}

test('Ctrl-Tab captures through the real registry callback and commits native activation', async () => {
  const { dependencies } = createDependencies()
  const captured: Array<Parameters<Dependencies['captureActiveThumbnail']>[0]> = []
  dependencies.captureActiveThumbnail = async (element) => {
    captured.push(element)
    return null
  }
  const owner = {}
  const registryService = new RendererContentViewRegistryService()
  const registry = registryService.forOwner(owner)
  const element = { id: 'active-contentview' } as unknown as ContentViewElement
  registry.bind('cell-1', element)
  registry.setActiveCellId('cell-1')
  const activations: ActivationCall[] = []
  const source = new FakeSource(sourceSnapshot({ activeTabId: 1, tabIds: [1, 2], activations }))
  const transport = new FakeTransport()
  const service = new RendererTabSwitcherService(dependencies)
  service.bind(owner, { source, transport, getContentViewElement: registryService.getActive })
  try {
    transport.emit({ kind: 'advance', shiftKey: false })
    await flushAsync()
    assert.deepEqual(captured, [element])
    assert.equal(transport.startRequests.length, 1)
    transport.emit({ kind: 'commit' })
    await flushAsync()
    assert.equal(activations.length, 1)
    assert.equal(activations[0].tabId, 2)
    assert.equal(transport.endRequests.length, 1)
  } finally {
    service.release(owner)
    registryService.release(owner)
  }
})

test('source/input subscriptions stay singular across same-owner rebinds', () => {
  const { dependencies, prefetchCalls } = createDependencies()
  const service = new RendererTabSwitcherService(dependencies)
  const owner = {}
  const firstSource = new FakeSource(sourceSnapshot({ activeTabId: 1, tabIds: [1, 2] }))
  const firstTransport = new FakeTransport()
  const firstBinding = binding(firstSource, firstTransport)

  service.bind(owner, firstBinding)
  service.bind(owner, {
    ...firstBinding,
    getContentViewElement: () => ({}) as Element,
  })

  assert.equal(firstSource.subscribeCount, 1)
  assert.equal(firstTransport.subscribeCount, 1)
  assert.equal(prefetchCalls.length, 1)

  const secondSource = new FakeSource(sourceSnapshot({ activeTabId: 3, tabIds: [3, 4] }))
  const secondTransport = new FakeTransport()
  service.bind(owner, binding(secondSource, secondTransport))

  assert.equal(firstSource.unsubscribeCount, 1)
  assert.equal(firstTransport.unsubscribeCount, 1)
  assert.equal(secondSource.subscribeCount, 1)
  assert.equal(secondTransport.subscribeCount, 1)
  assert.equal(prefetchCalls.length, 2)

  firstSource.publish(sourceSnapshot({ activeTabId: 2, tabIds: [1, 2] }))
  assert.equal(prefetchCalls.length, 2)
  secondSource.publish(sourceSnapshot({ activeTabId: 4, tabIds: [3, 4] }))
  assert.equal(prefetchCalls.length, 3)

  assert.equal(service.release(owner), true)
  assert.equal(secondSource.unsubscribeCount, 1)
  assert.equal(secondTransport.unsubscribeCount, 1)
})

test('MRU ordering selects the next target forward and backward', async (t) => {
  for (const scenario of [
    { name: 'forward', shiftKey: false, selectedIndex: 1, selectedTabId: 3 },
    { name: 'backward', shiftKey: true, selectedIndex: 2, selectedTabId: 2 },
  ]) {
    await t.test(scenario.name, async () => {
      const { dependencies } = createDependencies()
      const service = new RendererTabSwitcherService(dependencies)
      const source = new FakeSource(sourceSnapshot({ activeTabId: 1, tabIds: [1, 2, 3] }))
      const transport = new FakeTransport()
      service.bind({}, binding(source, transport))

      source.publish(sourceSnapshot({ activeTabId: 2, tabIds: [1, 2, 3] }))
      source.publish(sourceSnapshot({ activeTabId: 3, tabIds: [1, 2, 3] }))
      source.publish(sourceSnapshot({ activeTabId: 1, tabIds: [1, 2, 3] }))
      transport.emit({ kind: 'advance', shiftKey: scenario.shiftKey })
      await flushAsync()

      assert.equal(transport.startRequests.length, 1)
      const request = transport.startRequests[0]
      assert.deepEqual(request.tabs.map((tab) => tab.tabId), [1, 3, 2])
      assert.equal(request.selectedIndex, scenario.selectedIndex)
      assert.equal(request.tabs[request.selectedIndex]?.tabId, scenario.selectedTabId)
      assert.equal(service.getHighlightedTabId(), scenario.selectedTabId)
    })
  }
})

test('split-slot selection preserves slot target identity and focusedCellId on commit', async () => {
  const { dependencies } = createDependencies()
  const service = new RendererTabSwitcherService(dependencies)
  const activations: ActivationCall[] = []
  const slots = [
    singleSlot(1, 1),
    splitSlot('slot-split', [2, 3], 1),
  ]
  const source = new FakeSource(sourceSnapshot({
    activeTabId: 1,
    activations,
    slots,
    tabIds: [1, 2, 3],
  }))
  const transport = new FakeTransport()
  service.bind({}, binding(source, transport))

  source.publish(sourceSnapshot({
    activeTabId: 3,
    activations,
    slots: [singleSlot(1, 3), splitSlot('slot-split', [2, 3], 3)],
    tabIds: [1, 2, 3],
  }))
  source.publish(sourceSnapshot({
    activeTabId: 1,
    activations,
    slots,
    tabIds: [1, 2, 3],
  }))
  transport.emit({ kind: 'advance' })
  await flushAsync()

  const request = transport.startRequests[0]
  const selected = request.tabs[request.selectedIndex]
  assert.equal(selected?.tabId, 3)
  assert.equal(selected?.slotId, 'slot-split')
  assert.deepEqual(selected?.tabIds, [2, 3])
  assert.equal(selected?.previewLayout?.kind, 'split')

  transport.emit({ kind: 'commit' })
  await flushAsync()

  assert.deepEqual(activations, [{
    tabId: 3,
    options: { focusedCellId: 'cell-3', forceFocus: true },
  }])
})

test('cancel closes without activation while commit activates the selected target', async () => {
  const { dependencies } = createDependencies()
  const service = new RendererTabSwitcherService(dependencies)
  const activations: ActivationCall[] = []
  const source = new FakeSource(sourceSnapshot({ activeTabId: 1, activations, tabIds: [1, 2] }))
  const transport = new FakeTransport()
  service.bind({}, binding(source, transport))

  transport.emit({ kind: 'advance' })
  await flushAsync()
  transport.emit({ kind: 'cancel' })
  await flushAsync()

  assert.equal(transport.endRequests.length, 1)
  assert.deepEqual(activations, [])
  assert.equal(service.getHighlightedTabId(), null)

  transport.emit({ kind: 'advance' })
  await flushAsync()
  transport.emit({ kind: 'commit' })
  await flushAsync()

  assert.equal(transport.endRequests.length, 2)
  assert.deepEqual(activations, [{
    tabId: 2,
    options: { focusedCellId: 'cell-2', forceFocus: true },
  }])
  assert.equal(service.getHighlightedTabId(), null)
})

test('startup cancellation preserves the active tab through a late native-start reply', async () => {
  const { dependencies } = createDependencies()
  const service = new RendererTabSwitcherService(dependencies)
  const activations: ActivationCall[] = []
  const snapshot = sourceSnapshot({ activeTabId: 1, activations, tabIds: [1, 2] })
  snapshot.setActiveTab = async (tabId, options) => {
    activations.push({ tabId, options })
    snapshot.activeTabId = tabId
  }
  const source = new FakeSource(snapshot)
  const transport = new FakeTransport()
  const pendingStart = deferred<boolean>()
  transport.startHandler = () => pendingStart.promise
  const owner = {}
  service.bind(owner, binding(source, transport))
  try {
    transport.emit({ kind: 'advance' })
    assert.equal(transport.startRequests[0].selectedIndex, 1)
    // Main's queued startup callback must send cancellation, not commit,
    // when native Escape was pending alongside Control release.
    transport.emit({ kind: 'cancel' })
    await flushAsync()
    assert.equal(source.getSnapshot().activeTabId, 1)
    assert.deepEqual(activations, [])
    pendingStart.resolve(true)
    await flushAsync()
    assert.equal(source.getSnapshot().activeTabId, 1)
    assert.deepEqual(activations, [])
    assert.equal(service.getHighlightedTabId(), null)
  } finally {
    service.release(owner)
  }
})

test('failed and rejected starts clear the session and allow a later retry', async () => {
  const { dependencies } = createDependencies()
  const service = new RendererTabSwitcherService(dependencies)
  const source = new FakeSource(sourceSnapshot({ activeTabId: 1, tabIds: [1, 2] }))
  const transport = new FakeTransport()
  service.bind({}, binding(source, transport))

  transport.startHandler = async () => false
  transport.emit({ kind: 'advance' })
  await flushAsync()
  assert.equal(service.getHighlightedTabId(), null)

  transport.startHandler = async () => { throw new Error('native start failed') }
  transport.emit({ kind: 'advance' })
  await flushAsync()
  assert.equal(service.getHighlightedTabId(), null)

  transport.startHandler = async () => true
  transport.emit({ kind: 'advance' })
  await flushAsync()

  assert.deepEqual(transport.startRequests.map((request) => request.sessionId), [
    'session-1',
    'session-2',
    'session-3',
  ])
  assert.equal(service.getHighlightedTabId(), 2)
  assert.deepEqual(transport.indexRequests, [])
})

test('a start that resolves after release is ended and cannot publish stale state', async () => {
  const { dependencies } = createDependencies()
  const service = new RendererTabSwitcherService(dependencies)
  const owner = {}
  const activations: ActivationCall[] = []
  const source = new FakeSource(sourceSnapshot({ activeTabId: 1, activations, tabIds: [1, 2] }))
  const transport = new FakeTransport()
  const pendingStart = deferred<boolean>()
  transport.startHandler = () => pendingStart.promise
  service.bind(owner, binding(source, transport))

  transport.emit({ kind: 'advance' })
  assert.equal(transport.startRequests.length, 1)
  assert.equal(service.release(owner), true)
  await flushAsync()
  assert.deepEqual(transport.endRequests, [{ sessionId: 'session-1' }])

  pendingStart.resolve(true)
  await flushAsync()

  assert.deepEqual(transport.endRequests, [
    { sessionId: 'session-1' },
    { sessionId: 'session-1' },
  ])
  assert.equal(service.getHighlightedTabId(), null)
  assert.deepEqual(activations, [])
})

test('a replaced owner ignores a stale start without disturbing the new owner session', async () => {
  const { dependencies } = createDependencies()
  const service = new RendererTabSwitcherService(dependencies)
  const firstTransport = new FakeTransport()
  const pendingStart = deferred<boolean>()
  firstTransport.startHandler = () => pendingStart.promise
  service.bind({}, binding(
    new FakeSource(sourceSnapshot({ activeTabId: 1, tabIds: [1, 2] })),
    firstTransport,
  ))
  firstTransport.emit({ kind: 'advance' })

  const secondOwner = {}
  const secondTransport = new FakeTransport()
  const secondSource = new FakeSource(sourceSnapshot({ activeTabId: 11, tabIds: [11, 12] }))
  service.bind(secondOwner, binding(secondSource, secondTransport))
  secondTransport.emit({ kind: 'advance' })
  await flushAsync()
  assert.equal(service.getHighlightedTabId(), 12)

  pendingStart.resolve(true)
  await flushAsync()

  assert.deepEqual(firstTransport.endRequests, [
    { sessionId: 'session-1' },
    { sessionId: 'session-1' },
  ])
  assert.equal(service.getHighlightedTabId(), 12)
  assert.equal(secondTransport.endRequests.length, 0)
})

test('highlighted tab external-store publication follows advance and close transitions', async () => {
  const { dependencies } = createDependencies()
  const service = new RendererTabSwitcherService(dependencies)
  const source = new FakeSource(sourceSnapshot({ activeTabId: 1, tabIds: [1, 2, 3] }))
  const transport = new FakeTransport()
  const publications: Array<number | null> = []
  const unsubscribe = service.subscribeHighlightedTabId(() => {
    publications.push(service.getHighlightedTabId())
  })
  service.bind({}, binding(source, transport))

  transport.emit({ kind: 'advance' })
  await flushAsync()
  transport.emit({ kind: 'advance' })
  await flushAsync()
  transport.emit({ kind: 'cancel' })
  await flushAsync()

  assert.deepEqual(publications, [2, 3, null])
  assert.deepEqual(transport.indexRequests, [{
    sessionId: 'session-1',
    selectedIndex: 2,
  }])

  unsubscribe()
  transport.emit({ kind: 'advance' })
  await flushAsync()
  assert.deepEqual(publications, [2, 3, null])
})

test('source removal prunes old activity before a tab is reintroduced', async () => {
  const { dependencies } = createDependencies()
  const service = new RendererTabSwitcherService(dependencies)
  const source = new FakeSource(sourceSnapshot({ activeTabId: 1, tabIds: [1, 3, 2] }))
  const transport = new FakeTransport()
  service.bind({}, binding(source, transport))

  source.publish(sourceSnapshot({ activeTabId: 2, tabIds: [1, 3, 2] }))
  source.publish(sourceSnapshot({ activeTabId: 1, tabIds: [1, 3] }))
  source.publish(sourceSnapshot({ activeTabId: 1, tabIds: [1, 3, 2] }))
  transport.emit({ kind: 'advance' })
  await flushAsync()

  const request = transport.startRequests[0]
  assert.deepEqual(request.tabs.map((tab) => tab.tabId), [1, 3, 2])
  assert.equal(request.tabs[request.selectedIndex]?.tabId, 3)
  assert.equal(service.getHighlightedTabId(), 3)
})

test('Ctrl-Tab skips missing and synthetic previews before limiting the MRU list', async () => {
  const { dependencies } = createDependencies()
  const realPreview = dependencies.getCachedPreview
  dependencies.getCachedPreview = (tab) => {
    const id = typeof tab === 'number' ? tab : tab.tabId
    if (id === 1) return undefined
    const source = realPreview(tab)!
    return id === 3 ? { ...source, previewSource: 'synthetic' } : source
  }
  const activations: ActivationCall[] = []
  const source = new FakeSource(sourceSnapshot({
    activeTabId: 1, activations, tabIds: [1, 2, 3, 4, 5, 6, 7, 8],
  }))
  const transport = new FakeTransport()
  new RendererTabSwitcherService(dependencies).bind({}, binding(source, transport))

  transport.emit({ kind: 'advance' })
  await flushAsync()
  const request = transport.startRequests[0]
  assert.deepEqual(request.tabs.map((tab) => tab.tabId), [2, 4, 5, 6, 7])
  assert.equal(request.selectedIndex, 0)
  transport.emit({ kind: 'advance', shiftKey: true })
  transport.emit({ kind: 'commit' })
  await flushAsync()
  assert.equal(activations[0].tabId, 7)
})

test('a split with one captured pane is selectable from a tab without a preview', async () => {
  const { dependencies } = createDependencies()
  const realPreview = dependencies.getCachedPreview
  dependencies.getCachedPreview = (tab) => {
    if (typeof tab === 'number' || tab.tabId === 1) return undefined
    const source = realPreview(tab)!
    return tab.tabId === 2 ? { ...source, previewSource: 'synthetic' } : source
  }
  const activations: ActivationCall[] = []
  const source = new FakeSource(sourceSnapshot({
    activeTabId: 1, activations, tabIds: [1, 2, 3],
    slots: [singleSlot(1, 1), splitSlot('split', [2, 3], 1)],
  }))
  const transport = new FakeTransport()
  new RendererTabSwitcherService(dependencies).bind({}, binding(source, transport))
  transport.emit({ kind: 'advance', shiftKey: true })
  await flushAsync()
  const request = transport.startRequests[0]
  assert.deepEqual(request.tabs.map((tab) => tab.slotId), ['split'])
  const layout = request.tabs[0].previewLayout
  assert.equal(layout?.kind, 'split')
  assert.deepEqual(layout.children.map((pane) => pane.kind === 'leaf' && pane.preview), [
    undefined,
    'data:image/png;base64,preview',
  ])
  assert.equal(request.selectedIndex, 0)
  transport.emit({ kind: 'commit' })
  await flushAsync()
  assert.equal(activations[0].options?.focusedCellId, 'cell-2')
})
