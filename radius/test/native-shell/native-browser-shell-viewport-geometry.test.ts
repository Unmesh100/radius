import assert from 'node:assert/strict'
import test from 'node:test'
import { NativeBrowserShellViewportGeometryController } from '../../src/shared/native-shell/viewport-geometry-controller'

import { resolveNativeBrowserShellViewportRect, resolveNativeBrowserShellPreviewVisibility } from '../../src/main/features/native-shell/native-browser-shell-viewport-geometry.ts'
import { sanitizeNativeBrowserShellState } from '../../src/shared/native-shell/sanitize.ts'
import {
  NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
  type NativeBrowserShellGeometry,
  type NativeBrowserShellTabSlotNode,
} from '../../src/shared/native-shell/contracts.ts'

function splitFixture() {
  const state = sanitizeNativeBrowserShellState({
    shellId: 'find-geometry-test',
    activeTabId: 3,
    nativeLayoutRevision: 7,
    tabs: [
      { tabId: 2, title: 'Left', url: 'https://left.test/', active: false },
      { tabId: 3, title: 'Right', url: 'https://right.test/', active: true },
    ],
    splitLayout: {
      slots: [{
        id: 'slot-1',
        root: {
          kind: 'split',
          id: 'split-1',
          axis: 'horizontal',
          children: [
            { kind: 'leaf', id: 'cell-2', tabId: 2 },
            { kind: 'leaf', id: 'cell-3', tabId: 3 },
          ],
        },
      }],
      activeSlotId: 'slot-1',
      focusedCellId: 'cell-3',
    },
  })
  const geometry: NativeBrowserShellGeometry = {
    protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
    shellId: state.shellId,
    layoutRevision: state.singlePaneLayout.layoutRevision,
    nativeLayoutRevision: state.nativeLayoutRevision,
    sequence: 4,
    enabled: false,
    targetWebContentsId: null,
    windowContentBounds: { x: 0, y: 0, width: 1200, height: 800 },
    mainRendererFrame: { x: 240, y: 0, width: 960, height: 800 },
    sidebarFrame: { x: 0, y: 0, width: 240, height: 800 },
    browserCardFrame: { x: 246, y: 6, width: 948, height: 788 },
    toolbarFrame: null,
    addressBarFrame: null,
    omniboxActivationFrame: null,
    splitControlFrame: null,
    tearOutTargetLayout: null,
    bookmarksFrame: null,
    viewportRect: null,
    splitViewports: [
      {
        cellId: 'cell-2',
        tabId: 2,
        targetWebContentsId: 2,
        viewportRect: { x: 246, y: 44, width: 466, height: 750 },
      },
      {
        cellId: 'cell-3',
        tabId: 3,
        targetWebContentsId: 3,
        viewportRect: { x: 728, y: 44, width: 466, height: 750 },
      },
    ],
    viewportVisibilityAuthoritative: true,
    managedViewportTargetWebContentsIds: [2, 3],
    visibleViewportTargetWebContentsIds: [2, 3],
  }
  return { geometry, state }
}

test('Space creation can hide split geometry without releasing ownership or blocking readiness', () => {
  const { state, geometry } = splitFixture()
  state.spaceCreation!.profiles = [{ id: 'default', name: 'Default' }] as NonNullable<typeof state.spaceCreation>['profiles']
  const batches: Array<readonly { webContentsHandleId: number; bounds: unknown; visible: boolean }[]> = []
  const controller = new NativeBrowserShellViewportGeometryController({
    setBrowserTabViewports: viewports => { batches.push(viewports); return true },
  })
  assert.equal(controller.receive(geometry, state), 'applied')
  const original = batches.at(-1)!
  const hidden = { ...geometry, sequence: 5, spaceCreationActive: true,
    visibleViewportTargetWebContentsIds: [], splitViewports: [] }
  assert.equal(controller.receive(hidden, state), 'applied')
  assert.equal(controller.hasReadyViewports, true)
  assert.deepEqual(batches.at(-1), original.map(viewport => ({ ...viewport, visible: false })))
  assert.equal(controller.receive({ ...geometry, sequence: 6 }, state), 'applied')
  assert.deepEqual(batches.at(-1), original, 'cancel restores the same pane bounds and ownership')
})

test('hidden Space geometry still requires matching layout revision and managed owners', () => {
  const { state, geometry } = splitFixture()
  state.browserContentHidden = true
  for (const invalid of [{ nativeLayoutRevision: 0 }, { managedViewportTargetWebContentsIds: [2] }]) {
    const controller = new NativeBrowserShellViewportGeometryController({ setBrowserTabViewports: () => true })
    assert.equal(controller.receive({ ...geometry, visibleViewportTargetWebContentsIds: [], splitViewports: [], ...invalid }, state), 'pending')
    assert.equal(controller.hasReadyViewports, false)
  }
})

test('preview resume distinguishes authoritative offscreen from unknown or mismatched geometry', () => {
  const { state, geometry } = splitFixture()
  assert.equal(resolveNativeBrowserShellPreviewVisibility(state, geometry, 2), true)
  assert.equal(resolveNativeBrowserShellPreviewVisibility(state, geometry, 9), false)
  assert.equal(resolveNativeBrowserShellPreviewVisibility(state, null, 9), null)
  assert.equal(resolveNativeBrowserShellPreviewVisibility(state, { ...geometry, nativeLayoutRevision: 0 }, 9), null)
  assert.equal(resolveNativeBrowserShellPreviewVisibility(state, { ...geometry, viewportVisibilityAuthoritative: false }, 9), null)
  assert.equal(resolveNativeBrowserShellPreviewVisibility(state, { ...geometry, splitViewports: [] }, 2), null)
})

function manyPanes(ids: number[], revision = 7) {
  const base = splitFixture()
  const tree = (members: number[], depth = 0): NativeBrowserShellTabSlotNode => {
    if (members.length === 1) return { kind: 'leaf', id: `cell-${members[0]}`, tabId: members[0]! }
    const middle = Math.ceil(members.length / 2)
    return { kind: 'split', id: `branch-${depth}-${members[0]}`,
      axis: depth % 2 === 0 ? 'horizontal' : 'vertical',
      children: [tree(members.slice(0, middle), depth + 1), tree(members.slice(middle), depth + 1)] }
  }
  const state = { ...base.state, nativeLayoutRevision: revision, activeTabId: ids.at(-1) ?? null,
    tabs: ids.map(tabId => ({ ...base.state.tabs[0]!, tabId, active: tabId === ids.at(-1) })),
    singlePaneLayout: { ...base.state.singlePaneLayout, layoutRevision: revision,
      enabled: ids.length === 1, targetWebContentsId: ids.length === 1 ? ids[0]! : null },
    splitLayout: { activeSlotId: ids.length ? 'slot-1' : null,
      focusedCellId: ids.length ? `cell-${ids.at(-1)}` : null,
      slots: ids.length ? [{ id: 'slot-1', root: tree(ids) }] : [] } }
  const geometry: NativeBrowserShellGeometry = { ...base.geometry,
    sequence: revision, nativeLayoutRevision: revision, layoutRevision: revision,
    enabled: ids.length === 1, targetWebContentsId: state.singlePaneLayout.targetWebContentsId,
    viewportRect: ids.length === 1 ? base.geometry.browserCardFrame : null,
    splitViewports: ids.length === 1 ? [] : ids.map((tabId, index) => ({
      cellId: `cell-${tabId}`, tabId, targetWebContentsId: tabId,
      viewportRect: { x: 246 + index * 100, y: 44, width: 96, height: 750 },
    })), managedViewportTargetWebContentsIds: ids, visibleViewportTargetWebContentsIds: ids }
  return { state, geometry }
}

test('page-dialog geometry accepts visible unfocused split panes without weakening focused-only consumers', () => {
  const { state, geometry } = splitFixture()
  assert.equal(resolveNativeBrowserShellViewportRect(state, geometry, 2), null)
  assert.deepEqual(resolveNativeBrowserShellViewportRect(state, geometry, 2, { includeUnfocused: true }),
    geometry.splitViewports[0].viewportRect)
  for (const unavailable of [
    { ...geometry, nativeLayoutRevision: geometry.nativeLayoutRevision - 1 },
    { ...geometry, visibleViewportTargetWebContentsIds: [3] },
    { ...geometry, viewportVisibilityAuthoritative: false },
  ]) assert.equal(resolveNativeBrowserShellViewportRect(state, unavailable, 2, { includeUnfocused: true }), null)
  assert.equal(resolveNativeBrowserShellViewportRect({ ...state, browserContentHidden: true }, geometry, 2,
    { includeUnfocused: true }), null)
})

for (const closing of [2, 5, 9]) {
  test(`closing split ${closing} keeps all surviving native viewports attached during the geometry handoff`, () => {
    const ids = [2, 3, 4, 5, 6, 7, 8, 9]
    const before = manyPanes(ids)
    const after = manyPanes(ids.filter(id => id !== closing), 8)
    const batches: Array<readonly { webContentsHandleId: number; bounds: unknown; visible: boolean }[]> = []
    const ready: unknown[] = []
    const controller = new NativeBrowserShellViewportGeometryController({
      setBrowserTabViewports: viewports => { batches.push(viewports); return true },
    }, receipt => { ready.push(receipt) })
    assert.equal(controller.receive(before.geometry, before.state), 'applied')
    const accepted = batches.at(-1)!
    assert.equal(controller.reconcile(after.state), 'pending')
    assert.deepEqual(batches.at(-1), accepted.filter(viewport => viewport.webContentsHandleId !== closing))
    assert.equal(ready.length, 1, 'old bounds never acknowledge the new layout or keyboard focus')
    const count = batches.length
    controller.reconcile(after.state)
    assert.equal(batches.length, count, 'waiting must not churn native attachments')
    assert.equal(controller.receive(after.geometry, after.state), 'applied')
    assert.equal(ready.length, 2)
    assert.ok(batches.every(batch => batch.length >= 7 && batch.every(viewport => viewport.visible)))
  })
}

test('rapid split closes retain only surviving accepted panes, including the two-to-one transition', () => {
  let ids = [2, 3, 4, 5, 6, 7, 8, 9]
  const initial = manyPanes(ids)
  const batches: number[][] = []
  const ready: unknown[] = []
  const controller = new NativeBrowserShellViewportGeometryController({
    setBrowserTabViewports: viewports => { batches.push(viewports.map(v => v.webContentsHandleId)); return true },
  }, receipt => { ready.push(receipt) })
  controller.receive(initial.geometry, initial.state)
  for (let revision = 8; ids.length > 1; revision++) {
    ids = ids.slice(0, -1)
    const next = manyPanes(ids, revision)
    assert.equal(controller.reconcile(next.state), 'pending')
    assert.deepEqual(batches.at(-1), ids)
    assert.equal(ready.length, 1)
  }
  const single = manyPanes(ids, 15)
  assert.equal(controller.receive(single.geometry, single.state), 'applied')
  assert.equal(ready.length, 2)
  const empty = manyPanes([], 16)
  controller.reconcile(empty.state)
  assert.deepEqual(batches.at(-1), [], 'closing the last pane really removes its viewport')
})

test('pending geometry never exposes a newly selected or newly created pane at another pane’s bounds', () => {
  const before = manyPanes([2, 3])
  const batches: number[][] = []
  const controller = new NativeBrowserShellViewportGeometryController({
    setBrowserTabViewports: viewports => { batches.push(viewports.map(v => v.webContentsHandleId)); return true },
  })
  controller.receive(before.geometry, before.state)
  const added = manyPanes([2, 3, 4], 8)
  assert.equal(controller.reconcile(added.state), 'pending')
  assert.deepEqual(batches, [[2, 3]])
  const switched = manyPanes([8, 9], 9)
  controller.reconcile(switched.state)
  assert.deepEqual(batches.at(-1), [])
  assert.equal(controller.receive(switched.geometry, switched.state), 'applied')
  assert.deepEqual(batches.at(-1), [8, 9])
})

test('switching groups retains the previous presentation until complete destination geometry arrives', () => {
  const before = manyPanes([2, 3])
  const after = manyPanes([8, 9], 8)
  const tabs = [...before.state.tabs, ...after.state.tabs]
  const batches: number[][] = []
  const ready: unknown[] = []
  const controller = new NativeBrowserShellViewportGeometryController({
    setBrowserTabViewports: viewports => { batches.push(viewports.map(viewport => viewport.webContentsHandleId)); return true },
  }, receipt => { ready.push(receipt) })
  controller.receive(before.geometry, { ...before.state, tabs })
  assert.equal(controller.reconcile({ ...after.state, tabs }), 'pending')
  assert.deepEqual(batches, [[2, 3]], 'a switch must never submit an intermediate empty root')
  assert.equal(ready.length, 1, 'the retained presentation cannot acknowledge new selection or focus')
  assert.equal(controller.receive(after.geometry, { ...after.state, tabs }), 'applied')
  assert.deepEqual(batches, [[2, 3], [8, 9]])
  assert.equal(ready.length, 2)
})

test('visibility revocation and explicit release still apply while geometry is pending', () => {
  const before = manyPanes([2, 3, 4, 5])
  const batches: Array<readonly { webContentsHandleId: number; visible: boolean }[]> = []
  const controller = new NativeBrowserShellViewportGeometryController({
    setBrowserTabViewports: viewports => { batches.push(viewports); return true },
  })
  controller.receive(before.geometry, before.state)
  const next = manyPanes([2, 3, 4], 8)
  controller.reconcile({ ...next.state, browserContentHidden: true })
  assert.deepEqual(batches.at(-1)?.map(v => [v.webContentsHandleId, v.visible]), [[2, false], [3, false], [4, false]])
  controller.reconcile(next.state)
  assert.ok(batches.at(-1)?.every(v => !v.visible), 'unhide also waits for accepted geometry')
  controller.release()
  controller.reconcile(next.state)
  assert.deepEqual(batches.at(-1), [], 'released presentation cannot be resurrected by a stale update')
})

test('native Space drafts hide all retained panes and cancel restores their exact viewports', () => {
  for (const ids of [[2], [2, 3], [2, 3, 4, 5]]) {
    const before = manyPanes(ids)
    const state = { ...before.state, spaceCreation: { profileId: 'work', requestId: 0,
      profiles: [{ id: 'work', name: 'Work' }] } }
    const original = structuredClone(state)
    const batches: Array<readonly { webContentsHandleId: number; visible: boolean }[]> = []
    const controller = new NativeBrowserShellViewportGeometryController({
      setBrowserTabViewports: viewports => { batches.push(viewports); return true },
    })
    assert.equal(controller.receive(before.geometry, state), 'applied')
    const initial = batches.at(-1)
    const draft = { ...before.geometry, sequence: 8, spaceCreationActive: true,
      visibleViewportTargetWebContentsIds: [] }
    assert.equal(controller.receive(draft, state), 'applied')
    assert.deepEqual(batches.at(-1)?.map(v => [v.webContentsHandleId, v.visible]), ids.map(id => [id, false]))
    assert.equal(resolveNativeBrowserShellViewportRect(state, draft, ids[0]!, { includeUnfocused: true }), null)
    assert.equal(controller.receive({ ...before.geometry, sequence: 9 }, state), 'applied')
    assert.deepEqual(batches.at(-1), initial)
    assert.equal(controller.receive(draft, state), 'ignored', 'late draft geometry cannot rehide the page after cancel')
    assert.deepEqual(state, original, 'presentation never mutates native tab, group, or focus identity')
  }
})

test('draft visibility cannot bypass missing profiles or native viewport membership', () => {
  const { state, geometry } = manyPanes([2, 3])
  const controller = new NativeBrowserShellViewportGeometryController({ setBrowserTabViewports: () => true })
  const draft = { ...geometry, spaceCreationActive: true, visibleViewportTargetWebContentsIds: [] }
  assert.equal(controller.receive(draft, state), 'pending')
  const available = { ...state, spaceCreation: { profileId: 'work', requestId: 0,
    profiles: [{ id: 'work', name: 'Work' }] } }
  assert.equal(controller.receive({ ...draft, sequence: 8, managedViewportTargetWebContentsIds: [99] }, available), 'pending')
})

test('rejected survivor pruning retries without acknowledging or forgetting the last accepted set', () => {
  const before = manyPanes([2, 3, 4])
  const next = manyPanes([2, 3], 8)
  let reject = false
  const batches: number[][] = []
  const controller = new NativeBrowserShellViewportGeometryController({
    setBrowserTabViewports: viewports => { batches.push(viewports.map(v => v.webContentsHandleId)); return !reject },
  })
  controller.receive(before.geometry, before.state)
  reject = true
  assert.equal(controller.reconcile(next.state), 'pending')
  reject = false
  assert.equal(controller.reconcile(next.state), 'pending')
  assert.deepEqual(batches, [[2, 3, 4], [2, 3], [2, 3]])
  assert.equal(controller.receive(next.geometry, next.state), 'applied')
})

test('wrong-shell and non-authoritative geometry cannot retain a prior presentation', () => {
  for (const revoke of ['shell', 'authority']) {
    const before = manyPanes([2, 3])
    const batches: number[][] = []
    const controller = new NativeBrowserShellViewportGeometryController({
      setBrowserTabViewports: viewports => { batches.push(viewports.map(v => v.webContentsHandleId)); return true },
    })
    controller.receive(before.geometry, before.state)
    if (revoke === 'shell') controller.reconcile({ ...before.state, shellId: 'another-shell' })
    else controller.receive({ ...before.geometry, sequence: 8, viewportVisibilityAuthoritative: false }, before.state)
    assert.deepEqual(batches.at(-1), [])
  }
})

test('fullscreen while awaiting split geometry revokes only the other visible panes', () => {
  const before = manyPanes([2, 3, 4])
  const batches: Array<readonly { webContentsHandleId: number; visible: boolean }[]> = []
  const controller = new NativeBrowserShellViewportGeometryController({
    setBrowserTabViewports: viewports => { batches.push(viewports); return true },
  })
  controller.receive(before.geometry, before.state)
  controller.reconcile({ ...before.state, nativeLayoutRevision: 8,
    contentFullscreen: true, contentFullscreenWebContentsId: 3, browserContentHidden: true })
  assert.deepEqual(batches.at(-1)?.map(v => [v.webContentsHandleId, v.visible]), [[2, false], [3, true], [4, false]])
})

test('reordered geometry callbacks cannot reattach panes from an obsolete split layout', () => {
  const before = manyPanes([2, 3, 4])
  const next = manyPanes([2, 3], 8)
  const batches: number[][] = []
  const ready: unknown[] = []
  const controller = new NativeBrowserShellViewportGeometryController({
    setBrowserTabViewports: viewports => { batches.push(viewports.map(v => v.webContentsHandleId)); return true },
  }, receipt => { ready.push(receipt) })
  controller.receive(before.geometry, before.state)
  controller.reconcile(next.state)
  assert.equal(controller.receive({ ...before.geometry, sequence: 8 }, next.state), 'pending')
  assert.deepEqual(batches.at(-1), [2, 3])
  assert.equal(ready.length, 1)
  assert.equal(controller.receive({ ...next.geometry, sequence: 9 }, next.state), 'applied')
  const count = batches.length
  assert.equal(controller.receive({ ...before.geometry, sequence: 8 }, next.state), 'ignored')
  assert.equal(batches.length, count)
  assert.equal(ready.length, 2)
})

test('viewport binding and focus readiness follow the native active pane, not remembered layout focus', () => {
  const { geometry, state } = splitFixture()
  const staleState = { ...state, splitLayout: { ...state.splitLayout,
    focusedCellId: 'cell-2', activeSlotId: 'previous',
    slots: [{ id: 'previous', root: { kind: 'leaf' as const, id: 'previous-cell', tabId: 9 } },
      ...state.splitLayout.slots],
  } }
  const ready: { focusedCellId: string | null }[] = []
  const controller = new NativeBrowserShellViewportGeometryController({
    setBrowserTabViewports: () => true,
  }, receipt => { ready.push(receipt) })
  assert.equal(controller.receive(geometry, staleState), 'applied')
  assert.equal(ready[0]?.focusedCellId, 'cell-3')
})

test('find geometry resolves the exact visible AppKit split viewport', () => {
  const { geometry, state } = splitFixture()
  assert.deepEqual(
    resolveNativeBrowserShellViewportRect(state, geometry, 3),
    { x: 728, y: 44, width: 466, height: 750 },
  )
  assert.equal(resolveNativeBrowserShellViewportRect(state, geometry, 2), null)
  assert.equal(resolveNativeBrowserShellViewportRect(state, geometry, 9), null)
  assert.equal(resolveNativeBrowserShellViewportRect(
    { ...state, browserContentHidden: true },
    { ...geometry, visibleViewportTargetWebContentsIds: [] },
    3,
  ), null)
})

test('find geometry follows single-pane and fullscreen native ownership', () => {
  const { geometry: splitGeometry, state: splitState } = splitFixture()
  const singlePaneState = {
    ...splitState,
    singlePaneLayout: {
      ...splitState.singlePaneLayout,
      enabled: true,
      layoutRevision: 12,
      targetWebContentsId: 3,
    },
  }
  const viewportRect = { x: 246, y: 44, width: 948, height: 750 }
  const singlePaneGeometry: NativeBrowserShellGeometry = {
    ...splitGeometry,
    layoutRevision: 12,
    enabled: true,
    targetWebContentsId: 3,
    viewportRect,
    splitViewports: [],
  }
  assert.deepEqual(
    resolveNativeBrowserShellViewportRect(singlePaneState, singlePaneGeometry, 3),
    viewportRect,
  )

  const fullscreenState = {
    ...singlePaneState,
    contentFullscreen: true,
    contentFullscreenWebContentsId: 2,
    browserContentHidden: true,
  }
  const fullscreenRect = { x: 0, y: 0, width: 1200, height: 800 }
  const fullscreenGeometry: NativeBrowserShellGeometry = {
    ...singlePaneGeometry,
    targetWebContentsId: 2,
    viewportRect: fullscreenRect,
    managedViewportTargetWebContentsIds: [2, 3],
    visibleViewportTargetWebContentsIds: [2],
  }
  assert.deepEqual(
    resolveNativeBrowserShellViewportRect(fullscreenState, fullscreenGeometry, 2),
    fullscreenRect,
  )
  assert.equal(
    resolveNativeBrowserShellViewportRect(fullscreenState, fullscreenGeometry, 3),
    null,
  )
  assert.equal(
    resolveNativeBrowserShellViewportRect(
      fullscreenState,
      { ...fullscreenGeometry, nativeLayoutRevision: 6 },
      2,
    ),
    null,
  )
})


test('presentation receipts are independent per pane and reject superseded layouts', async () => {
  const pending: Array<{ id: number, resolve: (value: boolean) => void }> = []
  const presented: Array<[number, number]> = []
  const controller = new NativeBrowserShellViewportGeometryController({
    setBrowserTabViewports: () => true,
    waitForBrowserTabViewportPresentation: id => new Promise(resolve => pending.push({ id, resolve })),
  }, undefined, (sequence, id) => presented.push([sequence, id]))
  const first = manyPanes([2, 3])
  controller.receive(first.geometry, first.state)
  await Promise.resolve()
  assert.equal(pending.length, 2)
  pending.find(item => item.id === 2)!.resolve(true)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(presented, [[first.geometry.sequence, 2]])
  const second = manyPanes([4], 8)
  controller.receive(second.geometry, second.state)
  await Promise.resolve()
  pending.find(item => item.id === 3)!.resolve(true)
  pending.find(item => item.id === 4)!.resolve(true)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(presented, [[first.geometry.sequence, 2], [second.geometry.sequence, 4]])
})

for (const ids of [[2], [2, 3]]) {
  const layout = ids.length === 1 ? 'single pane' : 'split panes'

  test(`rejected presentation waits re-arm on unchanged geometry for ${layout}`, async () => {
    const pending: Array<{ id: number; resolve(value: boolean): void; reject(error: Error): void }> = []
    const presented: Array<[number, number]> = []
    const controller = new NativeBrowserShellViewportGeometryController({
      setBrowserTabViewports: () => true,
      waitForBrowserTabViewportPresentation: id => new Promise<boolean>((resolve, reject) => {
        pending.push({ id, resolve, reject })
      }),
    }, undefined, (sequence, id) => presented.push([sequence, id]))
    const { state, geometry } = manyPanes(ids)
    try {
      assert.equal(controller.receive(geometry, state), 'applied')
      await Promise.resolve()
      assert.deepEqual(pending.map(request => request.id), ids)
      for (const request of pending) request.reject(new Error('Native presentation wait rejected'))
      await new Promise<void>(resolve => setImmediate(resolve))
      assert.deepEqual(presented, [], 'rejection must never acknowledge presentation')

      // No new geometry sequence, selection, navigation, or Space-resume event.
      assert.equal(controller.reconcile(state), 'applied')
      await Promise.resolve()
      assert.deepEqual(pending.map(request => request.id), [...ids, ...ids],
        'unchanged geometry must not remain latched to rejected native waits')
      for (const request of pending.slice(ids.length)) request.resolve(true)
      await new Promise<void>(resolve => setImmediate(resolve))
      assert.deepEqual(presented, ids.map(id => [geometry.sequence, id]))
    } finally {
      controller.release()
      for (const request of pending) request.resolve(false)
    }
  })

  test(`stale rejected presentation waits cannot clear a newer pending identity for ${layout}`, async () => {
    const pending: Array<{ id: number; resolve(value: boolean): void; reject(error: Error): void }> = []
    const presented: Array<[number, number]> = []
    const controller = new NativeBrowserShellViewportGeometryController({
      setBrowserTabViewports: () => true,
      waitForBrowserTabViewportPresentation: id => new Promise<boolean>((resolve, reject) => {
        pending.push({ id, resolve, reject })
      }),
    }, undefined, (sequence, id) => presented.push([sequence, id]))
    const { state, geometry } = manyPanes(ids)
    try {
      assert.equal(controller.receive(geometry, state), 'applied')
      await Promise.resolve()
      const stale = pending.slice()
      // Renew the generation without changing the geometry/identity. Checking
      // only identity equality cannot distinguish these old and new requests.
      assert.equal(controller.resumePresentation(state), 'applied')
      await Promise.resolve()
      assert.deepEqual(pending.map(request => request.id), [...ids, ...ids])
      const current = pending.slice(ids.length)
      for (const request of stale) request.reject(new Error('Superseded native wait rejected'))
      await new Promise<void>(resolve => setImmediate(resolve))
      assert.deepEqual(presented, [])

      assert.equal(controller.reconcile(state), 'applied')
      await Promise.resolve()
      assert.equal(pending.length, ids.length * 2,
        'stale rejection must not re-arm or supersede the current pending generation')
      for (const request of current) request.resolve(true)
      await new Promise<void>(resolve => setImmediate(resolve))
      assert.deepEqual(presented, ids.map(id => [geometry.sequence, id]),
        'the current generation must still be able to acknowledge presentation')
    } finally {
      controller.release()
      for (const request of pending) request.resolve(false)
    }
  })
}

function deferredPresentationFixture() {
  const pending: Array<{ id: number; resolve(value: boolean): void; reject(error: Error): void }> = []
  const presented: Array<[number, number]> = []
  const controller = new NativeBrowserShellViewportGeometryController({
    setBrowserTabViewports: () => true,
    waitForBrowserTabViewportPresentation: id => new Promise<boolean>((resolve, reject) => {
      pending.push({ id, resolve, reject })
    }),
  }, undefined, (sequence, id) => presented.push([sequence, id]))
  return { controller, pending, presented, dispose: () => {
    controller.release()
    for (const request of pending) request.resolve(false)
  } }
}

test('split rejection re-arms the batch without accepting an obsolete pending sibling success', async t => {
  const { controller, pending, presented, dispose } = deferredPresentationFixture()
  t.after(dispose)
  const { state, geometry } = manyPanes([2, 3])
  assert.equal(controller.receive(geometry, state), 'applied')
  await Promise.resolve()
  assert.deepEqual(pending.map(request => request.id), [2, 3])
  pending[0]!.reject(new Error('Left pane native wait failed'))
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.deepEqual(presented, [])

  assert.equal(controller.reconcile(state), 'applied')
  await Promise.resolve()
  assert.deepEqual(pending.map(request => request.id), [2, 3, 2, 3])
  pending[1]!.resolve(true)
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.deepEqual(presented, [], 'the old sibling belongs to the superseded batch')
  controller.reconcile(state)
  await Promise.resolve()
  assert.equal(pending.length, 4, 'obsolete success must not disturb the new pending batch')

  pending[3]!.resolve(true)
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.deepEqual(presented, [[geometry.sequence, 3]], 'the new sibling presents independently')
  pending[2]!.resolve(true)
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.deepEqual(presented, [[geometry.sequence, 3], [geometry.sequence, 2]])
})

test('rejection after release cannot invalidate a newly attached presentation wait', async t => {
  const { controller, pending, presented, dispose } = deferredPresentationFixture()
  t.after(dispose)
  const { state, geometry } = manyPanes([2])
  controller.receive(geometry, state)
  await Promise.resolve()
  assert.equal(pending.length, 1)
  controller.release()
  assert.equal(controller.hasReadyViewports, false)
  assert.equal(controller.reconcile(state), 'applied')
  await Promise.resolve()
  assert.equal(pending.length, 2)

  pending[0]!.reject(new Error('Released native wait failed'))
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.deepEqual(presented, [])
  controller.reconcile(state)
  await Promise.resolve()
  assert.equal(pending.length, 2, 'released generation cannot reset the attached request identity')
  pending[1]!.resolve(true)
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.deepEqual(presented, [[geometry.sequence, 2]])
})

test('rejection with newer unapplied geometry waits for matching state before requesting presentation', async t => {
  const { controller, pending, presented, dispose } = deferredPresentationFixture()
  t.after(dispose)
  const before = manyPanes([2])
  const after = manyPanes([3], 8)
  controller.receive(before.geometry, before.state)
  await Promise.resolve()
  assert.equal(pending.length, 1)
  assert.equal(controller.receive(after.geometry, before.state), 'pending')
  assert.equal(controller.hasReadyViewports, false)
  pending[0]!.reject(new Error('Old geometry native wait failed'))
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.deepEqual(presented, [])
  assert.equal(controller.reconcile(before.state), 'pending')
  await Promise.resolve()
  assert.equal(pending.length, 1, 'unmatched geometry cannot authorize another native wait')

  assert.equal(controller.reconcile(after.state), 'applied')
  await Promise.resolve()
  assert.deepEqual(pending.map(request => request.id), [2, 3])
  controller.reconcile(after.state)
  await Promise.resolve()
  assert.equal(pending.length, 2)
  pending[1]!.resolve(true)
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.deepEqual(presented, [[after.geometry.sequence, 3]])
})

test('a synchronous native presentation throw permits unchanged-geometry reconciliation to retry', async t => {
  let calls = 0
  const presented: Array<[number, number]> = []
  const controller = new NativeBrowserShellViewportGeometryController({
    setBrowserTabViewports: () => true,
    waitForBrowserTabViewportPresentation: () => {
      if (++calls === 1) throw new Error('Native wait threw synchronously')
      return Promise.resolve(true)
    },
  }, undefined, (sequence, id) => presented.push([sequence, id]))
  t.after(() => { controller.release() })
  const { state, geometry } = manyPanes([2])
  assert.equal(controller.receive(geometry, state), 'applied')
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(calls, 1)
  assert.deepEqual(presented, [])
  assert.equal(controller.reconcile(state), 'applied')
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(calls, 2)
  assert.deepEqual(presented, [[geometry.sequence, 2]])
  controller.reconcile(state)
  await Promise.resolve()
  assert.equal(calls, 2, 'successful receipt remains idempotent')
})

test('released and failed presentation requests never expose a pane', async () => {
  const pending: Array<(value: boolean) => void> = []
  const presented: number[] = []
  const controller = new NativeBrowserShellViewportGeometryController({
    setBrowserTabViewports: () => true,
    waitForBrowserTabViewportPresentation: () => new Promise(resolve => pending.push(resolve)),
  }, undefined, (_sequence, id) => presented.push(id))
  const first = manyPanes([2, 3])
  controller.receive(first.geometry, first.state)
  await Promise.resolve()
  pending[0](false)
  controller.release()
  pending[1](true)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(presented, [])
})

test('retained Space activation renews hidden presentation without a geometry change or reload', async () => {
  const pending: Array<(value: boolean) => void> = []
  const presented: Array<[number, number]> = []
  const controller = new NativeBrowserShellViewportGeometryController({
    setBrowserTabViewports: () => true,
    waitForBrowserTabViewportPresentation: () => new Promise(resolve => pending.push(resolve)),
  }, undefined, (sequence, id) => presented.push([sequence, id]))
  const { state, geometry } = manyPanes([2])
  controller.receive(geometry, state)
  await Promise.resolve()
  pending[0](false) // A prewarmed, hidden Space cannot present yet.
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(presented, [])
  assert.equal(controller.resumePresentation(state), 'applied')
  await Promise.resolve()
  assert.equal(pending.length, 2)
  pending[1](true)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(presented, [[geometry.sequence, 2]])

  controller.resumePresentation(state)
  await Promise.resolve()
  controller.resumePresentation(state) // Rapid A-B-A before the prior wait resolves.
  await Promise.resolve()
  pending[2](true)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(presented.length, 1, 'Old activation receipt cannot expose the newly presented Space')
  pending[3](true)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(presented.length, 2)
  controller.release()
  assert.equal(controller.resumePresentation({ ...state, shellId: 'other' }), 'ignored')
  await Promise.resolve()
  assert.equal(pending.length, 4, 'Wrong-shell geometry cannot authorize presentation')
})
