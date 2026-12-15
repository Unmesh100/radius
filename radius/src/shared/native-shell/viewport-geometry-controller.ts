import type {
  NativeBrowserShellGeometry,
  NativeBrowserShellRect,
  NativeBrowserShellState,
  NativeBrowserShellViewportsReady,
} from './contracts'

export interface NativeBrowserShellBrowserTabViewport {
  webContentsHandleId: number
  bounds: NativeBrowserShellRect
  visible: boolean
  /** Clockwise DIP radii: top-left, top-right, bottom-right, bottom-left. */
  cornerRadii?: [number, number, number, number]
  /** Opaque compositor coverage for a newly visible pane until presentation. */
  transitionBackgroundColor?: string
}

export interface NativeBrowserShellViewportHostTarget {
  setBrowserTabViewports: (
    viewports: readonly NativeBrowserShellBrowserTabViewport[],
  ) => boolean
  focusBrowserTabViewport?: (webContentsHandleId: number) => boolean
  waitForBrowserTabViewportPresentation?: (webContentsHandleId: number) => Promise<boolean>
}

export interface NativeBrowserShellMainRendererTarget {
  setMainWebContentsViewBoundsOverride: (
    rect: NativeBrowserShellRect | null,
  ) => boolean
}

export type NativeBrowserGeometryApplyResult =
  | 'applied'
  | 'ignored'
  | 'pending'
  | 'released'

function setBrowserTabViewports(
  target: NativeBrowserShellViewportHostTarget,
  viewports: readonly NativeBrowserShellBrowserTabViewport[],
): boolean {
  try {
    return target.setBrowserTabViewports(viewports)
  } catch {
    // A destroyed BrowserWindow has no remaining viewport ownership to
    // release. Every non-empty batch must be retried against a live window.
    return viewports.length === 0
  }
}

type NativeBrowserShellViewportIdentity = {
  cellId: string | null
  tabId: number
  targetWebContentsId: number
  viewportRect: NativeBrowserShellRect
}

function flattenSplitLeaves(
  node: NativeBrowserShellState['splitLayout']['slots'][number]['root'],
): Array<{ cellId: string; tabId: number }> {
  return node.kind === 'leaf'
    ? [{ cellId: node.id, tabId: node.tabId }]
    : node.children.flatMap(flattenSplitLeaves)
}

function activeViewportLeaves(
  state: NativeBrowserShellState,
): Array<{ cellId: string; tabId: number }> {
  if (state.activeTabId !== null) {
    const slot = state.splitLayout.slots.find((candidate) => (
      flattenSplitLeaves(candidate.root).some((leaf) => leaf.tabId === state.activeTabId)
    ))
    return slot ? flattenSplitLeaves(slot.root) : []
  }
  const activeSlot = (
    state.splitLayout.activeSlotId
      ? state.splitLayout.slots.find((slot) => slot.id === state.splitLayout.activeSlotId) ?? null
      : null
  ) ?? state.splitLayout.slots[0] ?? null
  return activeSlot ? flattenSplitLeaves(activeSlot.root) : []
}

function activeSplitLeaves(
  state: NativeBrowserShellState,
): Array<{ cellId: string; tabId: number }> {
  const leaves = activeViewportLeaves(state)
  return leaves.length >= 2 ? leaves : []
}

function sameIntegerSet(left: readonly number[], right: readonly number[]): boolean {
  if (left.length !== right.length) return false
  const rightIds = new Set(right)
  return left.every((id) => rightIds.has(id))
}

function sameViewport(left: NativeBrowserShellBrowserTabViewport,
  right: NativeBrowserShellBrowserTabViewport | undefined): boolean {
  return right !== undefined && left.webContentsHandleId === right.webContentsHandleId
    && left.visible === right.visible
    && left.bounds.x === right.bounds.x && left.bounds.y === right.bounds.y
    && left.bounds.width === right.bounds.width && left.bounds.height === right.bounds.height
    && left.transitionBackgroundColor === right.transitionBackgroundColor
    && left.cornerRadii?.length === right.cornerRadii?.length
    && (left.cornerRadii?.every((radius, index) => radius === right.cornerRadii?.[index]) ?? true)
}

function normalizedRendererBounds(
  bounds: NativeBrowserShellRect,
  sidebarWidth: number,
  sidebarOnRight: boolean,
): NativeBrowserShellRect {
  const width = Math.max(0, Math.round(bounds.width))
  const height = Math.max(0, Math.round(bounds.height))
  const inset = Math.min(width, Math.max(0, Math.round(sidebarWidth)))
  return { x: sidebarOnRight ? 0 : inset, y: 0, width: width - inset, height }
}


export function nativeBrowserShellMainRendererBoundsForState(
  state: NativeBrowserShellState,
  windowContentBounds: NativeBrowserShellRect,
): NativeBrowserShellRect {
  const sidebarWidth = state.contentFullscreen || state.contentFullscreenWebContentsId != null || state.sidebarCollapsed || state.pagePopup
    ? 0
    : Math.max(state.sidebarMinimumWidth, state.sidebarWidth)
  return normalizedRendererBounds(windowContentBounds, sidebarWidth, state.sidebarOnRight === true)

}

export function nativeBrowserShellMainRendererBoundsForGeometry(
  geometry: NativeBrowserShellGeometry,
): NativeBrowserShellRect {
  return { ...geometry.mainRendererFrame }
}

/**
 * Applies AppKit-owned window partition geometry to BrowserWindow's primary
 * renderer view. The AppKit overlay remains full-window while the renderer is
 * physically inset, so React no longer needs to reserve sidebar space.
 */
export class NativeBrowserShellMainRendererGeometryController {
  private latestGeometry: NativeBrowserShellGeometry | null = null
  private lastReceivedSequence = -1
  private lastAppliedSequence = -1

  constructor(private readonly target: NativeBrowserShellMainRendererTarget) {}

  applyState(
    state: NativeBrowserShellState,
    windowContentBounds: NativeBrowserShellRect,
  ): NativeBrowserGeometryApplyResult {
    return this.target.setMainWebContentsViewBoundsOverride(
      nativeBrowserShellMainRendererBoundsForState(state, windowContentBounds),
    ) ? 'applied' : 'pending'
  }

  receive(
    geometry: NativeBrowserShellGeometry,
    state: NativeBrowserShellState,
  ): NativeBrowserGeometryApplyResult {
    if (geometry.shellId !== state.shellId) return 'ignored'
    if (geometry.sequence <= this.lastReceivedSequence) return 'ignored'
    this.lastReceivedSequence = geometry.sequence
    this.latestGeometry = geometry
    return this.reconcile(state)
  }

  reconcile(state: NativeBrowserShellState): NativeBrowserGeometryApplyResult {
    const geometry = this.latestGeometry
    if (!geometry) return 'pending'
    if (geometry.shellId !== state.shellId) return 'ignored'
    if (geometry.sequence <= this.lastAppliedSequence) return 'ignored'
    return this.reapplyLatest(state)
  }

  reapplyLatest(state: NativeBrowserShellState): NativeBrowserGeometryApplyResult {
    const geometry = this.latestGeometry
    if (!geometry) return 'pending'
    if (geometry.shellId !== state.shellId) return 'ignored'
    if (!this.target.setMainWebContentsViewBoundsOverride(
      nativeBrowserShellMainRendererBoundsForGeometry(geometry),
    )) return 'pending'
    this.lastAppliedSequence = geometry.sequence
    return 'applied'
  }

  release(): NativeBrowserGeometryApplyResult {
    this.latestGeometry = null
    this.lastReceivedSequence = -1
    this.lastAppliedSequence = -1
    return this.target.setMainWebContentsViewBoundsOverride(null)
      ? 'released'
      : 'pending'
  }
}

/**
 * Reconciles AppKit-owned geometry with BrowserWindow-owned native viewports.
 * One validated call replaces the complete hosted set, so a split layout can
 * never expose a half-applied combination of old and new pane ownership.
 */
export class NativeBrowserShellViewportGeometryController {
  private latestGeometry: NativeBrowserShellGeometry | null = null
  private lastReceivedSequence = -1
  private readonly lastBoundsByWebContentsId = new Map<number, NativeBrowserShellRect>()
  private lastReadyIdentity: string | null = null
  // Presentation only: the last batch actually accepted by the native host.
  // Never use this to infer tab membership, selection, or new pane bounds.
  private appliedViewports: readonly NativeBrowserShellBrowserTabViewport[] = []
  private presentationGeneration = 0
  private presentationIdentity: string | null = null

  constructor(
    private readonly target: NativeBrowserShellViewportHostTarget,
    private readonly onViewportsReady?: (receipt: NativeBrowserShellViewportsReady) => void,
    private readonly onViewportPresented?: (sequence: number, webContentsHandleId: number) => void,
  ) {}

  /** A retained Space can become visible without a new geometry sequence.
   * Its hidden/cancelled presentation wait must not leave a loading cover over
   * the already loaded page. Fence old replies and request a fresh native
   * receipt using only the existing, validated geometry and tab snapshot.
   */
  resumePresentation(state: NativeBrowserShellState): NativeBrowserGeometryApplyResult {
    this.presentationGeneration += 1
    this.presentationIdentity = null
    return this.reconcile(state)
  }

  /** Accepted matching native geometry, independent of compositor visibility.
   * Hidden Spaces cannot acknowledge first paint until they are presented. */
  get hasReadyViewports(): boolean { return this.lastReadyIdentity !== null }
  /** Currently visible viewport IDs retained on the native host. */
  get retainedVisibleWebContentsIds(): readonly number[] {
    return this.appliedViewports.filter(viewport => viewport.visible).map(viewport => viewport.webContentsHandleId)
  }

  receive(
    geometry: NativeBrowserShellGeometry,
    state: NativeBrowserShellState,
  ): NativeBrowserGeometryApplyResult {
    if (geometry.shellId !== state.shellId) return 'ignored'
    if (geometry.sequence <= this.lastReceivedSequence) return 'ignored'
    this.lastReceivedSequence = geometry.sequence
    this.latestGeometry = geometry
    return this.reconcile(state)
  }

  reconcile(state: NativeBrowserShellState): NativeBrowserGeometryApplyResult {
    const geometry = this.latestGeometry
    if (!geometry) return 'pending'
    if (geometry.shellId !== state.shellId) {
      this.release()
      return 'ignored'
    }

    if (!geometry.viewportVisibilityAuthoritative) {
      this.release()
      return 'released'
    }

    if (geometry.nativeLayoutRevision !== state.nativeLayoutRevision) {
      return this.awaitMatchingGeometry(state, 'native-layout-revision')
    }

    const fullscreenWebContentsId = state.contentFullscreenWebContentsId
    const expectedManagedIds = state.singlePaneLayout.enabled
      && state.singlePaneLayout.targetWebContentsId !== null
      ? [state.singlePaneLayout.targetWebContentsId]
      : activeViewportLeaves(state).map((leaf) => leaf.tabId)
    const expectedVisibleIds = fullscreenWebContentsId !== null
      ? [fullscreenWebContentsId]
      : state.browserContentHidden || (geometry.spaceCreationActive === true
        && !state.contentFullscreen && state.spaceCreation.profiles.length > 0)
        ? []
        : expectedManagedIds
    if (
      !sameIntegerSet(geometry.managedViewportTargetWebContentsIds, expectedManagedIds)
      || !sameIntegerSet(geometry.visibleViewportTargetWebContentsIds, expectedVisibleIds)
    ) {
      return this.awaitMatchingGeometry(state, `id-sets expected=${JSON.stringify(expectedManagedIds)}/${JSON.stringify(expectedVisibleIds)}`)
    }

    const input = state.singlePaneLayout
    const splitLeaves = activeSplitLeaves(state)
    if (
      fullscreenWebContentsId === null
      && (!input.enabled || input.targetWebContentsId === null)
      && splitLeaves.length === 0
    ) {
      return this.release() ? 'released' : 'pending'
    }

    let desired: NativeBrowserShellViewportIdentity[]
    if (expectedVisibleIds.length === 0 && geometry.splitViewports.length === 0 && !geometry.viewportRect) {
      // The Space form removes split views from AppKit's layout. Its hidden
      // geometry legitimately has no pane rectangles. Keep native ownership
      // and the last bounds, but hide every managed viewport. Requiring visible
      // rectangles here deadlocks create: it waits for the source to be ready
      // while the form only restores those rectangles after create completes.
      desired = []
    } else if (fullscreenWebContentsId !== null) {
      if (
        geometry.targetWebContentsId !== fullscreenWebContentsId
        || !geometry.enabled
        || !geometry.viewportRect
        || geometry.splitViewports.length > 0
      ) {
        this.release()
        return 'ignored'
      }
      desired = [{
        cellId: null,
        tabId: fullscreenWebContentsId,
        targetWebContentsId: fullscreenWebContentsId,
        viewportRect: geometry.viewportRect,
      }]
    } else if (input.enabled && input.targetWebContentsId !== null) {
      if (geometry.layoutRevision !== input.layoutRevision) {
        return this.awaitMatchingGeometry(state, `single-pane-layout-revision geometry=${geometry.layoutRevision} input=${input.layoutRevision}`)
      }
      if (
        geometry.targetWebContentsId !== input.targetWebContentsId
        || !geometry.enabled
        || !geometry.viewportRect
        || geometry.splitViewports.length > 0
      ) {
        this.release()
        return 'ignored'
      }
      desired = [{
        cellId: null,
        tabId: input.targetWebContentsId,
        targetWebContentsId: input.targetWebContentsId,
        viewportRect: geometry.viewportRect,
      }]
    } else {
      if (
        geometry.enabled
        || geometry.targetWebContentsId !== null
        || geometry.viewportRect !== null
        || geometry.splitViewports.length !== splitLeaves.length
      ) {
        this.release()
        return 'ignored'
      }
      const geometryByCellId = new Map(
        geometry.splitViewports.map((viewport) => [viewport.cellId, viewport]),
      )
      desired = splitLeaves.flatMap((leaf) => {
        const viewport = geometryByCellId.get(leaf.cellId)
        return viewport?.tabId === leaf.tabId ? [{
          cellId: leaf.cellId,
          tabId: leaf.tabId,
          targetWebContentsId: viewport.targetWebContentsId,
          viewportRect: viewport.viewportRect,
        }] : []
      })
      if (desired.length !== splitLeaves.length) {
        this.release()
        return 'ignored'
      }
    }

    const focusedTabId = state.activeTabId
    desired.sort((left, right) => {
      const leftFocused = left.tabId === focusedTabId
      const rightFocused = right.tabId === focusedTabId
      return Number(leftFocused) - Number(rightFocused)
    })
    for (const viewport of desired) {
      this.lastBoundsByWebContentsId.set(
        viewport.targetWebContentsId,
        viewport.viewportRect,
      )
    }
    const desiredById = new Map(
      desired.map((viewport) => [viewport.targetWebContentsId, viewport]),
    )
    const visibleIds = new Set(geometry.visibleViewportTargetWebContentsIds)
    const viewports = expectedManagedIds.map((webContentsId): NativeBrowserShellBrowserTabViewport => {
      const viewport = desiredById.get(webContentsId)
      return {
        webContentsHandleId: webContentsId,
        bounds: viewport?.viewportRect
          ?? this.lastBoundsByWebContentsId.get(webContentsId)
          ?? { x: 0, y: 0, width: 0, height: 0 },
        visible: visibleIds.has(webContentsId),
        ...(this.target.waitForBrowserTabViewportPresentation
          ? { transitionBackgroundColor: state.dark ? '#101010' : '#ffffff' }
          : {}),
        cornerRadii: state.contentFullscreen
          ? [0, 0, 0, 0]
          : !geometry.enabled ? [0, 0, 9, 9]
            : geometry.toolbarFrame ? [0, 0, 10, 10] : [10, 10, 10, 10],
      }
    })
    viewports.sort((left, right) => {
      if (left.visible !== right.visible) return Number(left.visible) - Number(right.visible)
      const leftFocused = left.webContentsHandleId === focusedTabId
      const rightFocused = right.webContentsHandleId === focusedTabId
      return Number(leftFocused) - Number(rightFocused)
    })
    const applied = this.applyViewports(viewports)
    if (!applied) {
      this.lastReadyIdentity = null
      return 'pending'
    }
    const receipt: NativeBrowserShellViewportsReady = {
      shellId: state.shellId,
      nativeLayoutRevision: state.nativeLayoutRevision,
      activeTabId: state.activeTabId,
      focusedCellId: activeViewportLeaves(state)
        .find((leaf) => leaf.tabId === state.activeTabId)?.cellId ?? null,
      visibleWebContentsIds: viewports
        .filter((viewport) => viewport.visible)
        .map((viewport) => viewport.webContentsHandleId),
    }
    const identity = JSON.stringify(receipt)
    if (identity !== this.lastReadyIdentity) {
      this.lastReadyIdentity = identity
      this.onViewportsReady?.(receipt)
    }
    this.awaitPresentation(geometry, viewports)
    return 'applied'
  }

  private awaitPresentation(
    geometry: NativeBrowserShellGeometry,
    viewports: readonly NativeBrowserShellBrowserTabViewport[],
  ): void {
    const wait = this.target.waitForBrowserTabViewportPresentation
    if (!wait || !this.onViewportPresented) return
    const identity = JSON.stringify([geometry.sequence, viewports])
    if (identity === this.presentationIdentity) return
    this.presentationIdentity = identity
    const generation = ++this.presentationGeneration
    for (const viewport of viewports) {
      if (!viewport.visible) continue
      const waitStartedAt = Date.now()
      void Promise.resolve().then(() => generation === this.presentationGeneration
        ? wait(viewport.webContentsHandleId) : false).then((presented) => {
        if (typeof process !== 'undefined' && process.env?.RADIUS_NATIVE_SHELL_TRACE === '1') {
          console.log(`[native-shell-trace] presentation ${JSON.stringify({ tab: viewport.webContentsHandleId, sequence: geometry.sequence, presented, ms: Date.now() - waitStartedAt, staleGeneration: generation !== this.presentationGeneration, staleSequence: geometry.sequence !== this.latestGeometry?.sequence })}`)
        }
        if (generation !== this.presentationGeneration || geometry.sequence !== this.latestGeometry?.sequence) return
        if (!presented) {
          this.presentationIdentity = null
          return
        }
        this.onViewportPresented?.(geometry.sequence, viewport.webContentsHandleId)
      }).catch(() => {
        // Closing a window or losing its compositor cannot expose pending panes.
        // A transient native failure is not a presentation receipt. Permit the
        // next reconciliation to wait again even if the pane geometry did not
        // change. Never let an obsolete rejection invalidate a newer request.
        if (generation === this.presentationGeneration && geometry.sequence === this.latestGeometry?.sequence) {
          this.presentationIdentity = null
        }
      })
    }
  }

  private applyViewports(viewports: readonly NativeBrowserShellBrowserTabViewport[]): boolean {
    if (!setBrowserTabViewports(this.target, viewports)) return false
    this.appliedViewports = viewports
    return true
  }

  private awaitMatchingGeometry(state: NativeBrowserShellState, reason = 'unspecified'): NativeBrowserGeometryApplyResult {
    this.lastReadyIdentity = null
    if (typeof process !== 'undefined' && process.env?.RADIUS_NATIVE_SHELL_TRACE === '1') {
      console.log(`[native-shell-trace] await-geometry ${JSON.stringify({ reason, geometryNativeLayoutRevision: this.latestGeometry?.nativeLayoutRevision, stateNativeLayoutRevision: state.nativeLayoutRevision, managed: this.latestGeometry?.managedViewportTargetWebContentsIds, visible: this.latestGeometry?.visibleViewportTargetWebContentsIds, retained: this.appliedViewports.map(v => [v.webContentsHandleId, v.visible]) })}`)
    }
    // Geometry can arrive after its browser snapshot. A close commits its native
    // layout first; tearing down the previous batch in that gap unbinds its
    // Chromium views and can present an empty root frame. Retain the accepted
    // presentation for tabs that still exist in this window until a complete
    // replacement is available, including a switch to another split group.
    // Closed tabs and explicit visibility revocations still take effect now.
    // This grants no new bounds, visibility, focus or readiness receipt.
    const managed = new Set(state.tabs.map(tab => tab.tabId))
    const retained = this.appliedViewports
      .filter(viewport => managed.has(viewport.webContentsHandleId))
      .map(viewport => ({ ...viewport, visible: viewport.visible && (
        state.contentFullscreenWebContentsId !== null
          ? viewport.webContentsHandleId === state.contentFullscreenWebContentsId
          : !state.browserContentHidden
      ) }))
    const next = retained
    if (next.length !== this.appliedViewports.length
      || next.some((viewport, index) => !sameViewport(viewport, this.appliedViewports[index]))) {
      this.applyViewports(next)
    }
    return 'pending'
  }

  release(): boolean {
    this.presentationGeneration += 1
    this.presentationIdentity = null
    this.lastReadyIdentity = null
    this.appliedViewports = []
    return setBrowserTabViewports(this.target, [])
  }
}
