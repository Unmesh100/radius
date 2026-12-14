import * as React from 'react'
import { enqueueWindowProjection } from '@renderer/browser-runtime/window-projection-queue'
import { closeMainWindowGroupPeers, closeMainWindowTab, closeMainWindowTabs, editMainWindowGroup, getMainWindowClient, getWindowSession, isMainOwnedWindow, joinMainWindowGroup, loadMainWindowAddress, moveMainWindowGroup, navigateMainWindowTab, openMainWindowGroupTab, openMainWindowTab, pinMainWindowTab, selectMainWindowTab, ungroupMainWindowTab } from '@renderer/browser-runtime/window-session'
import { createMainWindowTab } from '@renderer/browser-runtime/tab-creation-adapter'
import { startAutomaticGroupTitles } from '../groups/automatic-group-title'
import { createMainWindowGroup } from '@renderer/browser-runtime/window-session'
import { siteContentSettingPattern } from '@shared/site-menu/content-setting-pattern'
import { getBrowserFocusIntent, isCurrentBrowserFocusIntent, publishBrowserFocusIntent, requestBrowserFocus, subscribeBrowserFocusIntent } from '@renderer/features/navigation/lib/browser-focus-intent'
import type { BrowserFocusIntent } from '@shared/tabs/browser-focus-intent'
import { activeTabCloseTarget } from '../lib/active-tab-close-target'
import { getRendererNativeBrowserShellId } from '@renderer/features/native-shell/native-browser-shell-session'
import { rendererOmniboxSessionLifecycleService } from '@renderer/features/navigation/services/renderer-omnibox-session-lifecycle'
import { rendererOmniboxActivationService } from '@renderer/features/navigation/services/renderer-omnibox-activation-service'
import {
  activeGuestFocusCellId,
  subscribeNativeViewportFocusReadiness,
  splitInputFocusRequest,
} from '../lib/terminal-activation-focus'
import { flushSync, unstable_batchedUpdates } from 'react-dom'
import {
  closeDevToolsForWebContents,
  openDevToolsForPreference,
} from '@renderer/features/contentview/lib/devtools-mode'
import { isValidAddressBarUrl, normalizeAddressBarInput } from '@renderer/features/navigation/lib/url'
import {

  isNewtabUrl,
  metadataWithRadiusCoreSurfaceInstanceForInternalPageUrl,
  resolveInternalPageAlias,
  toUserFacingInternalPageUrl,
} from '@shared/internal-pages/urls'
import {
  withNewtabPresentationSeed,
  type NewtabPresentationSeed,
} from '@shared/internal-pages/newtab-presentation-seed'
import {
  parseRadiusCoreSurfaceUrl,
} from '@shared/radius-core-surfaces'
import { isChatPageUrl, withInitialChatComposerFocus } from '@shared/chat/chat-url'
import { agentPermissionSettingFromPermissionMode } from '@shared/chat/agent-permission-settings'
import type { BrowserShellPermissionMode } from '@shared/chat/contracts'
import type { PiCodexIntelligenceLevel } from '@shared/pi/codex-runtime-settings'
import type { WorkspaceTabDescriptor } from '@renderer/features/tabs/lib/workspace-tab-descriptor'
import { closeWorktreeTabs } from '../lib/close-worktree-tabs'
import { worktreeOwnsGroupMetadata, worktreeOwnsProject } from '@shared/worktrees/tab-ownership'
import { logProjectGroupOrderDebug, summarizeProjectGroupOrder } from '../lib/project-group-order-debug-log'

export type SplitCellFocusOptions = { origin?: 'host-intent' | 'native-guest-focus' }
import {
  captureActiveTabThumbnail,
} from '@renderer/features/tabs/lib/tab-thumbnails'
import {
  browserShellMetadataWithTabExtras,
  type BrowserShellTabExtras,
} from '@renderer/features/tabs/state/tab-extras-store'
import {
  fanOutInternalPageMessage,
  type NewtabHostWebContents,
} from '@renderer/features/tabs/internal-pages/newtab-host-bridge'
import {
  ensureTabPreviewSource,
  getCachedTabPreviewSource,
  hasRealTabPreviewSource,
} from '@renderer/features/tabs/lib/web-contents-preview'
import { useTabManagerSnapshot } from './use-tab-manager-snapshot'
import { useDevToolsModePreference } from './use-devtools-mode-preference'
import {
  getOrCreateNativeBrowserShellTabsSource,
  type NativeBrowserShellTabsSourceSnapshot,
} from '@renderer/features/native-shell/native-browser-shell-tabs-source'
import {
  rendererTabProductService,
} from '@renderer/features/tabs/runtime/renderer-tab-product-service'
import {
  rendererTabContentRuntimeService,
  setNativeTabMuted,
  setNativeTabTitleOverride,
  stopNativeTabMediaCapture,
} from '@renderer/features/tabs/runtime/renderer-tab-content-runtime-service'
import {
  rendererChatInternalPageRuntimeService,
} from '@renderer/features/tabs/runtime/renderer-chat-internal-page-runtime'
import {
  rendererNewtabSnapshotService,
} from '@renderer/features/tabs/runtime/renderer-newtab-snapshot-runtime'
import {
  rendererTabCloseService,
  type RendererTabCloseCommitContext,
} from '@renderer/features/tabs/runtime/renderer-tab-close-service'
import { navigationHistorySnapshotForWebContents } from '@renderer/features/tabs/runtime/tab-navigation-history'
import {
  missingNativeVisibleTabHandleIds,
  reconcileNativeActivationHandles,
} from '@renderer/features/tabs/runtime/renderer-native-tab-handle-reconciliation'
import {
  warmRestoredTabFavicons,
} from '@renderer/features/tabs/runtime/tab-session-restore-helpers'
import {
  getRendererTabManager,
  type TabManager,
  radiusContentWebPreferences,
  type WebContentsHandle,
  type WebContentsObservedState,
} from '@renderer/features/tabs/lib/tab-manager'
import { WarmNewtabSurfaceKeeper } from '@renderer/features/tabs/runtime/warm-newtab-surface'
import {
  projectClosedTabs,
  projectCreatedTabs,
} from '@renderer/features/tabs/runtime/native-tab-mutation-delta'
import { presentAcceptedSidebarTabClose } from '@renderer/features/tabs/lib/sidebar-close-presentation'
import { installRadiusCoreSurfaceHostApiBridge } from '@renderer/features/radius-core-surfaces/host-api-bridge'
import { newtabPresentationSeedWithRuntimePatch } from '@renderer/features/tabs/runtime/newtab-presentation-seed'
import { chatPresentationSeedForUrl } from '@renderer/features/tabs/runtime/chat-creation-seed'
import { settingsPreferencesStore } from '@renderer/features/settings/state/settings-preferences-store'
import {
  rendererContentViewRegistryService,
} from '@renderer/features/tabs/state/active-contentview-registry'
import {
  EMPTY_TAB_SLOTS,
  closeTabsPreservingActiveSlotIdentity,
  expandTabIdsToContainingSplitSlots,
  focusedLeaf as getFocusedLeaf,
  findLeaf,
  findSlotContainingTab,
  findSlotContainingCell,
  orderTabSlotsByTabIds,
  removeTabFromSlots,
  setActiveTab as setActiveTabSlot,
  tabSlotViews,
  tabSlotsFromTabIds,
  tabSlotsStateEqual,
  visibleTabIds,
  type TabSlotsState,
} from '@renderer/features/tabs/lib/tab-slots'
import {
  getRendererTabWorkspaceModel,
  type WorkspaceAdjacentActivationOutcome,
  type WorkspaceSnapshot,
  type WorkspaceTabSlotActivationOutcome,
} from '@renderer/features/tabs/workspace/tab-workspace-model'

import {
  isWorkspaceModelParityEnabled,
  workspaceModelParityMismatches,
} from '@renderer/features/tabs/workspace/workspace-model-parity'
import { syncSplitViewportRectsForLayout } from '@renderer/features/tabs/lib/split-viewport-sync'
import {
  activeTabIdFromNativeSnapshot,
  projectNativeLayoutWithStableSingleTabIdentity,
} from '@renderer/features/tabs/runtime/renderer-native-tab-snapshot-policy'
import {
  addTabToGroup as addTabToGroupModel,
  buildTabGroupsFromNativeSnapshots,
  chatRestoreMetadataFromNativeMetadata,
  isProjectFolderTabGroup,
  mergeNativeAndProductTabGroups,
  nativeMetadataForGroup,
  nativeTabGroupTitleProperties,
  nativeIdFromTabGroupId,
  parseTabGroupsSnapshot,
  pruneTabGroups,

  resolveEmptyProjectFolderGroupGlobalInsertionIndex,
  type PersistedTabChatRestoreMetadata,
  type PersistedTabEntry,
  type PersistedTabGroupsSnapshot,
  orderPinnedTabGroupsBySection,
  radiusGroupIdFromNativeGroupMetadata,
  orderTabIdsWithPinnedGroups,
  type ReorderTabGroupOptions,
  type TabGroup,
} from '@renderer/features/tabs/groups/tab-groups'
import { DEFAULT_CHAT_CHROME_TITLE } from '@renderer/features/tabs/lib/browser-tab-title'
import {
  tabFromNativeSnapshotState,
  tabFromWebContents,
  type BrowserWebContentsHandle,
} from '@renderer/features/tabs/runtime/renderer-browser-tab-projector'
import {
  beginBenchmarkInteractionTrace,
  benchmarkTime,
  endBenchmarkInteractionTrace,
  recordBenchmarkDuration,
  recordBenchmarkEvent,
} from '@renderer/features/tabs/lib/benchmark-diagnostics'
import {
  focusContentViewGuest,
  focusContentViewGuestForTab,
  resolveActiveGuestFocusMode,
  shouldFocusActiveGuest,
  shouldFocusCloseSuccessor,
  type ActiveGuestFocusMode,
  type ActiveGuestFocusReason,
} from '@renderer/features/tabs/lib/active-guest-focus'
import {
  focusNativeContentView,
  focusTerminalContentView,
} from '@renderer/features/tabs/lib/terminal-contentview-focus'
import type { BrowserPopupOpenEvent } from '@renderer/features/tabs/popups/popup-events'
import { rendererTabDisplayMetadataStore } from '@renderer/features/tabs/state/renderer-tab-display-metadata-store'
import type {
  BrowserTab,
  BrowserTabSelectionOptions,
} from '@renderer/features/tabs/runtime/browser-tab-model'
import {
  browserStatesEqual,
  browserStateWithProjectedActiveTab,
  browserStateWithProjectedTabs,
  createInitialBrowserState,
  navigationHistoryEqual,
  projectRenderedBrowserPresentation,
} from '@renderer/features/tabs/runtime/renderer-browser-presentation-store'
export type {
  BrowserState,
  BrowserTab,
  BrowserTabMediaCaptureState,
  BrowserTabSelectionOptions,
  MoveTabToSidebarSlotOptions,
  MoveTabToSidebarSlotResult,
} from '@renderer/features/tabs/runtime/browser-tab-model'
import {
  captureSidebarVisualDebugState,
  logSidebarDragDebug,
  logSidebarDragDebugAlways,
} from '@renderer/features/tabs/lib/sidebar-drag-debug-log'
import {
  isTabFlickerDebugEnabled,
  logTabFlickerDebug,
} from '@renderer/features/tabs/lib/tab-flicker-debug-log'
import type { BrowserShellRecentlyClosedEntryType } from '@shared/tabs/recently-closed'

const EMPTY_EXTERNAL_STORE_SUBSCRIBE = (_listener: () => void) => () => {}
const TAB_PREVIEW_WARM_START_DELAY_MS = 600
const TAB_PREVIEW_WARM_BETWEEN_TABS_MS = 80
const TAB_PREVIEW_WARM_MAX_TABS = 16
const BACKGROUND_MANAGER_SNAPSHOT_SYNC_MS = 250
const NATIVE_RENDERED_STATE_COALESCE_MS = 24
const COMPACT_NATIVE_MUTATION_PROJECTION_QUIET_MS = 4
const COMPACT_NATIVE_MUTATION_PROJECTION_MAX_WAIT_MS = 32

const IMPORTED_TABS_RESTORE_PROBE_MS = 10000
const IMPORTED_TABS_RESTORE_LOG_PREFIX = '[browser-shell:imported-tabs]'

function isRadiusNativeNewTabShortcutCause(
  cause: BrowserShellElectronWebContentsCurrentWindowOperationCause | null | undefined,
): boolean {
  return (
    cause?.source === 'radius' &&
    (cause.label === 'main.shortcut.tabs.new' ||
      cause.label === 'main.shortcut.tabs.new-burst')
  )
}

function isRadiusNativeNewTabCreateCause(
  cause: BrowserShellElectronWebContentsCurrentWindowOperationCause | null | undefined,
): boolean {
  return isRadiusNativeNewTabShortcutCause(cause) ||
    cause?.label === 'runtime.adopt-warm-newtab' ||
    cause?.label === 'tab-manager.adopt-warm-newtab'
}

function isNativeTabMaterializedCause(
  cause: BrowserShellElectronWebContentsCurrentWindowOperationCause | null | undefined,
): boolean {
  return cause?.source === 'native' && cause.label === 'tab.materialized'
}

function benchmarkEventNameSegment(value: string | null | undefined): string {
  const normalized = value && value.length > 0 ? value : 'none'
  return normalized.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 80)
}

function areTabGroupsEqual(left: readonly TabGroup[], right: readonly TabGroup[]): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms)
  })
}

function summarizeRuntimeTabIds(ids: readonly number[], limit = 10) {
  return {
    count: ids.length,
    first: ids.slice(0, limit),
    last: ids.length > limit ? ids.slice(-limit) : [],
  }
}


function summarizeRuntimeTabGroupsDetailed(groups: readonly TabGroup[]) {
  return groups.map((group, index) => ({
    collapsed: group.collapsed,
    id: group.id,
    index,
    kind: group.kind ?? null,
    managed: group.managed ?? false,
    name: group.name,
    savedGroupId: group.savedGroupId ?? null,
    nativeGroupId: group.nativeGroupId ?? null,
    nativeOrderIndex: group.nativeOrderIndex ?? null,
    emptyGroupOrderIndex: group.emptyGroupOrderIndex ?? null,
    pinned: group.pinned ?? false,
    projectId: group.projectId ?? null,
    workspaceKind: group.workspaceKind ?? null,
    tabIds: group.tabIds,
  }))
}

function summarizeRuntimeTabGroups(groups: readonly TabGroup[], limit = 8) {
  return groups.slice(0, limit).map((group) => ({
    collapsed: group.collapsed,
    id: group.id,
    nativeGroupId: group.nativeGroupId ?? null,
    pinned: Boolean(group.pinned),
    tabIds: summarizeRuntimeTabIds(group.tabIds, 6),
  }))
}

function getNativeTabGroups(anchor?: WebContentsHandle | null) {
  if (typeof window === 'undefined' || !window.webContents) {
    return []
  }
  try {
    return getWebContentsNamespace().getTabGroups(anchor ?? undefined)
  } catch (error) {
    console.warn('[browser-shell] failed to read native tab groups', error)
    return []
  }
}

function summarizeNativeTabGroupsForDebug(anchor?: WebContentsHandle | null) {
  return getNativeTabGroups(anchor).map((group, index) => ({
    color: group.color ?? null,
    collapsed: group.collapsed ?? false,
    groupId: Number(group.groupId ?? group.id),
    index: group.index ?? index,
    title: group.title ?? null,
  }))
}

function summarizeTabHandlesForGroupDebug(manager: TabManager, focusTabIds: readonly number[] = []) {
  const focusTabIdSet = new Set(focusTabIds)
  return manager.list().map((handle, index) => {
    const observed = manager.observedState(handle)
    return {
      groupId: observed?.groupId ?? null,
      highlighted: observed?.highlighted ?? false,
      id: handle.id,
      index,
      inFocusSet: focusTabIdSet.has(handle.id),
      pinned: observed?.pinned ?? false,
      url: observed?.url ?? '',
    }
  })
}

function summarizeTabPlacementForGroupDebug(
  placement: BrowserShellElectronWebContentsPlacement | undefined,
): Record<string, unknown> | null {
  if (!placement) return null
  if (typeof placement === 'number' || typeof placement === 'string') return { value: placement }
  if ('after' in placement) return { afterId: webContentsRefIdForDebug(placement.after) }
  if ('before' in placement) return { beforeId: webContentsRefIdForDebug(placement.before) }
  if ('index' in placement) return { index: placement.index ?? null }
  return { kind: 'unknown' }
}

function webContentsRefIdForDebug(
  ref: BrowserShellElectronWebContentsRef | null | undefined,
): number | null {
  return typeof ref === 'number' ? ref : ref?.id ?? null
}

/**
 * Per-tab holder events (did-navigate, page-title-updated,
 * browser-tab-state-changed, omnibox session results) only flow over the
 * per-tab WebContentsClient pipe the renderer established at
 * create/adopt time. Tabs created by the main process (Cmd+T burst path,
 * session restore) or restored from native state can have no pipe in this
 * renderer, leaving that tab's title/url events and omnibox
 * suggestions dead. `ensureEventClientBinding` is the fork's
 * adopt-after-create rebind; it is idempotent and hydrates the handle from
 * authoritative native state on rebind. This is a required fork contract.
 */
function ensureTabEventClientBinding(
  handle: WebContentsHandle | null | undefined,
): void {
  if (!handle || handle.isDestroyed) return
  try {
    handle.ensureEventClientBinding()
  } catch {
    // Fork binding mid-teardown; the fork-side deferred rebinder retries.
  }
}

function getCurrentWindowWebContentsHandles(
  knownHandles: readonly WebContentsHandle[] = [],
): WebContentsHandle[] | null {
  if (typeof window === 'undefined' || !window.webContents) {
    return null
  }
  try {
    const handles = getWebContentsNamespace().getAll({ adopt: true })
    if (knownHandles.length === 0) return handles

    const knownById = new Map(knownHandles.map((handle) => [handle.id, handle]))
    return handles.map((handle) => {
      const known = knownById.get(handle.id)
      return known && !known.isDestroyed ? known : handle
    })
  } catch (error) {
    console.warn('[browser-shell] failed to enumerate current-window WebContents handles', error)
    return null
  }
}

function getCurrentWindowWebContentsHandlesById(
  webContentsIds: readonly number[],
  knownHandles: readonly WebContentsHandle[],
  initialStatesById: ReadonlyMap<number, WebContentsObservedState> = new Map(),
  options: { rebindEventClient?: boolean } = {},
): WebContentsHandle[] | null {
  if (typeof window === 'undefined' || !window.webContents) {
    return null
  }
  const knownById = new Map(knownHandles.map((handle) => [handle.id, handle]))
  const namespace = getWebContentsNamespace()
  const resolved = namespace.fromIds(webContentsIds, {
    adopt: true,
    assumeInCurrentWindow: true,
    hydrate: false,
    // A native membership/state projection must not implicitly turn every
    // wrapper into a live per-tab capability channel. Active/visible callers
    // explicitly opt into rebinding (or bind at the interaction edge).
    rebindEventClient: options.rebindEventClient ?? false,
    initialHydration: 'none',
    initialObservedStates: initialStatesById,
  })
  return resolved.map((handle) => {
    const known = knownById.get(handle.id)
    return known && !known.isDestroyed ? known : handle
  })
}


function resolveNativeTabGroupId(group: TabGroup | string | null | undefined): number | null {
  if (!group) return null
  if (typeof group !== 'string' && typeof group.nativeGroupId === 'number') {
    return group.nativeGroupId
  }
  if (typeof group !== 'string' && isProjectFolderTabGroup(group)) {
    return null
  }
  return nativeIdFromTabGroupId(typeof group === 'string' ? group : group.id)
}

function resolveLiveNativeTabGroupId(
  group: TabGroup | string | null | undefined,
  anchor?: WebContentsHandle | null,
): number | null {
  const nativeGroupId = resolveNativeTabGroupId(group)
  const nativeGroups = getNativeTabGroups(anchor)
  if (
    nativeGroupId !== null &&
    nativeGroupId > 0 &&
    nativeGroups.some((nativeGroup) => Number(nativeGroup.groupId ?? nativeGroup.id) === nativeGroupId)
  ) {
    return nativeGroupId
  }
  const workspaceGroupId = typeof group === 'string' ? group : group?.id
  if (!workspaceGroupId) return null
  const matchingGroup = nativeGroups.find((nativeGroup) =>
    radiusGroupIdFromNativeGroupMetadata(nativeGroup.metadata) === workspaceGroupId)
  const resolved = Number(matchingGroup?.groupId ?? matchingGroup?.id)
  return Number.isInteger(resolved) && resolved > 0 ? resolved : null
}

function nativeTabGroupColorFor(group: TabGroup): string | undefined {
  return group.color && group.color !== 'grey' ? group.color : undefined
}

function nativePinnedGroupMetadataUpdateOperations(
  groups: readonly TabGroup[],
  excludedGroupIds: ReadonlySet<string> = new Set(),
): BrowserShellElectronWebContentsTabTransactionOperation[] {
  const canonicalGroups = orderPinnedTabGroupsBySection(groups)
  const liveNativeGroupIds = new Set(getNativeTabGroups().map((group) =>
    Number(group.groupId ?? group.id)
  ))
  return canonicalGroups.flatMap((group) => {
    if (
      group.pinned !== true ||
      group.tabIds.length === 0 ||
      excludedGroupIds.has(group.id)
    ) {
      return []
    }
    const nativeGroupId = resolveNativeTabGroupId(group)
    if (nativeGroupId === null || !liveNativeGroupIds.has(nativeGroupId)) return []
    return [{
      type: 'updateTabGroup' as const,
      groupId: nativeGroupId,
      properties: {
        metadata: nativeMetadataForGroup(group, canonicalGroups),
      },
    }]
  })
}

function nativeTabGroupModelWithoutEmptyOrder(group: TabGroup, tabIds: readonly number[]): TabGroup {
  const nextGroup = {
    ...group,
    tabIds: [...tabIds],
  }
  if (nextGroup.tabIds.length > 0) delete nextGroup.emptyGroupOrderIndex
  return nextGroup
}

function nativeGroupPlacementIndex(
  group: TabGroup,
  tabIds: readonly number[],
  groups: readonly TabGroup[],
): number | undefined {
  if (tabIds.length === 0) return undefined
  const snapshot = getWebContentsNamespace().getCurrentWindowSnapshot()
  const projectedGroup = nativeTabGroupModelWithoutEmptyOrder(group, tabIds)
  const projectedGroups = orderPinnedTabGroupsBySection(
    groups.some((candidate) => candidate.id === group.id)
      ? groups.map((candidate) => candidate.id === group.id ? projectedGroup : candidate)
      : [...groups, projectedGroup],
  )
  const pinnedTabIds = snapshot.states
    .filter((state) => state.pinned === true)
    .map((state) => state.id)
  const desiredOrder = orderTabIdsWithPinnedGroups(
    snapshot.ids,
    pinnedTabIds,
    projectedGroups,
  )
  const tabIdSet = new Set(tabIds)
  const desiredIndex = desiredOrder.findIndex((tabId) => tabIdSet.has(tabId))
  return desiredIndex >= 0 ? desiredIndex : undefined
}

function applyNativeTabTransaction(
  transaction: BrowserShellElectronWebContentsTabTransaction,
): BrowserShellElectronWebContentsTabTransactionResult {
  const result = getWebContentsNamespace().applyTabTransaction({
    source: 'radius',
    ...transaction,
  })
  nativeTransactionWorkspaceFold?.(result)
  return result
}

// Bound by the runtime hook so module-level transaction helpers fold their
// accepted replies into the workspace model (one instance per window shell).
let nativeTransactionWorkspaceFold:
  | ((result: BrowserShellElectronWebContentsTabTransactionResult) => void)
  | null = null

async function applyNativeTabTransactionAsync(
  transaction: BrowserShellElectronWebContentsTabTransaction,
): Promise<BrowserShellElectronWebContentsTabTransactionResult> {
  const operationId = transaction.operationId ?? null
  logSidebarDragDebugAlways('native-transaction:dispatch', {
    expectedRevision: transaction.expectedRevision ?? null,
    label: transaction.label,
    operationId,
    operationTypes: transaction.operations.map((operation) => operation.type),
  })
  try {
    const result = await getWebContentsNamespace().applyTabTransactionAsync({
      source: 'radius',
      ...transaction,
    })
    logSidebarDragDebugAlways('native-transaction:reply', () => ({
      acceptedLayoutRevision: result.acceptedLayoutRevision,
      acceptedRevision: result.acceptedRevision,
      ids: result.snapshot.ids,
      label: transaction.label,
      operationId,
      visualRows: captureSidebarVisualDebugState(),
    }))
    return result
  } catch (error) {
    logSidebarDragDebugAlways('native-transaction:rejected', {
      error: error instanceof Error ? error.message : String(error),
      label: transaction.label,
      operationId,
    })
    throw error
  }
}

function pinnedTabIdsFromNativeSnapshot(
  snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot,
): number[] {
  return snapshot.states
    .filter((state) => state.pinned === true)
    .map((state) => state.id)
}

function pinnedTabIdsFromWorkspaceSnapshot(snapshot: WorkspaceSnapshot): number[] {
  return snapshot.orderedTabIds.filter((tabId) => {
    const state = snapshot.statesById.get(tabId) as { pinned?: boolean } | undefined
    return state?.pinned === true
  })
}

function workspaceSnapshotHasPinnedTab(snapshot: WorkspaceSnapshot, tabId: number): boolean {
  const state = snapshot.statesById.get(tabId) as { pinned?: boolean } | undefined
  return state?.pinned === true
}

function createNativeTabGroupForExistingGroup(
  group: TabGroup,
  tabIds: readonly number[] = group.tabIds,
): number | null {
  return createNativeTabGroupTransactionForExistingGroup(group, tabIds)?.nativeGroupId ?? null
}

function createNativeTabGroupTransactionForExistingGroup(
  group: TabGroup,
  tabIds: readonly number[] = group.tabIds,
  groups: readonly TabGroup[] = [group],
): {
  nativeGroupId: number
  result: BrowserShellElectronWebContentsTabTransactionResult
} | null {
  if (tabIds.length === 0) return null
  const color = nativeTabGroupColorFor(group)
  const groupPlacementIndex = nativeGroupPlacementIndex(group, tabIds, groups)
  try {
    const result = applyNativeTabTransaction({
      label: 'runtime.create-native-tab-group-for-existing-group',
      operations: [{
        type: 'groupTabs',
        tabs: tabIds,
        options: {
          collapsed: group.collapsed,
          ...nativeTabGroupTitleProperties(
            nativeTabGroupModelWithoutEmptyOrder(group, tabIds),
            groups,
          ),
          ...(color ? { color } : {}),
          ...(groupPlacementIndex !== undefined
            ? { groupPlacement: { index: groupPlacementIndex } }
            : {}),
        },
        ref: 'group',
      }, ...nativePinnedGroupMetadataUpdateOperations(groups, new Set([group.id]))],
    })
    const nativeGroupId = result.groupIds.group ?? -1
    return nativeGroupId > 0 ? { nativeGroupId, result } : null
  } catch (error) {
    console.warn('[browser-shell] failed to create native tab group', error)
    return null
  }
}



/**
 * One-time post-restore normalization for the split-block invariant: sessions
 * persisted before splits coalesced their members can restore splits whose
 * members are scattered through the strip. Reorder the strip once to the
 * slot-major flattening of the restored layout (the same order the fork
 * applies on moveSplitTab/splitTabs) so traversal, successor picks, and
 * re-persistence all see contiguous split blocks. Guarded to run once per
 * window via `didNormalizeRef`.
 */
function summarizeTabSlotsForFlickerDebug(state: TabSlotsState) {
  return {
    activeSlotId: state.activeSlotId,
    focusedCellId: state.focusedCellId,
    slots: state.slots.map((slot, index) => ({
      id: slot.id,
      index,
      tabIds: visibleTabIds(slot.root),
    })),
  }
}

interface CloseActiveTabTarget {
  handle: WebContentsHandle
  index: number
  source: 'native-active-tab'
  activeContentViewTabId: number | null
  activeTabId: number | null
  focusedCellId: string | null
  focusedTabId: number | null
  nativeHighlightedTabId: number | null
}

function webContentsIdFromActiveContentView(element: ContentViewElement | null): number | null {
  const id = element?.getBoundWebContentsId?.() ?? element?.webContents?.id
  return typeof id === 'number' && Number.isInteger(id) && id > 0 ? id : null
}

type TerminalFocusTarget = Parameters<typeof focusTerminalContentView>[0]

function asTerminalFocusTarget(
  target: BrowserWebContentsHandle | ContentViewElement | null | undefined,
): TerminalFocusTarget {
  return target as TerminalFocusTarget
}


type RefreshTabPresentationOptions = {
  syncNativeHighlight?: boolean
  reason?: string
  nativeSnapshot?: BrowserShellElectronWebContentsCurrentWindowSnapshot
}

export type RestoredTabSnapshotEntry = {
  tabId: number
  chat?: PersistedTabChatRestoreMetadata
}


export type BrowserTabNavigationMode = 'push' | 'replace'

export type BrowserTabActionOptions = {
  focus?: ActiveGuestFocusMode
  tabId?: number | null
  navigationMode?: BrowserTabNavigationMode
}


const SITE_DETAILS_SETTINGS_URL = 'radius://settings/content/siteDetails?site='
/** The warm newtab keeper's handle view: a tab handle + internal-page lane. */
type WarmNewtabRuntimeHandle = WebContentsHandle & {
  internalPages?: {
    onMessage?: (channel: string, listener: (payload: unknown) => void) => (() => void) | undefined
    postMessage?: (channel: string, payload?: unknown) => void
  }
}

type ActiveTabOpenOutcome = 'adopted' | 'created'

type ActiveGuestFocusRequest = {
  nativeViewportReady?: boolean
  intent: BrowserFocusIntent
  focusMode: ActiveGuestFocusMode
  reason: ActiveGuestFocusReason
  requestId: number
  targetCellId?: string | null
  targetTabId?: number | null
  targetUrl?: string | null
}


function isImportedRestoreSnapshot(
  snapshot: PersistedTabGroupsSnapshot | null | undefined,
): snapshot is PersistedTabGroupsSnapshot {
  return Boolean(snapshot?.tabs.some((tab) => tab.id.startsWith('imported-tab-')))
}

function importedRestoreTabDebugState(
  tab: PersistedTabEntry,
  handle: WebContentsHandle,
  options: {
    active: boolean
    index: number
    observedState?: WebContentsObservedState
    source: string
    state?: WebContentsObservedState
  },
): Record<string, unknown> {
  const typed = handle as BrowserWebContentsHandle
  const loading = options.state?.loading ??
    options.observedState?.loading ??
    typed.loading ??
    false
  const frozen = options.state?.frozen ??
    options.observedState?.frozen ??
    typed.frozen ??
    false
  const discarded = options.state?.discarded ??
    options.observedState?.discarded ??
    typed.discarded ??
    false
  const autoDiscardable = options.state?.autoDiscardable ??
    options.observedState?.autoDiscardable ??
    typed.autoDiscardable ??
    true
  const loadProgress = options.state?.loadProgress ??
    options.observedState?.loadProgress ??
    typed.loadProgress ??
    null
  const url = options.state?.url ??
    options.observedState?.url ??
    typed.url ??
    tab.url
  return {
    source: options.source,
    index: options.index,
    persistedTabId: tab.id,
    webContentsId: handle.id,
    active: options.active,
    expectedCold: !options.active,
    pinned: tab.pinned === true,
    title: options.state?.title ?? options.observedState?.title ?? typed.title ?? tab.title ?? '',
    url,
    nativeUrl: typed.url ?? '',
    loading: Boolean(loading),
    loadProgress,
    frozen: Boolean(frozen),
    discarded: Boolean(discarded),
    autoDiscardable: Boolean(autoDiscardable),
    backgroundStartedLoading: !options.active && Boolean(loading),
    backgroundBecameWarm: !options.active && (frozen === false || discarded === false),
  }
}

function importedRestoreTabDebugSignature(detail: Record<string, unknown>): string {
  return [
    detail.url,
    detail.nativeUrl,
    detail.loading,
    detail.loadProgress,
    detail.frozen,
    detail.discarded,
    detail.autoDiscardable,
  ].join('|')
}

function logImportedTabsRestoreProbe(event: string, detail: Record<string, unknown>): void {
  try {
    console.info(`${IMPORTED_TABS_RESTORE_LOG_PREFIX} ${event} ${JSON.stringify(detail)}`)
  } catch (error) {
    console.info(`${IMPORTED_TABS_RESTORE_LOG_PREFIX} ${event}`, {
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

function startImportedTabsRestoreProbe(
  snapshot: PersistedTabGroupsSnapshot | null | undefined,
  handles: readonly WebContentsHandle[],
  activeTabId: number | null,
  source: string,
  observedStateForHandle: (handle: WebContentsHandle) => WebContentsObservedState | undefined,
): void {
  if (!import.meta.env.DEV || !isImportedRestoreSnapshot(snapshot)) return
  const entries = snapshot.tabs
    .map((tab, index) => ({ tab, index, handle: handles[index] }))
    .filter((entry): entry is { tab: PersistedTabEntry; index: number; handle: WebContentsHandle } =>
      entry.tab.id.startsWith('imported-tab-') && Boolean(entry.handle))
  if (entries.length === 0) return

  logImportedTabsRestoreProbe('restore-start', {
    source,
    activeTabId,
    activePersistedTabId: snapshot.activeTabId,
    observedMs: IMPORTED_TABS_RESTORE_PROBE_MS,
    tabCount: entries.length,
    tabs: entries.map(({ tab, index, handle }) =>
      importedRestoreTabDebugState(tab, handle, {
        active: handle.id === activeTabId,
        index,
        observedState: observedStateForHandle(handle),
        source,
      })),
  })

  const cleanups: Array<() => void> = []
  let completed = false
  const complete = (): void => {
    if (completed) return
    completed = true
    for (const cleanup of cleanups.splice(0)) {
      try {
        cleanup()
      } catch {
        // Best-effort debug cleanup only.
      }
    }
    logImportedTabsRestoreProbe('probe-complete', {
      source,
      observedMs: IMPORTED_TABS_RESTORE_PROBE_MS,
    })
  }
  window.setTimeout(complete, IMPORTED_TABS_RESTORE_PROBE_MS)

  for (const { tab, index, handle } of entries) {
    let lastSignature = ''
    const emit = (event: string, state?: WebContentsObservedState): void => {
      if (handle.isDestroyed) return
      const detail = importedRestoreTabDebugState(tab, handle, {
        active: handle.id === activeTabId,
        index,
        observedState: observedStateForHandle(handle),
        source,
        state,
      })
      const signature = importedRestoreTabDebugSignature(detail)
      if (event === 'tab-state' && signature === lastSignature) return
      lastSignature = signature
      logImportedTabsRestoreProbe(event, detail)
    }

    emit('tab-initial')
    cleanups.push(handle.observeState((state) => emit('tab-state', state)))

    const handleLoadingStateChanged = (): void => emit('loading-state-changed')
    handle.addEventListener('loading-state-changed', handleLoadingStateChanged)
    cleanups.push(() => handle.removeEventListener('loading-state-changed', handleLoadingStateChanged))

    const handleWillNavigate = (): void => emit('will-navigate')
    handle.addEventListener('will-navigate', handleWillNavigate)
    cleanups.push(() => handle.removeEventListener('will-navigate', handleWillNavigate))
  }
}

function resolveTargetUrl(
  rawValue: string,
  fallbackUrl: string,
): string | null {
  const query = rawValue.trim()
  if (!query) return fallbackUrl

  return normalizeAddressBarInput(query, isValidAddressBarUrl)
}

function canReplaceHistoryInPlace(
  currentRawUrl: string | undefined,
  targetRawUrl: string,
): boolean {
  if (!currentRawUrl) return false
  try {
    const currentUrl = new URL(currentRawUrl)
    const targetUrl = new URL(targetRawUrl)
    return currentUrl.protocol === targetUrl.protocol && currentUrl.host === targetUrl.host
  } catch {
    return false
  }
}

function isRadiusCoreChatInPlaceRouteTransition(
  currentRawUrl: string | undefined,
  targetRawUrl: string,
): boolean {
  const currentSurface = parseRadiusCoreSurfaceUrl(currentRawUrl)
  const targetSurface = parseRadiusCoreSurfaceUrl(targetRawUrl)
  return currentSurface?.surfaceName === 'chat' && targetSurface?.surfaceName === 'chat'
}

function parsePersistedSnapshotValue(value: unknown): PersistedTabGroupsSnapshot | null {
  if (!value) return null
  try {
    return parseTabGroupsSnapshot(JSON.stringify(value))
  } catch {
    return null
  }
}

function withCurrentNewtabPresentation(
  url: string,
  presentationSeed?: NewtabPresentationSeed | null,
): string {
  // A conversation the host already knows boots on its own runtime, not the shared default.
  return isChatPageUrl(url) ? withNewtabPresentationSeed(url, chatPresentationSeedForUrl(url, presentationSeed)) : url
}

function consumeInitialTabSessionSnapshot(): PersistedTabGroupsSnapshot | null {
  if (typeof window === 'undefined') return null
  if (typeof window.browserShell?.consumeInitialTabSession !== 'function') return null
  return parsePersistedSnapshotValue(window.browserShell.consumeInitialTabSession())
}

function hasWebContentsNamespace(): boolean {
  const namespace = typeof window !== 'undefined' ? window.webContents : undefined
  return (
    !!namespace &&
    typeof namespace.getAll === 'function' &&
    typeof namespace.fromId === 'function' &&
    typeof namespace.fromIds === 'function' &&
    typeof namespace.closeTabs === 'function' &&
    typeof namespace.closeActiveTab === 'function' &&
    typeof namespace.createActiveTab === 'function' &&
    typeof namespace.restoreWindowSession === 'function' &&
    typeof namespace.onCurrentWindowChanged === 'function' &&
    typeof namespace.onCurrentWindowTabMutationAck === 'function' &&
    typeof namespace.getCurrentWindowSnapshot === 'function' &&
    typeof namespace.onCurrentWindowSnapshotChanged === 'function' &&
    typeof namespace.materializeTab === 'function' &&
    typeof namespace.validateCurrentWindowTabModel === 'function' &&
    typeof namespace.applyTabTransaction === 'function' &&
    typeof namespace.transferTabsIntoCurrentWindow === 'function' &&
    typeof namespace.onCurrentWindowLayoutChanged === 'function' &&
    typeof namespace.getTabLayoutSnapshot === 'function' &&
    typeof namespace.setTabLayoutSnapshot === 'function' &&
    typeof namespace.getTabGroups === 'function' &&
    typeof namespace.deleteTabGroup === 'function'
  )
}


function getWebContentsNamespace(): ElectronWebContentsNamespace {
  const namespace = typeof window !== 'undefined' ? window.webContents : undefined
  if (!namespace || !hasWebContentsNamespace()) {
    throw new Error('[browser-shell] required fork tab APIs are not available')
  }
  return namespace
}

function siteDetailsSettingsUrlFor(currentUrl: string | undefined): string {
  const value = currentUrl?.trim() ?? ''
  if (!value) return SITE_DETAILS_SETTINGS_URL

  try {
    const parsed = new URL(value)
    const site = parsed.origin !== 'null' ? parsed.origin : value
    return `${SITE_DETAILS_SETTINGS_URL}${encodeURIComponent(site)}`
  } catch {
    return `${SITE_DETAILS_SETTINGS_URL}${encodeURIComponent(value)}`
  }
}

function useManagedWebContentsEvent(
  manager: TabManager,
  eventName: string,
  listener: (webContents: WebContentsHandle, event: Event) => void,
) {
  const listenerRef = React.useRef(listener)
  listenerRef.current = listener

  React.useEffect(() => {
    const handlers = new Map<WebContentsHandle, EventListener>()

    const subscribe = (webContents: WebContentsHandle) => {
      if (handlers.has(webContents)) return
      const handler: EventListener = (event) => listenerRef.current(webContents, event)
      handlers.set(webContents, handler)
      webContents.addEventListener(eventName, handler)
    }
    const unsubscribe = (webContents: WebContentsHandle) => {
      const handler = handlers.get(webContents)
      if (!handler) return
      handlers.delete(webContents)
      webContents.removeEventListener(eventName, handler)
    }

    for (const webContents of manager.list()) subscribe(webContents)
    const offTabAdded = manager.onTabAdded(subscribe)
    const offTabRemoved = manager.onTabRemoved(unsubscribe)

    return () => {
      offTabAdded()
      offTabRemoved()
      for (const webContents of [...handlers.keys()]) unsubscribe(webContents)
    }
  }, [eventName, manager])
}

export function useContentViewRuntime(options: {
  initialUrl: string
  partition?: string
  profileId?: string
  enabled?: boolean
  offTheRecord?: boolean
  allowChromeHistory?: boolean
  allowChromeSettings?: boolean
  allowChromeWebUI?: boolean
  closeWindowOnLastTab?: boolean
  restoreSnapshot?: PersistedTabGroupsSnapshot | null
  onRestoreSnapshotConsumed?: () => void
  getTabChatRestoreMetadata?: (tab: BrowserTab) => PersistedTabChatRestoreMetadata | null | undefined
  onRestoredTabSnapshotEntries?: (entries: RestoredTabSnapshotEntry[]) => void
  onAutomationProjectChatCreated?: (
    browserTabId: number,
    workspace: WorkspaceTabDescriptor,
  ) => void
  newtabPresentationSeed?: NewtabPresentationSeed | null
  compatibilityTabPresentation?: boolean
}) {
  const {
    initialUrl,
    partition,
    enabled = true,
    offTheRecord = false,
    allowChromeHistory = true,
    allowChromeSettings = true,
    allowChromeWebUI = true,
    closeWindowOnLastTab = false,
    restoreSnapshot = null,
    onRestoreSnapshotConsumed,
    getTabChatRestoreMetadata,
    onRestoredTabSnapshotEntries,
    newtabPresentationSeed = null,
    compatibilityTabPresentation = true,
  } = options
  const currentNewtabPresentationSeedRef = React.useRef(newtabPresentationSeed)
  React.useLayoutEffect(() => {
    currentNewtabPresentationSeedRef.current = newtabPresentationSeed
  }, [newtabPresentationSeed])
  const initialLoadUrl = React.useMemo(() => {
    const resolved = resolveInternalPageAlias(initialUrl)
    return isChatPageUrl(resolved)
      ? withNewtabPresentationSeed(resolved, newtabPresentationSeed)
      : resolved
  }, [initialUrl, newtabPresentationSeed])
  const devToolsModePreference = useDevToolsModePreference()
  const managerRef = React.useRef<TabManager | null>(null)
  const tabContentRuntimeOwner = React.useMemo(() => isMainOwnedWindow()
    ? getWindowSession().applicationServicesOwner : {}, [])
  const browserPresentation = React.useMemo(
    () => rendererTabContentRuntimeService.browserPresentationForOwner(
      tabContentRuntimeOwner,
      createInitialBrowserState(initialUrl),
    ),
    [initialUrl, tabContentRuntimeOwner],
  )
  const activeContentViewRegistry = React.useMemo(
    () => rendererContentViewRegistryService.forOwner(tabContentRuntimeOwner),
    [tabContentRuntimeOwner],
  )
  const previousActiveTabIdRef = React.useRef<number | null>(null)
  const previousLoadingRef = React.useRef<boolean>(false)
  const popupOpenListenersRef = React.useRef(new Set<(event: BrowserPopupOpenEvent) => void>())
  const isTabClosing = rendererTabCloseService.isClosing
  const didAttemptRestoreRef = React.useRef(false)
  const workspaceModel = getRendererTabWorkspaceModel()
  React.useEffect(() => {
    if (!enabled || isMainOwnedWindow()) return
    return startAutomaticGroupTitles(workspaceModel, { privateWindow: offTheRecord })
  }, [enabled, offTheRecord, workspaceModel])
  const workspaceModelRef = React.useRef(workspaceModel)
  const workspaceSnapshot = React.useSyncExternalStore(
    workspaceModel.subscribe,
    workspaceModel.getSnapshot,
    workspaceModel.getSnapshot,
  )
  const activeTabId = workspaceSnapshot.activeTabId
  const activeTabIdStateDebugRef = React.useRef<number | null>(null)
  activeTabIdStateDebugRef.current = activeTabId
  const activeTabIdRef = React.useRef<number | null>(null)
  activeTabIdRef.current = activeTabId
  const tabSlotsRef = React.useRef<TabSlotsState>(EMPTY_TAB_SLOTS)
  const tabSlots = workspaceSnapshot.splits
  tabSlotsRef.current = tabSlots
  const tabGroups = workspaceSnapshot.groups as TabGroup[]
  const tabGroupsRef = React.useRef<readonly TabGroup[]>(tabGroups)
  tabGroupsRef.current = tabGroups
  // Chromium owns active identity. Imperative command handlers may stage the
  // active id they are submitting before the accepted native commit is folded,
  // but this cursor never publishes or schedules React work.
  const stageActiveTabCursor = React.useCallback((
    value: number | null | ((previous: number | null) => number | null),
  ) => {
    activeTabIdRef.current = typeof value === 'function'
      ? value(activeTabIdRef.current)
      : value
  }, [])

  // Radius owns split geometry and product group metadata. All mutations of
  // those containers are folded into TabWorkspaceModel; the refs below are
  // command cursors synchronized to the model's latest accepted generation,
  // never an independent render authority.
  const foldWorkspaceSplits = React.useCallback((
    value: TabSlotsState | ((previous: TabSlotsState) => TabSlotsState),
  ) => {
    const previous = workspaceModel.getLatest().splits
    const candidate = typeof value === 'function'
      ? value(previous)
      : value
    const next = tabSlotsStateEqual(previous, candidate) ? previous : candidate
    tabSlotsRef.current = next
    if (next !== previous) {
      workspaceModel.foldWorkspaceChange(
        { splits: next },
        { source: 'radius', label: 'runtime.fold-workspace-splits' },
      )
    }
  }, [workspaceModel])
  const foldWorkspaceGroups = React.useCallback((
    value: TabGroup[] | ((previous: TabGroup[]) => TabGroup[]),
  ) => {
    const previous = workspaceModel.getLatest().groups as TabGroup[]
    const candidate = typeof value === 'function' ? value([...previous]) : value
    const next = areTabGroupsEqual(previous, candidate) ? previous : candidate
    tabGroupsRef.current = next
    if (next !== previous) {
      workspaceModel.foldWorkspaceChange(
        { groups: next },
        { source: 'radius', label: 'runtime.fold-workspace-groups' },
      )
    }
  }, [workspaceModel])
  const pinnedTabIds = React.useMemo(
    () => pinnedTabIdsFromWorkspaceSnapshot(workspaceSnapshot),
    [workspaceSnapshot],
  )
  const pinnedTabIdSet = React.useMemo<ReadonlySet<number>>(
    () => new Set(pinnedTabIds),
    [pinnedTabIds],
  )
  const latestPinnedTabIds = React.useCallback(
    () => pinnedTabIdsFromWorkspaceSnapshot(workspaceModel.getLatest()),
    [workspaceModel],
  )
  const isLatestWorkspaceTabPinned = React.useCallback(
    (tabId: number) => workspaceSnapshotHasPinnedTab(workspaceModel.getLatest(), tabId),
    [workspaceModel],
  )
  const [editingTabGroupId, setEditingTabGroupId] = React.useState<string | null>(null)
  React.useEffect(() => {
    if (isMainOwnedWindow()) setEditingTabGroupId(current =>
      current && !tabGroups.some(group => group.id === current) ? null : current)
  }, [tabGroups])
  const [webContentsReady, setWebContentsReady] = React.useState(hasWebContentsNamespace)
  const browser = React.useSyncExternalStore(
    compatibilityTabPresentation
      ? browserPresentation.subscribe
      : EMPTY_EXTERNAL_STORE_SUBSCRIBE,
    browserPresentation.getSnapshot,
    browserPresentation.getSnapshot,
  )
  const compactNativeMutationProjectionFrameRef = React.useRef<number | null>(null)
  const compactNativeMutationProjectionPendingRef = React.useRef(false)
  const compactNativeMutationProjectionLastAckAtRef = React.useRef(0)
  const activeTabNavigationHistoryRefreshTimerRef = React.useRef<number | null>(null)
  const nativeTabWindowState = React.useMemo(
    () => rendererTabContentRuntimeService.nativeTabWindowStateForOwner(tabContentRuntimeOwner),
    [tabContentRuntimeOwner],
  )
  const getAcceptedNativeTabRevision = nativeTabWindowState.getAcceptedTabRevision
  const noteAcceptedNativeTabRevision = nativeTabWindowState.noteAcceptedTabRevision
  const getAcceptedNativeLayoutRevision = nativeTabWindowState.getAcceptedLayoutRevision
  const noteAcceptedNativeLayoutRevision = nativeTabWindowState.noteAcceptedLayoutRevision
  const readAcceptedNativeProjection = nativeTabWindowState.readAcceptedProjection
  const acceptNativeWindowSnapshot = nativeTabWindowState.acceptCompleteSnapshot
  const acceptNativeCreateProjection = nativeTabWindowState.acceptCreateProjection
  const acceptNativePromotedOrder = nativeTabWindowState.acceptPromotedOrder
  const acceptNativeCloseProjection = nativeTabWindowState.acceptCloseProjection
  const foldCommittedNativeSnapshotRef = React.useRef<(
    snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot,
  ) => void>(() => {})

  // TabWorkspaceModel (specs/tab-workspace-model-spec.md §10).
  // Fed at every native-commit acceptance point (reconcile, fast-path accept,
  // close adopt, tear-out adopt, and both transaction funnels below); the
  // post-commit layout effect is its single coherent publish point.
  const foldAcceptedNativeTransactionIntoWorkspace = React.useCallback(
    (result: BrowserShellElectronWebContentsTabTransactionResult) => {
      workspaceModelRef.current?.foldNativeCommit({
        revision: result.snapshot.revision,
        layoutRevision: result.snapshot.layoutRevision,
        ids: result.snapshot.ids,
        statesById: new Map(result.snapshot.states.map((state) => [state.id, state])),
        // Order/group transactions do not change activation; paths that do
        // (closes, switches) fold an explicit active at their own acceptance
        // points. null = retain the previous active while it is live.
        activeTabId: null,
      })
    },
    [],
  )
  nativeTransactionWorkspaceFold = foldAcceptedNativeTransactionIntoWorkspace
  const flushCompactNativeMutationProjection = React.useCallback((reason: string) => {
    if (compactNativeMutationProjectionFrameRef.current !== null) {
      window.cancelAnimationFrame(compactNativeMutationProjectionFrameRef.current)
      compactNativeMutationProjectionFrameRef.current = null
    }
    const hadPendingProjection = compactNativeMutationProjectionPendingRef.current
    compactNativeMutationProjectionPendingRef.current = false
    if (!hadPendingProjection && !workspaceModel.isCoherentPublishDeferred()) return
    const projectedBrowserState = browserPresentation.getLatest()
    const startedAtMs = window.performance.now()
    unstable_batchedUpdates(() => {
      workspaceModel.publishCoherent()
      browserPresentation.publishLatest()
    })
    recordBenchmarkDuration('nativeTabMutationAck.create.visualProjectionPublished', startedAtMs, {
      reason,
      tabCount: projectedBrowserState.tabs.length,
    })
  }, [browserPresentation, workspaceModel])
  const scheduleCompactNativeMutationProjection = React.useCallback(() => {
    compactNativeMutationProjectionPendingRef.current = true
    compactNativeMutationProjectionLastAckAtRef.current = window.performance.now()
    if (isMainOwnedWindow()) {
      // A managed window's host can remain hidden indefinitely. Its observer
      // projection must not wait for a renderer animation frame: that would
      // also strand every later native snapshot behind the manual fold gate.
      // The first window-owned task publishes the latest staged tuple; later tasks
      // from the same burst are no-ops after the pending flag is cleared.
      enqueueWindowProjection(() => flushCompactNativeMutationProjection('main-session-task'))
      return
    }
    if (compactNativeMutationProjectionFrameRef.current !== null) return
    const scheduledAtMs = window.performance.now()
    const publishOnFrame = () => {
      compactNativeMutationProjectionFrameRef.current = null
      const now = window.performance.now()
      const quietForMs = now - compactNativeMutationProjectionLastAckAtRef.current
      const waitingForMs = now - scheduledAtMs
      // A background ACK arriving immediately before vsync is evidence that a
      // shortcut burst is still draining. Publishing that partial cardinality
      // and then publishing again on the following 120 Hz frame creates two
      // root commits without making the active tab feel more immediate. The
      // active-created projection has already painted synchronously; give the
      // background tail one frame of quiet so it converges in one paint.
      if (
        quietForMs < COMPACT_NATIVE_MUTATION_PROJECTION_QUIET_MS &&
        waitingForMs < COMPACT_NATIVE_MUTATION_PROJECTION_MAX_WAIT_MS
      ) {
        recordBenchmarkDuration(
          'nativeTabMutationAck.create.visualProjectionFrameDeferredForBurst',
          now,
          { quietForMs, waitingForMs, tabCount: browserPresentation.getLatest().tabs.length },
        )
        compactNativeMutationProjectionFrameRef.current = window.requestAnimationFrame(publishOnFrame)
        return
      }
      recordBenchmarkDuration('nativeTabMutationAck.create.visualProjectionFrameDelay', scheduledAtMs, {
        tabCount: browserPresentation.getLatest().tabs.length,
      })
      flushCompactNativeMutationProjection('animation-frame')
    }
    compactNativeMutationProjectionFrameRef.current = window.requestAnimationFrame(publishOnFrame)
  }, [browserPresentation, flushCompactNativeMutationProjection])
  React.useEffect(() => () => {
    if (compactNativeMutationProjectionFrameRef.current !== null) {
      window.cancelAnimationFrame(compactNativeMutationProjectionFrameRef.current)
      compactNativeMutationProjectionFrameRef.current = null
    }
    compactNativeMutationProjectionPendingRef.current = false
    compactNativeMutationProjectionLastAckAtRef.current = 0
  }, [])
  // No secondary React containers write back into the model. The model
  // schedules one microtask-coalesced publication for its own folds;
  // this layout effect is only an eager before-paint flush and parity probe.
  React.useLayoutEffect(() => {
    if (!workspaceModel.isCoherentPublishDeferred()) {
      workspaceModel.publishCoherent()
    }
    if (compatibilityTabPresentation && isWorkspaceModelParityEnabled()) {
      const snapshot = workspaceModel.getSnapshot()
      const renderedIds = browserPresentation.getSnapshot().tabs.map((tab) => tab.tabId)
      const mismatches = workspaceModelParityMismatches(snapshot, {
        orderedTabIds: renderedIds,
        activeTabId,
        groups: tabGroups,
        splits: tabSlots,
      })
      if (mismatches.length > 0) {
        // Stringified so the payload survives Electron's console forwarding
        // (object arguments log as [object Object] in the main-process log).
        console.warn(`[workspace-model-parity] ${JSON.stringify({
          mismatches,
          workspaceRevision: snapshot.workspaceRevision,
          nativeRevision: snapshot.nativeRevision,
          modelIds: snapshot.orderedTabIds,
          modelDisplayIds: snapshot.displayTabIds,
          renderedIds,
          modelActive: snapshot.activeTabId,
          renderedActive: activeTabId,
        })}`)
      }
    }
  }, [
    activeTabId,
    browserPresentation,
    compatibilityTabPresentation,
    tabGroups,
    tabSlots,
    workspaceModel,
  ])
  /**
   * Fold a Radius-authored transaction's complete committed snapshot before
   * advancing its acknowledgement fences. This keeps transaction replies and
   * observer-originated revisions on the same authoritative reducer path.
   */
  const noteAcceptedNativeTabTransaction = React.useCallback((
    result: BrowserShellElectronWebContentsTabTransactionResult,
  ) => {
    foldCommittedNativeSnapshotRef.current(result.snapshot)
    noteAcceptedNativeTabRevision(
      result.acceptedRevision,
      result.snapshot.revision,
    )
    noteAcceptedNativeLayoutRevision(
      result.acceptedLayoutRevision,
      result.snapshot.layoutRevision,
    )
  }, [noteAcceptedNativeLayoutRevision, noteAcceptedNativeTabRevision])
  const activeGuestFocusRequestIdRef = React.useRef(0)
  const pendingActiveGuestFocusRequestRef = React.useRef<ActiveGuestFocusRequest | null>(null)
  // Activation can focus a holder in its previous viewport before AppKit's
  // replacement geometry arrives. Retain that handoff until the matching
  // viewport receipt: rebinding can otherwise immediately undo the focus.
  const provisionalActiveGuestFocusRequestRef = React.useRef<ActiveGuestFocusRequest | null>(null)
  const activeGuestFocusAttemptRequestIdRef = React.useRef<number | null>(null)
  // A cold grouped-chat create presents/focuses the provisional active
  // surface before its first observed URL notification. That notification is
  // confirmation of the same create operation, not a second navigation focus
  // intent. Consume the tab identity once instead of replaying the handoff.
  const createdChatFocusAwaitingObservedUrlRef = React.useRef(new Set<number>())
  const observedActiveTabUrlByIdRef = React.useRef(new Map<number, string>())

  const clearScheduledActiveGuestFocus = React.useCallback(() => {
    activeGuestFocusRequestIdRef.current += 1
    pendingActiveGuestFocusRequestRef.current = null
    provisionalActiveGuestFocusRequestRef.current = null
  }, [])

  const cancelActiveAddressBarForTabLifecycle =
    rendererTabContentRuntimeService.cancelActiveAddressBarForTabLifecycle

  const tryFocusActiveContentView = React.useCallback(
    async (request: ActiveGuestFocusRequest): Promise<boolean> => {
      if (
        request.requestId !== activeGuestFocusRequestIdRef.current ||
        pendingActiveGuestFocusRequestRef.current !== request
      ) return true

      const targetIsCurrent = (): boolean => {
        if (
          !isCurrentBrowserFocusIntent(request.intent) ||
          request.requestId !== activeGuestFocusRequestIdRef.current ||
          pendingActiveGuestFocusRequestRef.current !== request
        ) return false

        const activeTabIdNow = activeTabIdRef.current
        if (
          typeof request.targetTabId === 'number' &&
          activeTabIdNow !== request.targetTabId
        ) return false

        if (
          typeof request.targetCellId === 'string' &&
          activeGuestFocusCellId(tabSlotsRef.current, activeTabIdNow) !== request.targetCellId
        ) return false

        if (typeof request.targetCellId === 'string' && typeof request.targetTabId === 'number') {
          const targetSlot = findSlotContainingCell(tabSlotsRef.current, request.targetCellId)
          const targetLeaf = targetSlot ? findLeaf(targetSlot.root, request.targetCellId) : null
          if (targetLeaf?.tabId !== request.targetTabId) return false
        }

        return true
      }

      if (!targetIsCurrent()) {
        pendingActiveGuestFocusRequestRef.current = null
        recordBenchmarkEvent('activeGuestFocus.cancelled', {
          activeTabId: activeTabIdRef.current,
          focusedCellId: tabSlotsRef.current.focusedCellId,
          focusMode: request.focusMode,
          reason: request.reason,
          targetCellId: request.targetCellId ?? null,
          targetTabId: request.targetTabId ?? null,
          targetUrl: request.targetUrl ?? null,
        })
        return true
      }

      // The AppKit editor can still own first responder after navigation is
      // submitted. Keep this intent pending until its overlay has closed.
      if (rendererOmniboxSessionLifecycleService.isPageFocusBlocked() ||
          rendererOmniboxActivationService.getPendingRequest()) return false

      const targetTabId = request.targetTabId ?? activeTabIdRef.current
      const targetHandle = typeof targetTabId === 'number'
        ? managerRef.current?.list().find((handle) => handle.id === targetTabId) ?? null
        : null
      const candidateContentView = typeof request.targetCellId === 'string'
        ? activeContentViewRegistry.getCell(request.targetCellId)
        : activeContentViewRegistry.getActive()
      // AppKit's native holder can be ready before the compatibility DOM cell
      // rebinds. A stale element must not veto focus of the exact active holder;
      // it is only eligible as a fallback when its own binding also matches.
      const boundWebContentsId = candidateContentView?.getBoundWebContentsId?.()
      const activeContentView = boundWebContentsId === undefined || boundWebContentsId === targetTabId
        ? candidateContentView : null
      if (!activeContentView && !targetHandle) return false

      if (activeGuestFocusAttemptRequestIdRef.current === request.requestId) return false
      activeGuestFocusAttemptRequestIdRef.current = request.requestId
      const focusStartedAtMs = window.performance.now()
      try {
        if (!targetIsCurrent()) {
          if (pendingActiveGuestFocusRequestRef.current === request) {
            pendingActiveGuestFocusRequestRef.current = null
          }
          return true
        }
        const currentContentView = typeof request.targetCellId === 'string'
          ? activeContentViewRegistry.getCell(request.targetCellId)
          : activeContentViewRegistry.getActive()
        if (activeContentView && currentContentView !== activeContentView) return false
        const readyBoundWebContentsId = activeContentView?.getBoundWebContentsId?.()
        if (
          activeContentView &&
          typeof request.targetTabId === 'number' &&
          readyBoundWebContentsId !== undefined &&
          readyBoundWebContentsId !== request.targetTabId
        ) return false

        // Registry binding plus the native WebContents-id match is the
        // readiness boundary for input ownership. Do not await the element's
        // structural whenReady(): a reused contentview can already be bound
        // and guest-ready while that creation-time promise remains pending.
        // Terminal focus uses the same synchronous ownership handoff.
        const currentTargetHandle = typeof targetTabId === 'number'
          ? managerRef.current?.list().find((handle) => handle.id === targetTabId) ?? null
          : null
        const focusedGuest = focusTerminalContentView(
          asTerminalFocusTarget(currentTargetHandle),
          request.targetUrl,
          { expectedWebContentsId: targetTabId },
        ) || focusNativeContentView(currentTargetHandle) || focusTerminalContentView(
          asTerminalFocusTarget(activeContentView),
          request.targetUrl,
          { expectedWebContentsId: targetTabId },
        ) || focusNativeContentView(activeContentView)
        if (!focusedGuest) return false
        let postedComposerFocus = false
        if (request.focusMode === 'chat-composer') {
          if (currentTargetHandle && !currentTargetHandle.isDestroyed) {
            fanOutInternalPageMessage(
              currentTargetHandle as NewtabHostWebContents,
              'newtab:focus-input',
              { restore: request.reason !== 'explicit-active-tab-focus' },
            )
            postedComposerFocus = true
          }
        }
        if (pendingActiveGuestFocusRequestRef.current === request) {
          provisionalActiveGuestFocusRequestRef.current = request.nativeViewportReady ? null : request
          pendingActiveGuestFocusRequestRef.current = null
        }
        recordBenchmarkDuration('activeGuestFocus.readyHandoff', focusStartedAtMs, {
          focusMode: request.focusMode,
          focusedGuest,
          postedComposerFocus,
          reason: request.reason,
          targetCellId: request.targetCellId ?? null,
          targetTabId: request.targetTabId ?? null,
        })
        recordBenchmarkEvent('activeGuestFocus.attempt', {
          activeTabId: activeTabIdRef.current,
          focusMode: request.focusMode,
          focusedGuest,
          hasContentView: Boolean(activeContentView),
          postedComposerFocus,
          reason: request.reason,
          targetCellId: request.targetCellId ?? null,
          targetTabId: request.targetTabId ?? null,
          targetUrl: request.targetUrl ?? null,
        })
        return true
      } finally {
        if (activeGuestFocusAttemptRequestIdRef.current === request.requestId) {
          activeGuestFocusAttemptRequestIdRef.current = null
        }
      }
    },
    [activeContentViewRegistry],
  )

  const scheduleActiveContentViewFocus = React.useCallback(
    (request: {
      intent?: BrowserFocusIntent
      focusMode?: ActiveGuestFocusMode
      reason: ActiveGuestFocusReason
      targetCellId?: string | null
      targetTabId?: number | null
      targetUrl?: string | null
    }) => {
      if (request.intent && !isCurrentBrowserFocusIntent(request.intent)) return
      const activeTabIdNow = activeTabIdRef.current
      const focusMode = resolveActiveGuestFocusMode(request.focusMode, request.targetUrl)
      const currentFocus = getBrowserFocusIntent()
      const isObservedNavigation = request.reason === 'observed-active-tab-navigation'
      if (isObservedNavigation && currentFocus) {
        const pendingFocus = pendingActiveGuestFocusRequestRef.current
        if (
          currentFocus.targetTabId !== (request.targetTabId ?? activeTabIdNow) ||
          (currentFocus.target !== 'page' && currentFocus.target !== 'chat-composer') ||
          (pendingFocus && isCurrentBrowserFocusIntent(pendingFocus.intent))
        ) return
      }
      const targetCellId = request.targetCellId === undefined
        ? activeGuestFocusCellId(tabSlotsRef.current, request.targetTabId ?? activeTabIdNow)
        : request.targetCellId
      activeGuestFocusRequestIdRef.current += 1
      const requestId = activeGuestFocusRequestIdRef.current
      pendingActiveGuestFocusRequestRef.current = null
      provisionalActiveGuestFocusRequestRef.current = null

      if (!shouldFocusActiveGuest({
        activeTabId: activeTabIdNow,
        focusMode,
        targetTabId: request.targetTabId,
        targetUrl: request.targetUrl,
      })) {
        recordBenchmarkEvent('activeGuestFocus.skipped', {
          activeTabId: activeTabIdNow,
          focusMode,
          reason: request.reason,
          targetCellId,
          targetTabId: request.targetTabId ?? null,
          targetUrl: request.targetUrl ?? null,
        })
        return
      }

      const focusRequest: ActiveGuestFocusRequest = {
        intent: request.intent ?? (isObservedNavigation ? currentFocus : null) ?? requestBrowserFocus(
          request.targetTabId ?? activeTabIdNow,
          focusMode === 'chat-composer' ? 'chat-composer' : 'page',
        ),
        focusMode,
        reason: request.reason,
        requestId,
        targetCellId,
        targetTabId: request.targetTabId,
        targetUrl: request.targetUrl,
      }
      pendingActiveGuestFocusRequestRef.current = focusRequest
      void tryFocusActiveContentView(focusRequest)
    },
    [tryFocusActiveContentView],
  )

  React.useEffect(() => activeContentViewRegistry.subscribeActiveChange((element) => {
    if (!element) return
    const request = pendingActiveGuestFocusRequestRef.current
    if (request) void tryFocusActiveContentView(request)
  }), [activeContentViewRegistry, tryFocusActiveContentView])

  React.useEffect(() => {
    const unsubscribeClosed = rendererOmniboxSessionLifecycleService.subscribeClosed(() => {
      const request = pendingActiveGuestFocusRequestRef.current
      if (request) void tryFocusActiveContentView(request)
    })
    const unsubscribeRestore = rendererOmniboxSessionLifecycleService.subscribePageFocusRestore((intent) => {
      const targetTabId = intent.targetTabId
      if (targetTabId === null || targetTabId !== activeTabIdRef.current) return false
      const handle = managerRef.current?.list().find((candidate) => candidate.id === targetTabId)
      if (!handle || handle.isDestroyed || !isCurrentBrowserFocusIntent(intent)) return false
      scheduleActiveContentViewFocus({
        intent,
        reason: 'page-focus-restore',
        targetTabId,
        targetUrl: handle.url,
      })
      return true
    })
    return () => { unsubscribeClosed(); unsubscribeRestore() }
  }, [scheduleActiveContentViewFocus, tryFocusActiveContentView])

  const resumeActiveContentViewFocusAfterViewportReady = React.useCallback((request: ActiveGuestFocusRequest) => {
    if (
      request.requestId !== activeGuestFocusRequestIdRef.current ||
      !isCurrentBrowserFocusIntent(request.intent) ||
      (pendingActiveGuestFocusRequestRef.current !== request &&
        provisionalActiveGuestFocusRequestRef.current !== request)
    ) return
    provisionalActiveGuestFocusRequestRef.current = null
    request.nativeViewportReady = true
    pendingActiveGuestFocusRequestRef.current = request
    void tryFocusActiveContentView(request)
  }, [tryFocusActiveContentView])

  // AppKit-owned viewports have no DOM contentview registry notification.
  // An early successful focus is provisional until the matching native batch
  // is bound. Confirm it once, using the original intent (never a new one).
  React.useEffect(() => {
    if (!window.browserShell.onNativeBrowserShellViewportsReady) return
    return subscribeNativeViewportFocusReadiness({
      shellId: getRendererNativeBrowserShellId(),
      subscribe: window.browserShell.onNativeBrowserShellViewportsReady,
      getSnapshot: () => workspaceModel.getLatest(),
      getPending: () => pendingActiveGuestFocusRequestRef.current
        ?? provisionalActiveGuestFocusRequestRef.current,
      retry: resumeActiveContentViewFocusAfterViewportReady,
    })
  }, [workspaceModel, resumeActiveContentViewFocusAfterViewportReady])

  React.useEffect(() => subscribeBrowserFocusIntent((intent, previous) => {
    if (intent.target !== 'address-bar') rendererOmniboxActivationService.cancelPending()
    const handles = managerRef.current?.list() ?? []
    const targetIds = new Set([previous?.targetTabId, intent.targetTabId])
    for (const handle of handles) {
      if (targetIds.has(handle.id) && !handle.isDestroyed) publishBrowserFocusIntent(handle, intent)
    }
    const pending = pendingActiveGuestFocusRequestRef.current ?? provisionalActiveGuestFocusRequestRef.current
    if (pending && !isCurrentBrowserFocusIntent(pending.intent)) clearScheduledActiveGuestFocus()
  }), [clearScheduledActiveGuestFocus])

  React.useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const contentView = event.target instanceof Element ? event.target.closest('contentview') : null
      const activeContentView = activeContentViewRegistry.getActive()
      const targetTabId = activeTabIdRef.current
      const isActiveGuest = contentView !== null && contentView === activeContentView &&
        targetTabId !== null && activeContentView?.getBoundWebContentsId?.() === targetTabId
      requestBrowserFocus(targetTabId, isActiveGuest ? 'page' : 'browser-chrome')
    }
    const onFocusIn = (event: FocusEvent) => {
      if (
        event.target === document.body ||
        event.target === document.documentElement ||
        event.target === activeContentViewRegistry.getActive()
      ) return
      const current = getBrowserFocusIntent()
      const contentView = event.target instanceof Element
        ? event.target.closest('contentview') as ContentViewElement | null
        : null
      if (contentView && (
        contentView.getBoundWebContentsId?.() === activeTabIdRef.current ||
        (current?.targetTabId === null && (current.target === 'page' || current.target === 'chat-composer'))
      )) return
      if (!current || current.target === 'page' || current.target === 'chat-composer') {
        requestBrowserFocus(activeTabIdRef.current, 'browser-chrome')
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('focusin', onFocusIn, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('focusin', onFocusIn, true)
    }
  }, [activeContentViewRegistry])

  const focusActiveTabSurface = React.useCallback((focusMode: ActiveGuestFocusMode = 'page') => {
    const targetTabId = activeTabIdRef.current
    if (targetTabId === null) return
    const targetHandle = managerRef.current?.list().find((handle) => handle.id === targetTabId) ?? null
    if (!targetHandle || targetHandle.isDestroyed) return
    scheduleActiveContentViewFocus({
      focusMode,
      reason: 'explicit-active-tab-focus',
      targetTabId,
      targetUrl: targetHandle.url,
    })
  }, [scheduleActiveContentViewFocus])

  React.useEffect(() => clearScheduledActiveGuestFocus, [clearScheduledActiveGuestFocus])
  const scheduleBlankTabAddressBarFocus =
    rendererTabContentRuntimeService.scheduleBlankTabAddressBarFocus
  const scheduleAcceptedNewTabAddressBarFocus =
    rendererTabContentRuntimeService.scheduleAcceptedNewTabAddressBarFocus

  const managerConfig = {
    allowChromeHistory,
    allowChromeSettings,
    allowChromeWebUI,
    partition,
  }
  const manager = getRendererTabManager({
    defaultUrl: initialLoadUrl,
    ...managerConfig,
    onNativeTransactionAccepted: foldAcceptedNativeTransactionIntoWorkspace,
  })
  managerRef.current = manager
  React.useLayoutEffect(() => {
    manager.setDefaultUrl(initialLoadUrl)
  }, [initialLoadUrl, manager])

  const managerSnapshot = useTabManagerSnapshot(manager)
  const hasManagedAnyTabRef = React.useRef(false)

  React.useEffect(() => {
    // A managed window's last-tab disposition belongs to main, not a UI
    // observation that can arrive after another tab has already opened.
    if (isMainOwnedWindow() || !closeWindowOnLastTab) return
    if (managerSnapshot.tabs.length > 0) {
      hasManagedAnyTabRef.current = true
      return
    }
    if (!hasManagedAnyTabRef.current) return
    window.close()
  }, [closeWindowOnLastTab, managerSnapshot.tabs.length])

  const getActiveWebContents = React.useCallback(() => {
    const id = activeTabId
    if (id === null) return null
    return manager.list().find((wc) => wc.id === id) ?? null
  }, [activeTabId, manager])

  // Committed-active getter for callers that can run before React re-renders
  // (e.g. a held Cmd+Shift+[/] chord delivering shortcut IPC faster than the
  // render commits). `activeTabIdRef` is written synchronously by every
  // switch/create/close path, so this never lags the way closure-captured
  // `activeTabId` state can.
  const getActiveTabId = React.useCallback(() => activeTabIdRef.current, [])

  const getWebContentsById = React.useCallback(
    (tabId: number | null | undefined) => {
      if (typeof tabId !== 'number') return null
      return manager.list().find((wc) => wc.id === tabId) ?? null
    },
    [manager],
  )

  const materializeTab = React.useCallback(async (tabId: number): Promise<WebContentsHandle | null> => {
    try {
      const result = getWebContentsNamespace().materializeTab(tabId)
      if (!result.success || !result.handle || result.handle.isDestroyed) return null
      return result.handle
    } catch (error) {
      console.warn('[browser-shell] failed to materialize background agent tab', { tabId, error })
      return null
    }
  }, [])

  const getTargetWebContents = React.useCallback(
    (options?: BrowserTabActionOptions) => {
      return getWebContentsById(options?.tabId) ?? getActiveWebContents()
    },
    [getActiveWebContents, getWebContentsById],
  )

  const resolveCloseActiveTabTarget = React.useCallback((
    candidateHandles: readonly WebContentsHandle[],
  ): CloseActiveTabTarget | null => {
    const handles = candidateHandles.filter((handle) => !handle.isDestroyed)
    if (handles.length === 0) return null

    const focusedLeaf = getFocusedLeaf(tabSlotsRef.current)
    const focusedCellId = tabSlotsRef.current.focusedCellId
    const focusedTabId = focusedLeaf?.tabId ?? null
    const activeContentViewTabId = webContentsIdFromActiveContentView(activeContentViewRegistry.getActive())
    const workspace = workspaceModel.getLatest()
    const activeTabId = workspace.activeTabId
    const nativeHighlightedHandle = handles.find((handle) => {
      const observed = manager.observedState(handle)
      return observed?.highlighted === true || (handle as BrowserWebContentsHandle).highlighted === true
    }) ?? null
    const nativeHighlightedTabId = nativeHighlightedHandle?.id ?? null

    const handle = activeTabCloseTarget(workspace, handles)
    if (!handle) return null
    return {
      activeContentViewTabId,
      activeTabId,
      focusedCellId,
      focusedTabId,
      handle,
      index: handles.findIndex((candidate) => candidate.id === handle.id),
      nativeHighlightedTabId,
      source: 'native-active-tab',
    }
  }, [activeContentViewRegistry, manager, workspaceModel])

  // Refreshes the active tab's navigation history off the switch commit path.
  // switchTab projects with the last-known cached history so its React commit
  // performs no sync GetNavigationHistory mojo reads; this zero-delay timer
  // re-reads native history and patches the cache plus the projected active
  // tab well before the 350ms tab-session save debounce fires, so the
  // persisted snapshot still carries fresh history. The only consumers of the
  // projection's navigationHistory are the debounced session save and the
  // browserTabsEqual comparison, so sub-task staleness is unobservable.
  const scheduleActiveTabNavigationHistoryRefresh = React.useCallback(
    (handle: WebContentsHandle, tabId: number) => {
      if (activeTabNavigationHistoryRefreshTimerRef.current !== null) {
        window.clearTimeout(activeTabNavigationHistoryRefreshTimerRef.current)
      }
      activeTabNavigationHistoryRefreshTimerRef.current = window.setTimeout(() => {
        activeTabNavigationHistoryRefreshTimerRef.current = null
        if (activeTabIdRef.current !== tabId || handle.isDestroyed) return
        const refreshStartedAtMs = window.performance.now()
        const snapshot = navigationHistorySnapshotForWebContents(handle)
        rendererTabContentRuntimeService.setBrowserNavigationHistory(
          tabContentRuntimeOwner,
          tabId,
          snapshot,
        )
        recordBenchmarkDuration('switchTab.navigationHistoryRefresh', refreshStartedAtMs, {
          entryCount: snapshot?.entries.length ?? 0,
          tabId,
        })
        browserPresentation.publish((prev) => {
          const index = prev.tabs.findIndex((tab) => tab.tabId === tabId)
          if (index === -1) return prev
          const tab = prev.tabs[index]
          if (!tab.active || navigationHistoryEqual(tab.navigationHistory, snapshot)) return prev
          const tabs = [...prev.tabs]
          tabs[index] = { ...tab, navigationHistory: snapshot }
          return { ...prev, tabs }
        })
      }, 0)
    },
    [browserPresentation, tabContentRuntimeOwner],
  )

  const logTabSelectionDebug = React.useCallback((event: string, detail: Record<string, unknown> = {}) => {
    // Building this payload walks every handle plus the full slot layout, and
    // it runs on the hottest tab paths (switchTab, refreshTabPresentation, closes). Bail
    // before any of that work when flicker debug logging is off —
    // `logTabFlickerDebug` would drop the payload anyway.
    if (!isTabFlickerDebugEnabled()) return
    const handles = manager.list()
    const browserSnapshot = browserPresentation.getLatest()

    logTabFlickerDebug(event, {
      ...detail,
      activeTabIdRef: activeTabIdRef.current,
      activeTabIdState: activeTabIdStateDebugRef.current,
      browserActiveTabIds: browserSnapshot.tabs.filter((tab) => tab.active).map((tab) => tab.tabId),
      browserHighlightedTabIds: browserSnapshot.tabs.filter((tab) => tab.highlighted).map((tab) => tab.tabId),
      browserTabIds: browserSnapshot.tabs.map((tab) => tab.tabId),
      handles: handles.map((handle, index) => {
        const typed = handle as BrowserWebContentsHandle
        const observed = manager.observedState(handle)
        return {
          id: handle.id,
          index,
          nativeHighlighted: typed.highlighted ?? null,
          observedHighlighted: observed?.highlighted ?? null,
          pinned: observed?.pinned ?? typed.pinned ?? false,
          title: observed?.title ?? typed.title ?? '',
          url: observed?.url ?? typed.url ?? '',
        }
      }),
      tabSlots: summarizeTabSlotsForFlickerDebug(tabSlotsRef.current),
    })
  }, [browserPresentation, manager])

  const clearAutoLastTabReplacement = React.useCallback((reason: string, tabId?: number | null) => {
    workspaceModel.clearAutoLastTabReplacement(tabId)
    logTabSelectionDebug('auto-last-tab-replacement.clear', {
      reason,
      tabId: tabId ?? null,
    })
  }, [logTabSelectionDebug, workspaceModel])

  const refreshTabPresentation = React.useCallback(
    (
      overrides: Partial<Pick<BrowserTab, 'loading' | 'canGoBack' | 'canGoForward'>> = {},
      activeTabIdOverride?: number | null,
      syncOptions: RefreshTabPresentationOptions = {},
    ) => {
      rendererTabContentRuntimeService.refreshBrowserPresentation(
        tabContentRuntimeOwner,
        overrides,
        activeTabIdOverride,
        syncOptions,
      )
    },
    [tabContentRuntimeOwner],
  )
  const scheduleDeferredTabPresentationRefresh = React.useCallback((delayMs: number, syncOptions: RefreshTabPresentationOptions) => {
    rendererTabContentRuntimeService.scheduleBrowserPresentationRefresh(
      tabContentRuntimeOwner,
      delayMs,
      syncOptions,
    )
  }, [tabContentRuntimeOwner])

  const warmNewtabKeeperRef = React.useRef<WarmNewtabSurfaceKeeper<WarmNewtabRuntimeHandle> | null>(null)

  const adoptNativeTabMutationAck = React.useCallback((
    ack: BrowserShellElectronWebContentsTabMutationAck,
  ): boolean => {
    const isKnownNewtabCreate = isRadiusNativeNewTabCreateCause(ack.cause)
    if (
      !enabled ||
      !webContentsReady ||
      ack.mutation !== 'create' ||
      !isKnownNewtabCreate
    ) return false
    const startedAtMs = window.performance.now()
    const createdTabIds = Array.from(new Set(
      ack.affectedTabIds.filter((id): id is number => Number.isInteger(id) && id > 0),
    ))
    if (createdTabIds.length === 0) return false
    const acknowledgedOrder = Array.from(new Set(
      ack.orderedTabIds.filter((id): id is number => Number.isInteger(id) && id > 0),
    ))
    const acceptedProjection = readAcceptedNativeProjection()
    const currentAcceptedOrder = acceptedProjection.ids
    const staleCreateAck =
      acceptedProjection.known &&
      acknowledgedOrder.length > 0 &&
      acknowledgedOrder.length < currentAcceptedOrder.length &&
      acknowledgedOrder.every((id) => currentAcceptedOrder.includes(id)) &&
      createdTabIds.every((id) => currentAcceptedOrder.includes(id))
    if (staleCreateAck) {
      recordBenchmarkDuration('nativeTabMutationAck.create.staleSkipped', startedAtMs, {
        acknowledgedCount: acknowledgedOrder.length,
        acceptedCount: currentAcceptedOrder.length,
        createdCount: createdTabIds.length,
      })
      return true
    }

    const beforeHandles = manager.list()
    const beforeProjectedTabs = browserPresentation.getLatest().tabs
    const beforeProjectedIds = beforeProjectedTabs.map((tab) => tab.tabId)
    const acceptedBeforeIds = acceptedProjection.known && acceptedProjection.ids.length > 0
      ? acceptedProjection.ids
      : beforeProjectedIds
    const acceptedBeforeIdSet = new Set(acceptedBeforeIds)
    const newTabIds = createdTabIds.filter((id) => !acceptedBeforeIdSet.has(id))
    if (newTabIds.length === 0) return true

    const projectedNextIdSet = new Set([...acceptedBeforeIds, ...newTabIds])
    const orderedTabIds =
      acknowledgedOrder.length === projectedNextIdSet.size &&
      acknowledgedOrder.every((id) => projectedNextIdSet.has(id))
        ? acknowledgedOrder
        : [...acceptedBeforeIds, ...newTabIds]

    const targetUrl = withCurrentNewtabPresentation(
      resolveInternalPageAlias(initialUrl),
      newtabPresentationSeed,
    )
    const metadata = metadataWithRadiusCoreSurfaceInstanceForInternalPageUrl(undefined, targetUrl)
    const initialObservedState = {
      url: targetUrl,
      title: DEFAULT_CHAT_CHROME_TITLE,
      loading: false,
      loadProgress: 1,
      canGoBack: false,
      canGoForward: false,
      highlighted: false,
      pinned: false,
      groupId: -1,
      materialized: false,
      discarded: true,
      ...(metadata !== undefined ? { metadata } : {}),
    } satisfies WebContentsObservedState
    const acknowledgedActiveTabId = typeof ack.activeTabId === 'number' && ack.activeTabId > 0
      ? ack.activeTabId
      : null
    const activeTabId = acknowledgedActiveTabId
      ?? activeTabIdRef.current
      ?? createdTabIds[createdTabIds.length - 1]
      ?? null
    const newlyActiveTabIds = activeTabId !== null && newTabIds.includes(activeTabId)
      ? [activeTabId]
      : []
    const warmPreparedHandle = activeTabId !== null
      ? warmNewtabKeeperRef.current?.preparedSurfaceHandle(activeTabId) ?? null
      : null
    const knownHandles = warmPreparedHandle
      ? [...beforeHandles, warmPreparedHandle]
      : beforeHandles
    const resolveActiveHandleStartedAtMs = window.performance.now()
    const activeHandles = newlyActiveTabIds.length > 0
      ? getCurrentWindowWebContentsHandlesById(
          newlyActiveTabIds,
          knownHandles,
          new Map(newlyActiveTabIds.map((id) => [id, {
            ...initialObservedState,
            id,
            highlighted: true,
            materialized: true,
            discarded: false,
          }])),
          { rebindEventClient: false },
        )
      : []
    recordBenchmarkDuration('nativeTabMutationAck.create.resolveActiveHandle', resolveActiveHandleStartedAtMs, {
      newlyActiveCount: newlyActiveTabIds.length,
      resolvedCount: activeHandles?.length ?? 0,
    })
    if (newlyActiveTabIds.length > 0 && (!activeHandles || activeHandles.length !== 1)) {
      recordBenchmarkDuration('nativeTabMutationAck.create.rejected', startedAtMs, {
        createdCount: createdTabIds.length,
        reason: 'missing-active-handle',
        resolvedCount: activeHandles?.length ?? 0,
      })
      return false
    }

    clearAutoLastTabReplacement('tab-created')
    const managerProjectionStartedAtMs = window.performance.now()
    manager.batch(() => {
      ;(activeHandles ?? []).forEach((handle) => {
        if (manager.has(handle)) return
        manager.adopt(handle, {
          index: Math.max(0, orderedTabIds.indexOf(handle.id)),
          initialObservedState: {
            ...initialObservedState,
            highlighted: handle.id === activeTabId,
            materialized: true,
            discarded: false,
          },
          notifySnapshot: false,
          seedFromNative: false,
        })
      })
    })
    manager.foldNativeSnapshotOrder(orderedTabIds, activeHandles ?? [])
    recordBenchmarkDuration('nativeTabMutationAck.create.managerProjection', managerProjectionStartedAtMs, {
      materializedCreatedCount: activeHandles?.length ?? 0,
      orderedCount: orderedTabIds.length,
    })
    const warmPromotion = activeTabId !== null
      ? warmNewtabKeeperRef.current?.claimPromotedSurface(activeTabId) ?? null
      : null
    warmPromotion?.commit()

    const activeHandleById = new Map((activeHandles ?? []).map((handle) => [handle.id, handle]))
    const projectTabsStartedAtMs = window.performance.now()
    const createdTabs = [...newTabIds]
      .sort((left, right) => orderedTabIds.indexOf(left) - orderedTabIds.indexOf(right))
      .map((tabId) => {
        const handle = activeHandleById.get(tabId)
        const observedState = {
          ...initialObservedState,
          id: tabId,
          highlighted: tabId === activeTabId,
          materialized: Boolean(handle),
          discarded: !handle,
        }
        return {
          tab: handle
            ? tabFromWebContents(
                handle,
                activeTabId,
                manager.observedState(handle) ?? observedState,
                false,
                rendererTabDisplayMetadataStore.get(tabId),
                { allowNativeFallback: false },
              )
            : tabFromNativeSnapshotState(
                observedState,
                activeTabId,
                false,
                rendererTabDisplayMetadataStore.get(tabId),
              ),
          index: Math.max(0, orderedTabIds.indexOf(tabId)),
        }
      })
    recordBenchmarkDuration('nativeTabMutationAck.create.projectTabs', projectTabsStartedAtMs, {
      createdCount: createdTabs.length,
    })
    const seedNativeStateStartedAtMs = window.performance.now()
    const acceptedCreateProjection = acceptNativeCreateProjection(
      orderedTabIds,
      createdTabs.map(({ tab }) => ({
        ...initialObservedState,
        id: tab.tabId,
        highlighted: tab.tabId === activeTabId,
        materialized: tab.materialized,
        discarded: tab.discarded,
      })),
      ack.acceptedRevision,
    )
    if (!acceptedCreateProjection) return false
    const nextNativeStates = acceptedCreateProjection.statesById
    recordBenchmarkDuration('nativeTabMutationAck.create.seedNativeState', seedNativeStateStartedAtMs, {
      createdCount: createdTabs.length,
      stateCount: nextNativeStates.size,
    })

    const layoutStartedAtMs = window.performance.now()
    const nextLayout = tabSlotsFromTabIds(orderedTabIds, activeTabId, tabSlotsRef.current)
    recordBenchmarkDuration('nativeTabMutationAck.create.layout', layoutStartedAtMs, {
      orderedCount: orderedTabIds.length,
    })
    // The workspace model owns sidebar membership/order. Compact create ACKs
    // arrive before the deferred canonical snapshot, so fold the accepted
    // native order here instead of leaving the sidebar one mutation behind.
    // The canonical snapshot will shortly advance the native revision tuple;
    // until then this same-revision fold is the committed delta projection.
    const latestWorkspace = workspaceModel.getLatest()
    workspaceModel.foldNativeCommit({
      revision: Math.max(acceptedCreateProjection.revision, latestWorkspace.nativeRevision),
      layoutRevision: Math.max(
        getAcceptedNativeLayoutRevision(),
        latestWorkspace.nativeLayoutRevision,
      ),
      ids: orderedTabIds,
      statesById: nextNativeStates,
      activeTabId,
      cause: ack.cause,
    }, {
      splits: nextLayout,
    }, {
      publication: 'manual',
    })
    tabSlotsRef.current = nextLayout
    activeTabIdRef.current = activeTabId
    const activeRegistryStartedAtMs = window.performance.now()
    activeContentViewRegistry.setActiveCellId(nextLayout.focusedCellId, {
      deferNotificationUntilBound: true,
    })
    recordBenchmarkDuration('nativeTabMutationAck.create.activeRegistry', activeRegistryStartedAtMs, {
      activeCellId: nextLayout.focusedCellId,
    })
    const stageCreatedTabsProjection = () => {
      stageActiveTabCursor(activeTabId)
      foldWorkspaceSplits(nextLayout)
      const currentBrowserState = browserPresentation.getLatest()
      const projectedBrowserState = browserStateWithProjectedTabs(
        currentBrowserState,
        projectCreatedTabs(currentBrowserState.tabs, createdTabs, activeTabId),
        activeTabId,
      )
      browserPresentation.stage(projectedBrowserState)
    }
    const activeCreated = activeTabId !== null && newTabIds.includes(activeTabId)
    const projectionOwnedByWarmAdopt =
      activeCreated &&
      beforeHandles.some((handle) => handle.id === activeTabId) &&
      (ack.cause.label === 'runtime.adopt-warm-newtab' ||
        ack.cause.label === 'tab-manager.adopt-warm-newtab')
    const commitDispatchStartedAtMs = window.performance.now()
    let commitMode: 'warm-owned' | 'active-enqueued' | 'background-enqueued'
    if (projectionOwnedByWarmAdopt) {
      // adoptWarmNewtabSurfaceNow already owns the visible-tab transition.
      // Replaying it from the associated ack would either duplicate the work
      // or pull that pending transition into this Mojo delivery task.
      flushCompactNativeMutationProjection('warm-owned')
      commitMode = 'warm-owned'
    } else if (activeCreated) {
      // Native selection/presentation is already committed. Pulling the
      // entire React root through flushSync inside the associated Mojo ACK
      // turns a ~1 ms delta fold into a 400-500 ms IPC delivery at 30+ tabs.
      // Enqueue the accepted projection once and let React commit it after the
      // ACK unwinds.
      const enqueueStartedAtMs = window.performance.now()
      stageCreatedTabsProjection()
      flushCompactNativeMutationProjection('active-created')
      recordBenchmarkDuration('nativeTabMutationAck.create.activeCommitEnqueued', enqueueStartedAtMs, {
        createdCount: createdTabs.length,
      })
      commitMode = 'active-enqueued'
    } else {
      // An accepted native mutation is user-blocking state, even when every
      // created tab is backgrounded. A timer + transition lets unrelated
      // renderer work starve strip cardinality for hundreds of milliseconds.
      // Accept every delta immediately in the native/model command cursors,
      // but publish only the newest projection on the next display frame.
      // Rendering more than one intermediate background cardinality per frame
      // cannot make the UI more immediate; it only creates repeated root and
      // passive-effect commits inside the same user-visible frame.
      const enqueueStartedAtMs = window.performance.now()
      stageCreatedTabsProjection()
      scheduleCompactNativeMutationProjection()
      recordBenchmarkDuration('nativeTabMutationAck.create.commitEnqueued', enqueueStartedAtMs, {
        createdCount: createdTabs.length,
      })
      commitMode = 'background-enqueued'
    }
    recordBenchmarkDuration('nativeTabMutationAck.create.commitDispatch', commitDispatchStartedAtMs, {
      activeCreated,
      commitMode,
      createdCount: createdTabs.length,
    })
    if (activeCreated && !projectionOwnedByWarmAdopt) {
      scheduleAcceptedNewTabAddressBarFocus(
        activeTabId,
        ack.cause.operationId,
        'native-tab-create-ack',
      )
    }
    recordBenchmarkDuration('nativeTabMutationAck.create.total', startedAtMs, {
      activeTabId,
      causeLabel: ack.cause.label,
      createdCount: newTabIds.length,
      materializedCreatedCount: activeHandles?.length ?? 0,
      orderedCount: orderedTabIds.length,
      tabCountBefore: acceptedBeforeIds.length,
    })
    return true
  }, [enabled, webContentsReady, manager, initialUrl, newtabPresentationSeed, clearAutoLastTabReplacement, workspaceModel, activeContentViewRegistry, browserPresentation, stageActiveTabCursor, foldWorkspaceSplits, scheduleAcceptedNewTabAddressBarFocus, flushCompactNativeMutationProjection, scheduleCompactNativeMutationProjection, readAcceptedNativeProjection, acceptNativeCreateProjection, getAcceptedNativeLayoutRevision])

  const setTabDisplayMetadata = rendererTabDisplayMetadataStore.set

  const setTabTitleOverride = React.useCallback((tabId: number, title: string | null | undefined): boolean | Promise<boolean> => {
    return setNativeTabTitleOverride(manager, tabId, title)
  }, [manager])

  const setTabAutoDiscardable = React.useCallback((
    tabId: number,
    autoDiscardable: boolean,
  ): boolean => {
    const webContents = getWebContentsById(tabId)
    if (!webContents || webContents.isDestroyed) return false

    const handle = webContents as BrowserWebContentsHandle
    const observed = manager.observedState(webContents)
    if ((observed?.autoDiscardable ?? handle.autoDiscardable ?? true) === autoDiscardable) {
      return true
    }
    if (typeof handle.setAutoDiscardable !== 'function') {
      console.warn('[browser-shell] cannot update tab discard protection; native API is unavailable', { tabId })
      return false
    }

    try {
      if (handle.setAutoDiscardable(autoDiscardable) === false) return false
    } catch (error) {
      console.warn('[browser-shell] failed to update native tab discard protection', { error, tabId })
      return false
    }

    manager.updateObservedState(webContents, { autoDiscardable })
    return true
  }, [getWebContentsById, manager])

  const reorderTab = React.useCallback(
    (tabId: number, newIndex: number) => {
      const wc = manager.list().find((candidate) => candidate.id === tabId)
      if (!wc) return
      const result = applyNativeTabTransaction({
        label: 'runtime.reorder-tab',
        operations: [{
          type: 'moveTabs',
          tabs: [wc],
          placement: Math.max(0, Math.floor(newIndex)),
        }],
      })
      noteAcceptedNativeTabTransaction(result)
      manager.foldNativeSnapshotOrder(result.snapshot.ids, [wc])
      const committedOrder = manager.list().map((handle) => handle.id)
      foldWorkspaceSplits((prev) => orderTabSlotsByTabIds(prev, committedOrder))
      foldWorkspaceGroups((prev) => pruneTabGroups(prev, committedOrder))
      refreshTabPresentation({}, undefined, { nativeSnapshot: result.snapshot })
    },
    [manager, noteAcceptedNativeTabTransaction, foldWorkspaceSplits, foldWorkspaceGroups, refreshTabPresentation],
  )

  const reorderTabBlock = React.useCallback(
    (tabIds: readonly number[], newIndex: number) => {
      const uniqueTabIds = Array.from(new Set(tabIds))
      if (uniqueTabIds.length === 0) return
      const handles = manager.list()
      const liveTabIds = handles.map((handle) => handle.id)
      const blockTabIds = liveTabIds.filter((tabId) => uniqueTabIds.includes(tabId))
      if (blockTabIds.length === 0) return

      const movingHandles = handles.filter((handle) => blockTabIds.includes(handle.id))
      const result = applyNativeTabTransaction({
        label: 'runtime.reorder-tab-block',
        operations: [{
          type: 'moveTabs',
          tabs: movingHandles,
          placement: Math.max(0, Math.min(liveTabIds.length - blockTabIds.length, Math.floor(newIndex))),
        }],
      })
      noteAcceptedNativeTabTransaction(result)
      manager.foldNativeSnapshotOrder(result.snapshot.ids, movingHandles)
      const committedOrder = manager.list().map((handle) => handle.id)

      foldWorkspaceSplits((prev) => orderTabSlotsByTabIds(prev, committedOrder))
      foldWorkspaceGroups((prev) => pruneTabGroups(prev, committedOrder))
      refreshTabPresentation({}, undefined, { nativeSnapshot: result.snapshot })
    },
    [manager, noteAcceptedNativeTabTransaction, foldWorkspaceSplits, foldWorkspaceGroups, refreshTabPresentation],
  )

  /**
   * Reorder the whole entry (split-slot block) containing `tabId` to
   * `targetEntryIndex`, an index in the entry list *without* the dragged
   * entry (remove-then-insert basis — the same basis the sidebar overlay
   * publishes). Converts the entry index to a live tab-strip index and
   * moves the block, so split rows travel intact and index bases cannot
   * skew when split rows collapse multiple tabs into one visual row.
   */
  const reorderTabEntryBlock = React.useCallback(
    (tabId: number, targetEntryIndex: number) => {
      const slotsState = tabSlotsRef.current
      const slot = findSlotContainingTab(slotsState, tabId)
      if (!slot) {
        reorderTab(tabId, targetEntryIndex)
        return
      }
      const blockTabIds = visibleTabIds(slot.root)
      const blockTabIdSet = new Set(blockTabIds)
      const remainingSlots = slotsState.slots.filter((candidate) => candidate.id !== slot.id)
      const clampedEntryIndex = Math.max(
        0,
        Math.min(remainingSlots.length, Math.floor(targetEntryIndex)),
      )
      const liveTabIdsWithoutBlock = manager.list()
        .map((handle) => handle.id)
        .filter((candidate) => !blockTabIdSet.has(candidate))
      const liveTabIdSet = new Set(liveTabIdsWithoutBlock)
      const anchorTabId = remainingSlots
        .slice(clampedEntryIndex)
        .flatMap((candidate) => visibleTabIds(candidate.root))
        .find((candidate) => liveTabIdSet.has(candidate))
      const newIndex = anchorTabId === undefined
        ? liveTabIdsWithoutBlock.length
        : liveTabIdsWithoutBlock.indexOf(anchorTabId)
      reorderTabBlock(blockTabIds, newIndex)
    },
    [manager, reorderTab, reorderTabBlock],
  )

  // Stage-B write-through (spec §10): the workspace model owns group
  // placement — empty-slot moves, lazy materialization, the block move, and
  // the split-slot projection derived from the committed native order. This
  // compatibility delegate keeps only the imperative cursors and presentation
  // refresh needed by the remaining React surfaces.
  const reorderTabGroup = React.useCallback(
    (groupId: string, newIndex: number, options: ReorderTabGroupOptions = {}) => {
      if (isMainOwnedWindow()) {
        void moveMainWindowGroup(groupId, newIndex, options)
          .catch(error => console.error('[main-tab-groups] Move rejected', error))
        return
      }
      const model = workspaceModelRef.current
      if (!model) return
      logSidebarDragDebugAlways('runtime:reorder-tab-group:start', {
        groupId,
        newIndex,
        tabGroups: summarizeRuntimeTabGroupsDetailed(tabGroupsRef.current),
      })
      const committed = model.reorderGroup(groupId, newIndex, options)
      if (!committed) return
      const latest = model.getLatest()
      tabSlotsRef.current = latest.splits
      tabGroupsRef.current = latest.groups
      if (committed.kind === 'empty') {
        refreshTabPresentation()
        return
      }
      refreshTabPresentation(
        {},
        undefined,
        committed.committedSnapshot ? { nativeSnapshot: committed.committedSnapshot } : {},
      )
    },
    [refreshTabPresentation],
  )

  const moveTabToSidebarSlot = rendererTabContentRuntimeService.moveTabToSidebarSlot

  const captureActiveTab = React.useCallback(async () => {
    if (!activeTabId) return null
    return captureActiveTabThumbnail(activeContentViewRegistry.getActive(), activeTabId)
  }, [activeContentViewRegistry, activeTabId])

  React.useEffect(() => {
    if (!enabled || managerSnapshot.tabs.length <= 1) return

    let cancelled = false
    const timeoutId = window.setTimeout(() => {
      void (async () => {
        let warmed = 0
        for (const wc of managerSnapshot.tabs) {
          if (cancelled || warmed >= TAB_PREVIEW_WARM_MAX_TABS) break
          if (wc.id === activeTabId || wc.isDestroyed) continue
          const tab = tabFromWebContents(
            wc,
            activeTabId,
            managerSnapshot.observedStates.get(wc)
              ?? workspaceSnapshot.statesById.get(wc.id) as WebContentsObservedState | undefined,
            pinnedTabIdSet.has(wc.id),
            rendererTabDisplayMetadataStore.get(wc.id),
            { allowNativeFallback: false },
          )
          // Sparse native burst tabs intentionally have no renderer handle or
          // event client until first presentation. Preview warming must not
          // defeat that lifecycle policy by resolving every hidden tab after
          // a Cmd+T burst; doing so turns one lightweight native batch into an
          // O(tab count) renderer rebind queue on the shell thread.
          if (tab.materialized === false || tab.discarded) continue
          const cachedPreview = getCachedTabPreviewSource(tab)
          if (hasRealTabPreviewSource(cachedPreview)) continue
          warmed += 1
          recordBenchmarkEvent('tabPreviewWarm.start', { tabId: tab.tabId })
          void ensureTabPreviewSource(wc, tab).then((preview) => {
            recordBenchmarkEvent(preview ? 'tabPreviewWarm.ready' : 'tabPreviewWarm.miss', {
              tabId: tab.tabId,
            })
          })
          await wait(TAB_PREVIEW_WARM_BETWEEN_TABS_MS)
        }
      })()
    }, TAB_PREVIEW_WARM_START_DELAY_MS)

    return () => {
      cancelled = true
      window.clearTimeout(timeoutId)
    }
  }, [
    activeTabId,
    enabled,
    managerSnapshot,
    pinnedTabIdSet,
    workspaceSnapshot.statesById,
  ])

  const updateWebContentsObservedState = React.useCallback(
    (tabId: number, state: WebContentsObservedState) => {
      const wc = getWebContentsById(tabId)
      if (!wc) return
      manager.updateObservedState(wc, state)
    },
    [getWebContentsById, manager],
  )

  React.useEffect(() => {
    if (!enabled || webContentsReady) return

    let cancelled = false
    let timeoutId: ReturnType<typeof setTimeout> | null = null

    const check = () => {
      if (cancelled) return
      if (hasWebContentsNamespace()) {
        setWebContentsReady(true)
        return
      }
      timeoutId = setTimeout(check, 25)
    }

    void customElements.whenDefined('contentview').then(check, check)
    check()

    return () => {
      cancelled = true
      if (timeoutId !== null) clearTimeout(timeoutId)
    }
  }, [enabled, webContentsReady])

  React.useEffect(() => {
    return () => {
      if (activeTabNavigationHistoryRefreshTimerRef.current !== null) {
        window.clearTimeout(activeTabNavigationHistoryRefreshTimerRef.current)
        activeTabNavigationHistoryRefreshTimerRef.current = null
      }
    }
  }, [])

  React.useEffect(() => {
    manager.setPopupOpenHandler(({ source, webContents, disposition }) => {
      const activate = disposition !== 'background-tab'
      const activeId = activate ? webContents.id : activeTabId
      logTabSelectionDebug('popup.opened', {
        activate,
        activeId,
        disposition,
        sourceTabId: source.id,
        tabId: webContents.id,
        url: webContents.url,
      })
      if (activate) {
        activeTabIdRef.current = webContents.id
        stageActiveTabCursor(webContents.id)
      }
      const nextLayout = tabSlotsFromTabIds(
        manager.list().map((handle) => handle.id),
        activeId,
        tabSlotsRef.current,
      )
      const activeLayout = activate ? setActiveTabSlot(nextLayout, webContents.id) : nextLayout
      tabSlotsRef.current = activeLayout
      foldWorkspaceSplits(activeLayout)
      refreshTabPresentation({}, activeId)
      for (const listener of popupOpenListenersRef.current) {
        listener({
          sourceTabId: source.id,
          tabId: webContents.id,
          url: webContents.url,
          disposition,
        })
      }
    })
    return () => {
      manager.setPopupOpenHandler(null)
    }
  }, [activeTabId, logTabSelectionDebug, manager, foldWorkspaceSplits, refreshTabPresentation, stageActiveTabCursor])

  React.useEffect(() => {
    if (!enabled) {
      browserPresentation.reset(createInitialBrowserState(initialUrl))
      stageActiveTabCursor(null)
      foldWorkspaceSplits(EMPTY_TAB_SLOTS)
      foldWorkspaceGroups([])
      setEditingTabGroupId(null)
      rendererTabContentRuntimeService.resetTearOutSourceWindowState()
      workspaceModel.clearAutoLastTabReplacement()
      didAttemptRestoreRef.current = false
      return
    }
    if (!webContentsReady) return
    if (window.browserShell.hasPendingTabTearOut()) return
    if (rendererTabContentRuntimeService.isTearOutSourceClosePending()) return
    // Bootstrap once per enabled window, not when closing its last tab leaves
    // it empty and a later settings/presentation change reruns this effect.
    if (didAttemptRestoreRef.current) return
    if (isMainOwnedWindow()) {
      // Main has already restored/initialized this native window. Even an
      // empty authorized snapshot is an observation, not permission for React
      // to create a replacement or replay persisted state.
      const native = getWindowSession().getNativeSnapshot()
      const adopted = rendererTabContentRuntimeService.adoptStartupTabSession(native.handles)
      if (!adopted) throw Error('[browser-shell] Main session projection adapter was unavailable')
      didAttemptRestoreRef.current = true
      const metadataById = new Map(native.states.map(state => [state.id, state.metadata]))
      onRestoredTabSnapshotEntries?.(native.ids.map(tabId => {
        const chat = chatRestoreMetadataFromNativeMetadata(metadataById.get(tabId))
        return chat ? { tabId, chat } : { tabId }
      }))
      onRestoreSnapshotConsumed?.()
      return
    }
    recordBenchmarkEvent('startupRestore.begin', {
      managedTabCount: manager.size(),
      projectedGroupCount: workspaceModel.getLatest().groups.length,
    })
    if (manager.size() > 0) {
      // Native events can populate the manager/layout before this effect.
      // Still run one-shot startup adoption: ordinary snapshot folds omit
      // preserved-empty project sidecars so later events cannot resurrect
      // deleted folders. Do not replay a saved payload over this newer native
      // state; adoption reads its complete groups, order and active selection.
      const managedHandles = manager.list()
      const nativeWindowSnapshot = getWebContentsNamespace().getCurrentWindowSnapshot(
        managedHandles[0],
      )
      recordBenchmarkEvent('startupRestore.prepopulated', {
        managedTabCount: managedHandles.length,
        nativeTabCount: nativeWindowSnapshot.ids.length,
        nativeGroupCount: nativeWindowSnapshot.groups.length,
        nativeRevision: nativeWindowSnapshot.revision,
      })
      didAttemptRestoreRef.current = true
      const adopted = rendererTabContentRuntimeService.adoptStartupTabSession(
        nativeWindowSnapshot.handles,
      )
      if (!adopted) {
        throw new Error(
          '[browser-shell] native startup restore adoption service was unavailable',
        )
      }
      return
    }
    const initialSnapshot = consumeInitialTabSessionSnapshot()
    const explicitSnapshot = initialSnapshot ?? parsePersistedSnapshotValue(restoreSnapshot)
    const nativeWindowHandles = getCurrentWindowWebContentsHandles()
    if (nativeWindowHandles && nativeWindowHandles.length > 0) {
      didAttemptRestoreRef.current = true
      const explicitActiveIndex = explicitSnapshot?.tabs.findIndex((tab) => tab.id === explicitSnapshot.activeTabId) ?? 0
      const normalizedExplicitActiveIndex = explicitActiveIndex >= 0 ? explicitActiveIndex : 0
      logSidebarDragDebug('restore:adopt-native-handles:start', {
        explicitActiveIndex: normalizedExplicitActiveIndex,
        explicitGroupCount: explicitSnapshot?.groups.length ?? 0,
        explicitSnapshotSource: initialSnapshot ? 'initial-argument' : explicitSnapshot ? 'restore-prop' : 'none',
        explicitTabCount: explicitSnapshot?.tabs.length ?? 0,
        managerSizeBefore: manager.size(),
        nativeHandleIds: summarizeRuntimeTabIds(nativeWindowHandles.map((handle) => handle.id)),
        nativeHandles: nativeWindowHandles.slice(0, 12).map((handle) => ({
          groupId: (handle as BrowserWebContentsHandle).groupId ?? null,
          highlighted: Boolean((handle as BrowserWebContentsHandle).highlighted),
          id: handle.id,
          pinned: Boolean((handle as BrowserWebContentsHandle).pinned),
          url: handle.url,
        })),
      })
      const adopted = rendererTabContentRuntimeService.adoptStartupTabSession(
        nativeWindowHandles,
        explicitSnapshot,
      )
      if (!adopted) {
        throw new Error(
          '[browser-shell] native startup restore adoption service was unavailable',
        )
      }
      const restoredIds = adopted.restoredTabIds
      const restoredActiveId = adopted.activeTabId
      const resolvedSnapshot = adopted.persistedSnapshot
      const restoredChatEntries = restoredIds.map((tabId): RestoredTabSnapshotEntry => {
        const index = nativeWindowHandles.findIndex((handle) => handle.id === tabId)
        const handle = nativeWindowHandles[index]
        const observedState = handle ? manager.observedState(handle) : undefined
        const chat = chatRestoreMetadataFromNativeMetadata(
          resolvedSnapshot?.tabs[index]?.metadata ??
          observedState?.metadata ??
          (handle as BrowserWebContentsHandle | undefined)?.metadata,
        )
        return chat ? { tabId, chat } : { tabId }
      })
      onRestoredTabSnapshotEntries?.(restoredChatEntries)
      startImportedTabsRestoreProbe(
        resolvedSnapshot,
        nativeWindowHandles,
        restoredActiveId,
        'adopt-native-handles',
        (handle) => manager.observedState(handle),
      )
      const restoredPinnedTabIds = pinnedTabIdsFromNativeSnapshot(adopted.nativeSnapshot)
      logSidebarDragDebug('restore:adopt-native-handles:native-groups', {
        nativeGroupCount: adopted.nativeSnapshot.groups.length,
        nativeNextGroups: summarizeRuntimeTabGroups(adopted.snapshot.groups),
        previousGroupCount: tabGroupsRef.current.length,
        restoredActiveId,
        restoredIds: summarizeRuntimeTabIds(restoredIds),
        restoredPinnedTabIds: summarizeRuntimeTabIds(restoredPinnedTabIds),
      })
      const restoredActiveHandle = nativeWindowHandles.find(
        (handle) => handle.id === restoredActiveId,
      ) ?? null
      if (
        restoredActiveHandle &&
        (isNewtabUrl(restoredActiveHandle.url) || isChatPageUrl(restoredActiveHandle.url))
      ) {
        scheduleActiveContentViewFocus({
          focusMode: 'chat-composer',
          reason: 'window-restore',
          targetTabId: restoredActiveId,
          targetUrl: restoredActiveHandle.url,
        })
      }
      logSidebarDragDebug('restore:adopt-native-handles:complete', {
        restoredActiveId,
        restoredIds: summarizeRuntimeTabIds(restoredIds),
        restoredPinnedTabIds: summarizeRuntimeTabIds(restoredPinnedTabIds),
      })
      if (resolvedSnapshot?.tabs.length) {
        onRestoreSnapshotConsumed?.()
      }
      return
    }
    didAttemptRestoreRef.current = true
    const bootstrapped = rendererTabContentRuntimeService.bootstrapEmptyTabSession({
      initialUrl: initialLoadUrl,
      offTheRecord,
      persistedSnapshot: explicitSnapshot,
    })
    if (!bootstrapped) {
      throw new Error('[browser-shell] native startup bootstrap service was unavailable')
    }
    if (bootstrapped.persistedSnapshot?.groups.length) onRestoreSnapshotConsumed?.()
    return undefined
  }, [allowChromeHistory, allowChromeSettings, allowChromeWebUI, browserPresentation, enabled, initialLoadUrl, initialUrl, manager, newtabPresentationSeed, offTheRecord, onRestoreSnapshotConsumed, onRestoredTabSnapshotEntries, restoreSnapshot, foldWorkspaceSplits, refreshTabPresentation, scheduleActiveContentViewFocus, webContentsReady, workspaceModel, stageActiveTabCursor, foldWorkspaceGroups])

  const promoteTabToFullscreenSlot = React.useCallback((tabId: number) => {
    const orderedTabIds = manager.list().map((handle) => handle.id)
        if (!orderedTabIds.includes(tabId)) {
            return
    }
    foldWorkspaceSplits((prev) => {
      const removed = removeTabFromSlots(prev, tabId, { closeEmptyWindow: false }).state
      const next = setActiveTabSlot(
        tabSlotsFromTabIds(
          orderedTabIds,
          tabId,
          removed,
        ),
        tabId,
      )
            return next
    })
    stageActiveTabCursor(tabId)
    refreshTabPresentation({}, tabId)
  }, [manager, foldWorkspaceSplits, stageActiveTabCursor, refreshTabPresentation])

  const openUrlInActiveTab = React.useCallback((
    activeWebContents: WebContentsHandle,
    url: string,
    options?: { fullscreen?: boolean },
  ) => {
    if (isMainOwnedWindow()) {
      void loadMainWindowAddress(resolveInternalPageAlias(url), { tabId: activeWebContents.id, focus: 'page', fullscreen: options?.fullscreen })
        .catch(error => console.error('[main-navigation] Internal page navigation rejected', error))
      return
    }
    if (options?.fullscreen) {
      promoteTabToFullscreenSlot(activeWebContents.id)
    }
    const loadTarget = resolveInternalPageAlias(url)
    clearAutoLastTabReplacement('active-tab-open-url', activeWebContents.id)
    activeWebContents.loadURL(loadTarget)
    scheduleActiveContentViewFocus({
      reason: 'active-tab-navigation',
      targetTabId: activeWebContents.id,
      targetUrl: loadTarget,
    })
  }, [clearAutoLastTabReplacement, promoteTabToFullscreenSlot, scheduleActiveContentViewFocus])

  const applyOptimisticNewtabRuntimePatch = React.useCallback((
    patch: Parameters<typeof newtabPresentationSeedWithRuntimePatch>[1],
  ) => {
    const currentPresentationSeed = currentNewtabPresentationSeedRef.current
    const optimisticPresentationSeed = currentPresentationSeed
      ? newtabPresentationSeedWithRuntimePatch(currentPresentationSeed, patch)
      : null
    currentNewtabPresentationSeedRef.current = optimisticPresentationSeed
    // Managed defaults are accepted and published by main's settings service.
    // The UI keeps only its optimistic presentation, with no synchronous IPC
    // or authority over a native hidden surface.
    if (isMainOwnedWindow()) return

    // Cmd+T is owned by main and can run before an asynchronous renderer IPC
    // sent later in this event reaches it. Publish the new seed synchronously
    // so the immediately following tab cannot be created with stale defaults.
    if (optimisticPresentationSeed) {
      window.browserShell.warmNewtabSurface?.stagePresentationSeedSync?.(
        optimisticPresentationSeed,
      )
    }

    // A waiting warm surface was prepared from the previous generation.
    // Withdraw it synchronously so native or renderer Cmd+T cannot promote it;
    // React refills the keeper from the optimistic snapshot off the hot path.
    const staleKeeper = warmNewtabKeeperRef.current
    if (staleKeeper) {
      staleKeeper.dispose()
      warmNewtabKeeperRef.current = null
    }
    window.browserShell.warmNewtabSurface?.notifyAvailability?.({
      ready: false,
      ...(optimisticPresentationSeed
        ? { presentationSeed: optimisticPresentationSeed }
        : {}),
    })
  }, [])

  const setDefaultChatPermissions = React.useCallback((permissionMode: BrowserShellPermissionMode) => {
    const permissions = agentPermissionSettingFromPermissionMode(permissionMode)
    if (!permissions) return Promise.resolve({})

    // Publish the renderer-owned default before crossing IPC. A tab created in
    // the same event turn therefore receives the selected generation without
    // waiting for settings persistence or a React render.
    const mutationId = settingsPreferencesStore
      .optimisticallySetDefaultChatPermissions(permissions)
    applyOptimisticNewtabRuntimePatch({ permissionMode })

    return window.browserShell.setDefaultChatPermissions(permissionMode)
      .then((preferences) => {
        settingsPreferencesStore.reconcileDefaultChatPermissions(
          mutationId,
          preferences,
        )
        return preferences
      })
      .catch((error: unknown) => {
        settingsPreferencesStore.rollbackDefaultChatPermissions(mutationId)
        throw error
      })
  }, [applyOptimisticNewtabRuntimePatch])

  const setDefaultChatEffort = React.useCallback((effort: PiCodexIntelligenceLevel) => {
    const mutationId = settingsPreferencesStore.optimisticallySetDefaultChatEffort(effort)
    applyOptimisticNewtabRuntimePatch({ intelligenceLevel: effort })

    return window.browserShell.setDefaultChatEffort(effort)
      .then((preferences) => {
        settingsPreferencesStore.reconcileDefaultChatEffort(mutationId, preferences)
        return preferences
      })
      .catch((error: unknown) => {
        settingsPreferencesStore.rollbackDefaultChatEffort(mutationId)
        throw error
      })
  }, [applyOptimisticNewtabRuntimePatch])

  const buildNewtabCommands = React.useCallback(
    (activeWebContents: WebContentsHandle) => (
      rendererTabContentRuntimeService.buildNewtabCommandHandlers(
        tabContentRuntimeOwner,
        activeWebContents,
      )
    ),
    [tabContentRuntimeOwner],
  )

  /**
   * Cell-side bind hook into the active-contentview registry. Cells
   * call this from their `<ContentViewport onBound>` callback ref.
   * The registry decides whether the bound element is "the active
   * one" based on the matching cell id; window-lifetime consumers
   * resolve or subscribe to that canonical identity through the
   * registry service.
   */
  const bindContentView = React.useCallback(
    (cellId: string, element: ContentViewElement | null) => {
      activeContentViewRegistry.bind(cellId, element)
    },
    [activeContentViewRegistry],
  )

  const getContentViewElement = React.useCallback(
    () => activeContentViewRegistry.getActive(),
    [activeContentViewRegistry],
  )

  const subscribeContentViewChange = React.useCallback(
    (listener: (element: ContentViewElement | null) => void) =>
      activeContentViewRegistry.subscribeActiveChange(listener),
    [activeContentViewRegistry],
  )

  /**
   * Keep the registry's "active cell id" in sync with the focused cell
   * in the slot tree. The registry then resolves the active element on
   * its own; we don't need to push the element through a setter.
   */
  React.useEffect(() => {
    benchmarkTime(
      'activeContentViewRegistry.setActiveCellId',
      () => activeContentViewRegistry.setActiveCellId(tabSlots.focusedCellId),
      { focusedCellId: tabSlots.focusedCellId },
    )
  }, [activeContentViewRegistry, tabSlots.focusedCellId])


  const reconcileNativeWindowHandles = React.useCallback((
    webContentsIds?: readonly number[],
    nativeSnapshot?: BrowserShellElectronWebContentsCurrentWindowSnapshot,
    eventActiveTabId?: number | null,
  ) => {
    if (!enabled || !webContentsReady) return
    const reconcileStartedAtMs = window.performance.now()
    const reconciliation = nativeTabWindowState.reconcileHandles({
      currentActiveTabId: activeTabIdRef.current,
      currentGroups: tabGroupsRef.current,
      currentLayout: tabSlotsRef.current,
      eventActiveTabId,
      nativeSnapshot,
      namespace: getWebContentsNamespace(),
      tearOutInFlightTabIds: rendererTabContentRuntimeService.getTearOutInFlightTabIds(),
      webContentsIds,
    })
    if (!reconciliation || reconciliation.status === 'missing-native-handles') {
      recordBenchmarkDuration('reconcileNativeWindowHandles.skipped', reconcileStartedAtMs, {
        beforeCount: reconciliation?.beforeIds.length ?? manager.size(),
        eventIdsCount: webContentsIds?.length ?? null,
        reason: 'missing-native-handles',
      })
      return
    }
    if (reconciliation.status === 'already-empty') {
      recordBenchmarkDuration('reconcileNativeWindowHandles.skipped', reconcileStartedAtMs, {
        beforeCount: reconciliation.beforeIds.length,
        eventIdsCount: webContentsIds?.length ?? null,
        reason: 'already-empty',
      })
      return
    }
    const {
      activeChanged,
      beforeIds,
      changed,
      layoutChanged,
      layoutRevision,
      nativeIds: reconciledIds,
      nextActiveTabId: nextActiveId,
      orderChanged,
      projectedGroups,
      reconciledLayout,
    } = reconciliation
    logTabSelectionDebug('reconcileNativeWindowHandles.start', {
      beforeIds,
      eventIds: webContentsIds ?? null,
      nativeIds: reconciledIds,
    })
    recordBenchmarkEvent('reconcileNativeWindowHandles.start', {
      beforeCount: beforeIds.length,
      eventIdsCount: webContentsIds?.length ?? null,
      nativeCount: reconciledIds.length,
      snapshotLayoutRevision: nativeSnapshot?.layoutRevision ?? null,
      snapshotRevision: nativeSnapshot?.revision ?? null,
      snapshotValid: nativeSnapshot?.validation.valid ?? null,
    })
    if (reconciliation.status === 'no-change') {
      logTabSelectionDebug('reconcileNativeWindowHandles.no-change', {
        orderChanged,
      })
      return
    }
    const currentActiveTabId = activeTabIdRef.current
    logTabSelectionDebug('reconcileNativeWindowHandles.resolve-active', {
      currentActiveTabId,
      nextActiveId,
      reconciledIds,
    })
    if (activeChanged) {
      activeTabIdRef.current = nextActiveId
    }
    if (nativeSnapshot) {
      nativeTabWindowState.foldAcceptedSnapshot(nativeSnapshot, nextActiveId, {
        groups: projectedGroups,
        splits: reconciledLayout,
      })
    } else {
      noteAcceptedNativeLayoutRevision(layoutRevision)
    }
    activeContentViewRegistry.setActiveCellId(reconciledLayout.focusedCellId, {
      deferNotificationUntilBound: true,
    })
    if (layoutChanged) {
      tabSlotsRef.current = reconciledLayout
    }
    tabGroupsRef.current = projectedGroups
    React.startTransition(() => {
      if (activeChanged) stageActiveTabCursor(nextActiveId)
      if (!nativeSnapshot) {
        if (layoutChanged) foldWorkspaceSplits(reconciledLayout)
        foldWorkspaceGroups(projectedGroups as TabGroup[])
      }
      refreshTabPresentation({}, nextActiveId, {
        nativeSnapshot,
        reason: 'reconcile-native-window-handles',
        syncNativeHighlight: false,
      })
    })
    // Main's native close snapshot can beat the compact close acknowledgement.
    // That acknowledgement then correctly skips an already-removed tab, so the
    // accepted snapshot must also transfer the removed page's input intent.
    // The shared policy makes the two paths idempotent and protects newer UI
    // focus. Use the normal readiness scheduler, not another tab activation.
    if (nativeSnapshot) {
      const survivingIds = new Set(nativeSnapshot.ids)
      const closedTabIds = beforeIds.filter((id) => !survivingIds.has(id))
      if (shouldFocusCloseSuccessor({
        closedTabIds,
        previousActiveTabId: currentActiveTabId,
        nextActiveTabId: nextActiveId,
        focusIntent: getBrowserFocusIntent(),
      })) {
        const successor = manager.list().find((handle) => handle.id === nextActiveId)
        if (successor && !successor.isDestroyed) {
          scheduleActiveContentViewFocus({
            reason: 'active-tab-close',
            targetTabId: successor.id,
            targetUrl: successor.url,
          })
        }
      }
    }
    recordBenchmarkDuration('reconcileNativeWindowHandles.total', reconcileStartedAtMs, {
      beforeCount: beforeIds.length,
      changed,
      eventIdsCount: webContentsIds?.length ?? null,
      layoutRevision,
      nativeCount: reconciledIds.length,
      nativeSnapshotStateCount: nativeSnapshot?.states.length ?? 0,
      nextActiveId,
      orderChanged,
      snapshotRevision: nativeSnapshot?.revision ?? null,
    })
  }, [enabled, webContentsReady, manager, nativeTabWindowState, logTabSelectionDebug, activeContentViewRegistry, stageActiveTabCursor, foldWorkspaceSplits, foldWorkspaceGroups, refreshTabPresentation, noteAcceptedNativeLayoutRevision, scheduleActiveContentViewFocus])

  const focusAcceptedOmniboxNavigation = React.useCallback((intent: BrowserFocusIntent) => {
    if (!isCurrentBrowserFocusIntent(intent)) return
    // Native selection acceptance can beat its observer snapshot. Read/fold
    // the committed destination instead of focusing the editor's source tab
    // or activating it again. Readiness/overlay closure use the normal retry.
    const snapshot = getWebContentsNamespace().getCurrentWindowSnapshot()
    const targetTabId = activeTabIdFromNativeSnapshot(snapshot, null)
    if (targetTabId === null) return
    reconcileNativeWindowHandles(snapshot.ids, snapshot, targetTabId)
    if (!isCurrentBrowserFocusIntent(intent)) return
    const target = manager.list().find((handle) => handle.id === targetTabId)
    if (!target || target.isDestroyed) return
    scheduleActiveContentViewFocus({
      reason: 'active-tab-navigation',
      targetTabId,
      targetUrl: target.url,
    })
  }, [manager, reconcileNativeWindowHandles, scheduleActiveContentViewFocus])

  foldCommittedNativeSnapshotRef.current = (snapshot) => {
    reconcileNativeWindowHandles(snapshot.ids, snapshot)
  }

  const handleNativeWindowChanged = (
    webContentsIds: number[],
    details: BrowserShellElectronWebContentsCurrentWindowChangedDetails,
  ) => {
      recordBenchmarkEvent(
        `nativeWindowChanged.event.source.${benchmarkEventNameSegment(details?.cause?.source)}`,
        { idsCount: webContentsIds.length },
      )
      recordBenchmarkEvent(
        `nativeWindowChanged.event.label.${benchmarkEventNameSegment(details?.cause?.label)}`,
        { idsCount: webContentsIds.length },
      )
      recordBenchmarkEvent(
        isRadiusNativeNewTabShortcutCause(details?.cause)
          ? 'nativeWindowChanged.event.radiusNewTabShortcut'
          : isNativeTabMaterializedCause(details?.cause)
            ? 'nativeWindowChanged.event.nativeTabMaterialized'
          : 'nativeWindowChanged.event.other',
        {
          causeLabel: details?.cause?.label ?? null,
          causeSource: details?.cause?.source ?? null,
          idsCount: webContentsIds.length,
          layoutRevision: details?.layoutRevision ?? null,
          revision: details?.revision ?? null,
        },
      )
      // Revision fence: a changed event at or below the accepted high-water
      // is an echo of state Radius already accepted (its own transaction, an
      // accepted snapshot, or an earlier reconcile). Re-entering the full
      // reconcile for it can clobber newer local state (e.g. right after a
      // drag-drop FLIP settles).
      const eventRevision = typeof details?.revision === 'number' ? details.revision : 0
      const eventLayoutRevision = typeof details?.layoutRevision === 'number' ? details.layoutRevision : 0
      const latestWorkspace = workspaceModel.getLatest()
      const acceptedTabRevision = Math.max(
        getAcceptedNativeTabRevision(),
        latestWorkspace.nativeRevision,
      )
      const acceptedLayoutRevision = Math.max(
        getAcceptedNativeLayoutRevision(),
        latestWorkspace.nativeLayoutRevision,
      )
      const staleAcceptedEcho =
        (acceptedTabRevision > 0 || acceptedLayoutRevision > 0) &&
        eventRevision > 0 &&
        eventRevision <= acceptedTabRevision &&
        eventLayoutRevision <= acceptedLayoutRevision
      if (staleAcceptedEcho) {
        recordBenchmarkEvent('nativeWindowChanged.staleAcceptedSkipped', {
          acceptedLayoutRevision,
          acceptedTabRevision,
          causeLabel: details?.cause?.label ?? null,
          causeSource: details?.cause?.source ?? null,
          idsCount: webContentsIds.length,
          layoutRevision: eventLayoutRevision,
          revision: eventRevision,
        })
        return
      }
      // This event is the low-level transport edge. The complete revisioned
      // snapshot emitted immediately after it is the only general-purpose
      // reducer input. Never accept a revision here based on ids/active alone:
      // pinning, group membership/visuals, lifecycle state, or layout can
      // change while those fields remain identical.
      recordBenchmarkEvent('nativeWindowChanged.awaitingCompleteSnapshot', {
        activeTabId: details?.activeTabId ?? null,
        causeLabel: details?.cause?.label ?? null,
        causeSource: details?.cause?.source ?? null,
        idsCount: webContentsIds.length,
        layoutRevision: eventLayoutRevision,
        materialized: isNativeTabMaterializedCause(details?.cause),
        revision: eventRevision,
      })
  }

  const prepareNativeWindowSnapshotReconcile = (
    snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot,
    context: { coalesced: boolean; pendingRevision: number | null },
  ): boolean => {
      const admission = nativeTabWindowState.classifySnapshot(
        snapshot,
        context,
        browserPresentation.getLatest().tabs,
      )
      if (!admission) return false
      const {
        acceptedLayoutRevision,
        acceptedMembershipCount,
        acceptedTabRevision,
        authoritativeTabStateChanged,
        disposition,
        foldedSnapshotRevision: lastFoldedRevision,
        lifecycleChangedFields,
        renderedChangedFields,
        renderedTabStateChanged,
        structuralComparison,
        workspaceNativeRevision,
      } = admission
      recordBenchmarkEvent('nativeWindowSnapshot.event', {
        acceptedLayoutRevision,
        acceptedTabRevision,
        activeTabId: snapshot.activeTabId,
        causeLabel: snapshot.cause?.label ?? null,
        causeSource: snapshot.cause?.source ?? null,
        coalesced: context.coalesced,
        idsCount: snapshot.ids.length,
        layoutRevision: snapshot.layoutRevision,
        revision: snapshot.revision,
        validationIssueCount: snapshot.validation.issues.length,
        valid: snapshot.validation.valid,
      })
      logSidebarDragDebugAlways('native-window-snapshot:event', () => ({
        causeLabel: snapshot.cause?.label ?? null,
        causeOperationId: snapshot.cause?.operationId ?? null,
        causeSource: snapshot.cause?.source ?? null,
        ids: snapshot.ids,
        layoutRevision: snapshot.layoutRevision,
        revision: snapshot.revision,
        visualRows: captureSidebarVisualDebugState(),
      }))
      if (rendererTabContentRuntimeService.quarantineSidebarDragSnapshot(snapshot)) {
        recordBenchmarkEvent('nativeWindowSnapshot.transactionEventQuarantined', {
          operationId: snapshot.cause?.operationId ?? null,
          revision: snapshot.revision,
        })
        logSidebarDragDebugAlways('native-window-snapshot:quarantined', () => ({
          ids: snapshot.ids,
          operationId: snapshot.cause?.operationId ?? null,
          revision: snapshot.revision,
          visualRows: captureSidebarVisualDebugState(),
        }))
        return false
      }
      if (
        disposition === 'reject-membership'
      ) {
        recordBenchmarkEvent('nativeWindowSnapshot.membershipReplacementRejected', {
          acceptedCount: acceptedMembershipCount,
          acceptedTabRevision,
          incomingCount: snapshot.ids.length,
          membershipComplete: snapshot.membershipComplete === true,
          revision: snapshot.revision,
        })
        return false
      }
      if (disposition === 'reject-stale') {
        recordBenchmarkEvent('nativeWindowSnapshot.alreadyFoldedSkipped', {
          causeLabel: snapshot.cause?.label ?? null,
          causeSource: snapshot.cause?.source ?? null,
          lastFoldedRevision,
          workspaceNativeRevision,
          idsCount: snapshot.ids.length,
          layoutRevision: snapshot.layoutRevision,
          pendingRevision: context.pendingRevision,
          revision: snapshot.revision,
        })
        return false
      }
      const {
        activeContentViewCellMatches,
        activeMatches,
        groupsMatch,
        idsMatch,
        layoutMatches,
        pinnedProjectionMatches,
      } = structuralComparison
      if (disposition === 'fold-unchanged') {
        manager.foldNativeSnapshotStates(snapshot.states)
        nativeTabWindowState.foldAcceptedSnapshot(snapshot, activeTabIdRef.current)
        recordBenchmarkEvent('nativeWindowSnapshot.projectionUnchangedFolded', {
          idsCount: snapshot.ids.length,
          layoutRevision: snapshot.layoutRevision,
          revision: snapshot.revision,
        })
        return false
      }
      if (disposition === 'fold-lifecycle') {
        manager.foldNativeSnapshotStates(snapshot.states)
        nativeTabWindowState.foldAcceptedSnapshot(snapshot, activeTabIdRef.current)
        recordBenchmarkEvent('nativeWindowSnapshot.canonicalLifecycleFolded', {
          idsCount: snapshot.ids.length,
          layoutRevision: snapshot.layoutRevision,
          revision: snapshot.revision,
        })
        return false
      }
      if (disposition === 'fold-rendered-deferred') {
        // Materialization, loading, title, and lifecycle transitions commonly
        // arrive as a short native observer burst after one already-accepted
        // create/activate mutation. The manager cache remains authoritative;
        // debounce only the derived React projection so five snapshots become
        // one concurrent tab/sidebar render instead of one render per edge.
        manager.foldNativeSnapshotStates(snapshot.states)
        nativeTabWindowState.foldAcceptedSnapshot(snapshot, activeTabIdRef.current)
        scheduleDeferredTabPresentationRefresh(NATIVE_RENDERED_STATE_COALESCE_MS, {
          nativeSnapshot: snapshot,
          reason: 'native-rendered-state-coalesced',
          syncNativeHighlight: false,
        })
        recordBenchmarkEvent('nativeWindowSnapshot.renderedStateFoldedDeferred', {
          delayMs: NATIVE_RENDERED_STATE_COALESCE_MS,
          idsCount: snapshot.ids.length,
          layoutRevision: snapshot.layoutRevision,
          lifecycleChangedFields,
          renderedChangedFields,
          revision: snapshot.revision,
        })
        return false
      }
      for (const [reason, changed] of [
        ['validation', !snapshot.validation.valid],
        ['ids', !idsMatch],
        ['active', !activeMatches],
        ['tabs', authoritativeTabStateChanged],
        ['renderedTabs', renderedTabStateChanged],
        ['layout', !layoutMatches],
        ['groups', !groupsMatch],
        ['pinnedProjection', !pinnedProjectionMatches],
        ['activeContentViewCell', !activeContentViewCellMatches],
      ] as const) {
        if (changed) {
          recordBenchmarkEvent(`nativeWindowSnapshot.projectionChanged.${reason}`, {
            revision: snapshot.revision,
          })
        }
      }
      if (!snapshot.validation.valid) {
        recordBenchmarkEvent('nativeWindowSnapshot.validationFailed', {
          ids: snapshot.ids.join(','),
          issueCount: snapshot.validation.issues.length,
          issues: JSON.stringify(snapshot.validation.issues).slice(0, 2000),
          layoutRevision: snapshot.layoutRevision,
          revision: snapshot.revision,
        })
        console.warn('[browser-shell] native tab model validation failed', snapshot.validation.issues)
      }
      logTabSelectionDebug('native.currentWindowSnapshotChanged.event', {
        coalesced: context.coalesced,
        eventIds: snapshot.ids,
        layoutRevision: snapshot.layoutRevision,
        revision: snapshot.revision,
        validationIssues: snapshot.validation.issues,
      })
      return true
    }


  const revalidateNativeWindowSnapshot = (
    snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot,
  ): boolean => {
    if (missingNativeVisibleTabHandleIds(manager.list(), snapshot).length > 0) return false
    if (nativeTabWindowState.compareSnapshotToCurrentProjection(snapshot)?.matches !== true) {
      return false
    }
    manager.foldNativeSnapshotStates(snapshot.states)
    nativeTabWindowState.foldAcceptedSnapshot(snapshot, activeTabIdRef.current)
    scheduleDeferredTabPresentationRefresh(NATIVE_RENDERED_STATE_COALESCE_MS, {
      nativeSnapshot: snapshot,
      reason: 'native-snapshot-revalidated-coalesced',
      syncNativeHighlight: false,
    })
    recordBenchmarkEvent('nativeWindowSnapshot.revalidatedFoldedDeferred', {
      delayMs: NATIVE_RENDERED_STATE_COALESCE_MS,
      idsCount: snapshot.ids.length,
      layoutRevision: snapshot.layoutRevision,
      revision: snapshot.revision,
    })
    return true
  }

  const reconcileNativeWindowSnapshot = (
    snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot,
  ) => {
    logSidebarDragDebugAlways('native-window-snapshot:reconcile-start', () => ({
      causeLabel: snapshot.cause?.label ?? null,
      causeOperationId: snapshot.cause?.operationId ?? null,
      ids: snapshot.ids,
      revision: snapshot.revision,
      visualRows: captureSidebarVisualDebugState(),
    }))
    reconcileNativeWindowHandles(
      snapshot.ids,
      snapshot,
      activeTabIdFromNativeSnapshot(
        snapshot,
        getFocusedLeaf(snapshot.layout as TabSlotsState)?.tabId ?? null,
      ),
    )
    logSidebarDragDebugAlways('native-window-snapshot:reconcile-returned', () => ({
      causeLabel: snapshot.cause?.label ?? null,
      causeOperationId: snapshot.cause?.operationId ?? null,
      ids: snapshot.ids,
      revision: snapshot.revision,
      visualRows: captureSidebarVisualDebugState(),
    }))
  }

  const logNativeWindowSnapshotAfterReconcile = (
    snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot,
  ) => {
    logSidebarDragDebugAlways('native-window-snapshot:animation-frame', () => ({
      causeLabel: snapshot.cause?.label ?? null,
      causeOperationId: snapshot.cause?.operationId ?? null,
      ids: snapshot.ids,
      revision: snapshot.revision,
      visualRows: captureSidebarVisualDebugState(),
    }))
  }

  React.useEffect(() => {
    const activeWebContents = getActiveWebContents()
    if (!activeWebContents) return
    const newtabCommands = buildNewtabCommands(activeWebContents)

    const unsubscribeState = activeWebContents.observeState((state) => {
      const currentActiveTabId = activeWebContents.id
      if (currentActiveTabId !== activeTabIdRef.current) {
        logTabSelectionDebug('activeWebContents.observeState.stale-subscriber', {
          observedTabId: currentActiveTabId,
          refActiveTabId: activeTabIdRef.current,
          stateHighlighted: state.highlighted ?? null,
          stateUrl: state.url ?? '',
        })
        recordBenchmarkEvent('activeWebContents.observeState.staleSkipped', {
          observedTabId: currentActiveTabId,
          refActiveTabId: activeTabIdRef.current,
        })
        return
      }
      const observedUrl = state.url || ''
      const projectedObservedUrl = observedUrl
      const previousObservedUrl =
        observedActiveTabUrlByIdRef.current.get(currentActiveTabId) ?? ''
      const observedUrlChanged = Boolean(
        previousObservedUrl &&
        projectedObservedUrl &&
        previousObservedUrl !== projectedObservedUrl,
      )
      observedActiveTabUrlByIdRef.current.set(currentActiveTabId, projectedObservedUrl)
      const userFacingObservedUrl = toUserFacingInternalPageUrl(projectedObservedUrl)
      if (newtabCommands.observeStateUrl(observedUrl)) return

      recordBenchmarkEvent('activeWebContents.observeState.received', {
        canGoBack: Boolean(state.canGoBack),
        canGoForward: Boolean(state.canGoForward),
        loading: Boolean(state.loading),
        loadProgress: typeof state.loadProgress === 'number' ? state.loadProgress : null,
        observedUrlChanged,
        tabId: currentActiveTabId,
        titleLength: state.title?.length ?? 0,
        url: userFacingObservedUrl || observedUrl || '',
      })
      const currentBrowser = browserPresentation.getLatest()
      const currentLoading = Boolean(state.loading)
      const currentLoadProgress = typeof state.loadProgress === 'number'
        ? state.loadProgress
        : currentLoading
          ? 0.1
          : currentBrowser.loadProgress
      const currentCanGoBack = Boolean(state.canGoBack)
      const currentCanGoForward = Boolean(state.canGoForward)
      const currentDevToolsOpened = typeof state.devToolsOpened === 'boolean'
        ? state.devToolsOpened
        : currentBrowser.devToolsOpened
      const currentTitle = state.title || currentBrowser.title
      const currentUrl = userFacingObservedUrl || currentBrowser.currentUrl
      const currentTab = currentBrowser.tabs.find((tab) => tab.tabId === currentActiveTabId)
      const currentTabChanged = Boolean(
        currentTab && (
          currentTab.url !== currentUrl ||
          currentTab.title !== currentTitle ||
          currentTab.loading !== currentLoading ||
          currentTab.loadProgress !== currentLoadProgress ||
          currentTab.canGoBack !== currentCanGoBack ||
          currentTab.canGoForward !== currentCanGoForward ||
          currentTab.devToolsOpened !== currentDevToolsOpened
        ),
      )
      const currentSummaryChanged =
        !currentBrowser.ready ||
        currentBrowser.loading !== currentLoading ||
        currentBrowser.loadProgress !== currentLoadProgress ||
        currentBrowser.canGoBack !== currentCanGoBack ||
        currentBrowser.canGoForward !== currentCanGoForward ||
        currentBrowser.devToolsOpened !== currentDevToolsOpened ||
        currentBrowser.currentUrl !== currentUrl ||
        currentBrowser.title !== currentTitle
      const activeChanged = currentActiveTabId !== previousActiveTabIdRef.current
      const loadFinished = previousLoadingRef.current && !state.loading
      previousLoadingRef.current = Boolean(state.loading)
      previousActiveTabIdRef.current = currentActiveTabId

      if (observedUrlChanged || loadFinished) {
        const confirmsCreatedChatFocus =
          createdChatFocusAwaitingObservedUrlRef.current.delete(currentActiveTabId) &&
          resolveActiveGuestFocusMode(undefined, observedUrl) === 'chat-composer'
        if (confirmsCreatedChatFocus) {
          recordBenchmarkEvent('activeGuestFocus.observedCreateConfirmationSkipped', {
            tabId: currentActiveTabId,
            targetUrl: observedUrl,
          })
        } else {
          // URL publication can precede the new render widget's attachment.
          // Load completion retries the same owner, never a new focus intent.
          const pending = pendingActiveGuestFocusRequestRef.current
          if (loadFinished && pending) {
            void tryFocusActiveContentView(pending)
          } else {
            scheduleActiveContentViewFocus({
              reason: 'observed-active-tab-navigation',
              targetTabId: currentActiveTabId,
              targetUrl: observedUrl,
            })
          }
        }
      }
      // Presentation deduplication must not swallow native input lifecycle:
      // a window snapshot may already contain this URL/loading state while
      // the newly committed render widget still needs the same focus handoff.
      if (!currentSummaryChanged && !currentTabChanged) {
        recordBenchmarkEvent('activeWebContents.observeState.unchangedSkipped', {
          tabId: currentActiveTabId,
        })
        return
      }
      browserPresentation.publish((prev) =>
        benchmarkTime(
          'activeWebContents.observeState.browserUpdate.reducer',
          () => {
            const loading = Boolean(state.loading)
            const loadProgress = typeof state.loadProgress === 'number'
              ? state.loadProgress
              : loading
                ? 0.1
                : prev.loadProgress
            const canGoBack = Boolean(state.canGoBack)
            const canGoForward = Boolean(state.canGoForward)
            const devToolsOpened = typeof state.devToolsOpened === 'boolean'
              ? state.devToolsOpened
              : prev.devToolsOpened
            const title = state.title || prev.title
            const currentUrl = userFacingObservedUrl || prev.currentUrl
            const activeTabIndex = prev.tabs.findIndex((tab) => tab.tabId === currentActiveTabId)
            let tabs = prev.tabs
            let tabChanged = false

            if (activeTabIndex >= 0) {
              const tab = prev.tabs[activeTabIndex]
              tabChanged =
                tab.url !== currentUrl ||
                tab.title !== title ||
                tab.loading !== loading ||
                tab.loadProgress !== loadProgress ||
                tab.canGoBack !== canGoBack ||
                tab.canGoForward !== canGoForward ||
                tab.devToolsOpened !== devToolsOpened

              if (tabChanged) {
                tabs = prev.tabs.slice()
                tabs[activeTabIndex] = {
                  ...tab,
                  url: currentUrl,
                  title,
                  loading,
                  loadProgress,
                  canGoBack,
                  canGoForward,
                  devToolsOpened,
                }
              }
            }

            const summaryChanged =
              !prev.ready ||
              prev.loading !== loading ||
              prev.loadProgress !== loadProgress ||
              prev.canGoBack !== canGoBack ||
              prev.canGoForward !== canGoForward ||
              prev.devToolsOpened !== devToolsOpened ||
              prev.currentUrl !== currentUrl ||
              prev.title !== title

            if (!summaryChanged && !tabChanged) return prev
            recordBenchmarkEvent('activeWebContents.observeState.browserUpdate.changed', {
              tabId: currentActiveTabId,
              tabCount: prev.tabs.length,
              tabChanged,
              summaryChanged,
            })

            return {
              ...prev,
              ready: true,
              loading,
              loadProgress,
              canGoBack,
              canGoForward,
              devToolsOpened,
              currentUrl,
              title,
              tabs,
            }
          },
          {
            tabId: currentActiveTabId,
            tabCount: prev.tabs.length,
          },
        ),
      )

      if (activeChanged || loadFinished) {
        setTimeout(() => {
          const active = activeContentViewRegistry.getActive()
          if (active) {
            void captureActiveTabThumbnail(active, currentActiveTabId)
          }
        }, 250)
      }

    })

    return () => {
      unsubscribeState()
    }
  }, [
    activeContentViewRegistry,
    activeTabId,
    browserPresentation,
    buildNewtabCommands,
    getActiveWebContents,
    logTabSelectionDebug,
    manager,
    scheduleActiveContentViewFocus,
    tryFocusActiveContentView,
    refreshTabPresentation,
  ])

  const loadAddress = React.useCallback(
    async (rawValue: string, options?: BrowserTabActionOptions) => {
      if (isMainOwnedWindow()) {
        const target = resolveTargetUrl(rawValue, initialUrl)
        if (!target) return null
        const url = withCurrentNewtabPresentation(resolveInternalPageAlias(target), currentNewtabPresentationSeedRef.current)
        const tabId = await loadMainWindowAddress(url, options)
        return tabId === null ? null : toUserFacingInternalPageUrl(url)
      }
      const wc = getTargetWebContents(options)
      if (!wc || wc.isDestroyed) return null

      const target = resolveTargetUrl(rawValue, initialUrl)
      if (!target) return null
      const loadTarget = withCurrentNewtabPresentation(
        resolveInternalPageAlias(target),
        currentNewtabPresentationSeedRef.current,
      )
      const displayTarget = toUserFacingInternalPageUrl(loadTarget)
      clearAutoLastTabReplacement('tab-address-load', wc.id)
      const focusMode = resolveActiveGuestFocusMode(options?.focus, loadTarget)
      const focusIntent = shouldFocusActiveGuest({
        activeTabId: activeTabIdRef.current,
        focusMode,
        targetTabId: wc.id,
        targetUrl: loadTarget,
      }) ? requestBrowserFocus(wc.id, focusMode === 'chat-composer' ? 'chat-composer' : 'page') : null

      if (!options?.tabId || options.tabId === activeTabId) {
        browserPresentation.publish((prev) => ({ ...prev, currentUrl: displayTarget, loading: true }))
      }

      const typed = wc as BrowserWebContentsHandle
      if (options?.navigationMode === 'replace' && typeof typed.executeJavaScript === 'function') {
        try {
          await typed.executeJavaScript(
            `(() => { window.location.replace(${JSON.stringify(loadTarget)}); return true; })()`,
            '',
            // The outgoing page must not gain user activation from a navigation
            // the browser performs on its behalf.
            { userGesture: false },
          )
        } catch (error) {
          console.warn('[browser-shell] replace navigation failed; falling back to loadURL', error)
          wc.loadURL(loadTarget)
        }
      } else {
        wc.loadURL(loadTarget)
      }
      if (focusIntent) {
        scheduleActiveContentViewFocus({
          focusMode: options?.focus,
          reason: 'active-tab-navigation',
          intent: focusIntent,
          targetTabId: wc.id,
          targetUrl: loadTarget,
        })
      }
      return displayTarget
    },
    [
      activeTabId,
      browserPresentation,
      clearAutoLastTabReplacement,
      getTargetWebContents,
      initialUrl,
      scheduleActiveContentViewFocus,
    ],
  )

  const replaceAddressInPlace = React.useCallback(
    async (rawValue: string, options?: BrowserTabActionOptions & { chatId?: string | null }) => {
      const wc = getTargetWebContents(options)
      if (!wc || wc.isDestroyed) return null

      const target = resolveTargetUrl(rawValue, initialUrl)
      if (!target) return null
      const loadTarget = withCurrentNewtabPresentation(
        resolveInternalPageAlias(target),
        newtabPresentationSeed,
      )
      const displayTarget = toUserFacingInternalPageUrl(loadTarget)
      clearAutoLastTabReplacement('tab-address-replace', wc.id)
      const typed = wc as BrowserWebContentsHandle
      const isChatRouteTransition = isRadiusCoreChatInPlaceRouteTransition(wc.url, loadTarget)
      if (!canReplaceHistoryInPlace(wc.url, loadTarget)) {
        return loadAddress(rawValue, { ...options, navigationMode: 'replace' })
      }
      if (typeof typed.executeJavaScript !== 'function') {
        return loadAddress(rawValue, { ...options, navigationMode: 'replace' })
      }

      try {
        await typed.executeJavaScript(
          isChatRouteTransition
            ? `(() => {
            const targetUrl = ${JSON.stringify(loadTarget)};
            // Keep the contentview URL in sync with the current conversation so
            // it carries ?id= and survives reload AND restart (tabs restore by
            // URL). Without this an in-place chat->chat transition left the URL
            // pointing at the previous/empty chat, so restored tabs couldn't
            // recover their conversation. replaceState is same-document — no
            // reload — and the route-replaced event still drives the surface.
            window.history.replaceState(window.history.state, '', targetUrl);
            window.dispatchEvent(new CustomEvent('browser-shell:chat-route-replaced', {
              detail: {
                url: targetUrl,
                chatId: ${JSON.stringify(options?.chatId ?? null)}
              }
            }));
            return true;
          })()`
            : `(() => {
            const targetUrl = ${JSON.stringify(loadTarget)};
            window.history.replaceState(null, '', targetUrl);
            window.dispatchEvent(new CustomEvent('browser-shell:chat-route-replaced', {
              detail: {
                url: targetUrl,
                chatId: ${JSON.stringify(options?.chatId ?? null)}
              }
            }));
            return true;
          })()`,
        )
      } catch (error) {
        console.warn('[browser-shell] in-place URL replacement failed; falling back to loadURL', error)
        return loadAddress(rawValue, { ...options, navigationMode: 'replace' })
      }

      if (!options?.tabId || options.tabId === activeTabId) {
        browserPresentation.publish((prev) => ({
          ...prev,
          currentUrl: isChatRouteTransition ? toUserFacingInternalPageUrl(wc.url) : displayTarget,
          loading: false,
        }))
      }
      refreshTabPresentation({ loading: false }, wc.id)
      scheduleActiveContentViewFocus({
        focusMode: options?.focus,
        reason: 'active-tab-navigation',
        targetTabId: wc.id,
        targetUrl: loadTarget,
      })
      return isChatRouteTransition ? toUserFacingInternalPageUrl(wc.url) : displayTarget
    },
    [activeTabId, browserPresentation, clearAutoLastTabReplacement, getTargetWebContents, initialUrl, loadAddress, newtabPresentationSeed, scheduleActiveContentViewFocus, refreshTabPresentation],
  )

  const reload = React.useCallback((opts?: { bypassCache?: boolean } & BrowserTabActionOptions) => {
    if (isMainOwnedWindow()) {
      void navigateMainWindowTab('reload-or-stop', opts?.tabId, opts?.bypassCache)
        .catch(error => console.error('[main-navigation] Reload rejected', error))
      return
    }
    const wc = getTargetWebContents(opts)
    if (!wc || wc.isDestroyed) return
    if (wc.loading) {
      wc.stop()
      return
    }
    if (opts?.bypassCache) {
      wc.reload({ ignoreCache: true })
    } else {
      wc.reload()
    }
  }, [getTargetWebContents])

  const goBack = React.useCallback((options?: BrowserTabActionOptions) => {
    if (isMainOwnedWindow()) {
      void navigateMainWindowTab('back', options?.tabId)
        .catch(error => console.error('[main-navigation] Back rejected', error))
      return
    }
    const wc = getTargetWebContents(options)
    if (wc && !wc.isDestroyed && wc.canGoBack) wc.goBack()
  }, [getTargetWebContents])

  const goForward = React.useCallback((options?: BrowserTabActionOptions) => {
    if (isMainOwnedWindow()) {
      void navigateMainWindowTab('forward', options?.tabId)
        .catch(error => console.error('[main-navigation] Forward rejected', error))
      return
    }
    const wc = getTargetWebContents(options)
    if (wc && !wc.isDestroyed && wc.canGoForward) wc.goForward()
  }, [getTargetWebContents])

  /**
   * Present an acked warm newtab surface as the new active tab (warm-adopt
   * primary path). Mirrors createTab's synchronous post-open bookkeeping —
   * the native promote appended the tab like a native append create. Warm and
   * cold blank-tab creation share the same durable omnibox-focus intent after
   * native activation, so no timer can steal immediate typing into the guest.
   */
  const adoptWarmNewtabSurfaceNow = React.useCallback((
    handle: WebContentsHandle,
    options: {
      focus?: ActiveGuestFocusMode
      placement?: BrowserShellElectronWebContentsPlacement
    } = {},
  ) => {
    const adoptStartedAtMs = window.performance.now()
    clearAutoLastTabReplacement('tab-created')
    const promoteOutcome = workspaceModel.promoteActiveTab(handle.id, {
      cause: {
        source: 'radius',
        label: 'runtime.adopt-warm-newtab',
      },
      placement: options.placement,
    })
    if (!promoteOutcome) {
      throw new Error('workspace warm promotion is unavailable')
    }
    const result = promoteOutcome.nativeResult
    noteAcceptedNativeTabRevision(result.acceptedRevision)
    noteAcceptedNativeLayoutRevision(result.acceptedLayoutRevision)
    // Fold the promote's authoritative strip order into the accepted native
    // projection so later syncs cannot omit the adopted tab.
    if (acceptNativePromotedOrder(result.ids ?? [], result.acceptedRevision, handle.id) === null) {
      return
    }
    activeTabIdRef.current = handle.id
    const nextLayout = promoteOutcome.snapshot.splits
    tabSlotsRef.current = nextLayout
    activeContentViewRegistry.setActiveCellId(nextLayout.focusedCellId, {
      deferNotificationUntilBound: true,
    })
    const createdTab = tabFromWebContents(
      handle,
      handle.id,
      manager.observedState(handle),
      isLatestWorkspaceTabPinned(handle.id),
      rendererTabDisplayMetadataStore.get(handle.id),
      { allowNativeFallback: false },
    )
    // The native viewport has already switched to the warm surface. Enqueue
    // the accepted identity at normal priority so it can reach the next frame
    // before the background repeat-tab batch; do not force a root flush and
    // do not demote the user-visible mutation to a starvable transition.
    const projectionEnqueueStartedAtMs = window.performance.now()
    stageActiveTabCursor(handle.id)
    foldWorkspaceSplits(nextLayout)
    if (!areTabGroupsEqual(tabGroupsRef.current, promoteOutcome.snapshot.groups)) {
      tabGroupsRef.current = promoteOutcome.snapshot.groups
      foldWorkspaceGroups([...promoteOutcome.snapshot.groups])
    }
    browserPresentation.publish((prev) => browserStateWithProjectedTabs(
      prev,
      projectCreatedTabs(prev.tabs, [{ tab: createdTab, index: result.index }], handle.id),
      handle.id,
    ))
    recordBenchmarkDuration('warmNewtab.adopt.projectionEnqueued', projectionEnqueueStartedAtMs, {
      tabId: handle.id,
    })
    if (options.focus === 'chat-composer') {
      cancelActiveAddressBarForTabLifecycle('warm-newtab-chat-composer')
      scheduleActiveContentViewFocus({
        focusMode: 'chat-composer',
        reason: 'active-tab-create',
        targetTabId: handle.id,
        targetUrl: handle.url,
      })
    } else if (options.focus !== 'preserve') {
      scheduleBlankTabAddressBarFocus(handle.id, { traceId: 'warm-newtab-adopt' })
    }
    recordBenchmarkDuration('warmNewtab.adopt.present', adoptStartedAtMs, {
      activeTabIdAfter: activeTabIdRef.current,
      tabId: handle.id,
    })
  }, [acceptNativePromotedOrder, activeContentViewRegistry, browserPresentation, cancelActiveAddressBarForTabLifecycle, clearAutoLastTabReplacement, foldWorkspaceGroups, foldWorkspaceSplits, isLatestWorkspaceTabPinned, manager, scheduleActiveContentViewFocus, scheduleBlankTabAddressBarFocus, stageActiveTabCursor, workspaceModel, noteAcceptedNativeLayoutRevision, noteAcceptedNativeTabRevision])

  const createTab = React.useCallback(
    async (
      rawValue?: string,
      activate = true,
      options: {
        focus?: ActiveGuestFocusMode
        placement?: BrowserShellElectronWebContentsPlacement
        group?: BrowserShellElectronWebContentsCreateTabGroup
        pinned?: boolean
        expectedRevision?: number
        onTabCreated?: (tabId: number) => void
        tabExtras?: BrowserShellTabExtras
        workspaceGroupId?: string
        cause?: BrowserShellElectronWebContentsCurrentWindowOperationCause
      } = {},
    ) => {
      if (isMainOwnedWindow()) {
        if (options.pinned || options.workspaceGroupId
          || options.group !== undefined && options.group !== null && options.group !== 'none' && typeof options.group !== 'number'
          || options.placement !== undefined && (typeof options.placement !== 'object' || !('after' in options.placement))) {
          throw Error('Tab creation requires a semantic main-session destination')
        }
        const after = options.placement && typeof options.placement === 'object' && 'after' in options.placement
          ? options.placement.after : undefined
        const tabId = await createMainWindowTab(rawValue, { active: activate, focus: options.focus,
          ...(after === undefined ? {} : { afterTabId: typeof after === 'number' ? after : after.id }),
          ...(typeof options.group === 'number' ? { groupId: options.group } : {}),
          expectedRevision: options.expectedRevision, tabExtras: options.tabExtras })
        options.onTabCreated?.(tabId)
        return tabId
      }
      if (!webContentsReady) return null
      const trimmedRawValue = rawValue?.trim() ?? ''
      const isBlankTabCreation = trimmedRawValue.length === 0
      const target = resolveTargetUrl(trimmedRawValue, initialUrl)
      if (!target) return null
      const loadTarget = withCurrentNewtabPresentation(
        resolveInternalPageAlias(target),
        currentNewtabPresentationSeedRef.current,
      )
      // Active newtab creates use the same native model as Cmd+T: the tab is
      // born at the resolved newtab URL with its surface metadata already
      // stamped. Do not route active tabs through the blank prewarm/deferred
      // load path; a missed highlight gate leaves the selected tab blank.
      const isActiveBlankNewtabCreate = activate && isBlankTabCreation
      const nativeLoadTarget = loadTarget
      const baseNewtabMetadata = isActiveBlankNewtabCreate
        ? metadataWithRadiusCoreSurfaceInstanceForInternalPageUrl(undefined, loadTarget)
        : undefined
      const newtabMetadata = options.tabExtras || options.workspaceGroupId
        ? browserShellMetadataWithTabExtras(
            baseNewtabMetadata,
            options.tabExtras,
            false,
            options.workspaceGroupId,
          )
        : baseNewtabMetadata
      const newtabInitialObservedState = isActiveBlankNewtabCreate
        ? {
            url: loadTarget,
            title: DEFAULT_CHAT_CHROME_TITLE,
            loading: false,
            loadProgress: 1,
            canGoBack: false,
            canGoForward: false,
            ...(newtabMetadata !== undefined ? { metadata: newtabMetadata } : {}),
          } satisfies WebContentsObservedState
        : undefined
      clearAutoLastTabReplacement('tab-created')

      const wc = manager.open(nativeLoadTarget, {
        active: activate,
        placement: options.placement,
        group: options.group,
        pinned: options.pinned,
        ...(options.expectedRevision !== undefined ? { expectedRevision: options.expectedRevision } : {}),
        ...(options.cause ? { cause: options.cause } : {}),
        ...(newtabMetadata !== undefined ? { metadata: newtabMetadata } : {}),
        ...(newtabInitialObservedState ? { initialObservedState: newtabInitialObservedState } : {}),
      })
      logTabSelectionDebug('createTab.opened', {
        activate,
        immediateNewtab: isActiveBlankNewtabCreate,
        loadTarget,
        managerIds: manager.list().map((handle) => handle.id),
        nativeLoadTarget,
        pinned: options.pinned ?? false,
        tabId: wc.id,
      })
      if (options.onTabCreated) {
        unstable_batchedUpdates(() => options.onTabCreated?.(wc.id))
      }
      if (activate) {
        activeTabIdRef.current = wc.id
        stageActiveTabCursor(wc.id)
      }
      refreshTabPresentation({}, activate ? wc.id : undefined)
      if (
        activate &&
        isBlankTabCreation &&
        options.focus !== 'chat-composer' &&
        options.focus !== 'preserve'
      ) {
        scheduleBlankTabAddressBarFocus(wc.id)
      }
      if (
        activate &&
        options.focus !== 'preserve' &&
        (!isBlankTabCreation || options.focus === 'chat-composer')
      ) {
        scheduleActiveContentViewFocus({
          focusMode: options.focus,
          reason: 'active-tab-create',
          targetTabId: wc.id,
          targetUrl: loadTarget,
        })
      }
      return wc.id
    },
    [webContentsReady, initialUrl, clearAutoLastTabReplacement, manager, logTabSelectionDebug, refreshTabPresentation, stageActiveTabCursor, scheduleBlankTabAddressBarFocus, scheduleActiveContentViewFocus],
  )

  const createActiveTab = React.useCallback(
    async (
      rawValue?: string,
      options: {
        expectedRevision?: number
        focus?: ActiveGuestFocusMode
        initialComposerFocus?: boolean
        onTabCreated?: (tabId: number) => void
        placement?: BrowserShellElectronWebContentsPlacement
        group?: BrowserShellElectronWebContentsCreateTabGroup
        pinned?: boolean
        tabExtras?: BrowserShellTabExtras
        workspaceGroup?: TabGroup
        workspaceGroupId?: string
      } = {},
    ) => {
      if (!webContentsReady) return null
      const trimmedRawValue = rawValue?.trim() ?? ''
      const isBlankTabCreation = trimmedRawValue.length === 0
      const target = resolveTargetUrl(trimmedRawValue, initialUrl)
      if (!target) return null
      const presentedLoadTarget = withCurrentNewtabPresentation(
        resolveInternalPageAlias(target),
        currentNewtabPresentationSeedRef.current,
      )
      const loadTarget = options.initialComposerFocus
        ? withInitialChatComposerFocus(presentedLoadTarget)
        : presentedLoadTarget
      // Active newtab creates use the same native model as Cmd+T: the tab is
      // born at the resolved newtab URL with its surface metadata already
      // stamped. Do not route active tabs through the blank prewarm/deferred
      // load path; a missed highlight gate leaves the selected tab blank.
      const isActiveBlankNewtabCreate = isBlankTabCreation
      const nativeLoadTarget = loadTarget
      const baseNewtabMetadata = isActiveBlankNewtabCreate
        ? metadataWithRadiusCoreSurfaceInstanceForInternalPageUrl(undefined, loadTarget)
        : undefined
      const newtabMetadata = options.workspaceGroupId
        ? browserShellMetadataWithTabExtras(
            baseNewtabMetadata,
            options.tabExtras,
            false,
            options.workspaceGroupId,
          )
        : baseNewtabMetadata
      const newtabInitialObservedState = isActiveBlankNewtabCreate
        ? {
            url: loadTarget,
            title: DEFAULT_CHAT_CHROME_TITLE,
            loading: false,
            loadProgress: 1,
            canGoBack: false,
            canGoForward: false,
            ...(newtabMetadata !== undefined ? { metadata: newtabMetadata } : {}),
          } satisfies WebContentsObservedState
        : undefined
      clearAutoLastTabReplacement('tab-created')

      const interactionStartedAtMs = window.performance.now()
      const previousActiveTabId = activeTabIdRef.current
      const tabCountBefore = manager.list().length
      const traceId = beginBenchmarkInteractionTrace('tabs.create-active', {
        isBlankTabCreation,
        immediateNewtab: isActiveBlankNewtabCreate,
        previousActiveTabId,
        rawValueProvided: trimmedRawValue.length > 0,
        tabCountBefore,
        nativeLoadTarget,
        targetUrl: loadTarget,
      })
      recordBenchmarkEvent('createActiveTab.start', {
        immediateNewtab: isActiveBlankNewtabCreate,
        isBlankTabCreation,
        nativeLoadTarget,
        previousActiveTabId,
        tabCountBefore,
        targetUrl: loadTarget,
        traceId,
      })
      const managerRequestStartedAtMs = window.performance.now()
      const focusIntent = options.focus === 'preserve' ? null : requestBrowserFocus(
        null,
        isBlankTabCreation && options.focus !== 'chat-composer'
          ? 'address-bar'
          : resolveActiveGuestFocusMode(options.focus, loadTarget) === 'chat-composer' ? 'chat-composer' : 'page',
      )
      const createOutcome = await workspaceModel.createActiveTab(nativeLoadTarget, {
        cause: { source: 'radius', label: 'runtime.create-active-tab', operationId: traceId },
        placement: options.placement,
        group: options.group,
        pinned: options.pinned,
        workspaceGroup: options.workspaceGroup,
        workspaceGroupId: options.workspaceGroupId,
        ...(options.expectedRevision !== undefined ? { expectedRevision: options.expectedRevision } : {}),
        ...(newtabMetadata !== undefined ? { metadata: newtabMetadata } : {}),
        ...(newtabInitialObservedState ? { initialObservedState: newtabInitialObservedState } : {}),
      })
      if (!createOutcome) {
        endBenchmarkInteractionTrace(traceId, { result: 'workspace-create-unavailable' })
        return null
      }
      const result = createOutcome.nativeResult
      recordBenchmarkDuration('createActiveTab.managerRequest', managerRequestStartedAtMs, {
        acceptedLayoutRevision: result.acceptedLayoutRevision,
        acceptedRevision: result.acceptedRevision,
        immediateNewtab: isActiveBlankNewtabCreate,
        forkTiming: result.timing,
        nativeLoadTarget,
        snapshotDeferred: result.snapshotDeferred === true,
        tabCountAfterNative: result.ids?.length ?? result.snapshot?.ids.length ?? manager.list().length,
        targetUrl: loadTarget,
        traceId,
      })
      const wc = manager.list().find((handle) => handle.id === createOutcome.tabId) ?? null
      if (!wc) {
        throw new Error('workspace active create did not attach its renderer handle')
      }
      const orderedTabIds = createOutcome.snapshot.orderedTabIds
      logTabSelectionDebug('createActiveTab.opened', {
        immediateNewtab: isActiveBlankNewtabCreate,
        loadTarget,
        managerIds: manager.list().map((handle) => handle.id),
        nativeLoadTarget,
        pinned: options.pinned ?? false,
        snapshotDeferred: result.snapshotDeferred === true,
        tabId: wc.id,
      })

      activeTabIdRef.current = wc.id
      const nextLayout = benchmarkTime('createActiveTab.layoutProjection', () => {
        return createOutcome.snapshot.splits
      }, {
        orderedTabCount: orderedTabIds.length,
        snapshotDeferred: result.snapshotDeferred === true,
        tabId: wc.id,
        traceId,
      })
      tabSlotsRef.current = nextLayout
      noteAcceptedNativeTabRevision(
        result.acceptedRevision,
        result.snapshot?.revision ?? 0,
      )
      noteAcceptedNativeLayoutRevision(
        result.acceptedLayoutRevision,
        result.snapshot?.layoutRevision ?? 0,
      )
      activeContentViewRegistry.setActiveCellId(nextLayout.focusedCellId)
      const snapshotStatesById = result.snapshot
        ? new Map(result.snapshot.states.map((state) => [state.id, state]))
        : new Map<number, ElectronWebContentsObservedState & { id: number }>()
      const createdTab = tabFromWebContents(
        wc,
        wc.id,
        manager.observedState(wc) ?? snapshotStatesById.get(wc.id),
        isLatestWorkspaceTabPinned(wc.id),
        rendererTabDisplayMetadataStore.get(wc.id),
        { allowNativeFallback: false },
      )

      const reactCommitStartedAtMs = window.performance.now()
      unstable_batchedUpdates(() => {
        options.onTabCreated?.(wc.id)
        stageActiveTabCursor(wc.id)
        foldWorkspaceSplits(nextLayout)
        if (!areTabGroupsEqual(tabGroupsRef.current, createOutcome.snapshot.groups)) {
          tabGroupsRef.current = createOutcome.snapshot.groups
          foldWorkspaceGroups([...createOutcome.snapshot.groups])
        }
        browserPresentation.publish((prev) => {
          return benchmarkTime(
            'createActiveTab.browserPresentation.reducer',
            () => {
              // Clear active/highlighted on every other tab, not just the
              // pre-await active tab: a switchTab committing while the create
              // request was in flight can leave a different tab active.
              const nextTabs = prev.tabs
                .filter((tab) => tab.tabId !== wc.id)
                .map((tab) => (
                  tab.active || tab.highlighted
                    ? { ...tab, active: false, highlighted: false }
                    : tab
                ))
              const nativeInsertIndex = typeof result.index === 'number' && result.index >= 0
                ? result.index
                : orderedTabIds.indexOf(wc.id)
              const insertIndex = nativeInsertIndex >= 0
                ? Math.max(0, Math.min(nextTabs.length, nativeInsertIndex))
                : nextTabs.length
              nextTabs.splice(insertIndex, 0, createdTab)

              const next = {
                ...prev,
                ready: nextTabs.length > 0,
                loading: createdTab.loading,
                loadProgress: createdTab.loadProgress,
                canGoBack: createdTab.canGoBack,
                canGoForward: createdTab.canGoForward,
                devToolsOpened: createdTab.devToolsOpened,
                tabs: nextTabs,
                currentUrl: createdTab.url || prev.currentUrl,
                title: createdTab.title || prev.title,
              }
              return browserStatesEqual(prev, next) ? prev : next
            },
            { tabId: wc.id, tabCount: orderedTabIds.length, traceId },
          )
        })
      })
      recordBenchmarkDuration('createActiveTab.reactStateEnqueue', reactCommitStartedAtMs, {
        orderedTabCount: orderedTabIds.length,
        tabId: wc.id,
        traceId,
      })
      window.queueMicrotask(() => {
        recordBenchmarkDuration('createActiveTab.microtaskAfterStateEnqueue', reactCommitStartedAtMs, {
          orderedTabCount: orderedTabIds.length,
          tabId: wc.id,
          traceId,
        })
      })
      window.requestAnimationFrame(() => {
        recordBenchmarkDuration('createActiveTab.nextAnimationFrameAfterStateEnqueue', reactCommitStartedAtMs, {
          orderedTabCount: orderedTabIds.length,
          tabId: wc.id,
          traceId,
        })
      })
      scheduleDeferredTabPresentationRefresh(BACKGROUND_MANAGER_SNAPSHOT_SYNC_MS, {
        reason: 'create-active-tab-native-snapshot',
        syncNativeHighlight: false,
      })
      recordBenchmarkEvent('createActiveTab.deferredSyncScheduled', {
        delayMs: BACKGROUND_MANAGER_SNAPSHOT_SYNC_MS,
        tabId: wc.id,
        traceId,
      })
      if (
        focusIntent && isCurrentBrowserFocusIntent(focusIntent) &&
        isBlankTabCreation &&
        options.focus !== 'chat-composer' &&
        options.focus !== 'preserve'
      ) {
        scheduleBlankTabAddressBarFocus(wc.id, { traceId })
        recordBenchmarkEvent('createActiveTab.focusScheduled', {
          focusTarget: 'address-bar',
          tabId: wc.id,
          traceId,
        })
      } else if (focusIntent && isCurrentBrowserFocusIntent(focusIntent)) {
        scheduleActiveContentViewFocus({
          focusMode: options.focus,
          reason: 'active-tab-create',
          targetTabId: wc.id,
          targetUrl: loadTarget,
        })
        recordBenchmarkEvent('createActiveTab.focusScheduled', {
          focusTarget: options.focus === 'chat-composer' ? 'chat-composer' : 'content-view',
          tabId: wc.id,
          targetUrl: loadTarget,
          traceId,
        })
      }
      recordBenchmarkDuration('createActiveTab.total', interactionStartedAtMs, {
        orderedTabCount: orderedTabIds.length,
        snapshotDeferred: result.snapshotDeferred === true,
        tabId: wc.id,
        traceId,
      })
      endBenchmarkInteractionTrace(traceId, {
        orderedTabCount: orderedTabIds.length,
        snapshotDeferred: result.snapshotDeferred === true,
        tabId: wc.id,
      })
      return wc.id
    },
    [webContentsReady, initialUrl, clearAutoLastTabReplacement, manager, workspaceModel, logTabSelectionDebug, activeContentViewRegistry, browserPresentation, isLatestWorkspaceTabPinned, scheduleDeferredTabPresentationRefresh, stageActiveTabCursor, foldWorkspaceSplits, foldWorkspaceGroups, scheduleBlankTabAddressBarFocus, scheduleActiveContentViewFocus, noteAcceptedNativeLayoutRevision, noteAcceptedNativeTabRevision],
  )

  const createOrAdoptActiveTab = React.useCallback(
    async (
      rawValue?: string,
      options: {
        focus?: ActiveGuestFocusMode
        placement?: BrowserShellElectronWebContentsPlacement
        source?: string
        onAccepted?: () => void
        onOutcome?: (outcome: ActiveTabOpenOutcome) => void
      } = {},
    ): Promise<{ outcome: ActiveTabOpenOutcome; tabId: number | null }> => {
      const isBlankTabCreation = (rawValue?.trim() ?? '').length === 0
      const keeper = isBlankTabCreation ? warmNewtabKeeperRef.current : null
      let accepted = false
      const acceptOwnership = () => {
        if (accepted) return
        accepted = true
        options.onAccepted?.()
      }
      recordBenchmarkEvent('warmNewtab.createOrAdopt.start', {
        keeperReady: keeper?.isReady() === true,
        source: options.source ?? 'runtime',
      })

      if (keeper) {
        try {
          if (await keeper.adopt({
            onReserved: acceptOwnership,
            adoptSurface: (handle) => adoptWarmNewtabSurfaceNow(handle, {
              focus: options.focus,
              placement: options.placement,
            }),
          })) {
            const tabId = activeTabIdRef.current
            options.onOutcome?.('adopted')
            recordBenchmarkEvent('warmNewtab.createOrAdopt.complete', {
              outcome: 'adopted',
              source: options.source ?? 'runtime',
              tabId,
            })
            return { outcome: 'adopted', tabId }
          }
        } catch (error) {
          console.warn('[browser-shell] warm newtab adopt threw; using cold path', error)
        }
      }

      // Announce the cold-path decision before awaiting native creation. The
      // main-process Cmd+T safety timer must stand down once renderer fallback
      // has begun, even if WebContents creation itself is temporarily slow.
      acceptOwnership()
      const tabId = await createActiveTab(rawValue, {
        focus: options.focus,
        placement: options.placement,
      })
      options.onOutcome?.('created')
      recordBenchmarkEvent('warmNewtab.createOrAdopt.complete', {
        outcome: 'created',
        source: options.source ?? 'runtime',
        tabId,
      })
      return { outcome: 'created', tabId }
    },
    [adoptWarmNewtabSurfaceNow, createActiveTab],
  )

  // Warm newtab surface keeper (blank-newtab primary path): one hidden, detached,
  // already-navigated + painted chat surface per window, adopted on the
  // first request of a burst via the reset-identity handshake. Latest-ref the
  // volatile callbacks so the keeper's lifetime is the runtime's, not any
  // callback identity's.
  const warmNewtabDepsRef = React.useRef({ adoptWarmNewtabSurfaceNow })
  warmNewtabDepsRef.current = { adoptWarmNewtabSurfaceNow }
  React.useEffect(() => {
    // Managed windows own the keeper in main. Adapter unmount/reload must not
    // destroy a hidden native surface or revoke its generation/readiness.
    if (isMainOwnedWindow()) return
    if (!enabled || !webContentsReady || !newtabPresentationSeed) return
    const warmSurfaceApi = window.browserShell?.warmNewtabSurface
    if (!warmSurfaceApi) return
    warmSurfaceApi.notifyAvailability?.({
      ready: false,
      presentationSeed: newtabPresentationSeed,
    })
    if (warmSurfaceApi.isDisabled?.()) return
    if (typeof window.webContents?.promoteDetachedTab !== 'function') return
    // Only the radius-core chat surface participates: the handshake resets a
    // stateful chat app, so shells whose newtab target is anything else
    // keep the cold path.
    const newtabTarget = withCurrentNewtabPresentation(
      resolveInternalPageAlias(initialUrl || ''),
      newtabPresentationSeed,
    )
    if (parseRadiusCoreSurfaceUrl(newtabTarget)?.surfaceName !== 'chat') return

    const keeper = new WarmNewtabSurfaceKeeper<WarmNewtabRuntimeHandle>({
      createSurface: () => manager.createDetachedWarmNewtabSurface(newtabTarget) as WarmNewtabRuntimeHandle,
      adoptSurface: (handle) => warmNewtabDepsRef.current.adoptWarmNewtabSurfaceNow(handle),
      installHostBridge: (handle) => installRadiusCoreSurfaceHostApiBridge(
        handle as Parameters<typeof installRadiusCoreSurfaceHostApiBridge>[0],
      ),
      presentationGeneration: newtabPresentationSeed.generation,
      onAvailabilityChanged: (ready, webContentsId) => {
        warmSurfaceApi.notifyAvailability?.({
          ready,
          ...(ready && webContentsId ? { webContentsId } : {}),
          presentationSeed: newtabPresentationSeed,
        })
        recordBenchmarkEvent('warmNewtab.availability.changed', { ready, webContentsId })
      },
    })
    warmNewtabKeeperRef.current = keeper
    keeper.ensureWarmSurface()
    const unsubscribeBurstStarted = warmSurfaceApi.onBurstStarted?.((payload) => {
      const requestId = payload?.requestId ?? ''
      keeper.holdRefill(requestId)
      recordBenchmarkEvent('warmNewtab.burstStarted', {
        requestId: requestId || null,
      })
    })
    const unsubscribePromotionRejected = warmSurfaceApi.onPromotionRejected?.((payload) => {
      const webContentsId = Number(payload?.webContentsId)
      if (!Number.isInteger(webContentsId) || webContentsId <= 0) return
      const rejected = keeper.rejectPromotedSurface(webContentsId)
      recordBenchmarkEvent('warmNewtab.promotionRejected', {
        rejected,
        webContentsId,
      })
    })
    const unsubscribeBurstSettled = warmSurfaceApi.onBurstSettled?.((payload) => {
      const requestId = payload?.requestId ?? ''
      keeper.releaseRefill(requestId)
      recordBenchmarkEvent('warmNewtab.burstSettled', {
        requestId: requestId || null,
      })
    })
    return () => {
      unsubscribeBurstStarted?.()
      unsubscribePromotionRejected?.()
      unsubscribeBurstSettled?.()
      if (warmNewtabKeeperRef.current === keeper) {
        warmNewtabKeeperRef.current = null
      }
      keeper.dispose()
      warmSurfaceApi.notifyAvailability?.({
        ready: false,
        presentationSeed: newtabPresentationSeed,
      })
    }
  }, [enabled, initialUrl, manager, newtabPresentationSeed, webContentsReady])

  const reconcileActivatedSlotHandles = React.useCallback((accepted: WorkspaceSnapshot): boolean => (
    reconcileNativeActivationHandles(manager.list(), {
      ids: accepted.orderedTabIds,
      activeTabId: accepted.activeTabId,
      layout: accepted.splits,
      revision: accepted.nativeRevision,
      layoutRevision: accepted.nativeLayoutRevision,
    }, () => getWebContentsNamespace().getCurrentWindowSnapshot(), snapshot => {
      reconcileNativeWindowHandles(snapshot.ids, snapshot)
    })
  ), [manager, reconcileNativeWindowHandles])

  const switchTab = React.useCallback(
    async (tabId: number, options: BrowserTabSelectionOptions = {}) => {
      if (isMainOwnedWindow()) {
        await selectMainWindowTab({ kind: 'tab', tabId,
          ...(options.focusedCellId ? { cellId: options.focusedCellId } : {}) }, options.focus)
        return
      }
      const switchStartedAtMs = window.performance.now()
      let handles = manager.list()
      let targetHandle = handles.find((wc) => wc.id === tabId) ?? null
      const requestedFocusedCellId = options.focusedCellId ?? null
      recordBenchmarkEvent('switchTab.start', {
        focusedCellId: requestedFocusedCellId,
        tabId,
        tabCount: handles.length,
      })
      logTabSelectionDebug('switchTab.start', {
        focusedCellId: requestedFocusedCellId,
        handleIds: handles.map((handle) => handle.id),
        tabId,
      })
      const nativeState = readAcceptedNativeProjection().statesById.get(tabId)
      // A switch target needs the native materialize compatibility endpoint
      // when the renderer has no handle yet OR when an older snapshot reports
      // an unmaterialized tab: the viewport bind and per-tab event channel
      // both need a live holder. materializeTab is idempotent for already-live
      // holders.
      if (!targetHandle || nativeState?.materialized === false) {
        if (
          (targetHandle || nativeState) &&
          typeof getWebContentsNamespace().materializeTab === 'function'
        ) {
          const materializeStartedAtMs = window.performance.now()
          const materialized = getWebContentsNamespace().materializeTab(tabId)
          recordBenchmarkDuration('switchTab.materializeTab', materializeStartedAtMs, {
            acceptedRevision: materialized.acceptedRevision,
            success: materialized.success,
            tabId,
          })
          if (materialized.success && materialized.handle && !materialized.handle.isDestroyed) {
            if (!manager.has(materialized.handle)) {
              manager.adopt(materialized.handle)
            }
            reconcileNativeWindowHandles(materialized.snapshot.ids, materialized.snapshot)
            handles = manager.list()
            targetHandle = handles.find((wc) => wc.id === tabId) ?? materialized.handle
          }
        }
        if (!targetHandle) {
          recordBenchmarkDuration('switchTab.missing', switchStartedAtMs, {
            hadNativeSnapshotState: Boolean(nativeState),
            tabCount: handles.length,
            tabId,
          })
          return
        }
      }
      // Liveness self-heal: per-tab holder events (title/url updates, omnibox
      // session results) only flow over a WebContentsClient pipe this renderer
      // established. Tabs created by the main process (Cmd+T burst, restore)
      // or materialized after their handle was adopted can miss that binding;
      // a switch is the natural recovery point, converting any residual
      // binding race into a one-switch recovery instead of a permanently
      // event-dead tab. No-ops when the pipe is already live.
      ensureTabEventClientBinding(targetHandle)
      if (
        activeTabIdRef.current === tabId &&
        (requestedFocusedCellId === null || tabSlotsRef.current.focusedCellId === requestedFocusedCellId)
      ) {
        if (!reconcileActivatedSlotHandles(workspaceModel.getLatest())) return
        // Native activation may already have published this tab before the
        // command reaches us. Selection equality is not keyboard ownership.
        scheduleActiveContentViewFocus({
          focusMode: options.focus,
          reason: 'tab-switch',
          targetTabId: tabId,
          targetUrl: targetHandle.url,
        })
        recordBenchmarkDuration('switchTab.noopActive', switchStartedAtMs, {
          focusedCellId: requestedFocusedCellId,
          forceFocus: options.forceFocus === true,
          tabId,
          tabCount: handles.length,
        })
        return
      }
      const activationStartedAtMs = window.performance.now()
      const activationOutcome = workspaceModel.activateTab(tabId, {
        focusedCellId: requestedFocusedCellId,
        cause: { source: 'radius', label: 'runtime.switch-tab' },
      })
      const activation = activationOutcome?.nativeResult
      recordBenchmarkDuration('switchTab.nativeActivation', activationStartedAtMs, {
        activeTabId: activation?.activeTabId ?? null,
        acceptedRevision: activation?.acceptedRevision ?? null,
        success: activation?.success === true,
        tabId,
      })
      if (!activation?.success || !activationOutcome) {
        console.warn('[browser-shell] failed to activate native tab', {
          error: activation?.error,
          tabId,
        })
        return
      }
      if (activation.activeTabId !== tabId) {
        console.warn('[browser-shell] native activation acknowledged the wrong tab', {
          acknowledgedTabId: activation.activeTabId,
          tabId,
        })
        return
      }
      if (!reconcileActivatedSlotHandles(activationOutcome.snapshot)) return
      noteAcceptedNativeTabRevision(activation.acceptedRevision)
      noteAcceptedNativeLayoutRevision(activation.acceptedLayoutRevision)
      const nextLayout = benchmarkTime('switchTab.foldWorkspaceSplits.reducer', () => {
        return activationOutcome.snapshot.splits
      }, {
        focusedCellId: requestedFocusedCellId,
        tabId,
        tabCount: handles.length,
      })
      activeTabIdRef.current = tabId
      tabSlotsRef.current = nextLayout
      logTabSelectionDebug('switchTab.commit-react-state', {
        focusedCellId: nextLayout.focusedCellId,
        nextLayout: summarizeTabSlotsForFlickerDebug(nextLayout),
        tabId,
      })
      const projectedActiveTab = tabFromWebContents(
        targetHandle,
        tabId,
        manager.observedState(targetHandle),
        isLatestWorkspaceTabPinned(tabId),
        rendererTabDisplayMetadataStore.get(tabId),
        // Project with the last-known cached history instead of two sync
        // GetNavigationHistory mojo reads; the zero-delay refresh scheduled
        // below re-reads native history and patches the projection before
        // the tab-session save debounce fires.
        {
          suppliedNavigationHistory: {
            snapshot: rendererTabContentRuntimeService.getBrowserNavigationHistory(
              tabContentRuntimeOwner,
              tabId,
            ),
          },
        },
      )
      const projectedBrowserState = browserStateWithProjectedActiveTab(
        browserPresentation.getLatest(),
        projectedActiveTab,
      )
      // Native activation can publish its committed snapshot before React
      // renders this optimistic projection. Keep the synchronous comparison
      // ref aligned so that confirmation is folded as an unchanged revision
      // instead of scheduling a duplicate full tab/content-view commit.
      browserPresentation.stage(projectedBrowserState)
      unstable_batchedUpdates(() => {
        activeContentViewRegistry.setActiveCellId(nextLayout.focusedCellId, {
          deferNotificationUntilBound: true,
        })
        benchmarkTime('switchTab.stageActiveTabCursor', () => {
          stageActiveTabCursor(tabId)
        }, { tabId, tabCount: handles.length })
        foldWorkspaceSplits(nextLayout)
        browserPresentation.publishLatest()
      })
      // Native activation focuses the corresponding layout cell through
      // FocusTabLayoutForEmbedder and publishes that revision through the
      // layout observer. Writing the same layout here would create a second
      // native commit and another renderer update for one logical switch.
      scheduleActiveTabNavigationHistoryRefresh(targetHandle, tabId)
      scheduleActiveContentViewFocus({
        focusMode: options.focus,
        reason: 'tab-switch',
        targetTabId: tabId,
        targetUrl: targetHandle.url,
      })
      recordBenchmarkDuration('switchTab.total', switchStartedAtMs, {
        focusedCellId: requestedFocusedCellId,
        tabId,
        tabCount: handles.length,
      })
    },
    [manager, logTabSelectionDebug, workspaceModel, browserPresentation, isLatestWorkspaceTabPinned, scheduleActiveTabNavigationHistoryRefresh, scheduleActiveContentViewFocus, reconcileNativeWindowHandles, reconcileActivatedSlotHandles, activeContentViewRegistry, foldWorkspaceSplits, stageActiveTabCursor, readAcceptedNativeProjection, noteAcceptedNativeLayoutRevision, noteAcceptedNativeTabRevision, tabContentRuntimeOwner],
  )

  const commitTabSlotActivation = React.useCallback((
    activationOutcome: WorkspaceAdjacentActivationOutcome | WorkspaceTabSlotActivationOutcome | null,
    switchStartedAtMs: number,
    benchmarkPrefix: 'switchAdjacentTabSlot' | 'switchIndexedTabSlot',
    focusReason: ActiveGuestFocusReason,
    detail: Record<string, unknown>,
  ) => {
    const activation = activationOutcome?.nativeResult
    recordBenchmarkDuration(`${benchmarkPrefix}.nativeActivation`, switchStartedAtMs, {
      activeTabId: activation?.activeTabId ?? null,
      acceptedRevision: activation?.acceptedRevision ?? null,
      changed: activation?.changed === true,
      ...detail,
      focusedCellId: activation?.focusedCellId ?? null,
      success: activation?.success === true,
    })
    if (!activation?.success || activation.activeTabId === null || !activationOutcome) {
      console.warn('[browser-shell] failed to activate native tab slot', {
        ...detail,
        error: activation?.error,
      })
      return
    }

    if (!reconcileActivatedSlotHandles(activationOutcome.snapshot)) return
    const tabId = activation.activeTabId
    const targetHandle = activation.handle
      ?? manager.list().find((handle) => handle.id === tabId)
      ?? null
    if (!targetHandle || targetHandle.isDestroyed) {
      console.warn('[browser-shell] native tab slot activation returned an unavailable tab', {
        ...detail,
        tabId,
      })
      return
    }
    ensureTabEventClientBinding(targetHandle)
    noteAcceptedNativeTabRevision(activation.acceptedRevision)
    noteAcceptedNativeLayoutRevision(activation.acceptedLayoutRevision)

    const requestedCellId = activation.focusedCellId
    const nextLayout = benchmarkTime(`${benchmarkPrefix}.foldWorkspaceSplits.reducer`, () => {
      return activationOutcome.snapshot.splits
    }, {
      ...detail,
      focusedCellId: requestedCellId,
      tabId,
      tabCount: manager.list().length,
    })
    activeTabIdRef.current = tabId
    tabSlotsRef.current = nextLayout

    const projectedActiveTab = tabFromWebContents(
      targetHandle,
      tabId,
      manager.observedState(targetHandle),
      isLatestWorkspaceTabPinned(tabId),
      rendererTabDisplayMetadataStore.get(tabId),
      {
        suppliedNavigationHistory: {
          snapshot: rendererTabContentRuntimeService.getBrowserNavigationHistory(
            tabContentRuntimeOwner,
            tabId,
          ),
        },
      },
    )
    const projectedBrowserState = browserStateWithProjectedActiveTab(
      browserPresentation.getLatest(),
      projectedActiveTab,
    )
    browserPresentation.stage(projectedBrowserState)
    unstable_batchedUpdates(() => {
      activeContentViewRegistry.setActiveCellId(nextLayout.focusedCellId, {
        deferNotificationUntilBound: true,
      })
      stageActiveTabCursor(tabId)
      foldWorkspaceSplits(nextLayout)
      browserPresentation.publishLatest()
    })
    scheduleActiveTabNavigationHistoryRefresh(targetHandle, tabId)
    scheduleActiveContentViewFocus({
      reason: focusReason,
      targetTabId: tabId,
      targetUrl: targetHandle.url,
    })
    recordBenchmarkDuration(`${benchmarkPrefix}.total`, switchStartedAtMs, {
      ...detail,
      focusedCellId: nextLayout.focusedCellId,
      tabId,
      tabCount: manager.list().length,
    })
  }, [manager, browserPresentation, isLatestWorkspaceTabPinned, scheduleActiveTabNavigationHistoryRefresh, scheduleActiveContentViewFocus, activeContentViewRegistry, stageActiveTabCursor, foldWorkspaceSplits, noteAcceptedNativeLayoutRevision, noteAcceptedNativeTabRevision, reconcileActivatedSlotHandles, tabContentRuntimeOwner])

  const switchToAdjacentTabSlot = React.useCallback((direction: -1 | 1) => {
    if (isMainOwnedWindow()) {
      void selectMainWindowTab({ kind: direction < 0 ? 'previous' : 'next' })
        .catch(error => console.warn('[browser-shell] Main slot selection failed', error))
      return
    }
    const switchStartedAtMs = window.performance.now()
    const activationOutcome = workspaceModel.activateAdjacentTabSlot(
      direction < 0 ? 'previous' : 'next',
    )
    commitTabSlotActivation(
      activationOutcome,
      switchStartedAtMs,
      'switchAdjacentTabSlot',
      'adjacent-slot-switch',
      { direction },
    )
  }, [commitTabSlotActivation, workspaceModel])

  const switchToTabSlot = React.useCallback((target: number | 'last') => {
    if (isMainOwnedWindow()) {
      void selectMainWindowTab(target === 'last' ? { kind: 'last' } : { kind: 'index', index: target })
        .catch(error => console.warn('[browser-shell] Main slot selection failed', error))
      return
    }
    const switchStartedAtMs = window.performance.now()
    const activationOutcome = workspaceModel.activateTabSlot(target)
    commitTabSlotActivation(
      activationOutcome,
      switchStartedAtMs,
      'switchIndexedTabSlot',
      'indexed-slot-switch',
      { target },
    )
  }, [commitTabSlotActivation, workspaceModel])


  const restoreRecentlyClosedEntry = React.useCallback(
    (target?: { id: string; type?: BrowserShellRecentlyClosedEntryType }): Promise<boolean> => (
      rendererTabContentRuntimeService.restoreRecentlyClosedEntry(target)
    ),
    [],
  )

  const restoreLastRecentlyClosedEntry = React.useCallback(
    (): Promise<boolean> => rendererTabContentRuntimeService.restoreLastRecentlyClosedEntry(),
    [],
  )

  const presentAcceptedClose = React.useCallback((
    previousGroups: readonly TabGroup[],
    nextGroups: readonly TabGroup[],
    closedTabIds: readonly number[],
  ) => {
    const nextGroupIds = new Set(nextGroups.map((group) => group.id))
    presentAcceptedSidebarTabClose({
      activeTabId: activeTabIdRef.current,
      closedTabIds,
      removedGroupIds: previousGroups
        .filter((group) => !nextGroupIds.has(group.id))
        .map((group) => group.id),
    })
  }, [])

  const hasRecentlyClosedEntry = React.useCallback(
    (): Promise<boolean> => rendererTabContentRuntimeService.hasRecentlyClosedEntry(),
    [],
  )

  const getRecentlyClosedEntryType = React.useCallback(
    (): Promise<BrowserShellRecentlyClosedEntryType | null> => (
      rendererTabContentRuntimeService.getRecentlyClosedEntryType()
    ),
    [],
  )

  const adoptNativeCloseSnapshot = React.useCallback(
    (
      result: BrowserShellElectronWebContentsCloseTabsResult,
      options: {
        activeTabId?: number | null
        reason?: string
        workspaceSnapshot?: WorkspaceSnapshot
      } = {},
    ): number | null => {
      const snapshot = result.snapshot

      const authoritativeIds = options.workspaceSnapshot?.orderedTabIds ?? result.ids ?? snapshot?.ids ?? null
      if (result.closedTabIds.length > 0 && !authoritativeIds) {
        console.error('[browser-shell] rejected native close acknowledgement without authoritative order', {
          closedTabIds: result.closedTabIds,
          reason: options.reason ?? 'native-close-snapshot',
        })
        return activeTabIdRef.current
      }
      if (!authoritativeIds) return activeTabIdRef.current
      const acceptedCloseProjection = acceptNativeCloseProjection({
        closedTabIds: result.closedTabIds,
        ids: authoritativeIds,
        revision: Math.max(result.acceptedRevision, snapshot?.revision ?? 0),
        ...(snapshot ? { states: snapshot.states } : {}),
      })
      if (!acceptedCloseProjection) return activeTabIdRef.current
      const localSurvivorIds = authoritativeIds
      const previousActiveTabId = activeTabIdRef.current
      const localSurvivorIdSet = new Set(localSurvivorIds)
      const currentActiveStillOpen = activeTabIdRef.current !== null &&
          localSurvivorIdSet.has(activeTabIdRef.current)
        ? activeTabIdRef.current
        : null
      const requestedActiveTabId = options.workspaceSnapshot
        ? options.workspaceSnapshot.activeTabId
        : options.activeTabId !== undefined
        ? options.activeTabId
        : result.activeTabId ??
          (snapshot
            ? activeTabIdFromNativeSnapshot(snapshot, getFocusedLeaf(tabSlotsRef.current)?.tabId ?? null)
            : null) ??
          currentActiveStillOpen ??
          localSurvivorIds[0] ?? null
      const nextActiveTabId = requestedActiveTabId !== null && localSurvivorIdSet.has(requestedActiveTabId)
        ? requestedActiveTabId
        : localSurvivorIds[0] ?? null
      const activeProjectionChanged = activeTabIdRef.current !== nextActiveTabId
      activeTabIdRef.current = nextActiveTabId
      noteAcceptedNativeTabRevision(
        result.acceptedRevision,
        snapshot?.revision ?? 0,
      )
      noteAcceptedNativeLayoutRevision(
        result.acceptedLayoutRevision,
        snapshot?.layoutRevision ?? 0,
      )
      const projectedLayout = options.workspaceSnapshot?.splits ??
        closeTabsPreservingActiveSlotIdentity(
          tabSlotsRef.current,
          result.closedTabIds,
          localSurvivorIds,
          nextActiveTabId,
        )
      const nextLayout = tabSlotsStateEqual(tabSlotsRef.current, projectedLayout)
        ? tabSlotsRef.current
        : projectedLayout
      const layoutProjectionChanged = nextLayout !== tabSlotsRef.current
      tabSlotsRef.current = nextLayout
      if (!options.workspaceSnapshot) {
        workspaceModelRef.current?.foldNativeCommit({
          revision: Math.max(result.acceptedRevision, snapshot?.revision ?? 0),
          layoutRevision: Math.max(result.acceptedLayoutRevision, snapshot?.layoutRevision ?? 0),
          ids: authoritativeIds,
          ...(snapshot ? { statesById: acceptedCloseProjection.statesById } : {}),
          activeTabId: nextActiveTabId,
        }, { splits: nextLayout })
      }
      const currentBrowserState = browserPresentation.getLatest()
      const projectedBrowserState = browserStateWithProjectedTabs(
        currentBrowserState,
        projectClosedTabs(currentBrowserState.tabs, result.closedTabIds, nextActiveTabId),
        nextActiveTabId,
      )
      browserPresentation.stage(projectedBrowserState)
      unstable_batchedUpdates(() => {
        activeContentViewRegistry.setActiveCellId(nextLayout.focusedCellId, {
          deferNotificationUntilBound: true,
        })
        if (activeProjectionChanged) stageActiveTabCursor(nextActiveTabId)
        if (layoutProjectionChanged) foldWorkspaceSplits(nextLayout)
        browserPresentation.publishLatest()
      })
      logTabSelectionDebug('adoptNativeCloseSnapshot.resolve-active', {
        chosenActiveTabId: nextActiveTabId,
        currentActiveStillOpen,
        optionsActiveTabId: options.activeTabId ?? null,
        reason: options.reason ?? 'native-close-snapshot',
        resultActiveTabId: result.activeTabId ?? null,
        snapshotHighlightedCount: snapshot
          ? snapshot.states.filter((state) => state.highlighted === true).length
          : null,
      })
      if (shouldFocusCloseSuccessor({
        closedTabIds: result.closedTabIds,
        previousActiveTabId,
        nextActiveTabId,
        focusIntent: getBrowserFocusIntent(),
      })) {
        const successor = managerRef.current?.list().find((handle) => handle.id === nextActiveTabId)
        if (successor && !successor.isDestroyed) {
          scheduleActiveContentViewFocus({
            reason: 'active-tab-close',
            targetTabId: successor.id,
            targetUrl: successor.url,
          })
        }
      }
      return nextActiveTabId
    },
    [acceptNativeCloseProjection, browserPresentation, logTabSelectionDebug, activeContentViewRegistry, stageActiveTabCursor, foldWorkspaceSplits, noteAcceptedNativeLayoutRevision, noteAcceptedNativeTabRevision, scheduleActiveContentViewFocus],
  )

  const scheduleGroupedTabFocus = React.useCallback((request: {
    intent: BrowserFocusIntent
    focusMode?: ActiveGuestFocusMode
    targetTabId: number
    targetUrl: string | null
  }) => {
    if (
      !isCurrentBrowserFocusIntent(request.intent) ||
      activeTabIdRef.current !== request.targetTabId
    ) return
    cancelActiveAddressBarForTabLifecycle('grouped-tab-stable-focus')
    activeContentViewRegistry.setActiveCellId(tabSlotsRef.current.focusedCellId, {
      deferNotificationUntilBound: true,
    })
    if (!isCurrentBrowserFocusIntent(request.intent)) return
    const focusMode = resolveActiveGuestFocusMode(request.focusMode, request.targetUrl)
    if (focusMode === 'chat-composer') {
      createdChatFocusAwaitingObservedUrlRef.current.add(request.targetTabId)
    }
    scheduleActiveContentViewFocus({
      focusMode,
      reason: 'active-tab-create',
      targetCellId: null,
      targetTabId: request.targetTabId,
      targetUrl: request.targetUrl,
    })
  }, [activeContentViewRegistry, cancelActiveAddressBarForTabLifecycle, scheduleActiveContentViewFocus])


  const requestCloseTab = React.useCallback(async (tabId: number): Promise<ElectronWebContentsCloseResult> => {
    if (!isMainOwnedWindow()) return rendererTabCloseService.requestCloseTab(tabId)
    return closeMainWindowTab(tabId)
  }, [])

  const closeTab = React.useCallback(async (tabId: number): Promise<boolean> =>
    (await requestCloseTab(tabId)).closed, [requestCloseTab])

  const closeActiveTab = React.useCallback(async (): Promise<boolean> => {
    if (isMainOwnedWindow()) {
      try {
        const result = await getMainWindowClient().execute({ type: 'close-active' }) as { closed?: unknown } | null
        if (typeof result?.closed !== 'boolean') throw Error('Invalid main-owned close receipt')
        if (result.closed) cancelActiveAddressBarForTabLifecycle('close-active-tab')
        return result.closed
      } catch (error) {
        console.warn('[browser-shell] failed to close active native tab', error)
        return false
      }
    }
    const interactionStartedAtMs = window.performance.now()
    const tabsBeforeClose = manager.list()
    const traceId = beginBenchmarkInteractionTrace('tabs.close-active', {
      activeTabId: activeTabIdRef.current,
      tabCountBefore: tabsBeforeClose.length,
    })
    const preflightStartedAtMs = window.performance.now()
    const refreshedTabsBeforeClose = manager.list()
    const closeTarget = resolveCloseActiveTabTarget(refreshedTabsBeforeClose)
    recordBenchmarkDuration('closeActiveTab.localPreflight', preflightStartedAtMs, {
      activeContentViewTabId: closeTarget?.activeContentViewTabId ?? null,
      activeTabId: closeTarget?.activeTabId ?? activeTabIdRef.current,
      focusedCellId: closeTarget?.focusedCellId ?? tabSlotsRef.current.focusedCellId,
      focusedTabId: closeTarget?.focusedTabId ?? null,
      localTabCount: refreshedTabsBeforeClose.length,
      nativeHighlightedTabId: closeTarget?.nativeHighlightedTabId ?? null,
      targetSource: closeTarget?.source ?? null,
      targetTabId: closeTarget?.handle.id ?? null,
      traceId,
    })
    if (!closeTarget) {
      recordBenchmarkDuration('closeActiveTab.total', interactionStartedAtMs, {
        result: 'no-local-active-tab',
        traceId,
      })
      endBenchmarkInteractionTrace(traceId, { result: 'no-local-active-tab' })
      return false
    }
    const fallbackActiveTabId = closeTarget.handle.id
    const managerCloseStartedAtMs = window.performance.now()
    const result = await rendererTabCloseService.closeActiveTab({
      activeTabId: fallbackActiveTabId,
      causeLabel: 'runtime.close-active-tab',
      closeWindowOnLastTab,
      operationId: traceId,
      onAccepted: () => {
        // A blocked beforeunload close keeps the active omnibox session intact.
        cancelActiveAddressBarForTabLifecycle('close-active-tab')
      },
      onBeforeClose: ({ phase, tabId, tabIndex }) => {
        recordBenchmarkEvent('closeActiveTab.beforeClose', {
          phase,
          tabId,
          tabIndex,
          traceId,
        })
      },
    })
    if (result.status === 'failed' || result.status === 'unavailable') {
      const error = result.error
      if (error) console.warn('[browser-shell] failed to close active native tab', error)
      recordBenchmarkDuration('closeActiveTab.total', interactionStartedAtMs, {
        ...(error ? { error: error instanceof Error ? error.message : String(error) } : {}),
        result: result.status,
        traceId,
      })
      endBenchmarkInteractionTrace(traceId, { result: result.status })
      return false
    }
    if (result.status === 'deduplicated') {
      recordBenchmarkDuration('closeActiveTab.total', interactionStartedAtMs, {
        result: 'deduplicated',
        traceId,
      })
      endBenchmarkInteractionTrace(traceId, { result: 'deduplicated' })
      return false
    }
    const workspaceCloseOutcome = result.outcome
    if (!workspaceCloseOutcome) return false
    const closeResult = workspaceCloseOutcome.closeResult
    recordBenchmarkDuration('closeActiveTab.managerRequest', managerCloseStartedAtMs, {
      blockedTabIds: closeResult.blockedTabIds,
      closedTabIds: closeResult.closedTabIds,
      forkTiming: closeResult.timing,
      snapshotDeferred: closeResult.snapshotDeferred === true,
      snapshotIdsCount: closeResult.ids?.length ?? closeResult.snapshot?.ids.length ?? null,
      targetSource: closeTarget.source,
      targetTabId: fallbackActiveTabId,
      traceId,
    })
    if (result.status === 'blocked') {
      // Blocked close: the tab survives and Radius's active never moved off it,
      // so there is nothing to roll back.
      recordBenchmarkDuration('closeActiveTab.total', interactionStartedAtMs, {
        result: 'blocked',
        traceId,
      })
      endBenchmarkInteractionTrace(traceId, { result: 'blocked' })
      return false
    }

    const closedTabIds = closeResult.closedTabIds
    const acknowledgedSuccessorTabId = closeResult.activeTabId ??
      workspaceCloseOutcome.plannedSuccessorTabId
    recordBenchmarkEvent('closeActiveTab.nativeSuccessor', {
      acknowledgedSuccessorTabId,
      intendedSuccessorTabId: workspaceCloseOutcome.plannedSuccessorTabId,
      targetTabId: fallbackActiveTabId,
      traceId,
    })
    if (workspaceCloseOutcome.lastTabDisposition === 'replace' && result.replacement) {
      recordBenchmarkEvent('closeActiveTab.lastTabReplacement', {
        replacementTabId: result.replacement.tabId,
        outcome: result.replacement.outcome,
        traceId,
      })
    }
    const completionResult = workspaceCloseOutcome.lastTabDisposition === 'close-window'
      ? 'closed-last-tab-window'
      : workspaceCloseOutcome.lastTabDisposition === 'replace'
        ? 'closed-last-tab-replaced'
        : 'closed'
    recordBenchmarkDuration('closeActiveTab.total', interactionStartedAtMs, {
      closedTabIds,
      result: completionResult,
      traceId,
    })
    endBenchmarkInteractionTrace(traceId, {
      closedTabIds,
      result: completionResult,
    })
    return true
  }, [cancelActiveAddressBarForTabLifecycle, closeWindowOnLastTab, manager, resolveCloseActiveTabTarget])

  const adoptBatchCloseOutcome = React.useCallback(({
    causeLabel,
    closedTabIds,
    outcome,
  }: RendererTabCloseCommitContext) => {
    if (!manager.foldNativeSnapshotOrder(outcome.snapshot.orderedTabIds)) return
    adoptNativeCloseSnapshot(outcome.closeResult, {
      reason: causeLabel,
      workspaceSnapshot: outcome.snapshot,
    })
    const previousGroups = tabGroupsRef.current
    const nextGroups = outcome.snapshot.groups
    tabGroupsRef.current = nextGroups
    foldWorkspaceGroups((current) => (
      areTabGroupsEqual(current, nextGroups) ? current : [...nextGroups]
    ))
    presentAcceptedClose(previousGroups, nextGroups, closedTabIds)
  }, [adoptNativeCloseSnapshot, foldWorkspaceGroups, manager, presentAcceptedClose])

  const closeTabBatch = React.useCallback(
    async (
      tabIds: readonly number[],
      label: string,
      expectedRevision?: number,
      nextActiveTabId?: number,
    ): Promise<BrowserShellElectronWebContentsCloseTabsResult | null> => {
      if (isMainOwnedWindow()) {
        return closeMainWindowTabs(tabIds, { expectedRevision, nextActiveTabId })
      }
      return rendererTabCloseService.closeTabs(tabIds, {
        causeLabel: label,
        ...(expectedRevision !== undefined ? { expectedRevision } : {}),
        ...(nextActiveTabId !== undefined ? { nextActiveTabId } : {}),
      })
    },
    [],
  )

  const closeTabs = React.useCallback(
    (
      tabIds: readonly number[],
      options: { causeLabel?: string; expectedRevision?: number; nextActiveTabId?: number } = {},
    ) => closeTabBatch(
      tabIds,
      options.causeLabel ?? 'runtime.close-tabs',
      options.expectedRevision,
      options.nextActiveTabId,
    ),
    [closeTabBatch],
  )

  useManagedWebContentsEvent(manager, 'close', (wc) => {
    // Managed native page-close requests are claimed by the main window
    // session even when this renderer is detached or its bundle is blocked.
    if (isMainOwnedWindow()) return
    void rendererTabCloseService.closeTab(wc.id, {
      causeLabel: 'page.window-close',
      recordRecentlyClosed: false,
    })
  })

  const clearEditingTabGroupIfEmpty = React.useCallback(() => {
    const latestWorkspace = workspaceModel.getLatest()
    const liveTabIds = new Set(latestWorkspace.orderedTabIds)
    setEditingTabGroupId((current) => {
      if (current === null) return current
      const editingGroup = latestWorkspace.groups.find((group) => group.id === current)
      if (!editingGroup) return null
      return editingGroup.tabIds.some((tabId) => liveTabIds.has(tabId)) ? current : null
    })
  }, [workspaceModel])

  const closeOtherTabs = React.useCallback(
    async (tabId: number) => {
      if (isMainOwnedWindow()) {
        await getMainWindowClient().execute({ type: 'close-other', tabId })
        return
      }
      return rendererTabCloseService.closeOtherTabs(tabId)
    },
    [],
  )

  const closeTabsToRight = React.useCallback(
    async (tabId: number) => {
      if (isMainOwnedWindow()) {
        await getMainWindowClient().execute({ type: 'close-right', tabId })
        return
      }
      return rendererTabCloseService.closeTabsToRight(tabId)
    },
    [],
  )

  const closeTabsOutsideGroup = React.useCallback(
    async (groupId: string) => {
      if (isMainOwnedWindow()) return closeMainWindowGroupPeers(groupId, 'other')
      const group = workspaceModel.getLatest().groups.find(group => group.id === groupId)
      if (group) await rendererTabCloseService.closeTabsOutsideGroup(group.tabIds)
    },
    [workspaceModel],
  )

  const closeTabsToRightOfGroup = React.useCallback(
    async (groupId: string) => {
      if (isMainOwnedWindow()) return closeMainWindowGroupPeers(groupId, 'right')
      const group = workspaceModel.getLatest().groups.find(group => group.id === groupId)
      if (group) await rendererTabCloseService.closeTabsToRightOfGroup(group.tabIds)
    },
    [workspaceModel],
  )

  const presentWorkspaceSplitSnapshot = React.useCallback((
    snapshot: ReturnType<TabWorkspaceModel['getLatest']>,
  ) => {
    manager.foldNativeSnapshotOrder(snapshot.orderedTabIds)
    noteAcceptedNativeTabRevision(snapshot.nativeRevision)
    noteAcceptedNativeLayoutRevision(snapshot.nativeLayoutRevision)
    const nextLayout = snapshot.splits
    const nextGroups = snapshot.groups as TabGroup[]
    const nextActiveTabId = snapshot.activeTabId
    tabSlotsRef.current = nextLayout
    tabGroupsRef.current = nextGroups
    activeTabIdRef.current = nextActiveTabId
    flushSync(() => {
      foldWorkspaceSplits(nextLayout)
      foldWorkspaceGroups(nextGroups)
      stageActiveTabCursor(nextActiveTabId)
    })
  }, [manager, foldWorkspaceSplits, foldWorkspaceGroups, stageActiveTabCursor, noteAcceptedNativeLayoutRevision, noteAcceptedNativeTabRevision])

  const splitTabWithTab = rendererTabContentRuntimeService.splitTabWithTab
  const splitTabWithNewTab = rendererTabContentRuntimeService.splitTabWithNewTab

  const splitTabWithUrl = rendererTabContentRuntimeService.splitTabWithUrl
  const separateTabFromSplit = rendererTabContentRuntimeService.separateTabFromSplit
  const moveSplitTab = rendererTabContentRuntimeService.moveSplitTab

  const focusSplitCell = rendererTabContentRuntimeService.focusSplitCell

  const closeSplitCell = rendererTabContentRuntimeService.closeSplitCell

  const applyNativeTabTransactionAndSync = React.useCallback((
    transaction: BrowserShellElectronWebContentsTabTransaction,
  ) => {
    const result = getWebContentsNamespace().applyTabTransaction({
      source: 'radius',
      ...transaction,
    })
    foldCommittedNativeSnapshotRef.current(result.snapshot)
    noteAcceptedNativeTabRevision(
      result.acceptedRevision,
      result.snapshot.revision,
    )
    noteAcceptedNativeLayoutRevision(
      result.acceptedLayoutRevision,
      result.snapshot.layoutRevision,
    )
    return result
  }, [noteAcceptedNativeLayoutRevision, noteAcceptedNativeTabRevision])

  workspaceModel.bindNativeCapabilities({
    applyTransaction: applyNativeTabTransactionAndSync,
    applyTransactionAsync: applyNativeTabTransactionAsync,
    readNativeSnapshot: () => getWebContentsNamespace().getCurrentWindowSnapshot(),
    resolveLiveNativeGroupId: resolveLiveNativeTabGroupId,
    deleteNativeGroup: (nativeGroupId) => manager.deleteTabGroup(nativeGroupId),
    closeActiveTab: async ({
      activeTabId,
      nextActiveTabId,
      cause,
      beforeClose,
      expectedLayoutRevision,
      expectedRevision,
    }) => {
      const result = await manager.requestCloseActiveTab({
        activeTabId,
        nextActiveTabId,
        cause,
        ...(expectedLayoutRevision !== undefined ? { expectedLayoutRevision } : {}),
        ...(expectedRevision !== undefined ? { expectedRevision } : {}),
        ...(beforeClose
          ? {
              beforeClose: (wc, context) => beforeClose(wc.id, context),
            }
          : {}),
      })
      return result.closeResult
    },
    closeTabs: async ({
      tabIds,
      nextActiveTabId,
      cause,
      expectedLayoutRevision,
      expectedRevision,
    }) => {
      const nativeSnapshot = getWebContentsNamespace().getCurrentWindowSnapshot()
      const observedStatesById = new Map<number, WebContentsObservedState>(
        nativeSnapshot.states.map((state) => [state.id, state as WebContentsObservedState]),
      )
      const handles = getCurrentWindowWebContentsHandlesById(
        tabIds,
        manager.list(),
        observedStatesById,
      )
      if (!handles || handles.length !== tabIds.length) {
        throw new Error('workspace close could not resolve every native tab handle')
      }
      return manager.requestCloseTabs(handles, {
        nextActiveTab: nextActiveTabId ?? undefined,
        cause,
        ...(expectedLayoutRevision !== undefined ? { expectedLayoutRevision } : {}),
        ...(expectedRevision !== undefined ? { expectedRevision } : {}),
      })
    },
    createActiveTab: async (url, options) => {
      const result = await manager.requestCreateActiveTab(url, options)
      return {
        tabId: result.tab.id,
        groupId: result.groupId,
        activeTabId: result.activeTabId,
        acceptedRevision: result.acceptedRevision,
        acceptedLayoutRevision: result.acceptedLayoutRevision,
        snapshot: result.snapshot,
        snapshotDeferred: result.snapshotDeferred,
        ids: result.ids,
        index: result.index,
        state: manager.observedState(result.tab),
        timing: result.timing,
      }
    },
    createGroupedTab: (options) => {
      const result = getWebContentsNamespace().createGroupedTab(options)
      if (!manager.has(result.tab)) {
        manager.adopt(result.tab, {
          active: result.activeTabId === result.tab.id,
          index: result.index,
          initialObservedState: result.state,
          seedFromNative: false,
        })
      }
      return {
        tabId: result.tab.id,
        groupId: result.groupId,
        activeTabId: result.activeTabId,
        acceptedRevision: result.acceptedRevision,
        acceptedLayoutRevision: result.acceptedLayoutRevision,
        snapshotDeferred: result.snapshotDeferred,
        index: result.index,
        state: result.state ?? manager.observedState(result.tab),
        timing: result.timing,
      }
    },
    promoteActiveTab: (tabId, options) => {
      const handle = getWebContentsNamespace().fromId(tabId)
      if (!handle || handle.isDestroyed) {
        throw new Error('workspace warm promotion could not resolve its WebContents handle')
      }
      const result = manager.adoptWarmNewtabSurface(handle, {
        cause: options.cause,
        placement: options.placement,
      })
      return {
        tabId,
        acceptedRevision: result.acceptedRevision,
        acceptedLayoutRevision: result.acceptedLayoutRevision,
        ids: result.ids,
        index: result.index,
        state: manager.observedState(handle),
      }
    },
    activateTab: (tabId, cause, expectedRevision) => {
      // fromId() hydrates even an existing handle through synchronous native
      // getters. Managed handles already receive accepted state; resolve a
      // missing/restored handle only when activation actually needs one.
      const managed = manager.list().find((candidate) => candidate.id === tabId)
      const handle = managed && !managed.isDestroyed
        ? managed
        : getWebContentsNamespace().fromId(tabId)
      if (!handle || handle.isDestroyed) {
        return {
          success: false,
          error: 'workspace activation could not resolve its WebContents handle',
          handle: null,
          activeTabId: null,
          acceptedRevision: workspaceModel.getLatest().nativeRevision,
          acceptedLayoutRevision: workspaceModel.getLatest().nativeLayoutRevision,
        }
      }
      return getWebContentsNamespace().activateTab(handle, {
        cause,
        ...(expectedRevision !== undefined ? { expectedRevision } : {}),
      })
    },
    activateAdjacentTabSlot: (direction) =>
      getWebContentsNamespace().activateAdjacentTabSlot(direction),
    activateTabSlot: (target) =>
      getWebContentsNamespace().activateTabSlot(target),
    splitWithNewTab: (anchorTabId, url, options) => {
      const anchor = manager.list().find((handle) => handle.id === anchorTabId) ?? null
      if (!anchor || anchor.isDestroyed) {
        throw new Error('workspace split create could not resolve its anchor tab')
      }
      const result = manager.splitWithNewTab(anchor, url, {
        direction: options.direction,
        activeTab: options.activeTab,
        ...(options.expectedRevision !== undefined
          ? { expectedRevision: options.expectedRevision }
          : {}),
        ...(options.metadata !== undefined ? { metadata: options.metadata } : {}),
        ...(options.size !== undefined ? { size: options.size } : {}),
      })
      return {
        tabId: result.tab.id,
        acceptedRevision: result.snapshot.revision,
        acceptedLayoutRevision: result.snapshot.layoutRevision,
        snapshot: result.snapshot,
      }
    },
  })

  const setSplitSizes = rendererTabContentRuntimeService.setSplitSizes

  // Stage-B write-through (spec §10): the workspace model owns group
  // creation and any resulting split-slot reorder; the compatibility cursor
  // adopts the returned generation without folding a second React-owned tail.
  const createGroupWithTab = React.useCallback((tabId: number, options?: {
    name?: string
    kind?: TabGroup['kind']
    managed?: boolean
    collapsed?: boolean
    pinned?: boolean
    pinnedGroupIndex?: number
    projectId?: string
    workspaceKind?: TabGroup['workspaceKind']
    operationId?: string
  }) => {
    if (isMainOwnedWindow()) return createMainWindowGroup(tabId, options).catch(error => {
      console.error('[main-tab-groups] Creation rejected', error)
      return null
    })
    const model = workspaceModelRef.current
    if (!model) return null
    logProjectGroupOrderDebug(options?.operationId, 'runtime-command', 'create-group:start', {
      groupsBefore: summarizeProjectGroupOrder(
        tabGroupsRef.current,
        browserPresentation.getLatest().tabs.map((tab) => tab.tabId),
      ),
      pinned: options?.pinned === true,
      pinnedGroupIndex: options?.pinnedGroupIndex ?? null,
      tabId,
    })
    const committed = model.createGroup(tabId, options)
    if (!committed) return null
    const latest = model.getLatest()
    tabSlotsRef.current = latest.splits
    tabGroupsRef.current = latest.groups
    refreshTabPresentation()
    logProjectGroupOrderDebug(options?.operationId, 'runtime-command', 'create-group:committed', {
      groupId: committed.groupId,
      groupsAfter: summarizeProjectGroupOrder(
        committed.groups,
        browserPresentation.getLatest().tabs.map((tab) => tab.tabId),
      ),
      tabId,
    })
    return committed.groupId
  }, [browserPresentation, refreshTabPresentation])


  // Stage-B write-through (spec §10): the workspace model owns the rename and
  // the command cursor adopts the exact generation it computed.
  const renameTabGroup = React.useCallback((
    groupId: string,
    name: string,
    project?: Pick<TabGroup, 'projectId' | 'workspaceKind'>,
  ) => {
    const model = workspaceModelRef.current
    if (!model) return false
    const nextGroups = model.renameGroup(groupId, name, { project }) as TabGroup[] | null
    if (!nextGroups) return false
    tabGroupsRef.current = nextGroups
    return true
  }, [])

  // Stage-B write-through (spec §10): the workspace model owns membership —
  // split-slot expansion, lazy native-group materialization, and the
  // groupTabs+metadata transaction — and folds split order from the accepted
  // native snapshot. Only the legacy editing-state tail remains here.
  const addTabToGroup = React.useCallback(async (
    tabId: number,
    groupId: string,
    tabIndex?: number,
    options: { pinned?: boolean } = {},
  ) => {
    if (isMainOwnedWindow()) {
      try {
        const { clearedEditingGroupId } = await joinMainWindowGroup(tabId, groupId, tabIndex, options)
        if (clearedEditingGroupId) setEditingTabGroupId(current => current === clearedEditingGroupId ? null : current)
        return true
      } catch (error) {
        console.error('[main-tab-groups] Membership rejected', error)
        return false
      }
    }
    const model = workspaceModelRef.current
    if (!model) return false
    logSidebarDragDebug('runtime:add-tab-to-group:start', {
      groupId,
      modelGroupsBefore: summarizeRuntimeTabGroupsDetailed(tabGroupsRef.current),
      tabId,
      tabIndex: tabIndex ?? null,
    })
    const previousGroups = tabGroupsRef.current
    const committed = model.addTabToGroup(tabId, groupId, tabIndex, options)
    if (committed === false) return false
    const latest = model.getLatest()
    tabSlotsRef.current = latest.splits
    tabGroupsRef.current = latest.groups
    const emptiedSourceGroup = previousGroups.find((group) =>
      group.id !== groupId &&
      group.tabIds.length > 0 &&
      group.tabIds.every((candidate) => committed.groupTabIds.includes(candidate)))
    if (emptiedSourceGroup) {
      setEditingTabGroupId((current) => (current === emptiedSourceGroup.id ? null : current))
    }
    refreshTabPresentation(
      {},
      undefined,
      committed.committedSnapshot ? { nativeSnapshot: committed.committedSnapshot } : {},
    )
    return true
  }, [refreshTabPresentation])

  const addTabToGroupRight = React.useCallback(async (
    groupId: string,
    rawValue?: string,
    options: {
      onTabCreated?: (tabId: number) => void
      tabExtras?: BrowserShellTabExtras
    } = {},
  ): Promise<number | null> => {
    if (isMainOwnedWindow()) {
      const tabId = await openMainWindowGroupTab(groupId, rawValue, options.tabExtras)
      options.onTabCreated?.(tabId)
      return tabId
    }
    const currentTabGroups = tabGroupsRef.current
    const group = currentTabGroups.find((candidate) => candidate.id === groupId)
    if (!group) return null

    const groupHandles = new Map(manager.list().map((handle) => [handle.id, handle]))
    const lastGroupHandle = [...group.tabIds]
      .reverse()
      .map((tabId) => groupHandles.get(tabId))
      .find((handle): handle is BrowserWebContentsHandle => Boolean(handle))
    const emptyPinnedProjectGroupPlacement = !lastGroupHandle && group.pinned && isProjectFolderTabGroup(group)
      ? (() => {
          const pinnedGroups = currentTabGroups.filter((candidate) => candidate.pinned)
          const groupIndex = pinnedGroups.findIndex((candidate) => candidate.id === groupId)
          if (groupIndex < 0) return undefined
          const nextGroupHandle = pinnedGroups
            .slice(groupIndex + 1)
            .flatMap((candidate) => candidate.tabIds)
            .map((tabId) => groupHandles.get(tabId))
            .find((handle): handle is BrowserWebContentsHandle => Boolean(handle))
          if (nextGroupHandle) return { before: nextGroupHandle }
          const previousGroupHandle = pinnedGroups
            .slice(0, groupIndex)
            .reverse()
            .flatMap((candidate) => [...candidate.tabIds].reverse())
            .map((tabId) => groupHandles.get(tabId))
            .find((handle): handle is BrowserWebContentsHandle => Boolean(handle))
          return previousGroupHandle ? { after: previousGroupHandle } : undefined
        })()
      : undefined
    const emptyNormalProjectGroupPlacement = !lastGroupHandle && !group.pinned && isProjectFolderTabGroup(group)
      ? (() => {
          const insertionIndex = resolveEmptyProjectFolderGroupGlobalInsertionIndex(
            manager.list().map((handle) => handle.id),
            [],
            currentTabGroups,
            groupId,
            latestPinnedTabIds(),
          )
          return insertionIndex === null ? undefined : { index: insertionIndex }
        })()
      : undefined

    const placement = lastGroupHandle
      ? { after: lastGroupHandle }
      : emptyNormalProjectGroupPlacement ?? emptyPinnedProjectGroupPlacement
    logSidebarDragDebug('runtime:add-tab-to-group-right:start', {
      group: summarizeRuntimeTabGroupsDetailed([group])[0],
      groupId,
      handlesBeforeCreate: summarizeTabHandlesForGroupDebug(manager, group.tabIds),
      lastGroupHandleId: lastGroupHandle?.id ?? null,
      modelGroupsBeforeCreate: summarizeRuntimeTabGroupsDetailed(currentTabGroups),
      nativeGroupsBeforeCreate: summarizeNativeTabGroupsForDebug(),
      placement: summarizeTabPlacementForGroupDebug(placement),
    })

    const destination = workspaceModel.resolveNewTabGroupDestination(groupId, placement)
    if (!destination) return null

    // Grouping rewrites the workspace split/cell identity after native tab
    // creation. Do not bind a focus request to the temporary pre-group cell:
    // suppress all creation-time focus and issue one request below, after the
    // authoritative group/layout mutation has committed.
    // Grouped creation, including Command+N and pinned project groups, follows
    // the production cold-create architecture. Do not consume the experimental
    // warm-newtab keeper here: create the final native group membership and
    // project metadata atomically, then focus from the bound-ready signal.
    const focusIntent = requestBrowserFocus(null, (rawValue?.trim() ?? '') === '' ? 'chat-composer' : 'page')
    const tabId = await createActiveTab(rawValue, {
      focus: 'preserve',
      initialComposerFocus: (rawValue?.trim() ?? '') === '',
      group: destination.group,
      placement,
      tabExtras: options.tabExtras,
      workspaceGroupId: destination.workspaceGroupId,
    })
    if (tabId === null) {
      logSidebarDragDebug('runtime:add-tab-to-group-right:create-null', {
        groupId,
        placement: summarizeTabPlacementForGroupDebug(placement),
      })
      return null
    }
    options.onTabCreated?.(tabId)
    logSidebarDragDebug('runtime:add-tab-to-group-right:created', {
      groupId,
      handlesAfterCreate: summarizeTabHandlesForGroupDebug(manager, [...group.tabIds, tabId]),
      nativeGroupsAfterCreate: summarizeNativeTabGroupsForDebug(),
      placement: summarizeTabPlacementForGroupDebug(placement),
      tabId,
    })
    logSidebarDragDebug('runtime:add-tab-to-group-right:group-committed', {
      groupId,
      handlesAfterCommit: summarizeTabHandlesForGroupDebug(manager, [...group.tabIds, tabId]),
      nativeGroupsAfterCommit: summarizeNativeTabGroupsForDebug(),
      tabId,
    })
    activeTabIdRef.current = tabId
    stageActiveTabCursor(tabId)
    const nextLayout = setActiveTabSlot(tabSlotsFromTabIds(
      manager.list().map((handle) => handle.id),
      tabId,
      tabSlotsRef.current,
    ), tabId)
    tabSlotsRef.current = nextLayout
    activeContentViewRegistry.setActiveCellId(nextLayout.focusedCellId, {
      deferNotificationUntilBound: true,
    })
    foldWorkspaceSplits(nextLayout)
    refreshTabPresentation({}, tabId)
    const targetHandle = manager.list().find((handle) => handle.id === tabId) ?? null
    scheduleGroupedTabFocus({
      intent: focusIntent,
      focusMode: (rawValue?.trim() ?? '') === '' ? 'chat-composer' : undefined,
      targetTabId: tabId,
      targetUrl: targetHandle?.url ?? rawValue ?? null,
    })
    return tabId
  }, [activeContentViewRegistry, createActiveTab, foldWorkspaceSplits, latestPinnedTabIds, manager, refreshTabPresentation, scheduleGroupedTabFocus, stageActiveTabCursor, workspaceModel])

  const addTab = React.useCallback(async (rawValue?: string): Promise<number | null> => {
    if (isMainOwnedWindow()) return openMainWindowTab(rawValue)
    const result = await createOrAdoptActiveTab(rawValue, { source: 'runtime.add-tab' })
    return result.tabId
  }, [createOrAdoptActiveTab])

  const toggleTabGroupCollapsed = React.useCallback((groupId: string) => {
    const currentTabGroups = tabGroupsRef.current
    const group = currentTabGroups.find((candidate) => candidate.id === groupId)
    if (!group) return
    if (isMainOwnedWindow()) {
      const nativeGroupId = resolveLiveNativeTabGroupId(group)
      if (nativeGroupId === null || nativeGroupId <= 0) {
        console.warn('[browser-shell] cannot collapse a group without native ownership')
        return
      }
      // Main reads the current native collapsed bit and performs one update.
      // Observation updates this projection; never predict state, regroup split
      // partners or manufacture a native group in the UI command path.
      void getMainWindowClient().execute({ type: 'toggle-group-collapsed', groupId: nativeGroupId })
        .catch(error => console.warn('[browser-shell] failed to toggle native tab group', error))
      return
    }
    const collapsed = !group.collapsed
    const orderedTabIds = manager.list().map((handle) => handle.id)
    const expandedGroupTabIds = expandTabIdsToContainingSplitSlots(tabSlots, group.tabIds, orderedTabIds)
    const missingSplitTabIds = expandedGroupTabIds.filter((tabId) => !group.tabIds.includes(tabId))
    // Collapse is presentation, not a close or an activation. Keep every
    // native split and the active page intact; the sidebar retains its active
    // row and hides only siblings. Never prune layout or steal input focus.
    let nativeGroupId = resolveLiveNativeTabGroupId(group)
    if (nativeGroupId === null || nativeGroupId <= 0) {
      nativeGroupId = createNativeTabGroupForExistingGroup({
        ...group,
        tabIds: expandedGroupTabIds.length > 0 ? expandedGroupTabIds : group.tabIds,
      })
    }
    const operations: BrowserShellElectronWebContentsTabTransactionOperation[] = []
    if (missingSplitTabIds.length > 0 && nativeGroupId !== null && nativeGroupId > 0) {
      // Place each adopted split partner immediately after its grouped anchor
      // (the member of its split slot that is already in the group) instead of
      // appending at the end of the group block, so split members stay
      // contiguous in the native strip order.
      const groupIndexByTabId = new Map(group.tabIds.map((groupTabId, index) => [groupTabId, index]))
      for (const missingTabId of missingSplitTabIds) {
        const missingTabSlot = findSlotContainingTab(tabSlots, missingTabId)
        const slotTabIds = missingTabSlot ? visibleTabIds(missingTabSlot.root) : []
        const anchorGroupIndex = slotTabIds
          .map((slotTabId) => groupIndexByTabId.get(slotTabId))
          .find((index): index is number => typeof index === 'number')
        operations.push({
          type: 'groupTabs',
          tabs: [missingTabId],
          options: {
            groupId: nativeGroupId,
            index: anchorGroupIndex !== undefined ? anchorGroupIndex + 1 : group.tabIds.length,
          },
        })
      }
    }
    if (nativeGroupId !== null) {
      operations.push({
        type: 'updateTabGroup',
        groupId: nativeGroupId,
        properties: {
          collapsed,
        },
      })
    }
    if (operations.length === 0) return
    try {
      applyNativeTabTransactionAndSync({
        label: 'runtime.toggle-tab-group-collapsed',
        operations,
      })
    } catch (error) {
      console.warn('[browser-shell] failed to toggle native tab group', error)
      return
    }
    const previousGroups = tabGroupsRef.current
    const normalized = missingSplitTabIds.length > 0
        ? previousGroups.map((candidate) =>
            candidate.id === groupId
              ? {
                  ...candidate,
                  tabIds: expandedGroupTabIds,
                  ...(nativeGroupId !== null ? { nativeGroupId } : {}),
                }
              : candidate
          )
        : previousGroups
    // The native observer may already have folded the requested value. Assign
    // that value after success instead of toggling the newest snapshot again.
    const nextGroups = normalized.map((candidate) => candidate.id === groupId
      ? { ...candidate, collapsed }
      : candidate)
    tabGroupsRef.current = nextGroups
    foldWorkspaceGroups(nextGroups)
  }, [manager, tabSlots, foldWorkspaceGroups, applyNativeTabTransactionAndSync])

  // Stage-B write-through (spec §10): the workspace model owns the pin,
  // canonical metadata/placement transaction, and committed split-slot
  // projection. The compatibility cursor only adopts that generation.
  const setTabGroupPinned = React.useCallback((groupId: string, pinned: boolean) => {
    if (isMainOwnedWindow()) {
      void editMainWindowGroup(groupId, { command: 'set-pinned', pinned })
        .catch(error => console.error('[main-tab-groups] Pin rejected', error))
      return
    }
    const model = workspaceModelRef.current
    if (!model) return
    const committed = model.setGroupPinned(groupId, pinned)
    if (!committed) return
    const latest = model.getLatest()
    tabSlotsRef.current = latest.splits
    tabGroupsRef.current = latest.groups
    refreshTabPresentation()
  }, [refreshTabPresentation])

  // Stage-B write-through (spec §10): the workspace model owns the ungroup;
  // the command cursor adopts the returned reference and keeps only the
  // editing-state UI tail.
  const ungroupTab = React.useCallback((tabId: number) => {
    if (isMainOwnedWindow()) {
      void ungroupMainWindowTab(tabId).then(({ clearedEditingGroupId }) => {
        if (clearedEditingGroupId !== null) setEditingTabGroupId(current => current === clearedEditingGroupId ? null : current)
      }).catch(error => console.error('[main-tab-groups] Ungroup rejected', error))
      return
    }
    const model = workspaceModelRef.current
    if (!model) return
    const sourceGroup = tabGroupsRef.current.find((group) => group.tabIds.includes(tabId))
    logSidebarDragDebug('runtime:ungroup-tab', {
      sourceGroupId: sourceGroup?.id ?? null,
      sourceGroupManaged: sourceGroup?.managed ?? false,
      sourceGroupPinned: sourceGroup?.pinned ?? false,
      sourceGroupTabIds: sourceGroup?.tabIds ?? null,
      tabId,
    })
    const committed = model.ungroupTab(tabId)
    if (!committed) return
    tabGroupsRef.current = model.getLatest().groups
    if (committed.clearedEditingGroupId !== null) {
      setEditingTabGroupId((current) =>
        current === committed.clearedEditingGroupId ? null : current)
    }
  }, [])

  // Stage-B write-through (spec §10): the workspace model owns the dissolve;
  // the command cursor adopts the returned reference and keeps the editing tail.
  const ungroupTabGroup = React.useCallback((groupId: string) => {
    if (isMainOwnedWindow()) {
      void editMainWindowGroup(groupId, { command: 'ungroup' }).then(() => {
        setEditingTabGroupId(current => current === groupId ? null : current)
      }).catch(error => console.error('[main-tab-groups] Ungroup rejected', error))
      return
    }
    const model = workspaceModelRef.current
    if (!model) return
    const committed = model.dissolveGroup(groupId)
    if (!committed) return
    tabGroupsRef.current = model.getLatest().groups
    setEditingTabGroupId((current) => (current === groupId ? null : current))
  }, [])

  const subscribePopupOpened = React.useCallback((listener: (event: BrowserPopupOpenEvent) => void) => {
    popupOpenListenersRef.current.add(listener)
    return () => {
      popupOpenListenersRef.current.delete(listener)
    }
  }, [])

  const setTabPinned = React.useCallback(
    (
      tabId: number,
      pinned: boolean,
      options: {
        anchorPosition?: 'after' | 'before'
        anchorTabId?: number | null
        index?: number | null
        order?: readonly number[]
        preserveOrder?: boolean
        targetGroup?: { groupId: string; tabIndex?: number }
      } = {},
    ) => {
      if (isMainOwnedWindow()) {
        return pinMainWindowTab(tabId, pinned, options).then(() => true, error => {
          console.error('[main-tab-groups] Pin rejected', error)
          return false
        })
      }
      const model = workspaceModelRef.current
      if (!model) return
      const committed = model.setTabPinned(tabId, pinned, options)
      if (!committed) return
      tabSlotsRef.current = committed.snapshot.splits
      tabGroupsRef.current = committed.snapshot.groups
      if (committed.nativeResult) {
        refreshTabPresentation({}, undefined, {
          nativeSnapshot: committed.nativeResult.snapshot,
        })
      }
      return undefined
    },
    [refreshTabPresentation],
  )

  const setTabMuted = React.useCallback((tabId: number, muted: boolean) => {
    return setNativeTabMuted(manager, tabId, muted)
  }, [manager])

  const duplicateTab = React.useCallback(async (tabId: number) => {
    if (isMainOwnedWindow()) {
      const result = await getMainWindowClient().execute({ type: 'duplicate', tabId }) as { tabId: number }
      return result.tabId
    }
    const source = manager.list().find((candidate) => candidate.id === tabId)
    if (!source || source.isDestroyed) return null
    clearAutoLastTabReplacement('tab-duplicated')
    const sourceGroup = tabGroups.find((group) => group.tabIds.includes(tabId))
    const sourceGroupTabIndex = sourceGroup?.tabIds.indexOf(tabId) ?? -1
    const duplicated = manager.duplicate(source, {
      active: true,
      placement: 'after-source',
      group: 'same',
      pinned: 'same',
      muted: 'same',
    })
    const duplicatedTabId = duplicated.id
    activeTabIdRef.current = duplicatedTabId
    stageActiveTabCursor(duplicatedTabId)
    if (sourceGroup && sourceGroupTabIndex >= 0) {
      foldWorkspaceGroups((prev) => addTabToGroupModel(
        prev,
        duplicatedTabId,
        sourceGroup.id,
        sourceGroupTabIndex + 1,
      ))
    }
    const observed = manager.observedState(source)
    if ((source as BrowserWebContentsHandle).muted === true || observed?.muted === true) {
      manager.updateObservedState(duplicated, { muted: true })
    }
    const nextLayout = setActiveTabSlot(tabSlotsFromTabIds(
      manager.list().map((handle) => handle.id),
      duplicatedTabId,
      tabSlotsRef.current,
    ), duplicatedTabId)
    tabSlotsRef.current = nextLayout
    foldWorkspaceSplits(nextLayout)
    refreshTabPresentation({}, duplicatedTabId)
    return duplicatedTabId
  }, [manager, clearAutoLastTabReplacement, tabGroups, stageActiveTabCursor, foldWorkspaceSplits, refreshTabPresentation, foldWorkspaceGroups])

  const addTabToRight = React.useCallback(async (tabId: number): Promise<number | null> => {
    if (isMainOwnedWindow()) return openMainWindowTab(undefined, { afterTabId: tabId })
    const source = manager.list().find((candidate) => candidate.id === tabId)
    if (!source) return null
    const createdTabId = await createActiveTab(undefined, {
      placement: { after: source },
    })
    if (createdTabId === null) return createdTabId
    return createdTabId
  }, [createActiveTab, manager])

  React.useEffect(() => {
    if (!enabled || !webContentsReady || isMainOwnedWindow()) return
    const closingTabIdsRef = { current: new Set<number>() }
    return window.browserShell.worktrees.onCloseTabs(async (request) => {
      await closeWorktreeTabs(request, {
        snapshot: () => {
          const namespace = getWebContentsNamespace()
          const snapshot = namespace.getCurrentWindowSnapshot()
          if (!snapshot.membershipComplete || !snapshot.validation.valid) {
            throw new Error('Native workspace snapshot is incomplete or invalid.')
          }
          let changed = false
          if (snapshot.ids.length > 0) {
            for (const group of snapshot.groups) {
              if (!worktreeOwnsGroupMetadata(request, group.metadata) ||
                snapshot.states.some((state) => state.groupId === group.id)) continue
              namespace.deleteTabGroup(group.id)
              changed = true
            }
          }
          return changed ? namespace.getCurrentWindowSnapshot() : snapshot
        },
        close: async (tabIds) => {
          const handles = getWebContentsNamespace().fromIds(tabIds, { adopt: true })
          for (const tabId of tabIds) closingTabIdsRef.current.add(tabId)
          try {
            return await manager.requestCloseTabs(handles, {
              waitForBeforeUnload: false,
              chromePhase: 'fast-if-no-beforeunload',
              cause: { source: 'radius', label: 'worktree.close-tabs', operationId: request.operationId },
            })
          } finally {
            for (const tabId of tabIds) closingTabIdsRef.current.delete(tabId)
          }
        },
        commit: (snapshot, closedTabIds) => {
          const liveIds = new Set(snapshot.ids)
          const groups = mergeNativeAndProductTabGroups(
            tabGroupsRef.current,
            buildTabGroupsFromNativeSnapshots(
              snapshot.states.map((state) => ({ tabId: state.id, groupId: state.groupId ?? -1 })),
              snapshot.groups,
              tabGroupsRef.current,
            ),
            snapshot.ids,
          ).filter((group) => !worktreeOwnsProject(request, group.projectId) ||
            group.tabIds.some((tabId) => liveIds.has(tabId)))
          const splits = projectNativeLayoutWithStableSingleTabIdentity(
            snapshot.layout as TabSlotsState,
            snapshot.ids,
            snapshot.activeTabId,
            tabSlotsRef.current,
          )
          if (!workspaceModel.foldNativeCommit({
            revision: snapshot.revision,
            layoutRevision: snapshot.layoutRevision,
            ids: snapshot.ids,
            statesById: new Map(snapshot.states.map((state) => [state.id, state])),
            activeTabId: snapshot.activeTabId,
          }, { groups, splits })) return
          tabGroupsRef.current = groups
          adoptNativeCloseSnapshot({
            snapshot,
            acceptedRevision: snapshot.revision,
            acceptedLayoutRevision: snapshot.layoutRevision,
            closedTabIds,
            blockedTabIds: [],
            results: {},
          }, { workspaceSnapshot: workspaceModel.getLatest(), reason: 'worktree-close-tabs' })
          manager.foldNativeSnapshotOrder(snapshot.ids, snapshot.handles)
          manager.foldNativeSnapshotStates(snapshot.states)
          setEditingTabGroupId((current) => groups.some((group) => group.id === current) ? current : null)
        },
      })
    })
  }, [adoptNativeCloseSnapshot, enabled, manager, webContentsReady, workspaceModel])

  const deleteTabGroup = React.useCallback((groupId: string) => {
    void rendererTabCloseService.deleteTabGroup(groupId)
  }, [])

  const beginTabTearOutPreview = rendererTabContentRuntimeService.beginTabTearOutPreview
  const beginTabGroupTearOutPreview = rendererTabContentRuntimeService.beginTabGroupTearOutPreview
  const updateTabTearOutPreview = rendererTabContentRuntimeService.updateTabTearOutPreview
  const beginTabTearOutLift = rendererTabContentRuntimeService.beginTabTearOutLift
  const returnTabTearOutToDockedReplica =
    rendererTabContentRuntimeService.returnTabTearOutToDockedReplica
  const cancelTabTearOutPreview = rendererTabContentRuntimeService.cancelTabTearOutPreview
  const commitTabTearOut = rendererTabContentRuntimeService.commitTabTearOut
  const commitTabGroupTearOut = rendererTabContentRuntimeService.commitTabGroupTearOut

  const toggleDevTools = React.useCallback((options?: BrowserTabActionOptions) => {
    const wc = getTargetWebContents(options) as BrowserWebContentsHandle | null
    if (!wc || wc.isDestroyed) return

    if (wc.devToolsOpened) {
      closeDevToolsForWebContents(wc)
      browserPresentation.publish((prev) => ({ ...prev, devToolsOpened: false }))
      return
    }

    void openDevToolsForPreference(wc, devToolsModePreference)
    browserPresentation.publish((prev) => ({ ...prev, devToolsOpened: true }))
  }, [browserPresentation, devToolsModePreference, getTargetWebContents])

  const openPrintPreview = React.useCallback(async (options?: BrowserTabActionOptions): Promise<boolean> => {
    const wc = getTargetWebContents(options) as BrowserWebContentsHandle | null
    if (!wc || wc.isDestroyed) return false

    try {
      const activeContentView = activeContentViewRegistry.getActive()
      let opened = false
      if (!options?.tabId && activeContentView?.print?.openPreview) {
        opened = await activeContentView.print.openPreview()
        if (!opened && typeof wc.printOpenPreview !== 'function') return false
      }
      if (!opened && typeof wc.printOpenPreview === 'function') {
        opened = await wc.printOpenPreview()
      }
      return opened
    } catch (error) {
      console.error('[browser-shell] print preview failed', error)
    }
    return false
  }, [activeContentViewRegistry, getTargetWebContents])

  const stopTabMediaCapture = React.useCallback((options?: BrowserTabActionOptions): boolean => {
    return stopNativeTabMediaCapture(manager, activeTabIdRef.current, options)
  }, [manager])

  // Site-menu actions are wired against the active WebContents handle
  // (cookies/storage are per-partition; content settings are per-host). The
  // wrappers swallow exceptions because the site-menu is best-effort UI — a
  // stale URL or a missing namespace should never throw to the embedder.
  const getTargetUrl = React.useCallback((options?: BrowserTabActionOptions) => {
    const wc = getTargetWebContents(options)
    const liveUrl = wc?.url?.trim()
    if (liveUrl) return liveUrl
    const tabId = options?.tabId ?? activeTabIdRef.current
    if (tabId === null || tabId === undefined) return ''
    const state = workspaceModel.getLatest().statesById.get(tabId)
    return typeof state?.url === 'string'
      ? toUserFacingInternalPageUrl(state.url).trim()
      : ''
  }, [getTargetWebContents, workspaceModel])

  const copyCurrentUrl = React.useCallback(async () => {
    const url = getTargetUrl()
    if (!url) return
    try {
      await navigator.clipboard.writeText(url)
    } catch (error) {
      console.error('[browser-shell] copy current URL failed', error)
    }
  }, [getTargetUrl])

  const clearSiteCookies = React.useCallback(async (options?: BrowserTabActionOptions) => {
    const cv = getTargetWebContents(options) as BrowserWebContentsHandle | null
    const url = getTargetUrl(options)
    if (!cv?.cookies || !url) return
    try {
      await cv.cookies.clear({ url })
    } catch (error) {
      console.error('[browser-shell] clear cookies failed', error)
    }
  }, [getTargetUrl, getTargetWebContents])

  const clearSiteCache = React.useCallback(async (options?: BrowserTabActionOptions) => {
    const cv = getTargetWebContents(options) as BrowserWebContentsHandle | null
    if (!cv?.storage) return
    try {
      await cv.storage.clearAll()
    } catch (error) {
      console.error('[browser-shell] clear storage failed', error)
    }
  }, [getTargetWebContents])

  const getAdsBlocked = React.useCallback(async (options?: BrowserTabActionOptions): Promise<boolean> => {
    const url = getTargetUrl(options)
    if (!url || !window.browserShell.contentBlocking?.setSiteEnabled) throw new Error('Ad blocking controls unavailable')
    const state = await window.browserShell.contentBlocking.getSiteState({ url })
    if (typeof state?.effectiveEnabled !== 'boolean') throw new Error('Ad blocking state unavailable')
    return state.effectiveEnabled
  }, [getTargetUrl])

  const setAdsBlocked = React.useCallback(
    async (blocked: boolean, options?: BrowserTabActionOptions) => {
      const cv = getTargetWebContents(options) as BrowserWebContentsHandle | null
      const url = getTargetUrl(options)
      if (!url) throw new Error('Ad blocking controls unavailable')
      try {
        await window.browserShell.contentBlocking.setSiteEnabled({ url, enabled: blocked })
        if (cv && !cv.isDestroyed) {
          cv.reload({ ignoreCache: true })
        }
      } catch (error) {
        console.error('[browser-shell] set ads blocking failed', error)
        throw error
      }
    },
    [getTargetUrl, getTargetWebContents],
  )

  const getAutoPipEnabled = React.useCallback(async (options?: BrowserTabActionOptions): Promise<boolean> => {
    const cv = getTargetWebContents(options) as BrowserWebContentsHandle | null
    const url = getTargetUrl(options)
    if (!cv?.contentSettings?.get || !cv.contentSettings.set || !url || cv.isDestroyed) throw new Error('Automatic PiP controls unavailable')
    const value = await cv.contentSettings.get('auto-picture-in-picture', url)
    if (typeof value !== 'string' || !value) throw new Error('Automatic PiP state unavailable')
    return value !== 'block'
  }, [getTargetUrl, getTargetWebContents])

  const setAutoPipEnabled = React.useCallback(
    async (enabled: boolean, options?: BrowserTabActionOptions) => {
      const cv = getTargetWebContents(options) as BrowserWebContentsHandle | null
      const url = getTargetUrl(options)
      if (!cv?.contentSettings?.set || !url || cv.isDestroyed) throw new Error('Automatic PiP controls unavailable')
      const pattern = siteContentSettingPattern(url)
      if (!pattern) throw new Error('Automatic PiP site unavailable')
      try {
        await cv.contentSettings.set('auto-picture-in-picture', pattern, enabled ? 'allow' : 'block')
      } catch (error) {
        console.error('[browser-shell] set auto picture-in-picture failed', error)
        throw error
      }
    },
    [getTargetUrl, getTargetWebContents],
  )

  const openAdvancedSettings = React.useCallback((options?: BrowserTabActionOptions) => {
    const url = getTargetUrl(options)
    void loadAddress(siteDetailsSettingsUrlFor(url), options)
  }, [getTargetUrl, loadAddress])

  // TabWorkspaceModel is the renderer's structural authority from the
  // first render onward. An empty revision-zero snapshot is a valid empty
  // workspace, not a signal to infer structure from command cursors.
  const renderedActiveTabId = workspaceSnapshot.activeTabId
  const renderedTabGroups = workspaceSnapshot.groups as TabGroup[]
  const renderedTabGroupSections = workspaceSnapshot.sections as TabGroup[]
  const renderedTabSlotsState = workspaceSnapshot.splits
  const renderedBrowser = React.useMemo(() => {
    if (!compatibilityTabPresentation) return browserPresentation.getSnapshot()
    return projectRenderedBrowserPresentation({
      activeTabId: renderedActiveTabId,
      displayTabIds: workspaceSnapshot.displayTabIds,
      handles: manager.list(),
      presentation: browser,
      projectHandle: (handle, activeId, nativeState) => tabFromWebContents(
        handle,
        activeId,
        nativeState ?? manager.observedState(handle),
        nativeState?.pinned === true,
        rendererTabDisplayMetadataStore.get(handle.id),
        { allowNativeFallback: false },
      ),
      statesById: workspaceSnapshot.statesById as ReadonlyMap<number, WebContentsObservedState>,
    })
  }, [
    browser,
    browserPresentation,
    compatibilityTabPresentation,
    manager,
    renderedActiveTabId,
    workspaceSnapshot,
  ])
  const activeWebContents = renderedActiveTabId === null
    ? null
    : manager.list().find((handle) => handle.id === renderedActiveTabId) ?? null
  const activeBrowserTab = (() => {
    if (renderedActiveTabId === null) return null
    const existing = renderedBrowser.tabs.find((tab) => tab.tabId === renderedActiveTabId) ?? null
    if (existing) return existing
    if (!activeWebContents || activeWebContents.id !== renderedActiveTabId) return null
    return tabFromWebContents(
      activeWebContents,
      renderedActiveTabId,
      manager.observedState(activeWebContents),
      pinnedTabIdSet.has(renderedActiveTabId),
      rendererTabDisplayMetadataStore.get(renderedActiveTabId),
      { allowNativeFallback: false },
    )
  })()
  const exposedActiveWebContents = activeWebContents ?? null
  const tabSlotViewList = React.useMemo(
    () => tabSlotViews(renderedTabSlotsState),
    [renderedTabSlotsState],
  )
  const nativeBrowserShellTabsSourceValue: NativeBrowserShellTabsSourceSnapshot = {
    workspaceRevision: workspaceSnapshot.workspaceRevision,
    nativeRevision: workspaceSnapshot.nativeRevision,
    nativeLayoutRevision: workspaceSnapshot.nativeLayoutRevision,
    // The source immediately projects tab rows from TabWorkspaceModel and
    // TabManager. Keep its seed free of the legacy React BrowserState so the
    // native shell cannot inherit stale renderer presentation state.
    tabs: [],
    tabGroups: renderedTabGroups,
    tabGroupSections: renderedTabGroupSections,
    tabSlots: tabSlotViewList,
    splitLayout: renderedTabSlotsState,
    activeTabId: renderedActiveTabId,
    ready: enabled && webContentsReady && workspaceSnapshot.displayTabIds.length > 0,
    loadAddress,
    replaceAddressInPlace,
    copyCurrentUrl,
    clearSiteCookies,
    clearSiteCache,
    getAdsBlocked,
    setAdsBlocked,
    getAutoPipEnabled,
    setAutoPipEnabled,
    openAdvancedSettings,
    addTab,
    addTabToGroup,
    addTabToGroupRight,
    addTabToRight,
    beginTabTearOutPreview,
    cancelTabTearOutPreview,
    commitTabTearOut,
    duplicateTab,
    removeTab: requestCloseTab,
    closeTabs,
    closeOtherTabs,
    closeTabsOutsideGroup,
    closeTabsToRight,
    closeTabsToRightOfGroup,
    restoreLastRecentlyClosedEntry,
    restoreRecentlyClosedEntry,
    reorderTabEntryBlock,
    reorderTabGroup,
    moveTabToSidebarSlot,
    setActiveTab: switchTab,
    focusAdjacentSplitPane: rendererTabContentRuntimeService.focusAdjacentSplitPane,
    focusSplitCell,
    closeSplitCell: rendererTabContentRuntimeService.requestCloseSplitCell,
    setSplitSizes,
    splitTabWithTab,
    splitTabWithNewTab,
    splitTabWithUrl,
    separateTabFromSplit,
    moveSplitTab,
    createGroupWithTab,
    setTabTitleOverride: rendererTabProductService.setTabTitleOverride,
    toggleTabGroupCollapsed,
    updateTabTearOutPreview,
    setTabGroupPinned,
    ungroupTab,
    ungroupTabGroup,
    setTabPinned,
    setTabMuted,
    stopTabMediaCapture,
    deleteTabGroup,
    getWebContentsById,
    goBack,
    goForward,
    reload,
  }
  const nativeBrowserShellTabsSource = getOrCreateNativeBrowserShellTabsSource(
    workspaceModel,
    nativeBrowserShellTabsSourceValue,
    {
      displayMetadata: rendererTabDisplayMetadataStore,
      tabManager: manager,
      workspaceModel,
    },
  )
  React.useLayoutEffect(() => {
    rendererTabContentRuntimeService.update(tabContentRuntimeOwner, {
      newtabCommands: {
        authCompletionEnabled: enabled && webContentsReady,
        logSelectionDebug: logTabSelectionDebug,
        onCloseBrowserTab: (tabId) => {
          void closeTab(tabId)
        },
        onOpenUrl: openUrlInActiveTab,
        onOpenUrlInSplit: (url, anchorTabId) => {
          void splitTabWithUrl(url, 'right', { anchorTabId })
        },
        onOpenUrlInTab: (url) => {
          void createTab(url, true)
        },
        onSetDefaultChatEffort: setDefaultChatEffort,
        onSetDefaultChatPermissions: setDefaultChatPermissions,
        onTerminalFocusChanged: (tabId, focused) => {
          rendererTabContentRuntimeService.setTerminalShortcutFocus(tabId, focused)
        },
      },
      nativeLayoutReconciliation: {
        applyLayout: (layout, layoutRevision) => {
          // The layout service admits only size changes here. Keep their
          // revision paired with the unchanged native membership and focus.
          const current = workspaceModel.getLatest()
          if (workspaceModel.foldNativeCommit({
            revision: current.nativeRevision,
            layoutRevision,
            ids: current.orderedTabIds,
            activeTabId: current.activeTabId,
          }, { splits: layout })) {
            tabSlotsRef.current = layout
          }
        },
        enabled: enabled && webContentsReady,
        getCurrentLayout: () => workspaceModel.getLatest().splits,
        getWorkspaceLayoutRevision: () => workspaceModel.getLatest().nativeLayoutRevision,
        logSelectionDebug: logTabSelectionDebug,
        reconcileWindow: (pushedSnapshot) => {
          const snapshot = pushedSnapshot ?? getWebContentsNamespace().getCurrentWindowSnapshot()
          reconcileNativeWindowHandles(snapshot.ids, snapshot)
        },
      },
      nativeTabMutationAck: {
        enabled: enabled && webContentsReady,
        onAck: adoptNativeTabMutationAck,
      },
      nativeTabWindowEvents: {
        enabled: enabled && webContentsReady,
        getStructuralProjection: () => ({
          activeContentViewCellId: activeContentViewRegistry.getActiveCellId(),
          activeTabId: activeTabIdRef.current,
          groups: tabGroupsRef.current,
          ids: workspaceModel.getLatest().displayTabIds,
          layout: tabSlotsRef.current,
          pinnedTabIds: pinnedTabIdsFromWorkspaceSnapshot(workspaceModel.getLatest()),
        }),
        onSnapshotAfterReconcile: logNativeWindowSnapshotAfterReconcile,
        onSnapshotReconcile: reconcileNativeWindowSnapshot,
        onWindowChanged: handleNativeWindowChanged,
        prepareSnapshotReconcile: prepareNativeWindowSnapshotReconcile,
        revalidateSnapshot: revalidateNativeWindowSnapshot,
      },
      agentTabs: true,
      automation: {
        manager,
        workspaceModel,
        openTab: async (url, options) => createTab(url, options.active, {
          ...(options.tabExtras ? { tabExtras: options.tabExtras } : {}),
          ...(options.group !== undefined ? { group: options.group } : {}),
          ...(options.expectedRevision !== undefined
            ? { expectedRevision: options.expectedRevision }
            : {}),
        }),
        navigate: async (tab, url) => {
          openUrlInActiveTab(tab, url)
        },
      },
      browserPresentation: {
        acceptNativeWindowSnapshot,
        compatibilityEnabled: compatibilityTabPresentation,
        logSelectionDebug: logTabSelectionDebug,
        readAcceptedProjection: readAcceptedNativeProjection,
      },
      canCreateTabs: webContentsReady,
      contentFetch: true,
      tabDisplayMetadata: {
        setTabAutoDiscardable,
      },
      tabMetadataSync: true,
      tabSessionPersistence: {
        getTabChatRestoreMetadata,
        offTheRecord,
      },
      tabSwitcherTransport: window.browserShell,
      chatLinkNavigation: {
        onCompanionNavigationError: (error) => {
          console.error('[browser-shell] failed to navigate chat companion tab', error)
        },
      },
      omnibox: {
        navigate: loadAddress,
        focusAcceptedNavigation: focusAcceptedOmniboxNavigation,
      },
      closeLifecycle: {
        activateRetainedTab: switchTab,
        afterDerivedClose: clearEditingTabGroupIfEmpty,
        canAdoptNativeActiveClose: () => enabled && webContentsReady,
        closeWindow: () => window.close(),
        closeWindowOnLastTab: () => closeWindowOnLastTab,
        createLastTabReplacement: async () => {
          const existingReplacement = manager.list()[0] ?? null
          return existingReplacement
            ? { outcome: 'adopted', tabId: existingReplacement.id }
            : createOrAdoptActiveTab(undefined, { source: 'last-tab-replacement' })
        },
        getNativeRevision: () => nativeBrowserShellTabsSource.getSnapshot().nativeRevision,
        onCommitted: adoptBatchCloseOutcome,
        onDeduplicated: (alreadyClosingTabIds, causeLabel) => {
          logSidebarDragDebug('runtime:close-tab-batch:dedupe', {
            alreadyClosingTabIds,
            label: causeLabel,
          })
        },
        onLastTabReplacement: ({ replacement, sourceTabId }) => {
          if (replacement.tabId === null) return
          logTabSelectionDebug('auto-last-tab-replacement.mark', {
            replacementTabId: replacement.tabId,
            sourceTabId,
          })
        },
        onNativeActiveCloseCommitted: (payload, outcome) => {
          const tabId = Number(payload.request.tabId)
          const serviceTotalMs = Number.isFinite(payload.result.serviceTotalMs)
            ? Math.max(0, Number(payload.result.serviceTotalMs))
            : 0
          const committedAtMs = window.performance.now()
          recordBenchmarkDuration(
            'tabManager.closeActiveTab.nativeFastRequest',
            committedAtMs - serviceTotalMs,
            {
              closedTabIds: [tabId],
              forkTiming: {
                serviceTotalMs: payload.result.serviceTotalMs,
                restoreRegistrationMs: payload.result.restoreRegistrationMs,
                nativeMutationMs: payload.result.nativeMutationMs,
                ackStateMs: payload.result.ackStateMs,
              },
              snapshotDeferred: true,
              transport: 'main-native-shortcut',
            },
          )
          cancelActiveAddressBarForTabLifecycle('close-active-tab')
          recordBenchmarkEvent('closeActiveTab.nativeSuccessor', {
            acknowledgedSuccessorTabId: outcome.snapshot.activeTabId,
            intendedSuccessorTabId: payload.request.activateTabId ?? null,
            source: 'main-native-shortcut',
            targetTabId: tabId,
          })
          recordBenchmarkDuration('closeActiveTab.postCloseState', committedAtMs, {
            closedTabIds: [tabId],
            source: 'main-native-shortcut',
          })
          recordBenchmarkDuration('closeActiveTab.mainNativeCommit', committedAtMs, {
            activeTabId: outcome.snapshot.activeTabId,
            closedTabId: tabId,
            orderedCount: outcome.snapshot.orderedTabIds.length,
            revision: outcome.snapshot.nativeRevision,
          })
        },
        resolveHandles: (tabIds) => {
          const nativeSnapshot = getWebContentsNamespace().getCurrentWindowSnapshot()
          const observedStatesById = new Map<number, WebContentsObservedState>(
            nativeSnapshot.states.map((state) => [
              state.id,
              state as WebContentsObservedState,
            ]),
          )
          return getCurrentWindowWebContentsHandlesById(
            tabIds,
            manager.list(),
            observedStatesById,
          )
        },
        subscribeNativeActiveClose: (listener) => {
          const subscribe = window.browserShell.onNativeActiveTabCloseCommitted
          return typeof subscribe === 'function' ? subscribe(listener) : null
        },
      },
      recentlyClosed: {
        getActiveTabId: () => activeTabIdRef.current,
        getGroups: () => tabGroupsRef.current,
        getNavigationHistory: (tabId) => (
          rendererTabContentRuntimeService.getBrowserNavigationHistory(
            tabContentRuntimeOwner,
            tabId,
          )
            ?? nativeBrowserShellTabsSource.getSnapshot().tabs.find(
              (tab) => tab.tabId === tabId,
            )?.navigationHistory
        ),
        getOrderedTabIds: () => workspaceModel.getLatest().orderedTabIds,
        isTabPinned: isLatestWorkspaceTabPinned,
        listEntries: (request) => window.browserShell.listRecentlyClosedTabs(request),
        offTheRecord,
        recordTab: (request) => window.browserShell.recordRecentlyClosedTab(request),
        recordTabGroup: (request) => window.browserShell.recordRecentlyClosedTabGroup(request),
        removeEntry: (request) => window.browserShell.removeRecentlyClosedEntry(request),
        restoreWindow: (request) => window.browserShell.restoreRecentlyClosedWindow(request),
        subscribeRestoreRequested: (listener) => (
          window.browserShell.onRestoreRecentlyClosedEntry(listener)
        ),
        tabManager: manager,
      },
      savedProjectGroups: {
        applyNativeTransaction: applyNativeTabTransactionAndSync,
        ensureSavedTabGroup: (request) => window.browserShell.ensureSavedTabGroup(request),
      },
      sidebarDragLifecycle: {
        foldNativeSnapshot: (snapshot) => {
          foldCommittedNativeSnapshotRef.current(snapshot)
        },
        presentCommitted: ({ onBeforeAuthoritativeSnapshotFold, outcome }) => {
          const committedNativeSnapshot = outcome.committedSnapshot
          // Relinquish the native/DOM preview and publish the authoritative
          // Chromium result in one paint fence. The service owns the semantic
          // command and event/reply gate; React remains only this temporary
          // presentation adapter until the legacy sidebar is deleted.
          flushSync(() => {
            onBeforeAuthoritativeSnapshotFold?.()
            noteAcceptedNativeTabTransaction(outcome.committedResult)
            manager.foldNativeSnapshotOrder(committedNativeSnapshot.ids)
            tabSlotsRef.current = outcome.snapshot.splits
            foldWorkspaceSplits(outcome.snapshot.splits)
            tabGroupsRef.current = outcome.groups
            foldWorkspaceGroups(outcome.groups as TabGroup[])
            refreshTabPresentation({}, undefined, {
              nativeSnapshot: committedNativeSnapshot,
            })
          })
        },
      },
      source: nativeBrowserShellTabsSource,
      sourceSnapshot: nativeBrowserShellTabsSourceValue,
      shortcuts: {
        closeActiveTab,
        focusActiveTabSurface,
        reorderTab,
        switchToAdjacentTabSlot,
        switchToTabSlot,
      },
      splitLifecycle: {
        readNativeSnapshot: () => getWebContentsNamespace().getCurrentWindowSnapshot(),
        getTargetCellIdAtClientPoint: (point) => (
          activeContentViewRegistry.getCellIdAtClientPoint(point ?? null)
        ),
        prepareFocus: ({ cellId, tabId, targetHandle }) => {
          // Focus the bound native guest before native tab-state churn so the
          // pointer sequence that selected this split cell still reaches it.
          const focusedContentView = activeContentViewRegistry.getCell(cellId)
          const browserHandle = targetHandle as BrowserWebContentsHandle | null
          const focusedGuest = focusTerminalContentView(
            asTerminalFocusTarget(browserHandle),
            browserHandle?.url ?? null,
            { expectedWebContentsId: tabId },
          ) || focusNativeContentView(browserHandle) || focusTerminalContentView(
            asTerminalFocusTarget(focusedContentView),
            browserHandle?.url ?? null,
            { expectedWebContentsId: tabId },
          ) || focusContentViewGuest(focusedContentView)
          const focusMode = resolveActiveGuestFocusMode(undefined, browserHandle?.url)
          let postedComposerFocus = false
          if (focusMode === 'chat-composer' && browserHandle && !browserHandle.isDestroyed) {
            fanOutInternalPageMessage(
              browserHandle as NewtabHostWebContents,
              'newtab:focus-input',
              { restore: true },
            )
            postedComposerFocus = true
          }
          return {
            focusMode,
            focusedGuest,
            hasContentView: Boolean(focusedContentView),
            postedComposerFocus,
          }
        },
        resolveBlankTabUrl: (purpose) => {
          const target = resolveTargetUrl('', initialUrl)
          if (!target) return null
          return purpose === 'drag-partner'
            ? withCurrentNewtabPresentation(
                resolveInternalPageAlias(target),
                newtabPresentationSeed,
              )
            : target
        },
        onCommitted: (commit) => {
          if (commit.presentation === 'layout-only') {
            tabSlotsRef.current = commit.snapshot.splits
            foldWorkspaceSplits(commit.snapshot.splits)
            return
          }
          presentWorkspaceSplitSnapshot(commit.snapshot)
          if (commit.syncViewport) {
            syncSplitViewportRectsForLayout(
              commit.snapshot.splits,
              activeContentViewRegistry.getCell,
            )
            if (typeof window.requestAnimationFrame === 'function') {
              window.requestAnimationFrame(() => {
                syncSplitViewportRectsForLayout(
                  tabSlotsRef.current,
                  activeContentViewRegistry.getCell,
                )
              })
            }
          }
          if (commit.tabId !== null) refreshTabPresentation({}, commit.tabId)
          const focusRequest = splitInputFocusRequest(
            commit,
            manager.list().find((handle) => handle.id === commit.tabId) ?? null,
            workspaceModel.getLatest().activeTabId,
          )
          if (focusRequest) scheduleActiveContentViewFocus(focusRequest)
        },
        onFocusCommitted: ({ cellId, outcome, preparation, tabId, targetHandle }) => {
          const activation = outcome.nativeResult
          noteAcceptedNativeTabRevision(activation.acceptedRevision)
          noteAcceptedNativeLayoutRevision(activation.acceptedLayoutRevision)
          const committedLayout = outcome.snapshot.splits
          tabSlotsRef.current = committedLayout
          activeTabIdRef.current = tabId
          const projectedActiveTab = tabFromWebContents(
            targetHandle,
            tabId,
            manager.observedState(targetHandle),
            isLatestWorkspaceTabPinned(tabId),
            rendererTabDisplayMetadataStore.get(tabId),
          )
          const projectedBrowserState = browserStateWithProjectedActiveTab(
            browserPresentation.getLatest(),
            projectedActiveTab,
          )
          browserPresentation.stage(projectedBrowserState)
          unstable_batchedUpdates(() => {
            activeContentViewRegistry.setActiveCellId(committedLayout.focusedCellId, {
              deferNotificationUntilBound: true,
            })
            foldWorkspaceSplits(committedLayout)
            benchmarkTime('focusSplitCell.stageActiveTabCursor', () => {
              stageActiveTabCursor(tabId)
            }, {
              cellId,
              tabCount: manager.list().length,
              tabId,
            })
            browserPresentation.publishLatest()
          })
          if (!preparation.focusedGuest) {
            scheduleActiveContentViewFocus({
              reason: 'tab-switch',
              targetTabId: tabId,
              targetCellId: cellId,
              targetUrl: targetHandle.url,
            })
          }
        },
      },
      tearOutLifecycle: {
        browserShell: window.browserShell,
        getAccentColor: () => {
          const frame = document.querySelector<HTMLElement>('.window-frame')
          const frameStyles = frame ? window.getComputedStyle(frame) : null
          const rootStyles = window.getComputedStyle(document.documentElement)
          return frameStyles?.getPropertyValue('--profile-loader-color').trim()
            || frameStyles?.getPropertyValue('--profile-color').trim()
            || rootStyles.getPropertyValue('--theme-accent').trim()
            || undefined
        },
        presentSourceProjection: ({ activeTabId: projectedActiveTabId, snapshot }) => {
          tabSlotsRef.current = snapshot.splits
          tabGroupsRef.current = snapshot.groups
          stageActiveTabCursor(projectedActiveTabId)
          refreshTabPresentation({}, projectedActiveTabId)
        },
        scheduleInFlightClear: (callback, delayMs) => {
          window.setTimeout(callback, delayMs)
        },
      },
      tearOutAdoptionLifecycle: {
        browserShell: window.browserShell,
        nativeWindow: {
          transferTabsIntoCurrentWindow: (tabs, options) => {
            if (isMainOwnedWindow()) throw Error('Managed tab transfers are owned by main')
            return getWebContentsNamespace().transferTabsIntoCurrentWindow(tabs, options)
          },
          getCurrentWindowSnapshot: () => (
            isMainOwnedWindow() ? getWindowSession().getNativeSnapshot() : getWebContentsNamespace().getCurrentWindowSnapshot()
          ),
          resolveHandlesById: (ids, knownHandles) => (
            getCurrentWindowWebContentsHandlesById(ids, knownHandles)
          ),
        },
        now: Date.now,
      },
      tabManager: manager,
      tabSessionRestore: {
        nativeProjectionSnapshot: isMainOwnedWindow() ? () => getWindowSession().getNativeSnapshot() : undefined,
        applyNativeTransaction: (transaction) => (
          getWebContentsNamespace().applyTabTransaction({
            source: 'radius',
            ...transaction,
          })
        ),
        getContentViewKeybindingsPreloadPath: () => (
          window.browserShell.getContentViewKeybindingsPreloadPath?.()
        ),
        getContentWebPreferences: radiusContentWebPreferences,
        getCurrentWindowSnapshot: (anchor) => isMainOwnedWindow()
          ? getWindowSession().getNativeSnapshot()
          : getWebContentsNamespace().getCurrentWindowSnapshot(anchor ?? undefined),
        getNewtabPresentationSeed: () => newtabPresentationSeed,
        onCommitted: (outcome) => {
          stageActiveTabCursor(outcome.activeTabId)
          noteAcceptedNativeTabRevision(outcome.snapshot.nativeRevision)
          noteAcceptedNativeLayoutRevision(outcome.snapshot.nativeLayoutRevision)
          const nextGroups = outcome.snapshot.groups as TabGroup[]
          tabGroupsRef.current = nextGroups
          foldWorkspaceGroups((current) => (
            areTabGroupsEqual(current, nextGroups) ? current : [...nextGroups]
          ))
          foldWorkspaceSplits(outcome.snapshot.splits)
          if (outcome.restoredTabIds.length > 0) {
            refreshTabPresentation({}, outcome.activeTabId, {
              nativeSnapshot: outcome.nativeSnapshot,
              reason: outcome.kind === 'startup-bootstrap'
                ? 'startup-create-initial-tab'
                : `tab-session-${outcome.kind}`,
              syncNativeHighlight: false,
            })
          }
        },
        restoreNativeSession: (snapshot, options) => (
          getWebContentsNamespace().restoreWindowSession(snapshot, options)
        ),
        tabManager: manager,
        warmFavicons: warmRestoredTabFavicons,
      },
      workspaceModel,
    })
    rendererChatInternalPageRuntimeService.bind(tabContentRuntimeOwner, {
      source: nativeBrowserShellTabsSource,
      focusContentViewGuestForTab: (tabId) => {
        const snapshot = nativeBrowserShellTabsSource.getSnapshot()
        return focusContentViewGuestForTab(
          activeContentViewRegistry.getActive(),
          snapshot.activeTabId,
          tabId,
          snapshot.getWebContentsById(tabId),
        )
      },
      setDefaultChatEffort,
      setDefaultChatPermissions,
    })
    rendererNewtabSnapshotService.bind(
      tabContentRuntimeOwner,
      nativeBrowserShellTabsSource,
    )
  })
  React.useLayoutEffect(() => {
    const release = () => {
      rendererNewtabSnapshotService.release(tabContentRuntimeOwner)
      rendererChatInternalPageRuntimeService.release(tabContentRuntimeOwner)
      rendererTabContentRuntimeService.release(tabContentRuntimeOwner)
    }
    if (isMainOwnedWindow()) {
      getWindowSession().retainApplicationServices('radius-content', release)
      return
    }
    return release
  }, [tabContentRuntimeOwner])

  return React.useMemo(() => ({
    workspaceRevision: workspaceSnapshot.workspaceRevision,
    nativeRevision: workspaceSnapshot.nativeRevision,
    nativeLayoutRevision: workspaceSnapshot.nativeLayoutRevision,
    activeTabId: renderedActiveTabId,
    browser: renderedBrowser,
    activeBrowserTab,
    nativeBrowserShellTabsSource,
    workspaceModel,
    tabGroups: renderedTabGroups,
    tabGroupSections: renderedTabGroupSections,
    editingTabGroupId,
    activeWebContents: exposedActiveWebContents,
    activeCellId: renderedTabSlotsState.focusedCellId,
    splitLayout: renderedTabSlotsState,
    tabSlots: tabSlotViewList,
    getActiveTabId,
    getWebContentsById,
    materializeTab,
    isTabClosing,
    bindContentView,
    getContentViewElement,
    subscribeContentViewChange,
    updateWebContentsObservedState,
    setTabDisplayMetadata,
    setTabAutoDiscardable,
    setTabTitleOverride,
    loadAddress,
    replaceAddressInPlace,
    reload,
    goBack,
    goForward,
    addTab,
    createActiveTab,
    createTab,
    addTabToRight,
    duplicateTab,
    switchTab,
    switchToAdjacentTabSlot,
    switchToTabSlot,
    focusActiveTabSurface,
    closeTab,
    closeTabs,
    closeActiveTab,
    closeOtherTabs,
    closeTabsToRight,
    closeTabsOutsideGroup,
    closeTabsToRightOfGroup,
    restoreRecentlyClosedEntry,
    restoreLastRecentlyClosedEntry,
    hasRecentlyClosedEntry,
    getRecentlyClosedEntryType,
    splitTabWithTab,
    splitTabWithNewTab,
    splitTabWithUrl,
    separateTabFromSplit,
    moveSplitTab,
    focusSplitCell,
    closeSplitCell,
    setSplitSizes,
    createGroupWithTab,
    addTabToGroup,
    addTabToGroupRight,
    renameTabGroup,
    toggleTabGroupCollapsed,
    setTabGroupPinned,
    ungroupTab,
    ungroupTabGroup,
    setTabPinned,
    setTabMuted,
    deleteTabGroup,
    setEditingTabGroupId,
    beginTabTearOutPreview,
    beginTabGroupTearOutPreview,
    beginTabTearOutLift,
    returnTabTearOutToDockedReplica,
    updateTabTearOutPreview,
    cancelTabTearOutPreview,
    commitTabTearOut,
    commitTabGroupTearOut,
    reorderTab,
    reorderTabBlock,
    reorderTabEntryBlock,
    reorderTabGroup,
    moveTabToSidebarSlot,
    subscribePopupOpened,
    toggleDevTools,
    openPrintPreview,
    stopTabMediaCapture,
    captureActiveTab,
    copyCurrentUrl,
    clearSiteCookies,
    clearSiteCache,
    getAdsBlocked,
    setAdsBlocked,
    getAutoPipEnabled,
    setAutoPipEnabled,
    openAdvancedSettings,
    setDefaultChatEffort,
    setDefaultChatPermissions,
  }), [
    renderedActiveTabId,
    activeBrowserTab,
    exposedActiveWebContents,
    nativeBrowserShellTabsSource,
    workspaceModel,
    addTab,
    addTabToGroup,
    addTabToGroupRight,
    addTabToRight,
    beginTabGroupTearOutPreview,
    beginTabTearOutLift,
    beginTabTearOutPreview,
    bindContentView,
    renderedBrowser,
    cancelTabTearOutPreview,
    captureActiveTab,
    clearSiteCache,
    clearSiteCookies,
    closeOtherTabs,
    closeSplitCell,
    closeActiveTab,
    closeTab,
    closeTabs,
    closeTabsOutsideGroup,
    closeTabsToRight,
    closeTabsToRightOfGroup,
    commitTabGroupTearOut,
    commitTabTearOut,
    copyCurrentUrl,
    createGroupWithTab,
    createActiveTab,
    createTab,
    deleteTabGroup,
    duplicateTab,
    editingTabGroupId,
    focusActiveTabSurface,
    focusSplitCell,
    getActiveTabId,
    getAdsBlocked,
    getAutoPipEnabled,
    getContentViewElement,
    getRecentlyClosedEntryType,
    getWebContentsById,
    materializeTab,
    isTabClosing,
    goBack,
    goForward,
    hasRecentlyClosedEntry,
    loadAddress,
    replaceAddressInPlace,
    moveTabToSidebarSlot,
    moveSplitTab,
    openAdvancedSettings,
    openPrintPreview,
    reload,
    renameTabGroup,
    reorderTab,
    reorderTabBlock,
    reorderTabEntryBlock,
    reorderTabGroup,
    restoreLastRecentlyClosedEntry,
    restoreRecentlyClosedEntry,
    returnTabTearOutToDockedReplica,
    setDefaultChatEffort,
    setDefaultChatPermissions,
    setAdsBlocked,
    setAutoPipEnabled,
    setSplitSizes,
    setTabDisplayMetadata,
    setTabAutoDiscardable,
    setTabTitleOverride,
    setTabGroupPinned,
    setTabMuted,
    setTabPinned,
    separateTabFromSplit,
    splitTabWithNewTab,
    splitTabWithUrl,
    splitTabWithTab,
    stopTabMediaCapture,
    subscribePopupOpened,
    subscribeContentViewChange,
    switchTab,
    switchToAdjacentTabSlot,
    switchToTabSlot,
    renderedTabGroups,
    renderedTabGroupSections,
    tabSlotViewList,
    renderedTabSlotsState,
    toggleDevTools,
    toggleTabGroupCollapsed,
    ungroupTab,
    ungroupTabGroup,
    updateTabTearOutPreview,
    updateWebContentsObservedState,
    workspaceSnapshot.nativeLayoutRevision,
    workspaceSnapshot.nativeRevision,
    workspaceSnapshot.workspaceRevision,
  ])
}
