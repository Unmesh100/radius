import { adjacentSplitPane } from '@shared/tabs/adjacent-split-pane'
import { rendererChatRuntimeService } from '@renderer/features/chat/host/renderer-chat-runtime-service'
import { rendererContentFullscreenStore } from '@renderer/features/native-shell/renderer-content-fullscreen-store'
import { isChatCreationUrl } from '@shared/chat/chat-creation-seed'
import { seedChatCreation } from './chat-creation-seed'
import { closeMainWindowCell, executeMainWindowSplit, getMainWindowClient, isMainOwnedWindow } from '@renderer/browser-runtime/window-session'
import {
  buildRadiusCoreTerminalPopoutPageUrl,
  parseTerminalPopoutPageUrl,
  resolveInternalPageAlias,
} from '@shared/internal-pages/urls'
import { createTerminalInstanceId } from '@renderer/features/terminal/terminal-tabs-state'
import {
  findLeaf,
  findSlotContainingCell,
  findSlotContainingTab,
  flattenLeaves,
  focusedLeaf,
  visibleTabIds,
  type SplitDirection,
  type TabSlotsState,
} from '../lib/tab-slots'
import {
  recordBenchmarkDuration,
  recordBenchmarkEvent,
} from '../lib/benchmark-diagnostics'
import type { TabManager, WebContentsHandle } from './tab-manager'
import { browserShellMetadataWithTabExtras, browserShellTabExtrasFromMetadata, browserShellTabExtrasStore, type BrowserShellTabExtras } from '../state/tab-extras-store'
import { buildTabGroupsFromNativeSnapshots } from '../groups/tab-groups'
import { resolveNewChatWorkspace } from '@renderer/features/chat/lib/chat-workspace-inheritance'
import { rendererChatHostStore } from '@renderer/features/chat/host/renderer-chat-host-store'
import type { ProjectRecord } from '@renderer/features/chat/context/chat-conversations-state'
import { withWorkspaceTabPresentation } from '../lib/workspace-tab-descriptor'
import type {
  TabWorkspaceModel,
  WorkspaceActivationOutcome,
  WorkspaceSplitOutcome,
  WorkspaceSnapshot,
} from '../workspace/tab-workspace-model'

export type RendererSplitRevisionOptions = {
  expectedLayoutRevision?: number
  expectedRevision?: number
}

export type RendererSeparateTabOptions = RendererSplitRevisionOptions & {
  /** Dissolve the whole split, leaving every pane as its own tab. */
  wholeSplit?: boolean
}

export type RendererSplitTabWithTabOptions = RendererSplitRevisionOptions & {
  anchorTabId?: number
  createNewTabForSameSplitDrop?: boolean
  createNewTabOnSelfDrop?: boolean
  targetClientPoint?: { x: number; y: number } | null
}

export type RendererSplitTabWithNewTabOptions = RendererSplitRevisionOptions & {
  anchorTabId?: number
}

export type RendererSplitTabWithUrlOptions = {
  anchorTabId?: number | null
  tabExtras?: BrowserShellTabExtras
  onTabCreated?: (tabId: number) => void
}

export type RendererTabSplitCommitKind =
  | 'move-split-tab'
  | 'resize-split'
  | 'separate-tab-from-split'
  | 'split-tab-with-blank-anchor'
  | 'split-tab-with-blank-partner'
  | 'split-tab-with-new-tab'
  | 'split-tab-with-tab'
  | 'split-tab-with-url'

export type RendererTabSplitCommit = {
  kind: RendererTabSplitCommitKind
  presentation: 'full' | 'layout-only'
  snapshot: WorkspaceSnapshot
  tabId: number | null
  /** Created destination before the guest publishes its first observed URL. */
  targetUrl?: string
  syncViewport: boolean
}

export type RendererTabSplitFocusPreparation = {
  focusMode: string
  focusedGuest: boolean
  hasContentView: boolean
  postedComposerFocus: boolean
}

export type RendererTabSplitFocusCommit = {
  cellId: string
  outcome: WorkspaceActivationOutcome
  preparation: RendererTabSplitFocusPreparation
  tabId: number
  targetHandle: WebContentsHandle
}

export interface RendererTabSplitRuntimeBinding {
  tabManager: Pick<TabManager, 'list'>
  workspaceModel: Pick<
    TabWorkspaceModel,
    | 'clearAutoLastTabReplacement'
    | 'createActiveTab'
    | 'getLatest'
    | 'activateTab'
    | 'moveSplitTab'
    | 'splitTabs'
    | 'splitWithNewTab'
    | 'setSplitSizes'
    | 'unsplitTab'
  >
  closeTab: (tabId: number, expectedLayoutRevision: number) => Promise<ElectronWebContentsCloseResult>
  readNativeSnapshot: () => BrowserShellElectronWebContentsCurrentWindowSnapshot
  prepareFocus: (context: {
    cellId: string
    tabId: number
    targetHandle: WebContentsHandle | null
  }) => RendererTabSplitFocusPreparation
  getTargetCellIdAtClientPoint: (
    point: RendererSplitTabWithTabOptions['targetClientPoint'],
  ) => string | null
  resolveBlankTabUrl: (
    purpose: 'drag-partner' | 'new-tab',
  ) => string | null
  onCommitted: (commit: RendererTabSplitCommit) => void
  onFocusCommitted: (commit: RendererTabSplitFocusCommit) => void
}

function nowMs(): number {
  return globalThis.performance?.now() ?? Date.now()
}

function splitTabUrl(rawValue: string): string {
  const terminalPayload = parseTerminalPopoutPageUrl(rawValue)
  if (!terminalPayload || terminalPayload.transferTerminalTabs) return rawValue
  return buildRadiusCoreTerminalPopoutPageUrl({
    ...terminalPayload,
    terminalInstanceId: createTerminalInstanceId(),
  })
}

function terminalTransferUrlWithOwner(
  rawValue: string,
  ownerBrowserTabId: number,
): string | null {
  const terminalPayload = parseTerminalPopoutPageUrl(rawValue)
  if (!terminalPayload?.transferTerminalTabs) return null
  return buildRadiusCoreTerminalPopoutPageUrl({
    ...terminalPayload,
    ownerBrowserTabId,
  })
}

function oppositeSplitDirection(direction: SplitDirection): SplitDirection {
  switch (direction) {
    case 'left': return 'right'
    case 'right': return 'left'
    case 'up': return 'down'
    case 'down': return 'up'
  }
}

function siblingAnchorForSplitDrop(
  layout: TabSlotsState,
  tabId: number,
  direction: SplitDirection,
): number | null {
  const slot = findSlotContainingTab(layout, tabId)
  if (!slot) return null
  const siblingTabIds = visibleTabIds(slot.root).filter((candidate) => candidate !== tabId)
  if (siblingTabIds.length === 0) return null
  return direction === 'right' || direction === 'down'
    ? siblingTabIds[siblingTabIds.length - 1] ?? null
    : siblingTabIds[0] ?? null
}

function tabIdForCellId(layout: TabSlotsState, cellId: string | null): number | null {
  if (!cellId) return null
  const slot = findSlotContainingCell(layout, cellId)
  const leaf = slot ? findLeaf(slot.root, cellId) : null
  return leaf?.tabId ?? null
}

function matchesExpectedRevisions(
  snapshot: WorkspaceSnapshot,
  options: RendererSplitRevisionOptions,
): boolean {
  return (
    (options.expectedRevision === undefined ||
      options.expectedRevision === snapshot.nativeRevision) &&
    (options.expectedLayoutRevision === undefined ||
      options.expectedLayoutRevision === snapshot.nativeLayoutRevision)
  )
}

function readSplitCommandSnapshot(
  binding: RendererTabSplitRuntimeBinding,
  options: RendererSplitRevisionOptions = {},
): BrowserShellElectronWebContentsCurrentWindowSnapshot | null {
  // Native metadata and selection commits can lead the renderer projection.
  // Resolve both the target layout and its fence from one authoritative read;
  // never relabel a cached layout with a newer revision or retry a stale drag.
  const snapshot = binding.readNativeSnapshot()
  if (!snapshot.validation.valid || !snapshot.membershipComplete) return null
  if (options.expectedRevision !== undefined && options.expectedRevision !== snapshot.revision) return null
  if (options.expectedLayoutRevision !== undefined && options.expectedLayoutRevision !== snapshot.layoutRevision) return null
  return snapshot
}

/**
 * Window-lifetime semantic owner for split-tab commands.
 *
 * The service keeps no tab or layout state. Every decision is made from the
 * authoritative native snapshot for split creation, every mutation is revision-fenced, and
 * presentation is notified only after the model has folded Electron's
 * authoritative commit.
 */
export class RendererTabSplitService {
  private owner: object | null = null
  private binding: RendererTabSplitRuntimeBinding | null = null

  constructor(
    private readonly readExtras = browserShellTabExtrasStore.getExtras,
    private readonly readProject: (id: string) => ProjectRecord | undefined =
      id => rendererChatHostStore.getSnapshot().projectsById[id],
    private readonly readRuntime = rendererChatRuntimeService.getRuntimeSelectionForTab,
  ) {}

  private newTabMetadata(
    binding: RendererTabSplitRuntimeBinding,
    snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot,
    anchorTabId: number | null,
  ): unknown {
    if (anchorTabId === null) return undefined
    const anchor = snapshot.states.find(state => state.id === anchorTabId)
    const extras = { ...this.readExtras(anchorTabId), ...browserShellTabExtrasFromMetadata(anchor?.metadata) }
    const tabGroups = buildTabGroupsFromNativeSnapshots(
      snapshot.states.map(state => ({ tabId: state.id, groupId: state.groupId ?? -1 })),
      snapshot.groups, binding.workspaceModel.getLatest().groups,
    )
    const scope = resolveNewChatWorkspace({ browserTabId: anchorTabId, tabGroups, extras,
      readProject: this.readProject, entryPoint: 'new-split' })
    // A fresh unassigned pane must not inherit the source conversation's
    // scratch folder, draft, page attachment, or conversation id.
    return scope.projectPath ? browserShellMetadataWithTabExtras(undefined, scope, false) : undefined
  }

  bind(owner: object, binding: RendererTabSplitRuntimeBinding): () => boolean {
    this.owner = owner
    this.binding = binding
    return () => this.release(owner)
  }

  release(owner: object): boolean {
    if (this.owner !== owner) return false
    this.owner = null
    this.binding = null
    return true
  }

  readonly splitTabWithTab = async (
    tabId: number,
    direction: SplitDirection = 'right',
    options: RendererSplitTabWithTabOptions = {},
  ): Promise<void> => {
    if (isMainOwnedWindow()) {
      const model = getMainWindowClient().getSnapshot().model
      const cellId = options.anchorTabId === undefined
        ? this.binding?.getTargetCellIdAtClientPoint(options.targetClientPoint ?? null) ?? null : null
      const anchor = options.anchorTabId ?? tabIdForCellId(model.layout, cellId) ?? model.activeTabId
      await executeMainWindowSplit('drop', { tabId: anchor, targetTabId: tabId, direction,
        expectedRevision: options.expectedRevision ?? model.revision,
        expectedLayoutRevision: options.expectedLayoutRevision ?? model.layoutRevision,
        ...(options.createNewTabForSameSplitDrop === undefined ? {} : { createNewTabForSameSplitDrop: options.createNewTabForSameSplitDrop }),
        ...(options.createNewTabOnSelfDrop === undefined ? {} : { createNewTabOnSelfDrop: options.createNewTabOnSelfDrop }),
      })
      return
    }
    const binding = this.binding
    const owner = this.owner
    if (!binding || !owner) return

    // Lazy/native-created tabs need not have a renderer capability yet.
    // Chromium membership, not the adapter's sparse handles, authorizes a split.
    const before = readSplitCommandSnapshot(binding, options)
    if (!before || !before.ids.includes(tabId)) return
    const initialLayout = before.layout
    const explicitAnchorTabId = options.anchorTabId
    if (
      explicitAnchorTabId !== undefined &&
      !findSlotContainingTab(initialLayout, explicitAnchorTabId)
    ) return
    const targetCellId = explicitAnchorTabId === undefined
      ? binding.getTargetCellIdAtClientPoint(options.targetClientPoint ?? null)
      : null
    const targetAnchorTabId = tabIdForCellId(initialLayout, targetCellId)
    let anchorTabId = explicitAnchorTabId ?? targetAnchorTabId ??
      focusedLeaf(initialLayout)?.tabId ?? before.activeTabId
    const expectedRevision = before.revision
    const sourceDropSlot = findSlotContainingTab(initialLayout, tabId)
    const anchorDropSlot = anchorTabId !== null
      ? findSlotContainingTab(initialLayout, anchorTabId)
      : null
    const splitDropAnchorTabId =
      options.createNewTabForSameSplitDrop === true &&
      anchorTabId !== null &&
      sourceDropSlot !== null &&
      anchorDropSlot !== null &&
      sourceDropSlot.id === anchorDropSlot.id &&
      visibleTabIds(sourceDropSlot.root).length > 1
        ? anchorTabId
        : options.createNewTabOnSelfDrop === true && anchorTabId === tabId
          ? tabId
          : null

    if (splitDropAnchorTabId !== null) {
      const url = binding.resolveBlankTabUrl('drag-partner')
      if (!url) return
      binding.workspaceModel.clearAutoLastTabReplacement()
      const outcome = binding.workspaceModel.splitWithNewTab(splitDropAnchorTabId, url, {
        direction,
        activeTab: 'created',
        cause: { source: 'radius', label: 'runtime.split-tab-with-tab.blank-partner' },
        expectedRevision,
      })
      if (!outcome) return
      this.commit(owner, {
        kind: 'split-tab-with-blank-partner',
        presentation: 'full',
        snapshot: outcome.snapshot,
        tabId: outcome.tabId,
        targetUrl: url,
        syncViewport: false,
      })
      return
    }

    if (anchorTabId === null || anchorTabId === tabId) {
      const siblingAnchorTabId = anchorTabId === tabId
        ? siblingAnchorForSplitDrop(initialLayout, tabId, direction)
        : null
      if (siblingAnchorTabId !== null) {
        anchorTabId = siblingAnchorTabId
      } else {
        const url = binding.resolveBlankTabUrl('drag-partner')
        if (!url) return
        binding.workspaceModel.clearAutoLastTabReplacement()
        const outcome = binding.workspaceModel.splitWithNewTab(tabId, url, {
          direction: oppositeSplitDirection(direction),
          activeTab: 'anchor',
          cause: { source: 'radius', label: 'runtime.split-tab-with-tab.blank-anchor' },
          expectedRevision,
        })
        if (!outcome) return
        this.commit(owner, {
          kind: 'split-tab-with-blank-anchor',
          presentation: 'full',
          snapshot: outcome.snapshot,
          tabId,
          syncViewport: false,
        })
        return
      }
    }

    const outcome = binding.workspaceModel.splitTabs(anchorTabId, [tabId], {
      direction,
      activeTabId: tabId,
      cause: { source: 'radius', label: 'runtime.split-tab-with-tab' },
      expectedRevision,
    })
    if (!outcome) return
    this.commit(owner, {
      kind: 'split-tab-with-tab',
      presentation: 'full',
      snapshot: outcome.snapshot,
      tabId,
      syncViewport: false,
    })
  }

  readonly splitTabWithNewTab = async (
    direction: SplitDirection = 'right',
    options: RendererSplitTabWithNewTabOptions = {},
  ): Promise<number | null> => {
    if (isMainOwnedWindow()) {
      const result = await executeMainWindowSplit('open-picker', { tabId: options.anchorTabId, direction,
        expectedRevision: options.expectedRevision, expectedLayoutRevision: options.expectedLayoutRevision }) as { tabId: number }
      return result.tabId
    }
    const binding = this.binding
    const owner = this.owner
    if (!binding || !owner) return null
    const before = readSplitCommandSnapshot(binding, options)
    if (!before) return null
    const explicitAnchorTabId = options.anchorTabId
    if (
      explicitAnchorTabId !== undefined &&
      !findSlotContainingTab(before.layout, explicitAnchorTabId)
    ) return null
    const anchorTabId = explicitAnchorTabId ?? focusedLeaf(before.layout)?.tabId ?? before.activeTabId
    const expectedRevision = before.revision
    const rawUrl = binding.resolveBlankTabUrl('new-tab')
    if (!rawUrl) return null
    const scope = browserShellTabExtrasFromMetadata(this.newTabMetadata(binding, before, anchorTabId))
    const metadata = browserShellMetadataWithTabExtras(undefined, {
      ...scope,
      ...(anchorTabId !== null ? { startChatRuntime: this.readRuntime(anchorTabId) } : {}),
    }, false)
    const url = seedChatCreation(withWorkspaceTabPresentation(rawUrl, browserShellTabExtrasFromMetadata(metadata)), browserShellTabExtrasFromMetadata(metadata))
    binding.workspaceModel.clearAutoLastTabReplacement()
    const anchor = anchorTabId === null
      ? null
      : binding.tabManager.list().find((handle) => handle.id === anchorTabId) ?? null
    if (anchorTabId !== null && (!anchor || anchor.isDestroyed)) return null
    const outcome = anchor
      ? binding.workspaceModel.splitWithNewTab(anchor.id, url, {
          direction,
          activeTab: 'created',
          cause: { source: 'radius', label: 'runtime.split-tab-with-new-tab' },
          expectedRevision,
          ...(metadata ? { metadata } : {}),
        })
      : await binding.workspaceModel.createActiveTab(url, {
          cause: { source: 'radius', label: 'runtime.split-tab-with-new-tab.no-anchor' },
          expectedRevision,
        })
    if (!outcome) return null
    this.commit(owner, {
      kind: 'split-tab-with-new-tab',
      presentation: 'full',
      snapshot: outcome.snapshot,
      tabId: outcome.tabId,
      targetUrl: url,
      syncViewport: false,
    })
    return outcome.tabId
  }

  readonly splitTabWithUrl = async (
    rawValue: string,
    direction: SplitDirection = 'right',
    options: RendererSplitTabWithUrlOptions = {},
  ): Promise<number | null> => {
    if (isMainOwnedWindow()) {
      const model = getMainWindowClient().getSnapshot().model
      const tabId = options.anchorTabId ?? model.activeTabId
      // Explicit UI choices remain Radius data, not native creation options.
      // Main revalidates the workspace against native membership before create.
      const extras = { ...options.tabExtras,
        ...(isChatCreationUrl(rawValue) && tabId !== null ? {
          startChatRuntime: options.tabExtras?.startChatRuntime ?? this.readRuntime(tabId),
        } : {}) }
      const url = seedChatCreation(withWorkspaceTabPresentation(rawValue, extras), extras)
      const result = await executeMainWindowSplit('open-url', { tabId, direction, url,
        ...(Object.keys(extras).length ? { tabExtras: extras } : {}),
        expectedRevision: model.revision, expectedLayoutRevision: model.layoutRevision }) as { tabId?: number }
      if (typeof result?.tabId !== 'number' || !Number.isSafeInteger(result.tabId) || result.tabId <= 0) throw Error('Main split creation returned no tab identity')
      options.onTabCreated?.(result.tabId)
      return result.tabId
    }
    const binding = this.binding
    const owner = this.owner
    if (!binding || !owner) return null
    const before = readSplitCommandSnapshot(binding)
    if (!before) return null
    const explicitAnchorTabId = typeof options.anchorTabId === 'number'
      ? options.anchorTabId
      : null
    const requestedAnchorTabId =
      explicitAnchorTabId !== null &&
      findSlotContainingTab(before.layout, explicitAnchorTabId)
        ? explicitAnchorTabId
        : null
    if (explicitAnchorTabId !== null && requestedAnchorTabId === null) return null
    const anchorTabId = requestedAnchorTabId ?? focusedLeaf(before.layout)?.tabId ?? before.activeTabId
    const inheritedMetadata = options.tabExtras ? undefined : this.newTabMetadata(binding, before, anchorTabId)
    const scope = options.tabExtras ?? browserShellTabExtrasFromMetadata(inheritedMetadata)
    const metadata = isChatCreationUrl(splitTabUrl(rawValue)) && anchorTabId !== null
      ? browserShellMetadataWithTabExtras(undefined, {
          ...scope, startChatRuntime: scope?.startChatRuntime ?? this.readRuntime(anchorTabId),
        }, false)
      : options.tabExtras ? browserShellMetadataWithTabExtras(undefined, options.tabExtras, false) : inheritedMetadata
    const url = seedChatCreation(withWorkspaceTabPresentation(splitTabUrl(rawValue), browserShellTabExtrasFromMetadata(metadata)), browserShellTabExtrasFromMetadata(metadata))
    const anchor = anchorTabId === null
      ? null
      : binding.tabManager.list().find((handle) => handle.id === anchorTabId) ?? null
    // A captured pane that disappeared must not fall through to standalone tab creation.
    if (anchorTabId !== null && (!anchor || anchor.isDestroyed)) return null
    binding.workspaceModel.clearAutoLastTabReplacement()
    const outcome = anchor
      ? binding.workspaceModel.splitWithNewTab(anchor.id, url, {
          direction,
          activeTab: 'created',
          cause: { source: 'radius', label: 'runtime.split-tab-with-url' },
          expectedRevision: before.revision,
          ...(metadata ? { metadata } : {}),
        })
      : await binding.workspaceModel.createActiveTab(url, {
          cause: { source: 'radius', label: 'runtime.split-tab-with-url.no-anchor' },
          expectedRevision: before.revision,
          ...(metadata ? { metadata } : {}),
        })
    if (!outcome) return null
    const tabId = outcome.tabId
    const handle = binding.tabManager.list().find((candidate) => candidate.id === tabId) ?? null
    if (!handle) throw new Error('workspace split create did not attach its WebContents handle')
    const transferUrl = terminalTransferUrlWithOwner(url, tabId)
    if (transferUrl) {
      await Promise.resolve(handle.loadURL(resolveInternalPageAlias(transferUrl))).catch((error) => {
        console.error('[browser-shell] failed to apply terminal split owner url', error)
      })
    }
    options.onTabCreated?.(tabId)
    this.commit(owner, {
      kind: 'split-tab-with-url',
      presentation: 'full',
      snapshot: outcome.snapshot,
      tabId,
      targetUrl: transferUrl ?? url,
      syncViewport: false,
    })
    return tabId
  }

  readonly separateTabFromSplit = async (
    tabId: number,
    options: RendererSeparateTabOptions = {},
  ): Promise<void> => {
    if (isMainOwnedWindow()) {
      await executeMainWindowSplit('separate', { tabId, ...options })
      return
    }
    const binding = this.binding
    const owner = this.owner
    if (!binding || !owner) return
    if (!binding.tabManager.list().some((handle) => handle.id === tabId)) return
    const before = binding.workspaceModel.getLatest()
    if (!matchesExpectedRevisions(before, options)) return
    const sourceSlot = findSlotContainingTab(before.splits, tabId)
    const splitTabIds = sourceSlot ? visibleTabIds(sourceSlot.root) : []
    if (splitTabIds.length <= 1) return
    // A whole split dissolves once every pane but one has left it. Removing
    // from the end keeps each tab at its place in the tab order: a tab taken
    // from the middle is moved past the panes that stay split.
    const outcome = binding.workspaceModel.unsplitTab(tabId, {
      closeEmptyWindow: false,
      cause: {
        source: 'radius',
        label: options.wholeSplit ? 'runtime.unsplit-tabs' : 'runtime.separate-tab-from-split',
      },
      expectedRevision: options.expectedRevision ?? before.nativeRevision,
      ...(options.wholeSplit ? { unsplitTabIds: splitTabIds.slice(1).reverse() } : {}),
    })
    if (!outcome) return
    this.commit(owner, {
      kind: 'separate-tab-from-split',
      presentation: 'full',
      snapshot: outcome.snapshot,
      tabId,
      syncViewport: false,
    })
  }

  readonly moveSplitTab = async (
    tabId: number,
    direction: BrowserShellElectronWebContentsSplitTabMoveDirection,
    options: RendererSplitRevisionOptions = {},
  ): Promise<void> => {
    if (isMainOwnedWindow()) {
      await executeMainWindowSplit('move', { tabId, direction, ...options })
      return
    }
    const binding = this.binding
    const owner = this.owner
    if (!binding || !owner) return
    if (!binding.tabManager.list().some((handle) => handle.id === tabId)) return
    const before = binding.workspaceModel.getLatest()
    if (!matchesExpectedRevisions(before, options)) return
    const sourceSlot = findSlotContainingTab(before.splits, tabId)
    if (!sourceSlot || visibleTabIds(sourceSlot.root).length <= 1) return
    const outcome = binding.workspaceModel.moveSplitTab(tabId, direction, {
      cause: {
        source: 'radius',
        label: 'runtime.move-split-tab',
      },
      expectedRevision: options.expectedRevision ?? before.nativeRevision,
    })
    if (!outcome || outcome.snapshot.nativeLayoutRevision === before.nativeLayoutRevision) return
    this.commit(owner, {
      kind: 'move-split-tab',
      presentation: 'full',
      snapshot: outcome.snapshot,
      tabId,
      syncViewport: true,
    })
  }

  readonly closeSplitCell = async (cellId: string): Promise<boolean> => (
    await this.requestCloseSplitCell(cellId)
  ).closed

  readonly requestCloseSplitCell = async (cellId: string): Promise<ElectronWebContentsCloseResult> => {
    const binding = this.binding
    if (!binding) return { closed: false, reason: 'runtime-unbound' }
    const before = binding.workspaceModel.getLatest()
    const slot = findSlotContainingCell(before.splits, cellId)
    const tabId = slot ? findLeaf(slot.root, cellId)?.tabId ?? null : null
    if (tabId === null) return { closed: false, reason: 'split-cell-not-found' }

    // This projection supplies only the shown identity pair. Main/native
    // validates the live cell and fences it through any beforeunload prompt.
    if (isMainOwnedWindow()) return closeMainWindowCell(tabId, cellId)

    const nativeSnapshot = binding.readNativeSnapshot()
    const nativeSlot = findSlotContainingCell(nativeSnapshot.layout, cellId)
    const nativeTabId = nativeSlot
      ? findLeaf(nativeSlot.root, cellId)?.tabId ?? null
      : null
    if (nativeTabId !== tabId || !nativeSnapshot.ids.includes(tabId)) {
      return { closed: false, reason: 'split-cell-identity-changed' }
    }
    return await binding.closeTab(tabId, nativeSnapshot.layoutRevision)
  }

  readonly focusAdjacentSplitPane = async (direction: 'previous' | 'next'): Promise<void> => {
    const binding = this.binding
    if (!binding || !this.owner) return
    // Main registration is not the only entry point: pages can forward keys
    // (including delayed fallbacks), and menus/legacy handlers call us too.
    // Check live semantic fullscreen before preparing or activating a guest.
    if (rendererContentFullscreenStore.getSnapshot()) return
    // Resolve on every key press, not from a React render closure: repeated
    // commands can arrive before the previous activation has rendered.
    const snapshot = binding.workspaceModel.getLatest()
    if (snapshot.activeTabId === null) return
    const slot = findSlotContainingTab(snapshot.splits, snapshot.activeTabId)
    if (!slot || slot.id !== snapshot.splits.activeSlotId) return
    // Native tree order is left-to-right, then top-to-bottom for nested splits.
    // Never use tab-strip order or leave the current split at either edge.
    const target = adjacentSplitPane(flattenLeaves(slot.root), snapshot.activeTabId, direction === 'previous' ? -1 : 1)
    if (!target) return
    await this.focusSplitCell(target.id)
  }

  readonly focusSplitCell = async (cellId: string): Promise<void> => {
    const binding = this.binding
    const owner = this.owner
    if (!binding || !owner) return
    const focusStartedAtMs = nowMs()
    const handles = binding.tabManager.list()
    const before = binding.workspaceModel.getLatest()
    const targetSlot = findSlotContainingCell(before.splits, cellId)
    if (!targetSlot) {
      recordBenchmarkDuration('focusSplitCell.staleCell', focusStartedAtMs, {
        cellId,
        tabCount: handles.length,
      })
      return
    }
    const tabId = findLeaf(targetSlot.root, cellId)?.tabId ?? null
    if (tabId === null) {
      recordBenchmarkDuration('focusSplitCell.missingTargetTab', focusStartedAtMs, {
        cellId,
        tabCount: handles.length,
      })
      return
    }
    const targetHandle = handles.find((handle) => handle.id === tabId) ?? null
    const preparation = binding.prepareFocus({ cellId, tabId, targetHandle })
    recordBenchmarkEvent('focusSplitCell.focusGuest', {
      cellId,
      focusMode: preparation.focusMode,
      focusedGuest: preparation.focusedGuest,
      hasContentView: preparation.hasContentView,
      postedComposerFocus: preparation.postedComposerFocus,
      tabCount: handles.length,
      tabId,
    })
    if (before.splits.focusedCellId === cellId && before.activeTabId === tabId) {
      recordBenchmarkDuration('focusSplitCell.alreadyFocused', focusStartedAtMs, {
        activeTabId: before.activeTabId,
        cellId,
        focusedGuest: preparation.focusedGuest,
        postedComposerFocus: preparation.postedComposerFocus,
        tabCount: handles.length,
      })
      return
    }
    if (!targetHandle) {
      recordBenchmarkDuration('focusSplitCell.missingTargetHandle', focusStartedAtMs, {
        cellId,
        tabCount: handles.length,
        tabId,
      })
      return
    }
    const activationStartedAtMs = nowMs()
    const outcome = binding.workspaceModel.activateTab(tabId, {
      focusedCellId: cellId,
      cause: { source: 'radius', label: 'runtime.focus-split-cell' },
      expectedRevision: before.nativeRevision,
    })
    const activation = outcome?.nativeResult
    recordBenchmarkDuration('focusSplitCell.nativeActivation', activationStartedAtMs, {
      activeTabId: activation?.activeTabId ?? null,
      acceptedRevision: activation?.acceptedRevision ?? null,
      cellId,
      success: activation?.success === true,
      tabId,
    })
    if (!activation?.success || activation.activeTabId !== tabId || !outcome) {
      recordBenchmarkDuration('focusSplitCell.nativeActivationRejected', focusStartedAtMs, {
        acknowledgedTabId: activation?.activeTabId ?? null,
        cellId,
        success: activation?.success === true,
        tabId,
      })
      return
    }
    if (this.owner !== owner || !this.binding) return
    this.binding.onFocusCommitted({
      cellId,
      outcome,
      preparation,
      tabId,
      targetHandle,
    })
    recordBenchmarkDuration('focusSplitCell.total', focusStartedAtMs, {
      cellId,
      tabCount: handles.length,
      tabId,
    })
  }

  readonly setSplitSizes = (
    splitId: string,
    sizes: readonly number[],
  ): WorkspaceSplitOutcome | null => {
    const binding = this.binding
    const owner = this.owner
    if (!binding || !owner) return null
    const before = binding.workspaceModel.getLatest()
    const anchorTabId = focusedLeaf(before.splits)?.tabId ?? null
    const outcome = binding.workspaceModel.setSplitSizes(splitId, sizes, {
      anchorTabId,
      expectedRevision: before.nativeRevision,
    })
    if (!outcome) return null
    this.commit(owner, {
      kind: 'resize-split',
      presentation: 'layout-only',
      snapshot: outcome.snapshot,
      tabId: null,
      syncViewport: false,
    })
    return outcome
  }

  private commit(owner: object, commit: RendererTabSplitCommit): void {
    if (this.owner !== owner) return
    this.binding?.onCommitted(commit)
  }
}
