import {
  cloneTabSlotsState,
  flattenLeaves,
  type TabSlotNode,
  type TabSlotsState,
} from '../lib/tab-slots'
import { evaluateNativeTabLayoutEvent } from '../lib/native-tab-layout'
import { recordBenchmarkEvent } from '../lib/benchmark-diagnostics'
import { getWindowSession, isMainOwnedWindow } from '@renderer/browser-runtime/window-session'

export interface RendererNativeTabLayoutReconciliationBinding {
  applyLayout: (layout: TabSlotsState, revision: number) => void
  enabled: boolean
  getCurrentLayout: () => TabSlotsState
  getWorkspaceLayoutRevision: () => number
  logSelectionDebug?: (event: string, detail?: Record<string, unknown>) => void
  reconcileWindow: (snapshot?: BrowserShellElectronWebContentsCurrentWindowSnapshot) => void
}

type LayoutListener = (
  layout: unknown,
  revision?: number,
  snapshot?: BrowserShellElectronWebContentsCurrentWindowSnapshot,
) => void

interface RendererNativeTabLayoutReconciliationServiceDependencies {
  subscribe?: (
    listener: LayoutListener,
  ) => (() => void) | null | undefined
}

function defaultSubscribe(
  listener: LayoutListener,
): (() => void) | null | undefined {
  if (
    typeof window === 'undefined'
    || !window.webContents
    || typeof window.webContents.onCurrentWindowLayoutChanged !== 'function'
  ) {
    return null
  }
  if (isMainOwnedWindow()) {
    let previous = -1
    return getWindowSession().subscribeNativeSnapshots(snapshot => {
      if (snapshot.layoutRevision === previous) return
      previous = snapshot.layoutRevision
      listener(snapshot.layout, snapshot.layoutRevision, snapshot)
    })
  }
  return window.webContents.onCurrentWindowLayoutChanged(listener)
}

function summarizeLayout(layout: TabSlotsState) {
  return {
    activeSlotId: layout.activeSlotId,
    focusedCellId: layout.focusedCellId,
    slots: layout.slots.map((slot) => ({
      id: slot.id,
      tabIds: flattenLeaves(slot.root).map((leaf) => leaf.tabId),
    })),
  }
}

function sameStructure(left: TabSlotNode, right: TabSlotNode): boolean {
  if (left.id !== right.id || left.kind !== right.kind) return false
  if (left.kind === 'leaf') return right.kind === 'leaf' && left.tabId === right.tabId
  return right.kind === 'split'
    && left.axis === right.axis
    && left.children.length === right.children.length
    && left.children.every((child, index) => sameStructure(child, right.children[index]))
}

/** Only pane sizes may change independently of the complete native tab tuple. */
function preservesStructureAndFocus(current: TabSlotsState, next: TabSlotsState): boolean {
  return current.activeSlotId === next.activeSlotId
    && current.focusedCellId === next.focusedCellId
    && current.slots.length === next.slots.length
    && current.slots.every((slot, index) => (
      slot.id === next.slots[index].id && sameStructure(slot.root, next.slots[index].root)
    ))
}

/**
 * Owns the accepted native-layout revision and the Electron layout stream.
 *
 * The service never invents split state. It validates each complete Electron
 * layout snapshot and folds size-only updates without delaying live resize.
 * Structural/focus changes arrive with the complete native window snapshot;
 * publishing them alone would pair new membership with a closed active tab.
 */
export class RendererNativeTabLayoutReconciliationService {
  private owner: object | null = null
  private binding: RendererNativeTabLayoutReconciliationBinding | null = null
  private generation = 0
  private acceptedRevision = 0
  private unsubscribe: (() => void) | null = null
  private readonly subscribe: NonNullable<
    RendererNativeTabLayoutReconciliationServiceDependencies['subscribe']
  >

  constructor(
    dependencies: RendererNativeTabLayoutReconciliationServiceDependencies = {},
  ) {
    this.subscribe = dependencies.subscribe ?? defaultSubscribe
  }

  bind(
    owner: object,
    binding: RendererNativeTabLayoutReconciliationBinding,
  ): void {
    if (this.owner === owner) {
      this.binding = binding
      this.syncSubscription(owner, this.generation)
      return
    }

    this.clear()
    this.owner = owner
    this.binding = binding
    this.generation += 1
    this.acceptedRevision = 0
    this.syncSubscription(owner, this.generation)
  }

  release(owner: object): boolean {
    if (this.owner !== owner) return false
    this.clear()
    this.owner = null
    this.binding = null
    this.generation += 1
    this.acceptedRevision = 0
    return true
  }

  getAcceptedRevision(): number {
    return this.acceptedRevision
  }

  noteAcceptedRevision(...revisions: Array<number | null | undefined>): number {
    for (const revision of revisions) {
      if (typeof revision === 'number' && Number.isFinite(revision)) {
        this.acceptedRevision = Math.max(this.acceptedRevision, revision)
      }
    }
    return this.acceptedRevision
  }

  private syncSubscription(owner: object, generation: number): void {
    const binding = this.currentBinding(owner, generation)
    if (!binding?.enabled) {
      this.unsubscribe?.()
      this.unsubscribe = null
      return
    }
    if (this.unsubscribe) return
    this.unsubscribe = this.subscribe((layout, revision = 0, snapshot) => {
      this.handleLayout(owner, generation, layout as TabSlotsState, revision, snapshot)
    }) ?? null
  }

  private handleLayout(
    owner: object,
    generation: number,
    layout: TabSlotsState,
    revision: number,
    snapshot?: BrowserShellElectronWebContentsCurrentWindowSnapshot,
  ): void {
    const binding = this.currentBinding(owner, generation)
    if (!binding?.enabled) return
    recordBenchmarkEvent('nativeWindowLayout.event', {
      focusedCellId: layout?.focusedCellId ?? null,
      revision,
    })
    const nextLayout = cloneTabSlotsState(layout)
    const currentLayout = binding.getCurrentLayout()
    const decision = evaluateNativeTabLayoutEvent({
      currentLayout,
      nextLayout,
      eventRevision: revision,
      acceptedRevision: Math.max(
        this.acceptedRevision,
        binding.getWorkspaceLayoutRevision(),
      ),
    })
    binding.logSelectionDebug?.('native.layoutChanged.event', {
      decisionStatus: decision.status,
      gapDetected: decision.gapDetected,
      nextAcceptedRevision: decision.nextAcceptedRevision,
      nextLayout: summarizeLayout(nextLayout),
      revision,
      wouldChangeState: decision.wouldChangeState,
    })
    if (decision.gapDetected) {
      recordBenchmarkEvent('nativeWindowLayout.revisionGap', {
        acceptedRevision: decision.acceptedRevision,
        eventRevision: decision.eventRevision,
      })
      // Main-owned delivery already contains the authoritative complete tuple.
      // Do not synchronously serialize/read it again just because intermediate
      // layout revisions were coalesced. Legacy hints still require recovery.
      const completeSnapshot = snapshot?.membershipComplete && snapshot.validation.valid
        && snapshot.layoutRevision === revision && snapshot.layout === layout
        ? snapshot : undefined
      binding.reconcileWindow(completeSnapshot)
      // Recovery folds a complete snapshot, possibly newer than this event.
      // Never overwrite it with the layout that triggered the recovery.
      this.noteAcceptedRevision(binding.getWorkspaceLayoutRevision())
      return
    }
    if (decision.status === 'stale') return
    if (decision.wouldChangeState && !preservesStructureAndFocus(currentLayout, nextLayout)) {
      recordBenchmarkEvent('nativeWindowLayout.awaitingCompleteSnapshot', { revision })
      binding.logSelectionDebug?.('native.layoutChanged.awaitingCompleteSnapshot', { revision })
      // Do not advance the accepted fence: the pushed snapshot or compact
      // mutation acknowledgement must still be allowed to fold this revision.
      return
    }
    this.acceptedRevision = decision.nextAcceptedRevision
    if (!decision.wouldChangeState) return
    binding.logSelectionDebug?.('native.layoutChanged.apply', {
      nextLayout: summarizeLayout(nextLayout),
      revision,
    })
    binding.applyLayout(nextLayout, decision.nextAcceptedRevision)
  }

  private currentBinding(
    owner: object,
    generation: number,
  ): RendererNativeTabLayoutReconciliationBinding | null {
    return this.owner === owner && this.generation === generation ? this.binding : null
  }

  private clear(): void {
    this.unsubscribe?.()
    this.unsubscribe = null
  }
}

export const rendererNativeTabLayoutReconciliationService =
  new RendererNativeTabLayoutReconciliationService()
