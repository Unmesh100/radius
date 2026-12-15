import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import type {
  WebContentsHandle,
  WebContentsObservedState,
} from '../../src/renderer/features/tabs/lib/tab-manager.ts'
import { deriveBrowserState } from '../../src/renderer/features/tabs/hooks/use-tab-manager-snapshot.ts'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.includes('?inline')) {
      return {
        shortCircuit: true,
        url: `data:text/javascript,export default ${JSON.stringify('data:image/png;base64,test')}`,
      }
    }
    return nextResolve(specifier, context)
  },
})

const { TabManager } = await import('../../src/renderer/features/tabs/lib/tab-manager.ts')
const { getTerminalPageFaviconDataUri } = await import('../../src/renderer/features/tabs/lib/chat-page-favicon.ts')

for (const count of [30, 70, 200, 1000]) {
  test(`authoritative snapshot duplicate validation is linear at ${count} IDs`, () => {
    const fixture = installWebContentsCreate()
    try {
      const manager = new TabManager({ defaultUrl: 'radius://newtab' })
      let reads = 0
      const ids = new Proxy(Array.from({ length: count }, (_, i) => i + 1), {
        get(target, property, receiver) {
          if (typeof property === 'string' && /^(0|[1-9]\d*)$/.test(property)) reads += 1
          return Reflect.get(target, property, receiver)
        },
      })
      assert.equal(manager.foldNativeSnapshotOrder(ids), true)
      console.log(`ALGORITHM snapshot-ids tabs=${count} idReads=${reads}`)
      assert.ok(reads <= 8 * count, `ID reads ${reads} exceed the linear bound ${8 * count}`)
      assert.deepEqual(manager.list(), [], 'An ID-only snapshot must not invent or hydrate handles')
    } finally { fixture.restoreWindow() }
  })
}

test('linear duplicate validation rejects before mutating order, including NaN and signed zero', t => {
  const fixture = installWebContentsCreate()
  const errors: unknown[][] = []
  t.mock.method(console, 'error', (...args: unknown[]) => { errors.push(args) })
  try {
    const manager = new TabManager({ defaultUrl: 'radius://newtab' })
    const first = fixture.createNativeTab('https://fixture.invalid/first')
    const second = fixture.createNativeTab('https://fixture.invalid/second')
    manager.adopt(first); manager.adopt(second)
    const before = manager.list()
    errors.length = 0
    for (const ids of [[second.id, first.id, second.id], [NaN], [0, -0]]) {
      assert.equal(manager.foldNativeSnapshotOrder(ids), false)
      assert.equal(manager.list(), before)
      assert.deepEqual(manager.list(), [first, second])
    }
    assert.deepEqual(errors.map(args => args[1]), [
      { duplicateIds: [second.id] }, { duplicateIds: [NaN] }, { duplicateIds: [0] },
    ])
  } finally { fixture.restoreWindow() }
})

for (const scenario of [
  'explicit-target', 'missing-target', 'target-destroyed-in-queue',
  'native-active', 'no-native-active', 'invalid-native-active',
] as const) {
  test(`close-active never substitutes a highlighted neighbor: ${scenario}`, async () => {
    const { createNativeTab, restoreWindow } = installWebContentsCreate()
    try {
      const manager = new TabManager({ defaultUrl: 'radius://newtab' })
      const neighbor = createNativeTab('https://fixture.invalid/neighbor')
      const selected = createNativeTab('radius://terminal')
      Object.defineProperty(neighbor, 'highlighted', { value: true })
      Object.defineProperty(selected, 'highlighted', { value: true })
      manager.adopt(neighbor)
      manager.adopt(selected)
      const getSnapshot = window.webContents.getCurrentWindowSnapshot
      window.webContents.getCurrentWindowSnapshot = () => ({
        ...getSnapshot(),
        activeTabId: scenario === 'no-native-active' ? null
          : scenario === 'invalid-native-active' ? 999 : selected.id,
      })
      const requested: number[] = []
      const prepared: number[] = []
      window.browserShell.closeNativeActiveTabFast = async (request) => {
        requested.push(request.tabId)
        return { closed: false, reason: 'fixture-blocked', activeTabId: selected.id,
          revision: 2, layoutRevision: 2 }
      }
      const explicit = scenario === 'missing-target' ? 999
        : scenario === 'explicit-target' || scenario === 'target-destroyed-in-queue'
          ? selected.id : undefined
      const pending = manager.requestCloseActiveTab({
        ...(explicit === undefined ? {} : { activeTabId: explicit }),
        beforeClose: (handle) => { prepared.push(handle.id); return undefined },
      })
      if (scenario === 'target-destroyed-in-queue') selected.destroy()
      await pending
      const expected = scenario === 'explicit-target' || scenario === 'native-active'
        ? [selected.id] : []
      assert.deepEqual(requested, expected)
      assert.deepEqual(prepared, expected, 'no restore metadata for an unintended tab')
      assert.equal(neighbor.isDestroyed, false)
    } finally { restoreWindow() }
  })
}

class FakeWebContents extends EventTarget {
  readonly id: number
  url: string
  title = ''
  favicon?: string | null
  favicons?: string[]
  loading = false
  canGoBack = false
  canGoForward = false
  isDestroyed = false
  metadata?: unknown
  readonly platformApis = {
    install: () => () => {},
  }
  private readonly observedStateListeners = new Set<(state: WebContentsObservedState) => void>()

  constructor(id: number, url: string, initialObservedState: Partial<WebContentsObservedState> = {}) {
    super()
    this.id = id
    this.url = url
    this.applyObservedState(initialObservedState)
  }

  observeState(listener: (state: WebContentsObservedState) => void): () => void {
    this.observedStateListeners.add(listener)
    return () => {
      this.observedStateListeners.delete(listener)
    }
  }

  pushObservedState(state: WebContentsObservedState): void {
    this.applyObservedState(state)
    for (const listener of this.observedStateListeners) {
      listener(state)
    }
  }

  private applyObservedState(state: Partial<WebContentsObservedState>): void {
    if (state.url !== undefined) this.url = state.url
    if (state.title !== undefined) this.title = state.title
    if (state.favicon !== undefined) this.favicon = state.favicon
    if (state.favicons !== undefined) this.favicons = state.favicons
    if (state.loading !== undefined) this.loading = state.loading
    if (state.canGoBack !== undefined) this.canGoBack = state.canGoBack
    if (state.canGoForward !== undefined) this.canGoForward = state.canGoForward
    if (Object.prototype.hasOwnProperty.call(state, 'metadata')) {
      this.metadata = state.metadata
    }
  }

  loadURL(url: string): void {
    this.url = url
  }

  setMetadata(metadata: unknown): boolean {
    this.metadata = metadata
    return true
  }

  reload(): void {}

  resetZoom(): void {}

  stop(): void {}

  goBack(): void {}

  goForward(): void {}

  destroy(): void {
    this.isDestroyed = true
  }
}

function installWebContentsCreate() {
  let id = 0
  let revision = 0
  let layoutRevision = 0
  const created: FakeWebContents[] = []
  const moveTransactions: Array<{ placement: unknown; tabIds: number[] }> = []
  const closeMetadataSnapshots: unknown[][] = []
  const closeOptions: BrowserShellElectronWebContentsCloseTabsOptions[] = []
  let closeTabsResult: BrowserShellElectronWebContentsCloseTabsResult | null = null
  const previousWindow = (globalThis as { window?: unknown }).window
  const previousDocument = (globalThis as { document?: unknown }).document

  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      documentElement: {
        clientWidth: 1280,
        clientHeight: 800,
        dataset: {},
      },
    },
  })

  const snapshot = (): BrowserShellElectronWebContentsCurrentWindowSnapshot => ({
    revision,
    ids: created.map((tab) => tab.id),
    membershipComplete: true,
    handles: [...created] as unknown as ElectronWebContents[],
    states: created.map((tab) => ({
      id: tab.id,
      url: tab.url,
      title: tab.title,
      ...(tab.favicon !== undefined ? { favicon: tab.favicon } : {}),
      ...(tab.favicons !== undefined ? { favicons: tab.favicons } : {}),
      loading: tab.loading,
      canGoBack: tab.canGoBack,
      canGoForward: tab.canGoForward,
      metadata: tab.metadata,
    })),
    groups: [],
    layout: {
      slots: created.map((tab) => ({
        id: `slot-${tab.id}`,
        root: { kind: 'leaf', id: `cell-${tab.id}`, tabId: tab.id },
      })),
      activeSlotId: created.length > 0 ? `slot-${created[0]?.id}` : null,
      focusedCellId: created.length > 0 ? `cell-${created[0]?.id}` : null,
    },
    layoutRevision,
    validation: { valid: true, issues: [] },
  })

  const createTab = (options: Partial<BrowserShellElectronWebContentsCreateTabOptions> = {}) => {
    id += 1
    const wc = new FakeWebContents(
      id,
      options.url ?? 'about:blank',
      {
        ...(options.initialObservedState ?? {}),
        ...(options.metadata !== undefined ? { metadata: options.metadata } : {}),
      },
    )
    created.push(wc)
    revision += 1
    layoutRevision += 1
    return wc
  }

  const resolveTransactionRef = (
    ref: BrowserShellElectronWebContentsTabTransactionRef,
    refs: Record<string, FakeWebContents>,
  ): FakeWebContents | null => {
    if (typeof ref === 'number') {
      return created.find((tab) => tab.id === ref) ?? null
    }
    if (ref && typeof ref === 'object' && 'ref' in ref) {
      return refs[ref.ref] ?? null
    }
    return ref as unknown as FakeWebContents
  }

  const resolvePlacementIndex = (
    placement: BrowserShellElectronWebContentsPlacement | number | undefined,
  ): number => {
    if (typeof placement === 'number') {
      return Math.max(0, Math.min(created.length, Math.floor(placement)))
    }
    if (placement && typeof placement === 'object') {
      if ('index' in placement && typeof placement.index === 'number') {
        return Math.max(0, Math.min(created.length, Math.floor(placement.index)))
      }
      if ('after' in placement) {
        const after = typeof placement.after === 'number'
          ? created.find((tab) => tab.id === placement.after)
          : placement.after as FakeWebContents | undefined
        const afterIndex = after ? created.indexOf(after) : -1
        return afterIndex >= 0 ? afterIndex + 1 : created.length
      }
      if ('before' in placement) {
        const before = typeof placement.before === 'number'
          ? created.find((tab) => tab.id === placement.before)
          : placement.before as FakeWebContents | undefined
        const beforeIndex = before ? created.indexOf(before) : -1
        return beforeIndex >= 0 ? beforeIndex : created.length
      }
    }
    return created.length
  }

  const moveTabs = (
    tabs: readonly BrowserShellElectronWebContentsTabTransactionRef[],
    placement: BrowserShellElectronWebContentsPlacement | number | undefined,
    refs: Record<string, FakeWebContents> = {},
  ) => {
    const handles = tabs
      .map((tab) => resolveTransactionRef(tab, refs))
      .filter((tab): tab is FakeWebContents => Boolean(tab))
    if (handles.length === 0) return
    for (const handle of handles) {
      const index = created.indexOf(handle)
      if (index >= 0) created.splice(index, 1)
    }
    const index = resolvePlacementIndex(placement)
    created.splice(index, 0, ...handles)
    moveTransactions.push({ placement, tabIds: handles.map((tab) => tab.id) })
    revision += 1
    layoutRevision += 1
  }

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      screen: {
        width: 1280,
        height: 800,
        availWidth: 1280,
        availHeight: 800,
      },
      dispatchEvent: () => true,
      browserShell: {
        getContentViewKeybindingsPreloadPath: () => undefined,
      },
      webContents: {
        applyTabTransaction: (transaction: BrowserShellElectronWebContentsTabTransaction) => {
          const refs: Record<string, FakeWebContents> = {}
          const result: BrowserShellElectronWebContentsTabTransactionResult = {
            acceptedRevision: revision + 1,
            acceptedLayoutRevision: layoutRevision + 1,
            snapshot: snapshot(),
            createdTabs: {},
            createdTabIds: {},
            groupIds: {},
          }
          for (const operation of transaction.operations) {
            if (operation.type === 'createTab') {
              const wc = createTab(operation.options)
              if (operation.ref) {
                refs[operation.ref] = wc
                result.createdTabs[operation.ref] = wc as unknown as ElectronWebContents
                result.createdTabIds[operation.ref] = wc.id
              }
            } else if (operation.type === 'moveTabs') {
              moveTabs(operation.tabs, operation.placement, refs)
            }
          }
          result.acceptedRevision = revision
          result.acceptedLayoutRevision = layoutRevision
          result.snapshot = snapshot()
          return result
        },
        closeTabs: async (tabs: readonly FakeWebContents[], options: BrowserShellElectronWebContentsCloseTabsOptions = {}) => {
          closeOptions.push(options)
          closeMetadataSnapshots.push(tabs.map((tab) => tab.metadata))
          return closeTabsResult ?? {
            acceptedRevision: revision,
            acceptedLayoutRevision: layoutRevision,
            closedTabIds: [],
            blockedTabIds: tabs.map((tab) => tab.id),
            results: Object.fromEntries(
              tabs.map((tab) => [tab.id, { closed: false, reason: 'blocked' }]),
            ),
          }
        },
        createActiveTab: async (options?: BrowserShellElectronWebContentsCreateActiveTabOptions) => {
          const tab = createTab({ ...options, active: true })
          return {
            tab: tab as unknown as ElectronWebContents,
            tabId: tab.id,
            acceptedRevision: revision,
            acceptedLayoutRevision: layoutRevision,
            snapshot: snapshot(),
            ids: created.map((candidate) => candidate.id),
          }
        },
        fromId: (tabId: number) => created.find((tab) => tab.id === tabId) ?? null,
        fromIds: (tabIds: readonly number[]) => tabIds
          .map((tabId) => created.find((tab) => tab.id === tabId) ?? null)
          .filter((tab): tab is FakeWebContents => tab !== null),
        getAll: () => [...created],
        tabStripStore: {
          subscribe: () => () => {},
          getSnapshot: () => ({
            revision, layoutRevision,
            ids: created.filter((tab) => !tab.isDestroyed).map((tab) => tab.id),
            activeTabId: created.find((tab) => !tab.isDestroyed)?.id ?? null,
            pinnedTabIds: [],
          }),
        },
        getCurrentWindowSnapshot: snapshot,
        moveTabs: (tabs: readonly BrowserShellElectronWebContentsRef[], options: { placement: BrowserShellElectronWebContentsPlacement }) => {
          moveTabs(tabs, options.placement)
          return { handles: [...created], order: created.map((tab) => tab.id) }
        },
        prewarmBlankTabs: () => {},
      },
    },
  })
  return {
    created,
    createNativeTab: (url: string) => createTab({ url }),
    replaceNativeWrapper: (tabId: number) => {
      const index = created.findIndex((tab) => tab.id === tabId)
      if (index < 0) return null
      const previous = created[index]
      const replacement = new FakeWebContents(tabId, previous.url, {
        title: previous.title,
        loading: previous.loading,
        canGoBack: previous.canGoBack,
        canGoForward: previous.canGoForward,
        metadata: previous.metadata,
      })
      created[index] = replacement
      return replacement
    },
    closeMetadataSnapshots,
    closeOptions,
    moveTransactions,
    setCloseTabsResult: (result: BrowserShellElectronWebContentsCloseTabsResult | null) => {
      closeTabsResult = result
    },
    restoreWindow: () => {
      if (previousWindow === undefined) {
        delete (globalThis as { window?: unknown }).window
      } else {
        Object.defineProperty(globalThis, 'window', {
          configurable: true,
          value: previousWindow,
        })
      }
      if (previousDocument === undefined) {
        delete (globalThis as { document?: unknown }).document
      } else {
        Object.defineProperty(globalThis, 'document', {
          configurable: true,
          value: previousDocument,
        })
      }
    },
  }
}

function waitForTabManagerSnapshotEmit(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

test('terminal split transaction publishes the final destination, title and favicon before navigation', () => {
  const { createNativeTab, restoreWindow } = installWebContentsCreate()
  try {
    const manager = new TabManager({ defaultUrl: 'radius://newtab' })
    const anchor = createNativeTab('about:blank')
    manager.adopt(anchor)
    const url = 'radius://terminal/?scopeId=split&conversationId=split&terminalInstanceId=one&allowHomeDirectory=1'
    const result = manager.splitWithNewTab(anchor, url, { direction: 'down' })
    const created = result.snapshot.states.find(state => state.id === result.tab.id)
    assert.equal(created?.url, url)
    assert.equal(created?.title, 'Home')
    assert.equal(created?.favicon, getTerminalPageFaviconDataUri())
    assert.deepEqual(created?.favicons, [getTerminalPageFaviconDataUri()])
    assert.equal(manager.observedState(result.tab)?.url, url)
  } finally { restoreWindow() }
})

for (const transport of ['active', 'batch'] as const) {
  for (const echoBeforeReply of [false, true]) {
    test(`compact ${transport} close retains unloaded project tabs (echo first: ${echoBeforeReply})`, async () => {
      const { createNativeTab, restoreWindow } = installWebContentsCreate()
      try {
        const manager = new TabManager({ defaultUrl: 'radius://newtab' })
        const pin = createNativeTab('radius://terminal/?allowHomeDirectory=1')
        const home = createNativeTab('radius://terminal/?projectPath=/tmp/fixture')
        const settings = createNativeTab('radius://project-settings/?projectPath=/tmp/fixture')
        const closing = createNativeTab('radius://terminal/?allowHomeDirectory=1')
        // Restored background members exist natively without JS handles.
        manager.adopt(pin)
        manager.adopt(closing)
        let nativeIds = [pin.id, closing.id, home.id, settings.id]
        const nativeOrder = [...nativeIds]
        window.webContents.tabStripStore.getSnapshot = () => ({
          revision: 7, layoutRevision: 4, ids: nativeIds,
          activeTabId: closing.id, pinnedTabIds: [pin.id, closing.id],
        })
        window.webContents.getCurrentWindowSnapshot = () => {
          assert.fail('compact close must not synchronously serialize the full window')
        }
        window.webContents.fromIds = () => {
          assert.fail('closing a pin must not materialize background project tabs')
        }
        const nativeClose = () => {
          if (echoBeforeReply) nativeIds = nativeIds.filter(id => id !== closing.id)
          return {
            acceptedRevision: 8, acceptedLayoutRevision: 5, snapshotDeferred: true,
            activeTabId: pin.id, closedTabIds: [closing.id], blockedTabIds: [],
            results: { [closing.id]: { closed: true } },
          }
        }
        window.browserShell.closeNativeActiveTabFast = async () => {
          nativeClose()
          return { closed: true, activeTabId: pin.id, revision: 8, layoutRevision: 5 }
        }
        window.webContents.closeTabs = async () => nativeClose()
        const result = transport === 'active'
          ? (await manager.requestCloseActiveTab({
              activeTabId: closing.id,
              beforeClose: (_handle, context) => {
                assert.deepEqual(context.orderedTabIds, nativeOrder)
                assert.equal(context.tabIndex, nativeOrder.indexOf(closing.id))
              },
            })).closeResult
          : await manager.requestCloseTabs([closing])
        assert.deepEqual(result.ids, [pin.id, home.id, settings.id])
        assert.deepEqual(result.closedTabIds, [closing.id])
        assert.deepEqual(manager.list().map(tab => tab.id), [pin.id])
      } finally { restoreWindow() }
    })
  }
}

test('file and chat tabs run unload handling instead of the internal-page fast close', async () => {
  const { closeOptions, createNativeTab, restoreWindow } = installWebContentsCreate()
  try {
    const manager = new TabManager({ defaultUrl: 'radius://newtab' })
    for (const url of ['radius://files/?path=%2Ftmp%2Fconfig.toml', 'radius://chat/?id=running', 'radius://chat/', 'radius://newtab', 'https://example.test/']) {
      const handle = createNativeTab(url) as unknown as WebContentsHandle
      manager.adopt(handle)
      await manager.requestCloseTabs([handle])
    }
    assert.deepEqual(closeOptions.map((options) => options.waitForBeforeUnload), [true, true, true, false, true])
    assert.deepEqual(closeOptions.map((options) => options.chromePhase), [undefined, undefined, undefined, 'fast-if-no-beforeunload', undefined])
  } finally {
    restoreWindow()
  }
})

for (const transport of ['browser-window-ipc', 'renderer-mojo', 'revision-guarded-mojo']) {
  for (const confirmClose of [true, false]) {
    test(`active close retries beforeunload through ${transport} and respects confirm=${confirmClose}`, async () => {
      const { closeOptions, createNativeTab, restoreWindow, setCloseTabsResult } = installWebContentsCreate()
      try {
        const manager = new TabManager({ defaultUrl: 'radius://newtab' })
        const handle = createNativeTab('radius://newtab') as unknown as WebContentsHandle
        manager.adopt(handle)
        const phases: string[] = []
        const expectedRevision = transport === 'revision-guarded-mojo' ? 1 : undefined
        let fastCloseCount = 0
        if (transport === 'browser-window-ipc') {
          Object.assign(window.browserShell, {
            closeNativeActiveTabFast: async () => {
              fastCloseCount += 1
              return { closed: false, reason: 'beforeunload-required', activeTabId: handle.id }
            },
          })
        } else {
          assert.ok(window.webContents)
          Object.assign(window.webContents, {
            closeActiveTab: async (options: BrowserShellElectronWebContentsCloseActiveTabOptions) => {
              fastCloseCount += 1
              assert.equal(options.expectedRevision, expectedRevision)
              return {
                closedTabIds: [],
                blockedTabIds: [handle.id],
                results: { [handle.id]: { closed: false, reason: 'beforeunload-required' } },
              }
            },
          })
          const closeTabs = window.webContents.closeTabs
          window.webContents.closeTabs = async (tabs, options = {}) => {
            if (options.expectedRevision !== undefined) {
              return {
                acceptedRevision: 1,
                acceptedLayoutRevision: 1,
                closedTabIds: [],
                blockedTabIds: [handle.id],
                results: { [handle.id]: { closed: false, reason: 'beforeunload-required' } },
              }
            }
            return closeTabs(tabs, options)
          }
        }
        setCloseTabsResult({
          acceptedRevision: 1,
          acceptedLayoutRevision: 1,
          ids: confirmClose ? [] : [handle.id],
          closedTabIds: confirmClose ? [handle.id] : [],
          blockedTabIds: confirmClose ? [] : [handle.id],
          results: { [handle.id]: { closed: confirmClose } },
        })

        const result = await manager.requestCloseActiveTab({
          activeTabId: handle.id,
          ...(expectedRevision !== undefined ? { expectedRevision } : {}),
          beforeClose: (_handle, context) => { phases.push(context.phase) },
        })

        assert.equal(fastCloseCount, 1)
        assert.equal(closeOptions.length, 1)
        assert.equal(closeOptions[0].waitForBeforeUnload, true)
        assert.equal(closeOptions[0].chromePhase, 'wait-for-close')
        assert.equal(closeOptions[0].expectedRevision, undefined)
        assert.deepEqual(phases, ['initial', 'beforeunload-retry'])
        assert.deepEqual(result.closeResult.closedTabIds, confirmClose ? [handle.id] : [])
        assert.deepEqual(manager.list().map((tab) => tab.id), confirmClose ? [] : [handle.id])
      } finally {
        restoreWindow()
      }
    })
  }
}

for (const remaining of [0, 1]) {
  test(`deferred active close reconciles native order with ${remaining} remaining tabs`, async () => {
    const { createNativeTab, restoreWindow } = installWebContentsCreate()
    try {
      const manager = new TabManager({ defaultUrl: 'radius://newtab' })
      const closing = createNativeTab('about:blank')
      manager.adopt(closing)
      const retained = remaining ? createNativeTab('https://retained.example/') : null
      if (retained) manager.adopt(retained)
      const initial = window.webContents.getCurrentWindowSnapshot()
      const ids = retained ? [retained.id] : []
      const committed = {
        ...initial,
        revision: initial.revision + 1,
        layoutRevision: initial.layoutRevision + 1,
        ids,
        activeTabId: retained?.id ?? null,
        handles: initial.handles.filter(tab => ids.includes(tab.id)),
        states: initial.states.filter(tab => ids.includes(tab.id)),
        layout: {
          slots: initial.layout.slots.filter(slot => slot.id !== `slot-${closing.id}`),
          activeSlotId: retained ? `slot-${retained.id}` : null,
          focusedCellId: retained ? `cell-${retained.id}` : null,
        },
      }
      let reads = 0
      window.webContents.closeActiveTab = async () => {
        closing.destroy()
        window.webContents.getCurrentWindowSnapshot = () => { reads += 1; return committed }
        return {
          acceptedRevision: committed.revision,
          acceptedLayoutRevision: committed.layoutRevision,
          snapshotDeferred: true,
          closedTabIds: [closing.id], blockedTabIds: [],
          results: { [closing.id]: { closed: true } },
        }
      }
      const { closeResult } = await manager.requestCloseActiveTab({
        activeTabId: closing.id, expectedRevision: initial.revision,
      })
      assert.equal(reads, 1)
      assert.equal(closeResult.snapshot, committed)
      assert.deepEqual(manager.list().map(tab => tab.id), ids)
    } finally { restoreWindow() }
  })
}

test('revision conflicts reject active close without retrying or detaching the tab', async () => {
  const { closeOptions, createNativeTab, restoreWindow } = installWebContentsCreate()
  try {
    const manager = new TabManager({ defaultUrl: 'radius://newtab' })
    const handle = createNativeTab('radius://files/?path=%2Ftmp%2Fconfig.toml') as unknown as WebContentsHandle
    manager.adopt(handle)
    const phases: string[] = []
    const conflict = Object.assign(new Error('Revision conflict'), { code: 'REVISION_CONFLICT' })
    assert.ok(window.webContents)
    Object.assign(window.browserShell, {
      closeNativeActiveTabFast: async () => { assert.fail('revision-guarded close must use the native revision-aware API') },
    })
    Object.assign(window.webContents, {
      closeActiveTab: async (options: BrowserShellElectronWebContentsCloseActiveTabOptions) => {
        assert.equal(options.expectedRevision, 0)
        throw conflict
      },
    })

    await assert.rejects(manager.requestCloseActiveTab({
      activeTabId: handle.id,
      expectedRevision: 0,
      beforeClose: (_handle, context) => { phases.push(context.phase) },
    }), (error) => error === conflict)

    assert.deepEqual(phases, ['initial'])
    assert.equal(closeOptions.length, 0)
    assert.deepEqual(manager.list().map((tab) => tab.id), [handle.id])
  } finally {
    restoreWindow()
  }
})

function createThrowingWebContents(id: number): WebContentsHandle {
  const fail = (field: string): never => {
    throw new Error(`${field} getter should not be read`)
  }
  return {
    id,
    isDestroyed: false,
    get url(): string {
      return fail('url')
    },
    get title(): string {
      return fail('title')
    },
    get loading(): boolean {
      return fail('loading')
    },
    get loadProgress(): number {
      return fail('loadProgress')
    },
    get canGoBack(): boolean {
      return fail('canGoBack')
    },
    get canGoForward(): boolean {
      return fail('canGoForward')
    },
    get devToolsOpened(): boolean {
      return fail('devToolsOpened')
    },
    get browserTabId(): number {
      return fail('browserTabId')
    },
    get browserWindowId(): number {
      return fail('browserWindowId')
    },
    get openerTabId(): number {
      return fail('openerTabId')
    },
    get pinned(): boolean {
      return fail('pinned')
    },
    get highlighted(): boolean {
      return fail('highlighted')
    },
    get groupId(): number {
      return fail('groupId')
    },
    get frozen(): boolean {
      return fail('frozen')
    },
    get discarded(): boolean {
      return fail('discarded')
    },
    get needsAttention(): boolean {
      return fail('needsAttention')
    },
    get autoDiscardable(): boolean {
      return fail('autoDiscardable')
    },
    get audible(): boolean {
      return fail('audible')
    },
    get muted(): boolean {
      return fail('muted')
    },
    get mediaCapture(): unknown {
      return fail('mediaCapture')
    },
    get favicons(): string[] {
      return fail('favicons')
    },
    get favicon(): string {
      return fail('favicon')
    },
  } as unknown as WebContentsHandle
}

test('TabManager snapshot reference is stable until the manager changes', async () => {
  const { restoreWindow } = installWebContentsCreate()
  try {
    const manager = new TabManager({ defaultUrl: 'radius://newtab' })
    const first = manager.getSnapshot()
    assert.equal(manager.getSnapshot(), first)

    manager.open()
    await waitForTabManagerSnapshotEmit()
    const second = manager.getSnapshot()
    assert.notEqual(second, first)
    assert.equal(manager.getSnapshot(), second)
  } finally {
    restoreWindow()
  }
})

test('TabManager skips identical observed-state updates', () => {
  const { restoreWindow } = installWebContentsCreate()
  try {
    const manager = new TabManager({ defaultUrl: 'radius://newtab' })
    const tab = manager.open()
    let emitCount = 0
    const unsubscribe = manager.subscribe(() => {
      emitCount += 1
    })

    manager.updateObservedState(tab, { pinned: true })
    manager.updateObservedState(tab, { pinned: true })

    unsubscribe()
    assert.equal(emitCount, 1)
  } finally {
    restoreWindow()
  }
})

test('TabManager publishes canonical native activation observer updates without timer suppression', async () => {
  const { restoreWindow } = installWebContentsCreate()
  try {
    const manager = new TabManager({ defaultUrl: 'radius://newtab' })
    const first = manager.open() as unknown as FakeWebContents
    const second = manager.open() as unknown as FakeWebContents
    await waitForTabManagerSnapshotEmit()
    manager.updateObservedState(first as unknown as WebContentsHandle, { highlighted: true })
    manager.updateObservedState(second as unknown as WebContentsHandle, { highlighted: false })

    let emitCount = 0
    const unsubscribe = manager.subscribe(() => {
      emitCount += 1
    })
    first.pushObservedState({ highlighted: false, topEdgeColor: null })
    second.pushObservedState({ highlighted: true, frozen: false, topEdgeColor: '#ffffff' })
    await waitForTabManagerSnapshotEmit()
    unsubscribe()
    assert.ok(emitCount > 0)
    assert.equal(manager.observedState(first as unknown as WebContentsHandle)?.highlighted, false)
    assert.equal(manager.observedState(second as unknown as WebContentsHandle)?.highlighted, true)
    assert.equal(manager.observedState(second as unknown as WebContentsHandle)?.frozen, false)
    assert.equal(
      manager.observedState(second as unknown as WebContentsHandle)?.topEdgeColor,
      '#ffffff',
    )
  } finally {
    restoreWindow()
  }
})

test('TabManager publishes canonical lifecycle snapshot folds', async () => {
  const { restoreWindow } = installWebContentsCreate()
  try {
    const manager = new TabManager({ defaultUrl: 'radius://newtab' })
    const tab = manager.open()
    await waitForTabManagerSnapshotEmit()
    let emitCount = 0
    const unsubscribe = manager.subscribe(() => {
      emitCount += 1
    })
    const before = manager.getSnapshot()

    const changed = manager.foldNativeSnapshotStates([
      {
        id: tab.id,
        frozen: true,
        discarded: false,
        autoDiscardable: true,
        materialized: true,
      },
    ])

    unsubscribe()
    assert.equal(changed, true)
    assert.equal(emitCount, 1)
    assert.notEqual(manager.getSnapshot(), before)
    assert.equal(manager.observedState(tab)?.frozen, true)
    assert.equal(manager.observedState(tab)?.discarded, false)
    assert.equal(manager.observedState(tab)?.autoDiscardable, true)
    assert.equal(manager.observedState(tab)?.materialized, true)
  } finally {
    restoreWindow()
  }
})

test('TabManager seeds initial native navigation state when a tab attaches', () => {
  const { restoreWindow } = installWebContentsCreate()
  try {
    const manager = new TabManager({ defaultUrl: 'radius://newtab' })
    const tab = manager.open()
    const observed = manager.observedState(tab)

    assert.equal(observed?.url, 'radius://chat/')
    assert.equal(observed?.title, '')
    assert.equal(observed?.loading, false)
    assert.equal(observed?.canGoBack, false)
    assert.equal(observed?.canGoForward, false)
    assert.ok(observed?.metadata)
  } finally {
    restoreWindow()
  }
})

test('TabManager caches internal page URLs in user-facing form', () => {
  const { restoreWindow } = installWebContentsCreate()
  try {
    const manager = new TabManager({ defaultUrl: 'radius://newtab' })
    const tab = manager.open('chrome://settings/security') as unknown as FakeWebContents

    assert.equal(manager.observedState(tab)?.url, 'radius://settings/security')

    tab.pushObservedState({ url: 'chrome://history/' })
    assert.equal(manager.observedState(tab)?.url, 'radius://history/')
  } finally {
    restoreWindow()
  }
})

test('TabManager preserves observed metadata for restored tabs', () => {
  const { restoreWindow } = installWebContentsCreate()
  try {
    const manager = new TabManager({ defaultUrl: 'radius://newtab' })
    const tab = manager.open()
    const metadata = {
      radius: {
        coreSurface: {
          schemaVersion: 1,
          extensionId: 'radius-core',
          surfaceName: 'diffs',
          url: 'chrome-extension://abcdefghijklmnopqrstuvwxyzabcdef/diffs/index.html',
        },
      },
    }

    manager.updateObservedState(tab, { metadata })

    assert.deepEqual(manager.observedState(tab)?.metadata, metadata)
  } finally {
    restoreWindow()
  }
})

test('deriveBrowserState exposes cached tab metadata without native fallback', () => {
  const tab = createThrowingWebContents(1)
  const metadata = {
    radius: {
      coreSurface: {
        schemaVersion: 1,
        extensionId: 'radius-core',
        surfaceName: 'diffs',
        url: 'chrome-extension://abcdefghijklmnopqrstuvwxyzabcdef/diffs/index.html',
      },
    },
  }

  const browser = deriveBrowserState(
    {
      tabs: [tab],
      observedStates: new Map([[tab, {
        url: 'radius://diffs/',
        title: 'Diffs',
        metadata,
      }]]),
    },
    null,
    { currentUrl: '', title: '' },
  )

  assert.deepEqual(browser.tabs[0]?.metadata, metadata)
})

test('TabManager coalesces observed-state callback emits', async () => {
  const { created, restoreWindow } = installWebContentsCreate()
  try {
    const manager = new TabManager({ defaultUrl: 'radius://newtab' })
    const tab = manager.open()
    const fakeTab = created[0]
    let emitCount = 0
    const unsubscribe = manager.subscribe(() => {
      emitCount += 1
    })

    fakeTab.pushObservedState({ pinned: true })
    fakeTab.pushObservedState({ pinned: false })
    assert.equal(emitCount, 0)

    await waitForTabManagerSnapshotEmit()

    unsubscribe()
    assert.equal(emitCount, 1)
    assert.equal(manager.observedState(tab)?.pinned, false)
  } finally {
    restoreWindow()
  }
})

test('TabManager caches observed navigation fields from state callbacks', async () => {
  const { created, restoreWindow } = installWebContentsCreate()
  try {
    const manager = new TabManager({ defaultUrl: 'radius://newtab' })
    const tab = manager.open()
    const fakeTab = created[0]

    fakeTab.pushObservedState({
      url: 'https://cached.example/',
      title: 'Cached title',
      loading: true,
      loadProgress: 0.5,
      canGoBack: true,
      canGoForward: false,
      devToolsOpened: true,
      ready: true,
    })

    await waitForTabManagerSnapshotEmit()

    const observed = manager.observedState(tab)
    assert.equal(observed?.url, 'https://cached.example/')
    assert.equal(observed?.title, 'Cached title')
    assert.equal(observed?.loading, true)
    assert.equal(observed?.loadProgress, 0.5)
    assert.equal(observed?.canGoBack, true)
    assert.equal(observed?.canGoForward, false)
    assert.equal(observed?.devToolsOpened, true)
    assert.equal(observed?.ready, true)
    assert.ok(observed?.metadata)
  } finally {
    restoreWindow()
  }
})

test('deriveBrowserState uses cached observed state without reading native tab getters', () => {
  const throwingTab = createThrowingWebContents(1)
  const observedState: WebContentsObservedState = {
    url: 'https://cached.example/',
    title: 'Cached title',
    loading: true,
    loadProgress: 0.75,
    canGoBack: true,
    canGoForward: false,
    devToolsOpened: true,
    browserTabId: 101,
    openerTabId: -1,
    browserWindowId: 202,
    pinned: false,
    highlighted: true,
    groupId: -1,
    frozen: false,
    discarded: false,
    needsAttention: false,
    autoDiscardable: true,
    audible: false,
    muted: false,
    mediaCapture: {},
    favicons: ['data:image/png;base64,cached'],
  }

  const browser = deriveBrowserState(
    {
      tabs: [throwingTab],
      observedStates: new Map([[throwingTab, observedState]]),
    },
    1,
    { currentUrl: '', title: '' },
  )

  assert.equal(browser.currentUrl, 'https://cached.example/')
  assert.equal(browser.title, 'Cached title')
  assert.equal(browser.loading, true)
  assert.equal(browser.loadProgress, 0.75)
  assert.equal(browser.canGoBack, true)
  assert.equal(browser.canGoForward, false)
  assert.equal(browser.devToolsOpened, true)
  assert.equal(browser.tabs[0]?.url, 'https://cached.example/')
  assert.equal(browser.tabs[0]?.browserTabId, 101)
})

test('deriveBrowserState does not read inactive native getters when cache is partial', () => {
  const activeTab = createThrowingWebContents(1)
  const inactiveTab = createThrowingWebContents(2)
  const activeObservedState: WebContentsObservedState = {
    url: 'https://active.example/',
    title: 'Active title',
    loading: false,
    loadProgress: 1,
    canGoBack: true,
    canGoForward: false,
    devToolsOpened: false,
    browserTabId: 101,
    openerTabId: -1,
    browserWindowId: 202,
    pinned: false,
    highlighted: true,
    groupId: -1,
    frozen: false,
    discarded: false,
    needsAttention: false,
    autoDiscardable: true,
    audible: false,
    muted: false,
    mediaCapture: {},
    favicons: ['data:image/png;base64,active'],
  }
  const inactiveObservedState: WebContentsObservedState = {
    browserTabId: 303,
  }

  const browser = deriveBrowserState(
    {
      tabs: [activeTab, inactiveTab],
      observedStates: new Map([
        [activeTab, activeObservedState],
        [inactiveTab, inactiveObservedState],
      ]),
    },
    1,
    { currentUrl: '', title: '' },
  )

  assert.equal(browser.currentUrl, 'https://active.example/')
  assert.equal(browser.tabs[1]?.browserTabId, 303)
  assert.equal(browser.tabs[1]?.url, '')
  assert.equal(browser.tabs[1]?.title, '')
  assert.equal(browser.tabs[1]?.loading, false)
  assert.equal(browser.tabs[1]?.canGoBack, false)
  assert.equal(browser.tabs[1]?.canGoForward, false)
  assert.deepEqual(browser.tabs[1]?.favicons, [])
})

test('TabManager batch coalesces bulk restore emissions', async () => {
  const { createNativeTab, restoreWindow } = installWebContentsCreate()
  try {
    const manager = new TabManager({ defaultUrl: 'radius://newtab' })
    const restoredHandles = Array.from(
      { length: 60 },
      (_, index) => createNativeTab(`https://example-${index + 1}.test`),
    )
    let emitCount = 0
    const unsubscribe = manager.subscribe(() => {
      emitCount += 1
    })

    manager.batch(() => {
      for (const handle of restoredHandles) {
        manager.adopt(handle)
      }
      manager.foldNativeSnapshotOrder(
        restoredHandles.map((handle) => handle.id),
        restoredHandles,
      )
    })

    await waitForTabManagerSnapshotEmit()
    unsubscribe()
    assert.equal(manager.size(), 60)
    assert.equal(emitCount, 1)
    assert.deepEqual(manager.getSnapshot().tabs.map((tab) => tab.id), restoredHandles.map((tab) => tab.id))
  } finally {
    restoreWindow()
  }
})

test('TabManager reorder applies a long single-tab drag as one native move', () => {
  const { createNativeTab, moveTransactions, restoreWindow } = installWebContentsCreate()
  try {
    const manager = new TabManager({ defaultUrl: 'radius://newtab' })
    const handles = Array.from(
      { length: 50 },
      (_, index) => createNativeTab(`https://example-${index + 1}.test`),
    )
    manager.batch(() => {
      for (const handle of handles) {
        manager.adopt(handle)
      }
    })

    const nextOrder = [...handles.slice(1), handles[0]]
    manager.reorder(nextOrder)

    assert.deepEqual(manager.getSnapshot().tabs.map((tab) => tab.id), nextOrder.map((tab) => tab.id))
    assert.deepEqual(moveTransactions, [
      { placement: 49, tabIds: [handles[0]?.id] },
    ])
  } finally {
    restoreWindow()
  }
})

test('TabManager leaves unknown mutation-snapshot tabs for the native event adoption path', () => {
  const { createNativeTab, restoreWindow } = installWebContentsCreate()
  try {
    const manager = new TabManager({ defaultUrl: 'radius://newtab' })
    const first = createNativeTab('https://one.example/')
    const second = createNativeTab('https://two.example/')
    manager.batch(() => {
      manager.adopt(first)
      manager.adopt(second)
    })

    // A popup/extension tab created natively between Radius transactions: it is
    // in the native window (and therefore in accepted snapshots) but Radius has
    // never attached it.
    const popup = createNativeTab('https://popup.example/')

    const namespace = (globalThis as unknown as {
      window: { webContents: { fromId: (id: number, options?: unknown) => unknown } }
    }).window.webContents
    const originalFromId = namespace.fromId
    let fromIdCalls = 0
    namespace.fromId = (id: number, options?: unknown) => {
      fromIdCalls += 1
      return originalFromId(id, options)
    }
    try {
      manager.move(second, 0)
    } finally {
      namespace.fromId = originalFromId
    }

    const ids = manager.list().map((handle) => handle.id)
    assert.deepEqual(
      ids,
      [second.id, first.id],
      'accepted snapshot order applies only to handles already owned by the manager',
    )
    assert.equal(fromIdCalls, 0, 'mutation snapshot folding must not reread or adopt native handles')
    assert.equal(manager.getSnapshot().observedStates.has(popup as unknown as WebContentsHandle), false)
  } finally {
    restoreWindow()
  }
})

test('TabManager folds known native order while unresolved ids remain sparse', () => {
  const { createNativeTab, restoreWindow } = installWebContentsCreate()
  try {
    const manager = new TabManager({ defaultUrl: 'radius://newtab' })
    const first = createNativeTab('https://one.example/')
    const second = createNativeTab('https://two.example/')
    manager.batch(() => {
      manager.adopt(first)
      manager.adopt(second)
    })
    const popup = createNativeTab('https://popup.example/')
    createNativeTab('https://ghost.example/')
    manager.move(second, 0)

    assert.deepEqual(
      manager.list().map((handle) => handle.id),
      [second.id, first.id],
      'known handles follow native order without manufacturing sparse handles',
    )
    assert.equal(
      manager.getSnapshot().observedStates.has(popup as unknown as WebContentsHandle),
      false,
      'a handle resolved before the missing id must not be partially adopted',
    )
  } finally {
    restoreWindow()
  }
})

test('TabManager replaces its projection with the exact accepted native order', () => {
  const { createNativeTab, restoreWindow } = installWebContentsCreate()
  try {
    const manager = new TabManager({ defaultUrl: 'radius://newtab' })
    const staleLocal = createNativeTab('https://stale.example/')
    const retained = createNativeTab('https://retained.example/')
    manager.batch(() => {
      manager.adopt(staleLocal)
      manager.adopt(retained)
    })

    const applied = manager.foldNativeSnapshotOrder([retained.id], [retained])

    assert.equal(applied, true)
    assert.deepEqual(manager.list().map((handle) => handle.id), [retained.id])
    assert.equal(manager.getSnapshot().observedStates.has(staleLocal), false)
  } finally {
    restoreWindow()
  }
})

test('TabManager folds acknowledged close membership through normal survivor order', () => {
  const { createNativeTab, restoreWindow } = installWebContentsCreate()
  try {
    const manager = new TabManager({ defaultUrl: 'radius://newtab' })
    const first = createNativeTab('https://first.example/')
    const second = createNativeTab('https://second.example/')
    const third = createNativeTab('https://third.example/')
    manager.batch(() => {
      manager.adopt(first)
      manager.adopt(second)
      manager.adopt(third)
    })

    const applied = manager.foldNativeSnapshotOrder([first.id, third.id])

    assert.equal(applied, true)
    assert.deepEqual(manager.list().map((handle) => handle.id), [first.id, third.id])
    assert.equal(manager.observedState(third)?.highlighted, undefined)
    assert.equal(manager.observedState(first)?.highlighted, undefined)
  } finally {
    restoreWindow()
  }
})

test('TabManager authoritative order cancels the destroyed-handle fallback render', async () => {
  const { createNativeTab, restoreWindow } = installWebContentsCreate()
  try {
    const manager = new TabManager({ defaultUrl: 'radius://newtab' })
    const first = createNativeTab('https://first.example/')
    const second = createNativeTab('https://second.example/')
    const third = createNativeTab('https://third.example/')
    manager.batch(() => {
      manager.adopt(first)
      manager.adopt(second)
      manager.adopt(third)
    })
    await waitForTabManagerSnapshotEmit()
    let emissions = 0
    manager.subscribe(() => {
      emissions += 1
    })

    second.isDestroyed = true
    second.dispatchEvent(new Event('destroyed'))
    assert.deepEqual(manager.list().map((handle) => handle.id), [first.id, third.id])
    assert.equal(emissions, 0)

    assert.equal(manager.foldNativeSnapshotOrder([first.id, third.id]), true)
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(emissions, 0)
  } finally {
    restoreWindow()
  }
})

test('TabManager leaves persistent project removal to the accepted native close', async () => {
  const {
    closeMetadataSnapshots,
    createNativeTab,
    restoreWindow,
    setCloseTabsResult,
  } = installWebContentsCreate()
  try {
    const manager = new TabManager({ defaultUrl: 'radius://newtab' })
    const tab = createNativeTab('https://project.example/')
    const persistentMetadata = {
      electronPersistentTab: {
        id: 'project-tab-1',
        kind: 'project',
      },
      projectPath: '/tmp/project',
    }
    tab.setMetadata(persistentMetadata)
    manager.adopt(tab)
    setCloseTabsResult({
      acceptedRevision: 1,
      acceptedLayoutRevision: 1,
      ids: [],
      closedTabIds: [tab.id],
      blockedTabIds: [],
      results: {
        [tab.id]: { closed: true },
      },
    })

    await manager.requestCloseTabs([tab])

    assert.equal(
      (closeMetadataSnapshots[0]?.[0] as typeof persistentMetadata).electronPersistentTab.kind,
      'project',
    )
    assert.equal(
      (tab.metadata as typeof persistentMetadata).electronPersistentTab.kind,
      'project',
    )
  } finally {
    restoreWindow()
  }
})

test('TabManager never changes persistent project metadata when close is blocked', async () => {
  const { closeMetadataSnapshots, createNativeTab, restoreWindow } = installWebContentsCreate()
  try {
    const manager = new TabManager({ defaultUrl: 'radius://newtab' })
    const tab = createNativeTab('https://project.example/')
    const persistentMetadata = {
      electronPersistentTab: {
        id: 'project-tab-1',
        kind: 'project',
      },
      projectPath: '/tmp/project',
    }
    tab.setMetadata(persistentMetadata)
    manager.adopt(tab)

    const result = await manager.requestCloseTabs([tab])

    assert.deepEqual(result.blockedTabIds, [tab.id])
    assert.equal(
      (closeMetadataSnapshots[0]?.[0] as typeof persistentMetadata).electronPersistentTab.kind,
      'project',
    )
    assert.deepEqual(tab.metadata, persistentMetadata)
  } finally {
    restoreWindow()
  }
})

for (const kind of ['project', 'group', 'pinned'] as const) {
  for (const mode of ['batch', 'active'] as const) {
    test(`revision-fenced ${mode} close of a ${kind} tab does not invalidate its own revision`, async () => {
      const { createNativeTab, restoreWindow } = installWebContentsCreate()
      try {
        const manager = new TabManager({ defaultUrl: 'radius://newtab' })
        const closing = createNativeTab('radius://chat/')
        const retained = createNativeTab('radius://chat/')
        const metadata = { electronPersistentTab: { id: `fixture-${kind}`, kind }, projectPath: '/tmp/owned-close-fixture' }
        closing.setMetadata(metadata)
        manager.adopt(closing)
        manager.adopt(retained)
        let nativeRevision = 41
        let metadataWrites = 0
        closing.setMetadata = (next) => {
          metadataWrites += 1
          nativeRevision += 1
          closing.metadata = next
          return true
        }
        const close = async (_tabs: unknown, options: { expectedRevision?: number }) => {
          if (options.expectedRevision !== nativeRevision) {
            throw new Error('Tab strip close expected revision is stale')
          }
          assert.deepEqual(closing.metadata, metadata, 'native close owns persistence retirement')
          return {
            closedTabIds: [closing.id], blockedTabIds: [],
            results: { [closing.id]: { closed: true } },
            ids: [retained.id], activeTabId: retained.id,
            acceptedRevision: ++nativeRevision, acceptedLayoutRevision: 7,
          }
        }
        window.webContents.closeTabs = close as typeof window.webContents.closeTabs
        window.webContents.closeActiveTab = ((options) => close([], options)) as typeof window.webContents.closeActiveTab
        const result = mode === 'batch'
          ? await manager.requestCloseTabs([closing], { expectedRevision: 41 })
          : (await manager.requestCloseActiveTab({ activeTabId: closing.id, expectedRevision: 41 })).closeResult
        assert.deepEqual(result.closedTabIds, [closing.id])
        assert.equal(metadataWrites, 0, 'no metadata-demote or restore side transactions')
        assert.deepEqual(manager.list().map(tab => tab.id), [retained.id])
      } finally { restoreWindow() }
    })
  }
}

test('stale project close still rejects without altering persistence or retrying', async () => {
  const { createNativeTab, restoreWindow } = installWebContentsCreate()
  try {
    const manager = new TabManager({ defaultUrl: 'radius://newtab' })
    const tab = createNativeTab('radius://chat/')
    const metadata = { electronPersistentTab: { id: 'stale-project', kind: 'project' } }
    tab.setMetadata(metadata)
    manager.adopt(tab)
    let requests = 0
    let metadataWrites = 0
    tab.setMetadata = () => { metadataWrites += 1; return true }
    window.webContents.closeTabs = async (_tabs, options) => {
      requests += 1
      assert.equal(options?.expectedRevision, 40, 'do not remove or refresh the caller fence')
      throw new Error('Tab strip close expected revision is stale')
    }
    await assert.rejects(manager.requestCloseTabs([tab], { expectedRevision: 40 }), /expected revision is stale/)
    assert.equal(requests, 1)
    assert.equal(metadataWrites, 0)
    assert.deepEqual(tab.metadata, metadata)
    assert.deepEqual(manager.list().map(tab => tab.id), [tab.id])
  } finally { restoreWindow() }
})

test('cancelled or partially accepted group close never overwrites metadata changed during the prompt', async () => {
  const { createNativeTab, restoreWindow } = installWebContentsCreate()
  try {
    const manager = new TabManager({ defaultUrl: 'radius://newtab' })
    const first = createNativeTab('https://fixture.invalid/first')
    const blocked = createNativeTab('https://fixture.invalid/blocked')
    first.setMetadata({ electronPersistentTab: { id: 'first', kind: 'project' } })
    blocked.setMetadata({ electronPersistentTab: { id: 'blocked', kind: 'project' } })
    manager.adopt(first)
    manager.adopt(blocked)
    let metadataWrites = 0
    const concurrent = { electronPersistentTab: { id: 'blocked', kind: 'project' }, titleOverride: 'edited during prompt' }
    const originalSetMetadata = blocked.setMetadata.bind(blocked)
    blocked.setMetadata = (value) => { metadataWrites += 1; return originalSetMetadata(value) }
    window.webContents.closeTabs = async () => {
      blocked.metadata = concurrent
      return {
        closedTabIds: [first.id], blockedTabIds: [blocked.id],
        results: { [first.id]: { closed: true }, [blocked.id]: { closed: false, reason: 'beforeunload-cancelled' } },
        ids: [blocked.id], acceptedRevision: 42, acceptedLayoutRevision: 7,
      }
    }
    const result = await manager.requestCloseTabs([first, blocked], { expectedRevision: 41 })
    assert.deepEqual(result.closedTabIds, [first.id])
    assert.deepEqual(blocked.metadata, concurrent)
    assert.equal(metadataWrites, 0)
  } finally { restoreWindow() }
})

test('TabManager atomically replaces a destroyed non-owning wrapper for a live native tab', async () => {
  const { createNativeTab, replaceNativeWrapper, restoreWindow } = installWebContentsCreate()
  try {
    const manager = new TabManager({ defaultUrl: 'radius://newtab' })
    const first = createNativeTab('https://first.example/')
    const second = createNativeTab('https://second.example/')
    manager.batch(() => {
      manager.adopt(first)
      manager.adopt(second)
    })
    await waitForTabManagerSnapshotEmit()
    let emissions = 0
    manager.subscribe(() => {
      emissions += 1
    })

    const replacement = replaceNativeWrapper(second.id)
    assert.ok(replacement)
    second.isDestroyed = true
    second.dispatchEvent(new Event('destroyed'))

    assert.equal(emissions, 0)
    assert.deepEqual(manager.list().map((handle) => handle.id), [first.id, second.id])
    assert.equal(manager.list()[1], replacement)
    assert.equal(manager.observedState(replacement)?.url, 'https://second.example/')
    replacement.pushObservedState({
      id: replacement.id,
      url: replacement.url,
      title: 'Replacement title',
      loading: false,
    })
    await waitForTabManagerSnapshotEmit()
    assert.equal(emissions, 1)
  } finally {
    restoreWindow()
  }
})

test('TabManager publishes an uncoordinated destroyed handle after the fallback window', async () => {
  const { createNativeTab, restoreWindow } = installWebContentsCreate()
  try {
    const manager = new TabManager({ defaultUrl: 'radius://newtab' })
    const first = createNativeTab('https://first.example/')
    const second = createNativeTab('https://second.example/')
    manager.batch(() => {
      manager.adopt(first)
      manager.adopt(second)
    })
    await waitForTabManagerSnapshotEmit()
    let emissions = 0
    manager.subscribe(() => {
      emissions += 1
    })

    second.isDestroyed = true
    second.dispatchEvent(new Event('destroyed'))
    assert.equal(emissions, 0)
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(emissions, 1)
    assert.deepEqual(manager.list().map((handle) => handle.id), [first.id])
  } finally {
    restoreWindow()
  }
})
