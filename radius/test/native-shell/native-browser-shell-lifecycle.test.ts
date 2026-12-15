import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'

import * as spaceLookProjection from '../../src/main/features/native-shell/space-look-projection'
import * as contracts from '../../src/shared/native-shell/contracts'
import * as profileChannels from '../../src/shared/profiles/channels'
import * as chatText from '../../src/shared/appearance/chat-text'
import * as chatBubble from '../../src/shared/appearance/chat-bubble'
import * as sanitize from '../../src/shared/native-shell/sanitize'
import * as chatCreationSeed from '../../src/shared/chat/chat-creation-seed'
import * as geometry from '../../src/shared/native-shell/viewport-geometry-controller'
import * as viewportGeometry from '../../src/main/features/native-shell/native-browser-shell-viewport-geometry'
import * as viewportFocus from '../../src/main/features/native-shell/native-browser-shell-viewport-focus'
import * as pageWindowDrag from '../../src/main/features/window/page-window-drag-policy'
import * as shellReadiness from '../../src/main/features/native-shell/native-shell-readiness'
import * as spaceCommandRouter from '../../src/main/features/native-shell/native-space-command-router'
import * as updateCommandRouter from '../../src/main/features/native-shell/native-update-command-router'
import * as tabActivation from '../../src/main/features/native-shell/native-tab-activation-router'
import * as composerFocus from '../../src/main/features/native-shell/native-composer-focus'
import * as updatePresentation from '../../src/shared/updates/native-update-presentation'
import * as paneResize from '../../src/main/features/native-shell/native-browser-shell-pane-resize'
import * as agentControlFocus from '../../src/main/features/native-shell/agent-control-focus'
import type { BrowserShellUpdateState } from '../../src/shared/updates/contracts'

const source = readFileSync(new URL('../../src/main/features/native-shell/native-browser-shell.ts', import.meta.url), 'utf8')
const executable = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText

function setup(showSucceeds = true, spacesForSender?: () => contracts.NativeBrowserShellSpace[], withUpdates = false, stableHost = false, spaceSwipeHaptics?: () => boolean,
  prepare?: (contents: { id: number }) => Promise<void> | null) {
  let pendingDocument: Promise<void> | null = null
  let destroyed = false
  const diagnostics: string[] = []
  let shortcutScopeRefreshes = 0
  const shortcutScopes: Array<contracts.NativeBrowserShellState | null> = []
  const forwarded: unknown[] = []
  const sender = Object.assign(new EventEmitter(), {
    id: 1,
    isDestroyed: () => destroyed,
    send: (...args: unknown[]) => forwarded.push(args),
  })
  const bounds: Array<contracts.NativeBrowserShellRect | null> = []
  const viewports: Array<readonly geometry.NativeBrowserShellBrowserTabViewport[]> = []
  const hidden: string[] = []
  const handles: Buffer[] = []
  const modelHandles: Array<Buffer | undefined> = []
  const presented: boolean[] = []
  const rehosted: Buffer[] = []
  let resumeCount = 0
  let spacePresentationAccepted = true
  let bridgeAvailable = true
  let retained = stableHost
  const hostHandle = Buffer.alloc(8, 7)
  const timers = new Set<() => void>()
  const published: contracts.NativeBrowserShellState[] = []
  const updatePresentations: updatePresentation.NativeSidebarUpdatePresentation[] = []
  const updateActions: string[] = []
  const acknowledged: contracts.NativeBrowserShellCommandResult[] = []
  const panePreviewUpdates: unknown[][] = []
  const paneColorPolicies: unknown[][] = []
  let previewPolicyListener: (() => void) | undefined
  let previewsBlocked = false
  let updateListener: ((state: BrowserShellUpdateState) => void) | undefined
  let intentListener: ((intent: contracts.NativeBrowserShellIntent) => void) | undefined
  let geometryListener: ((value: contracts.NativeBrowserShellGeometry) => void) | undefined
  let nativeTabs: Array<{ id: number }> = []
  let tabSessionActivations = 0
  let tabSessionActivationAccepted = true
  let updateState: BrowserShellUpdateState = {
    status: 'idle', currentVersion: '0.1.90-nightly.4', buildMetadata: {} as BrowserShellUpdateState['buildMetadata'],
    updateChecksEnabled: true, channel: 'nightly', requestedChannel: 'nightly',
  }
  type Handler = (event: { sender: typeof sender }, payload: unknown) => boolean
  const handlers = new Map<string, Handler>()
  const window = {
    isDestroyed: () => false,
    webContents: sender,
    getContentBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }),
    getNativeWindowHandle: () => Buffer.alloc(8),
    getBrowserTabs: () => nativeTabs,
    activateBrowserTabSession: () => { tabSessionActivations++; return tabSessionActivationAccepted },
    setBrowserTabHighlighted: () => null,
    setMainWebContentsViewBoundsOverride: (rect: contracts.NativeBrowserShellRect | null) => {
      if (destroyed) throw new TypeError('Object has been destroyed')
      bounds.push(rect)
      return true
    },
    setBrowserTabViewports: (batch: readonly geometry.NativeBrowserShellBrowserTabViewport[]) => {
      viewports.push(batch)
      return true
    },
  }
  const bridge = {
    setPaneColorCaptureAllowed: (...args: unknown[]) => { paneColorPolicies.push(args); return true },
    updatePanePreview: (...args: unknown[]) => { panePreviewUpdates.push(args); return true },
    isAvailable: () => bridgeAvailable,
    show: (_id: string, _handle: Buffer, state: contracts.NativeBrowserShellState, onIntent: typeof intentListener,
      onGeometry: typeof geometryListener, _preview: unknown, modelHandle?: Buffer) => {
      handles.push(_handle); modelHandles.push(modelHandle); published.push(state); intentListener = onIntent; geometryListener = onGeometry; return showSucceeds
    },
    update: (_id: string, state: contracts.NativeBrowserShellState) => { published.push(state); return true },
    updateAppUpdate: (_id: string, presentation: updatePresentation.NativeSidebarUpdatePresentation) => { updatePresentations.push(presentation); return true },
    acknowledgeCommand: (_id: string, result: contracts.NativeBrowserShellCommandResult) => { acknowledged.push(result); return true },
    hide: (shellId: string) => { hidden.push(shellId); return true },
    rehost: (_id: string, handle: Buffer) => { rehosted.push(handle); return true },
    setSpacePresented: (_id: string, visible: boolean) => { presented.push(visible); return true },
    presentSpace: () => spacePresentationAccepted,
  }
  // Run the production IPC handlers and all three production controllers.
  // Only Electron, the native presenter, and timer scheduling are replaced.
  const dependencies: Record<string, unknown> = {
    './chat-creation-presentation': { prepareChatCreationDocument: prepare ?? (() => pendingDocument) },
    '@shared/chat/chat-creation-seed': chatCreationSeed,
    './space-look-projection': spaceLookProjection,
    '../pdf/pdf-split-view': { syncPdfSplitView: () => {} },
    '@main/lib/observability/startup-readiness': { recordStartupReadiness: (phase: string) => diagnostics.push(phase) },
    '../profiles/window-manager/profile-space-presentation': {
      stableProfileWindowEnabled: stableHost,
      profileSpaceHost: (source: typeof window) => retained
        ? { getNativeWindowHandle: () => hostHandle, getContentBounds: window.getContentBounds } : source,
      activeProfileSpaceWindow: (source: typeof window) => retained ? null : source,
    },
    '@shared/profiles/channels': profileChannels,
    '@shared/appearance/chat-text': chatText,
    '@shared/appearance/chat-bubble': chatBubble,
    electron: {
      BrowserWindow: { fromWebContents: () => window },
      webContents: { fromId: (id: number) => ({ id }) },
      ipcMain: { handle: (channel: string, handler: Handler) => handlers.set(channel, handler) },
    },
    './native-browser-shell-bridge': { getNativeBrowserShellBridge: () => bridge },
    '@main/lib/keybindings/split-pane-shortcut-scope': {
      updateSplitPaneShortcutScope: (hostId: number, state: contracts.NativeBrowserShellState | null) => {
        assert.equal(hostId, sender.id)
        shortcutScopes.push(state)
      },
      refreshSplitPaneShortcutScope: () => { shortcutScopeRefreshes++ },
    },
    '../tabs/tab-tearout-snapshot': { captureTearOutContentSnapshot: async () => undefined },
    '../rampart/preview-policy-state': {
      onRampartPreviewPolicyChanged: (listener: () => void) => {
        previewPolicyListener = listener
        return () => { previewPolicyListener = undefined }
      },
      rampartPreviewPolicy: () => ({ enabled: previewsBlocked, generation: 0 }),
    },
    './native-shell-readiness': shellReadiness,
    './native-space-command-router': spaceCommandRouter,
    './native-update-command-router': updateCommandRouter,
    './native-tab-activation-router': tabActivation,
    './native-composer-focus': composerFocus,
    '@shared/updates/native-update-presentation': updatePresentation,
    './native-browser-shell-pane-resize': paneResize,
    './agent-control-focus': agentControlFocus,
    '../browser-harness/session/pane-resize-events': {
      hasBrowserHarnessPaneResizeListeners: () => false,
      emitBrowserHarnessPaneResized: () => false,
    },
    '@shared/native-shell/contracts': contracts,
    '@shared/native-shell/sanitize': sanitize,
    '@shared/native-shell/viewport-geometry-controller': {
      ...geometry,
      NativeBrowserShellViewportGeometryController: class extends geometry.NativeBrowserShellViewportGeometryController {
        override resumePresentation(state: contracts.NativeBrowserShellState) {
          resumeCount++
          return super.resumePresentation(state)
        }
      },
    },
    './native-browser-shell-viewport-geometry': viewportGeometry,
    './native-browser-shell-viewport-focus': viewportFocus,
    '../window/page-window-drag-policy': pageWindowDrag,
  }
  const exports = {} as typeof import('../../src/main/features/native-shell/native-browser-shell')
  vm.runInNewContext(executable, {
    exports, console,
    require: (name: string) => {
      assert.ok(name in dependencies, `Unexpected dependency: ${name}`)
      return dependencies[name]
    },
    setTimeout: (callback: () => void) => { timers.add(callback); return callback },
    clearTimeout: (callback: () => void) => { timers.delete(callback) },
  })
  let sidebarOnRight = false
  const refreshSpaces = exports.registerNativeBrowserShellHandlers({ spacesForSender, spaceSwipeHaptics,
    sidebarOnRight: () => sidebarOnRight, updates: withUpdates ? {
    getState: () => updateState,
    subscribe: listener => { updateListener = listener; return () => { updateListener = undefined } },
    run: async action => { updateActions.push(action); return { ok: true, state: updateState } },
  } : undefined })
  return {
    setSidebarOnRight: (value: boolean) => { sidebarOnRight = value; refreshSpaces() },
    holdDocument: (pending: Promise<void>) => { pendingDocument = pending },
    resumeCount: () => resumeCount,
    presentSpace: (accepted: boolean) => {
      spacePresentationAccepted = accepted
      return exports.presentNativeBrowserShellSpace(sender as unknown as Electron.WebContents,
        sender as unknown as Electron.WebContents, 1)
    },
    diagnostics, sender, bounds, viewports, hidden, timers, published, refreshSpaces, handles, modelHandles, presented, hostHandle, rehosted,
    shortcutScopes, shortcutScopeRefreshes: () => shortcutScopeRefreshes,
    rehost: () => { retained = false; return exports.rehostNativeBrowserShell(sender as unknown as Electron.WebContents) },
    updatePresentations, updateActions, acknowledged, forwarded,
    panePreviewUpdates,
    paneColorPolicies,
    blockPreviews: () => { previewsBlocked = true; previewPolicyListener?.() },
    hasPreviewPolicyListener: () => previewPolicyListener !== undefined,
    emitUpdate: (patch: Partial<BrowserShellUpdateState>) => { updateState = { ...updateState, ...patch }; updateListener?.(updateState) },
    clickUpdate: () => intentListener?.({ protocolVersion: contracts.NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
      commandId: 'footer-update', shellId: 'lifecycle-test', sourceRevision: 0, sourceNativeRevision: 0,
      sourceNativeLayoutRevision: 0, action: 'run-app-update', updateAction: 'download-update' }),
    update: (spaces: contracts.NativeBrowserShellSpace[]) => handlers.get(contracts.NATIVE_BROWSER_SHELL_UPDATE_CHANNEL)!({ sender }, { shellId: 'lifecycle-test', spaces }),
    show: () => handlers.get(contracts.NATIVE_BROWSER_SHELL_SHOW_CHANNEL)!({ sender }, { shellId: 'lifecycle-test' }),
    showMain: (intent: (value: contracts.NativeBrowserShellIntent) => void) => exports.getMainNativeShellPort().show(
      sender as unknown as Electron.WebContents, sanitize.sanitizeNativeBrowserShellState({ shellId: 'lifecycle-test' }), intent),
    emitIntent: (intent: contracts.NativeBrowserShellIntent) => intentListener?.(intent),
    hide: () => handlers.get(contracts.NATIVE_BROWSER_SHELL_HIDE_CHANNEL)!({ sender }, 'lifecycle-test'),
    owner: () => exports.getNativeBrowserShellIdForWebContents(sender as unknown as Electron.WebContents),
    ready: () => exports.waitForNativeBrowserShell(sender as unknown as Electron.WebContents),
    spaceReady: () => exports.waitForNativeBrowserSpace(sender as unknown as Electron.WebContents),
    setBridgeAvailable: (available: boolean) => { bridgeAvailable = available },
    setNativeTabs: (ids: number[]) => { nativeTabs = ids.map(id => ({ id })) },
    tabSessionActivations: () => tabSessionActivations,
    setTabSessionActivationAccepted: (accepted: boolean) => { tabSessionActivationAccepted = accepted },
    updateState: (state: Partial<contracts.NativeBrowserShellState>) => handlers.get(contracts.NATIVE_BROWSER_SHELL_UPDATE_CHANNEL)!({ sender },
      { shellId: 'lifecycle-test', ...state }),
    geometry: (value: contracts.NativeBrowserShellGeometry) => geometryListener?.(value),
    destroy: () => { destroyed = true; sender.emit('destroyed') },
  }
}

test('main-owned tab presses use the window session selection path, not the legacy highlighted setter', () => {
  const fixture = setup(), intents: contracts.NativeBrowserShellIntent[] = []
  assert.equal(fixture.showMain(intent => intents.push(intent)), true)
  const intent: contracts.NativeBrowserShellIntent = { protocolVersion: contracts.NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
    commandId: 'drag-restore', shellId: 'lifecycle-test', sourceRevision: 0, sourceNativeRevision: 0,
    sourceNativeLayoutRevision: 0, action: 'activate-tab', tabId: 11 }
  fixture.emitIntent(intent)
  assert.deepEqual(intents, [intent])
  assert.deepEqual(fixture.acknowledged, [], 'the session supplies the committed native revision receipt')
  assert(!fixture.forwarded.some(value => Array.isArray(value) && value[0] === contracts.NATIVE_BROWSER_SHELL_INTENT_EVENT))
  fixture.destroy()
})

test('pane miniature privacy invalidation clears displayed pixels and releases its listener', () => {
  const fixture = setup()
  assert.equal(fixture.show(), true)
  assert.equal(fixture.hasPreviewPolicyListener(), true)
  assert.deepEqual(fixture.paneColorPolicies, [['lifecycle-test', true]])
  fixture.blockPreviews()
  assert.deepEqual(fixture.paneColorPolicies, [['lifecycle-test', true], ['lifecycle-test', false]])
  assert.deepEqual(fixture.panePreviewUpdates, [['lifecycle-test', '', null]])
  fixture.hide()
  assert.equal(fixture.hasPreviewPolicyListener(), false)
})

test('only accepted Space presentation renews the destination viewport receipt', () => {
  const fixture = setup()
  assert.equal(fixture.show(), true)
  assert.equal(fixture.presentSpace(false), false)
  assert.equal(fixture.shortcutScopeRefreshes(), 0)
  assert.equal(fixture.resumeCount(), 0)
  assert.equal(fixture.presentSpace(true), true)
  assert.equal(fixture.resumeCount(), 1)
  assert.equal(fixture.presentSpace(true), true)
  assert.equal(fixture.resumeCount(), 2, 'A later activation with unchanged geometry renews again')
  assert.equal(fixture.shortcutScopeRefreshes(), 0, 'Chrome presentation must not refresh shortcuts before the active Space commits')
  fixture.destroy()
  assert.equal(fixture.presentSpace(true), false)
  assert.equal(fixture.resumeCount(), 2)
})

test('a retained shell attaches to the physical host while its logical owner remains inactive', () => {
  const runtime = setup(true, undefined, false, true)
  assert.equal(runtime.show(), true)
  assert.deepEqual(runtime.handles, [runtime.hostHandle])
  assert.deepEqual(runtime.modelHandles, [Buffer.alloc(8)], 'Native model access must use the logical runtime, not the empty host')
  assert.deepEqual(runtime.presented, [false])
  assert.equal(runtime.owner(), 'lifecycle-test')
  assert.deepEqual(runtime.diagnostics, ['native-shell:attach-request', 'native-shell:attached'])
  runtime.destroy()
})

test('host teardown reattaches the existing shell to its own window without changing ownership', () => {
  const runtime = setup(true, undefined, false, true)
  assert.equal(runtime.show(), true)
  assert.equal(runtime.rehost(), true)
  assert.deepEqual(runtime.rehosted, [Buffer.alloc(8)])
  assert.deepEqual(runtime.presented, [false, true])
  assert.equal(runtime.owner(), 'lifecycle-test')
  assert.deepEqual(runtime.hidden, [], 'must not dispose and recreate the geometry controller')
  runtime.destroy()
})

test('native sidebar receives updater state and runs updates without a renderer round trip', async () => {
  const runtime = setup(true, undefined, true)
  assert.equal(runtime.show(), true)
  assert.equal(runtime.updatePresentations.at(-1)?.visible, false)
  const snapshots = runtime.published.length
  runtime.emitUpdate({ status: 'update-available', canDownload: true })
  assert.equal(runtime.updatePresentations.at(-1)?.label, 'Update')
  assert.equal(runtime.updatePresentations.at(-1)?.visible, true)
  assert.equal(runtime.published.length, snapshots, 'progress must not republish tab snapshots')
  const forwardedBeforeClick = runtime.forwarded.length
  runtime.clickUpdate()
  await new Promise(setImmediate)
  assert.deepEqual(runtime.updateActions, ['download-update'])
  assert.equal(runtime.acknowledged.at(-1)?.status, 'accepted')
  assert.equal(runtime.forwarded.length, forwardedBeforeClick)
  runtime.destroy()
  const updates = runtime.updatePresentations.length
  runtime.emitUpdate({ status: 'ready-to-install', canInstall: true })
  assert.equal(runtime.updatePresentations.length, updates, 'destroyed shells cannot receive update state')
})

function assertReleased(runtime: ReturnType<typeof setup>) {
  assert.equal(runtime.shortcutScopes.at(-1), null, 'Teardown clears the host shortcut scope')
  assert.equal(runtime.owner(), null)
  assert.equal(runtime.sender.listenerCount('destroyed'), 0)
  assert.equal(runtime.timers.size, 0, 'pending geometry retries must be cancelled')
  if (!runtime.sender.isDestroyed()) {
    assert.equal(runtime.bounds.at(-1), null, 'release the live main renderer bounds override')
  }
  assert.deepEqual(runtime.viewports.at(-1), [], 'release the entire native viewport batch')
}

test('destroying the shell renderer releases ownership without an uncaught exception', () => {
  const runtime = setup()
  assert.equal(runtime.show(), true)
  assert.equal(runtime.timers.size, 1)
  const boundsBeforeDestruction = runtime.bounds.length
  assert.doesNotThrow(runtime.destroy)
  assert.equal(runtime.bounds.length, boundsBeforeDestruction, 'never call the destroyed primary view during release')
  assertReleased(runtime)
  assert.deepEqual(runtime.hidden, ['lifecycle-test'])
  runtime.destroy()
  assert.equal(runtime.hidden.length, 1, 'destroyed listeners must be removed')
})

test('authoritative Spaces cover cold attach, stale renderer updates, and retained windows after creation', () => {
  const a = { id: 'a', name: 'A', color: '#123456', active: true }
  const b = { ...a, id: 'b', name: 'B', active: false }
  let registry = [a, b]
  const runtime = setup(true, () => registry)
  runtime.show()
  assert.deepEqual(runtime.published.at(-1)?.spaces, [a, b], 'first native frame has the complete registry')
  runtime.update([a])
  assert.deepEqual(runtime.published.at(-1)?.spaces, [a, b], 'singleton renderer seed cannot remove dots')
  registry = [a, b, { ...b, id: 'c' }]
  runtime.refreshSpaces()
  assert.equal(runtime.published.at(-1)?.spaces?.length, 3)
  runtime.update([])
  assert.equal(runtime.published.at(-1)?.spaces?.length, 3)
  runtime.destroy()
})

test('native Space readiness follows successful shell attachment and teardown', async () => {
  const runtime = setup()
  const first = runtime.ready()
  runtime.show()
  await first
  await runtime.ready()
  runtime.hide()
  const closed = assert.rejects(runtime.ready(), /closed/)
  runtime.destroy()
  await closed
  assertReleased(runtime)
})

test('a missing native bridge cannot report stable Spaces ready', async () => {
  const runtime = setup(true, undefined, false, true)
  runtime.setBridgeAvailable(false)
  await assert.rejects(runtime.spaceReady(), /require the native browser shell/)
  assert.equal(runtime.timers.size, 0)
})

test('split geometry publishes synchronously while chat boot is blocked', async () => {
  const runtime = setup()
  runtime.show()
  let ready!: () => void
  runtime.holdDocument(new Promise(resolve => { ready = resolve }))
  const one = { kind: 'leaf' as const, id: 'one', tabId: 1 }
  const two = { kind: 'leaf' as const, id: 'two', tabId: 2 }
  const single = sanitize.sanitizeNativeBrowserShellState({ shellId: 'lifecycle-test', revision: 1, activeTabId: 1,
    tabs: [{ tabId: 1, title: 'Source', url: 'radius://chat/' }],
    splitLayout: { activeSlotId: 'slot', focusedCellId: 'one', slots: [{ id: 'slot', root: one }] } })
  runtime.updateState(single)
  assert.equal(runtime.published.at(-1)?.revision, 1)
  const split = sanitize.sanitizeNativeBrowserShellState({ ...single, revision: 2, nativeLayoutRevision: 2, activeTabId: 2,
    tabs: [...single.tabs, { tabId: 2, title: 'Chat', url: 'radius://chat/?id=new' }],
    splitLayout: { activeSlotId: 'slot', focusedCellId: 'two', slots: [{ id: 'slot', root: {
      kind: 'split', id: 'pair', axis: 'horizontal', sizes: [0.5, 0.5], children: [one, two],
    } }] } })
  runtime.updateState(split)
  assert.equal(runtime.published.at(-1)?.splitLayout.focusedCellId, 'two')
  ready()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(runtime.published.map(state => state.revision), [0, 1, 2])
  runtime.destroy()
})

test('startup waits for restored hidden content viewports, not just sidebar attachment', async () => {
  const runtime = setup(true, undefined, false, true)
  runtime.setNativeTabs([1])
  let ready = false
  const pending = runtime.spaceReady().then(() => { ready = true })
  assert.equal(runtime.tabSessionActivations(), 0, 'Do not load saved pages before the authenticated shell attaches')
  runtime.show()
  await runtime.ready()
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(ready, false, 'an empty renderer projection cannot hide restored native tabs')
  assert.equal(runtime.tabSessionActivations(), 1, 'Release deferred selected content before waiting for its viewport')
  const state = sanitize.sanitizeNativeBrowserShellState({ shellId: 'lifecycle-test', nativeLayoutRevision: 7, activeTabId: 1,
    tabs: [{ tabId: 1, title: 'Restored', url: 'about:blank', active: true }],
    singlePaneLayout: { enabled: true, layoutRevision: 7, targetWebContentsId: 1 } })
  runtime.updateState(state)
  await Promise.resolve()
  assert.equal(ready, false, 'tab projection alone does not attach its viewport')
  const frame = { x: 260, y: 0, width: 940, height: 800 }
  runtime.geometry({ protocolVersion: contracts.NATIVE_BROWSER_SHELL_PROTOCOL_VERSION, shellId: state.shellId,
    layoutRevision: 7, nativeLayoutRevision: 7, sequence: 1, enabled: true, targetWebContentsId: 1,
    windowContentBounds: { x: 0, y: 0, width: 1200, height: 800 }, mainRendererFrame: frame,
    sidebarFrame: null, browserCardFrame: frame, toolbarFrame: null, addressBarFrame: null,
    omniboxActivationFrame: null, splitControlFrame: null, tearOutTargetLayout: null, bookmarksFrame: null,
    viewportRect: frame, splitViewports: [], viewportVisibilityAuthoritative: true,
    managedViewportTargetWebContentsIds: [1], visibleViewportTargetWebContentsIds: [1] })
  await pending
  assert.equal(ready, true)
  assert.deepEqual(runtime.presented, [false], 'preparing content must not present the hidden Space')
  assert.equal(runtime.viewports.at(-1)?.[0].webContentsHandleId, 1)
  runtime.destroy()
  assert.equal(runtime.timers.size, 0)
})

test('a rejected native content activation cannot report a retained Space ready', async () => {
  const runtime = setup(true, undefined, false, true)
  runtime.setTabSessionActivationAccepted(false)
  runtime.show()
  await assert.rejects(runtime.spaceReady(), /could not prepare its saved tabs/)
  assert.equal(runtime.tabSessionActivations(), 1)
  assert.deepEqual(runtime.presented, [false])
  runtime.destroy()
  assert.equal(runtime.timers.size, 0)
})

test('closing a Space cancels pending content readiness and clears its listeners', async () => {
  const runtime = setup()
  runtime.setNativeTabs([1])
  runtime.show()
  const pending = assert.rejects(runtime.spaceReady(), /closed/)
  await Promise.resolve()
  runtime.destroy()
  await pending
  assert.equal(runtime.timers.size, 0)
  assert.equal(runtime.sender.listenerCount('destroyed'), 0)
})

test('failed native attach does not mark a Space as ready', async () => {
  const runtime = setup(false)
  let resolved = false
  const ready = runtime.ready().then(() => { resolved = true })
  const closed = assert.rejects(ready, /closed/)
  assert.equal(runtime.show(), false)
  assert(runtime.diagnostics.includes('native-shell:bridge-show-failed'))
  assert(!runtime.diagnostics.includes('native-shell:attached'))
  await Promise.resolve()
  assert.equal(resolved, false)
  runtime.destroy()
  await closed
})

test('explicit shell hide releases native geometry and is idempotent', () => {
  const runtime = setup()
  assert.equal(runtime.show(), true)
  assert.equal(runtime.hide(), true)
  assertReleased(runtime)
  assert.equal(runtime.hide(), false)
  runtime.destroy()
  assert.deepEqual(runtime.hidden, ['lifecycle-test'])
})

test('replacing a shell releases its previous owner without dropping the replacement', () => {
  const runtime = setup()
  assert.equal(runtime.show(), true)
  assert.equal(runtime.show(), true)
  assert.equal(runtime.owner(), 'lifecycle-test')
  assert.equal(runtime.sender.listenerCount('destroyed'), 1)
  assert.equal(runtime.timers.size, 1, 'only the replacement geometry retry remains')
  assert.equal(runtime.bounds.filter(rect => rect === null).length, 1)
  assert.deepEqual(runtime.viewports, [[]])
  assert.deepEqual(runtime.hidden, ['lifecycle-test'])
  runtime.destroy()
  assertReleased(runtime)
  assert.equal(runtime.hidden.length, 2)
})

test('failed native shell presentation cleans up the owner and destroyed listener', () => {
  const runtime = setup(false)
  assert.equal(runtime.show(), false)
  assertReleased(runtime)
  runtime.destroy()
  assert.deepEqual(runtime.hidden, [], 'do not hide a shell that was never shown')
})

test('sidebar side changes apply to the open window and survive renderer updates', () => {
  const runtime = setup(true, () => [])
  runtime.show()
  assert.equal(runtime.published.at(-1)?.sidebarOnRight, false)
  runtime.setSidebarOnRight(true)
  assert.equal(runtime.published.at(-1)?.sidebarOnRight, true)
  runtime.update([])
  assert.equal(runtime.published.at(-1)?.sidebarOnRight, true)
  runtime.setSidebarOnRight(false)
  assert.equal(runtime.published.at(-1)?.sidebarOnRight, false)
  runtime.destroy()
})

test('space swipe haptics refresh retained shells and override stale renderer preferences', () => {
  let enabled = true
  const runtime = setup(true, () => [], false, false, () => enabled)
  runtime.show()
  assert.equal(runtime.published.at(-1)?.spaceSwipeHaptics, true)
  enabled = false
  runtime.refreshSpaces()
  assert.equal(runtime.published.at(-1)?.spaceSwipeHaptics, false)
  runtime.update([])
  assert.equal(runtime.published.at(-1)?.spaceSwipeHaptics, false)
  enabled = true
  runtime.refreshSpaces()
  assert.equal(runtime.published.at(-1)?.spaceSwipeHaptics, true)
  runtime.destroy()
})

const coldChatState = (revision: number, activeTabId: number, tabs: Array<{ tabId: number; url: string }>): Partial<contracts.NativeBrowserShellState> => ({
  revision,
  nativeRevision: revision,
  nativeLayoutRevision: revision,
  activeTabId,
  spaceCreation: { profileId: 'p1', requestId: 0, profiles: [{ id: 'p1', name: 'Personal' }] },
  singlePaneLayout: { enabled: true, layoutRevision: revision, targetWebContentsId: activeTabId, urlBarVisible: false, contentFullscreen: false },
  tabs: tabs.map(tab => ({ tabId: tab.tabId, title: `Tab ${tab.tabId}`, url: tab.url, active: tab.tabId === activeTabId, loading: false, pinned: false, muted: false, audible: false, favicons: [] })),
  splitLayout: {
    activeSlotId: `slot-${activeTabId}`,
    focusedCellId: `cell-${activeTabId}`,
    slots: tabs.map(tab => ({ id: `slot-${tab.tabId}`, root: { kind: 'leaf', id: `cell-${tab.tabId}`, tabId: tab.tabId } })),
  },
})
const coldChatGeometry = (sequence: number, revision: number, targetWebContentsId: number, extra: Partial<contracts.NativeBrowserShellGeometry> = {}): contracts.NativeBrowserShellGeometry => ({
  protocolVersion: contracts.NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
  shellId: 'lifecycle-test',
  sequence,
  layoutRevision: revision,
  nativeLayoutRevision: revision,
  enabled: true,
  targetWebContentsId,
  managedViewportTargetWebContentsIds: [targetWebContentsId],
  visibleViewportTargetWebContentsIds: [targetWebContentsId],
  viewportVisibilityAuthoritative: true,
  viewportRect: { x: 240, y: 0, width: 960, height: 800 },
  sidebarRect: { x: 0, y: 0, width: 240, height: 800 },
  splitViewports: [],
  ...extra,
})

test('cold-chat viewport hold keeps the outgoing page across repeated updates and releases when ready', async () => {
  let resolveCold!: () => void
  let pendingCold: Promise<void> | null = new Promise<void>(resolve => { resolveCold = resolve })
  const pending = new Map<number, () => Promise<void> | null>([[20, () => pendingCold]])
  const runtime = setup(true, undefined, false, false, undefined, contents => pending.get(contents.id)?.() ?? null)
  const coldUrl = chatCreationSeed.withChatCreationSeed('radius://chat/', { generation: 'gen-1' })

  assert.equal(runtime.show(), true)
  assert.equal(runtime.updateState(coldChatState(1, 10, [{ tabId: 10, url: 'radius://chat/' }])), true)
  runtime.geometry(coldChatGeometry(1, 1, 10))
  assert.deepEqual(runtime.viewports.at(-1)?.map(v => v.webContentsHandleId), [10])

  // Switch to cold chat 20: sidebar updates immediately, viewport holds on tab 10.
  const viewportsBeforeCold = runtime.viewports.length
  assert.equal(runtime.updateState(coldChatState(2, 20, [{ tabId: 10, url: 'radius://chat/' }, { tabId: 20, url: coldUrl }])), true)
  assert.equal(runtime.published.at(-1)?.activeTabId, 20, 'sidebar publishes the new tab immediately')
  runtime.geometry(coldChatGeometry(2, 2, 20))
  assert.equal(runtime.viewports.length, viewportsBeforeCold, 'viewport stays held while cold chat is booting')

  // Repeated update sharing the same pending promise keeps holding without swapping.
  assert.equal(runtime.updateState(coldChatState(3, 20, [{ tabId: 10, url: 'radius://chat/' }, { tabId: 20, url: coldUrl }])), true)
  runtime.geometry(coldChatGeometry(3, 3, 20))
  assert.equal(runtime.viewports.length, viewportsBeforeCold)

  // Settling the cold chat releases the hold and swaps to tab 20 using the latest geometry.
  pendingCold = null
  resolveCold()
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(runtime.viewports.length, viewportsBeforeCold + 1)
  assert.deepEqual(runtime.viewports.at(-1)?.map(v => v.webContentsHandleId), [20])
  runtime.destroy()
})

test('cold-chat viewport hold bypasses when a retained tab closes or spaceCreationActive becomes true', () => {
  const pending30 = new Promise<void>(() => {})
  const pending40 = new Promise<void>(() => {})
  const pending = new Map<number, Promise<void>>([[30, pending30], [40, pending40]])
  const runtime = setup(true, undefined, false, false, undefined, contents => pending.get(contents.id) ?? null)
  const coldUrl30 = chatCreationSeed.withChatCreationSeed('radius://chat/', { generation: 'gen-30' })
  const coldUrl40 = chatCreationSeed.withChatCreationSeed('radius://chat/', { generation: 'gen-40' })

  assert.equal(runtime.show(), true)
  assert.equal(runtime.updateState(coldChatState(1, 10, [{ tabId: 10, url: 'radius://chat/' }])), true)
  runtime.geometry(coldChatGeometry(1, 1, 10))
  assert.deepEqual(runtime.viewports.at(-1)?.map(v => v.webContentsHandleId), [10])

  // Open cold chat 30 while tab 10 is retained -> held.
  const afterTab10 = runtime.viewports.length
  assert.equal(runtime.updateState(coldChatState(2, 30, [{ tabId: 10, url: 'radius://chat/' }, { tabId: 30, url: coldUrl30 }])), true)
  runtime.geometry(coldChatGeometry(2, 2, 30))
  assert.equal(runtime.viewports.length, afterTab10)

  // Closing the retained tab 10 bypasses the hold immediately and releases closed tab 10.
  assert.equal(runtime.updateState(coldChatState(3, 30, [{ tabId: 30, url: coldUrl30 }])), true)
  assert.equal(runtime.viewports.length, afterTab10 + 1)
  assert.deepEqual(runtime.viewports.at(-1), [], 'closed retained tab must be released immediately')

  // Return to a live ready tab 20, open cold chat 40 (held), then Space creation becomes active -> bypasses hold and hides viewports.
  assert.equal(runtime.updateState(coldChatState(4, 20, [{ tabId: 20, url: 'radius://chat/' }])), true)
  runtime.geometry(coldChatGeometry(4, 4, 20))
  assert.deepEqual(runtime.viewports.at(-1)?.map(v => v.webContentsHandleId), [20])

  const afterTab20 = runtime.viewports.length
  assert.equal(runtime.updateState(coldChatState(5, 40, [{ tabId: 20, url: 'radius://chat/' }, { tabId: 40, url: coldUrl40 }])), true)
  runtime.geometry(coldChatGeometry(5, 5, 40))
  assert.equal(runtime.viewports.length, afterTab20)

  runtime.geometry(coldChatGeometry(6, 5, 40, { spaceCreationActive: true, visibleViewportTargetWebContentsIds: [] }))
  assert.equal(runtime.viewports.length, afterTab20 + 1)
  assert.equal(runtime.viewports.at(-1)?.every(v => !v.visible), true, 'Space creation must hide viewports even during a cold-chat hold')
  runtime.destroy()
})
